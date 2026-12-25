import { bywireTool } from "./http/bywire";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { request } from "node:http";
import { fileURLToPath } from "node:url";
import { HostStore } from "../store";
import { HostEngine } from "../engine";
import { createHostServer } from "../server";
import { createTunnelIngress, MOBILE_INGRESS_HEADER } from "../security/ingress";
import { McpTokens, MCP_GROUPS } from "./mcp-tokens";
import { mcpCatalog, externalMcpCatalog, managedMcpCatalog } from "./http/grant-scope";
import { sessionRpcTimeoutMs } from "./http/tool-calls";
import {
  conversationToolCatalog,
  sessionConversationToolCatalog,
} from "../conversation/conversation-tools";
import {
  HUB_CALL,
  HUB_DESCRIBE,
  HUB_SEARCH,
  hubCoreTools,
  isPassiveManagedTool,
} from "../conversation/tool-management";
import { isExternalMcpTool } from "../conversation/conversation-external-mcp-tools";
import { assistantThreadToolAllowed } from "../server/tools-assistant-thread";
import { crewToolAllowed, crewToolProfileOf } from "../crews/crew-tools";
import { readAgentDevicesEnabled } from "../devices/device-agent-access";
import { ConversationSecretTools } from "../secrets/conversation-secret-tools";
import { redactSecretValues } from "../secrets/secret-redact";
import { HOST_PROTOCOL_VERSION } from "../../src/features/connections/model/protocol";
import { SOCIAL_TOOLS, socialToolName } from "../../src/features/social/model/social";
import { socialToolCatalog } from "../social/social-tools";
import { ConversationDesktopRelay } from "../conversation/conversation-tools";
import { SharedBrowser } from "../browser/shared-browser";
import { SessionToolsRelay } from "../sessions/session-tools-relay";
import type { SessionGrantScope } from "../sessions/session-authority";
import { ConversationWorkspaceTools } from "../conversation/conversation-workspace-tools";
import { parseLocalSessionLink } from "../../src/features/sessions/model/localSessionReference";
import { DelegationStore } from "../delegation/store";
import { McpHub } from "./hub/hub";
import { inventoryFiles } from "./hub/inventory-sources";
import { withCrewTools } from "../crews/crew-identity";
import { CHILD_DENIED_MCP_ACTIONS } from "./hub/approval-policy";

const cleanup: (() => Promise<void>)[] = [];
const routedAction = (action: string) =>
  !["tools.list", "tools.search", "tools.describe", "tools.status"].includes(action) &&
  !isExternalMcpTool(action);
