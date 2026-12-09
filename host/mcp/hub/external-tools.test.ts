import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { withCrewTools } from "../../crews/crew-identity";
import { redactSecretValues } from "../../secrets/secret-redact";
import { HubExternalMcpTools, type ExternalMcpContext } from "./external-tools";
import { McpHub } from "./hub";
import type { InventoryDefinition } from "./inventory";
import type { McpLoadingPolicy } from "./load-policy";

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
      images: [{ type: "image", mimeType: "image/png" }],
      omittedParts: 0,
    });
    const big = await tools.call(ctx(), callInput("big", "r2"));
    expect(big.truncated).toBe(true);
    expect([...big.text].length).toBeLessThanOrEqual(32_000);
    expect(big.omittedParts).toBe(1);
  });

  it("is idempotent per requestId and rejects a changed input", async () => {
    const { dir, tools } = setup((d) => [stdio("ann", d)]);
    const a = await tools.call(ctx(), callInput("look", "same"));
    const b = await tools.call(ctx({ sessionId: "s1#9" }), callInput("look", "same"));
    expect(b).toEqual(a);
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
    await expect(call("denied")).rejects.toThrow(/^remote requires sign-in\.$/);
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
});
