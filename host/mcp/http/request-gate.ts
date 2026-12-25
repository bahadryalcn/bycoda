import { createHash } from "node:crypto";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { CONVERSATION_MAX_INPUT_BYTES } from "../../conversation/conversation-tools";
import { requestIngress } from "../../security/ingress";
import { MCP_GROUPS, type McpGroup } from "../mcp-tokens";
import { protectedResourceMetadataUrl } from "../oauth-server/scopes";
import type { McpIdentity } from "./grant-scope";

export const MCP_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
const MAX_BYTES = 1024 * 1024;

/** Answers with a JSON error and drains the request body; always `true` (handled). */
export type McpReject = (status: number, message: string) => true;

/** A request that passed the gate; `release` frees its concurrency slots. */
export type McpAdmission = {
  token: string;
  /** The single tool group the route or `scope` query named, if any. */
  selected: string | undefined;
  allowed: McpGroup[];
  maxBytes: number;
  release(): void;
};

/** Do not parse or consume unrelated routes, including existing stdio /rpc calls. */
export const isMcpRoute = (url: string | undefined) => /^\/mcp(?:[/?]|$)/.test(url ?? "");

/** Sets the headers every `/mcp` answer carries and returns the JSON error answer. */
export function mcpReject(request: IncomingMessage, response: ServerResponse): McpReject {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Content-Type", "application/json");
  return (status, message) => {
    if (!response.destroyed && !response.writableEnded)
      response.writeHead(status).end(JSON.stringify({ error: message }));
    request.resume();
    return true;
  };
}

/** Combines zero or more optional abort signals without allocating when <= 1 is active. */
export function combineAbortSignals(
  ...signals: Array<AbortSignal | undefined>
): AbortSignal | undefined {
  const active = signals.filter((signal): signal is AbortSignal => signal !== undefined);
  if (active.length === 0) return undefined;
  if (active.length === 1) return active[0];
  return AbortSignal.any(active);
}

/** Aborts when the HTTP client disconnects before the response finishes writing. */
export function mcpRequestAbort(
  response: ServerResponse,
  upstream?: AbortSignal,
): {
  controller: AbortController;
  signal: AbortSignal;
  dispose: () => void;
} {
  const controller = new AbortController();
  const onClose = () => {
    if (!response.writableEnded) controller.abort(new Error("MCP request disconnected."));
  };
  if (response.destroyed || response.closed) onClose();
  else response.once("close", onClose);
  return {
    controller,
    signal: upstream ? AbortSignal.any([controller.signal, upstream]) : controller.signal,
    dispose: () => response.off("close", onClose),
  };
}

/**
 * `http://127.0.0.1:<port>` for a request from this computer to the loopback listener, else
 * undefined. Even an accidentally wildcard-bound or LAN-forwarded host must not expose MCP. The
 * tunnel ingress (public tunnels and the desktop TLS listener) and the phone listener forward
 * from loopback and keep the client's Host header, so only the socket's ingress proves locality.
 */
export function directLoopbackOrigin(request: IncomingMessage, server: Server): string | undefined {
  const address = server.address();
  if (
    requestIngress(request, undefined) !== "direct" ||
    !address ||
    typeof address === "string" ||
    address.address !== "127.0.0.1" ||
    request.socket.localAddress !== "127.0.0.1" ||
    request.socket.remoteAddress !== "127.0.0.1" ||
    request.headers.host !== `127.0.0.1:${address.port}`
  )
    return undefined;
  return `http://127.0.0.1:${address.port}`;
}

/**
 * The configured public origin a remote request is for, else undefined. Only the tunnel
 * ingress qualifies (public tunnels and the desktop TLS listener share it), never this
 * computer's listener or the phone listener, and only when `Host` names one of `origins`
 * exactly. The origin comes from configuration, never from `Host` or `X-Forwarded-*`.
 */
export function remoteMcpOrigin(
  request: IncomingMessage,
  origins: () => readonly string[],
): string | undefined {
  const host = request.headers.host?.toLowerCase();
  if (!host || requestIngress(request, undefined) !== "tunnel") return undefined;
  for (const value of origins()) {
    try {
      const origin = new URL(value);
      if (origin.protocol === "https:" && origin.host === host) return origin.origin;
    } catch {
      // A malformed configured origin admits nothing.
    }
  }
  return undefined;
}