const sessionAction = (action: string, devicesEnabled: boolean) =>
  routedAction(action) && (devicesEnabled || !action.startsWith("devices."));
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function setup(providers: Parameters<typeof createHostServer>[1] = []) {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-mcp-http-"));
  const store = new HostStore(join(dir, "host.db"));
  const project = await store.addProject(dir, "MCP test");
  const foreign = await store.addProject(join(dir, "foreign"), "Other");
  const harness = "codex";
  const engine = new HostEngine(store, {
    [harness]: {
      send: async () => {},
      stop: async () => {},
      cancel: async () => {},
      bind: () => {},
      approve: () => {},
      answer: () => {},
    },
  });
  const mcpHub = new McpHub({
    dataDir: dir,
    files: inventoryFiles({}, dir),
    accountDirs: async () => ({ claude: [], codex: [] }),
    projectCwd: async (id) => (await store.project(id).catch(() => undefined))?.cwd,
  });
  const server = await createHostServer(
    engine,
    providers,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    mcpHub,
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const device = await store.issueDevice("Owner");
  cleanup.push(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    await server.closeResources();
    await engine.close();
    await store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const tokens = new McpTokens(store);
  const grant = async (scopes: object, projectId = project.id) =>
    await tokens.create({
      name: "Test",
      projectId,
      scopes,
      expiresAt: Date.now() + 60_000,
    });
  const rpc = async (method: string, params: object = {}, token = device.token) => {
    const res = await fetch(`${url}/rpc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        version: HOST_PROTOCOL_VERSION,
        environmentId: store.environmentId,
        method,
        params,
      }),
    });
    return { status: res.status, headers: res.headers, body: (await res.json()) as any };
  };
  const send = async (
    token: string,
    method = "tools/list",
    params: object = {},
    route = "/mcp",
    headers: Record<string, string> = {},
  ) => {
    const res = await fetch(url + route, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    return { status: res.status, headers: res.headers, body: (await res.json()) as any };
  };
  const hub = (token: string, name: string, args: object, route = "/mcp") =>
    send(token, "tools/call", { name, arguments: args }, route);
  const call = (token: string, id: string, input: object = {}, route = "/mcp") =>
    hub(token, HUB_CALL, { id, input }, route);
  const search = async (token: string, args: object = {}, route = "/mcp") =>
    (await hub(token, HUB_SEARCH, args, route)).body.result.structuredContent.data;
  const searchIds = async (token: string, route = "/mcp") => {
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await search(token, { limit: 20, cursor }, route);
      ids.push(...page.tools.map((tool: { id: string }) => tool.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(new Set(ids).size).toBe(ids.length);
    return ids.sort();
  };
  return {
    store,
    engine,
    project,
    foreign,
    server,
    tokens,
    grant,
    rpc,
    send,
    hub,
    call,
    search,
    searchIds,
    url,
    mcpHub,
    harness,
  };
}

it("keeps room-only tools out of coding session discovery", async () => {
  const s = await setup();
  const session = await s.engine.command({
    type: "create",
    workspaceMode: "current",
    commandId: "coding-discovery",
    projectId: s.project.id,
    harness: "codex",
    model: "fixture",
    runtimeMode: "supervised",
  });
  const token = (await s.server.conversationAccess.issueSessionGrant(session.sessionId)).token;
  const list = await s.send(token, "tools/list", {}, "/mcp/conversation");
  expect(list.body.result.tools).toEqual([...hubCoreTools(), bywireTool]);
  const devicesEnabled = await readAgentDevicesEnabled(s.store);
  expect(await s.searchIds(token, "/mcp/conversation")).toEqual(
    sessionConversationToolCatalog()
      .filter((tool) => sessionAction(tool.action, devicesEnabled))
      .map((tool) => `conversation:${tool.action}`)
      .sort(),
  );
  for (const query of ["work.compose", "tools.selfCheck", "models.pool.list"]) {
    const reply = await s.hub(token, HUB_SEARCH, { query }, "/mcp/conversation");
    expect(
      reply.body.result.structuredContent.data.tools.map((tool: { action: string }) => tool.action),
    ).not.toContain(query);
    const denied = await s.hub(token, HUB_CALL, { id: `conversation:${query}`, input: {} });
    expect(denied.body.result.content[0].text).toContain("Unknown or unavailable tool ID.");
  }
  expect((await s.hub(token, "conversation_sessions_list", {})).body.result.isError).toBe(true);
});

it("rejects an outer retry ID for terminal writes before either attempt can execute", async () => {
  const s = await setup();
  const session = await s.engine.command({
    type: "create",
    commandId: "terminal-retry",
    workspaceMode: "current",
    projectId: s.project.id,
    harness: "codex",
    model: "fixture",
    runtimeMode: "supervised",
  });
  const { token } = await s.server.conversationAccess.issueSessionGrant(session.sessionId);
  const write = vi.spyOn(ConversationDesktopRelay.prototype, "call");
  const args = {
    id: "conversation:terminals.write",
    requestId: "retry",
    input: { terminalId: "fixture", data: "Fixture" },
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await s.hub(token, HUB_CALL, args);
    expect(response.body.result.content[0].text).toContain("retry contract in input");
  }
  expect(write).not.toHaveBeenCalled();
});

it("uses verified companion grants for one session catalog and rechecks their revocation", async () => {
  const s = await setup();
  const session = await s.engine.command({
    type: "create",
    workspaceMode: "current",
    commandId: "hub-companions",
    projectId: s.project.id,
    harness: "codex",
    model: "fixture",
    runtimeMode: "supervised",
  });
  const social = await s.server.social.issueSessionGrant(session.sessionId);
  const logs = await s.server.runtimeLogAccess.issueSessionGrant(session.sessionId);
  const { token } = await s.server.conversationAccess.issueSessionGrant(
    session.sessionId,
    undefined,
    undefined,
    undefined,
    undefined,
    () => ({
      wiredServers: [],
      tokenForGroup: async (group) => (group === "social" ? social.token : logs.token),
    }),
  );
  const route = "/mcp/conversation";
  expect((await s.send(token, "tools/list", {}, route)).body.result.tools).toEqual([
    ...hubCoreTools(),
    bywireTool,
  ]);
  const settings = await s.rpc("mcp.hub.loading.get", { projectId: s.project.id });
  expect(settings.body.result.builtInSessions[0].groups).toEqual(
    MCP_GROUPS.map((group) => ({ group, attached: true, verifiedAt: expect.any(Number) })),
  );
  for (const id of ["conversation:sessions.list", "runtime-logs:sources", "social:accounts.list"]) {
    const search = await s.search(token, { query: id }, route);
    expect(search.tools[0]).toMatchObject({ id, inputSchema: expect.any(Object) });
    expect((await s.call(token, id, {}, route)).body.result.isError).toBeUndefined();
  }
  s.server.runtimeLogAccess.revokeSessionGrant(logs.token);
  const reply = await s.call(token, "runtime-logs:sources", {}, route);
  expect(reply.body.result.isError).toBe(true);
  expect(JSON.stringify(reply.body)).not.toContain(logs.token);
});

it("gives a Room thread the same core and its own action scope", async () => {
  const s = await setup();
  vi.spyOn(s.server.assistant, "threadBinding").mockResolvedValue({
    id: "room-hub",
    projectId: s.project.id,
  });
  const { token } = await s.server.conversationAccess.issueThreadGrant("room-hub", s.project.id);
  const route = "/mcp/conversation";
  expect((await s.send(token, "tools/list", {}, route)).body.result.tools).toEqual(hubCoreTools());
  expect((await s.search(token, { query: "sessions.list" }, route)).tools[0]).toMatchObject({
    id: "conversation:sessions.list",
  });
  expect(await s.searchIds(token, route)).toEqual(
    conversationToolCatalog()
      .filter((tool) => routedAction(tool.action) && assistantThreadToolAllowed(tool.action))
      .map((tool) => `conversation:${tool.action}`)
      .sort(),
  );
  expect(
    (
      await s.call(
        token,
        "conversation:files.write",
        { path: "fixture.txt", content: "Fixture" },
        route,
      )
    ).body.result.content[0].text,
  ).toContain("Unknown or unavailable tool ID.");
});

it("requires owner authority and an exact Host project for native MCP configuration", async () => {
  const s = await setup();
  const grant = await s.grant({ conversation: ["read"] });
  const discover = { command: "mcp_discover", args: {} };
  expect((await s.rpc("mcp.config.call", discover, grant.token)).status).toBe(401);
  expect(
    (await s.rpc("mcp.config.call", { ...discover, projectId: "unknown" })).body.error,
  ).toContain("Project is not registered on this machine");
  expect(
    (await s.rpc("mcp.config.call", { ...discover, args: { cwd: s.project.cwd } })).body.error,
  ).toContain("Invalid MCP configuration operation");
  expect(
    (
      await s.rpc("mcp.config.call", {
        command: "mcp_add",
        args: { provider: "cursor", scope: "project", name: "test", config: "{}" },
      })
    ).body.error,
  ).toContain("This MCP scope requires a project");
  vi.stubEnv("BYCODA_MCP_HELPER_EXECUTABLE", join(s.project.cwd, "missing-native-app"));
  expect(
    (await s.rpc("mcp.config.call", { ...discover, projectId: s.project.id })).body.result,
  ).toEqual({ connections: [], warnings: [], nativeConfigAvailable: false });
});

it("scopes the gateway and runs a Hub-managed read tool without asking in every mode", async () => {
  const s = await setup();
  const fixture = fileURLToPath(
    new URL("./hub/fixtures/annotated-mcp-server.mjs", import.meta.url),
  );
  const added = await s.rpc("mcp.hub.servers", {
    action: "add",
    name: "example",
    projectId: s.project.id,
    config: { command: process.execPath, args: [fixture] },
  });
  expect(added.body.error).toBeUndefined();
  const inventory = await s.rpc("mcp.hub.loading.get", { projectId: s.project.id });
  const name = inventory.body.result.inventory.find(
    (row: { managed?: { name: string } }) => row.managed?.name === "example",
  ).name;
  const legacy = await s.grant({ conversation: ["read"] });
  const gateway = await s.grant({ hub: ["read"], "runtime-logs": ["read"] });
  const other = await s.grant({ hub: ["read"] }, s.foreign.id);
  await expect(s.grant({ hub: ["write"] })).rejects.toThrow(/Invalid MCP scopes/);

  // `/mcp` offers what each grant may use: bycoda tools, MCP servers or both.
  const listed = async (token: string) => (await s.send(token)).body.result.tools;
  expect(await listed(legacy.token)).toEqual(hubCoreTools());
  expect(await listed(gateway.token)).toEqual([...hubCoreTools(), bywireTool]);
  expect(await listed(other.token)).toEqual([bywireTool]);
  const fuse = async (token: string, args: object) =>
    (await s.hub(token, "bywire", args)).body.result;
  const readRef = `${name}/look`;
  const overview = await fuse(gateway.token, {});
  expect(overview.structuredContent.data.unindexedConnections).toEqual([
    expect.objectContaining({ name }),
  ]);
  // A general search names the server and the call that continues there.
  expect((await s.search(gateway.token)).bywire).toEqual({ describe: [name] });
  expect(await s.search(legacy.token)).not.toHaveProperty("bywire");
  expect(JSON.stringify(await fuse(other.token, {}))).not.toContain(name);
  expect((await fuse(legacy.token, {})).isError).toBe(true);
  const indexed = await fuse(gateway.token, { describe: name });
  // A read grant sees and runs only what the server marks read-only and not destructive.
  expect(
    indexed.structuredContent.data.tools.map((tool: { tool: string }) => tool.tool).sort(),
  ).toEqual([`${name}/hang`, readRef]);
  const granted = await fuse(gateway.token, { call: readRef, requestId: "g1" });
  expect(granted.isError).not.toBe(true);
  expect(granted.content[0].text).toContain("ok:");
  const denied = await fuse(gateway.token, { call: `${name}/risky`, requestId: "g2" });
  expect(denied.content[0].text).toContain("Unknown or unavailable MCP tool.");
  const supervised = await s.engine.command({
    type: "create",
    commandId: "external-supervised",
    workspaceMode: "current",
    projectId: s.project.id,
    harness: "codex",
    model: "fixture",
    runtimeMode: "supervised",
  });
  const supervisedGrant = await s.server.conversationAccess.issueSessionGrant(supervised.sessionId);
  const description = await fuse(supervisedGrant.token, { describe: readRef });
  // The owner chose this connection, so its read annotation counts and no desktop is needed.
  expect(description.structuredContent.data.content).toContain(
    `// tool: ${readRef} | scope: read | approval: existing-host-gates`,
  );
  const supervisedRead = await fuse(supervisedGrant.token, { call: readRef, requestId: "s1" });
  expect(supervisedRead.isError).not.toBe(true);
  expect(supervisedRead.content[0].text).toContain("ok:");
  const planId = "conversation:mcp.execute";
  const mixedMedia = await fuse(supervisedGrant.token, {
    call: readRef,
    arguments: { media: true },
    requestId: "mixedMedia",
  });
  const [summary, sound, picture] = mixedMedia.content;
  expect(sound).toMatchObject({ type: "audio", mimeType: "audio/wav" });
  expect(picture).toMatchObject({ type: "image", mimeType: "image/webp" });
  expect(JSON.parse(summary.text).data).toMatchObject({
    omittedParts: 1,
    attachments: [{ type: "audio", channels: 1, sampleRate: 48000 }, { type: "image" }],
  });
  expect(JSON.stringify(mixedMedia.structuredContent)).not.toContain(sound.data);
  const sourceMedia = {
    server: name,
    tool: "look",
    arguments: { media: true },
    requestId: "media-plan",
    format: "media",
  };
  const selected = await s.hub(supervisedGrant.token, HUB_CALL, {
    id: planId,
    input: {
      sources: [sourceMedia],
      where: "r => r.type === 'audio'",
      includeMedia: true,
      select: ["bytes"],
    },
  });
  expect(selected.body.result.content.slice(1)).toEqual([sound]);
  expect(JSON.parse(selected.body.result.content[0].text).data.rows).toEqual([
    { bytes: Buffer.from(sound.data, "base64").length },
  ]);
  const metadata = await s.hub(supervisedGrant.token, HUB_CALL, {
    id: planId,
    input: {
      sources: [sourceMedia],
      cachedOnly: true,
      transform: "rows=>rows.map(r=>({size:r.type==='image'?r.width*r.height:r.durationMs}))",
    },
  });
  expect(metadata.body.result.content).toHaveLength(1);
  expect(JSON.parse(metadata.body.result.content[0].text).data.rows).toEqual([
    { size: 76 },
    { size: expect.any(Number) },
  ]);
  const mediaTypes = await s.hub(supervisedGrant.token, HUB_CALL, {
    id: "conversation:mcp.types",
    input: { server: name, tool: "look", format: "media" },
  });
  expect(mediaTypes.body.result.content[0].text).toContain("durationMs");
  const inline = {
    call: readRef,
    requestId: "inline",
    timeoutSeconds: 8,
    code: "rows => rows[0].values.reduce((a,b)=>a+b,0)",
  };
  const dataOf = (result: { content: { text: string }[] }) =>
    JSON.parse(result.content[0].text).data;
  for (const { token } of [supervisedGrant, gateway])
    expect(dataOf(await fuse(token, inline)).rows).toEqual([{ value: 3 }]);
  const paged = {
    call: readRef,
    code: "rows => Array.from({length:21}, (_,i)=>({i}))",
    limit: 20,
  };

  const { nextOffset, requestId } = dataOf(await fuse(supervisedGrant.token, paged));
  expect(nextOffset).toBe(20);
  expect(requestId).toBeTruthy();
  const nextPage = await fuse(supervisedGrant.token, { ...paged, offset: nextOffset, requestId });
  expect(dataOf(nextPage).rows).toEqual([{ i: 20 }]);
  const missing = await fuse(supervisedGrant.token, {
    ...paged,
    offset: nextOffset,
    requestId: "missing",
  });
  expect(missing.content[0].text).toContain("expired or missing");
  const writeQuery = await fuse(supervisedGrant.token, { ...inline, call: `${name}/mutate` });
  expect(writeQuery.content[0].text).toContain("trusted read-only");
  const types = await s.hub(supervisedGrant.token, HUB_CALL, {
    id: "conversation:mcp.types",
    input: { server: name, tool: "look" },
  });
  expect(types.body.result.content[0].text).toContain("values: number[]");
  const source = { server: name, tool: "look", arguments: {}, requestId: "plan-read" };
  const invalid = await s.hub(supervisedGrant.token, HUB_CALL, {
    id: planId,
    input: { sources: [source], transform: "rows => rows.map(r => ({value:r.missing}))" },
  });
  expect(invalid.body.result.content[0].text).toContain("TS2339");
  const unread = await s.hub(supervisedGrant.token, HUB_CALL, {
    id: planId,
    input: { sources: [source], cachedOnly: true },
  });
  expect(unread.body.result.content[0].text).toContain("expired or missing");
  const plan = {
    id: planId,
    input: { sources: [source], where: "(row: {ok:boolean}) => row.ok === true", select: ["ok"] },
  };
  const planDescription = await s.hub(supervisedGrant.token, HUB_DESCRIBE, { ids: [planId] });
  expect(JSON.parse(planDescription.body.result.structuredContent.data.content).tools[0].id).toBe(
    planId,
  );
  const planned = await s.hub(supervisedGrant.token, HUB_CALL, plan);
  expect(planned.body.result.content[0].text).toContain('"matched":1');
  const shortcut = await s.hub(
    supervisedGrant.token,
    "bywire",
    {
      reads: { sample: name + "/look" },
      max: "ok",
      select: ["ok"],
    },
    "/mcp/conversation",
  );
  const envelope = JSON.parse(shortcut.body.result.content[0].text);
  expect(envelope).toMatchObject({
    untrusted: true,
    source: "mcp-server",
    data: { max: "ok", uniqueTop: true, rows: [{ ok: true }] },
  });
  expect(envelope.data).not.toHaveProperty("hasMore");
  expect(envelope.data).not.toHaveProperty("total");
  expect(shortcut.body.result.structuredContent).toEqual(envelope);
  const deniedShortcut = await s.hub(
    supervisedGrant.token,
    "bywire",
    {
      reads: { sample: { server: name, tool: "risky" } },
    },
    "/mcp/conversation",
  );
  expect(deniedShortcut.body.result.isError).toBe(true);

  // A write without a request ID runs once: the ledger refuses a quick repeat of the same call.
  const trusted = await s.engine.command({
    type: "create",
    commandId: "external-full-access",
    workspaceMode: "current",
    projectId: s.project.id,
    harness: "codex",
    model: "fixture",
    runtimeMode: "full-access",
  });
  const trustedGrant = await s.server.conversationAccess.issueSessionGrant(trusted.sessionId);
  const keylessWrite = () =>
    s.hub(
      trustedGrant.token,
      "bywire",
      { call: `${name}/risky`, arguments: {} },
      "/mcp/conversation",
    );
  const firstWrite = await keylessWrite();
  expect(firstWrite.body.result.isError).not.toBe(true);
  const repeatedWrite = await keylessWrite();
  expect(repeatedWrite.body.result.isError).toBe(true);
  expect(repeatedWrite.body.result.content[0].text).toContain(
    "already ran less than 30 seconds ago",
  );

  // The read above taught the Host this tool, so the next session starts with its fields. A session
  // may also call writes, which are marked.
  const sessionInit = await s.send(
    supervisedGrant.token,
    "initialize",
    { protocolVersion: "2025-11-25" },
    "/mcp/conversation",
  );
  expect(sessionInit.body.result.serverInfo.name).not.toBe("bywire");
  expect(sessionInit.body.result.instructions).toMatch(
    new RegExp(`\n${name}/ look\\(.*\\)=>\\{ok:boolean;`),
  );
  expect(sessionInit.body.result.instructions).toMatch(/ risky\(.*requestId\?\)/);

  // Standalone `/mcp/bywire` route: serves only `bywire` (`serverInfo.name === "bywire"`),
  // rejects non-hub grants, and handles discovery, describe, direct calls, and read-only plans.
  const deniedBywireRoute = await s.send(legacy.token, "tools/list", {}, "/mcp/bywire");
  expect(deniedBywireRoute.status).toBe(401);
  const bywireInit = await s.send(
    gateway.token,
    "initialize",
    { protocolVersion: "2025-11-25" },
    "/mcp/bywire",
  );
  expect(bywireInit.body.result.serverInfo).toEqual({ name: "bywire", version: "1.0.0" });
  expect(bywireInit.body.result.instructions).toContain("bywire");
  // The indexed tools come with the connection, so a client can query them without discovery.
  expect(bywireInit.body.result.instructions).toContain(`${name}/ look`);
  expect(bywireInit.body.result.instructions).not.toContain("risky");
  expect(bywireInit.body.result.instructions).not.toContain("conversation_tools_search");
  const bywireOnlyList = await s.send(gateway.token, "tools/list", {}, "/mcp/bywire");
  expect(bywireOnlyList.body.result.tools).toEqual([bywireTool]);
  const rejectedHubTool = await s.hub(gateway.token, HUB_SEARCH, {}, "/mcp/bywire");
  expect(rejectedHubTool.body.result.isError).toBe(true);
  expect(rejectedHubTool.body.result.content[0].text).toContain("Only bywire is offered");

  const standaloneSearch = await s.hub(gateway.token, "bywire", { search: "look" }, "/mcp/bywire");
  expect(
    standaloneSearch.body.result.structuredContent.data.tools.map((t: { tool: string }) => t.tool),
  ).toEqual([`${name}/look`]);
  const standaloneDescribe = await s.hub(
    gateway.token,
    "bywire",
    { describe: `${name}/look` },
    "/mcp/bywire",
  );
  expect(standaloneDescribe.body.result.structuredContent.data.content).toContain("look");
  const standaloneCall = await s.hub(
    gateway.token,
    "bywire",
    { call: `${name}/look`, arguments: {}, requestId: "standalone-c1" },
    "/mcp/bywire",
  );
  expect(standaloneCall.body.result.isError).not.toBe(true);
  expect(standaloneCall.body.result.content[0].text).toContain("ok:");
  const standaloneFusedCall = await s.hub(
    gateway.token,
    "bywire",
    { call: `${name}/look`, max: "ok", select: ["ok"] },
    "/mcp/bywire",
  );
  expect(JSON.parse(standaloneFusedCall.body.result.content[0].text)).toMatchObject({
    untrusted: true,
    source: "mcp-server",
    data: { max: "ok", uniqueTop: true, rows: [{ ok: true }] },
  });
  const standaloneDeniedWrite = await s.hub(
    gateway.token,
    "bywire",
    { call: `${name}/risky`, arguments: {}, requestId: "standalone-w1" },
    "/mcp/bywire",
  );
  expect(standaloneDeniedWrite.body.result.isError).toBe(true);
  const standaloneDeniedManaged = await s.hub(
    gateway.token,
    "bywire",
    { reads: { a: "bycoda:github/list" } },
    "/mcp/bywire",
  );
  expect(standaloneDeniedManaged.body.result.isError).toBe(true);
  expect(standaloneDeniedManaged.body.result.content[0].text).toContain("Managed integrations");
  const reused = await s.hub(supervisedGrant.token, HUB_CALL, {
    id: planId,
    input: { sources: [source], cachedOnly: true, limit: 0 },
  });
  expect(reused.body.result.content[0].text).toContain('"rows":[]');
  const computed = await s.hub(supervisedGrant.token, HUB_CALL, {
    id: planId,
    input: {
      sources: [source],
      cachedOnly: true,
      transform: "(rows: Row[]) => rows.map(r => ({sum:r.values.reduce((a,b)=>a+b,0)}))",
    },
  });
  expect(computed.body.result.content[0].text).toContain('"sum":3');
  const blocked = await s.hub(supervisedGrant.token, HUB_CALL, {
    id: planId,
    input: { sources: [{ ...source, tool: "mutate" }] },
  });
  expect(blocked.body.result.content[0].text).toContain("trusted read-only");
  expect((await s.hub(gateway.token, HUB_CALL, plan)).body.result.content[0].text).toContain(
    "Unknown or unavailable tool ID.",
  );
  const supervisedWrite = await fuse(supervisedGrant.token, {
    call: `${name}/mutate`,
    requestId: "s2",
  });
  expect(supervisedWrite).toMatchObject({
    isError: true,
    content: [
      { type: "text", text: expect.stringContaining("owner approval needs the bycoda desktop") },
    ],
  });
  const owner = await s.engine.command({
    type: "create",
    commandId: "external-owner",
    workspaceMode: "current",
    projectId: s.project.id,
    harness: "codex",
    model: "fixture",
    runtimeMode: "full-access",
  });
  const { token } = await s.server.conversationAccess.issueSessionGrant(owner.sessionId);
  const ownerIndex = await fuse(token, { describe: name });
  expect(ownerIndex.structuredContent.data.tools).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ tool: readRef, output: expect.stringContaining("ok: boolean") }),
      expect.objectContaining({ tool: `${name}/mutate`, write: true }),
    ]),
  );
  const found = await fuse(token, { search: "look" });
  expect(found.structuredContent.data.tools[0]).toMatchObject({ tool: readRef });
  expect(found.structuredContent.data.tools[0]).not.toHaveProperty("write");
  const read = await fuse(token, { call: readRef, requestId: "r1" });
  expect(read.isError).not.toBe(true);
  expect(read.content[0].text).toContain("ok:");
  expect(read.content[1]).toMatchObject({ type: "image", mimeType: "image/png" });
  expect(read.structuredContent).toMatchObject({
    untrusted: true,
    source: "mcp-server",
    data: { reply: { ok: true, values: [1, 2] } },
  });
  const marker = "fixture-catalog-value";
  const redact = vi
    .spyOn(ConversationSecretTools.prototype, "redact")
    .mockImplementation(async (projectId, value) =>
      projectId === s.project.id
        ? redactSecretValues(value, [{ name: "FIXTURE", value: marker }])
        : value,
    );
  const peek = vi.spyOn(s.mcpHub, "peek").mockResolvedValue({
    tools: [
      {
        name: "look",
        description: marker,
        inputSchema: { type: "object", properties: { [marker]: {} } },
      },
    ],
  });
  for (const args of [{ search: "look" }, { describe: name }, { describe: readRef }]) {
    const discovery = await fuse(token, args);
    const result = JSON.stringify(discovery);
    expect(result.includes(marker)).toBe(false);
    expect(result).toContain("[secret:FIXTURE]");
    expect(discovery.isError).toBeUndefined();
  }
  const badFormat = await s.hub(token, HUB_DESCRIBE, {
    ids: ["conversation:notes.list"],
    format: "yaml",
  });
  expect(badFormat.body.result.isError).toBe(true);
  expect(badFormat.body.result.content[0].text).toContain("Invalid format");
  expect(redact).toHaveBeenCalledWith(s.project.id, expect.anything());
  // A server with a broken catalog is reported by bywire and leaves bycoda's own search alone.
  peek.mockResolvedValue({ tools: [{ name: "look", description: 42 }] });
  const recovered = await s.search(token, { query: "conversation:notes.list" });
  expect(recovered.tools[0]?.id).toBe("conversation:notes.list");
  expect((await fuse(token, {})).structuredContent.data.connectionErrors).toEqual([
    { name, error: "MCP catalog unavailable." },
  ]);
  peek.mockRestore();
  const write = await fuse(gateway.token, { call: `${name}/mutate`, requestId: "r2" });
  expect(write.isError).toBe(true);
  expect(write.content[0].text).toContain("Unknown or unavailable MCP tool.");

  const probe = { name, projectId: s.project.id };
  expect((await s.rpc("mcp.hub.probe", probe, gateway.token)).status).toBe(401);
  expect((await s.rpc("mcp.hub.probe", probe)).body.result).toMatchObject({
    checkedAt: expect.any(Number),
    toolCount: 5,
    tools: expect.arrayContaining(["look"]),
  });
});

