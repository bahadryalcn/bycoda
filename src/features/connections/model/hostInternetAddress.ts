import {
  TUNNEL_ISSUES,
  TunnelError,
  tunnelActive,
  type ExternalTunnel,
  type TunnelIssue,
} from "../../../integrations/external-tunnels";
import { t } from "../../../shared/i18n";
import { externalTunnelApi, readTunnelOverview } from "./externalTunnelController";
import { PairingProblem } from "./pairingProblem";
import type { RemoteMachine } from "./protocol";

/** The services that can give a Host an internet address, the lasting one first. */
export const INTERNET_PROVIDERS = ["tailscale", "cloudflare"] as const;
export type InternetProvider = (typeof INTERNET_PROVIDERS)[number];

/** Tailscale asks its owner once, in the browser, before a computer may have an internet address. */
export class TailscaleApprovalNeeded extends PairingProblem {
  constructor(readonly approvalUrl: string) {
    super(t("Allow this computer in Tailscale, then copy the link again."));
  }
}

const READY_MS = 90_000;
const POLL_MS = 1_000;

function problem(provider: InternetProvider, tunnel: ExternalTunnel | undefined) {
  if (provider === "cloudflare")
    return new PairingProblem(
      t("This computer could not get an internet address. Check its connection, then try again."),
    );
  if (tunnel?.approvalUrl) return new TailscaleApprovalNeeded(tunnel.approvalUrl);
  return new PairingProblem(
    t("Tailscale could not open an internet address. Check that it is connected, then try again."),
  );
}

export type TunnelLease = {
  id: string;
  holder: string;
};

let nextHolderCounter = 0;
function createHolderId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  nextHolderCounter += 1;
  return `share-${Date.now()}-${nextHolderCounter}`;
}

function readStartedTunnel(value: unknown): {
  id?: string;
  active: boolean;
  reused: boolean;
  leased: boolean;
} {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return { active: false, reused: false, leased: false };
  const record = value as Record<string, unknown>;
  const id = typeof record.id === "string" && record.id ? record.id : undefined;
  const state = typeof record.state === "string" ? record.state : undefined;
  const active = state === undefined || tunnelActive(state as ExternalTunnel["state"]);
  return { id, active, reused: record.reused === true, leased: record.leased === true };
}

/**
 * Gives this computer's Host an internet address, or joins the one it already has. Returns a
 * Host-tracked lease so releasing an unused share closes the tunnel only when no other holder
 * (another window or manual Access start) still relies on it.
 */
