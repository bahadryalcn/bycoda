import { invoke } from "@tauri-apps/api/core";
import {
  bytesToBase64Url,
  generatePairKeypair,
  openPairTicket,
} from "../../../integrations/account-pair-crypto";
import {
  NEARBY_PAIR_TTL_MS,
  NEARBY_PAIR_VERSION,
  NEARBY_VALUE,
  nearbyAad,
  nearbyCode,
  nearbyCommitment,
  type NearbyPlatform,
  type NearbyStarted,
  type NearbyStatus,
} from "../../../integrations/nearby-pair";
import type { DesktopPairRequest } from "../../account";
import {
  startAccountDesktopPair,
  type AccountPairDeps,
  type AccountPairFlow,
} from "./accountDesktopPairing";
import { isValidCaPin } from "./connectScheme";

/** A computer that answers bycoda on this network or tailnet. */
export type NearbyPairPlan = {
  name: string;
  /** Private `https://address:port` origins, the preferred one first. */
  routes: string[];
  /** Known when the computer named itself on the home network. */
  environmentId?: string;
};

type Reply = { status: number; body: { result?: unknown; error?: unknown } | null };
type NearbyAction = "start" | "reveal" | "status" | "cancel";
/** Native sends the request: only `start` may go out before the Host's pin is known. */
export type NearbyCall = (
  route: string,
  action: NearbyAction,
  body: Record<string, unknown>,
  caPin?: string,
) => Promise<Reply>;

const nativeCall: NearbyCall = (route, action, body, caPin) =>
  invoke<Reply>("remote_nearby_call", { route, action, body, caPin: caPin ?? null });

/** The other computer runs a version that cannot be asked. */
export class NearbyUnsupported extends Error {}

const POLL_MS = 1_500;
/** This many reads in a row may fail (Wi-Fi roaming, a sleeping adapter) before the request ends. */
const MAX_FAILED_READS = 5;

export type NearbyPairDeps = Pick<AccountPairDeps, "deviceName" | "redeem" | "signal"> & {
  platform: NearbyPlatform;
  call?: NearbyCall;
  pollMs?: number;
  now?: () => number;
};

function readStarted(value: unknown): NearbyStarted | undefined {
  const input = value as Partial<NearbyStarted> | null | undefined;
  if (
    typeof input?.id !== "string" ||
    !NEARBY_VALUE.test(input.id) ||
    typeof input.nonce !== "string" ||
    !NEARBY_VALUE.test(input.nonce) ||
    typeof input.environmentId !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(input.environmentId) ||
    !isValidCaPin(input.caPin)
  )
    return undefined;
  return {
    id: input.id,
    nonce: input.nonce,
    environmentId: input.environmentId,
    caPin: input.caPin,
    expiresAt: typeof input.expiresAt === "string" ? input.expiresAt : "",
  };
}

function resultOf(reply: Reply): unknown {
  if (reply.status === 200) return reply.body?.result;
  if (reply.status === 429) throw new Error("Too many requests");
  throw new Error(
    typeof reply.body?.error === "string" ? reply.body.error : `HTTP ${reply.status}`,
  );
}

/** Sends the commitment to the first address that answers as a bycoda Host that can be asked. */
async function startOnFirstRoute(
  plan: NearbyPairPlan,
  body: Record<string, unknown>,
  call: NearbyCall,
): Promise<{ route: string; host: NearbyStarted }> {
  let failure: unknown;
  for (const route of plan.routes) {
    try {
      const reply = await call(route, "start", body);
      const host = reply.status === 200 ? readStarted(reply.body?.result) : undefined;
      if (!host) {
        if (reply.status === 429) resultOf(reply);
        // An older Host answers this path with its generic refusal.
        failure = new NearbyUnsupported();
        continue;
      }
      if (plan.environmentId && host.environmentId !== plan.environmentId)
        throw new Error("This address belongs to a different computer");
      return { route, host };
    } catch (error) {
      failure ??= error;
    }
  }
  throw failure ?? new Error("Could not reach this computer");
}

/**
 * Asks a computer directly, without an account. The commitment goes out before the Host's nonce
 * and pin are known, and everything after `start` runs over TLS pinned to the certificate the
 * six digits cover, so matching digits mean nobody sits between the two.
 */
async function requestNearbyPair(
  plan: NearbyPairPlan,
  deps: NearbyPairDeps,
): Promise<DesktopPairRequest & { environmentId: string }> {
  const call = deps.call ?? nativeCall;
  const now = deps.now ?? Date.now;
  const keypair = await generatePairKeypair();
  const nonce = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const forget = () => keypair.privateKey.fill(0);
  let started: Awaited<ReturnType<typeof startOnFirstRoute>>;
  try {
    started = await startOnFirstRoute(
      plan,
      {
        version: NEARBY_PAIR_VERSION,
        commitment: nearbyCommitment(keypair.publicKey, nonce),
        name: deps.deviceName,
        platform: deps.platform,
      },
      call,
    );
    const { route, host } = started;
    resultOf(
      await call(route, "reveal", { id: host.id, publicKey: keypair.publicKey, nonce }, host.caPin),
    );
  } catch (error) {
    forget();
    throw error;
  }
  const { route, host } = started;
  const stopAt = now() + NEARBY_PAIR_TTL_MS;
  let cancelled = false;
  let settled = false;
  let wake: (() => void) | undefined;
  const cancel = () => {
    if (settled || cancelled) return;
    cancelled = true;
    wake?.();
    // The other screen stops asking; if this is lost the request ends by itself.
    void call(route, "cancel", { id: host.id }, host.caPin).catch(() => undefined);
  };
  const sleep = () =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, deps.pollMs ?? POLL_MS);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });

  async function settle(): ReturnType<() => DesktopPairRequest["outcome"]> {
    let failed = 0;
    while (!cancelled && now() < stopAt) {
      try {
        const status = resultOf(
          await call(route, "status", { id: host.id }, host.caPin),
        ) as NearbyStatus;
        failed = 0;
        if (cancelled) break;
        if (status.state === "denied" || status.state === "expired") return { state: status.state };
        if (status.state === "sealed")
          return {
            state: "sealed",
            ticketJson: openPairTicket(
              status,
              keypair.privateKey,
              nearbyAad(host.id, host.environmentId),
            ),
          };
      } catch (error) {
        if (++failed >= MAX_FAILED_READS && !cancelled) throw error;
      }
      if (!cancelled) await sleep();
    }
    return { state: cancelled ? "cancelled" : "expired" };
  }
  return {
    code: nearbyCode(host, { publicKey: keypair.publicKey, nonce }),
    expiresAt: host.expiresAt,
    environmentId: host.environmentId,
    outcome: settle().finally(() => {
      settled = true;
      forget();
    }),
    cancel,
  };
}

/** The same steps as an account request, with the other computer asked directly. */
export async function startNearbyPair(
  plan: NearbyPairPlan,
  deps: NearbyPairDeps,
): Promise<AccountPairFlow> {
  const request = await requestNearbyPair(plan, deps);
  return startAccountDesktopPair(
    { deviceId: "", environmentId: request.environmentId, name: plan.name },
    { ...deps, request: async () => request },
  );
}