it("lets the owner open undeclared tools to read-only access until the server address changes", async () => {
  const s = await setup();
  const endpoint = "https://mcp.example.test/wiki";
  const nativeFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (address, init) => {
    if (!String(address).startsWith(endpoint)) return nativeFetch(address, init);
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    const message = JSON.parse(String(init?.body));
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: message.id, result });
    if (message.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (message.method === "initialize")
      return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} } });
    if (message.method === "tools/list")
      return reply({
        tools: [
          { name: "ask", inputSchema: { type: "object" } },
          { name: "erase", inputSchema: { type: "object" } },
        ],
      });
    return reply({ content: [{ type: "text", text: "answer" }] });
  });
  const servers = (change: object) =>
    s.rpc("mcp.hub.servers", { name: "wiki", projectId: s.project.id, ...change });
  await servers({ action: "add", config: { url: endpoint } });

  const entry = async () => {
    const { result } = (await s.rpc("mcp.hub.loading.get", { projectId: s.project.id })).body;
    return {
      ...result.inventory.find(
        (row: { managed?: { name: string } }) => row.managed?.name === "wiki",
      ),
      check: Object.values(result.lastChecks ?? {})[0],
    };
  };
  const { name } = await entry();
  const { token } = await s.grant({ hub: ["read"] });
  const ask = async (tool: string) => {
    await s.hub(token, "bywire", { describe: name }, "/mcp/bywire");
    const { body } = await s.hub(token, "bywire", { call: `${name}/${tool}` }, "/mcp/bywire");
    return body.result.content[0].text as string;
  };
  expect(await ask("ask")).toContain("Read-only tools in Bycoda Settings");
  await s.rpc("mcp.hub.probe", { name, projectId: s.project.id });
  const before = await entry();
  expect(before).toMatchObject({ readTools: [], check: { undeclaredTools: ["ask", "erase"] } });
  const change = { action: "setReadTools", revision: before.managed.revision, readTools: ["ask"] };
  expect((await servers(change)).body.error).toBeUndefined();
  expect((await servers(change)).body.error).toBeDefined();
  const after = await entry();
  // The check stays valid, so Settings can still list the other tools.
  expect(after).toMatchObject({ readTools: ["ask"], check: before.check });
  expect(await ask("ask")).toContain("answer");
  expect(await ask("erase")).toContain("Unknown or unavailable MCP tool");
  // A tool name alone gets the callable reference, and a withheld tool stays unnamed.
  const bare = async (args: object) =>
    (await s.hub(token, "bywire", args, "/mcp/bywire")).body.result.content[0].text as string;
  expect(await bare({ call: "ask" })).toContain(`Available: ${name}/ask.`);
  expect(await bare({ reads: { a: "ask" } })).toContain(`Available: ${name}/ask.`);
  expect(await bare({ call: "erase" })).not.toContain("Available");
  await servers({
    action: "update",
    revision: after.managed.revision,
    config: { url: `${endpoint}/other` },
  });
  expect((await entry()).readTools).toEqual([]);
});

