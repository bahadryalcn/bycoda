import { invoke, isTauri } from "@tauri-apps/api/core";
import { t } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import {
  hostToolRequest,
  hostToolSupports,
  SSH_DEVICE_SOURCES_CAPABILITY,
} from "../../connections/public/hostFeatureClient";
import { LOCAL_HOST_REACHABLE_EVENT } from "../../connections/public/serverInventory";
import type { ServerRecord, SshEndpoint } from "../../connections/public/serverInventory";
import { previewSshConfiguration } from "../../connections/public/serverInventory";

export { SSH_DEVICE_SOURCES_CAPABILITY };

/** Most saved SSH device sources the Host keeps. */
export const SSH_DEVICE_SOURCE_LIMIT = 8;
const LOCAL = { kind: "local" } as const;

export type SshDeviceSourceState =
  | "needsDesktop"
  | "disconnected"
  | "connecting"
  | "connected"
  | "error";
export type SshDeviceSource = {
  id: string;
  serverId: string;
  name: string;
  state: SshDeviceSourceState;
  error?: { code: string; message: string };
  platforms?: { ios: boolean; android: boolean };
};
export type SshDeviceJump = { host: string; user?: string; port?: number };
export type SshDeviceEndpoint = {
  host: string;
  user?: string;
  port?: number;
  identityFile?: string;
  certificateFile?: string;
  jumps?: SshDeviceJump[];
};

/** Why a saved server cannot back a device source on this computer. */
export type SshRouteRefusal =
  | "notSsh"
  | "noEndpoint"
  | "configurationError"
  | "jumpPolicies"
  | "httpProxy"
  | "powershell"
  | "invalidJump";
export type SshEndpointMapping =
  | { ok: true; endpoint: SshDeviceEndpoint }
  | { ok: false; refusal: SshRouteRefusal };

/**
 * A jump stored as `[user@]host[:port]` or `[user@][v6][:port]`. The saved-server validator already
 * bounds these, so anything it would refuse is refused here too instead of guessed.
 */
function parseJump(value: string): SshDeviceJump | undefined {
  const at = value.lastIndexOf("@");
  const user = at >= 0 ? value.slice(0, at) : undefined;
  const address = at >= 0 ? value.slice(at + 1) : value;
  let host = address;
  let portText: string | undefined;
  if (address.startsWith("[")) {
    const end = address.indexOf("]");
    if (end < 0) return undefined;
    host = address.slice(0, end + 1);
    const tail = address.slice(end + 1);
    if (tail) {
      if (!tail.startsWith(":")) return undefined;
      portText = tail.slice(1);
    }
  } else if (address.split(":").length === 2) {
    [host, portText] = address.split(":") as [string, string];
  } else if (address.includes(":")) {
    return undefined;
  }
  const port = portText === undefined ? undefined : Number(portText);
  if (
    !host ||
    (user !== undefined && !user) ||
    (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535))
  )
    return undefined;
  return { host, ...(user ? { user } : {}), ...(port !== undefined ? { port } : {}) };
}

/** The Host refuses colons outside brackets, so a bare IPv6 address is bracketed. */
const bracketIpv6 = (host: string) =>
  host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;

/**
 * Maps a saved server's effective endpoint to what the Host needs, or names why it cannot.
 * `shellKind` is the resolved remote shell; PowerShell servers are refused because the runner
 * speaks POSIX `sh`. Per-hop jump policies and HTTP proxy routes carry settings the Host cannot
 * rebuild. Tunnel or LAN ingress and paired phones are Host connections, not saved SSH servers, so
 * they never reach this mapping.
 */
