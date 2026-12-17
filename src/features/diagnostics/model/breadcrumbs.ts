import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";
import { recordUiLog } from "./uiLogBuffer";

/** Screen changes: the view name and, for Settings, the section. Never titles or paths. */
export function recordNavigation(view: string, detail?: string): void {
  recordUiLog("info", "ui.nav", view, detail ? { section: detail } : undefined);
}

/** A Host connection status change, as the connections feature classifies it. */
export function recordHostConnection(status: string, previous?: string): void {
  recordUiLog(status === "connected" ? "info" : "warn", "ui.host", `connection ${status}`, {
    status,
    ...(previous ? { from: previous } : {}),
  });
}

const CODE = /^[A-Za-z0-9_.:-]{1,48}$/;
const HOST_REFUSAL_CODE =
  /^Host rejected request: \[(HOST_STOPPING|HOST_RPC_DEADLINE|HOST_DB_CLOSING|REQUEST_CANCELLED|RPC_WS_RETRYABLE|PROVIDER_BINARY_UNAVAILABLE|TOO_MANY_PATHS)\] /u;
const LEGACY_MISSING_PROVIDER =
  /^Host rejected request: [a-z]+ is not installed on this host or is missing from its PATH\. Install its native CLI or standard npm package\.$/u;

/** A short machine-readable reason: an error code, else its class name, never its message. */
export function rpcErrorCode(error: unknown): string {
  if (typeof error === "string") {
    // Native compatibility IPC rejects with text. Only log fixed transport and
    // storage reasons, since an arbitrary prefix or message can contain user data.
    if (error === "Machine is unreachable right now: a connection attempt is in progress.")
      return "SSH_CONNECTING";
    // Fixed refusals for the Host on this computer (`transport_health.rs`).
    if (
      error ===
      "Machine is unreachable. This app is updating bycoda Host on this computer; it answers again in about a minute."
    )
      return "HOST_UPDATING";
    if (
      error ===
      "Machine is unreachable. bycoda Host on this computer is not answering; it may still be starting or it is stopped."
    )
      return "LOCAL_HOST_REFUSED";
    if (error === "Host rejected request: This file no longer exists on this computer.")
      return "FILE_GONE";
    if (error === "Host rejected request: Attachment file is missing on this machine.")
      return "ATTACHMENT_MISSING";
    if (error === "Host rejected request: Invalid attachment ID") return "ATTACHMENT_INVALID_ID";
    if (error === "Host rejected request: Session not found on this machine")
      return "SESSION_NOT_FOUND";
    if (error === "Host rejected request: Session belongs to another project.")
      return "SESSION_PROJECT_MISMATCH";
    if (error === "Host rejected request: Unsupported host method") return "UNSUPPORTED_METHOD";
    if (error === "Host rejected request: Too many paths" || error === "Too many paths")
      return "TOO_MANY_PATHS";
    if (error === "Too many concurrent remote reads") return "TOO_MANY_CONCURRENT_REMOTE_READS";
    if (error === "Shared remote read timed out") return "SHARED_REMOTE_READ_TIMEOUT";
    if (error === "Shared remote read ended") return "SHARED_REMOTE_READ_ENDED";
    if (error === "Machine connection is disabled." || error === "Machine connection is disabled")
      return "RPC_WS_DISABLED";
    // The native WebSocket route wraps the same tunnel refusal as HTTP.
    // Older builds attributed even coordinator backoff to a disabled preference.
    const tunnelError = error.startsWith("RPC_WS_SSH: ")
      ? error.slice("RPC_WS_SSH: ".length)
      : error;
    if (
      tunnelError === "Machine is unreachable. No active SSH tunnel." ||
      tunnelError === "Machine is unreachable. Automatic reconnect is off; reconnect it yourself."
    )
      return "SSH_TUNNEL_NOT_OPEN";
    if (error === "Machine is unreachable. Account route identity could not be verified.")
      return "ACCOUNT_ROUTE_UNVERIFIED";
    if (
      error === "Machine is unreachable. Check the host and SSH tunnel, then reconnect." ||
      error === "Machine is unreachable." ||
      error === "Machine is unreachable"
    )
      return "MACHINE_UNREACHABLE";
    if (/^SSH connection failed\b/u.test(error)) return "SSH_FAILED";
    if (/^SSH timed out\b/u.test(error)) return "SSH_TIMEOUT";
    if (/^Host is not running on the machine\b/u.test(error)) return "HOST_NOT_RUNNING";
    if (LEGACY_MISSING_PROVIDER.test(error)) return "PROVIDER_BINARY_UNAVAILABLE";
    const httpStatus = /^Host returned HTTP (\d{3})$/u.exec(error);
    if (httpStatus?.[1]) return `HTTP_${httpStatus[1]}`;
    const authProofCode =
      /^Host rejected request \[RPC_AUTHORIZATION\] \[(RPC_PROOF_REQUIRED)\]/u.exec(error);
    if (authProofCode?.[1]) return authProofCode[1];
    const authCode =
      /^Host rejected request \[(RPC_(?:AUTHORIZATION|ROUTE_REJECTED|PROOF_INVALID))\]/u.exec(
        error,
      );
    if (authCode?.[1]) return authCode[1];
    const httpRpcCode =
      /^The host request did not complete \[(RPC_(?:HOST_UNAVAILABLE|CONNECTION_INTERRUPTED|TIMEOUT|DNS|PROXY|PROTOCOL|ROUTE_REJECTED))\]/u.exec(
        error,
      );
    if (httpRpcCode?.[1]) return httpRpcCode[1];
    const nativeCode =
      /^(RPC_WS_(?:DETACHED|DEADLINE|OVERLOAD|CANCELLED|INTERRUPTED|BLOCKED|SCHEMA|UNAVAILABLE|IDENTITY|UNSUPPORTED|DISABLED|SUBSCRIPTION|RESULT|RESOURCE_RETIRED|COMMAND_ID|ROUTE|TLS|BULK|BULK_GRANT|VALIDATION|DUPLICATE_ID|REMOTE|CONSUMER|ADMISSION)):/u.exec(
        error,
      );
    return nativeCode?.[1] ?? HOST_REFUSAL_CODE.exec(error)?.[1] ?? "string";
  }
  if (typeof error === "object" && error !== null) {
    const { code, name } = error as { code?: unknown; name?: unknown };
    for (const candidate of [code, name]) {
      const text = typeof candidate === "number" ? String(candidate) : candidate;
      if (typeof text === "string" && CODE.test(text)) return text;
    }
  }
  return "error";
}

/**
 * Passes `request` through and records a failed Host call: the method name, an error code and the
 * duration. Params, results and error messages are never recorded.
 */
export function traceHostRpc<T>(method: string, request: Promise<T>): Promise<T> {
  const startedAt = monotonicNow();
  request.catch((error: unknown) => {
    const code = rpcErrorCode(error);
    const missingCliProbe =
      code === "PROVIDER_BINARY_UNAVAILABLE" &&
      /^harness\.command:binary\.(?:resolve|inspect)(?:\.|$)/u.test(method);
    recordUiLog(
      missingCliProbe ? "info" : "warn",
      "ui.rpc",
      missingCliProbe ? "provider unavailable" : "request failed",
      { method, code, ms: Math.round(elapsedSince(startedAt)) },
    );
  });
  return request;
}
