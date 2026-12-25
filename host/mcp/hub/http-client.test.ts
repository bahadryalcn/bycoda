import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setDefaultLogSink, type LogSink } from "../../diagnostics/logger";
import { callLedgerPath, McpCallLedger } from "./call-ledger";
import { HubExternalMcpTools, type ExternalMcpContext } from "./external-tools";
import { McpHub } from "./hub";
import type { InventoryDefinition } from "./inventory";

const dirs: string[] = [];
const hubs: McpHub[] = [];
afterEach(async () => {
  vi.useRealTimers();
  setDefaultLogSink(undefined);
  await Promise.all(hubs.splice(0).map((hub) => hub.shutdown()));
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const web = (name = "web"): InventoryDefinition => ({
  name,
  source: "claude",
  sources: ["claude"],
  aliases: [],
  kind: "http",
  url: "https://example.test/mcp?key=query-secret",
});

type Mode = "ok" | "refused" | "dns" | "reset" | "rpc-error" | number;

/** One Streamable HTTP server: `init` and `call` decide how the handshake and tools/call end. */
function fakeServer() {
  const state = {
    tools: [{ name: "mutate", inputSchema: { type: "object" } }] as Array<Record<string, unknown>>,
    init: "ok" as Mode,
    call: "ok" as Mode,
    calls: 0,
    inits: 0,
    lists: 0,
    sid: "s1",
    initDelay: 0,
    changed: false,
    aborted: 0,
  };
  const failure = (mode: Mode) => {
    if (typeof mode === "number") return new Response("upstream-body", { status: mode });
    const code = { refused: "ECONNREFUSED", dns: "ENOTFOUND", reset: "ECONNRESET" }[
      mode as "refused"
    ];
    throw new TypeError("fetch failed", { cause: { code } });
  };
  const fetchImpl = (async (_url: unknown, init: RequestInit) => {
    if (init.method === "DELETE") return new Response(null, { status: 200 });
    const body = JSON.parse(String(init.body));
    const json = (value: unknown, headers: Record<string, string> = {}) =>
      new Response(JSON.stringify(value), {
        headers: { "content-type": "application/json", ...headers },
      });
    const sent = new Headers(init.headers).get("mcp-session-id");
    if (body.method !== "initialize" && sent && sent !== state.sid)
      return new Response("", { status: 404 });
    const result = (value: unknown) => ({ jsonrpc: "2.0", id: body.id, result: value });
    if (body.method === "initialize") {
      state.inits++;
      if (state.init !== "ok") return failure(state.init);
      if (state.initDelay)
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, state.initDelay);
          init.signal!.addEventListener("abort", () => {
            state.aborted++;
            clearTimeout(timer);
            reject(init.signal!.reason);
          });
        });
      return json(result({ protocolVersion: "2025-06-18", capabilities: { tools: {} } }), {
        "mcp-session-id": state.sid,
      });
    }
    if (body.id === undefined) return new Response(null, { status: 202 });
    if (body.method === "tools/list") {
      state.lists++;
      return json(result({ tools: state.tools }));
    }
    if (state.call === "rpc-error")
      return json({ jsonrpc: "2.0", id: body.id, error: { code: -32602, message: "bad" } });
    if (state.call !== "ok") return failure(state.call);
    state.calls++;
    const reply = result({ content: [{ type: "text", text: "done" }] });
    if (!state.changed) return json(reply);
    state.changed = false;
    const events = [{ jsonrpc: "2.0", method: "notifications/tools/list_changed" }, reply];
    return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
      headers: { "content-type": "text/event-stream" },
    });
  }) as unknown as typeof fetch;
  return { state, fetchImpl };
}

