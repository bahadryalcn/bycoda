import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setDefaultLogSink, type LogSink } from "../../diagnostics/logger";
import type { HubCache } from "./cache";
import { McpChild, type ChildOptions } from "./child";

const FIXTURE = fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs", import.meta.url));
const dirs: string[] = [];
const children: McpChild[] = [];
afterEach(async () => {
  setDefaultLogSink(undefined);
  await Promise.all(children.splice(0).map((child) => child.stopForShutdown()));
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

function child(name: string, extra: Partial<ChildOptions> = {}, env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-mcp-child-"));
  dirs.push(dir);
  const starts = join(dir, "starts");
  const created = new McpChild({
    definition: {
      name,
      source: "claude",
      sources: ["claude"],
      aliases: [],
      kind: "stdio",
      command: process.execPath,
      args: [FIXTURE],
      env: { FAKE_MCP_START_LOG: starts, ...env },
    },
    scopeKey: "session-1",
    cwd: process.cwd(),
    idleMs: 60_000,
    now: Date.now,
    loadCache: async () => undefined,
    saveCache: async () => undefined,
    beforeStart: async () => ({ release() {} }),
    ...extra,
  });
  children.push(created);
  const started = () =>
    existsSync(starts) ? readFileSync(starts, "utf8").trim().split("\n").length : 0;
  return { child: created, started };
}

const call = (name = "echo") => ({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name, arguments: { text: "argument-secret" } },
});

describe("McpChild", () => {
  it.each(["stopForShutdown", "retire"] as const)(
    "does not spawn for a start that was still waiting at %s",
    async (end) => {
      const slot = Promise.withResolvers<{ release(): void }>();
      const waiting = vi.fn(() => slot.promise);
      const { child: server, started } = child("late", { beforeStart: waiting });
      const reply = server.handle(call());
      await vi.waitFor(() => expect(waiting).toHaveBeenCalled());
      await server[end]();
      slot.resolve({ release() {} });
      expect(await reply).toMatchObject({ error: { code: -32603 } });
      expect(server.proc).toBeUndefined();
      // A later request on the same object is refused too.
      expect(await server.handle(call())).toMatchObject({ error: { code: -32603 } });
      expect(started()).toBe(0);
    },
  );

  it("saves the listings again when the server says they changed", async () => {
    const saved: HubCache[] = [];
    const { child: server } = child("changing", {
      saveCache: async (cache) => void saved.push(cache),
    });
    await server.handle(call());
    await vi.waitFor(() => expect(saved).toHaveLength(1));
    const onLine = (server as unknown as { onLine(proc: unknown, line: string): void }).onLine;
    onLine.call(
      server,
      server.proc,
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }),
    );
    await vi.waitFor(() => expect(saved).toHaveLength(2));
  });

  it("logs an unexpected exit and a memory stop without arguments", async () => {
    const write = vi.fn();
    setDefaultLogSink({ write } as unknown as LogSink);
    const { child: server } = child("noisy");
    await server.handle(call("crash"));
    await server.handle(call());
    server.stop("exceeded the 2 GB memory limit");
    expect(write.mock.calls.map((entry) => [entry[2], entry[3]])).toMatchObject([
      ["MCP server exited unexpectedly.", { server: "noisy", scope: "session", status: 3 }],
      ["MCP server stopped for its memory use.", { server: "noisy", scope: "session" }],
    ]);
    expect(JSON.stringify(write.mock.calls)).not.toContain("argument-secret");
  });
});
