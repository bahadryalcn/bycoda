import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ExternalMcpRoute, EXT_ROUTE_PREFIX } from "./http";
import { McpHub } from "./hub";
import type { InventoryDefinition } from "./inventory";

const SESSION = "a".repeat(43);
const EXTERNAL = "b".repeat(43);
const FIXTURE = fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs", import.meta.url));
const dirs: string[] = [];
let server: Server | undefined;
let hub: McpHub | undefined;

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  hub?.shutdown();
  hub = undefined;
  await new Promise<void>((resolve) => {
    if (!server) return resolve();
    server.close(() => resolve());
    server.closeAllConnections();
  });
  server = undefined;
  // Child processes may still hold their cwd for a moment after shutdown.
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

async function start(extra: InventoryDefinition[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-mcp-ext-"));
  dirs.push(dir);
  hub = new McpHub({
    dataDir: dir,
    inventory: async () => [
      {
        name: "fake-a",
        source: "claude",
        sources: ["claude"],
        aliases: [{ provider: "claude", name: "fake-a" }],
        kind: "stdio",
        command: process.execPath,
        args: [FIXTURE],
        env: {},
      },
      ...extra,
    ],
  });
  const route = new ExternalMcpRoute(hub, {
    principalForToken: async (token) =>
      token === SESSION ? { kind: "session", sessionId: "session-1", projectId: "p" } : undefined,
    // Children must not keep the temp directory locked; homedir is the default cwd.
    projectCwd: async () => undefined,
  });
  server = createServer((request, response) => {
    const name = request.url!.slice(EXT_ROUTE_PREFIX.length);
    void route.handle(request, response, name);
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return `http://127.0.0.1:${port}${EXT_ROUTE_PREFIX}`;
}

const headers = (token?: string) => ({
  "Content-Type": "application/json",
  Accept: "application/json, text/event-stream",
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
});
const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });

describe("hubbed MCP route limiter accounting", () => {
  // Mock clock and stub hub: admit() never touches the hub, so no child process is started.
  function limiter(clock: { now: number }) {
    const auth = { principalForToken: async () => undefined, projectCwd: async () => undefined };
    const route = new ExternalMcpRoute({} as McpHub, auth, () => clock.now);
    const admit = (token: string) =>
      (route as unknown as { admit(t: string): { release(): void } | undefined }).admit(token);
    const tokens = (route as unknown as { tokens: Map<string, unknown> }).tokens;
    return { admit, tokens };
  }

  it("drops idle credential entries after their window so the map stays bounded", () => {
    const clock = { now: 1_000_000 };
    const { admit, tokens } = limiter(clock);
    for (let i = 0; i < 500; i++) admit(String(i).padStart(43, "x"))?.release();
    expect(tokens.size).toBe(500);
    clock.now += 60_000;
    admit("y".repeat(43))?.release();
    expect(tokens.size).toBe(1);
  });

  it("keeps an entry with an in-flight request so release() settles the same counts", () => {
    const clock = { now: 1_000_000 };
    const { admit, tokens } = limiter(clock);
    const held = admit("z".repeat(43));
    expect(held).toBeDefined();
    clock.now += 120_000;
    admit("w".repeat(43))?.release();
    expect(tokens.size).toBe(2);
    held!.release();
  });

  it("still enforces the per-credential active cap", () => {
    const clock = { now: 1_000_000 };
    const { admit } = limiter(clock);
    const token = "q".repeat(43);
    const held = Array.from({ length: 16 }, () => admit(token));
    expect(held.every(Boolean)).toBe(true);
    expect(admit(token)).toBeUndefined();
    held.forEach((limit) => limit!.release());
  });
});

describe("hubbed MCP route", () => {
  it("serves a hosted http connection with the Hub's credentials and returns none of them", async () => {
    const upstream = "https://upstream.example.test/mcp";
    vi.stubEnv("BYCODA_TEST_RESOLVED_HEADER", "fixture-upstream-secret");
    const seen: (string | null)[] = [];
    const real = fetch;
    vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) !== upstream) return await real(url, init);
      seen.push(new Headers(init?.headers).get("authorization"));
      const message = JSON.parse(String(init?.body));
      if (message.id === undefined) return new Response(null, { status: 202 });
      const result =
        message.method === "initialize"
          ? {
              protocolVersion: "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: "up" },
            }
          : { tools: [{ name: "lookup", description: "token fixture-upstream-secret" }] };
      return Response.json({ jsonrpc: "2.0", id: message.id, result });
    }) as typeof fetch);
    const base = await start([
      {
        name: "remote",
        source: "claude",
        sources: ["claude"],
        aliases: [{ provider: "claude", name: "remote" }],
        kind: "http",
        url: upstream,
        headers: { Authorization: "Bearer ${BYCODA_TEST_RESOLVED_HEADER}" },
      },
      {
        name: "provider-only",
        source: "claude",
        sources: ["claude"],
        aliases: [],
        kind: "http",
        url: "https://provider.example.test/mcp",
      },
    ]);
    const post = async (name: string, message: unknown) =>
      await real(`${base}${name}`, {
        method: "POST",
        headers: headers(SESSION),
        body: JSON.stringify(message),
      });
    const init = await post("remote", { jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    expect((await init.json()).result.serverInfo).toEqual({ name: "up" });
    const notified = await post("remote", { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(notified.status).toBe(202);
    const listed = await post("remote", { jsonrpc: "2.0", id: 2, method: "tools/list" });
    const text = await listed.text();
    expect(JSON.parse(text)).toMatchObject({ id: 2, result: { tools: [{ name: "lookup" }] } });
    expect(text).not.toContain("fixture-upstream-secret");
    expect(new Set(seen)).toEqual(new Set(["Bearer fixture-upstream-secret"]));
    // The Hub keeps one upstream session for both client requests.
    expect(seen).toHaveLength(3);
    expect(
      (await post("provider-only", { jsonrpc: "2.0", id: 3, method: "tools/list" })).status,
    ).toBe(404);
  });

  it("accepts the session token and answers from the hub", async () => {
    const base = await start();
    const response = await fetch(`${base}fake-a`, {
      method: "POST",
      headers: headers(SESSION),
      body,
    });
    expect(response.status).toBe(200);
    const payload = (await response.json()) as { result: { tools: { name: string }[] } };
    expect(payload.result.tools[0].name).toBe("echo");
  });

  it("rejects external project tokens and missing credentials before dispatch", async () => {
    const base = await start();
    for (const token of [EXTERNAL, undefined]) {
      const response = await fetch(`${base}fake-a`, {
        method: "POST",
        headers: headers(token),
        body,
      });
      expect(response.status).toBe(401);
      expect(response.headers.get("x-bycoda-auth-stage")).toBe("before-dispatch");
    }
  });

  it("answers unknown names with 404 only after authorization", async () => {
    const base = await start();
    const unknown = await fetch(`${base}missing`, {
      method: "POST",
      headers: headers(SESSION),
      body,
    });
    expect(unknown.status).toBe(404);
    const anonymous = await fetch(`${base}missing`, { method: "POST", headers: headers(), body });
    expect(anonymous.status).toBe(401);
  });

  it("keeps the group transport rules: POST only, JSON, and both accept types", async () => {
    const base = await start();
    expect((await fetch(`${base}fake-a`, { headers: headers(SESSION) })).status).toBe(405);
    expect(
      (
        await fetch(`${base}fake-a`, {
          method: "POST",
          headers: { ...headers(SESSION), "Content-Type": "text/plain" },
          body,
        })
      ).status,
    ).toBe(415);
    expect(
      (
        await fetch(`${base}fake-a`, {
          method: "POST",
          headers: { ...headers(SESSION), Accept: "application/json" },
          body,
        })
      ).status,
    ).toBe(406);
  });

  it("refuses a request without an id unless it is a notification", async () => {
    await start();
    const callTool = vi.fn(async () => ({ content: [] }));
    const route = new ExternalMcpRoute(hub!, {
      principalForToken: async () => ({ kind: "session", sessionId: "session-1", projectId: "p" }),
      projectCwd: async () => undefined,
    });
    const other = createServer((request, response) => {
      void route.handle(request, response, request.url!.slice(EXT_ROUTE_PREFIX.length), callTool);
    });
    await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
    try {
      const url = `http://127.0.0.1:${(other.address() as { port: number }).port}${EXT_ROUTE_PREFIX}fake-a`;
      for (const method of ["tools/call", "tools/list", "resources/read"]) {
        const response = await fetch(url, {
          method: "POST",
          headers: headers(SESSION),
          body: JSON.stringify({ jsonrpc: "2.0", method, params: { name: "echo" } }),
        });
        expect(response.status, method).toBe(400);
        expect(await response.json()).toMatchObject({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600 },
        });
      }
      expect(callTool).not.toHaveBeenCalled();
      expect((await hub!.status()).running).toBe(0);
    } finally {
      await new Promise<void>((resolve) => {
        other.close(() => resolve());
        other.closeAllConnections();
      });
    }
  });

  it("returns 202 for notifications and never runs a child for them", async () => {
    const base = await start();
    const response = await fetch(`${base}fake-a`, {
      method: "POST",
      headers: headers(SESSION),
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    expect(response.status).toBe(202);
    expect((await hub!.status()).running).toBe(0);
  });

  it("isolates in-flight call cancellation by Mcp-Session-Id without colliding on duplicate ids", async () => {
    await start();
    const calls: Array<{ signal: AbortSignal; release: () => void }> = [];
    const callTool = vi.fn(
      async (_token: string, _params: unknown, signal: AbortSignal) =>
        await new Promise<{ content: Array<{ type: string; text: string }> }>((resolve, reject) => {
          const entry = {
            signal,
            release: () => resolve({ content: [{ type: "text", text: "ok" }] }),
          };
          calls.push(entry);
          signal.addEventListener("abort", () => reject(new Error("MCP request cancelled.")), {
            once: true,
          });
        }),
    );
    const route = new ExternalMcpRoute(hub!, {
      principalForToken: async (token) =>
        token === SESSION ? { kind: "session", sessionId: "session-1", projectId: "p" } : undefined,
      projectCwd: async () => undefined,
    });
    const other = createServer((request, response) => {
      void route.handle(request, response, request.url!.slice(EXT_ROUTE_PREFIX.length), callTool);
    });
    await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
    try {
      const url = `http://127.0.0.1:${(other.address() as { port: number }).port}${EXT_ROUTE_PREFIX}fake-a`;
      const post = (payload: unknown, sessionId?: string) =>
        fetch(url, {
          method: "POST",
          headers: {
            ...headers(SESSION),
            ...(sessionId !== undefined ? { "Mcp-Session-Id": sessionId } : {}),
          },
          body: JSON.stringify(payload),
        });
      const rpcCall = {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "echo", arguments: {} },
      };
      const rpcCancel = {
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: 1 },
      };

      const reqA = post(rpcCall, "  sess-a  ");
      await vi.waitFor(() => expect(calls).toHaveLength(1));
      const reqB = post(rpcCall, "sess-b");
      await vi.waitFor(() => expect(calls).toHaveLength(2));

      expect((await post(rpcCancel, "sess-a")).status).toBe(202);
      await vi.waitFor(() => expect(calls[0].signal.aborted).toBe(true));
      expect(calls[1].signal.aborted).toBe(false);

      const resA = await reqA;
      expect(resA.status).toBe(200);
      expect(await resA.json()).toMatchObject({ error: { code: -32603 } });

      calls[1].release();
      const resB = await reqB;
      expect(resB.status).toBe(200);
      expect(await resB.json()).toMatchObject({ result: { content: [{ text: "ok" }] } });
    } finally {
      await new Promise<void>((resolve) => {
        other.close(() => resolve());
        other.closeAllConnections();
      });
    }
  });
});
