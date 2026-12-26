import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
import { conversationToolCatalog } from "../conversation/conversation-tools";
import { resolveShellProfile } from "../execution/shellProfiles";
import { commandWithPort, fallbackShell, freePortAfter } from "./port-guidance";

const bash = { name: "Git Bash", kind: "bash" };
const pwsh = { name: "PowerShell 7", kind: "pwsh" };
const cmd = { name: "Command Prompt", kind: "cmd" };

describe("commandWithPort", () => {
  it.each([
    [bash, "node server.js", "PORT=4188 node server.js"],
    [pwsh, "node server.js", "$env:PORT='4188'; node server.js"],
    [cmd, "node server.js", 'set "PORT=4188" && node server.js'],
    // An assignment written for another shell is replaced, not kept beside the right one.
    [bash, "$env:PORT=4187; node server.js", "PORT=4188 node server.js"],
    [bash, "$env:PORT='4187'; node server.js", "PORT=4188 node server.js"],
    [pwsh, "PORT=4187 node server.js", "$env:PORT='4188'; node server.js"],
    [bash, "set PORT=4187 && node server.js", "PORT=4188 node server.js"],
    // A prefix would reach only `cd`.
    [bash, "cd web && npm run dev", "export PORT=4188; cd web && npm run dev"],
    // A port the command names itself is changed in place.
    [bash, "vite --port 4187 --strictPort", "vite --port 4188 --strictPort"],
    [cmd, "python -m http.server 4187", "python -m http.server 4188"],
    [bash, "node app.js --id 41870", "PORT=4188 node app.js --id 41870"],
  ])("writes the port for $name: %s", (shell, command, expected) => {
    expect(commandWithPort(command, 4188, shell, 4187)).toBe(expected);
  });
});

it("tells the model which shell runs the command and how to set a port in it", () => {
  const start = conversationToolCatalog().find((tool) => tool.action === "devServers.start")!;
  const shell = resolveShellProfile() ?? fallbackShell();
  expect(start.description).toContain(shell.name);
  expect(start.description).toContain(commandWithPort("node server.js", 4173, shell));
});

it("suggests a port that is neither listed as used nor bound", async () => {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as { port: number };
    const suggested = await freePortAfter(port - 1, (candidate) => candidate === port + 1);
    expect(suggested).toBeGreaterThan(port + 1);
  } finally {
    server.close();
  }
});