async function openOne(
  machine: RemoteMachine,
  provider: InternetProvider,
): Promise<TunnelLease | undefined> {
  const api = externalTunnelApi(machine);
  const holder = createHolderId();
  const read = async () =>
    readTunnelOverview(await api.status(true), machine.environmentId).tunnels.filter(
      (tunnel) => tunnel.target === "host" && tunnel.provider === provider,
    );
  // The Host opens it again after a restart; connected computers learn a changed address over
  // another route. Asked for only once it works: until then there is nothing to keep open.
  const keep = () => api.start({ provider, target: "host", automatic: true, holder });
  const isReady = (tunnel: ExternalTunnel) => tunnel.state === "ready";
  const before = await read();
  const readyBefore = before.find(isReady);
  if (readyBefore) {
    const kept = readStartedTunnel(await keep());
    return kept.leased ? { id: kept.id ?? readyBefore.id, holder } : undefined;
  }
  const beforeIds = new Set(before.map((tunnel) => tunnel.id));
  let ownedId: string | undefined;
  let hostLeased = false;
  let joined = false;
  let abandoned = false;
  let stopped = false;
  const stopOwned = async (id: string | undefined) => {
    if (!id || (joined && !hostLeased) || stopped) return;
    stopped = true;
    await api.stop(id, holder).catch(() => undefined);
  };
  const deadline = Date.now() + READY_MS;
  // The first start downloads Cloudflare's program and can outlast one request; the list tells.
  let startEnded = false;
  void api
    .start({ provider, target: "host", holder })
    .then(
      (result) => {
        const started = readStartedTunnel(result);
        if (started.leased) hostLeased = true;
        if (started.reused && !started.leased) {
          joined = true;
          ownedId = undefined;
          return;
        }
        if (!started.id || (!started.leased && beforeIds.has(started.id))) return;
        if (!started.active) {
          if (ownedId === started.id) ownedId = undefined;
          return;
        }
        if (abandoned) {
          void stopOwned(started.id).catch(() => undefined);
          return;
        }
        if (!ownedId) ownedId = started.id;
      },
      () => undefined,
    )
    .finally(() => {
      startEnded = true;
    });
  let latest: ExternalTunnel | undefined;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    const ended = startEnded;
    const tunnels = await read().catch(() => undefined);
    if (tunnels && (!joined || hostLeased)) {
      const activeNew = tunnels.find(
        (tunnel) => (hostLeased || !beforeIds.has(tunnel.id)) && tunnelActive(tunnel.state),
      );
      if (activeNew) ownedId = activeNew.id;
      else if (
        ownedId &&
        tunnels.some((tunnel) => tunnel.id === ownedId && !tunnelActive(tunnel.state))
      )
        ownedId = undefined;
    }
    const ready = tunnels?.find(isReady);
    if (ready) {
      if (!joined && (hostLeased || !beforeIds.has(ready.id))) ownedId = ready.id;
      try {
        const kept = readStartedTunnel(await keep());
        if (kept.leased) {
          hostLeased = true;
          joined = false;
          ownedId = kept.id ?? ready.id;
        }
      } catch (reason) {
        abandoned = true;
        await stopOwned(ownedId);
        throw reason;
      }
      return (!joined || hostLeased) && ownedId ? { id: ownedId, holder } : undefined;
    }
    latest = tunnels?.[tunnels.length - 1];
    if (ended && tunnels && !tunnels.some((tunnel) => tunnel.state === "starting")) break;
  }
  abandoned = true;
  await stopOwned(ownedId);
  throw problem(provider, latest);
}

/** All of `providers` or none: when one fails, the addresses this call opened close again. */
export async function openInternetAddresses(
  machine: RemoteMachine,
  providers: readonly InternetProvider[],
): Promise<TunnelLease[]> {
  const results = await Promise.allSettled(providers.map((name) => openOne(machine, name)));
  const opened = results.flatMap((result) =>
    result.status === "fulfilled" && result.value ? [result.value] : [],
  );
  const failed = results.find((result) => result.status === "rejected");
  if (!failed) return opened;
  await closeInternetAddresses(machine, opened).catch(() => undefined);
  throw failed.reason;
}

function stopFailure(reply: unknown): Error | undefined {
  if (!reply || typeof reply !== "object" || Array.isArray(reply)) return undefined;
  const record = reply as Record<string, unknown>;
  if (record.retained === true) return undefined;
  const state = typeof record.state === "string" ? record.state : undefined;
  const issue = typeof record.issue === "string" ? record.issue : undefined;
  if (state === "error") {
    return new TunnelError(
      TUNNEL_ISSUES.includes(issue as TunnelIssue) ? (issue as TunnelIssue) : "stop-failed",
    );
  }
  if (state !== undefined && tunnelActive(state as ExternalTunnel["state"])) {
    return new TunnelError("stop-failed");
  }
  return undefined;
}

export async function stopInternetAddresses(
  machine: RemoteMachine,
  leases: readonly TunnelLease[],
): Promise<{ failed: TunnelLease[]; error?: unknown }> {
  const api = externalTunnelApi(machine);
  const unique = leases.filter(
    (lease, index, all) =>
      all.findIndex((other) => other.id === lease.id && other.holder === lease.holder) === index,
  );
  const failed: TunnelLease[] = [];
  let firstError: unknown;
  for (const lease of unique) {
    try {
      const reply = await api.stop(lease.id, lease.holder);
      const failure = stopFailure(reply);
      if (failure) throw failure;
    } catch (error) {
      failed.push(lease);
      if (firstError === undefined) firstError = error;
    }
  }
  return failed.length ? { failed, error: firstError } : { failed };
}

export async function closeInternetAddresses(
  machine: RemoteMachine,
  leases: readonly TunnelLease[],
) {
  const { error } = await stopInternetAddresses(machine, leases);
  if (error !== undefined) throw error;
}
