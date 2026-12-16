import { messagingServices } from "../../../shared/model/managedIntegrations";
import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";
import { remoteRequest } from "../../connections/public/connections";
import { REMOTE_INBOX_PROVIDERS, type RemoteInboxProvider } from "../../inbox/public/remoteInbox";
import type { RemoteMcpConfigTarget } from "./mcpConfigTarget";

export type ManagedIntegrationId = RemoteInboxProvider | (typeof messagingServices)[number];

export const MANAGED_INTEGRATION_IDS: readonly ManagedIntegrationId[] = [
  ...REMOTE_INBOX_PROVIDERS,
  ...messagingServices,
];

const MANAGED_INTEGRATION_SET = new Set<string>(MANAGED_INTEGRATION_IDS);

/** Matches the remote desktop's provider status freshness window. */
export const REMOTE_MANAGED_INTEGRATIONS_TTL_MS = 60_000;
/** Bound waiting for the remote desktop heartbeat before failing closed. */
export const REMOTE_MANAGED_INTEGRATIONS_TIMEOUT_MS = 15_000;
const CACHE_LIMIT = 32;

export type RemoteManagedIntegrationsOutcome =
  | { kind: "ready"; providers: ManagedIntegrationId[] }
  | { kind: "unavailable"; providers: [] }
  | { kind: "error"; providers: [] }
  | { kind: "aborted"; providers: [] };

type CachedEntry = {
  providers: ManagedIntegrationId[];
  fetchedAt: number;
};

const cache = new Map<string, CachedEntry>();

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Scope key bound to one trusted remote Host (`machineId` + `environmentId`) and either global
 * scope or one registered project (`projectId`). Returns `null` when scope identity is incomplete.
 */
export function remoteManagedIntegrationsScopeKey(
  remote: RemoteMcpConfigTarget,
  globalOnly: boolean,
): string | null {
  const machineId = remote.machineId.trim();
  const environmentId = remote.environmentId?.trim() ?? "";
  if (!machineId || !environmentId) return null;
  if (globalOnly) return JSON.stringify([machineId, environmentId, "global", null]);
  const projectId = remote.projectId?.trim() ?? "";
  if (!projectId) return null;
  return JSON.stringify([machineId, environmentId, "project", projectId]);
}

/**
 * Extract only allowlisted, connected provider IDs from a remote providers reply.
 * Strips all extra fields so secrets or account identifiers can never enter state or UI.
 * Returns `null` when the reply is not a valid provider list.
 */
export function parseManagedIntegrationProviders(result: unknown): ManagedIntegrationId[] | null {
  if (!Array.isArray(result)) return null;
  const connected = new Set<ManagedIntegrationId>();
  for (const row of result) {
    if (!isPlainRecord(row)) continue;
    if (typeof row.provider !== "string" || !MANAGED_INTEGRATION_SET.has(row.provider)) continue;
    if (row.connected !== true || row.experimentalDisabled === true) continue;
    connected.add(row.provider as ManagedIntegrationId);
  }
  return MANAGED_INTEGRATION_IDS.filter((id) => connected.has(id));
}

export function getCachedRemoteManagedIntegrations(
  scopeKey: string,
  now = monotonicNow(),
): ManagedIntegrationId[] | undefined {
  const entry = cache.get(scopeKey);
  if (!entry) return undefined;
  if (elapsedSince(entry.fetchedAt, now) >= REMOTE_MANAGED_INTEGRATIONS_TTL_MS) {
    cache.delete(scopeKey);
    return undefined;
  }
  return [...entry.providers];
}

