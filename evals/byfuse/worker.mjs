import { z } from "zod";
import { DynamicWorkerExecutor } from "@cloudflare/codemode";
import { codeMcpServer } from "@cloudflare/codemode/mcp";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/cfworker";
import { describe, getPage } from "./cases.mjs";
export default {
  async fetch(req, env) {
    const { tables, params } = await req.json(),
      reads = [];
    const upstream = new McpServer({ name: "bench", version: "1" });
    for (const [name, t] of Object.entries(tables))
      upstream.registerTool(
        name,
        {
          description: describe(t),
          inputSchema: z.object({ cursor: z.string().optional() }).strict(),
          ...(t.typed
            ? {
                outputSchema: z.object({
                  items: z.array(
                    z.object(
                      Object.fromEntries(
                        Object.entries(t.fields).map(([k, v]) => [
                          k,
                          v === "integer" ? z.number().int() : z[v](),
                        ]),
                      ),
                    ),
                  ),
                  nextCursor: z.string().optional(),
                }),
              }
            : {}),
        },
        async (args) => {
          const page = getPage(tables, name, args, reads);
          return {
            content: [{ type: "text", text: JSON.stringify(page) }],
            ...(t.typed ? { structuredContent: page } : {}),
          };
        },
      );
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
      return Response.json({
        reads,
        result: params ? await client.callTool(params) : await client.listTools(),
      });
    } finally {
      await client.close();
      await server.close();
      await upstream.close();
    }
  },
};
