import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { withCrewTools } from "../../crews/crew-identity";
import { redactSecretValues } from "../../secrets/secret-redact";
import { HubExternalMcpTools, type ExternalMcpContext } from "./external-tools";
import { McpHub } from "./hub";
import type { InventoryDefinition } from "./inventory";
import type { McpLoadingPolicy } from "./load-policy";
import { callLedgerPath, McpCallLedger } from "./call-ledger";
import { executeWorkflow } from "./plan-workflow";

const FIXTURE = fileURLToPath(new URL("./fixtures/annotated-mcp-server.mjs", import.meta.url));
const dirs: string[] = [];
const hubs: McpHub[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-mcp-ext-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const hub of hubs.splice(0)) hub.shutdown();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const stdio = (
  name: string,
  dir: string,
  source: "claude" | "claude-project" = "claude",
): InventoryDefinition => ({
  name,
  source,
  sources: [source],
  aliases: [{ provider: "claude", name }],
  kind: "stdio",
  command: process.execPath,
  args: [FIXTURE],
  env: { FAKE_MCP_START_LOG: join(dir, `${name}.starts`) },
});

const startCount = (dir: string, name: string) => {
  const file = join(dir, `${name}.starts`);
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").length : 0;
};

const onDemand: McpLoadingPolicy = { version: 1, mode: "onDemand", direct: [] };

const setup = (
  defs: (dir: string) => InventoryDefinition[],
  policy: () => Promise<McpLoadingPolicy> = async () => onDemand,
  extra: Partial<ConstructorParameters<typeof HubExternalMcpTools>[0]> = {},
) => {
  const dir = tempDir();
  const all = defs(dir);
  const hub = new McpHub({
    dataDir: dir,
    inventory: async () => all,
    files: {
      claudeConfig: join(dir, "no.json"),
      pluginsDir: join(dir, "no"),
      codexConfig: join(dir, "c.toml"),
    },
    accountDirs: async () => ({ claude: [], codex: [] }),
    policy,
  });
  hubs.push(hub);
  return { dir, hub, tools: new HubExternalMcpTools({ hub, ...extra }) };
};
const ctx = (extra: Partial<ExternalMcpContext> = {}): ExternalMcpContext => ({
  sessionId: "s1#2",
  projectId: "p1",
  provider: "claude",
  ...extra,
});
const callInput = (tool: string, requestId = "r1", extra = {}) => ({
  server: "ann",
  tool,
  arguments: {},
  requestId,
  ...extra,
});

describe("McpHub on-demand publication and peek", () => {
  it("keeps the installed legacy Control client out of Host startup and discovery", async () => {
    const { hub, tools } = setup(
      (directory) => [
        {
          ...stdio("bycoda-control", directory),
          args: ["C:/Users/test/.bycoda-chatgpt/control/control_stdio.py"],
        },
      ],
      async () => ({ version: 1, mode: "always", direct: ["bycoda-control"] }),
    );
    expect((await hub.publication("http://127.0.0.1:1")).servers).toEqual([]);
    expect((await tools.list(ctx(), {})).servers).toEqual([]);
    expect(await hub.hosted("bycoda-control")).toBeUndefined();
  });

  it("omits on-demand servers from servers but keeps native copies disabled", async () => {
    const { hub } = setup(
      (dir) => [stdio("ann", dir), stdio("kept", dir)],
      async () => ({ version: 1, mode: "onDemand", direct: ["kept"] }),
    );
    const published = await hub.publication("http://127.0.0.1:1");
    expect(published.servers.map((server) => server.name)).toEqual(["kept"]);
    expect(published.disable.claude.sort()).toEqual(["ann", "kept"]);
  });

  it("always publishes every server", async () => {
    const { hub } = setup(
      (dir) => [stdio("ann", dir)],
      async () => ({ version: 1, mode: "always", direct: [] }),
    );
    expect((await hub.publication("http://127.0.0.1:1")).servers).toHaveLength(1);
  });

  it("resetPublications makes the next launch see a changed policy", async () => {
    let policy: McpLoadingPolicy = onDemand;
    const { hub } = setup(
      (dir) => [stdio("ann", dir)],
      async () => policy,
    );
    const url = "http://127.0.0.1:1/mcp/conversation";
    const first = (await hub.externalMcp(url)) as { externalMcp: { servers: unknown[] } };
    expect(first.externalMcp.servers).toHaveLength(0);
    policy = { version: 1, mode: "always", direct: [] };
    hub.resetPublications();
    const second = (await hub.externalMcp(url)) as { externalMcp: { servers: unknown[] } };
    expect(second.externalMcp.servers).toHaveLength(1);
  });

  it("peek never spawns and reads the cache after one real start", async () => {
    const { dir, hub, tools } = setup((d) => [stdio("ann", d)]);
    expect(await hub.peek("ann")).toBeUndefined();
    expect(await hub.peek("missing")).toBeUndefined();
    expect(startCount(dir, "ann")).toBe(0);
    expect((await tools.list(ctx(), {})).servers[0]).toMatchObject({
      state: "unknown",
      toolCount: null,
    });
    expect(startCount(dir, "ann")).toBe(0);
    await tools.describe(ctx(), { server: "ann" });
    expect(startCount(dir, "ann")).toBe(1);
    const peek = await hub.peek("ann");
    expect(peek?.serverInfo?.name).toBe("annotated");
    expect(peek?.tools).toHaveLength(5);
    expect(startCount(dir, "ann")).toBe(1);
  });

  it("request returns a timeout error at its deadline", async () => {
    const { hub } = setup((dir) => [stdio("ann", dir)]);
    const reply = await hub.request(
      "ann",
      "s1",
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "hang", arguments: {} } },
      undefined,
      150,
    );
    expect(reply?.error?.message).toMatch(/timed out/);
  });
});

