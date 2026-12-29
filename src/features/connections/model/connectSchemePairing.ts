import { invoke } from "@tauri-apps/api/core";
import { bytesToBase64Url } from "../../../integrations/account-pair-crypto";
import { tunnelPublicUrl } from "../../../integrations/external-tunnels";
import {
  MOBILE_PAIRING_MAX_ROUTES,
  MOBILE_PAIRING_TTL_MS,
} from "../../../integrations/mobile-pairing";
import { t } from "../../../shared/i18n";
import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import {
  checkConnectPayload,
  classifyConnectRoute,
  encodeConnectScheme,
  isValidCaPin,
  routeRequiresCaPin,
  type ConnectSchemePayload,
  type ConnectSchemeRoute,
} from "./connectScheme";
import { refreshRemoteMachines, remoteRequest } from "./connections";
import { readDesktopAccessStatus } from "./desktopAccess";
import { externalTunnelApi, readTunnelOverview } from "./externalTunnelController";
import {
  closeInternetAddresses,
  openInternetAddresses,
  stopInternetAddresses,
  type InternetProvider,
  type TunnelLease,
} from "./hostInternetAddress";
import { PairingProblem } from "./pairingProblem";
import { readPhonePairingCreated } from "./phonePairingContract";
import type { HostDescriptor, RemoteMachine } from "./protocol";
import { notifyRemoteRecovered } from "./remoteHealth";

/** The same limit for a link and an account answer: what an account answer carries. */
const MAX_ROUTES = MOBILE_PAIRING_MAX_ROUTES + 1;

/** The Host's direct LAN and Tailscale listeners with the CA pin that proves them. */
async function directRoutes(machine: RemoteMachine) {
  const access = readDesktopAccessStatus(
    await remoteRequest(machine.id, "desktop.access.status", {}, true, true, machine.environmentId),
  );
  if (access?.state !== "ready" || !isValidCaPin(access.caPin)) return undefined;
  const routes: ConnectSchemeRoute[] = [];
  if (access.lan?.endpoint) routes.push({ url: access.lan.endpoint, kind: "lan" });
  if (access.tailscale?.endpoint)
    routes.push({ url: access.tailscale.endpoint, kind: "tailscale" });
  return { routes, caPin: access.caPin };
}

/** Public addresses the owner already shares this computer's Host on. */
async function tunnelRoutes(machine: RemoteMachine): Promise<ConnectSchemeRoute[]> {
  const overview = readTunnelOverview(
    await externalTunnelApi(machine).status(true),
    machine.environmentId,
  );
  return overview.tunnels.flatMap((tunnel) => {
    if (tunnel.target !== "host" || tunnel.state !== "ready") return [];
    const url = tunnelPublicUrl(tunnel.provider, tunnel.publicUrl);
    if (!url) return [];
    return [
      { url, kind: tunnel.provider === "tailscale" ? "tailscale" : classifyConnectRoute(url) },
    ];
  });
}

/**
 * Everything another computer needs to connect to this one: a one-time ticket, every address this
 * Host answers on now and the pin that proves them. Used for a copied link and an account answer.
 */
async function createDesktopPairing(
  machine: RemoteMachine,
  options: { readAllFiles?: boolean; share?: boolean } = {},
): Promise<{ payload: ConnectSchemePayload; pairingId: string }> {
  // An older Host lacks one or the other; either is enough to connect.
  const [direct, tunnels, host] = await Promise.all([
    directRoutes(machine).catch(() => undefined),
    tunnelRoutes(machine).catch(() => []),
    remoteRequest<HostDescriptor>(
      machine.id,
      "environment.describe",
      {},
      false,
      false,
      machine.environmentId,
    ).catch(() => undefined),
  ]);
  const routes = [...(direct?.routes ?? []), ...tunnels]
    .filter((route, index, all) => all.findIndex((other) => other.url === route.url) === index)
    .slice(0, MAX_ROUTES);
  if (!routes.length)
    throw new PairingProblem(
      t(
        "Other computers cannot reach this one. In Access, turn on Allow my computers to connect, then try again.",
      ),
    );
  // The saved local entry has a fixed name; the Host knows what this computer is called.
  const name = truncateGraphemes(host?.name.trim() || machine.name, 80, "");
  const created = readPhonePairingCreated(
    await remoteRequest(
      machine.id,
      "mobile.pairing.create",
      {
        kind: "desktop",
        name,
        ...(options.readAllFiles !== undefined ? { readAllFiles: options.readAllFiles } : {}),
        ...(options.share ? { share: true } : {}),
      },
      false,
      true,
      machine.environmentId,
    ),
    machine,
  );
  const checked = checkConnectPayload({
    v: 1,
    name,
    environmentId: machine.environmentId,
    ticket: created.ticket,
    expiresAt: created.expiresAt,
    ...(direct && routes.some((route) => routeRequiresCaPin(route.url))
      ? { caPin: direct.caPin }
      : {}),
    routes,
  });
  if (!checked.ok) {
    await releasePairing(machine, created.pairingId);
    throw new PairingProblem(t("Could not create a link. Try again."));
  }
  return { payload: checked.payload, pairingId: created.pairingId };
}

const releasePairing = (machine: RemoteMachine, pairingId: string) =>
  remoteRequest(machine.id, "mobile.pairing.cancel", { pairingId }).then(
    () => undefined,
    () => undefined,
  );

/** Whether the other computer already used a link; unknown counts as used. */
const linkIsUnused = (machine: RemoteMachine, pairingId: string) =>
  remoteRequest<{ state?: unknown }>(
    machine.id,
    "mobile.pairing.status",
    { pairingId },
    true,
    true,
    machine.environmentId,
  ).then(
    (status) => status?.state === "pending",
    () => false,
  );

