import { createHash } from "node:crypto";
import { elapsedSince, monotonicNow } from "../../../src/shared/lib/time/timestamps";
import { redactSecretValues } from "../../secrets/secret-redact";
import { CallLedgerRefusal } from "./call-ledger";
import { logMcpIssue } from "./child";
import { CLIENT_DEADLINE_MS, type McpHub } from "./hub";
import type { InventoryDefinition } from "./inventory";
import { expandPlaceholders } from "./inventory-sources";
import type { OAuthServerRef } from "./oauth/manager";
import { McpHttpSessions, type McpHttpConnection } from "./http-sessions";
import { openLegacySseSession, type LegacySseSession } from "./http-sse";
import { permitsPrivateHeaders } from "./project-credentials";
import type { ExternalMcpToolsOptions } from "./external-tools";

const MAX_HTTP_BYTES = 4 * 1024 * 1024;
export const MAX_HTTP_CACHE_ENTRIES = 500;

const CLIENT_INFO = { name: "bycoda-mcp-on-demand", version: "1" };
/** The Hub's client handshake; stdio connections receive the same parameters. */
export const INIT_PARAMS = {
  protocolVersion: "2025-06-18",
  capabilities: {
    extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } },
  },
  clientInfo: CLIENT_INFO,
};

export class McpConnectionError extends Error {
  constructor(
    readonly reason: "sign-in" | "forbidden" | "credentials" | "timeout" | "cancelled",
    message: string,
  ) {
    super(message);
  }
}

export class McpTransientError extends Error {
  constructor(
    readonly kind: "rate-limit" | "network",
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

const TRANSIENT_NETWORK_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EPIPE",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "ECONNABORTED",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_CLOSED",
]);

function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (!trimmed) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : undefined;
  }
  const at = Date.parse(trimmed);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined;
}

function isTransientNetworkError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  let matchedCode = false;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    if (seen.has(current)) break;
    seen.add(current);
    const record = current as { code?: unknown; message?: unknown; cause?: unknown };
    if (record.code === "ERR_INVALID_URL") return false;
    if (typeof record.message === "string" && /redirect/i.test(record.message)) return false;
    if (typeof record.code === "string" && TRANSIENT_NETWORK_CODES.has(record.code))
      matchedCode = true;
    current = record.cause;
  }
  if (matchedCode) return true;
  if (error instanceof TypeError && /fetch failed|network/i.test(error.message)) return true;
  if (
    error instanceof Error &&
    /socket hang up|\b(ECONNRESET|ETIMEDOUT|EPIPE|EAI_AGAIN|ECONNREFUSED)\b/i.test(error.message)
  )
    return true;
  return false;
}

/** How far a failed request got. No `delivery` means unknown: the server may have run it. */
type Failure = { delivery?: "not-run" | "replied"; status?: number };
const failures = new WeakMap<object, Failure>();
export const mcpDelivery = (error: unknown) => failures.get(error as object)?.delivery;
const failed = <E>(error: E, failure: Failure): E => {
  failures.set(error as object, failure);
  return error;
};
/** The connection was never made, so nothing was sent. */
const NEVER_CONNECTED_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
]);
function neverConnected(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    const record = current as { code?: unknown; cause?: unknown };
    if (typeof record.code === "string" && NEVER_CONNECTED_CODES.has(record.code)) return true;
    current = record.cause;
  }
  return false;
}

/** The server refused a request because it no longer knows the session it carried. */
class McpSessionExpired extends Error {
  constructor(readonly session: string) {
    super("MCP session expired.");
  }
}

/** Waits for a shared promise until this caller's own signal ends the wait. */
function raceSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export type Rpc = ((
  method: string,
  params: Record<string, unknown>,
  /** Runs just before this request is written to the server, after any handshake. */
  onSend?: () => void,
) => Promise<Record<string, any>>) & {
  close?: () => Promise<void>;
};
export type ProjectCredential = Awaited<ReturnType<McpHub["projectCredentialsFor"]>>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

class LegacySseFallbackNeeded extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

/** Streamable HTTP + legacy 2024-11-05 HTTP+SSE client for Hub-hosted HTTP connections. */
export class McpHttpClient {
  private readonly authRequired = new Set<string>();
  private readonly legacySseEndpoints = new Set<string>();
  private readonly sessions = new McpHttpSessions();
  private readonly toolListeners = new Set<(def: InventoryDefinition) => void>();

  /** Called when a server says its tool list changed. */
  onToolsChanged(listener: (def: InventoryDefinition) => void): void {
    this.toolListeners.add(listener);
  }

