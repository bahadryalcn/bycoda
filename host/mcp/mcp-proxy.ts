import type { Readable, Writable } from "node:stream";
import {
  BYCODA_HUB_CALL,
  BYCODA_HUB_DESCRIBE,
  BYCODA_HUB_SEARCH,
  BYFUSE,
  byfuseHasPlanOperators,
  byfuseIndexesConnection,
  hubIndexesConnection,
} from "../../src/shared/model/bycoda-tool-guidance";

class McpRateLimited extends Error {
  constructor(readonly retryAfterSeconds?: number) {
    super("MCP host rate limit exceeded.");
  }
}

export type McpScope = "conversation" | "runtime-logs" | "social" | "byfuse";

// Code-owned read operations only. Unknown tools remain ordering barriers; never
// trust client-supplied readOnly annotations to classify a mutation.
const READ_IDS = new Set([
  "runtime-logs:read",
  "runtime-logs:sources",
  "social:accounts.list",
  "social:policy.get",
  ...[
    "resources.read",
    "logs.read",
    "logs.sources",
    "sessions.list",
    "sessions.read",
    "goals.list",
    "goals.get",
    "tasks.list",
    "tasks.get",
    "files.list",
    "files.index",
    "files.read",
    "files.search",
    "files.searchContent",
    "git.index",
    "git.fileDiff",
    "notes.list",
    "notes.read",
    "automations.list",
    "automations.get",
    "stewards.list",
    "stewards.get",
    "machines.list",
    "devices.list",
    "devices.status",
    "devServers.list",
    "devServers.details",
    "devServers.logs",
    "skills.search",
    "skills.read",
  ].map((action) => `conversation:${action}`),
]);
const EXT_MCP_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const PROTOCOL_READ_METHODS = new Set([
  "ping",
  "tools/list",
  "resources/list",
  "resources/read",
  "resources/templates/list",
  "prompts/list",
  "prompts/get",
]);
type Message = {
  id?: unknown;
  method?: string;
  params?: {
    name?: string;
    arguments?: {
      id?: unknown;
      search?: unknown;
      describe?: unknown;
      call?: unknown;
      reads?: unknown;
    };
  };
};
function independentByfuseRead(args: unknown) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return false;
  const record = args as Record<string, unknown>;
  // The Host refuses anything but trusted reads in a plan. Only a plain call can write.
  if (record.call !== undefined) return byfuseHasPlanOperators(record);
  if (record.describe !== undefined) return !byfuseIndexesConnection(record);
  return true;
}
function independent(message: Message | null, allowHubReadCalls: boolean) {
  if (!message) return false;
  if (PROTOCOL_READ_METHODS.has(message.method ?? "")) return true;
  if (!allowHubReadCalls || message.method !== "tools/call") return false;
  const name = message.params?.name;
  const args = message.params?.arguments;
  const id = args?.id;
  return (
    name === BYCODA_HUB_SEARCH ||
    (name === BYCODA_HUB_DESCRIBE && !hubIndexesConnection(args)) ||
    (name === BYCODA_HUB_CALL && typeof id === "string" && READ_IDS.has(id)) ||
    (name === BYFUSE && independentByfuseRead(args))
  );
}

function parseProxyEndpoint(
  address: string,
  allowedPathnames: readonly string[],
  targetPathname: string,
): URL {
  try {
    const endpoint = new URL(address);
    if (
      (endpoint.protocol !== "https:" &&
        !(endpoint.protocol === "http:" && endpoint.hostname === "127.0.0.1")) ||
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash ||
      !allowedPathnames.includes(endpoint.pathname)
    )
      throw new Error();
    endpoint.pathname = targetPathname;
    return endpoint;
  } catch {
    throw new Error("MCP requires HTTPS or a local IPv4 loopback host endpoint.");
  }
}