export function mapSshDeviceEndpoint(
  server: Pick<
    ServerRecord,
    "kind" | "sshEndpoint" | "effectiveSshEndpoint" | "configurationError"
  >,
  shellKind?: "posix" | "powershell" | null,
): SshEndpointMapping {
  if (server.kind !== "ssh") return { ok: false, refusal: "notSsh" };
  if (server.configurationError) return { ok: false, refusal: "configurationError" };
  const source: SshEndpoint | undefined = server.effectiveSshEndpoint ?? server.sshEndpoint;
  if (!source?.host) return { ok: false, refusal: "noEndpoint" };
  if (source.jumpPolicies?.length) return { ok: false, refusal: "jumpPolicies" };
  if (source.httpProxy) return { ok: false, refusal: "httpProxy" };
  if (shellKind === "powershell") return { ok: false, refusal: "powershell" };
  const rawJumps = [...(source.jumpHost ? [source.jumpHost] : []), ...(source.jumpHosts ?? [])];
  const jumps: SshDeviceJump[] = [];
  for (const raw of rawJumps) {
    const jump = parseJump(raw);
    if (!jump) return { ok: false, refusal: "invalidJump" };
    jumps.push(jump);
  }
  if (jumps.length > 8) return { ok: false, refusal: "invalidJump" };
  return {
    ok: true,
    endpoint: {
      host: bracketIpv6(source.host),
      ...(source.user ? { user: source.user } : {}),
      ...(source.port ? { port: source.port } : {}),
      ...(source.identityFile ? { identityFile: source.identityFile } : {}),
      ...(source.certificateFile ? { certificateFile: source.certificateFile } : {}),
      ...(jumps.length ? { jumps } : {}),
    },
  };
}

export function sshRouteRefusalText(refusal: SshRouteRefusal): string {
  switch (refusal) {
    case "notSsh":
      return t("This server runs bycoda Host. Add it as a Host machine instead.");
    case "noEndpoint":
      return t("This server has no saved SSH address.");
    case "configurationError":
      return t("Invalid configuration");
    case "jumpPolicies":
      return t("Per-hop jump host settings are not supported for devices.");
    case "httpProxy":
      return t("HTTP proxy routes are not supported for devices.");
    case "powershell":
      return t("PowerShell servers are not supported for devices.");
    case "invalidJump":
      return t("This server's jump hosts could not be read.");
  }
}

/** The shell is a group default the saved record does not carry, so read the resolved preview. */
export async function resolveSshDeviceEndpoint(server: ServerRecord): Promise<SshEndpointMapping> {
  if (server.configurationError) return { ok: false, refusal: "configurationError" };
  const inheritance = server.metadata.sshInheritance ?? null;
  const shellKind = inheritance
    ? (await previewSshConfiguration(server.id, inheritance, true)).configuration.shellKind
    : undefined;
  return mapSshDeviceEndpoint(server, shellKind);
}

/** The label under a source row's error: the Host's code mapped to clear copy. */
export function sshDeviceErrorText(error: { code: string; message: string }): string {
  switch (error.code) {
    case "DEVICE_SSH_CLIENT_MISSING":
      return t("Install the OpenSSH client on this computer.");
    case "DEVICE_SSH_NEEDS_DESKTOP":
      return t("Open bycoda on this computer to supply the saved server.");
    case "DEVICE_SSH_HOST_KEY":
      return t("Unknown or changed host key. Connect once from Servers and verify it.");
    case "DEVICE_SSH_AUTH":
      return t("The key was refused or needs a passphrase. Load it in the ssh agent.");
    case "DEVICE_SSH_UNREACHABLE":
      return t("Could not reach the server (resolve, connect or timeout).");
    case "DEVICE_SSH_NODE":
      return t("Node 22.12 or newer with npm was not found on the server.");
    case "DEVICE_SSH_BOOTSTRAP":
      return t("Could not install the device runner (space, permissions, digest).");
    case "DEVICE_SSH_DISCONNECTED":
      return t("Connection lost; the last action may not have run.");
    case "DEVICE_SSH_ROUTE_UNSUPPORTED":
      return t("This server's routing or shell is not supported for devices.");
    default:
      // Remote simulator and SDK errors pass through from the Host unchanged.
      return error.message;
  }
}

export function sshDeviceStateText(source: SshDeviceSource): string {
  switch (source.state) {
    case "connected":
      return t("Connected");
    case "connecting":
      return t("Connecting…");
    case "needsDesktop":
      return t("Waiting for this computer");
    case "disconnected":
      return t("Not connected");
    case "error":
      return source.error ? sshDeviceErrorText(source.error) : t("Connection failed");
  }
}

