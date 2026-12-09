import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

/** User-visible failures of the SSH device host. Messages are fixed; no remote output is echoed. */
export const SSH_ERROR_MESSAGES = {
  DEVICE_SSH_CLIENT_MISSING: "Install the OpenSSH client on this computer.",
  DEVICE_SSH_NEEDS_DESKTOP: "Open Bycoda on this computer to supply the saved server.",
  DEVICE_SSH_HOST_KEY: "Unknown or changed host key. Connect once from Servers and verify it.",
  DEVICE_SSH_AUTH: "The key was refused or needs a passphrase. Load it in the ssh agent.",
  DEVICE_SSH_UNREACHABLE: "Could not reach the server (resolve, connect or timeout).",
  DEVICE_SSH_NODE: "Node 22.12 or newer with npm was not found on the server.",
  DEVICE_SSH_BOOTSTRAP: "Could not install the device runner (space, permissions, digest).",
  DEVICE_SSH_DISCONNECTED: "Connection lost; the last action may not have run.",
  DEVICE_SSH_ROUTE_UNSUPPORTED: "This server's routing or shell is not supported for devices.",
  DEVICE_SSH_ENDPOINT_INVALID: "The saved server has an invalid SSH address.",
  DEVICE_SSH_SOURCE_LIMIT: "At most eight SSH device sources can be saved.",
  DEVICE_SOURCE_UNKNOWN: "This device source is not saved on this Host.",
} as const;
export type SshErrorCode = keyof typeof SSH_ERROR_MESSAGES;

export class SshDeviceError extends Error {
  readonly code: SshErrorCode;
  constructor(code: SshErrorCode, message: string = SSH_ERROR_MESSAGES[code]) {
    super(`${code}: ${message}`);
    this.name = "SshDeviceError";
    this.code = code;
  }
}

/** Failures a person has to fix; a background reconnect would only repeat them. */
export const SSH_PERMANENT_CODES: ReadonlySet<SshErrorCode> = new Set([
  "DEVICE_SSH_CLIENT_MISSING",
  "DEVICE_SSH_NEEDS_DESKTOP",
  "DEVICE_SSH_HOST_KEY",
  "DEVICE_SSH_AUTH",
  "DEVICE_SSH_NODE",
  "DEVICE_SSH_ROUTE_UNSUPPORTED",
  "DEVICE_SSH_ENDPOINT_INVALID",
]);

export interface SshDeviceEndpoint {
  host: string;
  user?: string;
  port?: number;
  identityFile?: string;
  certificateFile?: string;
  jumps?: { host: string; user?: string; port?: number }[];
}

const MAX_JUMPS = 8;
const HOST_PATTERN = /^[A-Za-z0-9[][A-Za-z0-9._:[\]-]{0,254}$/;
const USER_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;
const ENDPOINT_KEYS = new Set(["host", "user", "port", "identityFile", "certificateFile", "jumps"]);
const JUMP_KEYS = new Set(["host", "user", "port"]);
const invalid = () => new SshDeviceError("DEVICE_SSH_ENDPOINT_INVALID");
const unsupported = () => new SshDeviceError("DEVICE_SSH_ROUTE_UNSUPPORTED");

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}
function host(value: unknown): string {
  if (typeof value !== "string" || !HOST_PATTERN.test(value)) throw invalid();
  // Colons or brackets only form a bracketed IPv6 literal such as `[fe80::1]`.
  if (/[:[\]]/.test(value) && !/^\[[0-9A-Fa-f:.]+\]$/.test(value)) throw invalid();
  return value;
}
function user(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !USER_PATTERN.test(value)) throw invalid();
  return value;
}
function port(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 65_535)
    throw invalid();
  return value;
}
/**
 * Absolute POSIX, drive or UNC path without control characters, `%` expansion or quotes. A
 * leading `~/` or `~\` expands to this Host's home directory, where ssh runs.
 */
