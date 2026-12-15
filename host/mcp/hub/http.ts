import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import type { McpHub } from "./hub";
import { hubGatewayTools } from "./external-tools";

export const EXT_ROUTE_PREFIX = "/mcp/ext/";
const MAX_BYTES = 1024 * 1024;
const VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const WINDOW_MS = 60_000;
const TOKEN_LIMIT = 240;
const TOKEN_ACTIVE = 16;
const GLOBAL_ACTIVE = 64;

export type ExternalMcpAuth = {
  /** Only a session grant resolves here; external project tokens resolve to undefined. */
  principalForToken(
    token: string,
  ): Promise<{ kind: string; sessionId?: string; projectId?: string } | undefined>;
  projectCwd(projectId: string): Promise<string | undefined>;
  allowServer?(
    sessionId: string,
    projectId: string | undefined,
    name: string,
    principal: object,
  ): Promise<boolean>;
};

/** Streamable-HTTP POST route for the connections the Hub hosts, authorized with the session token. */
export class ExternalMcpRoute {
  private readonly calls = new Map<string, Set<AbortController>>();
  private active = 0;
  private readonly tokens = new Map<string, { start: number; count: number; active: number }>();
  private lastTokenSweep = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly hub: McpHub,
    private readonly auth: ExternalMcpAuth,
    private readonly now: () => number = Date.now,
  ) {}

  async handle(
    request: IncomingMessage,
    response: ServerResponse,
    name: string,
    callTool?: (token: string, params: unknown, signal: AbortSignal) => Promise<unknown>,
    /** Narrows a `tools/list` page to the tools this session may call. */
    listTools?: (token: string, tools: unknown[]) => Promise<unknown[]>,
  ): Promise<true> {
    const reject = (status: number, message: string, stage = false) => {
      if (stage) response.setHeader("X-Bycoda-Auth-Stage", "before-dispatch");
      response.writeHead(status, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      response.end(JSON.stringify({ error: message }));
      request.resume();
      return true as const;
    };
    const token = request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    if (!token) return reject(401, "MCP credential required.", true);
    const principal = await this.auth.principalForToken(token);
    if (!principal || principal.kind !== "session" || !principal.sessionId)
      return reject(401, "MCP credential is invalid, expired or outside this scope.", true);
    const cwd = principal.projectId ? await this.auth.projectCwd(principal.projectId) : undefined;
    const target = NAME.test(name) ? await this.hub.hosted(name, cwd) : undefined;
    if (!target) return reject(404, "Unknown MCP server.");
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
    if (protocol !== undefined && (typeof protocol !== "string" || !VERSIONS.includes(protocol)))
      return reject(400, "Unsupported MCP protocol version.");
    if (Number(request.headers["content-length"] ?? 0) > MAX_BYTES)
      return reject(413, "MCP request too large.");
    const limit = this.admit(token);
    if (!limit) {
      response.setHeader("Retry-After", "1");
      return reject(429, "MCP request limit exceeded.");
    }
    try {
      const raw = await readBounded(request, MAX_BYTES).catch(() => null);
      if (raw === null) return reject(400, "Invalid MCP request.");
      if (!raw) return reject(413, "MCP request too large.");
      // Revocation or expiry during the body read must stop dispatch.
      const again = await this.auth.principalForToken(token);
      if (!again || again.sessionId !== principal.sessionId)
        return reject(401, "MCP credential is invalid or revoked.", true);
      if (
        this.auth.allowServer &&
        !(await this.auth.allowServer(principal.sessionId, principal.projectId, name, again))
      )
        return reject(404, "Unknown MCP server.");
      let message: Record<string, any>;
      try {
        message = JSON.parse(raw.toString("utf8"));
      } catch {
        return this.send(response, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Invalid JSON." },
        });
      }
      if (
        !message ||
        Array.isArray(message) ||
        message.jsonrpc !== "2.0" ||
        typeof message.method !== "string" ||
        (message.id !== undefined &&
          typeof message.id !== "string" &&
          typeof message.id !== "number")
      )
        return this.send(response, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid JSON-RPC request." },
        });
      // Only a notification may omit its id; an id-less call would bypass the tool-call gate.
      if (message.id === undefined && !message.method.startsWith("notifications/"))
        return this.send(
          response,
          {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32600, message: "A JSON-RPC request needs an id." },
          },
          400,
        );
      let reply: Record<string, unknown> | undefined;
      const tokenHash = createHash("sha256").update(token).digest("hex");
      const sessionId = mcpSessionId(request);
      const sessionHash =
        sessionId === undefined ? null : createHash("sha256").update(sessionId).digest("hex");
      const callKey = (id: unknown) => JSON.stringify([tokenHash, sessionHash, name, id]);
      if (callTool && message.method === "notifications/cancelled" && message.id === undefined) {
        const id = (message.params as { requestId?: unknown } | undefined)?.requestId;
        if (typeof id === "number" || typeof id === "string") this.cancelCall(callKey(id));
        response.writeHead(202).end();
        return true;
      }
      // A client that disconnects while its call waits for a process slot stops waiting.
      const gone = new AbortController();
      const onClose = () => {
        if (!response.writableFinished) gone.abort();
      };
      response.once("close", onClose);
      try {
        if (
          message.method === "tools/call" &&
          message.id !== undefined &&
          (callTool || target.kind === "http")
        ) {
          const untrack = this.trackCall(callKey(message.id), gone);
          try {
            const result = callTool
              ? await callTool(token, message.params, gone.signal)
              : {
                  isError: true,
                  content: [{ type: "text", text: "MCP tool authorization is unavailable." }],
                };
            reply = { jsonrpc: "2.0", id: message.id, result };
          } finally {
            untrack();
          }
        } else {
          reply =
            target.kind === "http"
              ? await hubGatewayTools(this.hub).http.forward(target, cwd, message)
              : await this.hub.serve(name, principal.sessionId, message, cwd, gone.signal);
          const result = reply?.result as { tools?: unknown } | undefined;
          if (message.method === "tools/list" && listTools && Array.isArray(result?.tools))
            reply = {
              ...reply,
              result: { ...result, tools: await listTools(token, result.tools) },
            };
        }
      } catch (error) {
        if (message.id === undefined) {
          response.writeHead(202).end();
          return true;
        }
        return this.send(response, {
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32603, message: safeMessage(error) },
        });
      } finally {
        response.off("close", onClose);
      }
      if (message.id === undefined || reply === undefined) {
        response.writeHead(202).end();
        return true;
      }
      return this.send(response, reply);
    } finally {
      limit.release();
    }
  }

  private trackCall(key: string, controller: AbortController): () => void {
    let controllers = this.calls.get(key);
    if (!controllers) this.calls.set(key, (controllers = new Set()));
    controllers.add(controller);
    return () => {
      controllers.delete(controller);
      if (controllers.size === 0) this.calls.delete(key);
    };
  }

  private cancelCall(key: string): void {
    const controllers = this.calls.get(key);
    if (!controllers) return;
    for (const controller of controllers) controller.abort(new Error("MCP request cancelled."));
  }

  private send(response: ServerResponse, body: unknown, status = 200): true {
    response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify(body));
    return true;
  }

  /** Same per-credential and global caps as the group routes, counted per credential digest. */
  private admit(token: string): { release(): void } | undefined {
    const now = this.now();
    // Idle credentials (no in-flight request, expired window) are dropped so the map cannot grow
    // with every session token over the Host's lifetime. Entries with active requests are kept so
    // release() still settles the counts it owns.
    if (now - this.lastTokenSweep >= WINDOW_MS || now < this.lastTokenSweep) {
      this.lastTokenSweep = now;
      for (const [key, entry] of this.tokens)
        if (entry.active === 0 && now - entry.start >= WINDOW_MS) this.tokens.delete(key);
    }
    const key = createHash("sha256").update(token).digest("hex");
    let entry = this.tokens.get(key);
    if (!entry) this.tokens.set(key, (entry = { start: now, count: 0, active: 0 }));
    else if (now - entry.start >= WINDOW_MS) Object.assign(entry, { start: now, count: 0 });
    if (++entry.count > TOKEN_LIMIT || entry.active >= TOKEN_ACTIVE || this.active >= GLOBAL_ACTIVE)
      return undefined;
    const owned = entry;
    this.active++;
    owned.active++;
    return {
      release: () => {
        this.active--;
        owned.active--;
      },
    };
  }
}

async function readBounded(request: IncomingMessage, limit: number): Promise<Buffer | undefined> {
  return await new Promise<Buffer | undefined>((resolve, reject) => {
    let bytes = 0;
    let oversized = false;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      if (oversized) return;
      bytes += chunk.length;
      if (bytes > limit) {
        oversized = true;
        chunks.length = 0;
        resolve(undefined);
      } else chunks.push(chunk);
    });
    request.once("end", () => {
      if (!oversized) resolve(Buffer.concat(chunks));
    });
    request.once("error", reject);
    request.once("aborted", () => reject(new Error("Request aborted.")));
  });
}

function safeMessage(error: unknown): string {
  return error instanceof Error && error.message.length < 200
    ? error.message
    : "MCP hub request failed.";
}

/** Optional Streamable HTTP `Mcp-Session-Id` header value, used only to scope cancellations. */
function mcpSessionId(request: IncomingMessage): string | undefined {
  const raw = request.headers["mcp-session-id"];
  const value = Array.isArray(raw)
    ? raw
        .map((part) => part.trim())
        .filter(Boolean)
        .join(", ")
    : typeof raw === "string"
      ? raw.trim()
      : "";
  return value.length > 0 ? value : undefined;
}