/** `user@host` of a saved SSH server, as the Servers screen names its destination. */
export function sshServerAddress(
  server: Pick<ServerRecord, "sshEndpoint" | "effectiveSshEndpoint">,
) {
  const endpoint = server.effectiveSshEndpoint ?? server.sshEndpoint;
  if (!endpoint) return "";
  return endpoint.user ? `${endpoint.user}@${endpoint.host}` : endpoint.host;
}

/** Whether this computer's Host advertises SSH device sources. */
export function sshDeviceSourcesSupported(): Promise<boolean> {
  if (!isTauri()) return Promise.resolve(false);
  return hostToolSupports("", LOCAL, SSH_DEVICE_SOURCES_CAPABILITY);
}

const request = <T>(method: string, params: Record<string, unknown> = {}) =>
  hostToolRequest<T>("", SSH_DEVICE_SOURCES_CAPABILITY, method, params, LOCAL);

export async function listSshDeviceSources(): Promise<SshDeviceSource[]> {
  return (await request<{ sources: SshDeviceSource[] }>("devices.sources.list")).sources;
}
export async function saveSshDeviceSource(serverId: string, name: string) {
  return (await request<{ source: SshDeviceSource }>("devices.sources.save", { serverId, name }))
    .source;
}
export async function removeSshDeviceSource(id: string): Promise<void> {
  await request("devices.sources.remove", { id });
}
export async function connectSshDeviceSource(id: string, endpoint: SshDeviceEndpoint) {
  return (await request<{ source: SshDeviceSource }>("devices.sources.connect", { id, endpoint }))
    .source;
}

/** Saved SSH servers, newest inventory read; devices need a plain SSH route. */
export function listSavedSshServers(): Promise<ServerRecord[]> {
  return invoke<ServerRecord[]>("server_inventory_list").then((servers) =>
    servers.filter((server) => server.kind === "ssh"),
  );
}

/** Resolves a saved server and sends its endpoint to the Host; a refusal comes back as text. */
export async function connectSavedServer(
  source: SshDeviceSource,
  servers: readonly ServerRecord[],
): Promise<{ source?: SshDeviceSource; problem?: string }> {
  const server = servers.find((entry) => entry.id === source.serverId);
  if (!server) return { problem: t("The saved server was removed. Remove this source too.") };
  const mapped = await resolveSshDeviceEndpoint(server);
  if (!mapped.ok) return { problem: sshRouteRefusalText(mapped.refusal) };
  return { source: await connectSshDeviceSource(source.id, mapped.endpoint) };
}

/**
 * Hands the endpoint of every saved source in state `needsDesktop` to the Host, which keeps it
 * only in memory. Concurrent callers share one run. It returns the sources as the Host now
 * reports them, plus per-source problems this computer found before sending.
 */
export type SshHandoffResult = {
  sources: SshDeviceSource[];
  problems: Record<string, string>;
  /** Saved SSH servers, for `user@host` labels and the Add source picker. */
  servers: ServerRecord[];
};
let handoff: Promise<SshHandoffResult | undefined> | undefined;
export function supplySshDeviceSources(): Promise<SshHandoffResult | undefined> {
  handoff ??= (async () => {
    if (!(await sshDeviceSourcesSupported())) return undefined;
    let sources = await listSshDeviceSources();
    const waiting = sources.filter((source) => source.state === "needsDesktop");
    const problems: Record<string, string> = {};
    const servers = await listSavedSshServers().catch(() => []);
    if (waiting.length) {
      for (const source of waiting) {
        try {
          const result = await connectSavedServer(source, servers);
          if (result.problem) problems[source.id] = result.problem;
          if (result.source)
            sources = sources.map((entry) => (entry.id === source.id ? result.source! : entry));
        } catch (reason) {
          problems[source.id] = errorText(reason);
        }
      }
    }
    return { sources, problems, servers };
  })().finally(() => {
    handoff = undefined;
  });
  return handoff;
}

/** The local Host answered after being down: its sources lost their in-memory endpoints. */
let handoffInstalled = false;
/** Idempotent; the app calls it once so every local Host connect resupplies sources. */
export function installSshDeviceSourceHandoff(): void {
  if (handoffInstalled || typeof window === "undefined") return;
  handoffInstalled = true;
  window.addEventListener(LOCAL_HOST_REACHABLE_EVENT, () => {
    void supplySshDeviceSources().catch(() => undefined);
  });
}
