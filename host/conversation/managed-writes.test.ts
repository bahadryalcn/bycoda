import { describe, expect, it, vi } from "vitest";
import {
  ConversationExternalMcp,
  type ExternalMcpCallContext,
} from "./conversation-external-mcp-tools";
import type { ExternalMcpTools } from "../mcp/hub/external-tools";
import { managedWrite, managedWriteDescription, type ManagedWorkspace } from "./managed-writes";

const item = {
  provider: "github",
  kind: "issue",
  number: 7,
  repo: "o/r",
  title: "Listed title",
  url: "https://example.test/7",
};
const call = { server: "bycoda:github", tool: "comment", requestId: "c1" };
const comment = { item, body: "  Looks good  " };

function workspaceAnswering(...states: string[]) {
  const queue = [...states];
  return vi.fn<ManagedWorkspace>(async () => {
    const state = queue.length > 1 ? queue.shift() : queue[0];
    return { id: "job", state, ...(state === "failed" ? { error: "Provider refused." } : {}) };
  });
}

describe("managedWrite", () => {
  it("offers comment only on work-item integrations", () => {
    for (const id of ["github", "gitlab", "azuredevops", "jira", "linear"])
      expect(managedWriteDescription(id, "comment")).toMatchObject({ access: "write" });
    expect(managedWriteDescription("slack", "comment")).toBeUndefined();
    expect(managedWriteDescription("github", "list")).toBeUndefined();
  });

  it("submits the listed target under a stable request ID and waits for the receipt", async () => {
    const workspace = workspaceAnswering("queued", "running", "completed");
    const first = await managedWrite(workspace, "github", "comment", comment, "c1");
    expect(first).toMatchObject({ isError: false, structuredContent: { state: "completed" } });
    const [action, input] = workspace.mock.calls[0];
    expect(action).toBe("inbox.comment");
    // Only target keys cross; the listed title and URL stay behind.
    expect(input).toEqual({
      requestId: expect.stringMatching(/^write_[a-f0-9]{64}$/),
      item: { provider: "github", kind: "issue", number: 7, repo: "o/r" },
      body: "Looks good",
    });
    expect(workspace.mock.calls.slice(1).map(([name]) => name)).toEqual([
      "inbox.result",
      "inbox.result",
    ]);
    // A retry with the same call ID reaches the same Inbox receipt, so consent is never re-asked.
    const again = workspaceAnswering("completed");
    await managedWrite(again, "github", "comment", comment, "c1");
    expect(again.mock.calls[0][1].requestId).toBe(input.requestId);
  });

  it("refuses foreign items, unknown tools and extra fields before any request", async () => {
    const workspace = workspaceAnswering("completed");
    const write = (id: string, tool: string, input: unknown) =>
      managedWrite(workspace, id, tool, input, "c1");
    await expect(write("gitlab", "comment", comment)).rejects.toThrow(/another integration/);
    await expect(write("github", "close", comment)).rejects.toThrow(/Unknown/);
    await expect(write("slack", "comment", comment)).rejects.toThrow(/Unknown/);
    await expect(write("github", "comment", { ...comment, labels: ["x"] })).rejects.toThrow();
    await expect(write("github", "comment", { item, body: "   " })).rejects.toThrow();
    expect(workspace).not.toHaveBeenCalled();
  });

  it("reports failures as errors and unconfirmed writes as unknown outcomes", async () => {
    expect(
      await managedWrite(workspaceAnswering("failed"), "github", "comment", comment, "c1"),
    ).toMatchObject({ isError: true, structuredContent: { error: "Provider refused." } });
    expect(
      await managedWrite(workspaceAnswering("uncertain"), "github", "comment", comment, "c1"),
    ).toMatchObject({ outcomeUnknown: true });
    expect(
      await managedWrite(
        workspaceAnswering("queued"),
        "github",
        "comment",
        comment,
        "c1",
        undefined,
        undefined,
        0.3,
      ),
    ).toMatchObject({ outcomeUnknown: true, structuredContent: { state: "queued" } });
  });
});