/** The parsed route of a request for `origin`; `true` once the request was refused. */
export function mcpUrl(
  request: IncomingMessage,
  origin: string | undefined,
  reject: McpReject,
): URL | true {
  if (!origin || (request.headers.origin !== undefined && request.headers.origin !== origin))
    return reject(403, "Unsupported MCP host or origin.");
  try {
    return new URL(request.url!, origin);
  } catch {
    return reject(400, "Invalid MCP route.");
  }
}

/** The parsed route of a loopback request; `true` once the request was refused. */
export function loopbackMcpUrl(
  request: IncomingMessage,
  server: Server,
  reject: McpReject,
): URL | true {
  return mcpUrl(request, directLoopbackOrigin(request, server), reject);
}

/**
 * The issuer a 401 names and the realm tokens must belong to. Locally an OAuth token is bound
 * to its route path and manual grants (no resource) are accepted; remotely only an OAuth token
 * bound to the public origin plus the route path is.
 */
export type McpAudience = { issuer: string; remote: boolean };

function audienceMatches(identity: McpIdentity, pathname: string, audience: McpAudience) {
  const resource = identity?.grant?.resource;
  if (audience.remote) return !identity?.principal && resource === `${audience.issuer}${pathname}`;
  return resource === undefined || resource === pathname;
}

/** Requests per minute and in flight, per credential and for the whole gate. */
export type McpLimits = { perToken: number; tokenActive: number; total: number; active: number };
export const LOCAL_MCP_LIMITS: McpLimits = {
  perToken: 240,
  tokenActive: 16,
  total: 1200,
  active: 64,
};
/** Remote clients get a smaller share, with their own cap so they never starve local clients. */
export const REMOTE_MCP_LIMITS: McpLimits = {
  perToken: 60,
  tokenActive: 4,
  total: 300,
  active: 16,
};

/** Reads the body up to `maxBytes`; undefined when it is larger. */
export async function readMcpBody(
  request: IncomingMessage,
  maxBytes: number,
): Promise<Buffer | undefined> {
  return await new Promise<Buffer | undefined>((resolve, rejectRead) => {
    let bytes = 0;
    let oversized = false;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      if (oversized) return;
      bytes += chunk.length;
      if (bytes > maxBytes) {
        oversized = true;
        chunks.length = 0;
        resolve(undefined);
      } else chunks.push(chunk);
    });
    request.once("end", () => {
      if (!oversized) resolve(Buffer.concat(chunks));
    });
    request.once("error", rejectRead);
    request.once("aborted", () => rejectRead(new Error("Request aborted.")));
  });
}

/** Admission for the `/mcp` group routes: scope, credential, request shape, size and rate. */
export class McpRequestGate {
  private window = { start: 0, count: 0, active: 0 };
  private lastTokenSweep = 0;
  // Per-credential limits so one noisy client cannot starve the others; `window` stays
  // as a generous global safety cap.
  private readonly tokenWindows = new Map<
    string,
    { start: number; count: number; active: number }
  >();

  constructor(
    private readonly now: () => number,
    private readonly limits: McpLimits = LOCAL_MCP_LIMITS,
  ) {}