/** Transport only: schemas, dispatch and authorization belong to the host. */
export async function runMcpProxy(
  scope: McpScope,
  input: Readable = process.stdin,
  output: Writable = process.stdout,
  env: NodeJS.ProcessEnv = process.env,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const prefix = `BYCODA_${scope.replaceAll("-", "_").toUpperCase()}`;
  const token =
    (scope === "byfuse" ? env.BYFUSE_MCP_TOKEN : undefined) ||
    env[`${prefix}_TOKEN`] ||
    (scope === "byfuse" ? env.BYCODA_CONVERSATION_TOKEN : undefined) ||
    env.BYCODA_MCP_TOKEN;
  const address =
    (scope === "byfuse" ? env.BYFUSE_MCP_ENDPOINT : undefined) ||
    env[`${prefix}_ENDPOINT`] ||
    (scope === "byfuse" ? env.BYCODA_CONVERSATION_ENDPOINT : undefined) ||
    env.BYCODA_MCP_ENDPOINT;
  if (!token || !address) throw new Error("MCP endpoint and environment credential required.");
  const allowedPathnames =
    scope === "byfuse"
      ? ["/", "/mcp", "/mcp/conversation", "/mcp/byfuse"]
      : ["/", "/mcp", `/mcp/${scope}`];
  const endpoint = parseProxyEndpoint(address, allowedPathnames, `/mcp/${scope}`);
  await runProxy({
    endpoint,
    token,
    maxBytes: scope === "conversation" || scope === "byfuse" ? 8 * 1024 * 1024 : 1024 * 1024,
    allowHubReadCalls: true,
    input,
    output,
    fetcher,
  });
}

/** Stdio proxy for a single Hub-hosted external MCP server behind `/mcp/ext/<name>`. */
export async function runExternalMcpProxy(
  name: string,
  input: Readable = process.stdin,
  output: Writable = process.stdout,
  env: NodeJS.ProcessEnv = process.env,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  if (!EXT_MCP_NAME.test(name)) throw new Error("Invalid external MCP server name.");
  const token = env.BYCODA_CONVERSATION_TOKEN || env.BYCODA_MCP_TOKEN;
  const address = env.BYCODA_CONVERSATION_ENDPOINT || env.BYCODA_MCP_ENDPOINT;
  if (!token || !address) throw new Error("MCP endpoint and environment credential required.");
  const pathname = `/mcp/ext/${name}`;
  const endpoint = parseProxyEndpoint(
    address,
    ["/", "/mcp", "/mcp/conversation", pathname],
    pathname,
  );
  await runProxy({
    endpoint,
    token,
    maxBytes: 1024 * 1024,
    allowHubReadCalls: false,
    input,
    output,
    fetcher,
  });
}