export class ShareCleanupError extends Error {
  constructor(
    override readonly cause: unknown,
    readonly remaining: number,
  ) {
    super(t("The link ended, but the internet address is still open. Stop it in Access."));
  }
}

export type ShareLink = { url: string; endsAt: number; cancel: () => Promise<void> };

/**
 * A one-time `bycoda://connect` link to this computer for another computer or person. `endsAt` is
 * the Host's own answer: it is this computer's clock, and an older Host keeps its shorter time.
 * It always works on the same network; every address in `internet` is one more way in.
 */
export async function createShareLink(
  machine: RemoteMachine,
  internet: readonly InternetProvider[] = [],
): Promise<ShareLink> {
  const opened = await openInternetAddresses(machine, internet);
  let payload: ConnectSchemePayload;
  let pairingId: string | undefined;
  let url: string;
  try {
    ({ payload, pairingId } = await createDesktopPairing(machine, {
      readAllFiles: false,
      share: true,
    }));
    url = encodeConnectScheme(payload);
  } catch (reason) {
    if (pairingId) await releasePairing(machine, pairingId);
    if (opened.length) await closeInternetAddresses(machine, opened).catch(() => undefined);
    throw reason;
  }
  const activePairingId = pairingId;
  let linkCancelled = false;
  let remainingStops: TunnelLease[] = [];
  return {
    url,
    endsAt: Date.parse(payload.expiresAt ?? "") || Date.now() + MOBILE_PAIRING_TTL_MS,
    cancel: async () => {
      if (!linkCancelled) {
        // Older Hosts return `{}` from cancel, so check pending state first; newer Hosts return
        // the settled state (`cancelled` or `paired`) directly so a redemption race never closes
        // an address a paired device now uses.
        const wasPending = opened.length > 0 && (await linkIsUnused(machine, activePairingId));
        const cancelled = await remoteRequest<{ state?: unknown } | undefined>(
          machine.id,
          "mobile.pairing.cancel",
          { pairingId: activePairingId },
        );
        linkCancelled = true;
        const state = cancelled?.state;
        const shouldClose =
          opened.length > 0 && (state === "cancelled" || (state === undefined && wasPending));
        remainingStops = shouldClose ? [...opened] : [];
      }
      if (remainingStops.length > 0) {
        const { failed, error } = await stopInternetAddresses(machine, remainingStops);
        remainingStops = failed;
        if (error !== undefined) throw new ShareCleanupError(error, remainingStops.length);
      }
    },
  };
}

/**
 * The answer sealed for a computer that asked through the account: the same facts as a link, in the
 * pairing-code envelope phones use. An older requester reads the ticket from it as before.
 */
export async function createDesktopPairingCode(
  machine: RemoteMachine,
  options: { readAllFiles?: boolean } = {},
) {
  const { payload, pairingId } = await createDesktopPairing(machine, options);
  const [endpoint, ...others] = payload.routes.map((route) => new URL(route.url).origin);
  return {
    code: {
      kind: "bycoda.mobile-pairing",
      version: 1,
      endpoint,
      routes: others.map((route) => ({ endpoint: route })),
      environmentId: payload.environmentId,
      name: payload.name,
      ticket: payload.ticket,
      expiresAt: payload.expiresAt,
      caPin: payload.caPin,
    },
    cancel: () => releasePairing(machine, pairingId),
  };
}

/**
 * Reads the opened account answer. `outdated` is an answer whose addresses only a phone can use: the
 * other computer runs a version that cannot give a computer its private addresses.
 */
export function readDesktopPairingCode(
  json: string,
): ConnectSchemePayload | "invalid" | "outdated" {
  let input: Record<string, unknown>;
  try {
    input = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return "invalid";
  }
  if (!input || typeof input !== "object" || input.kind !== "bycoda.mobile-pairing")
    return "invalid";
  const others = Array.isArray(input.routes) ? (input.routes as { endpoint?: unknown }[]) : [];
  const endpoints = [input.endpoint, ...others.map((route) => route?.endpoint)];
  const urls = endpoints.filter(
    (url): url is string =>
      typeof url === "string" &&
      url.startsWith("https://") &&
      (isValidCaPin(input.caPin) || !routeRequiresCaPin(url)),
  );
  const checked = checkConnectPayload({
    v: 1,
    name: input.name,
    environmentId: input.environmentId,
    ticket: input.ticket,
    expiresAt: input.expiresAt,
    ...(isValidCaPin(input.caPin) ? { caPin: input.caPin } : {}),
    // Checked with a stand-in route first, so a damaged answer is not mistaken for an old one.
    routes: (urls.length ? urls : ["https://none.invalid"]).map((url) => ({
      url,
      kind: classifyConnectRoute(url),
    })),
  });
  if (!checked.ok) return "invalid";
  return urls.length ? checked.payload : "outdated";
}

/**
 * Pairs with the computer a payload names and saves it. Native verifies the Host's identity on each
 * address before the one-time ticket leaves this computer, and the issuing Host decides whether the
 * ticket is still valid: two computers' clocks may disagree.
 */
export async function redeemConnectScheme(
  payload: ConnectSchemePayload,
  options: { localEnvironmentId?: string; deviceName: string },
) {
  if (payload.environmentId === options.localEnvironmentId)
    throw new PairingProblem(
      t("This link belongs to this computer. Paste it on the other computer."),
    );
  const claimId = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const machine = await invoke<RemoteMachine>("remote_pair_connect", {
    name: payload.name,
    environmentId: payload.environmentId,
    routes: payload.routes.map((route) => route.url),
    ticket: payload.ticket,
    claimId,
    deviceName: options.deviceName,
    caPin: payload.caPin ?? null,
  });
  refreshRemoteMachines();
  notifyRemoteRecovered(machine.environmentId);
  return machine;
}