  /**
   * Checks run in this order and the first failure answers; `true` once refused. A 401 names
   * the resource metadata of the audience's authorization server (RFC 9728).
   */
  async admit(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
    reject: McpReject,
    identity: (token: string, group: McpGroup) => Promise<McpIdentity>,
    audience: McpAudience,
  ): Promise<McpAdmission | true> {
    const challenge = (error?: string) => {
      response.setHeader("X-Bycoda-Auth-Stage", "before-dispatch");
      response.setHeader(
        "WWW-Authenticate",
        `Bearer ${error ? `error="${error}", ` : ""}resource_metadata="${protectedResourceMetadataUrl(audience.issuer, url.pathname)}"`,
      );
    };
    const pathGroup = url.pathname === "/mcp" ? undefined : url.pathname.slice(5);
    const queryGroup = url.searchParams.get("scope") ?? undefined;
    if (
      [...url.searchParams.keys()].some((key) => key !== "scope") ||
      url.searchParams.getAll("scope").length > 1 ||
      (pathGroup && queryGroup && pathGroup !== queryGroup)
    )
      return reject(
        400,
        "Only one tool group scope is accepted; credentials belong in Authorization.",
      );
    const selected = pathGroup ?? queryGroup;
    if (selected && selected !== "bywire" && !(MCP_GROUPS as readonly string[]).includes(selected))
      return reject(404, "Unknown MCP group.");
    const token = request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    if (!token) {
      challenge();
      return reject(401, "MCP credential required.");
    }
    const groups = selected
      ? [selected === "bywire" ? ("conversation" as const) : (selected as McpGroup)]
      : [...MCP_GROUPS];
    const groupIdentities = await Promise.all(
      groups.map(async (group) => await identity(token, group)),
    );
    const allowed = groups.filter((_group, index) => {
      const entry = groupIdentities[index];
      if (!entry || !audienceMatches(entry, url.pathname, audience)) return false;
      if (selected === "bywire" && entry.grant && !entry.grant.scopes.hub?.includes("read"))
        return false;
      return true;
    });
    if (!allowed.length) {
      challenge("invalid_token");
      return reject(401, "MCP credential is invalid, expired or outside this scope.");
    }
    if (request.method !== "POST") {
      response.setHeader("Allow", "POST");
      return reject(405, "MCP subscriptions and session deletion are not supported.");
    }
    if (!request.headers["content-type"]?.startsWith("application/json"))
      return reject(415, "JSON required.");
    const accept = request.headers.accept ?? "";
    if (!accept.includes("application/json") || !accept.includes("text/event-stream"))
      return reject(406, "Accept must include application/json and text/event-stream.");
    const protocol = request.headers["mcp-protocol-version"];
    if (
      protocol !== undefined &&
      (typeof protocol !== "string" || !MCP_PROTOCOL_VERSIONS.includes(protocol))
    )
      return reject(400, "Unsupported MCP protocol version.");
    const maxBytes =
      allowed.includes("conversation") && (await identity(token, "conversation"))?.principal
        ? CONVERSATION_MAX_INPUT_BYTES
        : MAX_BYTES;
    if (Number(request.headers["content-length"] ?? 0) > maxBytes)
      return reject(413, "MCP request too large.");
    // Count only requests that passed cheap validation, per authenticated credential.
    const now = this.now();
    if (now - this.window.start >= 60_000) this.window = { ...this.window, start: now, count: 0 };
    if (now - this.lastTokenSweep >= 60_000 || now < this.lastTokenSweep) {
      this.lastTokenSweep = now;
      for (const [key, entry] of this.tokenWindows)
        if (entry.active === 0 && now - entry.start >= 60_000) this.tokenWindows.delete(key);
    }
    const tokenKey = createHash("sha256").update(token).digest("hex");
    let tokenWindow = this.tokenWindows.get(tokenKey);
    if (!tokenWindow)
      this.tokenWindows.set(tokenKey, (tokenWindow = { start: now, count: 0, active: 0 }));
    else if (now - tokenWindow.start >= 60_000) {
      tokenWindow.start = now;
      tokenWindow.count = 0;
    }
    const limits = this.limits;
    const tokenExceeded = ++tokenWindow.count > limits.perToken;
    const globalExceeded = ++this.window.count > limits.total;
    if (
      tokenExceeded ||
      tokenWindow.active >= limits.tokenActive ||
      globalExceeded ||
      this.window.active >= limits.active
    ) {
      const wait = Math.max(
        tokenExceeded ? tokenWindow.start + 60_000 - now : 0,
        globalExceeded ? this.window.start + 60_000 - now : 0,
        1000,
      );
      response.setHeader("Retry-After", String(Math.ceil(wait / 1000)));
      return reject(429, "MCP request limit exceeded.");
    }
    const ownedWindow = tokenWindow;
    this.window.active++;
    ownedWindow.active++;
    return {
      token,
      selected,
      allowed,
      maxBytes,
      release: () => {
        this.window.active--;
        ownedWindow.active--;
      },
    };
  }
}