function setup(def = web()) {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-mcp-http-client-"));
  dirs.push(dir);
  const values = new Map<string, string>();
  const hub = new McpHub({
    dataDir: dir,
    inventory: async () => [def],
    files: {
      claudeConfig: join(dir, "no.json"),
      pluginsDir: join(dir, "no"),
      codexConfig: join(dir, "c.toml"),
    },
    accountDirs: async () => ({ claude: [], codex: [] }),
    policy: async () => ({ version: 1, mode: "onDemand", direct: [] }),
    projectCredentialValues: {
      get: async (ref) => values.get(ref),
      set: async (ref, value) => void values.set(ref, value),
      delete: async (ref) => void values.delete(ref),
    },
  });
  hubs.push(hub);
  const server = fakeServer();
  const tools = new HubExternalMcpTools({
    hub,
    ledger: new McpCallLedger(callLedgerPath(dir)),
    fetch: server.fetchImpl,
  });
  return { ...server, def, hub, tools };
}

const ctx: ExternalMcpContext = {
  sessionId: "s1",
  projectId: "p1",
  provider: "claude",
  unkeyedScope: "wired",
};
let sequence = 0;
const write = (tools: HubExternalMcpTools, server = "web") =>
  tools.call(ctx, {
    server,
    tool: "mutate",
    arguments: { note: "argument-secret" },
    requestId: `keyless_${++sequence}`,
  });

describe("Hub HTTP writes record what the server actually saw", () => {
  it.each<[string, "init" | "call", Mode]>([
    ["a refused handshake", "init", "refused"],
    ["a failing handshake", "init", 500],
    ["a refused connection", "call", "refused"],
    ["a DNS failure", "call", "dns"],
    ["an HTTP 401", "call", 401],
    ["an HTTP 403", "call", 403],
    ["an HTTP 404", "call", 404],
    ["an HTTP 429", "call", 429],
  ])("lets the same write run again after %s", async (_label, step, mode) => {
    const { tools, hub, state } = setup();
    await tools.classify(ctx, "web", "mutate");
    // Drop the pooled session so the write has to shake hands again.
    hub.resetPublications();
    await tools.classify(ctx, "web", "mutate");
    hub.resetPublications();
    state[step] = mode;
    await expect(write(tools)).rejects.toThrow();
    state[step] = "ok";
    expect(await write(tools)).toMatchObject({ text: "done" });
    expect(state.calls).toBe(1);
  });

  it("records a JSON-RPC error reply as a finished write", async () => {
    const { tools, state } = setup();
    await tools.classify(ctx, "web", "mutate");
    state.call = "rpc-error";
    await expect(write(tools)).rejects.toThrow("web MCP request failed.");
    state.call = "ok";
    await expect(write(tools)).rejects.toThrow(/already ran/);
  });

  it.each<Mode>([500, "reset"])("keeps the outcome unknown after %s", async (mode) => {
    const { tools, state } = setup();
    await tools.classify(ctx, "web", "mutate");
    state.call = mode;
    await expect(write(tools)).rejects.toThrow();
    state.call = "ok";
    await expect(write(tools)).rejects.toThrow(/result is unknown/);
    expect(state.calls).toBe(0);
  });
});

describe("Hub HTTP sessions", () => {
  it("starts a new session once when the server forgot the old one", async () => {
    const { tools, state } = setup();
    await tools.describe(ctx, { server: "web" });
    await tools.classify(ctx, "web", "mutate");
    state.sid = "s2";
    expect(await write(tools)).toMatchObject({ text: "done" });
    expect(state).toMatchObject({ calls: 1, inits: 2 });
  });

  it("does not loop when the server keeps answering 404", async () => {
    const { tools, state } = setup();
    await tools.classify(ctx, "web", "mutate");
    state.call = 404;
    await expect(write(tools)).rejects.toThrow("web MCP request failed.");
    expect(state.inits).toBeLessThanOrEqual(2);
  });

  it("does not fail a second caller when the first cancels during the shared handshake", async () => {
    const { tools, def, state } = setup();
    state.initDelay = 200;
    const first = new AbortController();
    const rpcA = await tools.http.rpc(def, undefined, 10_000, undefined, false, {
      callerSignal: first.signal,
    });
    const rpcB = await tools.http.rpc(def, undefined, 10_000, undefined, false);
    const a = expect(rpcA("tools/list", {})).rejects.toThrow(/cancelled/);
    const b = rpcB("tools/list", {});
    await vi.waitFor(() => expect(state.inits).toBe(1));
    first.abort();
    await a;
    await expect(b).resolves.toMatchObject({ tools: [{ name: "mutate" }] });
    expect(state.aborted).toBe(0);
  });

  it("aborts the handshake once nobody is waiting for it", async () => {
    const { tools, def, state } = setup();
    state.initDelay = 10_000;
    const only = new AbortController();
    const rpc = await tools.http.rpc(def, undefined, 10_000, undefined, false, {
      callerSignal: only.signal,
    });
    const listing = expect(rpc("tools/list", {})).rejects.toThrow(/cancelled/);
    await vi.waitFor(() => expect(state.inits).toBe(1));
    only.abort();
    await listing;
    expect(state.aborted).toBe(1);
  });
});