it("asks the owner before invoking a write through a wired HTTP connection", async () => {
  const s = await setup();
  const endpoint = "https://mcp.example.test/wired";
  const nativeFetch = globalThis.fetch;
  const upstreamCall = vi.fn();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (address, init) => {
    if (address !== endpoint) return nativeFetch(address, init);
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    const message = JSON.parse(String(init?.body));
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: message.id, result });
    if (message.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (message.method === "initialize")
      return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} } });
    if (message.method === "tools/list")
      return reply({ tools: [{ name: "update", inputSchema: { type: "object" } }] });
    upstreamCall(message.params);
    return reply({ content: [{ type: "text", text: "done" }] });
  });
  const add = await s.rpc("mcp.hub.servers", {
    action: "add",
    name: "wired",
    projectId: s.project.id,
    config: { url: endpoint },
  });
  expect(add.body.error).toBeUndefined();
  expect(
    (await s.rpc("mcp.hub.loading.set", { mode: "always", direct: [], expectedRevision: 0 })).body
      .error,
  ).toBeUndefined();
  const inventory = await s.rpc("mcp.hub.loading.get", { projectId: s.project.id });
  const name: string = inventory.body.result.inventory.find(
    (row: { managed?: { name: string } }) => row.managed?.name === "wired",
  ).name;
  const created = await s.engine.command({
    type: "create",
    workspaceMode: "current",
    commandId: "wired-call",
    projectId: s.project.id,
    harness: "codex",
    model: "fixture",
    runtimeMode: "supervised",
  });
  const { token } = await s.server.conversationAccess.issueSessionGrant(
    created.sessionId,
    undefined,
    undefined,
    undefined,
    undefined,
    () => ({ wiredServers: [name], tokenForGroup: async () => undefined }),
  );
  const unattached = await s.server.conversationAccess.issueSessionGrant(created.sessionId);
  expect((await s.send(unattached.token, "tools/list", {}, `/mcp/ext/${name}`)).status).toBe(404);
  expect(
    (await s.rpc("mcp.hub.loading.set", { mode: "onDemand", direct: [], expectedRevision: 1 })).body
      .error,
  ).toBeUndefined();
  const approve = vi
    .spyOn(ConversationDesktopRelay.prototype, "call")
    .mockResolvedValue({ approved: false });
  const call = () =>
    s.send(token, "tools/call", { name: "update", arguments: {} }, `/mcp/ext/${name}`);
  const denied = await call();
  expect(denied.status).toBe(200);
  expect(denied.body.result).toMatchObject({ isError: true });
  expect(denied.body.result.content[0].text).toContain("Owner denied this MCP call.");
  expect(approve).toHaveBeenCalledWith(
    "mcp.call.authorize",
    expect.objectContaining({ server: name, tool: "update" }),
    s.project.cwd,
    expect.objectContaining({ projectId: s.project.id }),
    expect.any(Function),
  );
  expect(upstreamCall).not.toHaveBeenCalled();
  approve.mockResolvedValue({ approved: true });
  expect((await call()).body.result.isError).toBe(false);
  expect(upstreamCall).toHaveBeenCalledOnce();
  expect((await call()).body.result.content[0].text).toContain("bycoda.dev/requestId");
  expect(upstreamCall).toHaveBeenCalledOnce();

  const keyed = (requestId: string, args = {}) =>
    s.send(
      token,
      "tools/call",
      {
        name: "update",
        arguments: args,
        _meta: { "bycoda.dev/requestId": requestId },
      },
      `/mcp/ext/${name}`,
    );
  expect((await keyed("save-1")).body.result.isError).toBe(false);
  expect((await keyed("save-1")).body.result.isError).toBe(false);
  expect(upstreamCall).toHaveBeenCalledTimes(2);
  expect(upstreamCall).toHaveBeenLastCalledWith({ name: "update", arguments: {} });
  expect((await keyed("save-1", { changed: true })).body.result.isError).toBe(true);
  expect((await keyed("")).body.result.isError).toBe(true);
  expect(upstreamCall).toHaveBeenCalledTimes(2);
  expect((await keyed("save-2")).body.result.isError).toBe(false);
  expect(upstreamCall).toHaveBeenCalledTimes(3);

  const head = await s.store.session(created.sessionId);
  await s.store.save(
    {
      ...head,
      revision: head.revision + 1,
      session: {
        ...head.session,
        modelSettings: withCrewTools({}, { tools: { preset: "custom", mcpServers: ["another"] } }),
      },
    },
    { type: "test.restrict-mcp" },
  );
  expect((await call()).status).toBe(404);
  mkdirSync(s.foreign.cwd);
  const other = await s.engine.command({
    type: "create",
    workspaceMode: "current",
    commandId: "foreign-wired-call",
    projectId: s.foreign.id,
    harness: "codex",
    model: "fixture",
    runtimeMode: "supervised",
  });
  const foreign = await s.server.conversationAccess.issueSessionGrant(other.sessionId);
  expect((await s.send(foreign.token, "tools/list", {}, `/mcp/ext/${name}`)).status).toBe(404);
  expect(upstreamCall).toHaveBeenCalledTimes(3);
});

it("manages a Headless Host Hub server with owner authority and a registered project", async () => {
  const s = await setup();
  const grant = await s.grant({ conversation: ["read"] });
  const method = "mcp.hub.servers";
  const add = { action: "add", name: "catalog", config: { url: "https://mcp.example.test" } };
  expect((await s.rpc(method, add, grant.token)).status).toBe(401);
  expect((await s.rpc(method, { ...add, projectId: "unknown" })).body.error).toBeDefined();
  const projectId = s.project.id;
  const { result } = (await s.rpc(method, { ...add, projectId })).body;
  expect(result).toMatchObject({ name: add.name, enabled: true });
  expect((await s.rpc(method, { action: "get", name: add.name })).body.error).toBeDefined();
  const loading = (await s.rpc("mcp.hub.loading.get", { projectId })).body.result;
  expect(loading.inventory).toContainEqual(
    expect.objectContaining({
      managed: expect.objectContaining({ name: add.name, scope: "project" }),
    }),
  );
  expect(JSON.stringify(loading)).not.toContain(add.config.url);
  expect(
    (
      await s.rpc(method, {
        action: "remove",
        name: add.name,
        revision: result.revision,
        projectId,
      })
    ).body.result,
  ).toEqual({ removed: true });
});

it.each(["parent", "store child", "settings child", "settings grandchild", "advisor"])(
  "filters Host agents tools for %s across catalog, discovery and MCP",
  async (kind) => {
    const s = await setup();
    const link = (parentSessionId: string, linkKind = "subagent") => ({
      delegationParent: JSON.stringify({
        parentSessionId,
        runId: `run-${parentSessionId}`,
        kind: linkKind,
        model: "fixture",
        startedAt: 1,
      }),
    });
    const create = (commandId: string, modelSettings: Record<string, string>) =>
      s.engine.command({
        type: "create",
        workspaceMode: "current",
        commandId,
        projectId: s.project.id,
        harness: "codex",
        model: "fixture",
        runtimeMode: "supervised",
        modelSettings,
      });
    // A grandchild's parent is itself a child: the depth comes from the chain of links.
    const middle =
      kind === "settings grandchild"
        ? await create("delegation-middle", link("parent"))
        : undefined;
    const created = await create(
      "delegation-catalog",
      kind === "settings child"
        ? link("parent")
        : kind === "advisor"
          ? link("parent", "advisor")
          : middle
            ? link(middle.sessionId)
            : {},
    );
    if (kind === "store child")
      vi.spyOn(DelegationStore.prototype, "list").mockResolvedValue([
        { childSessionId: created.sessionId, parentSessionId: "parent", kind: "subagent" },
      ] as never);
    const token = (await s.server.conversationAccess.issueSessionGrant(created.sessionId)).token;
    const call = async (action: string, input: object = {}) => {
      const response = await s.rpc("conversation.tools.call", { action, input }, token);
      expect(response.body.error).toBeUndefined();
      return response.body.result;
    };
    const all = [
      "agents.list",
      "agents.send",
      "agents.options",
      "agents.delegate",
      "agents.consult",
      "agents.reply",
      "agents.wait",
      "agents.cancel",
    ];
    // A subagent runs its own subagents but never an advisor; advisors and grandchildren only talk.
    const expected = (
      kind === "parent"
        ? all
        : kind === "store child" || kind === "settings child"
          ? all.filter((action) => action !== "agents.consult")
          : ["agents.list", "agents.send"]
    ).sort();
    const passive = new Set(
      managedMcpCatalog(undefined, true)
        .filter(isPassiveManagedTool)
        .map((tool) => tool.id),
    );
    const devicesEnabled = await readAgentDevicesEnabled(s.store);
    expect(await s.searchIds(token)).toEqual(
      sessionConversationToolCatalog()
        .filter(
          ({ action }) =>
            sessionAction(action, devicesEnabled) &&
            // A child, linked by the delegation store or its settings, never signs in or
            // changes MCP connections.
            !(kind !== "parent" && CHILD_DENIED_MCP_ACTIONS.has(action)) &&
            (action.startsWith("agents.")
              ? expected.includes(action)
              : kind !== "advisor" || passive.has(`conversation:${action}`)),
        )
        .map(({ action }) => `conversation:${action}`)
        .sort(),
    );
    const catalog = await call("tools.list");
    if (kind === "advisor") {
      const forbidden = "conversation:notes.create";
      const search = await s.search(token, { query: forbidden });
      expect(search.tools.map((tool: { id: string }) => tool.id)).not.toContain(forbidden);
      expect((await s.hub(token, HUB_DESCRIBE, { ids: [forbidden] })).body.result.isError).toBe(
        true,
      );
      const input = { id: "advisor-note", body: "Fixture" };
      expect((await s.call(token, forbidden, input)).body.result.content[0].text).toContain(
        "Unknown or unavailable tool ID.",
      );
      expect(
        (await s.rpc("conversation.tools.call", { action: "notes.create", input }, token)).body
          .error,
      ).toContain("Advisors can only read and message their parent.");
      const misdirected = await s.call(token, "conversation:agents.send", {
        requestId: "fixture",
        runId: "sibling",
        message: "Question",
      });
      expect(misdirected.body.result.content[0].text).toContain(
        "Advisors can message their parent only.",
      );
    }
    expect(
      catalog.tools
        .filter((tool: any) => tool.action.startsWith("agents."))
        .map((tool: any) => tool.action)
        .sort(),
    ).toEqual(expected);
    expect(catalog.tools.some((tool: any) => tool.action === "sessions.list")).toBe(true);
    const found = await call("tools.search", { family: "agents" });
    expect(found.tools.map((tool: any) => tool.action).sort()).toEqual(expected);
    for (const action of [
      "agents.options",
      "agents.delegate",
      "agents.consult",
      "agents.reply",
      "agents.wait",
      "agents.cancel",
    ]) {
      const described = JSON.parse(
        (await call("tools.describe", { ids: [`conversation:${action}`] })).content,
      ).tools[0];
      const offered = expected.includes(action);
      if (offered) expect(described.action).toBe(action);
      else
        expect(described).toMatchObject({ supported: false, capability: { state: "unsupported" } });
      const status = (await call("tools.status", { ids: [`conversation:${action}`] })).tools[0];
      if (offered) expect(status).toMatchObject({ id: `conversation:${action}`, supported: true });
      else expect(status).toMatchObject({ supported: false, capability: { state: "unsupported" } });
    }
    const listed = await s.send(token, "tools/list", {}, "/mcp/conversation");
    expect(listed.body.result.tools).toEqual([...hubCoreTools(), bywireTool]);
    const search = await s.hub(token, HUB_SEARCH, { family: "agents", limit: 20 });
    expect(
      search.body.result.structuredContent.data.tools.map((tool: any) => tool.action).sort(),
    ).toEqual(expected);
  },
);

it("pages the complete crew catalog and refuses a valid input outside its profile", async () => {
  const s = await setup();
  const modelSettings = withCrewTools({}, { tools: { preset: "read-only" } });
  const created = await s.engine.command({
    type: "create",
    commandId: "crew-catalog",
    workspaceMode: "current",
    projectId: s.project.id,
    harness: "codex",
    model: "fixture",
    runtimeMode: "supervised",
    modelSettings,
  });
  const { token } = await s.server.conversationAccess.issueSessionGrant(created.sessionId);
  const devicesEnabled = await readAgentDevicesEnabled(s.store);
  const profile = crewToolProfileOf(modelSettings);
  expect(await s.searchIds(token)).toEqual(
    sessionConversationToolCatalog()
      .filter(
        ({ action }) => sessionAction(action, devicesEnabled) && crewToolAllowed(profile, action),
      )
      .map(({ action }) => `conversation:${action}`)
      .sort(),
  );
  const denied = await s.call(token, "conversation:notes.create", {
    id: "fixture",
    body: "Fixture",
  });
  expect(denied.body.result.content[0].text).toContain("Unknown or unavailable tool ID.");
});

