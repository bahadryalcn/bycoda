import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostStore } from "../../host/store";
import { HostEngine } from "../../host/engine";
import { createHostServer } from "../../host/server";
import { McpHub } from "../../host/mcp/hub/hub";
import { inventoryFiles } from "../../host/mcp/hub/inventory-sources";
import { McpTokens } from "../../host/mcp/mcp-tokens";
import { HOST_PROTOCOL_VERSION } from "../../src/features/connections/model/protocol";
import { answer, flat, listing, scenarios } from "./gateway-scenarios.mjs";
import { start } from "./adapters.mjs";

/** Added to every upstream tool call of every method, as a real service would take. */
export const latencyMs = Number(process.env.GATEWAY_LATENCY_MS ?? 0);
const wait = () => new Promise((resolve) => setTimeout(resolve, latencyMs));
const listen = (server) =>
  new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}`)),
  );
const close = (server) =>
  new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });

/** Loopback MCP servers at `/<scenario>/<server>`, reached by the Host as ordinary connections. */
async function startUpstream(reads) {
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    if (request.method !== "POST") return response.writeHead(405).end();
    const { id, method, params } = JSON.parse(body);
    if (id === undefined) return response.writeHead(202).end();
    const [, scenario, name] = request.url.split("/");
    const tools = scenarios.find((item) => item.id === scenario).servers[name];
    let result = {};
    if (method === "initialize")
      result = {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name, version: "1" },
      };
    else if (method === "tools/list") result = { tools: listing(tools) };
    else if (method === "tools/call") {
      reads.count++;
      if (latencyMs) await wait();
      result = answer(tools, params.name, params.arguments);
    }
    response
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  return { url: await listen(server), close: () => close(server) };
}

/**
 * A real Host with its own data folder. Each scenario is a project whose MCP servers are added
 * through the owner RPC, and the model reaches them through the shipped `/mcp/bywire` route.
 */
async function startHost(upstreamUrl) {
  const dir = mkdtempSync(join(tmpdir(), "bywire-gateway-"));
  const store = new HostStore(join(dir, "host.db"));
  // Sessions are created for their grant only, so their harness never runs.
  const idle = async () => {};
  const engine = new HostEngine(store, {
    codex: { send: idle, stop: idle, cancel: idle, bind() {}, approve() {}, answer() {} },
  });
  const hub = new McpHub({
    dataDir: dir,
    files: inventoryFiles({}, dir),
    accountDirs: async () => ({ claude: [], codex: [] }),
    projectCwd: async (id) => (await store.project(id).catch(() => undefined))?.cwd,
  });
  const unset = Array.from({ length: 9 });
  const server = await createHostServer(engine, [], ...unset, hub);
  const url = await listen(server);
  const device = await store.issueDevice("Benchmark");
  const post = async (path, token, body) =>
    await (
      await fetch(url + path, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify(body),
      })
    ).json();
  const clients = new Map();
  const sessions = new Map();
  for (const { id, servers } of scenarios) {
    mkdirSync(join(dir, id));
    const project = await store.addProject(join(dir, id), id);
    for (const name of Object.keys(servers)) {
      const added = await post("/rpc", device.token, {
        version: HOST_PROTOCOL_VERSION,
        environmentId: store.environmentId,
        method: "mcp.hub.servers",
        params: {
          action: "add",
          name,
          projectId: project.id,
          config: { type: "http", url: `${upstreamUrl}/${id}/${name}` },
        },
      });
      if (added.error) throw Error(JSON.stringify(added.error));
    }
    const { token } = await new McpTokens(store).create({
      name: id,
      projectId: project.id,
      scopes: { hub: ["read"] },
      expiresAt: Date.now() + 12 * 60 * 60_000,
    });
    const send = async (method, params) => {
      const reply = await post("/mcp/bywire", token, { jsonrpc: "2.0", id: 1, method, params });
      if (!reply.result) throw Error(JSON.stringify(reply).slice(0, 300));
      return reply.result;
    };
    clients.set(id, send);
    // A bycoda session of the same project, with the grant its harness would receive.
    const { sessionId } = await engine.command({
      type: "create",
      workspaceMode: "current",
      commandId: `session-${id}`,
      projectId: project.id,
      harness: "codex",
      model: "fixture",
      runtimeMode: "supervised",
    });
    const session = await server.conversationAccess.issueSessionGrant(sessionId);
    sessions.set(id, async (method, params) => {
      const reply = await post("/mcp/conversation", session.token, {
        jsonrpc: "2.0",
        id: 1,
        method,
        params,
      });
      if (!reply.result) throw Error(JSON.stringify(reply).slice(0, 300));
      return reply.result;
    });
  }
  return {
    clients,
    sessions,
    async close() {
      await close(server);
      await server.closeResources();
      await engine.close();
      await store.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
}

export async function startGateway() {
  const reads = { count: 0 };
  const worker = await start("evals/bywire/gateway-worker.mjs");
  const upstream = await startUpstream(reads);
  const host = await startHost(upstream.url);

  /** `{tools, instructions, invoke}` of one arm. `reads` counts upstream tool calls. */
  async function adapter(scenario, mode) {
    reads.count = 0;
    if (mode === "raw") {
      const tools = flat(scenario);
      return {
        tools: listing(tools),
        invoke: async ({ name, arguments: args }) => {
          reads.count++;
          if (latencyMs) await wait();
          return answer(tools, name, args);
        },
      };
    }
    if (mode === "cf") {
      const send = async (params) => {
        const response = await worker.dispatchFetch("http://localhost/", {
          method: "POST",
          body: JSON.stringify({ id: scenario.id, params, latencyMs }),
        });
        if (!response.ok) throw Error((await response.text()).slice(0, 300));
        const data = await response.json();
        reads.count += data.reads;
        return data.result;
      };
      return { tools: (await send()).tools, invoke: send };
    }
    const send = host.clients.get(scenario.id);
    const bywire = async (args) =>
      JSON.parse((await send("tools/call", { name: "bywire", arguments: args })).content[0].text)
        .data;
    // Connections are indexed once per Host, so every measured run starts from a warm index.
    for (const { name } of (await bywire({})).unindexedConnections ?? [])
      await bywire({ describe: name });
    // The Host adds a suffix to the configured name. The model reads the full name from discovery.
    const names = Object.fromEntries(
      (await bywire({})).indexedConnections.map(({ server }) => [
        Object.keys(scenario.servers).find((name) => server.startsWith(`bycoda-${name}-`)),
        server,
      ]),
    );
    // `session` is what a bycoda session receives. `session-plain` is the same without the listing.
    const client = mode.startsWith("session") ? host.sessions.get(scenario.id) : send;
    const { instructions } = await client("initialize", { protocolVersion: "2025-11-25" });
    return {
      tools: (await client("tools/list")).tools,
      instructions: mode === "session-plain" ? undefined : instructions,
      names,
      invoke: (params) => client("tools/call", params),
    };
  }
  return {
    adapter,
    reads,
    async close() {
      await host.close();
      await upstream.close();
      await worker.dispose();
    },
  };
}