  constructor(
    private readonly options: Pick<ExternalMcpToolsOptions, "hub" | "httpAuth" | "fetch">,
  ) {
    options.hub.onConnectionReset?.(() => {
      this.sessions.clear();
      this.authRequired.clear();
      this.legacySseEndpoints.clear();
    });
  }

  oauthRef(def: InventoryDefinition, cwd?: string): OAuthServerRef {
    return this.options.hub.oauthServerRef?.(def, cwd) ?? { name: def.name, url: def.url! };
  }

  cacheKey(def: InventoryDefinition, cwd?: string, credential?: ProjectCredential) {
    return JSON.stringify([
      cwd,
      def.name,
      def.url,
      credential?.revision,
      this.options.hub.configurationGeneration?.(),
    ]);
  }

  /** The server last refused this connection for a missing sign-in. */
  signInRequired(def: InventoryDefinition, cwd: string | undefined): boolean {
    return this.authRequired.has(this.cacheKey(def, cwd));
  }

  /**
   * One request from a wired session to an http connection the Hub hosts. The Hub keeps the
   * upstream session and its credentials, so the caller only ever sees results.
   */
  async forward(
    def: InventoryDefinition,
    cwd: string | undefined,
    message: Record<string, any>,
  ): Promise<Record<string, unknown> | undefined> {
    // The Hub runs the upstream handshake itself; a client notification has nothing to reach.
    if (message.id === undefined) return undefined;
    const reply = (result: unknown) => ({ jsonrpc: "2.0", id: message.id, result });
    if (message.method === "ping") return reply({});
    const credential = await this.options.hub.projectCredentialsFor?.(cwd, def);
    const rpc = await this.rpc(def, cwd, CLIENT_DEADLINE_MS, credential);
    try {
      return reply(await rpc(message.method, isRecord(message.params) ? message.params : {}));
    } finally {
      await rpc.close?.();
    }
  }