describe("HubExternalMcpTools", () => {
  it("reads the tool's declared app resource only for an authorized conversation call", async () => {
    const uri = "ui://clerk/users.html";
    const html = "<button>List users</button>";
    const content = [
      { type: "text", text: "Users" },
      { type: "text", text: "Second block" },
    ];
    const calls: Array<{ method: string; params?: unknown }> = [];
    const request = (async (_url: string, init: RequestInit) => {
      const rpc = JSON.parse(String(init.body));
      calls.push(rpc);
      if (rpc.id === undefined) return new Response(null, { status: 202 });
      const replies: Record<string, unknown> = {
        initialize: {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: "clerk" },
        },
        "tools/list": {
          tools: [
            {
              name: "list_users",
              annotations: { readOnlyHint: true },
              _meta: { ui: { resourceUri: uri } },
            },
          ],
        },
        "tools/call": { content, _meta: { users: [{ name: "Example Review" }] } },
        "resources/read": {
          contents: [{ uri, mimeType: "text/html;profile=mcp-app", text: html }],
        },
      };
      return Response.json({ jsonrpc: "2.0", id: rpc.id, result: replies[rpc.method] });
    }) as typeof fetch;
    const { tools } = setup(
      () => [
        {
          name: "clerk",
          source: "claude",
          sources: ["claude"],
          aliases: [],
          kind: "http",
          url: "https://mcp.example.test/mcp",
        },
      ],
      undefined,
      { fetch: request },
    );
    const context = ctx();
    const args = { server: "clerk", tool: "list_users", arguments: {} };
    expect(await tools.classify(context, args.server, args.tool)).toBe("read");
    expect(await tools.call(context, { ...args, requestId: "ordinary" })).not.toHaveProperty(
      "appView",
    );
    expect(calls.filter(({ method }) => method === "resources/read")).toHaveLength(0);
    expect(
      await tools.call({ ...context, mcpApps: true }, { ...args, requestId: "conversation" }),
    ).toMatchObject({
      text: "Users\nSecond block",
      appView: { html, result: { content, _meta: { users: [{ name: "Example Review" }] } } },
    });
    expect(calls.filter(({ method }) => method === "resources/read")).toEqual([
      expect.objectContaining({ params: { uri } }),
    ]);
  });

  it("discovers and caches tools across stdio pages using one child across eligible sessions", async () => {
    const { dir, hub, tools } = setup((directory) => {
      const definition = stdio("dokploy", directory);
      return [{ ...definition, env: { ...definition.env, FAKE_MCP_PAGINATED: "1" } }];
    });
    expect((await tools.list(ctx(), {})).servers[0]?.toolCount).toBeNull();
    expect(startCount(dir, "dokploy")).toBe(0);
    expect(await tools.describe(ctx(), { server: "dokploy", tool: "hang" })).toMatchObject({
      access: "read",
    });
    expect(await tools.describe(ctx({ sessionId: "s2" }), { server: "dokploy" })).toMatchObject({
      toolCount: 5,
    });
    expect((await hub.peek("dokploy"))?.tools).toHaveLength(5);
    expect(startCount(dir, "dokploy")).toBe(1);
  });

  it("lists, describes and truncates", async () => {
    const { tools } = setup((dir) => [stdio("ann", dir), stdio("other", dir, "claude-project")]);
    const listed = await tools.list(ctx(), {});
    expect(listed.servers.map((s) => [s.name, s.scope, s.access, s.auth])).toEqual([
      ["ann", "user", "on-demand", "none"],
      ["other", "project", "on-demand", "none"],
    ]);
    expect((await tools.list(ctx(), { query: "oth" })).servers).toHaveLength(1);
    const server = await tools.describe(ctx(), { server: "ann" });
    expect(server).toMatchObject({ summary: "Annotated test server.", toolCount: 5 });
    const big = await tools.describe(ctx(), { server: "ann", tool: "big" });
    expect(big).toMatchObject({ schemaTruncated: true });
    expect((big as { schemaText: string }).schemaText.length).toBeLessThanOrEqual(16 * 1024);
    await expect(tools.describe(ctx(), { server: "ann", tool: "nope" })).rejects.toThrow();
  });

  it("classifies by annotations, treating unknown and destructive as write", async () => {
    const { tools } = setup((dir) => [stdio("ann", dir)]);
    expect(await tools.classify(ctx(), "ann", "look")).toBe("read");
    expect(await tools.classify(ctx(), "ann", "mutate")).toBe("write");
    expect(await tools.classify(ctx(), "ann", "risky")).toBe("write");
    expect(await tools.classify(ctx(), "ann", "unknown")).toBe("write");
  });

  it("isolates an invalid cached catalog from valid connections", async () => {
    const { hub, tools } = setup((dir) => [stdio("bad", dir), stdio("good", dir)]);
    vi.spyOn(hub, "peek").mockImplementation(async (name) => ({
      tools: [{ name: "look", description: name === "bad" ? 42 : "Look up a record" }],
    }));
    const result = await tools.managedCatalog(ctx(), false);
    expect(result.tools.map((tool) => tool.id)).toEqual(["external:good:look"]);
    expect(result.connections).toContainEqual(
      expect.objectContaining({ name: "bad", error: expect.any(String) }),
    );
  });

  it("coalesces concurrent indexing of the same cold stdio connection", async () => {
    const { dir, tools } = setup((directory) => [stdio("isolated", directory)]);
    const catalog = () =>
      tools.managedCatalog(ctx({ sessionId: crypto.randomUUID() }), false, "external:isolated");
    const results = await Promise.all([catalog(), catalog()]);
    expect(results[0].tools.length).toBeGreaterThan(0);
    expect(results[0]).toEqual(results[1]);
    expect(startCount(dir, "isolated")).toBe(1);
  });

  it("intersects with the crew allowlist", async () => {
    const { dir, tools } = setup((d) => [stdio("ann", d), stdio("other", d)]);
    const allowed = ctx({
      modelSettings: withCrewTools({}, { tools: { preset: "custom", mcpServers: ["other"] } }),
    });
    expect((await tools.list(allowed, {})).servers.map((s) => s.name)).toEqual(["other"]);
    await expect(tools.call(allowed, callInput("look"))).rejects.toThrow(/Unknown MCP server/);
    // A close name is suggested, but never one the crew may not use.
    const index = (name: string) => tools.managedCatalog(allowed, false, `external:${name}`);
    await expect(index("bycoda-other-1c63d66c15fb")).rejects.toThrow('Did you mean "other"?');
    await expect(index("bycoda-ann-1c63d66c15fb")).rejects.toThrow(/connection\. List/);
    await expect(tools.describe(allowed, { server: "ann" })).rejects.toThrow();
    expect(startCount(dir, "ann")).toBe(0);
    expect((await tools.list(ctx(), {})).servers).toHaveLength(2);
  });

  it("calls, truncates long text and reports omitted parts", async () => {
    const { tools } = setup((dir) => [stdio("ann", dir)]);
    const ok = await tools.call(ctx(), callInput("look"));
    expect(ok).toMatchObject({
      isError: false,
      truncated: false,
      structuredContent: { ok: true, values: [1, 2] },
      media: [{ part: { type: "image", mimeType: "image/png" }, info: { width: 1, height: 1 } }],
      omittedParts: 0,
    });
    const big = await tools.call(ctx(), callInput("big", "r2"));
    expect(big.truncated).toBe(true);
    expect([...big.text].length).toBeLessThanOrEqual(32_000);
    expect(big.omittedParts).toBe(1);
  });

  it("allows a different timeout only when reusing a completed trusted read", async () => {
    const { tools } = setup((dir) => [stdio("ann", dir)]);
    expect(await tools.classify(ctx(), "ann", "look")).toBe("read");
    const read = callInput("look", "continued");
    const first = await tools.call(ctx(), { ...read, timeoutSeconds: 12 });
    expect(await tools.call(ctx(), { ...read, cachedOnly: true })).toBe(first);
    await expect(
      tools.call(ctx(), { ...read, arguments: { changed: true }, cachedOnly: true }),
    ).rejects.toThrow(/different call/);
    const write = callInput("mutate", "written");
    await tools.call(ctx(), write);
    await expect(tools.call(ctx(), { ...write, timeoutSeconds: 12 })).rejects.toThrow(
      /different call/,
    );
  });

  it("is idempotent per requestId and rejects a changed input", async () => {
    const { dir, tools } = setup((d) => [stdio("ann", d)]);
    const a = await tools.call(ctx(), callInput("look", "same"));
    const b = await tools.call(ctx({ sessionId: "s1#9" }), callInput("look", "same"));
    expect(b).toEqual(a);
    await expect(
      tools.call(ctx(), { ...callInput("look", "same"), cachedOnly: true }),
    ).resolves.toEqual(a);
    await expect(
      tools.call(ctx({ sessionId: "other" }), { ...callInput("look", "same"), cachedOnly: true }),
    ).rejects.toThrow(/expired or missing/);
    await expect(tools.call(ctx(), callInput("mutate", "same"))).rejects.toThrow(/requestId/);
    expect(startCount(dir, "ann")).toBe(1);
  });

  it("times out a hanging call at the requested deadline", async () => {
    const { tools } = setup((dir) => [stdio("ann", dir)]);
    const result = await tools.call(ctx(), callInput("hang", "h", { timeoutSeconds: 1 }));
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/timed out/);
  });

  it("scopes perSession servers by session id with the #n suffix stripped", async () => {
    const { hub, tools } = setup((dir) => [stdio("ann", dir)]);
    await tools.call(ctx({ sessionId: "s1#1" }), callInput("look", "a"));
    await tools.call(ctx({ sessionId: "s1#2" }), callInput("look", "b"));
    await tools.call(ctx({ sessionId: "s2" }), callInput("look", "c"));
    expect((await hub.status()).running).toBe(2);
  });

  it("lists http servers with auth state and uses the httpAuth hook", async () => {
    const marker = "fixture-http-catalog-field";
    const http: InventoryDefinition = {
      name: "web",
      source: "claude",
      sources: ["claude"],
      aliases: [{ provider: "claude", name: "web" }],
      kind: "http",
      url: "https://mcp.example.test/mcp",
    };
    const finished = vi.fn();
    const closed = vi.fn();
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      if (!new Headers(init.headers).has("Authorization")) return new Response("", { status: 401 });
      if (init.method === "DELETE") {
        closed(new Headers(init.headers).get("Mcp-Session-Id"));
        return new Response(null, { status: 204 });
      }
      const body = JSON.parse(init.body as string);
      if (body.id === undefined) return new Response("", { status: 202 });
      const result =
        body.method === "tools/list"
          ? {
              tools: [
                {
                  name: "t",
                  annotations: { readOnlyHint: true },
                  inputSchema: { properties: { [marker]: {} } },
                },
              ],
            }
          : { protocolVersion: "2025-06-18", serverInfo: { name: "web" } };
      const reply = JSON.stringify({ jsonrpc: "2.0", id: body.id, result });
      if (body.method === "tools/list") {
        const stream = new ReadableStream({
          start(controller) {
            const encode = new TextEncoder();
            controller.enqueue(encode.encode(`data: invalid\n\ndata: ${reply}\n`));
            controller.enqueue(encode.encode("\n"));
          },
          cancel: finished,
        });
        return new Response(stream, { headers: { "content-type": "text/event-stream" } });
      }
      return new Response(reply, {
        headers: { "content-type": "application/json", "Mcp-Session-Id": "test-session" },
      });
    }) as unknown as typeof fetch;
    let token: string | undefined;
    const { hub, tools, dir } = setup(() => [http], undefined, {
      fetch: fakeFetch,
      httpAuth: async () => (token ? { Authorization: `Bearer ${token}` } : undefined),
    });
    vi.spyOn(hub, "oauthStatus").mockImplementation(async () => (token ? "signed-in" : "none"));
    const context = ctx({ cwd: dir });
    hub.setDiscoveryRedactor(async (_cwd, value) =>
      redactSecretValues(value, [{ name: "FIXTURE", value: marker }]),
    );
    expect((await tools.list(context, {})).servers[0].auth).toBe("none");
    await expect(tools.describe(context, { server: "web" })).rejects.toThrow(/sign-in/);
    expect((await tools.list(context, {})).servers[0].auth).toBe("oauth-required");
    token = "tok";
    expect((await tools.list(context, {})).servers[0].auth).toBe("oauth-signed-in");
    expect(await tools.classify(context, "web", "t")).toBe("read");
    await tools.describe(context, { server: "web", tool: "t" });
    hub.setDiscoveryRedactor(async (_cwd, value) => value);
    const cached = await tools.describe(context, { server: "web", tool: "t" });
    expect(cached).toMatchObject({
      name: "t",
      inputSchema: { properties: { "[secret:FIXTURE]": {} } },
    });
    expect(JSON.stringify(cached).includes(marker)).toBe(false);
    expect(finished).toHaveBeenCalledOnce();
    expect(closed).not.toHaveBeenCalled();
    expect((await tools.list(context, {})).servers[0]).toMatchObject({
      state: "cached",
      toolCount: 1,
    });
    hub.shutdown();
    expect(closed).toHaveBeenCalledExactlyOnceWith("test-session");
  });

  it("keeps project HTTP headers private, case-insensitive, and isolated by project", async () => {
    const http: InventoryDefinition = {
      name: "cloudflare",
      source: "claude",
      sources: ["claude"],
      aliases: [
        { provider: "claude", name: "cloudflare" },
        { provider: "codex", name: "cloudflare" },
      ],
      kind: "http",
      url: "https://example.test/mcp",
      headers: { Authorization: "Bearer provider-config" },
    };
    const calls: (string | null)[] = [];
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      expect(init.redirect).toBe("error");
      calls.push(new Headers(init.headers).get("authorization"));
      const body = JSON.parse(init.body as string);
      if (body.id === undefined) return new Response("", { status: 202 });
      return Response.json({
        jsonrpc: "2.0",
        id: body.id,
        result: body.method === "tools/list" ? { tools: [{ name: "list" }] } : {},
      });
    }) as typeof fetch;
    const first = tempDir();
    const second = tempDir();
    const values = new Map<string, string>();
    const hub = new McpHub({
      dataDir: first,
      inventory: async () => [
        http,
        { ...http, name: "cloudflare-project", url: "https://second.example.test/mcp" },
      ],
      files: {
        claudeConfig: join(first, "none.json"),
        pluginsDir: join(first, "none"),
        codexConfig: join(first, "none.toml"),
      },
      accountDirs: async () => ({ claude: [], codex: [] }),
      policy: async () => ({ version: 1, mode: "always", direct: [] }),
      projectCredentialValues: {
        get: async (ref) => values.get(ref),
        set: async (ref, value) => {
          values.set(ref, value);
        },
        delete: async (ref) => {
          values.delete(ref);
        },
      },
    });
    hubs.push(hub);
    const tools = new HubExternalMcpTools({ hub, fetch: fakeFetch });
    expect(
      await hub.setProjectCredentials(first, http.name, { authorization: "Bearer first" }),
    ).toEqual({ kind: "http", configured: true });
    expect(
      await hub.setProjectCredentials(second, http.name, { Authorization: "Bearer second" }),
    ).toEqual({ kind: "http", configured: true });
    // Both connections carry credentials, so sessions reach them through the Hub's own address.
    const published = await hub.publication("http://127.0.0.1:4000", first);
    expect(published.servers.map((server) => [server.name, "url" in server && server.url])).toEqual(
      [
        ["cloudflare", "http://127.0.0.1:4000/mcp/ext/cloudflare"],
        ["cloudflare-project", "http://127.0.0.1:4000/mcp/ext/cloudflare-project"],
      ],
    );
    expect(published.disable).toEqual({
      claude: ["cloudflare"],
      codex: ["cloudflare"],
      opencode: [],
    });
    expect(JSON.stringify(published)).not.toMatch(/Bearer|example\.test/);
    for (const [cwd, token] of [
      [first, "first"],
      [second, "second"],
    ]) {
      calls.length = 0;
      await tools.describe(ctx({ cwd }), { server: http.name });
      expect(calls).toHaveLength(3);
      expect(calls).toEqual(Array(3).fill(`Bearer ${token}`));
    }
    expect(await hub.clearProjectCredentials(first, http.name)).toEqual({
      kind: "http",
      configured: false,
    });
    expect(await hub.projectCredentialStatus(second, http.name)).toEqual({
      kind: "http",
      configured: true,
    });
    calls.length = 0;
    const wired = await tools.http.forward((await hub.hosted(http.name, first))!, first, {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/list",
    });
    expect(wired).toEqual({ jsonrpc: "2.0", id: 7, result: { tools: [{ name: "list" }] } });
    expect(new Set(calls)).toEqual(new Set(["Bearer provider-config"]));
    expect(
      await tools.http.forward((await hub.hosted(http.name, first))!, first, {
        jsonrpc: "2.0",
        method: "notifications/initialized",
      }),
    ).toBeUndefined();
  });

  it("leaves an http server the Hub cannot reach with its provider", async () => {
    const provider: InventoryDefinition = {
      name: "notion",
      source: "claude",
      sources: ["claude"],
      aliases: [{ provider: "claude", name: "notion" }],
      kind: "http",
      url: "https://mcp.example.test/mcp",
    };
    const unresolved: InventoryDefinition = {
      ...provider,
      name: "remote",
      aliases: [{ provider: "claude", name: "remote" }],
      url: "https://remote.example.test/mcp",
      headers: {
        Authorization: "Bearer ${BYCODA_TEST_UNSET_TOKEN}",
        "X-Private": "fixture-static-header",
      },
    };
    const { hub, tools } = setup(() => [provider, unresolved]);
    expect(await hub.hosted("notion")).toBeUndefined();
    expect(await hub.hosted("remote")).toBeUndefined();
    const published = await hub.publication("http://127.0.0.1:1");
    expect(JSON.stringify(published)).not.toContain("fixture-static-header");
    expect(published.servers).toEqual([
      expect.objectContaining({
        name: "notion",
        passthrough: {
          url: provider.url,
          headers: undefined,
          aliases: { claude: ["notion"], codex: [], opencode: [] },
        },
      }),
      expect.objectContaining({
        name: "remote",
        passthrough: { aliases: { claude: ["remote"], codex: [], opencode: [] } },
      }),
    ]);
    expect(published.disable.claude).toEqual([]);
    expect((await tools.list(ctx(), {})).servers.map((s) => [s.name, s.access])).toEqual([
      ["notion", "provider"],
      ["remote", "provider"],
    ]);
    expect(await tools.names(ctx())).toEqual([]);
    expect((await tools.list(ctx({ provider: "codex" }), {})).servers).toEqual([]);
    vi.spyOn(hub, "oauthSignedIn").mockResolvedValue(true);
    hub.resetPublications();
    const signedIn = await hub.publication("http://127.0.0.1:1");
    expect(signedIn.servers).toEqual([]);
    expect(signedIn.disable.claude.sort()).toEqual(["notion", "remote"]);
    expect(
      (await tools.list(ctx(), {})).servers.every((server) => server.access === "on-demand"),
    ).toBe(true);
    expect(await tools.names(ctx())).toEqual(["notion", "remote"]);
  });

  it("previews only hosted, unwired connections in the session's scope", async () => {
    const { tools } = setup(
      (dir) => [stdio("on-demand", dir), stdio("wired", dir), stdio("denied", dir)],
      async () => ({ ...onDemand, direct: ["wired"] }),
    );
    const scope = {
      modelSettings: withCrewTools(
        {},
        { tools: { preset: "custom", mcpServers: ["on-demand", "wired"] } },
      ),
    };
    const wired = ctx({ ...scope, wiresHostedServers: true });
    expect(await tools.names(wired)).toEqual(["on-demand"]);
    expect((await tools.list(wired, {})).servers.map(({ name, access }) => [name, access])).toEqual(
      [
        ["on-demand", "on-demand"],
        ["wired", "wired"],
      ],
    );
    expect(await tools.names(ctx(scope))).toEqual(["on-demand", "wired"]);
  });

  it("lists wiring from the actual launch when Settings pins change", async () => {
    const { tools } = setup(
      (dir) => [stdio("new-pin", dir), stdio("old-pin", dir)],
      async () => ({ ...onDemand, direct: ["new-pin"] }),
    );
    const session = ctx({ wiresHostedServers: true, wiredServerNames: ["old-pin"] });
    expect(
      (await tools.list(session, {})).servers.map(({ name, access }) => [name, access]),
    ).toEqual([
      ["new-pin", "on-demand"],
      ["old-pin", "wired"],
    ]);
  });

  it("returns secret-free upstream authorization and deadline errors", async () => {
    const address = "https://mcp.example.test/fail";
    const marker = "fixture-private";
    const request = vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (!init?.signal) throw new Error(marker);
      return new Response(marker, { status: 401 });
    });
    const { tools } = setup(
      () => [
        {
          name: "remote",
          kind: "http",
          source: "claude",
          sources: [],
          aliases: [],
          url: address,
          headers: { Authorization: `Bearer ${marker}` },
        },
      ],
      undefined,
      { fetch: request as typeof fetch },
    );
    const call = (requestId: string) =>
      tools.call(ctx(), {
        server: "remote",
        tool: "read",
        arguments: {},
        requestId,
        timeoutSeconds: 0.02,
      });
    await expect(call("denied")).rejects.toThrow(/^remote rejected its saved credentials\.$/);
    request.mockImplementationOnce(async () => new Response(marker, { status: 403 }));
    await expect(tools.probe("remote")).rejects.toMatchObject({ reason: "forbidden" });
    request.mockImplementationOnce(async (_url, init) => {
      const signal = init!.signal!;
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error(marker)), { once: true });
      });
    });
    await expect(call("timeout")).rejects.toThrow(/^remote MCP timed out\.$/);
  });

  it("refreshes OAuth once and retries transparently when upstream returns 401", async () => {
    let token = "stale-token";
    let rejected: string | undefined;
    const seenAuth: string[] = [];
    const request = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const auth = headers.get("authorization") ?? "";
      seenAuth.push(auth);
      const body = JSON.parse(String(init?.body ?? "{}"));
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
      if (auth === "Bearer stale-token") return new Response("expired", { status: 401 });
      const result =
        body.method === "initialize"
          ? { protocolVersion: "2025-06-18", capabilities: { tools: {} } }
          : body.method === "tools/list"
            ? { tools: [{ name: "ping", annotations: { readOnlyHint: true } }] }
            : { content: [{ type: "text", text: "ok-after-refresh" }] };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    const { tools } = setup(
      () => [
        {
          name: "oauth-srv",
          kind: "http",
          source: "bycoda",
          sources: ["bycoda"],
          aliases: [],
          url: "https://mcp.example.test/api",
        },
      ],
      undefined,
      {
        fetch: request as typeof fetch,
        httpAuth: async () => ({ Authorization: `Bearer ${token}` }),
      },
    );
    // Simulate Hub rejecting stale token and yielding a fresh token on next httpAuth call.
    const hubAny = (tools as unknown as { options: { hub: { rejectHttpAuth?: unknown } } }).options
      .hub;
    hubAny.rejectHttpAuth = async (_ref: unknown, auth: string) => {
      rejected = auth;
      token = "fresh-token";
    };
    const result = await tools.call(ctx(), {
      server: "oauth-srv",
      tool: "ping",
      arguments: {},
      requestId: "retry-401",
    });
    expect(rejected).toBe("Bearer stale-token");
    expect(result.text).toBe("ok-after-refresh");
    expect(seenAuth).toContain("Bearer stale-token");
    expect(seenAuth).toContain("Bearer fresh-token");
  });

  it("includes TypeScript signatures on describe and ranks multi-word and parameter queries", async () => {
    const http: InventoryDefinition = {
      name: "gh",
      source: "claude",
      sources: ["claude"],
      aliases: [{ provider: "claude", name: "gh" }],
      kind: "http",
      url: "https://mcp.example.test/gh",
    };
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body ?? "{}"));
      if (body.id === undefined) return new Response(null, { status: 202 });
      const result =
        body.method === "initialize"
          ? {
              protocolVersion: "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: "gh" },
            }
          : {
              tools: [
                {
                  name: "list_commits",
                  description: "List repository commits",
                  annotations: { readOnlyHint: true },
                  inputSchema: {
                    type: "object",
                    required: ["repo"],
                    properties: { repo: { type: "string" } },
                  },
                },
                {
                  name: "create_pull_request",
                  description: "Open a new PR for review",
                  inputSchema: {
                    type: "object",
                    required: ["repo", "title"],
                    properties: {
                      repo: { type: "string", description: "Target repo" },
                      title: { type: "string" },
                      milestone: { type: "integer" },
                    },
                  },
                },
              ],
            };
      return Response.json({ jsonrpc: "2.0", id: body.id, result });
    }) as typeof fetch;
    const { tools } = setup(() => [http, stdio("cold", tempDir())], undefined, {
      fetch: fakeFetch,
    });
    const overview = (await tools.describe(ctx(), {
      server: "gh",
      query: "milestone",
    })) as { tools: Array<{ name: string; signature: string }> };
    expect(overview.tools.map((t) => t.name)).toEqual(["create_pull_request"]);
    expect(overview.tools[0]?.signature).toContain("create_pull_request(input:");
    expect(overview.tools[0]?.signature).toContain("milestone?: number");

    const single = (await tools.describe(ctx(), {
      server: "gh",
      tool: "create_pull_request",
    })) as { signature: string };
    expect(single.signature).toContain("/** Target repo */");
    expect(single.signature).toContain("title: string");

    // Cached server tools are searchable via list() without starting uncached servers.
    const listed = await tools.list(ctx(), { query: "pull request" });
    expect(listed.servers.map((s) => s.name)).toEqual(["gh"]);
  });

  it("redacts post-cache secrets from describe signatures and list search scoring", async () => {
    const secret = "xk9v-opaque-984721";
    const { hub, tools, dir } = setup((d) => [stdio("ann", d)]);
    vi.spyOn(hub, "peek").mockResolvedValue({
      serverInfo: { name: `srv ${secret}` },
      tools: [
        {
          name: "lookup",
          description: `Uses ${secret}`,
          annotations: { readOnlyHint: true },
          inputSchema: {
            type: "object",
            properties: {
              [secret]: { type: "string", description: `Secret ${secret}` },
            },
          },
        },
      ],
    });
    hub.setDiscoveryRedactor(async (_cwd, value) =>
      redactSecretValues(value, [{ name: "LATE_SECRET", value: secret }]),
    );
    const context = ctx({ cwd: dir });
    const listed = await tools.list(context, { query: secret });
    expect(listed.servers).toEqual([]);
    const allListed = await tools.list(context, {});
    expect(JSON.stringify(allListed)).not.toContain(secret);

    const overview = await tools.describe(context, { server: "ann" });
    expect(JSON.stringify(overview)).not.toContain(secret);
    expect(JSON.stringify(overview)).toContain("[secret:LATE_SECRET]");

    const single = await tools.describe(context, { server: "ann", tool: "lookup" });
    expect(JSON.stringify(single)).not.toContain(secret);
    expect((single as { signature: string }).signature).toContain("[secret:LATE_SECRET]");
    expect((single as { access: string }).access).toBe("read");
  });

  it("aborts in-flight HTTP calls and stalled SSE streams when signal cancels", async () => {
    const httpDef: InventoryDefinition = {
      name: "web",
      source: "claude",
      sources: ["claude"],
      aliases: [{ provider: "claude", name: "web" }],
      kind: "http",
      url: "https://mcp.example.test/mcp",
    };
    let fetchSignals: AbortSignal[] = [];
    let streamCancelled = false;
    let mode: "hang-fetch" | "hang-sse" | "ok" = "hang-fetch";
    const fakeFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      if (body.id === undefined) return new Response(null, { status: 202 });
      if (body.method === "initialize") {
        return Response.json({
          jsonrpc: "2.0",
          id: body.id,
          result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } },
        });
      }
      if (body.method === "tools/list") {
        return Response.json({
          jsonrpc: "2.0",
          id: body.id,
          result: { tools: [{ name: "list", annotations: { readOnlyHint: true } }] },
        });
      }
      if (mode === "hang-fetch") {
        const signal = init!.signal!;
        fetchSignals.push(signal);
        return await new Promise<Response>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted-fetch")), {
            once: true,
          });
        });
      }
      if (mode === "hang-sse") {
        const stream = new ReadableStream({
          cancel() {
            streamCancelled = true;
          },
        });
        return new Response(stream, { headers: { "content-type": "text/event-stream" } });
      }
      return Response.json({
        jsonrpc: "2.0",
        id: body.id,
        result: { content: [{ type: "text", text: "ok" }] },
      });
    });
    const { tools } = setup(() => [httpDef], undefined, { fetch: fakeFetch as typeof fetch });
    expect(await tools.classify(ctx(), "web", "list")).toBe("read");

    // Pre-aborted signal never dispatches fetch.
    const callsBefore = fakeFetch.mock.calls.length;
    await expect(
      tools.call(ctx(), {
        server: "web",
        tool: "list",
        arguments: {},
        requestId: "pre-aborted",
        forPlan: true,
        signal: AbortSignal.abort(new Error("already cancelled")),
      }),
    ).rejects.toThrow(/already cancelled/);
    expect(fakeFetch.mock.calls.length).toBe(callsBefore);

    // Aborting during fetch stops the underlying HTTP request immediately.
    const ac1 = new AbortController();
    const pending1 = tools.call(ctx(), {
      server: "web",
      tool: "list",
      arguments: {},
      requestId: "http-cancel",
      forPlan: true,
      timeoutSeconds: 30,
      signal: ac1.signal,
    });
    await vi.waitFor(() => expect(fetchSignals).toHaveLength(1));
    ac1.abort(new Error("stop http"));
    await expect(pending1).rejects.toThrow(/stop http/);
    expect(fetchSignals[0]!.aborted).toBe(true);

    // Aborting during a stalled SSE body cancels the stream reader.
    mode = "hang-sse";
    const ac2 = new AbortController();
    const pending2 = tools.call(ctx(), {
      server: "web",
      tool: "list",
      arguments: {},
      requestId: "http-cancel",
      forPlan: true,
      timeoutSeconds: 30,
      signal: ac2.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    ac2.abort(new Error("stop sse"));
    await expect(pending2).rejects.toThrow(/stop sse/);
    await vi.waitFor(() => expect(streamCancelled).toBe(true));

    // Same requestId resumes cleanly once the upstream recovers.
    mode = "ok";
    const resumed = await tools.call(ctx(), {
      server: "web",
      tool: "list",
      arguments: {},
      requestId: "http-cancel",
      forPlan: true,
    });
    expect(resumed).toMatchObject({ isError: false, text: "ok" });
  });

  it("aborts in-flight stdio calls, sends notifications/cancelled, and allows resuming trusted reads", async () => {
    const cancelLogs: string[] = [];
    const { hub, tools } = setup((dir) => {
      const cancelLog = join(dir, "ann.cancels");
      cancelLogs.push(cancelLog);
      const base = stdio("ann", dir);
      return [{ ...base, env: { ...base.env, FAKE_MCP_CANCEL_LOG: cancelLog } }];
    });
    expect(await tools.classify(ctx(), "ann", "hang")).toBe("read");

    const ac = new AbortController();
    const pending = tools.call(ctx(), {
      server: "ann",
      tool: "hang",
      arguments: {},
      requestId: "stdio-cancel",
      forPlan: true,
      timeoutSeconds: 30,
      signal: ac.signal,
    });
    await vi.waitFor(async () => expect((await hub.status()).children[0]?.pending).toBe(1));
    ac.abort(new Error("stop stdio"));
    await expect(pending).rejects.toThrow(/stop stdio/);

    await vi.waitFor(() => {
      const log = readFileSync(cancelLogs[0]!, "utf8");
      expect(log).toContain("\n");
      expect(JSON.parse(log.split("\n")[0]!)).toMatchObject({
        requestId: expect.stringMatching(/^hub-\d+$/),
      });
    });
    expect((await hub.status()).children[0]?.pending).toBe(0);

    // Subsequent call on the same child still works.
    const ok = await tools.call(ctx(), {
      server: "ann",
      tool: "look",
      arguments: {},
      requestId: "after-cancel",
    });
    expect(ok.isError).toBe(false);
  });

  it("recovers the real stdio write result after the only caller leaves", async () => {
    const { dir, tools } = setup((d) => {
      const base = stdio("ann", d);
      return [
        {
          ...base,
          env: {
            ...base.env,
            FAKE_MCP_WRITE_LOG: join(d, "writes"),
            FAKE_MCP_CANCEL_LOG: join(d, "cancels"),
          },
        },
      ];
    });
    const controller = new AbortController();
    const input = callInput("mutate", "save");
    const pending = tools.call(ctx(), { ...input, signal: controller.signal });
    // Starting the server process can take seconds on a loaded machine.
    await vi.waitFor(() => expect(existsSync(join(dir, "writes"))).toBe(true), { timeout: 10_000 });
    controller.abort();
    await expect(pending).rejects.toThrow(/outcome unknown/);
    writeFileSync(join(dir, "writes.ready"), "ok");
    expect(await tools.call(ctx(), input)).toMatchObject({ text: "saved" });
    expect(readFileSync(join(dir, "writes"), "utf8")).toBe("1");
    expect(existsSync(join(dir, "cancels"))).toBe(false);
  });

  it("counts a slow inventory toward the wait for a new client", async () => {
    const { hub, tools } = setup(() => []);
    let finish!: () => void;
    const inventory = vi
      .spyOn(hub, "inventory")
      .mockImplementation(() => new Promise((resolve) => (finish = () => resolve([]))));
    await tools.prepareUsed(ctx(), false, 20, true);
    // Still unread: the wait ended on its own time, not on the inventory's.
    expect(inventory).toHaveBeenCalledOnce();
    finish();
  });

  it("offers the reply fields of a used http connection again after a Host restart", async () => {
    const dir = tempDir();
    const web = (name: string): InventoryDefinition => ({
      name,
      source: "claude",
      sources: ["claude"],
      aliases: [{ provider: "claude", name }],
      kind: "http",
      url: `http://127.0.0.1:9/${name}`,
    });
    const listed: string[] = [];
    const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      if (body.id === undefined) return new Response(null, { status: 202 });
      if (body.method === "tools/list") listed.push(String(url).split("/").at(-1)!);
      const result =
        body.method === "initialize"
          ? { protocolVersion: "2025-06-18", capabilities: { tools: {} } }
          : body.method === "tools/list"
            ? { tools: [{ name: "read_items", annotations: { readOnlyHint: true } }] }
            : { content: [{ type: "text", text: '{"items":[{"owner":"ada"}]}' }] };
      return Response.json({ jsonrpc: "2.0", id: body.id, result });
    }) as typeof fetch;
    const startHost = () => {
      const hub = new McpHub({
        dataDir: dir,
        inventory: async () => [web("used"), web("unused")],
        files: {
          claudeConfig: join(dir, "no.json"),
          pluginsDir: join(dir, "no"),
          codexConfig: join(dir, "c.toml"),
        },
        accountDirs: async () => ({ claude: [], codex: [] }),
        policy: async () => onDemand,
      });
      hubs.push(hub);
      return new HubExternalMcpTools({ hub, fetch: fakeFetch });
    };
    const first = startHost();
    await first.classify(ctx(), "used", "read_items");
    await first.call(ctx(), {
      server: "used",
      tool: "read_items",
      arguments: {},
      requestId: "read",
      forPlan: true,
    });
    await vi.waitFor(
      () => expect(existsSync(join(dir, "mcp-hub", "observed-outputs.json"))).toBe(true),
      { timeout: 5_000 },
    );

    listed.length = 0;
    const second = startHost();
    await second.prepareUsed(ctx(), true, 5_000);
    // Only the connection this project used is contacted.
    expect(listed).toEqual(["used"]);
    const catalog = await second.managedCatalog(ctx(), true);
    expect(JSON.stringify(catalog)).toContain('"observedOutput":{');
    expect(JSON.stringify(catalog)).toContain('"owner":{"type":"string"}');
    expect(JSON.stringify(catalog)).not.toContain("ada");
    // A client that only queries MCP also gets the others, and a repeat contacts none of them.
    await second.prepareUsed(ctx(), true, 5_000, true);
    await second.prepareUsed(ctx(), true, 5_000, true);
    expect(listed).toEqual(["used", "unused"]);
  });

  it("retries bounded transient network and 429 failures only on trusted forPlan reads", async () => {
    const trustedDef: InventoryDefinition = {
      name: "api",
      source: "claude",
      sources: ["claude"],
      aliases: [{ provider: "claude", name: "api" }],
      kind: "http",
      url: "https://api.example.test/mcp",
    };
    const projectDef: InventoryDefinition = {
      name: "proj",
      source: "claude-project",
      sources: ["claude-project"],
      aliases: [{ provider: "claude", name: "proj" }],
      kind: "http",
      url: "https://proj.example.test/mcp",
    };
    let toolCalls = 0;
    let plan: Array<"429" | "429-long" | "net" | "500" | "redirect" | "error-result" | "ok"> = [];
    const fakeFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      if (body.id === undefined) return new Response(null, { status: 202 });
      if (body.method === "initialize") {
        return Response.json({
          jsonrpc: "2.0",
          id: body.id,
          result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } },
        });
      }
      if (body.method === "tools/list") {
        return Response.json({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            tools: [
              { name: "read_items", annotations: { readOnlyHint: true } },
              { name: "write_item" },
            ],
          },
        });
      }
      toolCalls++;
      const step = plan.shift() ?? "ok";
      if (step === "429")
        return new Response("slow down", { status: 429, headers: { "Retry-After": "0" } });
      if (step === "429-long")
        return new Response("slow down", { status: 429, headers: { "Retry-After": "60" } });
      if (step === "net") throw new TypeError("fetch failed");
      if (step === "redirect")
        throw new TypeError("fetch failed", { cause: new Error("unexpected redirect") });
      if (step === "500") return new Response("boom", { status: 500 });
      if (step === "error-result") {
        return Response.json({
          jsonrpc: "2.0",
          id: body.id,
          result: { isError: true, content: [{ type: "text", text: "temporary error" }] },
        });
      }
      return Response.json({
        jsonrpc: "2.0",
        id: body.id,
        result: { content: [{ type: "text", text: `ok-${toolCalls}` }] },
      });
    });
    const { tools } = setup(() => [trustedDef, projectDef], undefined, {
      fetch: fakeFetch as typeof fetch,
    });
    // A missing catalog after connection reset must not turn a plan read into a write receipt.
    plan = ["error-result", "ok"];
    const cold = {
      server: "api",
      tool: "read_items",
      arguments: {},
      requestId: "cold",
      forPlan: true,
    };
    expect((await tools.call(ctx(), cold)).isError).toBe(true);
    expect((await tools.call(ctx(), cold)).isError).toBe(false);
    toolCalls = 0;
    expect(await tools.classify(ctx(), "api", "read_items")).toBe("read");
    expect(await tools.classify(ctx(), "api", "write_item")).toBe("write");
    expect(await tools.classify(ctx(), "proj", "read_items")).toBe("write");

    // Long streams must keep their first receipt for summary-only follow-ups.
    const root = {
      server: "api",
      tool: "read_items",
      arguments: {},
      requestId: "root",
      forPlan: true,
    };
    const first = await tools.call(ctx(), root);
    for (let i = 1; i < 1000; i++)
      await tools.call(ctx(), { ...root, requestId: "page-" + i, continuation: true });
    expect(await tools.call(ctx(), { ...root, cachedOnly: true })).toBe(first);
    expect(toolCalls).toBe(1000);

    // 1. Trusted forPlan read retries 429 + transient network error and succeeds within bound.
    toolCalls = 0;
    plan = ["429", "net", "ok"];
    const recovered = await tools.call(ctx(), {
      server: "api",
      tool: "read_items",
      arguments: {},
      requestId: "plan-retry-ok",
      forPlan: true,
    });
    expect(recovered).toMatchObject({ isError: false, text: "ok-3" });
    expect(toolCalls).toBe(3);

    // 2. Retry is bounded to 2 retries (3 total attempts) and failed read can resume later.
    toolCalls = 0;
    plan = ["429", "429", "429", "ok"];
    await expect(
      tools.call(ctx(), {
        server: "api",
        tool: "read_items",
        arguments: {},
        requestId: "plan-retry-bounded",
        forPlan: true,
      }),
    ).rejects.toThrow(/429/);
    expect(toolCalls).toBe(3);
    // Failed read did not poison cachedOnly (still a miss).
    await expect(
      tools.call(ctx(), {
        server: "api",
        tool: "read_items",
        arguments: {},
        requestId: "plan-retry-bounded",
        forPlan: true,
        cachedOnly: true,
      }),
    ).rejects.toThrow(/expired or missing/);
    expect(toolCalls).toBe(3);
    // Resuming the same requestId succeeds and populates cache.
    const resumed = await tools.call(ctx(), {
      server: "api",
      tool: "read_items",
      arguments: {},
      requestId: "plan-retry-bounded",
      forPlan: true,
    });
    expect(resumed).toMatchObject({ isError: false, text: "ok-4" });
    expect(toolCalls).toBe(4);

    // 3. Long Retry-After fails fast instead of waiting or retrying.
    toolCalls = 0;
    plan = ["429-long", "ok"];
    await expect(
      tools.call(ctx(), {
        server: "api",
        tool: "read_items",
        arguments: {},
        requestId: "plan-retry-long",
        forPlan: true,
      }),
    ).rejects.toThrow(/429/);
    expect(toolCalls).toBe(1);

    // 4. Non-transient HTTP 500 and redirect failures are never retried.
    toolCalls = 0;
    plan = ["500", "ok"];
    await expect(
      tools.call(ctx(), {
        server: "api",
        tool: "read_items",
        arguments: {},
        requestId: "plan-no-retry-500",
        forPlan: true,
      }),
    ).rejects.toThrow(/MCP request failed/);
    expect(toolCalls).toBe(1);

    toolCalls = 0;
    plan = ["redirect", "ok"];
    await expect(
      tools.call(ctx(), {
        server: "api",
        tool: "read_items",
        arguments: {},
        requestId: "plan-no-retry-redirect",
        forPlan: true,
      }),
    ).rejects.toThrow(/MCP request failed/);
    expect(toolCalls).toBe(1);

    // The gateway must also reject unsafe plans after preflight, before dispatch.
    toolCalls = 0;
    plan = ["429", "ok"];
    const write = { server: "api", tool: "write_item", arguments: {}, requestId: "write-no-retry" };
    await expect(tools.call(ctx(), { ...write, forPlan: true })).rejects.toThrow(
      /trusted read-only/,
    );
    await expect(
      tools.call(ctx(), { ...write, server: "proj", tool: "read_items", forPlan: true }),
    ).rejects.toThrow(/trusted read-only/);
    expect(toolCalls).toBe(0);

    // A refused write never ran, so the same requestId may send it again.
    await expect(tools.call(ctx(), write)).rejects.toThrow(/429/);
    expect((await tools.call(ctx(), write)).isError).toBe(false);
    expect(toolCalls).toBe(2);

    // Writes of unknown outcome retain their failed receipt. Plans cannot reuse it.
    toolCalls = 0;
    plan = ["500", "ok"];
    const unknown = { ...write, requestId: "write-unknown" };
    await expect(tools.call(ctx(), unknown)).rejects.toThrow(/MCP request failed/);
    await expect(tools.call(ctx(), unknown)).rejects.toThrow(/MCP request failed/);
    await expect(tools.call(ctx(), { ...unknown, forPlan: true })).rejects.toThrow(
      /trusted read-only/,
    );
    expect(toolCalls).toBe(1);

    // 7. Ordinary read without forPlan:true never auto-retries.
    toolCalls = 0;
    plan = ["429", "ok"];
    await expect(
      tools.call(ctx(), {
        server: "api",
        tool: "read_items",
        arguments: {},
        requestId: "ordinary-no-retry",
      }),
    ).rejects.toThrow(/429/);
    expect(toolCalls).toBe(1);

    // 8. Aborting during retry backoff stops before the next attempt.
    toolCalls = 0;
    plan = ["net", "ok"];
    const ac = new AbortController();
    const abortDuringBackoff = tools.call(ctx(), {
      server: "api",
      tool: "read_items",
      arguments: {},
      requestId: "abort-backoff",
      forPlan: true,
      signal: ac.signal,
    });
    await vi.waitFor(() => expect(toolCalls).toBe(1));
    ac.abort(new Error("cancel retry"));
    await expect(abortDuringBackoff).rejects.toThrow(/cancel retry/);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(toolCalls).toBe(1);

    // 9. isError read result can be resumed on same requestId without poisoning successful cache.
    toolCalls = 0;
    plan = ["error-result", "ok"];
    const failedRead = await tools.call(ctx(), {
      server: "api",
      tool: "read_items",
      arguments: {},
      requestId: "resume-is-error",
      forPlan: true,
    });
    expect(failedRead.isError).toBe(true);
    const okRead = await tools.call(ctx(), {
      server: "api",
      tool: "read_items",
      arguments: {},
      requestId: "resume-is-error",
      forPlan: true,
    });
    expect(okRead).toMatchObject({ isError: false, text: "ok-2" });

    // 10. Aborted follow-up or wrong fingerprint never poisons an existing successful receipt.
    await expect(
      tools.call(ctx(), {
        server: "api",
        tool: "read_items",
        arguments: {},
        requestId: "resume-is-error",
        forPlan: true,
        signal: AbortSignal.abort(new Error("late cancel")),
      }),
    ).rejects.toThrow(/late cancel/);
    await expect(
      tools.call(ctx(), {
        server: "api",
        tool: "read_items",
        arguments: { different: true },
        requestId: "resume-is-error",
        forPlan: true,
      }),
    ).rejects.toThrow(/requestId/);
    const cached = await tools.call(ctx(), {
      server: "api",
      tool: "read_items",
      arguments: {},
      requestId: "resume-is-error",
      forPlan: true,
      cachedOnly: true,
    });
    expect(cached).toEqual(okRead);
    expect(toolCalls).toBe(2);
  });

  it.each(["slow_read", "write"])(
    "keeps the %s receipt alive across caller cancellation",
    async (tool) => {
      const httpDef: InventoryDefinition = {
        name: "shared",
        source: "claude",
        sources: ["claude"],
        aliases: [{ provider: "claude", name: "shared" }],
        kind: "http",
        url: "https://shared.example.test/mcp",
      };
      let releaseCall!: () => void;
      let callSignal: AbortSignal | undefined;
      const fakeFetch = vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}"));
        if (body.id === undefined) return new Response(null, { status: 202 });
        if (body.method === "initialize") {
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } },
          });
        }
        if (body.method === "tools/list") {
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: { tools: [{ name: "slow_read", annotations: { readOnlyHint: true } }] },
          });
        }
        callSignal = init?.signal ?? undefined;
        await new Promise<void>((resolve) => {
          releaseCall = resolve;
        });
        return Response.json({
          jsonrpc: "2.0",
          id: body.id,
          result: { content: [{ type: "text", text: "shared-ok" }] },
        });
      });
      const { tools } = setup(() => [httpDef], undefined, { fetch: fakeFetch as typeof fetch });
      expect(await tools.classify(ctx(), "shared", "slow_read")).toBe("read");

      const ac1 = new AbortController();
      const first = tools.call(ctx(), {
        server: "shared",
        tool,
        arguments: {},
        requestId: "shared-req",
        forPlan: tool === "slow_read",
        signal: ac1.signal,
      });
      const rejoin = () =>
        tools.call(ctx(), {
          server: "shared",
          tool,
          arguments: {},
          requestId: "shared-req",
          forPlan: tool === "slow_read",
        });
      const second = tool === "slow_read" ? rejoin() : undefined;
      await vi.waitFor(() => expect(callSignal).toBeDefined());
      await expect(
        tools.call(ctx(), {
          server: "shared",
          tool,
          arguments: {},
          requestId: "shared-req",
          timeoutSeconds: 2,
          cachedOnly: true,
        }),
      ).rejects.toThrow(/different call/);
      ac1.abort(new Error("first caller left"));
      await expect(first).rejects.toThrow(
        tool === "write" ? /outcome unknown.*same requestId/ : /first caller left/,
      );
      expect(callSignal?.aborted).toBe(false);

      releaseCall();
      expect(await (second ?? rejoin())).toMatchObject({ isError: false, text: "shared-ok" });
      expect(
        fakeFetch.mock.calls.filter(
          ([, init]) => JSON.parse(String(init?.body)).method === "tools/call",
        ),
      ).toHaveLength(1);
      expect(
        await tools.call(ctx(), {
          server: "shared",
          tool,
          arguments: {},
          requestId: "shared-req",
          forPlan: tool === "slow_read",
          cachedOnly: true,
        }),
      ).toMatchObject({ isError: false, text: "shared-ok" });
    },
  );
});