describe("managed writes through MCP tools", () => {
  function fixture(workspace: ManagedWorkspace | undefined) {
    const tools = {
      list: vi.fn(async () => ({ servers: [] })),
      describe: vi.fn(),
      call: vi.fn(),
      classify: vi.fn(async () => "write"),
    };
    const desktop = { call: vi.fn(async () => ({ approved: true })) };
    const mcp = new ConversationExternalMcp(
      () => tools as unknown as ExternalMcpTools,
      desktop,
      undefined,
    );
    const context = (extra: Partial<ExternalMcpCallContext> = {}): ExternalMcpCallContext => ({
      principal: { kind: "session", projectId: "p", sessionId: "s", provider: "codex" },
      cwd: "/project",
      runtimeMode: "supervised",
      authorized: () => true,
      delegation: async () => undefined,
      managedRequest: vi.fn(),
      ...(workspace ? { managedWorkspace: workspace } : {}),
      ...extra,
    });
    return { mcp, tools, desktop, context };
  }

  it("routes direct calls and workflow write steps to the Inbox path only", async () => {
    const workspace = workspaceAnswering("completed");
    const { mcp, tools, desktop, context } = fixture(workspace);
    expect(
      await mcp.call("mcp.tools.call", { ...call, arguments: comment }, context()),
    ).toMatchObject({
      data: { server: "bycoda:github", structuredContent: { state: "completed" } },
    });
    const described = (await mcp.call(
      "mcp.servers.describe",
      { server: "bycoda:github" },
      context(),
    )) as { data: { tools: { name: string }[] } };
    expect(described.data.tools.map((tool) => tool.name)).toEqual(["list", "comment"]);
    await mcp.call(
      "mcp.workflow",
      { steps: [{ name: "post", write: { ...call, requestId: "w1", arguments: comment } }] },
      context(),
    );
    expect(workspace.mock.calls.filter(([action]) => action === "inbox.comment")).toHaveLength(2);
    // The generic MCP approval and tool path never see a managed write.
    expect(desktop.call).not.toHaveBeenCalled();
    expect(tools.call).not.toHaveBeenCalled();
    expect(tools.classify).not.toHaveBeenCalled();
  });

  it("never writes through a read plan, a child or a session without write access", async () => {
    const workspace = workspaceAnswering("completed");
    const { mcp, context } = fixture(workspace);
    const source = { ...call, arguments: comment };
    await expect(mcp.call("mcp.execute", { sources: [source] }, context())).rejects.toThrow();
    await expect(
      mcp.call(
        "mcp.execute",
        {
          program: {
            requestId: "p1",
            reads: { post: { server: "bycoda:github", tool: "comment" } },
            code: "mcp => mcp.post({})",
          },
        },
        context(),
      ),
    ).rejects.toThrow();
    const child = async () => ({
      kind: "subagent" as const,
      parentSessionId: "parent",
      readOnly: false,
    });
    await expect(
      mcp.call("mcp.tools.call", source, context({ delegation: child })),
    ).rejects.toThrow();
    expect(workspace).not.toHaveBeenCalled();
    const { mcp: readOnly, context: readContext } = fixture(undefined);
    await expect(readOnly.call("mcp.tools.call", source, readContext())).rejects.toThrow();
    await expect(
      readOnly.call(
        "mcp.workflow",
        { steps: [{ name: "post", write: { ...source, requestId: "w2" } }] },
        readContext(),
      ),
    ).rejects.toThrow(/writes need/);
  });

  it("stops a workflow when the write outcome is unknown", async () => {
    const workspace = workspaceAnswering("uncertain");
    const { mcp, context } = fixture(workspace);
    await expect(
      mcp.call(
        "mcp.workflow",
        {
          steps: [
            { name: "post", write: { ...call, requestId: "w1", arguments: comment } },
            { name: "again", write: { ...call, requestId: "w2", arguments: comment } },
          ],
        },
        context(),
      ),
    ).rejects.toThrow(/outcome unknown/);
    expect(workspace).toHaveBeenCalledTimes(1);
  });
});