  /** Pool by effective credential material, profile alias and owning scope. */
  async rpc(
    def: InventoryDefinition,
    cwd: string | undefined,
    deadlineMs: number,
    credential: ProjectCredential,
    fresh = false,
    profile?: { auth?: Record<string, string>; signal?: AbortSignal; callerSignal?: AbortSignal },
  ): Promise<Rpc> {
    const callerSignal = profile?.callerSignal;
    if (callerSignal?.aborted)
      throw new McpConnectionError("cancelled", `${def.name} MCP request cancelled.`);
    const auth =
      profile?.auth ??
      credential?.values ??
      (await this.options.httpAuth?.(this.oauthRef(def, cwd)));
    if (callerSignal?.aborted)
      throw new McpConnectionError("cancelled", `${def.name} MCP request cancelled.`);
    if (!auth && (await this.options.hub.oauthProjectScoped?.(def, cwd)))
      throw new McpConnectionError("sign-in", `${def.name} requires project sign-in.`);
    if (callerSignal?.aborted)
      throw new McpConnectionError("cancelled", `${def.name} MCP request cancelled.`);
    const base = new Headers({
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    });
    try {
      for (const [key, value] of Object.entries(def.headers ?? {})) {
        const inherited = expandPlaceholders(value, process.env).replace(
          /\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g,
          (_match, name) => process.env[name] ?? "",
        );
        if (inherited.trim()) base.set(key, inherited);
      }
      for (const [key, value] of Object.entries(auth ?? {})) base.set(key, value);
    } catch {
      throw new McpConnectionError("credentials", `${def.name} has invalid HTTP headers.`);
    }
    if (def.profile && (auth || def.headers) && !permitsPrivateHeaders(def.url!))
      throw new Error("Private MCP headers require HTTPS or a loopback IP.");
    const timeoutSignal =
      profile?.signal ??
      AbortSignal.timeout(Math.ceil(Math.max(1, Math.min(deadlineMs, CLIENT_DEADLINE_MS))));
    const signal = callerSignal ? AbortSignal.any([timeoutSignal, callerSignal]) : timeoutSignal;
    const connect = () => this.connection(def, cwd, base, credential, auth);
    if (fresh) {
      const connection = connect();
      return Object.assign(
        (method: string, params: Record<string, unknown>, onSend?: () => void) =>
          connection.send(method, params, signal, callerSignal, onSend),
        { close: connection.close },
      );
    }
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([...base]))
      .digest("hex");
    const scope =
      def.profile?.scope === "user" &&
      credential?.scope !== "project" &&
      !(await this.options.hub.oauthProjectScoped?.(def, cwd))
        ? undefined
        : cwd;
    if (callerSignal?.aborted)
      throw new McpConnectionError("cancelled", `${def.name} MCP request cancelled.`);
    return this.sessions.acquire(
      JSON.stringify([this.cacheKey(def, scope, credential), def.profile?.id, fingerprint]),
      connect,
      signal,
      callerSignal,
    );
  }

  private connection(
    def: InventoryDefinition,
    cwd: string | undefined,
    base: Headers,
    credential: ProjectCredential,
    auth?: Record<string, string>,
  ): McpHttpConnection {
    const doFetch = this.options.fetch ?? fetch;
    let session: string | undefined;
    let protocol: string | undefined;
    let sseSession: LegacySseSession | undefined;
    let id = 0;
    type Handshake = {
      result: Promise<Record<string, any>>;
      abort: AbortController;
      waiters: number;
      done: boolean;
    };
    let shared: Handshake | undefined;
    const changed = (message: Record<string, unknown>) => {
      if (message.id === undefined && message.method === "notifications/tools/list_changed")
        for (const listener of this.toolListeners) listener(def);
    };
    let currentAuth = auth?.Authorization;
    const secrets = Object.keys({ ...def.headers, ...auth }).flatMap((name) => {
      const value = base.get(name);
      if (!value) return [];
      const bearer = /^Bearer\s+(.+)$/i.exec(value)?.[1];
      return [{ name: "mcp", value }, ...(bearer ? [{ name: "mcp", value: bearer }] : [])];
    });
    const endpoint = URL.parse(def.url!);
    if (endpoint)
      for (const value of endpoint.searchParams.values()) secrets.push({ name: "mcp", value });
    const sendHttp = async (
      targetUrl: string,
      method: "GET" | "POST",
      body: Record<string, unknown> | undefined,
      signal: AbortSignal,
      allowRefreshRetry = true,
      allowSseFallback = false,
    ): Promise<Response> => {
      const headers = new Headers(base);
      const sentSession = method === "POST" ? session : undefined;
      if (method === "GET") {
        headers.delete("Content-Type");
        headers.set("Accept", "text/event-stream");
      } else {
        if (sentSession) headers.set("Mcp-Session-Id", sentSession);
        if (protocol) headers.set("MCP-Protocol-Version", protocol);
      }
      let response: Response;
      try {
        response = await doFetch(targetUrl, {
          method,
          redirect: "error",
          signal,
          headers,
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
      } catch (error) {
        if (neverConnected(error)) failed(error, { delivery: "not-run" });
        throw error;
      }
      const refused: Failure = { delivery: "not-run", status: response.status };
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel().catch(() => undefined);
        if (response.status === 403)
          throw failed(
            new McpConnectionError(
              "forbidden",
              `${def.name} refused access. Check the connected account's permissions.`,
            ),
            refused,
          );
        if (credential || (!currentAuth && base.has("Authorization")))
          throw failed(
            new McpConnectionError("credentials", `${def.name} rejected its saved credentials.`),
            refused,
          );
        if (currentAuth) {
          const ref = this.oauthRef(def, cwd);
          await this.options.hub.rejectHttpAuth?.(ref, currentAuth).catch(() => undefined);
          // Refresh once transparently on 401 before asking the owner to sign in again.
          if (allowRefreshRetry && this.options.httpAuth) {
            const refreshed = await this.options.httpAuth(ref).catch(() => undefined);
            if (refreshed?.Authorization && refreshed.Authorization !== currentAuth) {
              currentAuth = refreshed.Authorization;
              base.set("Authorization", currentAuth);
              const bearer = /^Bearer\s+(.+)$/i.exec(currentAuth)?.[1];
              secrets.push({ name: "mcp", value: currentAuth });
              if (bearer) secrets.push({ name: "mcp", value: bearer });
              signal.throwIfAborted();
              return await sendHttp(targetUrl, method, body, signal, false, allowSseFallback);
            }
          }
        }
        if (!credential) {
          this.authRequired.add(this.cacheKey(def, cwd));
          if (this.authRequired.size > MAX_HTTP_CACHE_ENTRIES)
            this.authRequired.delete(this.authRequired.keys().next().value!);
        }
        throw failed(new McpConnectionError("sign-in", `${def.name} requires sign-in.`), refused);
      }
      if (response.status === 429) {
        const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
        await response.body?.cancel().catch(() => undefined);
        throw failed(
          new McpTransientError(
            "rate-limit",
            `${def.name} MCP rate limited (HTTP 429).`,
            retryAfterMs,
          ),
          refused,
        );
      }
      if (response.status === 404 && sentSession) {
        await response.body?.cancel().catch(() => undefined);
        throw failed(new McpSessionExpired(sentSession), refused);
      }
      if (
        allowSseFallback &&
        !session &&
        (response.status === 400 || response.status === 404 || response.status === 405) &&
        !response.headers.get("mcp-session-id")
      ) {
        await response.body?.cancel().catch(() => undefined);
        throw new LegacySseFallbackNeeded(response.status);
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw failed(
          new Error(`${def.name} MCP returned HTTP ${response.status}.`),
          response.status === 404 ? refused : { status: response.status },
        );
      }
      if (method === "POST" && !sseSession) {
        session = response.headers.get("mcp-session-id") ?? session;
      }
      return response;
    };
    const post = (body: Record<string, unknown>, signal: AbortSignal, allowSseFallback = false) =>
      sendHttp(def.url!, "POST", body, signal, true, allowSseFallback);
    const send = async (
      method: string,
      params: Record<string, unknown>,
      signal: AbortSignal,
      allowSseFallback = false,
      onSend?: () => void,
    ) => {
      const answered = () =>
        failed(new Error(`${def.name} MCP request failed.`), { delivery: "replied" });
      if (sseSession) {
        const message = await sseSession.send(method, params, signal, onSend);
        if (message.error) throw answered();
        return redactSecretValues((message.result ?? {}) as Record<string, any>, secrets);
      }
      const requestId = ++id;
      signal.throwIfAborted();
      onSend?.();
      const response = await post(
        { jsonrpc: "2.0", id: requestId, method, params },
        signal,
        allowSseFallback,
      );
      const message = await readReply(response, requestId, signal, changed);
      if (message.error) throw answered();
      return redactSecretValues((message.result ?? {}) as Record<string, any>, secrets);
    };
    const connectLegacySse = async (signal: AbortSignal) => {
      const opened = await openLegacySseSession(
        {
          sseUrl: def.url!,
          openStream: (streamSignal) => sendHttp(def.url!, "GET", undefined, streamSignal, true),
          postMessage: (postUrl, body, postSignal) =>
            sendHttp(postUrl, "POST", body, postSignal, true),
          onEndpointParams: (values) => {
            for (const value of values) secrets.push({ name: "mcp", value });
          },
          onNotification: changed,
        },
        signal,
        () => ++id,
      );
      try {
        const initMsg = await opened.send("initialize", INIT_PARAMS, signal);
        if (initMsg.error) throw new Error(`${def.name} MCP request failed.`);
        const init = redactSecretValues((initMsg.result ?? {}) as Record<string, any>, secrets);
        protocol = typeof init.protocolVersion === "string" ? init.protocolVersion : undefined;
        await opened.notify("notifications/initialized", {}, signal);
        sseSession = opened;
        this.legacySseEndpoints.add(def.url!);
        if (this.legacySseEndpoints.size > MAX_HTTP_CACHE_ENTRIES)
          this.legacySseEndpoints.delete(this.legacySseEndpoints.keys().next().value!);
        return init;
      } catch (error) {
        await opened.close().catch(() => undefined);
        throw error;
      }
    };
    const handshake = async (signal: AbortSignal) => {
      if (def.transport === "sse" || this.legacySseEndpoints.has(def.url!)) {
        return await connectLegacySse(signal);
      }
      try {
        const init = await send("initialize", INIT_PARAMS, signal, true);
        protocol = typeof init.protocolVersion === "string" ? init.protocolVersion : undefined;
        const notified = await post(
          { jsonrpc: "2.0", method: "notifications/initialized" },
          signal,
        );
        await notified.body?.cancel().catch(() => undefined);
        return init;
      } catch (error) {
        if (!(error instanceof LegacySseFallbackNeeded)) throw error;
        try {
          return await connectLegacySse(signal);
        } catch (sseError) {
          if (sseError instanceof McpConnectionError || sseError instanceof McpTransientError)
            throw sseError;
          throw new Error(`${def.name} MCP returned HTTP ${error.status}.`);
        }
      }
    };
    /**
     * One handshake per session, on its own signal and deadline: a caller that gives up only
     * stops waiting, and the handshake is aborted once nobody is left.
     */
    const ready = async (signal: AbortSignal) => {
      let current = shared;
      if (!current) {
        const abort = new AbortController();
        const result = handshake(
          AbortSignal.any([abort.signal, AbortSignal.timeout(CLIENT_DEADLINE_MS)]),
        );
        const started: Handshake = { result, abort, waiters: 0, done: false };
        current = shared = started;
        result.then(
          () => {
            started.done = true;
          },
          () => {
            if (shared === started) shared = undefined;
          },
        );
      }
      current.waiters++;
      try {
        return await raceSignal(current.result, signal);
      } finally {
        if (--current.waiters === 0 && !current.done && signal.aborted) {
          if (shared === current) shared = undefined;
          current.abort.abort(signal.reason);
        }
      }
    };
    const request: McpHttpConnection["send"] = async (
      method,
      params,
      signal,
      callerSignal,
      onSend,
    ) => {
      const startedAt = monotonicNow();
      // True while the only send of this request was refused.
      let refused = false;
      try {
        for (let renewed = false; ; renewed = true) {
          try {
            signal.throwIfAborted();
            const init = await ready(signal);
            signal.throwIfAborted();
            if (method === "initialize") return init;
            refused = false;
            return await send(method, params, signal, false, onSend);
          } catch (error) {
            if (renewed || !(error instanceof McpSessionExpired)) throw error;
            refused = true;
            // Another request may already have replaced the expired session.
            if (session === error.session) {
              session = undefined;
              protocol = undefined;
              shared = undefined;
            }
          }
        }
      } catch (error) {
        // The write ledger refused, so nothing was sent.
        if (error instanceof CallLedgerRefusal) throw error;
        if (callerSignal?.aborted)
          throw new McpConnectionError("cancelled", `${def.name} MCP request cancelled.`);
        const failure: Failure = {
          ...failures.get(error as object),
          ...(refused ? { delivery: "not-run" as const } : {}),
        };
        const translated = signal.aborted
          ? new McpConnectionError("timeout", `${def.name} MCP timed out.`)
          : error instanceof McpConnectionError || error instanceof McpTransientError
            ? error
            : isTransientNetworkError(error)
              ? new McpTransientError("network", `${def.name} MCP network request failed.`)
              : new Error(`${def.name} MCP request failed.`);
        // A timeout leaves the outcome open unless the request never ran.
        if (!signal.aborted || refused) failed(translated, failure);
        if (failure.delivery !== "replied") {
          const kind =
            translated instanceof McpConnectionError
              ? translated.reason
              : translated instanceof McpTransientError
                ? translated.kind
                : "http";
          logMcpIssue("warn", def.name, `http-${kind}`, "MCP HTTP request failed.", {
            scope: def.profile?.scope ?? (cwd ? "project" : "user"),
            error: kind,
            status: failure.status,
            durationMs: Math.round(elapsedSince(startedAt)),
          });
        }
        throw translated;
      }
    };
    const close = async () => {
      if (shared && !shared.done) shared.abort.abort();
      if (sseSession) {
        const closing = sseSession;
        sseSession = undefined;
        await closing.close().catch(() => undefined);
        return;
      }
      if (!session) return;
      const headers = new Headers(base);
      headers.set("Mcp-Session-Id", session);
      if (protocol) headers.set("MCP-Protocol-Version", protocol);
      try {
        const response = await doFetch(def.url!, {
          method: "DELETE",
          redirect: "error",
          signal: AbortSignal.timeout(750),
          headers,
        });
        await response.body?.cancel();
      } catch {
        // Session teardown is optional and cannot change a settled tool result.
      }
    };
    return { send: request, close };
  }
}

