import { invoke } from "@tauri-apps/api/core";
import { openExternal } from "../../../platform/tauri/openExternal";
import { pathKey } from "../../../shared/lib/paths";
import {
  cachedRemoteCapabilities,
  loadRemoteCapabilities,
  remoteRequest,
} from "../../connections/public/connections";
import type { RemoteMachine } from "../../connections";
import { isLocalSyncMachine } from "../../connections/public/localSync";
import { readRemoteConnection } from "../../connections/public/remoteHealth";

/** Hosts that list sessions' sign-in requests for the owner's devices to claim. */
export const MCP_SIGN_IN_REQUESTS_CAPABILITY = "mcp.oauth.pending.v1";

/** A session's request as the Host lists it: no path, no state, no credential. */
export type McpSignInRequest = {
  id: string;
  /** The connection's Hub name. */
  server: string;
  /** The host name the sign-in goes to; older Hosts omit it. */
  serverHost?: string;
  /** A repository or project file defines the connection; older Hosts omit it. */
  projectFileSource?: boolean;
  projectId?: string;
  projectName?: string;
  projectCwd?: string;
  sessionId: string;
  sessionTitle?: string;
  createdAt: number;
  expiresAt: number;
};

export type McpSignInClaim =
  | {
      status: "claimed";
      id: string;
      name: string;
      projectId?: string;
      mode: "relay" | "paste";
      expiresAt: number;
    }
  | { status: "closed" };

/** The Host that holds a request. `local` is this computer's own Host. */
export type McpSignInHost = { machineId: string; environmentId: string; local: boolean };

const REACHABLE = new Set(["connected", "connecting", "outdated-host"]);

/**
 * Reachable Hosts that offer `capability`. A connected Host whose capabilities are not known yet
 * is asked for them, so the next read knows whether to include it.
 */
export function hostsOffering(
  machines: readonly RemoteMachine[],
  capability: string,
): McpSignInHost[] {
  return machines.flatMap((machine) => {
    const capabilities = cachedRemoteCapabilities(machine.environmentId);
    const status = readRemoteConnection(machine.environmentId).status;
    if (!REACHABLE.has(status)) return [];
    if (!capabilities) {
      if (status === "connected")
        void loadRemoteCapabilities(machine.environmentId).catch(() => undefined);
      return [];
    }
    if (!capabilities.includes(capability)) return [];
    return [
      {
        machineId: machine.id,
        environmentId: machine.environmentId,
        local: isLocalSyncMachine(machine),
      },
    ];
  });
}
export type McpSignInEntry = McpSignInRequest & { host: McpSignInHost };

export type HostRequest = (method: string, data: Record<string, unknown>) => Promise<unknown>;

/** Calls one Host the way MCP Settings does for it: bound to its environment when remote. */
export function hostRequest(host: McpSignInHost, interactive = true): HostRequest {
  return (method, data) =>
    host.local
      ? remoteRequest(host.machineId, method, data)
      : remoteRequest(host.machineId, method, data, false, interactive, host.environmentId);
}

export type HostSignInStatus = "success" | "cancelled" | "failure";
/**
 * `opened`: the Host receives the provider's redirect itself and finishes on its own.
 * `outdated`: the Host cannot relay the redirect to this desktop. `aborted`: the caller stopped.
 */
export type HostSignInOutcome = HostSignInStatus | "opened" | "outdated" | "aborted";

/**
 * Runs one Host-held sign-in from this desktop: start it, open the provider's page and, for a
 * Host on another computer, receive the redirect on a loopback port here and relay it. Aborting
 * cancels the Host's attempt and frees the port. Throws when the sign-in could not start.
 */
export async function runHostSignIn(options: {
  request: HostRequest;
  /** The Host runs on another computer. */
  relay: boolean;
  name: string;
  /** The sign-in scope: `projectId`, a local `cwd`, or nothing for a user-level connection. */
  params: Record<string, unknown>;
  signal: AbortSignal;
  /** The provider's page is open in the owner's browser. */
  onOpened?: () => void;
  /** The browser came back; the Host is finishing. */
  onReturned?: () => void;
  /** Cancelling the Host's attempt after an abort failed. */
  onCancelFailed?: () => void;
}): Promise<HostSignInOutcome> {
  const { request, relay, name, params, signal } = options;
  let closeCallback: (() => Promise<unknown>) | undefined;
  let cancelHost: (() => Promise<unknown>) | undefined;
  const cancel = () => {
    void closeCallback?.();
    void cancelHost?.().catch(() => options.onCancelFailed?.());
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    if (signal.aborted) return "aborted";
    const binding = relay
      ? await invoke<{ id: string; port: number }>("mcp_oauth_callback_bind")
      : undefined;
    if (binding) {
      let closing: Promise<unknown> | undefined;
      closeCallback = () =>
        (closing ??= invoke("mcp_oauth_callback_cancel", { id: binding.id }).catch(
          () => undefined,
        ));
    }
    if (signal.aborted) return "aborted";
    const { authorizationUrl } = (await request("mcp.oauth.start", {
      name,
      ...params,
      ...(binding && { callbackPort: binding.port }),
    })) as { authorizationUrl: string };
    const authorization = new URL(authorizationUrl);
    const state = authorization.searchParams.get("state");
    if (!state) throw new Error("MCP sign-in is missing its callback state.");
    cancelHost = () => request("mcp.oauth.cancel", { name, ...params, state });
    if (signal.aborted) {
      cancel();
      return "aborted";
    }
    if (
      binding &&
      authorization.searchParams.get("redirect_uri") !== `http://127.0.0.1:${binding.port}/callback`
    ) {
      await cancelHost().catch(() => undefined);
      return signal.aborted ? "aborted" : "outdated";
    }
    await openExternal(authorizationUrl);
    if (signal.aborted) return "aborted";
    options.onOpened?.();
    if (!binding) return "opened";
    const result = await invoke<{ state: string; code?: string; error?: string }>(
      "mcp_oauth_callback_wait",
      { id: binding.id, state },
    );
    if (signal.aborted) return "aborted";
    options.onReturned?.();
    const { status } = (await request("mcp.oauth.complete", { name, ...params, ...result })) as {
      status: HostSignInStatus;
    };
    return status;
  } catch (error) {
    if (signal.aborted) return "aborted";
    void cancelHost?.().catch(() => undefined);
    throw error;
  } finally {
    await closeCallback?.();
  }
}

