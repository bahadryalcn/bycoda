import { describe, expect, it } from "vitest";
import { AcpSubagents } from "./acpSubagents";
import { eventsFromAcpUpdate as fxEvents } from "../providers/fx/fxProtocol";
import { eventsFromAcpUpdate as grokEvents } from "../providers/grok/grokProtocol";
import { applyHarnessEvent } from "./apply";
import { newSession } from "../../../features/sessions/model/session";
import type { HarnessEvent } from "./types";

describe.each([
  ["fx", fxEvents],
  ["grok", grokEvents],
] as const)("%s subagents", (provider, parse) => {
  it("names delegated work and merges child tool updates without leaking prose", () => {
    const router = new AcpSubagents();
    let session = newSession(provider, "/repo");
    const push = (update: Record<string, unknown>) => {
      const params = { sessionId: "parent", update };
      for (const event of router.route(params, parse(params)))
        session = applyHarnessEvent(session, event);
    };
    push({
      sessionUpdate: "tool_call",
      toolCallId: "spawn",
      kind: "other",
      title: "Task",
      status: "in_progress",
      rawInput: {
        _toolName: "task",
        description: "Check auth",
        model: "review-model",
      },
    });
    const meta = { parentToolCallId: "spawn" };
    push({
      sessionUpdate: "agent_message_chunk",
      _meta: meta,
      content: { type: "text", text: "Checking " },
    });
    push({
      sessionUpdate: "agent_message_chunk",
      _meta: meta,
      content: { type: "text", text: "auth." },
    });
    push({
      sessionUpdate: "tool_call",
      _meta: meta,
      toolCallId: "read",
      kind: "read",
      title: "Read auth.ts",
      status: "in_progress",
    });
    // Sparse completions may omit the parent metadata entirely.
    push({
      sessionUpdate: "tool_call_update",
      toolCallId: "read",
      status: "completed",
    });
    push({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Parent answer" },
    });
    const block = session.blocks.find((entry) => entry.tool?.callId === "spawn")!;
    expect(block.tool?.kind).toBe("agent");
    expect(block.agentRun?.model).toBe("review-model");
    expect(block.text).toBe("Check auth");
    expect(block.agentRun?.steps).toHaveLength(2);
    expect(block.agentRun?.steps[0].text).toBe("Checking auth.");
    expect(block.agentRun?.steps[1].status).toBe("completed");
    expect(
      session.blocks.filter((entry) => entry.role === "assistant").map((entry) => entry.text),
    ).toEqual(["Parent answer"]);
    expect(session.blocks.some((entry) => entry.tool?.callId === "read")).toBe(false);
  });

  it("keeps a failed child tool's output on its step, where it can be read", () => {
    const router = new AcpSubagents();
    let session = newSession(provider, "/repo");
    const push = (update: Record<string, unknown>) => {
      const params = { sessionId: "parent", update };
      for (const event of router.route(params, parse(params)))
        session = applyHarnessEvent(session, event);
    };
    push({
      sessionUpdate: "tool_call",
      toolCallId: "spawn",
      kind: "other",
      title: "Task",
      status: "in_progress",
      rawInput: { _toolName: "task", description: "Check auth" },
    });
    const meta = { parentToolCallId: "spawn" };
    push({
      sessionUpdate: "tool_call",
      _meta: meta,
      toolCallId: "read",
      kind: "read",
      title: "Read auth.ts",
      status: "in_progress",
    });
    push({
      sessionUpdate: "tool_call_update",
      _meta: meta,
      toolCallId: "read",
      status: "failed",
      content: [{ type: "text", text: "File missing" }],
    });
    const steps =
      session.blocks.find((entry) => entry.tool?.callId === "spawn")?.agentRun?.steps ?? [];
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({
      status: "failed",
      detail: "File missing",
    });
  });

  it("leaves a settled child tool's result off its step", () => {
    const router = new AcpSubagents();
    let session = newSession(provider, "/repo");
    const push = (update: Record<string, unknown>) => {
      const params = { sessionId: "parent", update };
      for (const event of router.route(params, parse(params)))
        session = applyHarnessEvent(session, event);
    };
    push({
      sessionUpdate: "tool_call",
      toolCallId: "spawn",
      kind: "other",
      title: "Task",
      status: "in_progress",
      rawInput: { _toolName: "task", description: "Check auth" },
    });
    const meta = { parentToolCallId: "spawn" };
    push({
      sessionUpdate: "tool_call",
      _meta: meta,
      toolCallId: "read",
      kind: "read",
      title: "Read auth.ts",
      status: "in_progress",
    });
    push({
      sessionUpdate: "tool_call_update",
      _meta: meta,
      toolCallId: "read",
      status: "completed",
      content: [{ type: "text", text: "export function auth() {}" }],
    });
    const steps =
      session.blocks.find((entry) => entry.tool?.callId === "spawn")?.agentRun?.steps ?? [];
    expect(steps).toHaveLength(1);
    expect(steps[0].status).toBe("completed");
    expect(steps[0]).not.toHaveProperty("detail");
  });

  it("forwards successful child tool results as output so subagent steps stay inspectable", () => {
    const router = new AcpSubagents();
    router.route({}, [{ type: "tool.started", callId: "parent", title: "Explore", kind: "agent" }]);
    const events = router.route({ parentToolCallId: "parent" }, [
      {
        type: "tool.updated",
        callId: "cmd-1",
        title: "git status -s",
        kind: "execute",
        status: "completed",
        detail: "M src/app.ts",
      },
    ]);
    expect(events).toEqual([
      expect.objectContaining({
        type: "agent.step",
        callId: "parent",
        stepId: "tool:cmd-1",
        status: "completed",
        output: "M src/app.ts",
      }),
    ]);
    expect(events[0]).not.toHaveProperty("detail");
  });
});