function keyPath(input: unknown, quoted: boolean): string | undefined {
  if (input === undefined) return undefined;
  const value =
    typeof input === "string" && /^~[\\/]./.test(input) ? join(homedir(), input.slice(2)) : input;
  if (
    typeof value !== "string" ||
    value.length < 2 ||
    value.length > 4096 ||
    value.includes("%") ||
    [...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
    (quoted && value.includes('"')) ||
    !/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(value)
  )
    throw invalid();
  return value;
}

/** Strict structure from the desktop. Anything outside it is refused, never forwarded. */
export function parseSshEndpoint(value: unknown): SshDeviceEndpoint {
  const input = record(value);
  for (const key of Object.keys(input)) if (!ENDPOINT_KEYS.has(key)) throw unsupported();
  const endpoint: SshDeviceEndpoint = { host: host(input.host) };
  const endpointUser = user(input.user);
  if (endpointUser) endpoint.user = endpointUser;
  const endpointPort = port(input.port);
  if (endpointPort) endpoint.port = endpointPort;
  const identity = keyPath(input.identityFile, false);
  if (identity) endpoint.identityFile = identity;
  const certificate = keyPath(input.certificateFile, true);
  if (certificate) endpoint.certificateFile = certificate;
  if (input.jumps !== undefined) {
    if (!Array.isArray(input.jumps) || input.jumps.length > MAX_JUMPS) throw invalid();
    endpoint.jumps = input.jumps.map((entry) => {
      const hop = record(entry);
      for (const key of Object.keys(hop)) if (!JUMP_KEYS.has(key)) throw unsupported();
      const hopUser = user(hop.user);
      const hopPort = port(hop.port);
      return {
        host: host(hop.host),
        ...(hopUser ? { user: hopUser } : {}),
        ...(hopPort ? { port: hopPort } : {}),
      };
    });
  }
  return endpoint;
}

/** One policy for every device-host ssh run, mirroring the desktop's `connection_args`. */
const POLICY_OPTIONS = [
  "BatchMode=yes",
  "StrictHostKeyChecking=yes",
  "ForwardAgent=no",
  "ForwardX11=no",
  "PermitLocalCommand=no",
  "ControlMaster=no",
  "ControlPath=none",
  "ClearAllForwardings=yes",
  "ServerAliveInterval=10",
  "ServerAliveCountMax=3",
  "ConnectTimeout=15",
];
/** ssh.exe and OpenSSH both accept forward slashes; quoting backslashes would collapse them. */
const nativePath = (path: string) => path.replace(/\\/g, "/");
const bareHost = (value: string) => (value.startsWith("[") ? value.slice(1, -1) : value);
function jumpTarget(hop: { host: string; user?: string; port?: number }): string {
  return `${hop.user ? `${hop.user}@` : ""}${hop.host}${hop.port ? `:${hop.port}` : ""}`;
}

/** Arguments up to and including `-T`; the destination and remote command follow `--`. */
export function sshConnectionArgs(endpoint: SshDeviceEndpoint): string[] {
  const args = ["-F", "none"];
  for (const option of POLICY_OPTIONS) args.push("-o", option);
  args.push("-p", String(endpoint.port ?? 22));
  if (endpoint.user) args.push("-l", endpoint.user);
  if (endpoint.identityFile)
    args.push("-o", "IdentitiesOnly=yes", "-i", nativePath(endpoint.identityFile));
  if (endpoint.certificateFile)
    args.push("-o", `CertificateFile="${nativePath(endpoint.certificateFile)}"`);
  if (endpoint.jumps?.length) args.push("-J", endpoint.jumps.map(jumpTarget).join(","));
  else args.push("-o", "ProxyCommand=none");
  args.push("-T");
  return args;
}

/** Full argument array. `remoteCommand` must be a constant or built only from validated hex. */
export function sshInvocationArgs(endpoint: SshDeviceEndpoint, remoteCommand: string): string[] {
  return [...sshConnectionArgs(endpoint), "--", bareHost(endpoint.host), remoteCommand];
}

/** No prompt can appear: askpass is never used and the child has no terminal. */
export function sshChildEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...base };
  delete env.SSH_ASKPASS;
  env.SSH_ASKPASS_REQUIRE = "never";
  return env;
}

