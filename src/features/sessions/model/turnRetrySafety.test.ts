import { describe, expect, it } from "vitest";
import { extractToolPreview, titleFromToolInput } from "../../../integrations/harness/core/preview";
import type { Block } from "./session";
import { isReadOnlyToolBlock, turnHasUnsafeReplayTools } from "./turnRetrySafety";

function hubToolBlock(
  id: string,
  input: Record<string, unknown> = {},
  extra?: Record<string, unknown>,
): Block {
  const name = "mcp__bycoda-conversation__conversation_tools_call";
  const rawInput = { id, input, ...extra };
  const preview = extractToolPreview(
    { title: name, name, kind: "other", rawInput },
    { title: name, name, kind: "other", rawInput },
  );
  if (!preview) throw new Error("Expected a tool preview");
  return {
    id: `call-${id}`,
    role: "tool",
    text: titleFromToolInput(name, "other", rawInput),
    tool: {
      kind: "other",
      status: "completed",
      preview: {
        ...preview,
        inspection: { kind: "command", text: `${name}: ${JSON.stringify(rawInput)}` },
      },
    },
  };
}

describe("turnRetrySafety", () => {
  it("never retries a workflow with a potentially completed write or an external result mimicking plan output", () => {
    const workflow = hubToolBlock("conversation:mcp.workflow", {
      steps: [{ name: "edit", write: { server: "test", tool: "update" } }],
    });
    expect(isReadOnlyToolBlock(workflow)).toBe(false);
    const unknown = hubToolBlock("external:demo:run");
    unknown.tool!.detail = JSON.stringify({
      untrusted: true,
      data: { stats: { sourcePages: 1 }, rows: [], total: 0 },
    });
    expect(isReadOnlyToolBlock(unknown)).toBe(false);
  });
  it("allows retrying turns that only ran read-only tools and mcp.execute", () => {
    const blocks: Block[] = [
      {
        id: "r",
        role: "tool",
        text: "Read src/app.ts",
        tool: { kind: "read", status: "completed", preview: { kind: "read", path: "src/app.ts" } },
      },
      {
        id: "s",
        role: "tool",
        text: "Find mcp.execute",
        tool: {
          kind: "search",
          status: "completed",
          preview: { kind: "search", query: "mcp.execute" },
        },
      },
      hubToolBlock("conversation:mcp.execute", {
        sources: [{ server: "gh", tool: "list", arguments: {}, requestId: "r1" }],
      }),
      hubToolBlock("conversation:mcp.types", { server: "gh", tool: "list" }),
      hubToolBlock("conversation:mcp.servers.list"),
      hubToolBlock("conversation:mcp.servers.describe", { server: "gh" }),
      hubToolBlock("conversation:mcp.list"),
      hubToolBlock("external:gh:list", {}, { transform: "rows => rows.length" }),
      {
        id: "cli-read",
        role: "tool",
        text: "bycoda app notes.list",
        tool: { kind: "shell", status: "completed" },
      },
      {
        id: "denied-edit",
        role: "approval",
        text: "Edit app.ts",
        tool: { kind: "edit", preview: { kind: "write", path: "app.ts" } },
        approval: { requestId: 1, decided: "deny" },
      },
    ];
    for (const block of blocks) expect(isReadOnlyToolBlock(block)).toBe(true);
    expect(turnHasUnsafeReplayTools(blocks)).toBe(false);
  });

  it("blocks retrying turns that ran writes, shell commands, subagents or external MCP calls", () => {
    const unsafe: Block[] = [
      {
        id: "edit",
        role: "tool",
        text: "Edit src/app.ts",
        tool: { kind: "edit", status: "completed", preview: { kind: "write", path: "src/app.ts" } },
      },
      {
        id: "fileChanges",
        role: "tool",
        text: "Patch",
        tool: { kind: "other", status: "completed", fileChanges: [{ path: "src/app.ts" }] },
      },
      {
        id: "shell",
        role: "tool",
        text: "npm test",
        tool: { kind: "shell", status: "failed", preview: { kind: "shell", title: "npm test" } },
      },
      hubToolBlock("conversation:mcp.tools.call", {
        server: "gh",
        tool: "create_issue",
        arguments: {},
        requestId: "r1",
      }),
      hubToolBlock("conversation:mcp.apply", { server: "gh" }),
      hubToolBlock("conversation:mcp.setEnabled", { server: "gh", enabled: true }),
      hubToolBlock("conversation:sessions.message", {
        sessionId: "s1",
        message: "hi",
        requestId: "r1",
      }),
      hubToolBlock("conversation:notes.write", { path: "a.md", content: "x" }),
      hubToolBlock("external:gh:create_issue", { title: "Bug" }),
      {
        id: "ext-direct",
        role: "tool",
        text: "mcp__github__create_issue",
        tool: { kind: "mcp", status: "completed" },
      },
      {
        id: "cli-write",
        role: "tool",
        text: "bycoda app notes.write",
        tool: { kind: "shell", status: "completed" },
      },
      {
        id: "subagent",
        role: "tool",
        text: "Agent: fix tests",
        tool: { kind: "agent", status: "completed" },
      },
      {
        id: "unknown",
        role: "tool",
        text: "CustomTool",
        tool: { kind: "other", status: "completed" },
      },
    ];
    for (const block of unsafe) {
      expect(isReadOnlyToolBlock(block), block.id).toBe(false);
      expect(turnHasUnsafeReplayTools([block]), block.id).toBe(true);
    }
  });
});