describe("ACP child routing", () => {
  it("buffers children until the matching row exists, even with simultaneous spawns", () => {
    const router = new AcpSubagents();
    const child = (id: string, text: string): HarnessEvent[] =>
      router.route({ update: { _meta: { cursor: { parentToolCallId: id } } } }, [
        { type: "message.delta", text },
      ]);
    expect(child("b", "Second child")).toEqual([]);
    expect(child("a", "First child")).toEqual([]);
    const start = (callId: string) =>
      router.route({}, [{ type: "tool.updated", callId, kind: "agent", title: callId }]);
    expect(start("a")).toEqual([
      expect.objectContaining({ callId: "a", type: "tool.updated" }),
      expect.objectContaining({
        callId: "a",
        type: "agent.step",
        text: "First child",
      }),
    ]);
    expect(start("b")[1]).toMatchObject({ callId: "b", text: "Second child" });
  });

  it("keeps nested work on its ancestor and suppresses child context and completion", () => {
    const router = new AcpSubagents();
    router.route({}, [{ type: "tool.started", callId: "root", title: "Explore", kind: "agent" }]);
    router.route({ parentToolCallId: "root" }, [
      { type: "tool.started", callId: "nested", title: "Task", kind: "agent" },
    ]);
    const params = { parentToolCallId: "nested" };
    expect(
      router.route(params, [{ type: "message.delta", text: "Nested answer" }])[0],
    ).toMatchObject({ type: "agent.step", callId: "root" });
    expect(
      router.route(params, [
        { type: "context", used: 999 },
        { type: "message.completed" },
        { type: "session.ended" },
      ]),
    ).toEqual([]);
  });

  it("replaces whole prose snapshots and starts a new step after tools", () => {
    const router = new AcpSubagents();
    router.route({}, [{ type: "tool.started", callId: "a", title: "Explore" }]);
    const params = {
      update: { sessionUpdate: "agent_message", parentToolCallId: "a" },
    };
    const first = router.route(params, [{ type: "message.delta", text: "Hello" }])[0];
    const repeated = router.route(params, [{ type: "message.delta", text: "Hello again" }])[0];
    expect(repeated).toMatchObject({ ...first, text: "Hello again" });
    router.route(params, [{ type: "tool.started", callId: "t", title: "Read" }]);
    expect(router.route(params, [{ type: "message.delta", text: "Done" }])[0]).not.toMatchObject({
      stepId: (first as { stepId: string }).stepId,
    });
  });
});

it("retains a live child until its completed parent and child both settle", () => {
  const router = new AcpSubagents();
  router.route({}, [{ type: "tool.started", callId: "parent", title: "Task" }]);
  router.route({ parentToolCallId: "parent" }, [
    { type: "tool.started", callId: "child", title: "Read" },
  ]);
  router.route({}, [{ type: "tool.updated", callId: "parent", status: "completed" }]);
  expect(
    router.route({}, [{ type: "tool.updated", callId: "child", status: "completed" }]),
  ).toMatchObject([{ type: "agent.step", callId: "parent", status: "completed" }]);
  expect((router as unknown as { owners: Map<string, string> }).owners.size).toBe(0);
  expect((router as unknown as { tools: Set<string> }).tools.size).toBe(0);
});

it("bounds unknown pending parents: the oldest backlog is dropped, the newest is kept", () => {
  const router = new AcpSubagents();
  for (let i = 0; i < 40; i++) {
    router.route({ parentToolCallId: `parent-${i}` }, [{ type: "message.delta", text: `${i}` }]);
  }
  // 40 parents never started: the cap of 32 keeps the newest and drops the oldest.
  expect(
    router.route({}, [{ type: "tool.started", callId: "parent-0", title: "Task" }]),
  ).not.toContainEqual(expect.objectContaining({ type: "agent.step" }));
  expect(
    router.route({}, [{ type: "tool.started", callId: "parent-39", title: "Task" }]),
  ).toContainEqual(expect.objectContaining({ type: "agent.step", text: "39" }));
});

it("routes sparse child updates in a mixed batch while another child remains live", () => {
  const router = new AcpSubagents();
  router.route({}, [{ type: "tool.started", callId: "root", title: "Task" }]);
  router.route({ parentToolCallId: "root" }, [
    { type: "tool.started", callId: "first", title: "Read" },
    { type: "tool.started", callId: "second", title: "Search" },
  ]);
  router.route({}, [{ type: "tool.updated", callId: "root", status: "completed" }]);
  expect(
    router.route({}, [
      { type: "tool.updated", callId: "first", status: "completed" },
      { type: "tool.started", callId: "unrelated", title: "Other" },
    ]),
  ).toMatchObject([
    { type: "agent.step", callId: "root", status: "completed" },
    { type: "tool.started", callId: "unrelated" },
  ]);
  expect(
    router.route({}, [{ type: "tool.updated", callId: "second", status: "completed" }]),
  ).toMatchObject([{ type: "agent.step", callId: "root", status: "completed" }]);
});