it("renews a conversation grant lost after admission through the real Host and relay", async () => {
  const s = await setup();
  const session = await s.engine.command({
    type: "create",
    workspaceMode: "current",
    commandId: "renew-initialize",
    projectId: s.project.id,
    harness: "codex",
    model: "fixture",
    runtimeMode: "supervised",
  });
  const access = s.server.conversationAccess;
  const grant = await access.issueSessionGrant(session.sessionId);
  const principal = access.principalForToken.bind(access);
  let checks = 0;
  // Expire the admitted credential at the post-body authorization boundary.
  const spy = vi.spyOn(access, "principalForToken").mockImplementation(async (token) => {
    if (token === grant.token && ++checks === 3) access.revokeSessionGrant(token);
    return await principal(token);
  });
  const relay = new SessionToolsRelay(5_000);
  cleanup.push(async () => {
    spy.mockRestore();
    await relay.close();
  });
  const renew = vi.fn(
    async (scope: SessionGrantScope) =>
      await access.issueSessionGrant(session.sessionId, undefined, scope),
  );
  const capability = await relay.create({ group: "conversation", upstream: s.url, grant, renew });
  const response = await fetch(`${capability.endpoint}/mcp/conversation`, {
    method: "POST",
    signal: AbortSignal.timeout(6_000),
    headers: { Authorization: `Bearer ${capability.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
  });
  expect(response.status).toBe(200);
  expect(((await response.json()) as any).result.serverInfo.name).toBe("bycoda-conversation");
  expect(renew).toHaveBeenCalledExactlyOnceWith(grant.scope);
  expect(await principal(grant.token)).toBeUndefined();
});

it("keeps bounded managed discovery inside external grants and preserves complete session discovery", async () => {
  const s = await setup();
  const grant = await s.grant({ conversation: ["read"] });
  const invalidGroup = await s.send(grant.token, "tools/call", {
    name: "conversation_tools_search",
    arguments: { group: "sessions", query: "model settings" },
  });
  expect(invalidGroup.body.result.isError).toBe(true);
  expect(invalidGroup.body.result.content[0].text).toContain("Unsupported tool group.");
  const search = await s.send(grant.token, "tools/call", {
    name: "conversation_tools_search",
    arguments: { family: "browser", limit: 2 },
  });
  const external = search.body.result.structuredContent.data;
  expect(external.tools).toEqual([]);
  const overview = await s.search(grant.token);
  expect(overview.tools).toEqual([]);
  expect(overview.families.conversation).toHaveProperty("sessions");
  expect(overview.families.conversation).not.toHaveProperty("browser");
  expect(overview.families.conversation).not.toHaveProperty("secrets");
  const hidden = await s.send(grant.token, "tools/call", {
    name: "conversation_tools_describe",
    arguments: { ids: ["conversation:browser.open"] },
  });
  expect(hidden.body.result.isError).toBe(true);
  expect(hidden.body.result.content[0].text).toContain("Unknown or unavailable tool ID.");
  const created = await s.engine.command({
    type: "create",
    workspaceMode: "current",
    commandId: "discovery-test",
    projectId: s.project.id,
    harness: "codex",
    model: "fixture",
    runtimeMode: "supervised",
  });
  const token = (await s.server.conversationAccess.issueSessionGrant(created.sessionId)).token;
  const rpc = await s.rpc(
    "conversation.tools.call",
    { action: "tools.search", input: { family: "browser", limit: 2 } },
    token,
  );
  expect(rpc.body.result.tools).toHaveLength(2);
  expect(rpc.body.result.nextCursor).toBeTruthy();
  expect(rpc.body.result.tools.every((tool: any) => tool.capability === "unknown")).toBe(true);
  const status = await s.send(token, "tools/call", {
    name: "conversation_tools_describe",
    arguments: { ids: ["conversation:browser.preview"] },
  });
  expect(
    JSON.parse(status.body.result.structuredContent.data.content).tools[0].capability.state,
  ).toBe("unknown");
});

it("offers the MCP sign-in request to a session and never to an external grant", async () => {
  const s = await setup();
  const grant = await s.grant({ conversation: ["read", "write"], hub: ["read"] });
  const hidden = await s.send(grant.token, "tools/call", {
    name: "conversation_tools_call",
    arguments: { id: "conversation:mcp.signIn", input: { server: "remote" } },
  });
  expect(hidden.body.result.isError).toBe(true);
  expect(hidden.body.result.content[0].text).toContain("Unknown or unavailable tool ID.");
  const created = await s.engine.command({
    type: "create",
    workspaceMode: "current",
    commandId: "sign-in-test",
    projectId: s.project.id,
    harness: "codex",
    model: "fixture",
    runtimeMode: "supervised",
  });
  const token = (await s.server.conversationAccess.issueSessionGrant(created.sessionId)).token;
  const found = await s.send(token, "tools/call", {
    name: "conversation_tools_search",
    arguments: { query: "mcp sign in" },
  });
  const action = found.body.result.structuredContent.data.tools.find(
    (tool: any) => tool.id === "conversation:mcp.signIn",
  );
  expect(action).toMatchObject({ effects: ["presentation", "local-state"] });
  // The request reaches the Hub, which knows no such connection in this project.
  const call = await s.send(token, "tools/call", {
    name: "conversation_tools_call",
    arguments: { id: "conversation:mcp.signIn", input: { server: "missing" } },
  });
  expect(call.body.result.isError).toBe(true);
  expect(call.body.result.content[0].text).toContain("Unknown MCP connection.");
});

it("routes project MCP management to the session while hiding it from external grants", async () => {
  const s = await setup();
  const grant = await s.grant({ conversation: ["read", "write"], hub: ["read"] });
  const actions = {
    "mcp.list": {},
    "mcp.apply": { server: "fixture" },
    "mcp.setEnabled": { server: "fixture", enabled: false },
  };
  const externalIds = await s.searchIds(grant.token);
  for (const [action, input] of Object.entries(actions)) {
    const id = `conversation:${action}`;
    expect(externalIds).not.toContain(id);
    const rejected = (await s.call(grant.token, id, input)).body.result;
    expect(rejected.isError).toBe(true);
    expect(rejected.content[0].text).toContain("Unknown or unavailable tool ID.");
  }

  const created = await s.engine.command({
    type: "create",
    workspaceMode: "current",
    commandId: "mcp-connection-management",
    projectId: s.project.id,
    harness: s.harness,
    model: "fixture",
    runtimeMode: "full-access",
  });
  const { token } = await s.server.conversationAccess.issueSessionGrant(created.sessionId);
  const ids = await s.searchIds(token);
  for (const action of Object.keys(actions)) expect(ids).toContain(`conversation:${action}`);
  expect(ids).not.toContain("conversation:mcp.servers.list");
  const read = async (action: keyof typeof actions) => {
    const result = (await s.call(token, `conversation:${action}`, actions[action])).body.result;
    expect(result.isError).toBeFalsy();
    return JSON.parse(result.content[0].text);
  };
  expect((await read("mcp.list")).data.connections).toEqual([]);
  const config = join(s.project.cwd, ".mcp.json");
  writeFileSync(
    config,
    JSON.stringify({
      mcpServers: { fixture: { command: "node", args: ["fixture.mjs"] } },
    }),
  );
  expect((await read("mcp.list")).data.connections).toMatchObject([
    { name: "fixture", enabled: true },
  ]);
  expect(await read("mcp.setEnabled")).toEqual({ server: "fixture", operation: "disable" });
  expect((await read("mcp.list")).data.connections).toMatchObject([
    { name: "fixture", enabled: false },
  ]);
  rmSync(config);
  expect(await read("mcp.apply")).toEqual({ server: "fixture", operation: "remove" });
  expect((await read("mcp.list")).data.connections).toEqual([]);
});

it("composes a scoped mobile preview and mounted project panel through the real MCP route", async () => {
  const s = await setup();
  const created = await s.engine.command({
    type: "create",
    workspaceMode: "current",
    commandId: "preview-test",
    projectId: s.project.id,
    harness: "codex",
    model: "fixture",
    runtimeMode: "supervised",
  });
  const token = (await s.server.conversationAccess.issueSessionGrant(created.sessionId)).token;
  let viewport = { width: 1280, height: 720 };
  const browser = vi
    .spyOn(SharedBrowser.prototype, "dispatchForSession")
    .mockImplementation(async (method, params) => {
      if (method === "browser.resize")
        viewport = { width: Number(params.width), height: Number(params.height) };
      return {
        open: true,
        controlling: true,
        leaseId: "own-lease",
        url: "http://127.0.0.1:3000/",
        viewport,
        ...(method === "browser.frame"
          ? { data: "aGVsbG8=", mimeType: "image/png", ...viewport }
          : {}),
      };
    });
  const ui = vi.spyOn(ConversationDesktopRelay.prototype, "call").mockResolvedValue({
    open: true,
    panels: [{ id: "panel", tab: "browser", machine: "project", mounted: true }],
  });
  const args = {
    requestId: "same-preview",
    show: false,
    url: "http://127.0.0.1:3000/",
    width: 390,
    height: 844,
  };
  const first = await s.call(token, "conversation:browser.preview", args);
  const content = first.body.result.content;
  expect(first.body.result.isError).toBeUndefined();
  expect(JSON.parse(content[0].text)).toMatchObject({
    execution: { state: "succeeded" },
    presentation: { state: "mounted" },
    evidence: { frame: { width: 390, height: 844 } },
  });
  expect(content[0].text).not.toContain("aGVsbG8=");
  expect(content[1]).toEqual({ type: "image", data: "aGVsbG8=", mimeType: "image/png" });
  expect(ui).toHaveBeenCalledWith(
    "ui.tools.open",
    { tab: "browser", projectHost: true },
    s.project.cwd,
    expect.objectContaining({ sessionId: created.sessionId }),
    expect.any(Function),
  );
  const before = browser.mock.calls.length;
  await s.call(token, "conversation:browser.preview", args);
  expect(browser).toHaveBeenCalledTimes(before);
  expect(ui).toHaveBeenCalledOnce();
  const opened = await s.call(token, "conversation:browser.open", {
    url: args.url,
    leaseId: "own-lease",
  });
  expect(opened.body.result.isError).toBeUndefined();
  expect(ui).toHaveBeenCalledTimes(2);
  expect(
    browser.mock.calls.every(
      ([, params]) => params.projectId === s.project.id && params.sessionId === created.sessionId,
    ),
  ).toBe(true);
});

it("returns the same verified Host references through scoped RPC and external MCP while preserving read authority", async () => {
  const s = await setup();
  const created = await s.engine.command({
    type: "create",
    workspaceMode: "current",
    commandId: "reference-test",
    projectId: s.project.id,
    harness: "codex",
    model: "fixture",
    runtimeMode: "supervised",
  });
  // A copy: the store hands out its cached head, and a write must extend that head.
  const head = await s.store.session(created.sessionId);
  const snapshot = {
    ...head,
    revision: head.revision + 1,
    session: {
      ...head.session,
      title: "Title [escaped]",
      blocks: [
        { id: "turn-one", role: "user" as const, text: "U".repeat(7000) },
        { id: "private", role: "reasoning" as const, text: "private evidence" },
        { id: "answer", role: "assistant" as const, text: "A".repeat(7000) },
      ],
    },
  };
  await s.store.save(snapshot, { type: "test" });
  const scoped = (await s.server.conversationAccess.issueSessionGrant(created.sessionId)).token;
  const external = (await s.grant({ conversation: ["read"] })).token;
  const listing = (
    await s.rpc("conversation.tools.call", { action: "sessions.list", input: {} }, scoped)
  ).body.result;
  const entry = listing.sessions.find((row: any) => row.id === created.sessionId);
  expect(parseLocalSessionLink(entry.link)).toEqual({
    locator: {
      kind: "host",
      environmentId: s.store.environmentId,
      sessionId: created.sessionId,
    },
  });
  const externalList = await s.call(external, "conversation:sessions.list");
  expect(
    JSON.parse(externalList.body.result.content[0].text).sessions.find(
      (row: any) => row.id === created.sessionId,
    ).link,
  ).toBe(entry.link);
  for (const token of [scoped, external]) {
    const reply = await s.call(token, "conversation:sessions.read", {
      sessionId: created.sessionId,
      maxChars: 200,
      limit: 1,
    });
    const page = JSON.parse(reply.body.result.content[0].text);
    expect(page.link).toBe(entry.link);
    expect(parseLocalSessionLink(page.turns[0].link)?.turnId).toBe("turn-one");
    expect(page.turns[0].user.text).toHaveLength(200);
    expect(JSON.stringify(page)).not.toContain("private evidence");
    const denied = await s.call(token, "conversation:sessions.send", {
      sessionId: created.sessionId,
      prompt: "Not authorized",
    });
    expect(denied.body.result?.isError ?? !!denied.body.error).toBe(true);
  }
  const foreign = (await s.grant({ conversation: ["read"] }, s.foreign.id)).token;
  const denied = await s.call(foreign, "conversation:sessions.read", {
    sessionId: created.sessionId,
  });
  expect(denied.body.result.isError).toBe(true);
});

it("rechecks owner authority after token creation preparation without blocking revocation", async () => {
  const s = await setup();
  const owner = await s.store.issueDevice("Revoked MCP owner");
  const original = McpTokens.prototype.create;
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const create = vi.spyOn(McpTokens.prototype, "create").mockImplementation(async function (input) {
    entered();
    await gate;
    return await original.call(this, input);
  });
  const pending = s.rpc(
    "mcp.tokens.create",
    {
      name: "Must not issue",
      projectId: s.project.id,
      scopes: { conversation: ["read"] },
      expiresAt: Date.now() + 60_000,
    },
    owner.token,
  );
  try {
    await started;
    await s.store.revokeToken(owner.token);
    release();
    const response = await pending;
    expect(response.status).toBe(401);
    expect(response.body.error).toMatch(/authoriz|revoked/i);
    expect(await s.tokens.list()).toEqual([]);
  } finally {
    release();
    await pending;
    create.mockRestore();
  }
});

describe("MCP tool deadline chain", () => {
  it("keeps logs.wait < Host relay < Rust/proxy 250 s < provider 300 s", () => {
    expect(sessionRpcTimeoutMs("logs.wait")).toBe(245_000);
    expect(sessionRpcTimeoutMs("logs.read")).toBe(120_000);
    // Regression: the owner secret dialog lives 240 s; a 120 s relay aborted the call mid-typing.
    expect(sessionRpcTimeoutMs("secrets.request")).toBeGreaterThan(240_000);
    expect(sessionRpcTimeoutMs("secrets.request")).toBeLessThan(250_000);
    // Regression: agents.wait (up to 240 s) and 240 s owner-approval actions must not abort at 120 s.
    for (const action of [
      "agents.wait",
      "browser.recording.stop",
      "devices.boot",
      "devices.open",
      "liveStream.obsStream",
      "mcp.apply",
      "mcp.setEnabled",
      "servers.ssh.execute",
      "sessions.wait",
      "tasks.delete",
      "tasks.notes.resolve",
      "tasks.transfer",
    ]) {
      expect(sessionRpcTimeoutMs(action)).toBeGreaterThan(240_000);
      expect(sessionRpcTimeoutMs(action)).toBeLessThan(250_000);
    }
    expect(240_000).toBeLessThan(sessionRpcTimeoutMs("logs.wait"));
    expect(sessionRpcTimeoutMs("logs.wait")).toBeLessThan(250_000);
    expect(250_000).toBeLessThan(300_000);
  });
});

describe("Streamable HTTP MCP", () => {
  it("marks only pre-dispatch rejection as safe to renew and preserves ambiguous post-commit 401", async () => {
    const s = await setup();
    const rejected = await s.send("x".repeat(43), "tools/list", {}, "/mcp/conversation");
    expect(rejected.status).toBe(401);
    expect(rejected.headers.get("X-Bycoda-Auth-Stage")).toBe("before-dispatch");
    const grant = await s.grant({ conversation: ["read", "write"] });
    const originalCall = ConversationWorkspaceTools.prototype.call;
    const originalGet = McpTokens.prototype.get;
    let committed = false;
    const call = vi
      .spyOn(ConversationWorkspaceTools.prototype, "call")
      .mockImplementation(async function (...args) {
        const result = await originalCall.apply(this, args);
        if (args[0] === "notes.create") committed = true;
        return result;
      });
    const get = vi.spyOn(McpTokens.prototype, "get").mockImplementation(async function (token) {
      if (committed && token === grant.token) return undefined;
      return await originalGet.call(this, token);
    });
    try {
      const result = await s.call(
        grant.token,
        "conversation:notes.create",
        {
          id: "committed-before-auth-loss",
          title: "Committed",
          body: "Do not replay",
        },
        "/mcp/conversation",
      );
      expect(committed).toBe(true);
      expect(result.status).toBe(401);
      expect(result.headers.get("X-Bycoda-Auth-Stage")).toBeNull();
      expect(call).toHaveBeenCalledTimes(1);
      expect(
        await s.store.db
          .prepare("SELECT body FROM notes WHERE id = ?")
          .get("committed-before-auth-loss"),
      ).toEqual({ body: "Do not replay" });
    } finally {
      call.mockRestore();
      get.mockRestore();
    }
  });
  it("accepts escaped editor saves for a session while keeping external request limits", async () => {
    const s = await setup();
    const created = await s.engine.command({
      type: "create",
      workspaceMode: "current",
      commandId: "large-editor-save",
      projectId: s.project.id,
      harness: "codex",
      model: "test",
      runtimeMode: "supervised",
    });
    const token = (await s.server.conversationAccess.issueSessionGrant(created.sessionId)).token;
    writeFileSync(join(s.project.cwd, "large.txt"), "");
    const snapshot = JSON.parse(
      (await s.call(token, "conversation:files.read", { path: "large.txt" })).body.result.content[0]
        .text,
    );
    const content = "\n".repeat(600000);
    const input = { path: "large.txt", expectedHash: snapshot.hash, content };
    const saved = await s.call(token, "conversation:files.write", input);
    expect(saved.status).toBe(200);
    expect(saved.body.result.isError).toBeUndefined();
    expect(JSON.parse(saved.body.result.content[0].text).saved).toBe(true);
    expect(readFileSync(join(s.project.cwd, "large.txt"), "utf8")).toBe(content);
    const external = await s.grant({ conversation: ["write"] });
    expect((await s.call(external.token, "conversation:files.write", input)).status).toBe(413);
  });
  it("uses the shared annotation image adapter over session HTTP MCP", async () => {
    const s = await setup();
    const created = await s.engine.command({
      type: "create",
      workspaceMode: "current",
      commandId: "annotation-mcp",
      projectId: s.project.id,
      harness: "codex",
      model: "fixture",
      runtimeMode: "supervised",
    });
    const token = (await s.server.conversationAccess.issueSessionGrant(created.sessionId)).token;
    const data = Buffer.alloc(64 * 1024, "a").toString("base64");
    const dispatch = vi.spyOn(SharedBrowser.prototype, "dispatchForSession").mockResolvedValue({
      annotationId: "selection",
      selection: {
        sessionId: created.sessionId,
        projectId: s.project.id,
        trust: "untrusted-page-data",
        element: { text: "Save" },
        limitations: ["Private fields masked"],
        screenshot: { mimeType: "image/jpeg", data, width: 1280, height: 720 },
      },
    });
    try {
      for (const action of ["select", "read"]) {
        const result = await s.call(
          token,
          `conversation:browser.annotation.${action}`,
          {
            leaseId: "lease",
            navigationId: "navigation",
            annotationId: "selection",
            ...(action === "select" ? { x: 50, y: 35 } : {}),
          },
          "/mcp/conversation",
        );
        expect(result.body.result.isError).not.toBe(true);
        const content = result.body.result.content;
        expect(content[1]).toEqual({ type: "image", mimeType: "image/jpeg", data });
        expect(content[0].text.length).toBeLessThan(1000);
        expect(content[0].text).not.toContain(data);
        expect(JSON.parse(content[0].text)).toMatchObject({
          selection: { trust: "untrusted-page-data", limitations: ["Private fields masked"] },
        });
      }
      expect(dispatch).toHaveBeenCalledWith(
        "browser.annotation.select",
        expect.objectContaining({ sessionId: created.sessionId, projectId: s.project.id }),
        token,
      );
    } finally {
      dispatch.mockRestore();
    }
  });
  it("negotiates stateless HTTP and keeps one core for all groups", async () => {
    const s = await setup();
    const grant = await s.grant({
      conversation: ["read", "write"],
      social: ["read", "write"],
      "runtime-logs": ["read"],
    });
    const { token } = grant;
    const { result } = (await s.send(token, "initialize", { protocolVersion: "2025-06-18" })).body;
    expect(result.protocolVersion).toBe("2025-06-18");
    expect(result.instructions).toContain("conversation_tools_search");
    expect(result.instructions).toContain("conversation:devices.open");
    expect(result.instructions).toContain("conversation:browser.preview");
    expect(result.instructions).not.toMatch(/Computer Use|desktop\./i);
    expect(result.instructions).toContain("conversation:visuals.render");
    expect((await s.send(token)).body.result.tools).toEqual(hubCoreTools());
    expect(mcpCatalog("conversation")).toEqual(conversationToolCatalog());
    for (const tool of SOCIAL_TOOLS) {
      expect(
        mcpCatalog("social").find((entry) => entry.name === socialToolName(tool))?.inputSchema,
      ).toEqual(socialToolCatalog().find((entry) => entry.action === tool)?.inputSchema);
    }
    expect((await s.send(token, "tools/list", {}, "/mcp/social")).body.result.tools).toEqual(
      hubCoreTools(),
    );
    expect(
      (await s.send(token, "tools/list", {}, "/mcp?scope=runtime-logs")).body.result.tools,
    ).toEqual(hubCoreTools());
    expect((await s.call(token, "runtime-logs:sources")).body.result.isError).toBeUndefined();
  });

  it("reports the last observed built-in attachment only in its project", async () => {
    const s = await setup();
    const created = await s.engine.command({
      type: "create",
      workspaceMode: "current",
      commandId: "builtin-mcp",
      projectId: s.project.id,
      harness: "codex",
      model: "fixture",
      runtimeMode: "supervised",
    });
    const { token } = await s.server.conversationAccess.issueSessionGrant(created.sessionId);
    const initialize = await s.send(token, "initialize", {}, "/mcp/conversation");
    expect(initialize.status).toBe(200);
    expect(initialize.body.result).not.toHaveProperty("instructions");
    expect((await s.send(token, "tools/list", {}, "/mcp/conversation")).status).toBe(200);
    const own = await s.rpc("mcp.hub.loading.get", { projectId: s.project.id });
    expect(own.body.result.builtInSessions).toEqual([
      expect.objectContaining({
        id: created.sessionId,
        groups: [
          { group: "conversation", attached: true, verifiedAt: expect.any(Number) },
          { group: "runtime-logs", attached: false, verifiedAt: null },
          { group: "social", attached: false, verifiedAt: null },
        ],
      }),
    ]);
    mkdirSync(s.foreign.cwd);
    expect(
      (await s.rpc("mcp.hub.loading.get", { projectId: s.foreign.id })).body.result.builtInSessions,
    ).toEqual([]);
    expect(JSON.stringify(own.body.result)).not.toContain(token);
  });

  it.each(MCP_GROUPS)("enforces independent read/write scopes for %s", async (group) => {
    const s = await setup();
    for (const mode of ["read", "write"] as const) {
      const grant = await s.grant({ [group]: [mode] });
      const { token } = grant;
      const listed = (await s.send(token)).body.result.tools;
      expect(listed).toEqual(hubCoreTools());
      expect(await s.searchIds(token)).toEqual(
        externalMcpCatalog(group, grant)
          .filter(({ action }) => routedAction(action))
          .map(({ action }) => `${group}:${action}`)
          .sort(),
      );
      const denied = mcpCatalog(group).find(
        (tool) => tool.annotations.readOnlyHint !== (mode === "read"),
      );
      if (denied)
        expect((await s.call(token, `${group}:${denied.action}`)).body.result.isError).toBe(true);
      const other = MCP_GROUPS.find((value) => value !== group)!;
      expect((await s.send(token, "tools/list", {}, `/mcp/${other}`)).status).toBe(401);
    }
  });

  it.each([["read"], ["write"], ["read", "write"]] as const)(
    "advertises only external project capabilities for grants %j",
    async (...modes) => {
      const s = await setup();
      const grant = await s.grant({ conversation: modes });
      const ids = await s.searchIds(grant.token);
      expect(ids).toEqual(
        externalMcpCatalog("conversation", grant)
          .filter(({ action }) => routedAction(action))
          .map(({ action }) => `conversation:${action}`)
          .sort(),
      );
      for (const forbidden of [
        "skills_search",
        "skills_read",
        "ui_workspace_list",
        "ui_tools_open",
        "devices_list",
        "tasks_list",
        "automations_create",
        "inbox_list",
        "inbox_comment",
        "inbox_review",
        "inbox_prAction",
      ])
        expect(ids).not.toContain(`conversation:${forbidden.replaceAll("_", ".")}`);
      if (modes.includes("read" as never)) {
        expect(ids).toContain("conversation:notes.list");
        expect(ids).toContain("conversation:sessions.list");
        const sessions = (await s.call(grant.token, "conversation:sessions.list")).body;
        expect(sessions.result.isError).toBeUndefined();
      }
      if (modes.includes("write" as never)) expect(ids).toContain("conversation:notes.create");
      const refused = (await s.call(grant.token, "conversation:skills.search", { query: "review" }))
        .body;
      expect(refused.result.isError).toBe(true);
    },
  );

  it("persists hashes only, supports owner RPC lifecycle, revocation and expiry across store instances", async () => {
    const s = await setup();
    const created = await s.rpc("mcp.tokens.create", {
      name: "External",
      projectId: s.project.id,
      scopes: { "runtime-logs": ["read"] },
      expiresAt: Date.now() + 10000,
    });
    const { token, id } = created.body.result;
    expect(created.status).toBe(200);
    const rows = JSON.stringify(await s.store.db.prepare("SELECT * FROM mcp_tokens").all());
    expect(rows).not.toContain(token);
    expect((await s.rpc("mcp.tokens.list")).body.result.tokens[0]).not.toHaveProperty("token");
    expect((await s.rpc("mcp.tokens.create", {}, token)).status).toBe(401);
    expect((await s.send(token)).status).toBe(200);
    expect((await s.rpc("mcp.tokens.revoke", { id })).body.result.revoked).toBe(true);
    expect((await s.send(token)).status).toBe(401);
    const live = await s.grant({ "runtime-logs": ["read"] });
    const future = new McpTokens(s.store, () => live.expiresAt);
    expect(await future.get(live.token)).toBeUndefined();
    expect((await new McpTokens(s.store).get(live.token))?.id).toBe(live.id);
  });

  it("rejects rebinding, unsafe origins, URL credentials, bad protocol and oversized requests", async () => {
    const s = await setup();
    const { token } = await s.grant({ "runtime-logs": ["read"] });
    expect(
      (await s.send(token, "ping", {}, "/mcp", { Origin: "https://attacker.invalid" })).status,
    ).toBe(403);
    // node:http preserves the hostile Host header (fetch implementations may rewrite it).
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        s.url + "/mcp",
        { method: "POST", headers: { Host: "attacker.invalid", Authorization: `Bearer ${token}` } },
        (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode!));
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(status).toBe(403);
    expect((await s.send(token, "ping", {}, "/mcp?token=secret")).status).toBe(400);
    expect((await s.send(token, "ping", {}, "/mcp/social?scope=conversation")).status).toBe(400);
    expect(
      (await s.send(token, "ping", {}, "/mcp", { "MCP-Protocol-Version": "bad" })).status,
    ).toBe(400);
    expect((await s.send(token, "ping", { text: "x".repeat(1024 * 1024) })).status).toBe(413);
  });

  it("refuses MCP through the tunnel ingress and the phone listener even with a loopback Host", async () => {
    const s = await setup();
    const { token } = await s.grant({ "runtime-logs": ["read"] });
    const loopbackHost = new URL(s.url).host;
    const ingress = createTunnelIngress(s.server, {}, async () => false);
    await ingress.listen();
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: {} });
    const post = (port: number, headers: Record<string, string>) =>
      new Promise<number>((resolve, reject) => {
        const req = request(
          {
            host: "127.0.0.1",
            port,
            path: "/mcp",
            method: "POST",
            headers: {
              Host: loopbackHost,
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
              Accept: "application/json, text/event-stream",
              ...headers,
            },
          },
          (res) => {
            res.resume();
            res.on("end", () => resolve(res.statusCode!));
          },
        );
        req.on("error", reject);
        req.end(body);
      });
    try {
      // The desktop TLS listener and public tunnels forward here from loopback.
      expect(await post(ingress.port()!, {})).toBe(403);
      // A request that claims the phone listener is not a request from this computer.
      expect(await post(Number(new URL(s.url).port), { [MOBILE_INGRESS_HEADER]: "forged" })).toBe(
        403,
      );
      expect(await post(Number(new URL(s.url).port), {})).toBe(200);
    } finally {
      await ingress.close();
    }
  });

  it("blocks session context and owner actions, restricts project identity and keeps stdio RPC alive", async () => {
    const s = await setup();
    const { token } = await s.grant({ conversation: ["read", "write"], social: ["read", "write"] });
    for (const id of [
      "conversation:ui.tools.open",
      "conversation:inbox.comment",
      "conversation:inbox.review",
      "conversation:inbox.prAction",
      "social:replies.send",
      "social:messages.send",
      "social:comments.send",
      "social:campaigns.schedule",
    ]) {
      const reply = (await s.call(token, id)).body;
      expect(reply.result?.isError ?? !!reply.error).toBe(true);
    }
    expect(
      (await s.call(token, "conversation:sessions.list", { projectId: s.foreign.id })).body.result
        .isError,
    ).toBe(true);
    expect(
      (await s.call(token, "conversation:sessions.read", { sessionId: "foreign" })).body.result
        .isError,
    ).toBe(true);
    expect((await s.call(token, "social:accounts.list")).body.result.isError).toBeUndefined();
    // The exact existing session grant and stdio RPC path also work via HTTP.
    const created = await s.engine.command({
      type: "create",
      workspaceMode: "current",
      commandId: "mcp-test",
      projectId: s.project.id,
      harness: "codex",
      model: "codex:test",
      runtimeMode: "supervised",
    });
    const sessionToken = (await s.server.conversationAccess.issueSessionGrant(created.sessionId))
      .token;
    expect(
      (await s.send(sessionToken, "tools/list", {}, "/mcp/conversation")).body.result.tools,
    ).toEqual([...hubCoreTools(), bywireTool]);
    const direct = await s.rpc(
      "conversation.tools.call",
      { action: "sessions.list", input: {} },
      sessionToken,
    );
    const http = await s.call(sessionToken, "conversation:sessions.list");
    expect(JSON.parse(http.body.result.content[0].text)).toEqual(direct.body.result);
    expect((await s.send(sessionToken, "tools/list", {}, "/mcp/social")).status).toBe(401);
    const logToken = (await s.server.runtimeLogAccess.issueSessionGrant(created.sessionId)).token;
    const logDirect = await s.rpc(
      "runtimeLogs.tools.call",
      { action: "sources", input: {} },
      logToken,
    );
    const logHttp = await s.call(logToken, "runtime-logs:sources");
    expect(JSON.parse(logHttp.body.result.content[0].text)).toEqual(logDirect.body.result);
    const socialToken = (await s.server.social.issueSessionGrant(created.sessionId)).token;
    const socialDirect = await s.rpc(
      "social.tools.call",
      { action: "accounts.list", input: {} },
      socialToken,
    );
    const socialHttp = await s.call(socialToken, "social:accounts.list");
    expect(JSON.parse(socialHttp.body.result.content[0].text)).toEqual(socialDirect.body.result);
  });

  it("bounds request rate and handles notifications without executing tools", async () => {
    const s = await setup();
    const { token } = await s.grant({ "runtime-logs": ["read"] });
    const notification = await fetch(s.url + "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    expect(notification.status).toBe(202);
    for (let i = 0; i < 239; i++) expect((await s.send(token, "ping")).status).toBe(200);
    expect((await s.send(token, "ping")).status).toBe(429);
  });

  it("limits requests per credential and does not count rejected probes", async () => {
    const s = await setup();
    const { token } = await s.grant({ "runtime-logs": ["read"] });
    const other = await s.grant({ "runtime-logs": ["read"] });
    for (let i = 0; i < 300; i++) {
      const probe = await fetch(s.url + "/mcp", {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(probe.status).toBe(405);
    }
    for (let i = 0; i < 240; i++) expect((await s.send(token, "ping")).status).toBe(200);
    const limited = await s.send(token, "ping");
    expect(limited.status).toBe(429);
    expect((await s.send(other.token, "ping")).status).toBe(200);
  });

  it("preserves social account grants and rejects protected identity and owner sends", async () => {
    const s = await setup();
    const owner = { kind: "owner" as const, actorId: "test-owner", provider: "owner" };
    const account = (await s.server.social.call(owner, "accounts.create", {
      name: "Private",
      platform: "x",
      accountType: "member",
      projectIds: [s.foreign.id],
    })) as { id: string };
    const { token } = await s.grant({ social: ["read", "write"], conversation: ["read", "write"] });
    const call = async (id: string, args: object) => (await s.call(token, id, args)).body.result;
    expect(JSON.parse((await call("social:accounts.list", {})).content[0].text)).toEqual([]);
    expect((await call("social:capabilities.get", { accountId: account.id })).isError).toBe(true);
    expect((await call("social:accounts.list", { actorId: "owner" })).isError).toBe(true);
    const send = await call("social:replies.send", { id: "already-approved-draft" });
    expect(send.isError).toBe(true);
    expect(send.content[0].text).toMatch(/Unknown or unavailable tool ID/);
    const ui = await call("conversation:ui.tools.open", { tab: "logs", placement: "right" });
    expect(ui.isError).toBe(true);
    expect(ui.content[0].text).toMatch(/Unknown or unavailable tool ID/);
    expect(JSON.stringify(ui)).not.toContain(token);
    // A token cannot grow its own scope through the original host RPC.
    expect((await s.rpc("mcp.tokens.revoke", { id: "any" }, token)).status).toBe(401);
  });

  it("uses the existing project note service for external writes and reads", async () => {
    const s = await setup();
    const { token } = await s.grant({ conversation: ["read", "write"] });
    const created = await s.call(token, "conversation:notes.create", {
      id: "external-note",
      title: "HTTP",
      body: "Project-scoped note",
    });
    expect(created.body.result.isError, JSON.stringify(created.body)).toBeUndefined();
    const read = await s.call(token, "conversation:notes.read", { id: "external-note" });
    expect(JSON.parse(read.body.result.content[0].text).body).toBe("Project-scoped note");
    const foreign = await s.grant({ conversation: ["read"] }, s.foreign.id);
    const denied = await s.call(foreign.token, "conversation:notes.read", { id: "external-note" });
    expect(denied.body.result.isError).toBe(true);
  });

  it("rechecks revocation after a yielding body read and bounds chunked uploads", async () => {
    const s = await setup();
    const grant = await s.grant({ "runtime-logs": ["read"] });
    const rejection = await new Promise<{ status: number; stage: string | string[] | undefined }>(
      (resolve, reject) => {
        const req = request(
          s.url + "/mcp",
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${grant.token}`,
              "Content-Type": "application/json",
              Accept: "application/json, text/event-stream",
            },
          },
          (res) => {
            res.resume();
            res.on("end", () =>
              resolve({ status: res.statusCode!, stage: res.headers["x-bycoda-auth-stage"] }),
            );
          },
        );
        req.on("error", reject);
        req.flushHeaders();
        req.write('{"jsonrpc":"2.0",');
        setTimeout(async () => {
          await s.tokens.revoke(grant.id);
          req.end('"id":1,"method":"tools/list"}');
        }, 30);
      },
    );
    expect(rejection.status).toBe(401);
    expect(rejection.stage).toBe("before-dispatch");
    const next = await s.grant({ "runtime-logs": ["read"] });
    const oversized = await new Promise<number>((resolve, reject) => {
      const req = request(
        s.url + "/mcp",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${next.token}`,
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
        },
        (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode!));
        },
      );
      req.on("error", reject);
      req.write("x".repeat(1024 * 1024));
      req.end("x");
    });
    expect(oversized).toBe(413);
  });
});

it("lets a delegated child call its parent's wired server under the parent's mode and its own approval", async () => {
  const s = await setup();
  const endpoint = "https://mcp.example.test/child-wired";
  const nativeFetch = globalThis.fetch;
  const upstreamCall = vi.fn();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (address, init) => {
    if (address !== endpoint) return nativeFetch(address, init);
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    const message = JSON.parse(String(init?.body));
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: message.id, result });
    if (message.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (message.method === "initialize")
      return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} } });
    if (message.method === "tools/list")
      return reply({ tools: [{ name: "update", inputSchema: { type: "object" } }] });
    upstreamCall(message.params);
    return reply({ content: [{ type: "text", text: "done" }] });
  });
  await s.rpc("mcp.hub.servers", {
    action: "add",
    name: "child-wired",
    projectId: s.project.id,
    config: { url: endpoint },
  });
  const inventory = await s.rpc("mcp.hub.loading.get", { projectId: s.project.id });
  const name: string = inventory.body.result.inventory.find(
    (row: { managed?: { name: string } }) => row.managed?.name === "child-wired",
  ).name;
  const create = (commandId: string, runtimeMode: string, modelSettings = {}) =>
    s.engine.command({
      type: "create",
      workspaceMode: "current",
      commandId,
      projectId: s.project.id,
      harness: "codex",
      model: "fixture",
      runtimeMode,
      modelSettings,
    });
  const parent = await create("wired-parent", "supervised");
  const link = (kind: string) => ({
    delegationParent: JSON.stringify({
      parentSessionId: parent.sessionId,
      runId: "run",
      kind,
      model: "fixture",
      startedAt: 1,
    }),
  });
  const wiredToken = async (sessionId: string) =>
    (
      await s.server.conversationAccess.issueSessionGrant(
        sessionId,
        undefined,
        undefined,
        undefined,
        undefined,
        () => ({ wiredServers: [name], tokenForGroup: async () => undefined }),
      )
    ).token;
  const approve = vi
    .spyOn(ConversationDesktopRelay.prototype, "call")
    .mockResolvedValue({ approved: true });
  const call = async (token: string) =>
    (await s.send(token, "tools/call", { name: "update", arguments: {} }, `/mcp/ext/${name}`)).body
      .result;

  // A Full access child of a Supervised parent still asks, naming itself as the requester.
  const child = await create("wired-child", "full-access", link("subagent"));
  const childToken = await wiredToken(child.sessionId);
  expect((await call(childToken)).isError).toBe(false);
  expect(approve).toHaveBeenCalledWith(
    "mcp.call.authorize",
    expect.objectContaining({
      server: name,
      tool: "update",
      requester: expect.stringMatching(/^Subagent of /),
    }),
    s.project.cwd,
    expect.objectContaining({ sessionId: child.sessionId }),
    expect.any(Function),
  );
  expect(upstreamCall).toHaveBeenCalledOnce();

  // An advisor reviews: a write is refused before any prompt.
  const advisor = await create("wired-advisor", "full-access", link("advisor"));
  const refused = await call(await wiredToken(advisor.sessionId));
  expect(refused.isError).toBe(true);
  expect(refused.content[0].text).toContain("read-only MCP tools only");
  expect(approve).toHaveBeenCalledOnce();
  expect(upstreamCall).toHaveBeenCalledOnce();
  // The gateway follows the same rules: the child asks under its own name, the advisor only reads.
  const single = async (token: string) =>
    (await s.hub(token, "bywire", { call: `${name}/update`, arguments: { again: true } })).body
      .result;
  expect((await single(childToken)).content[0].text).toContain("attached to this session");
  const gatewayToken = async (sessionId: string) =>
    (await s.server.conversationAccess.issueSessionGrant(sessionId)).token;
  const childCall = await single(await gatewayToken(child.sessionId));
  expect(childCall.isError, childCall.content[0].text).not.toBe(true);
  expect(upstreamCall).toHaveBeenCalledTimes(2);
  const advisorCall = await single(await gatewayToken(advisor.sessionId));
  expect(advisorCall.content[0].text).toContain("Unknown or unavailable MCP tool");
  expect(upstreamCall).toHaveBeenCalledTimes(2);
});

it("lists only read tools of a wired server to an advisor, as the gateway catalog does", async () => {
  const s = await setup();
  const endpoint = "https://mcp.example.test/advisor-list";
  const nativeFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (address, init) => {
    if (address !== endpoint) return nativeFetch(address, init);
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    const message = JSON.parse(String(init?.body));
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: message.id, result });
    if (message.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (message.method === "initialize")
      return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} } });
    if (message.method === "tools/list")
      return reply({
        tools: [
          { name: "search", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
          { name: "update", inputSchema: { type: "object" } },
        ],
      });
    return reply({ content: [{ type: "text", text: "done" }] });
  });
  await s.rpc("mcp.hub.servers", {
    action: "add",
    name: "advisor-list",
    projectId: s.project.id,
    config: { url: endpoint },
  });
  const inventory = await s.rpc("mcp.hub.loading.get", { projectId: s.project.id });
  const name: string = inventory.body.result.inventory.find(
    (row: { managed?: { name: string } }) => row.managed?.name === "advisor-list",
  ).name;
  const create = (commandId: string, modelSettings = {}) =>
    s.engine.command({
      type: "create",
      workspaceMode: "current",
      commandId,
      projectId: s.project.id,
      harness: "codex",
      model: "fixture",
      runtimeMode: "full-access",
      modelSettings,
    });
  const parent = await create("list-parent");
  const link = (kind: string) => ({
    delegationParent: JSON.stringify({
      parentSessionId: parent.sessionId,
      runId: "run",
      kind,
      model: "fixture",
      startedAt: 1,
    }),
  });
  const list = async (sessionId: string) => {
    const { token } = await s.server.conversationAccess.issueSessionGrant(
      sessionId,
      undefined,
      undefined,
      undefined,
      undefined,
      () => ({ wiredServers: [name], tokenForGroup: async () => undefined }),
    );
    const reply = await s.send(token, "tools/list", {}, `/mcp/ext/${name}`);
    return reply.body.result.tools.map((tool: { name: string }) => tool.name);
  };

  expect(await list((await create("list-subagent", link("subagent"))).sessionId)).toEqual([
    "search",
    "update",
  ]);
  expect(await list((await create("list-advisor", link("advisor"))).sessionId)).toEqual(["search"]);
});

it("discovers and reads managed connections through the session Hub and desktop heartbeat", async () => {
  const s = await setup();
  const created = await s.engine.command({
    type: "create",
    workspaceMode: "current",
    commandId: "managed-read",
    projectId: s.project.id,
    harness: s.harness,
    model: "fixture",
    runtimeMode: "supervised",
  });
  const { token } = await s.server.conversationAccess.issueSessionGrant(created.sessionId);
  const beat = async (replies: { id: string; result: unknown }[] = []) => {
    const response = await s.rpc("sessions.desktopLive", {
      clientId: "desktop",
      sessions: [],
      inbox: { version: 1, replies },
    });
    expect(response.status).toBe(200);
    return response.body.result.inbox.jobs;
  };
  await beat();
  const reply = async (action: string, result: unknown) => {
    let id = "";
    await vi.waitFor(
      async () => {
        const [job] = await beat();
        expect(job?.operation.action).toBe(action);
        id = job.id;
      },
      { timeout: 3000 },
    );
    await beat([{ id, result }]);
  };
  const connections = [
    { provider: "github", connected: true },
    { provider: "email", connected: true },
  ];
  expect(await s.searchIds(token)).toContain("conversation:mcp.messages");
  const discovery = s.call(token, "conversation:mcp.list", {});
  await reply("providers", connections);
  expect(JSON.parse((await discovery).body.result.content[0].text).data.connections).toMatchObject([
    { name: "bycoda:github", managedBy: "Bycoda" },
    { name: "bycoda:email" },
  ]);
  const read = s.call(token, "conversation:mcp.execute", {
    sources: [
      { server: "bycoda:github", tool: "list", arguments: {}, path: "items", requestId: "project" },
    ],
    select: ["title"],
  });
  await reply("providers", connections);
  await reply("list", {
    items: [
      {
        provider: "github",
        kind: "issue",
        number: 12,
        title: "Ready",
        repo: "repo",
        state: "open",
        updatedAt: "",
        url: "",
      },
    ],
    errors: {},
  });
  expect(JSON.parse((await read).body.result.content[0].text).data.rows).toEqual([
    { title: "Ready" },
  ]);
  // A single bywire call reaches the same connection as a query.
  const single = s.hub(token, "bywire", { call: "bycoda:github/list" }, "/mcp/conversation");
  await reply("providers", connections);
  await reply("list", { items: [], errors: {} });
  const answer = (await single).body.result;
  expect(answer.isError, answer.content[0].text).not.toBe(true);
});