/** `ssh` from PATH, then the Windows OpenSSH folder. Throws `DEVICE_SSH_CLIENT_MISSING`. */
export function findSshClient(
  options: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    exists?: (path: string) => boolean;
  } = {},
): string {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const exists = options.exists ?? existsSync;
  const name = platform === "win32" ? "ssh.exe" : "ssh";
  for (const directory of (env.PATH ?? env.Path ?? "").split(delimiter))
    if (directory && exists(join(directory, name))) return join(directory, name);
  if (platform === "win32") {
    const fallback = join(env.SystemRoot ?? "C:\\Windows", "System32", "OpenSSH", "ssh.exe");
    if (exists(fallback)) return fallback;
  }
  throw new SshDeviceError("DEVICE_SSH_CLIENT_MISSING");
}

/** Ordered: a host-key or authentication line wins over the generic "connection closed". */
const STDERR_CLASSES: [SshErrorCode, RegExp][] = [
  [
    "DEVICE_SSH_HOST_KEY",
    /host key verification failed|remote host identification has changed|no (?:\w+ )?host key is known|host key for .* has changed/i,
  ],
  [
    "DEVICE_SSH_AUTH",
    /permission denied|no more authentication methods|too many authentication failures|authentication failed|incorrect passphrase|agent refused|sign_and_send_pubkey|load key .*: (?:invalid format|bad passphrase)/i,
  ],
  [
    "DEVICE_SSH_UNREACHABLE",
    /could not resolve hostname|name or service not known|nodename nor servname|connection refused|connection timed out|operation timed out|no route to host|network is unreachable|connection reset|connection closed by|kex_exchange_identification|banner exchange|timed out|connect to host/i,
  ],
];

/**
 * Maps one failed ssh run to a user-visible code from its exit status and stderr.
 * `bootstrap` runs that exit with a remote status (not 255) are device-runner install failures.
 */
export function classifySshFailure(
  stderr: string,
  exitCode: number | null,
  stage: "connect" | "bootstrap" = "connect",
): SshDeviceError {
  for (const [code, pattern] of STDERR_CLASSES)
    if (pattern.test(stderr)) return new SshDeviceError(code);
  if (stage === "bootstrap" && exitCode !== 255) return new SshDeviceError("DEVICE_SSH_BOOTSTRAP");
  return new SshDeviceError(
    exitCode === 255 ? "DEVICE_SSH_UNREACHABLE" : "DEVICE_SSH_DISCONNECTED",
  );
}

/** Spawn failures: a missing client is its own code, everything else is unreachable. */
export function classifySpawnError(cause: unknown): SshDeviceError {
  return (cause as NodeJS.ErrnoException)?.code === "ENOENT"
    ? new SshDeviceError("DEVICE_SSH_CLIENT_MISSING")
    : new SshDeviceError("DEVICE_SSH_UNREACHABLE");
}

/** Source identity: `ssh:` plus 16 hex digits of the saved server's digest. */
export const SSH_SOURCE_ID_PATTERN = /^ssh:[a-f0-9]{16}$/;
const COMPOSITE_PATTERN = /^(ssh:[a-f0-9]{16}):(.{1,200})$/s;
export const isSshSourceId = (value: unknown): value is string =>
  typeof value === "string" && SSH_SOURCE_ID_PATTERN.test(value);
export function sshSourceIdFor(serverId: string): string {
  return `ssh:${createHash("sha256").update(serverId).digest("hex").slice(0, 16)}`;
}
export const compositeDeviceId = (sourceId: string, remoteId: string) => `${sourceId}:${remoteId}`;
/** `undefined` for a plain (local) device id. */
export function parseCompositeDeviceId(
  value: unknown,
): { sourceId: string; remoteId: string } | undefined {
  if (typeof value !== "string") return undefined;
  const match = COMPOSITE_PATTERN.exec(value);
  return match ? { sourceId: match[1], remoteId: match[2] } : undefined;
}
export const isCompositeDeviceId = (value: unknown): boolean =>
  parseCompositeDeviceId(value) !== undefined;
