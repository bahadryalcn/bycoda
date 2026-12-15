// Test-only stdio MCP server with tool annotations, instructions, a hanging tool and a big result.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

if (process.env.FAKE_MCP_START_LOG)
  appendFileSync(process.env.FAKE_MCP_START_LOG, `${process.pid}\n`);

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const tools = [
  {
    name: "look",
    description: "Reads",
    outputSchema: {
      type: "object",
      properties: { ok: { type: "boolean" }, values: { type: "array", items: { type: "number" } } },
      required: ["ok", "values"],
    },
    inputSchema: { type: "object" },
    annotations: { readOnlyHint: true },
  },
  { name: "mutate", description: "Writes", inputSchema: { type: "object" } },
  {
    name: "risky",
    inputSchema: { type: "object" },
    annotations: { readOnlyHint: true, destructiveHint: true },
  },
  { name: "hang", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
  { name: "big", inputSchema: { type: "object", description: "x".repeat(20000) } },
];
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "notifications/cancelled" && process.env.FAKE_MCP_CANCEL_LOG)
    appendFileSync(process.env.FAKE_MCP_CANCEL_LOG, `${JSON.stringify(message.params ?? {})}\n`);
  if (message.id === undefined) return;
  const reply = (result) => send({ jsonrpc: "2.0", id: message.id, result });
  switch (message.method) {
    case "initialize":
      return reply({
        protocolVersion: message.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "annotated", version: "1" },
        instructions: "Annotated test server.\nSecond line.",
      });
    case "tools/list":
      if (process.env.FAKE_MCP_PAGINATED === "1") {
        if (message.params?.cursor === "second") return reply({ tools: tools.slice(2) });
        return reply({ tools: tools.slice(0, 2), nextCursor: "second" });
      }
      return reply({ tools });
    case "tools/call":
      if (message.params.name === "mutate" && process.env.FAKE_MCP_WRITE_LOG) {
        const log = process.env.FAKE_MCP_WRITE_LOG;
        appendFileSync(log, "1");
        const timer = setInterval(() => {
          if (!existsSync(log + ".ready")) return;
          clearInterval(timer);
          reply({ content: [{ type: "text", text: "saved" }] });
        }, 10);
        return;
      }
      if (message.params.name === "look" && message.params.arguments?.media === true) {
        const read = (path) =>
          readFileSync(new URL("../../../../public/" + path, import.meta.url), "base64");
        return reply({
          content: [
            { type: "audio", mimeType: "audio/wav", data: read("sounds/bycoda-v2/toggle.wav") },
            { type: "image", mimeType: "image/webp", data: read("assistant/avatars/fox.webp") },
            { type: "audio", mimeType: "audio/wav", data: "AAAA" },
          ],
        });
      }
      if (message.params.name === "hang") return;
      if (message.params.name === "big")
        return reply({
          content: [
            { type: "text", text: "y".repeat(40000) },
            { type: "image", data: "", mimeType: "image/png" },
          ],
        });
      return reply({
        content: [
          { type: "text", text: `ok:${process.pid}` },
          {
            type: "image",
            mimeType: "image/png",
            data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aewsAAAAASUVORK5CYII=",
          },
        ],
        structuredContent: { ok: true, values: [1, 2] },
      });
    default:
      return send({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32601, message: "Unsupported" },
      });
  }
});