/* Requests waiting on every Host this desktop polls, shared by the app notice and MCP Settings. */

let entries: readonly McpSignInEntry[] = [];
let snapshot = "[]";
const listeners = new Set<() => void>();
/** Requests this desktop claimed or dismissed, kept out of a list that was read before. */
const closed = new Set<string>();

const isRequest = (value: unknown): value is McpSignInRequest => {
  const item = value as McpSignInRequest | null;
  return (
    !!item &&
    typeof item.id === "string" &&
    typeof item.server === "string" &&
    typeof item.sessionId === "string" &&
    Number.isFinite(item.createdAt) &&
    Number.isFinite(item.expiresAt)
  );
};

function publish(next: McpSignInEntry[]) {
  const visible = next.filter((entry) => !closed.has(entry.id));
  const serialized = JSON.stringify(visible);
  if (serialized === snapshot) return;
  snapshot = serialized;
  entries = visible;
  for (const listener of listeners) listener();
}

export function readMcpSignInRequests(): readonly McpSignInEntry[] {
  return entries;
}

export function subscribeMcpSignInRequests(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Reads each Host's waiting requests; a Host that does not answer keeps its last list. */
export async function refreshMcpSignInRequests(hosts: readonly McpSignInHost[]): Promise<void> {
  const lists = await Promise.all(
    hosts.map(async (host) => {
      try {
        const result = (await hostRequest(host, false)("mcp.oauth.pending.list", {})) as {
          requests?: unknown;
        } | null;
        const requests = Array.isArray(result?.requests) ? result.requests.filter(isRequest) : [];
        return requests.map((request): McpSignInEntry => ({ ...request, host }));
      } catch {
        return entries.filter((entry) => entry.host.machineId === host.machineId);
      }
    }),
  );
  publish(lists.flat());
}

/** This desktop claimed or dismissed a request: stop showing it before the next read. */
export function closeMcpSignInRequest(id: string) {
  closed.add(id);
  if (closed.size > 100) closed.delete(closed.values().next().value!);
  publish([...entries]);
}

/** Claims a request on its Host; the first device wins and everyone else is told `closed`. */
export async function claimMcpSignInRequest(entry: McpSignInEntry): Promise<McpSignInClaim> {
  const claim = (await hostRequest(entry.host)("mcp.oauth.pending.claim", {
    id: entry.id,
  })) as McpSignInClaim;
  closeMcpSignInRequest(entry.id);
  return claim;
}

/** Declines a request for every device, so the Host never opens its own browser for it. */
export async function dismissMcpSignInRequest(entry: McpSignInEntry): Promise<void> {
  await hostRequest(entry.host)("mcp.oauth.pending.dismiss", { id: entry.id });
  closeMcpSignInRequest(entry.id);
}

/**
 * The requests MCP Settings shows on its rows: same Host, same sign-in scope. A remote view
 * names its project by ID, a local one by folder; the user-level view shows user-level requests.
 */
export function requestsForScope(
  all: readonly McpSignInEntry[],
  scope: { remote?: { machineId: string; projectId?: string }; cwd?: string },
): McpSignInEntry[] {
  return all.filter((entry) =>
    scope.remote
      ? entry.host.machineId === scope.remote.machineId &&
        (scope.cwd
          ? !!entry.projectId && entry.projectId === scope.remote.projectId
          : !entry.projectId)
      : entry.host.local &&
        (scope.cwd
          ? !!entry.projectCwd && pathKey(entry.projectCwd) === pathKey(scope.cwd)
          : !entry.projectId),
  );
}

/** Test seam: forget every listed and closed request. */
export function resetMcpSignInRequests() {
  closed.clear();
  snapshot = "[]";
  entries = [];
}