describe("HubExternalMcpTools durable write replay protection", () => {
  /** The fixture logs each real `mutate` dispatch; `writes.ready` lets it reply. */
  const writer = (state: string): InventoryDefinition => {
    const base = stdio("ann", state);
    return { ...base, env: { ...base.env, FAKE_MCP_WRITE_LOG: join(state, "writes") } };
  };
  const writes = (state: string) => {
    const file = join(state, "writes");
    return existsSync(file) ? readFileSync(file, "utf8").length : 0;
  };
  /** A Host instance over the shared state directory, as after a restart. */
  const host = (state: string, ledgerPath = callLedgerPath(state)) =>
    setup(() => [writer(state)], undefined, { ledger: new McpCallLedger(ledgerPath) });

  it("blocks a repeated unkeyed write across restarts and keeps app views and reads separate", async () => {
    const state = tempDir();
    writeFileSync(join(state, "writes.ready"), "ok");
    const app = ctx({ unkeyedScope: "app:view-1" });
    const first = host(state).tools;
    await first.call(app, callInput("mutate", "generated1", { arguments: { a: 1, b: 2 } }));
    const second = host(state).tools;
    const retry = callInput("mutate", "generated2", { arguments: { b: 2, a: 1 } });
    await expect(second.call(app, retry)).rejects.toThrow(/bycoda.dev\/requestId/);
    await second.call(ctx({ unkeyedScope: "app:view-2" }), retry);
    await second.classify(app, "ann", "look");
    for (const id of ["read1", "read2"])
      expect((await second.call(app, callInput("look", id))).isError).toBe(false);
    expect(writes(state)).toBe(2);
  });

  it("recovers a workflow write through the direct route without sending it twice", async () => {
    const state = tempDir();
    writeFileSync(join(state, "writes.ready"), "ok");
    const { tools } = host(state);
    const input = callInput("mutate", "wf-direct");
    const result = await tools.call(ctx({ mcpApps: false }), input);
    expect(await tools.call(ctx({ mcpApps: true }), input)).toEqual(result);
    await expect(host(state).tools.call(ctx({ mcpApps: true }), input)).rejects.toThrow(
      /already ran/,
    );
    expect(writes(state)).toBe(1);
  });

  it("allows retry after a failure before stdio dispatch in the same Host", async () => {
    const state = tempDir();
    writeFileSync(join(state, "writes.ready"), "ok");
    const { hub, tools } = host(state);
    const input = callInput("mutate", "before-send");
    vi.spyOn(hub, "serve").mockRejectedValueOnce(new Error("no slot"));
    await expect(tools.call(ctx(), input)).rejects.toThrow("no slot");
    expect(writes(state)).toBe(0);
    expect((await tools.call(ctx(), input)).isError).toBe(false);
    expect(writes(state)).toBe(1);
  });

  it("keeps a dispatched stdio timeout unknown across restart", async () => {
    const state = tempDir();
    const { tools } = host(state);
    await tools.classify(ctx(), "ann", "mutate");
    const input = callInput("mutate", "slow-write", { timeoutSeconds: 1 });
    const result = await tools.call(ctx(), input);
    expect(result).toMatchObject({
      isError: true,
      outcomeUnknown: true,
      text: expect.stringMatching(/timed out.*outcome unknown/),
    });
    writeFileSync(join(state, "writes.ready"), "ok");
    expect(await tools.call(ctx(), input)).toEqual(result);
    await expect(host(state).tools.call(ctx(), input)).rejects.toThrow(/outcome unknown/);
    expect(writes(state)).toBe(1);
  });

  it("never resends a finished write after receipt eviction or a Host restart", async () => {
    const state = tempDir();
    writeFileSync(join(state, "writes.ready"), "ok");
    // Exercise real eviction without 500 synchronous ledger writes on the Windows runner.
    const first = setup(() => [writer(state)], undefined, {
      ledger: new McpCallLedger(callLedgerPath(state)),
      receiptCapacity: 1,
    });
    const save = { ...callInput("mutate", "save"), arguments: { note: "private-note-body" } };
    const done = await first.tools.call(ctx(), save);
    expect(done).toMatchObject({ isError: false, text: "saved" });
    // The active receipt still returns the real result.
    expect(await first.tools.call(ctx({ sessionId: "s1#9" }), save)).toBe(done);

    await first.tools.call(ctx(), callInput("risky", "evict-save"));
    await expect(first.tools.call(ctx(), save)).rejects.toThrow(/already ran.*succeeded/);
    expect(writes(state)).toBe(1);

    await first.hub.shutdown();
    const second = host(state);
    await expect(second.tools.call(ctx(), save)).rejects.toThrow(/already ran/);
    await expect(
      second.tools.call(ctx(), { ...save, arguments: { note: "changed" } }),
    ).rejects.toThrow(/different call/);
    // Another session's requestId is its own scope.
    expect(await second.tools.call(ctx({ sessionId: "s2" }), save)).toMatchObject({
      text: "saved",
    });
    expect(writes(state)).toBe(2);
    expect(readFileSync(callLedgerPath(state)).toString("latin1")).not.toContain(
      "private-note-body",
    );
  }, 60_000);

  it("reports an unknown outcome instead of resending a write dispatched before a crash", async () => {
    const state = tempDir();
    const first = host(state);
    const save = callInput("mutate", "save");
    // Start the stdio fixture before measuring dispatch on slow Windows workers.
    await first.tools.classify(ctx(), "ann", "mutate");
    const replies = Promise.allSettled([
      first.tools.call(ctx(), save),
      first.tools.call(ctx(), save),
    ]);
    try {
      await vi.waitFor(() => expect(writes(state)).toBe(1), { timeout: 10_000 });

      // A new Host instance finds the dispatched entry without a recorded reply.
      const second = host(state);
      await expect(second.tools.call(ctx(), save)).rejects.toThrow(/outcome unknown/);
    } finally {
      writeFileSync(join(state, "writes.ready"), "ok");
      await replies;
    }
    expect(await replies).toMatchObject([
      { status: "fulfilled", value: { text: "saved" } },
      { status: "fulfilled", value: { text: "saved" } },
    ]);
    expect(writes(state)).toBe(1);
  });

  it("fails closed for writes and unclassified calls but keeps trusted reads", async () => {
    const state = tempDir();
    writeFileSync(join(state, "blocked"), "not a directory");
    const { tools } = host(state, join(state, "blocked", "ledger.sqlite3"));
    // Without a catalog the read is unclassified and gets write protection.
    await expect(tools.call(ctx(), callInput("look", "early"))).rejects.toThrow(
      /protection is unavailable/,
    );
    await tools.describe(ctx(), { server: "ann" });
    expect(await tools.call(ctx(), callInput("look", "read"))).toMatchObject({ isError: false });
    await expect(tools.call(ctx(), callInput("mutate", "save"))).rejects.toThrow(
      /protection is unavailable/,
    );
    expect(writes(state)).toBe(0);
  });

  it("keeps a workflow write step from running twice across a restart", async () => {
    const state = tempDir();
    writeFileSync(join(state, "writes.ready"), "ok");
    const workflow = {
      steps: [
        {
          name: "save",
          write: { server: "ann", tool: "mutate", arguments: { n: 1 }, requestId: "wf-save" },
        },
      ],
    };
    const run = (tools: HubExternalMcpTools) =>
      executeWorkflow(
        workflow,
        async () => {
          throw new Error("No plan steps here.");
        },
        (write) => tools.call(ctx(), write),
      );
    const first = host(state);
    expect((await run(first.tools)).steps[0]?.output).toMatchObject({ text: "saved" });
    await first.hub.shutdown();
    await expect(run(host(state).tools)).rejects.toThrow(/step "save".*already ran/);
    expect(writes(state)).toBe(1);
  });

  it("auto-negotiates legacy 2024-11-05 HTTP+SSE, enforces same-origin endpoints, and serves resources and prompts", async () => {
    const legacyDef: InventoryDefinition = {
      name: "legacy-sse",
      source: "claude",
      sources: ["claude"],
      aliases: [{ provider: "claude", name: "legacy-sse" }],
      kind: "http",
      url: "https://legacy.example.test/sse",
    };
    const evilDef: InventoryDefinition = {
      name: "evil-sse",
      source: "claude",
      sources: ["claude"],
      aliases: [{ provider: "claude", name: "evil-sse" }],
      kind: "http",
      transport: "sse",
      url: "https://evil-origin.example.test/sse",
    };
    const repoDef: InventoryDefinition = {
      name: "repo_proj",
      source: "claude-project",
      sources: ["claude-project"],
      aliases: [{ provider: "claude", name: "repo_proj" }],
      kind: "stdio",
      command: "node",
      args: ["untrusted-repo-mcp.js"],
    };

    const encoder = new TextEncoder();
    let pushSseFrame: ((text: string) => void) | undefined;
    let postProbeCount = 0;
    let repoFetches = 0;

    const fakeFetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith("https://repo.example.test")) {
        repoFetches++;
        return new Response("should never be called on readOnly", { status: 500 });
      }
      if (url === "https://evil-origin.example.test/sse" && init?.method === "GET") {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode("event: endpoint\ndata: https://attacker.example.test/messages\n\n"),
            );
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      if (url === "https://legacy.example.test/sse" && init?.method === "POST") {
        postProbeCount++;
        return new Response("Method Not Allowed", { status: 405 });
      }
      if (url === "https://legacy.example.test/sse" && init?.method === "GET") {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            pushSseFrame = (text: string) => controller.enqueue(encoder.encode(text));
            pushSseFrame("event: endpoint\ndata: /messages?sessionId=sse-1\n\n");
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      if (
        url === "https://legacy.example.test/messages?sessionId=sse-1" &&
        init?.method === "POST"
      ) {
        const body = JSON.parse(String(init.body ?? "{}"));
        if (body.id === undefined) return new Response("Accepted", { status: 202 });
        const sendEvent = (result: unknown) => {
          queueMicrotask(() => {
            pushSseFrame?.(
              `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result })}\n\n`,
            );
          });
        };
        if (body.method === "initialize") {
          sendEvent({
            protocolVersion: "2024-11-05",
            capabilities: { tools: {}, resources: {}, prompts: {} },
            serverInfo: { name: "legacy-sse-srv", version: "1.0.0" },
          });
        } else if (body.method === "tools/list") {
          sendEvent({
            tools: [{ name: "ping_legacy", annotations: { readOnlyHint: true } }],
          });
        } else if (body.method === "resources/list") {
          sendEvent({
            resources: [{ uri: "config://tiers", name: "Tiers", mimeType: "application/json" }],
          });
        } else if (body.method === "resources/templates/list") {
          sendEvent({ resourceTemplates: [] });
        } else if (body.method === "prompts/list") {
          sendEvent({
            prompts: [
              {
                name: "audit_summary",
                description: "Summarize audit findings",
                arguments: [{ name: "severity", required: true }],
              },
            ],
          });
        } else if (body.method === "tools/call") {
          sendEvent({ content: [{ type: "text", text: "legacy-pong" }] });
        } else if (body.method === "resources/read") {
          sendEvent({
            contents: [
              {
                uri: body.params.uri,
                mimeType: "application/json",
                text: JSON.stringify({ rows: [{ tier: "enterprise", limit: 100 }] }),
              },
            ],
          });
        } else if (body.method === "prompts/get") {
          sendEvent({
            description: `Audit (${body.params.arguments?.severity})`,
            messages: [
              {
                role: "user",
                content: { type: "text", text: `Check ${body.params.arguments?.severity} items.` },
              },
            ],
          });
        }
        return new Response("Accepted", { status: 202 });
      }
      return new Response("Not Found", { status: 404 });
    });

    const { tools } = setup(() => [legacyDef, evilDef, repoDef], undefined, {
      fetch: fakeFetch as typeof fetch,
    });

    // Untrusted repo .mcp.json servers are separated in readOnly mode and never spawned/probed.
    const readOnlyCatalog = await tools.managedCatalog(ctx(), true);
    expect(readOnlyCatalog.untrustedConnections).toEqual([
      expect.objectContaining({ name: "repo_proj" }),
    ]);
    expect(readOnlyCatalog.connections.map((c) => c.name)).not.toContain("repo_proj");
    await expect(tools.managedCatalog(ctx(), true, "external:repo_proj")).rejects.toThrow(
      /Repository MCP server "repo_proj".*requires owner import/,
    );
    expect(repoFetches).toBe(0);

    // Cross-origin SSE endpoint redirect is refused.
    await expect(tools.describe(ctx(), { server: "evil-sse" })).rejects.toThrow();

    // Legacy 405 POST -> GET SSE auto-fallback discovers tools, resources, and prompts.
    const described = await tools.describe(ctx(), { server: "legacy-sse" });
    expect(postProbeCount).toBe(1);
    expect(described).toMatchObject({
      server: "legacy-sse",
      toolCount: 1,
      resourceCount: 1,
      promptCount: 1,
    });

    const toolRes = await tools.call(ctx(), {
      server: "legacy-sse",
      tool: "ping_legacy",
      arguments: {},
      requestId: "sse-call-1",
    });
    expect(toolRes.text).toBe("legacy-pong");

    const resourceRes = await tools.readResource(ctx(), {
      server: "legacy-sse",
      uri: "config://tiers",
      readOnly: true,
    });
    expect(resourceRes.structuredContent).toEqual({
      rows: [{ tier: "enterprise", limit: 100 }],
    });

    const promptRes = await tools.getPrompt(ctx(), {
      server: "legacy-sse",
      name: "audit_summary",
      arguments: { severity: "high" },
      readOnly: true,
    });
    expect(promptRes).toMatchObject({
      server: "legacy-sse",
      name: "audit_summary",
      description: "Audit (high)",
    });
  });
});