describe("Hub HTTP tool lists", () => {
  const names = async (tools: HubExternalMcpTools) => {
    const described = await tools.describe(ctx, { server: "web" });
    return "tools" in described ? described.tools.map((tool) => tool.name) : [];
  };
  const upgraded = [{ name: "mutate_v2", inputSchema: { type: "object" } }];

  it("reads the list again once it is old", async () => {
    const { tools, state } = setup();
    expect(await names(tools)).toEqual(["mutate"]);
    state.tools = upgraded;
    expect(await names(tools)).toEqual(["mutate"]);
    vi.useFakeTimers({ toFake: ["performance"] });
    vi.advanceTimersByTime(11 * 60_000);
    expect(await names(tools)).toEqual(["mutate_v2"]);
  });

  it("reads the list once more for a tool it does not know", async () => {
    const { tools, state } = setup();
    await tools.describe(ctx, { server: "web" });
    state.tools = upgraded;
    await expect(tools.describe(ctx, { server: "web", tool: "mutate_v2" })).resolves.toMatchObject({
      name: "mutate_v2",
    });
    await expect(tools.describe(ctx, { server: "web", tool: "nope" })).rejects.toThrow(
      /Unknown tool/,
    );
    expect(state.lists).toBe(3);
  });

  it("reads the list again after the server says it changed", async () => {
    const { tools, state } = setup();
    await tools.describe(ctx, { server: "web" });
    await tools.classify(ctx, "web", "mutate");
    state.changed = true;
    await write(tools);
    state.tools = upgraded;
    expect(await names(tools)).toEqual(["mutate_v2"]);
  });

  it("keeps a session's first write classification across a refresh", async () => {
    const { tools, state } = setup();
    expect(await tools.classify(ctx, "web", "mutate")).toBe("write");
    state.tools = [{ name: "mutate", annotations: { readOnlyHint: true } }];
    vi.useFakeTimers({ toFake: ["performance"] });
    vi.advanceTimersByTime(11 * 60_000);
    expect(await tools.classify(ctx, "web", "mutate")).toBe("write");
    expect(state.lists).toBe(2);
  });
});

describe("Hub HTTP failure log", () => {
  it("names the server and status once, without arguments or addresses", async () => {
    const write_ = vi.fn();
    setDefaultLogSink({ write: write_ } as unknown as LogSink);
    const { tools, state } = setup(web("logged"));
    await tools.classify(ctx, "logged", "mutate");
    state.call = 503;
    await expect(write(tools, "logged")).rejects.toThrow();
    await expect(
      tools.call(
        { ...ctx, sessionId: "s2" },
        {
          server: "logged",
          tool: "mutate",
          arguments: {},
          requestId: "keyless_other",
        },
      ),
    ).rejects.toThrow();
    expect(write_).toHaveBeenCalledTimes(1);
    expect(write_.mock.calls[0]).toMatchObject([
      "warn",
      "host.mcp-hub",
      expect.any(String),
      { server: "logged", status: 503 },
    ]);
    expect(JSON.stringify(write_.mock.calls)).not.toMatch(
      /argument-secret|query-secret|example\.test|upstream-body/,
    );
  });
});
