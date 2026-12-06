// Test-only stdio MCP server. Each start appends its pid to FAKE_MCP_START_LOG.
// A tools/call named "crash" exits the process to simulate a crashed server.
import { appendFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";

if (process.env.FAKE_MCP_START_LOG)
  appendFileSync(process.env.FAKE_MCP_START_LOG, `${process.pid}\n`);
// Like a server holding a socket or browser open, it keeps running after stdin closes.
if (process.env.FAKE_MCP_IGNORE_EOF) setInterval(() => undefined, 1_000);

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  const reply = (result) => send({ jsonrpc: "2.0", id: message.id, result });
  switch (message.method) {
    case "initialize":
      // FAKE_MCP_NO_INIT simulates a server that never finishes its handshake.
      if (process.env.FAKE_MCP_NO_INIT) return;
      return reply({
        protocolVersion: message.params.protocolVersion,
        capabilities: { tools: {}, prompts: {} },
        serverInfo: { name: "fake", version: "1" },
      });
    case "tools/list":
      return reply({ tools: [{ name: "echo", inputSchema: { type: "object" } }] });
    case "prompts/list":
      return reply({ prompts: [] });
    case "tools/call":
      if (message.params.name === "crash") process.exit(3);
      if (message.params.name === "measure-start")
        return reply({ structuredContent: { pid: process.pid, cpu: process.cpuUsage() } });
      if (message.params.name === "project-env")
        return reply({
          content: [{ type: "text", text: process.env.FAKE_MCP_PROJECT_TOKEN ?? "" }],
        });
      if (message.params.name === "profile-check")
        return reply({
          structuredContent: {
            pid: process.pid,
            cwd: process.cwd(),
            account: createHash("sha256")
              .update(process.env.FAKE_MCP_PROJECT_TOKEN ?? "")
              .digest("hex"),
          },
        });
      // "hold" never answers; "slow" answers after arguments.ms.
      if (message.params.name === "hold") return;
      if (message.params.name === "slow") {
        setTimeout(
          () => reply({ content: [{ type: "text", text: `slow:${process.pid}` }] }),
          Number(message.params.arguments?.ms ?? 0),
        );
        return;
      }
      return reply({
        content: [{ type: "text", text: `${message.params.arguments?.text ?? ""}:${process.pid}` }],
      });
    default:
      return send({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32601, message: "Unsupported" },
      });
  }
});