export function setCachedRemoteManagedIntegrations(
  scopeKey: string,
  providers: readonly ManagedIntegrationId[],
  now = monotonicNow(),
): void {
  cache.delete(scopeKey);
  cache.set(scopeKey, { providers: [...providers], fetchedAt: now });
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export function deleteCachedRemoteManagedIntegrations(scopeKey: string): void {
  cache.delete(scopeKey);
}

/** Drop every cached scope belonging to this trusted remote Host. */
export function invalidateRemoteManagedIntegrations(remote: RemoteMcpConfigTarget): void {
  const machineId = remote.machineId.trim();
  const environmentId = remote.environmentId?.trim() ?? "";
  if (!machineId || !environmentId) return;
  const prefix = `${JSON.stringify([machineId, environmentId]).slice(0, -1)},`;
  for (const key of cache.keys()) {
    if (key.startsWith(prefix)) cache.delete(key);
  }
}

export function clearRemoteManagedIntegrationsCache(): void {
  cache.clear();
}

function createRequestId(): string {
  const raw =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `mcp_managed_${raw.replace(/[^A-Za-z0-9_-]/g, "")}`.slice(0, 120);
}

function defaultPollDelayMs(poll: number): number {
  return Math.min(1_000, 250 + poll * 250);
}

function pause(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export type DiscoverRemoteManagedIntegrationsOptions = {
  globalOnly: boolean;
  interactive?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  pollDelayMs?: (poll: number) => number;
  now?: () => number;
};

/**
 * Discover connected managed integrations on a paired remote Host via the existing owner-auth
 * `inbox.provider.*` API (`status` -> `request` with `action: "providers", managed: true` ->
 * `result`). Never falls back to local desktop state and never retains secrets or account IDs.
 */
export async function discoverRemoteManagedIntegrations(
  remote: RemoteMcpConfigTarget,
  options: DiscoverRemoteManagedIntegrationsOptions,
): Promise<RemoteManagedIntegrationsOutcome> {
  const {
    globalOnly,
    interactive = false,
    signal,
    timeoutMs = REMOTE_MANAGED_INTEGRATIONS_TIMEOUT_MS,
    pollDelayMs = defaultPollDelayMs,
    now = monotonicNow,
  } = options;
  if (!remoteManagedIntegrationsScopeKey(remote, globalOnly))
    return { kind: "unavailable", providers: [] };
  if (signal?.aborted) return { kind: "aborted", providers: [] };

  const machineId = remote.machineId.trim();
  const environmentId = remote.environmentId!.trim();
  const projectId = globalOnly ? undefined : remote.projectId!.trim();

  const send = <T>(method: string, params: Record<string, unknown>) =>
    remoteRequest<T>(machineId, method, params, false, interactive, environmentId);

  try {
    const status = await send<unknown>("inbox.provider.status", {});
    if (signal?.aborted) return { kind: "aborted", providers: [] };
    if (!isPlainRecord(status) || status.available !== true)
      return { kind: "unavailable", providers: [] };

    const requestId = createRequestId();
    const startedAt = now();
    let receipt = await send<unknown>("inbox.provider.request", {
      requestId,
      action: "providers",
      managed: true,
      ...(projectId ? { projectId } : {}),
    });
    if (signal?.aborted) return { kind: "aborted", providers: [] };

    let polls = 0;
    while (isPlainRecord(receipt) && (receipt.state === "queued" || receipt.state === "running")) {
      if (elapsedSince(startedAt, now()) >= timeoutMs) return { kind: "error", providers: [] };
      const continued = await pause(pollDelayMs(polls++), signal);
      if (!continued || signal?.aborted) return { kind: "aborted", providers: [] };
      receipt = await send<unknown>("inbox.provider.result", { requestId });
      if (signal?.aborted) return { kind: "aborted", providers: [] };
    }

    if (!isPlainRecord(receipt) || receipt.state !== "completed")
      return { kind: "error", providers: [] };
    const providers = parseManagedIntegrationProviders(receipt.result);
    if (providers === null) return { kind: "error", providers: [] };
    return { kind: "ready", providers };
  } catch {
    if (signal?.aborted) return { kind: "aborted", providers: [] };
    return { kind: "error", providers: [] };
  }
}