/** Reads the requested reply without waiting for an event stream to close. */
async function readReply(
  response: Response,
  id: number,
  signal: AbortSignal,
  onNotification: (message: Record<string, unknown>) => void,
): Promise<Record<string, any>> {
  signal.throwIfAborted();
  const reader = response.body?.getReader();
  if (!reader) throw new Error("MCP response had no reply.");
  const onAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", onAbort, { once: true });
  const decoder = new TextDecoder();
  const streaming = (response.headers.get("content-type") ?? "").includes("text/event-stream");
  let pending = "";
  let bytes = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      bytes += value?.length ?? 0;
      if (bytes > MAX_HTTP_BYTES) throw new Error("MCP response is too large.");
      pending += decoder.decode(value, { stream: !done });
      if (streaming) {
        let separator = /\r?\n\r?\n/.exec(pending);
        while (separator) {
          const event = pending.slice(0, separator.index);
          pending = pending.slice(separator.index + separator[0].length);
          const data = event
            .split(/\r?\n/)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");
          if (data) {
            const message: unknown = parseEvent(data);
            if (isRecord(message) && message.id === id) return message;
            if (isRecord(message)) onNotification(message);
          }
          separator = /\r?\n\r?\n/.exec(pending);
        }
      }
      if (done) break;
    }
    if (!streaming) {
      const message: unknown = JSON.parse(pending);
      if (isRecord(message) && message.id === id) return message;
    }
    throw new Error("MCP response had no reply.");
  } finally {
    signal.removeEventListener("abort", onAbort);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function parseEvent(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
