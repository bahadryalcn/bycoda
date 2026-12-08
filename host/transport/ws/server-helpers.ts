import { isTunnelIngress } from "../../security/ingress";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { ZodError } from "zod";
import { truncateGraphemes } from "../../../src/shared/lib/text/truncate";
import { RPC_ERROR_CODES } from "../../../src/shared/model/host-contracts/policy";
import type { HostDispatchError } from "../dispatch";
import type { HostReadWorkBudget } from "../read-budget";
import type { HostWsPrincipal } from "./server";

const DISPATCH_ERROR_CODES: Record<HostDispatchError["code"], number> = {
  unauthorized: RPC_ERROR_CODES.unauthorized,
  "wrong-environment": RPC_ERROR_CODES.wrongEnvironment,
  "method-not-found": RPC_ERROR_CODES.methodNotFound,
  "invalid-params": RPC_ERROR_CODES.invalidParams,
  overloaded: RPC_ERROR_CODES.overloaded,
  cancelled: RPC_ERROR_CODES.cancelled,
  "service-unavailable": RPC_ERROR_CODES.internalError,
};

/**
 * A dispatch refusal keeps "invalid-params" as its transport class for old
 * clients, but a refusal with category "conflict" (a busy lease, a changed queue)
 * gets its own code so clients can wait instead of fixing the request.
 */
export function dispatchErrorCode(error: HostDispatchError): number {
  if (error.code === "invalid-params" && error.details?.category === "conflict")
    return RPC_ERROR_CODES.conflict;
  return DISPATCH_ERROR_CODES[error.code];
}

/**
 * Names the rejected method and the fields that failed its schema, so a client
 * built against another contract version can be diagnosed. Field names and
 * issue kinds only: a submitted value is never echoed.
 */
export function invalidRequestMessage(method: unknown, error: unknown): string {
  const base = "Invalid Host RPC request";
  if (!(error instanceof ZodError) || error.issues.length === 0) return `${base}.`;
  const shown = error.issues.slice(0, 4).map((issue) => {
    const path = issue.path.map(String).join(".") || "request";
    return issue.code === "unrecognized_keys"
      ? `${path}: unrecognized ${issue.keys.join(", ")}`
      : `${path}: ${issue.code}`;
  });
  const more = error.issues.length - shown.length;
  const detail = `${shown.join("; ")}${more > 0 ? `; +${more} more` : ""}`;
  const name = typeof method === "string" ? ` ${method}` : "";
  return truncateGraphemes(`${base}:${name} (${detail})`, 400);
}

const tunnelAllowedHosts = new WeakMap<Server, () => readonly string[]>();

/** Registers private desktop-TLS authorities (`host:port`) accepted on tunnel-ingress upgrades. */
export function registerTunnelAllowedHosts(server: Server, hosts: () => readonly string[]): void {
  tunnelAllowedHosts.set(server, hosts);
}

/** Host header check shared by every loopback upgrade route (`/ws`, `/ws-tunnel`). */
export function hostHeaderAllowed(request: IncomingMessage, server: Server): boolean {
  const address = server.address();
  if (!address || typeof address === "string") return false;
  const allowed = [
    `127.0.0.1:${address.port}`,
    `localhost:${address.port}`,
    `[::1]:${address.port}`,
  ];
  const host = request.headers.host;
  if (typeof host !== "string") return false;
  if (allowed.includes(host)) return true;
  if (isTunnelIngress(request)) {
    const extra = tunnelAllowedHosts.get(server)?.() ?? [];
    if (extra.includes(host.toLowerCase())) return true;
  }
  // SSH may map a different local port onto this listener. The hostname must
  // still be literal loopback; credentials and hello bind the actual Host.
  try {
    const endpoint = new URL(`http://${host}`);
    const port = Number(endpoint.port || 80);
    return (
      endpoint.host === host.toLowerCase() &&
      !endpoint.username &&
      !endpoint.password &&
      ["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname) &&
      Number.isInteger(port) &&
      port >= 1 &&
      port <= 65_535
    );
  } catch {
    return false;
  }
}

export function rejectUpgrade(
  socket: Duplex,
  status: number,
  headers: Readonly<Record<string, string>> = {},
): void {
  if (socket.destroyed) return;
  const phrase =
    status === 401
      ? "Unauthorized"
      : status === 429
        ? "Too Many Requests"
        : status === 503
          ? "Service Unavailable"
          : "Bad Request";
  // After "upgrade" the HTTP server no longer listens for socket errors. A client
  // that already dropped makes this write fail, and an unhandled "error" crashes the Host.
  socket.on("error", () => socket.destroy());
  const extra = Object.entries(headers)
    .map(([name, value]) => `${name}: ${value}\r\n`)
    .join("");
  socket.end(
    `HTTP/1.1 ${status} ${phrase}\r\n${extra}Connection: close\r\nContent-Length: 0\r\n\r\n`,
    () => socket.destroy(),
  );
}

export function waitFor<T>(action: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const aborted = () => reject(signal.reason);
    signal.addEventListener("abort", aborted, { once: true });
    void action.then(resolve, reject).finally(() => signal.removeEventListener("abort", aborted));
  });
}

/** The request capabilities a device principal grants, copied onto each dispatch. */
export function principalCapabilities(principal: HostWsPrincipal) {
  return {
    exposeQueueAttachments: principal.exposeQueueAttachments,
    retargetTask: principal.retargetTask,
    devServerAccess: principal.devServerAccess,
    requesterName: principal.requesterName,
    workspaceOwner: principal.workspaceOwner,
    nativeServices: principal.nativeServices,
    nativeDevices: principal.nativeDevices,
    nativeDelivery: principal.nativeDelivery,
  };
}

export type AuthMode = "own" | "shared" | "heartbeat";

/**
 * Request-boundary checks (outside any store scope) share one in-flight check per device. A check
 * made inside a domain transaction runs on its own: joining one that is queued behind that same
 * transaction deadlocks the Host's serialized store scope.
 */
export function authorizeWith(
  budget: HostReadWorkBudget,
  mode: AuthMode,
  principal: HostWsPrincipal,
): Promise<boolean> {
  const check = async () => await principal.authorized();
  return mode === "shared"
    ? budget.runShared(principal.id, check)
    : budget.run(principal.id, check, "control");
}

/**
 * The envelope of an outgoing JSON.parse wire with its JSON payload (RPC `result`, event `data`)
 * replaced by null, so a schema check covers the envelope fields without walking the payload.
 */
export function withoutPayload(wire: unknown): unknown {
  if (!wire || typeof wire !== "object" || Array.isArray(wire)) return wire;
  const message = wire as Record<string, unknown>;
  if (Object.hasOwn(message, "result")) return { ...message, result: null };
  const params = message.params;
  if (
    message.method === "subscription.event" &&
    params &&
    typeof params === "object" &&
    !Array.isArray(params) &&
    Object.hasOwn(params, "data")
  )
    return { ...message, params: { ...params, data: null } };
  return wire;
}