async function runProxy({
  endpoint,
  token,
  maxBytes,
  allowHubReadCalls,
  input,
  output,
  fetcher,
}: {
  endpoint: URL;
  token: string;
  maxBytes: number;
  allowHubReadCalls: boolean;
  input: Readable;
  output: Writable;
  fetcher: typeof fetch;
}): Promise<void> {
  const maxResponseBytes = 16 * 1024 * 1024;
  const lifetime = new AbortController();
  const outputError = () => lifetime.abort();
  output.on("error", outputError);
  let outputTail = Promise.resolve();
  const emit = (value: unknown) => {
    const line = JSON.stringify(value) + "\n";
    const written = outputTail.then(
      () =>
        new Promise<void>((resolve, reject) => {
          output.write(line, (error) => (error ? reject(error) : resolve()));
        }),
    );
    // Keep whole JSON messages ordered and wait for writable completion. At most
    // four normal responses and one cancellation are admitted into this path.
    outputTail = written;
    return written;
  };
  let bufferedResponseBytes = 0;
  const forward = async (message: Message | null) => {
    let heldBytes = 0;
    const initializing = message?.method === "initialize";
    const deadline = AbortSignal.timeout(initializing ? 5_000 : 250_000);
    try {
      const send = () =>
        fetcher(endpoint, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.any([lifetime.signal, deadline]),
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
          body: JSON.stringify(message),
        });
      let response = await send();
      if (response.status === 429) {
        // Honor a short Retry-After once; longer waits surface as a clear error.
        const seconds = Number(response.headers.get("retry-after"));
        await response.body?.cancel();
        if (Number.isFinite(seconds) && seconds >= 0 && seconds <= 2) {
          await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
          response = await send();
        }
        if (response.status === 429) {
          await response.body?.cancel();
          const retryAfter = Number(response.headers.get("retry-after"));
          throw new McpRateLimited(
            Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
          );
        }
      }
      if (
        !response.ok ||
        ((response.status === 202 || !response.body) && message && Object.hasOwn(message, "id"))
      ) {
        await response.body?.cancel();
        throw new Error(`MCP host request failed (HTTP ${response.status}).`);
      }
      if (response.status === 202 || !response.body) return;
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of response.body) {
        if (
          size + chunk.byteLength > maxResponseBytes ||
          bufferedResponseBytes + chunk.byteLength > maxResponseBytes
        )
          throw new Error();
        size += chunk.byteLength;
        heldBytes += chunk.byteLength;
        bufferedResponseBytes += chunk.byteLength;
        chunks.push(chunk);
      }
      // Only protocol responses reach stdout; never print HTTP diagnostics or credentials.
      const result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (message && Object.hasOwn(message, "id")) await emit(result);
    } catch (error) {
      if (message && Object.hasOwn(message, "id"))
        await emit({
          jsonrpc: "2.0",
          id: message.id,
          error: {
            code: -32603,
            message:
              error instanceof McpRateLimited
                ? error.retryAfterSeconds
                  ? `MCP host rate limit exceeded. Retry after ${error.retryAfterSeconds} seconds.`
                  : "MCP host rate limit exceeded. Retry later."
                : initializing && deadline.aborted
                  ? "MCP initialize timed out."
                  : error instanceof Error &&
                      /^MCP host request failed \(HTTP \d{3}\)\.$/.test(error.message)
                    ? error.message
                    : "MCP host request failed.",
          },
        });
    } finally {
      bufferedResponseBytes -= heldBytes;
    }
  };
  const slots = (limit: number) => {
    let used = 0;
    const waiters: (() => void)[] = [];
    return {
      async take() {
        if (used < limit) used++;
        else await new Promise<void>((resolve) => waiters.push(resolve));
      },
      release() {
        const next = waiters.shift();
        if (next) next();
        else used--;
      },
    };
  };
  const normal = slots(4),
    control = slots(1);
  const pendingCalls = new Set<Promise<void>>();
  let queuedBytes = 0;
  let barrier = Promise.resolve();
  let failure: unknown;
  const waiting: { message: Message | null; bytes: number }[] = [];
  const capacityChanged = new Set<() => void>();
  let normalPending = 0;
  let controlPending = 0;
  const wake = () => {
    for (const resolve of capacityChanged) resolve();
    capacityChanged.clear();
  };
  const changed = () => new Promise<void>((resolve) => capacityChanged.add(resolve));
  const start = (message: Message | null, bytes: number, cancellation: boolean) => {
    const read = independent(message, allowHubReadCalls);
    const before = cancellation ? Promise.resolve() : read ? barrier : Promise.all(pendingCalls);
    const pool = cancellation ? control : normal;
    if (cancellation) controlPending++;
    else normalPending++;
    const job = (async () => {
      await before;
      await pool.take();
      try {
        await forward(message);
      } finally {
        pool.release();
      }
    })();
    if (!read && !cancellation) barrier = job;
    pendingCalls.add(job);
    const done = () => {
      pendingCalls.delete(job);
      queuedBytes -= bytes;
      if (cancellation) controlPending--;
      else normalPending--;
      drain();
      wake();
    };
    void job.then(done, (error) => {
      failure ??= error;
      lifetime.abort();
      done();
    });
  };
  const drain = () => {
    while (normalPending < 32 && waiting.length) {
      const next = waiting.shift()!;
      start(next.message, next.bytes, false);
    }
  };
  const enqueue = async (line: string) => {
    if (!line.trim()) return;
    const bytes = Buffer.byteLength(line);
    if (bytes > maxBytes) throw new Error("MCP request too large.");
    let message: Message | null;
    try {
      message = JSON.parse(line);
    } catch {
      await emit({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    const cancellation = message?.method === "notifications/cancelled";
    // Parse bounded look-ahead before waiting for normal execution capacity, so
    // cancellation can use its reserved lane even behind a saturated read burst.
    // Both buffered normal messages and control jobs retain explicit bounds.
    while (
      cancellation
        ? controlPending >= 8 || queuedBytes + bytes > 5 * maxBytes
        : waiting.length >= 1024 || queuedBytes + bytes > 4 * maxBytes
    )
      await changed();
    queuedBytes += bytes;
    if (cancellation) start(message, bytes, true);
    else {
      waiting.push({ message, bytes });
      drain();
    }
  };
  input.setEncoding("utf8");
  let pending = "";
  try {
    for await (const chunk of input) {
      pending += chunk;
      let newline: number;
      while ((newline = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        await enqueue(line);
      }
      if (Buffer.byteLength(pending) > maxBytes) throw new Error("MCP request too large.");
    }
    await enqueue(pending);
    while (waiting.length || pendingCalls.size) {
      drain();
      if (pendingCalls.size) await Promise.race(pendingCalls);
    }
    if (failure) throw failure;
  } finally {
    lifetime.abort();
    await Promise.allSettled(pendingCalls);
    output.off("error", outputError);
  }
}
