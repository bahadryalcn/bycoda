import { DynamicWorkerExecutor } from "@cloudflare/codemode";
import { codeMcpServer } from "@cloudflare/codemode/mcp";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/cfworker";
import { answer, flat, listing, scenarios } from "./gateway-scenarios.mjs";

export default {
  async fetch(request, env) {
    const { id, params, latencyMs } = await request.json();
    const tools = flat(scenarios.find((scenario) => scenario.id === id));
    let reads = 0;
    const upstream = new McpServer(
      { name: "bench", version: "1" },
      { capabilities: { tools: {} } },
    );
    upstream.server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: listing(tools) }));
    upstream.server.setRequestHandler(CallToolRequestSchema, async (message) => {
      reads++;
      if (latencyMs) await new Promise((resolve) => setTimeout(resolve, latencyMs));
      return answer(tools, message.params.name, message.params.arguments);
    });
    const server = await codeMcpServer({
      server: upstream,
      executor: new DynamicWorkerExecutor({
        loader: env.LOADER,
        timeout: 8000,
        globalOutbound: null,
      }),
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const client = new Client(
      { name: "local", version: "1" },
      { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() },
    );
    await client.connect(b);
    try {
      const result = params ? await client.callTool(params) : await client.listTools();
      return Response.json({ reads, result });
    } finally {
      await client.close();
      await server.close();
      await upstream.close();
    }
  },
};
