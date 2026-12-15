import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { storeInlineVisual } from "../../conversation/inline-visual-store";
import { createMcpAppRequests } from "./app-requests";
import { McpAppModelContexts } from "./app-model-context";
import type { HostDomainContext } from "../../domains/context";

let dataDir: string;
beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "bycoda-mcp-app-requests-"));
});
afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

const app = (sessionId: string) => ({
  title: "Clerk · list_users",
  height: 240,
  html: "<p>view</p>",
  app: { server: "Clerk", tool: "list_users", sessionId, input: {}, result: {} },
});

async function fixture() {
  const own = await storeInlineVisual(dataDir, app("s"));
  const foreign = await storeInlineVisual(dataDir, app("other"));
  const plain = await storeInlineVisual(dataDir, { title: "Chart", height: 240, html: "<p>x</p>" });
  const session = (blocks: unknown[], extra: Record<string, unknown> = {}) => ({
    projectId: "p",
    session: {
      blocks: blocks.map((inlineVisual) => ({ inlineVisual })),
      harness: "claude",
      runtimeMode: "supervised",
      modelSettings: { crewTools: "{}" },
      title: "Conversation",
      ...extra,
    },
  });
  const sessions: Record<string, ReturnType<typeof session>> = {
    s: session([own, foreign, plain]),
    other: session([]),
  };
  const mcp = {
    callFromApp: vi.fn(async () => ({
      status: "ok" as const,
      result: { untrusted: true as const, source: "mcp-server" as const, data: { content: [] } },
    })),
    readFromApp: vi.fn(async () => ({
      untrusted: true,
      source: "mcp-server",
      data: { contents: [] },
    })),
  };
  const contexts = new McpAppModelContexts();
  const delegation = vi.fn(
    async (_sessionId: string, _settings?: Readonly<Record<string, string>>) => undefined,
  );
  const requests = createMcpAppRequests({
    session: async (id) => {
      const value = sessions[id];
      if (!value) throw new Error("Unknown session");
      return value;
    },
    projectCwd: async () => "/project",
    dataDir,
    mcp: () => mcp,
    contexts,
    delegation,
  });
  let allowed = true;
  const context = { authorized: async () => allowed } as HostDomainContext;
  return {
    requests,
    mcp,
    contexts,
    delegation,
    context,
    revoke: () => (allowed = false),
    ids: { own: own.id, foreign: foreign.id, plain: plain.id },
  };
}

describe("sessions.mcpApp requests", () => {
  it("call a tool on the stored app's server with the session's own mode and folder", async () => {
    const { requests, mcp, delegation, context, ids } = await fixture();
    await expect(
      requests.callTool(
        { sessionId: "s", visualId: ids.own, name: "get_user", arguments: { id: "u1" } },
        context,
      ),
    ).resolves.toMatchObject({ status: "ok" });
    const [caller, tool, args, confirmed] = mcp.callFromApp.mock.calls[0] as unknown as [
      Record<string, unknown>,
      string,
      unknown,
      boolean,
    ];
    expect(caller).toMatchObject({
      sessionId: "s",
      visualId: ids.own,
      projectId: "p",
      provider: "claude",
      cwd: "/project",
      runtimeMode: "supervised",
      server: "Clerk",
    });
    expect([tool, args, confirmed]).toEqual(["get_user", { id: "u1" }, false]);
    // The delegation comes from the Host's delegation reader for this session.
    await (caller.delegation as () => Promise<unknown>)();
    expect(delegation).toHaveBeenCalledWith("s", { crewTools: "{}" });
  });

  it("never takes the server from the request", async () => {
    const { requests, mcp, context, ids } = await fixture();
    await expect(
      requests.callTool(
        { sessionId: "s", visualId: ids.own, name: "t", arguments: {}, server: "Other" },
        context,
      ),
    ).rejects.toThrow();
    expect(mcp.callFromApp).not.toHaveBeenCalled();
  });

  it("refuses a view outside the session, a view of another session and a plain visual", async () => {
    const { requests, mcp, context, ids } = await fixture();
    const call = (sessionId: string, visualId: string) =>
      requests.callTool({ sessionId, visualId, name: "t", arguments: {} }, context);
    await expect(call("other", ids.own)).rejects.toThrow("unavailable in this conversation");
    await expect(call("s", ids.foreign)).rejects.toThrow("not an MCP app of this conversation");
    await expect(call("s", ids.plain)).rejects.toThrow("not an MCP app of this conversation");
    await expect(call("s", "f".repeat(64))).rejects.toThrow("unavailable in this conversation");
    expect(mcp.callFromApp).not.toHaveBeenCalled();
  });

  it("refuses a revoked device before reading anything", async () => {
    const { requests, mcp, context, revoke, ids } = await fixture();
    revoke();
    await expect(
      requests.readResource({ sessionId: "s", visualId: ids.own, uri: "ui://clerk/a" }, context),
    ).rejects.toThrow();
    expect(mcp.readFromApp).not.toHaveBeenCalled();
  });

  it("passes a confirmation through and bounds argument size", async () => {
    const { requests, mcp, context, ids } = await fixture();
    await requests.callTool(
      {
        sessionId: "s",
        visualId: ids.own,
        name: "t",
        arguments: {},
        confirmed: true,
        requestId: "save-1",
      },
      context,
    );
    expect((mcp.callFromApp.mock.calls[0] as unknown[] | undefined)?.[3]).toBe(true);
    expect((mcp.callFromApp.mock.calls[0] as unknown[])[4]).toBe("save-1");
    await expect(
      requests.callTool(
        {
          sessionId: "s",
          visualId: ids.own,
          name: "t",
          arguments: { blob: "x".repeat(256 * 1024) },
        },
        context,
      ),
    ).rejects.toThrow("too large");
    expect(mcp.callFromApp).toHaveBeenCalledTimes(1);
  });

  it("limits each view to 16 requests in flight", async () => {
    const { requests, mcp, context, ids } = await fixture();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    mcp.readFromApp.mockImplementation(async () => {
      await gate;
      return { untrusted: true, source: "mcp-server", data: { contents: [] } };
    });
    const read = () =>
      requests.readResource({ sessionId: "s", visualId: ids.own, uri: "ui://clerk/a" }, context);
    const running = Array.from({ length: 16 }, read);
    await vi.waitFor(() => expect(mcp.readFromApp).toHaveBeenCalledTimes(16));
    await expect(read()).rejects.toThrow("Too many");
    release();
    await Promise.all(running);
    await expect(read()).resolves.toMatchObject({ untrusted: true });
  });

  it("stores and clears model context under the app's own server and tool", async () => {
    const { requests, contexts, context, ids } = await fixture();
    await expect(
      requests.modelContext(
        { sessionId: "s", visualId: ids.own, text: "Picked user_1", structured: { id: "u1" } },
        context,
      ),
    ).resolves.toEqual({ stored: true });
    const [text] = contexts.take("s");
    expect(text).toContain("Clerk · list_users");
    expect(text).toContain("Picked user_1");
    await requests.modelContext({ sessionId: "s", visualId: ids.own, text: "again" }, context);
    await expect(
      requests.modelContext({ sessionId: "s", visualId: ids.own }, context),
    ).resolves.toEqual({ stored: false });
    expect(contexts.take("s")).toEqual([]);
    await expect(
      requests.modelContext({ sessionId: "other", visualId: ids.own, text: "x" }, context),
    ).rejects.toThrow("unavailable");
  });
});
