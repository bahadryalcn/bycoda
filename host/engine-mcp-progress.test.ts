import { afterEach, expect, it, vi } from "vitest";
import type { HarnessEvent } from "../src/integrations/harness/core/types";
import { extractToolPreview, titleFromToolInput } from "../src/integrations/harness/core/preview";
import { mcpExecuteCall } from "../src/features/sessions/model/mcpExecuteCall";
import { ConversationExternalMcp } from "./conversation/conversation-external-mcp-tools";
import type { ExternalMcpTools } from "./mcp/hub/external-tools";
import { cleanups, setup } from "./engine-support/engine.test-support";
import type { HostStore } from "./store";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const HUB_TOOL = "mcp__bycoda-conversation__conversation_tools_call";

function toolStartedEvent(
  callId: string,
  input: Record<string, unknown>,
  action: "mcp.execute" | "mcp.workflow" = "mcp.execute",
): HarnessEvent {
  const rawInput = { id: `conversation:${action}`, input };
  const preview = extractToolPreview(
    { title: HUB_TOOL, name: HUB_TOOL, kind: "other", rawInput },
    { title: HUB_TOOL, name: HUB_TOOL, kind: "other", rawInput },
  )!;
  return {
    type: "tool.started",
    callId,
    title: titleFromToolInput(HUB_TOOL, "other", rawInput),
    kind: "other",
    status: "in_progress",
    preview: {
      ...preview,
      inspection: { kind: "command", text: `${HUB_TOOL}: ${JSON.stringify(rawInput)}` },
    },
  };
}

async function storedEvents(store: HostStore, id: string): Promise<HarnessEvent[]> {
  const rows = await store.db.scope(() =>
    store.db.prepare("SELECT payload FROM events WHERE session_id=? ORDER BY revision").all(id),
  );
  return rows.flatMap((row) => {
    const payload = JSON.parse(String(row.payload)) as { events?: HarnessEvent[] };
    return payload.events ?? [payload as HarnessEvent];
  });
}

const blockByCallId = async (store: HostStore, id: string, callId: string) =>
  (await store.session(id)).session.blocks.find((block) => block.tool?.callId === callId);

it("streams real mcp.execute progress into sessionSync without writing SQLite rows, and preserves final completed status", async () => {
  const fixture = await setup();
  const { engine, store, id, project, turns, waitForTurnStart } = fixture;
  const projectId = project.id;
  const receipt = await engine.command({
    type: "send",
    commandId: "run-plan",
    sessionId: id,
    text: "Query issues",
  });
  await waitForTurnStart();
  const emit = turns[0].input.onEvent;

  const planArgs = {
    includeStats: true,
    sources: [
      {
        server: "github",
        tool: "list_issues",
        arguments: { token: "ghp_secret_value_123456" },
        requestId: "plan-1",
        path: "items",
        stream: true,
        countBy: "state",
      },
    ],
  };

  emit(toolStartedEvent("call-exec", planArgs));
  await vi.waitFor(async () => expect(await blockByCallId(store, id, "call-exec")).toBeDefined());
  await store.flushAll();
  const eventsBefore = (await storedEvents(store, id)).length;
  const cursorBefore = (await store.sessionSync(id)).current.revision;

  let releasePage2!: () => void;
  const page2Gate = new Promise<void>((resolve) => {
    releasePage2 = resolve;
  });
  let pageCount = 0;
  const tools = {
    list: vi.fn(async () => ({ servers: [] })),
    describe: vi.fn(async () => ({ server: "github", access: "read" })),
    classify: vi.fn(async () => "read" as const),
    call: vi.fn<ExternalMcpTools["call"]>(async (_ctx, input) => {
      pageCount++;
      if (pageCount === 1) {
        return {
          text: "",
          structuredContent: {
            items: [
              { state: "open", note: "sensitive-row-payload-1" },
              { state: "closed", note: "sensitive-row-payload-2" },
            ],
            nextCursor: "p2",
          },
          isError: false,
          truncated: false,
          omittedParts: 0,
        };
      }
      await page2Gate;
      expect(input.arguments).toMatchObject({ cursor: "p2" });
      return {
        text: "",
        structuredContent: {
          items: [{ state: "open", note: "sensitive-row-payload-3" }],
        },
        isError: false,
        truncated: false,
        omittedParts: 0,
      };
    }),
  };

  const mcp = new ConversationExternalMcp(() => tools as unknown as ExternalMcpTools, {
    call: vi.fn(async () => ({ approved: true })),
  });
  const principal = {
    kind: "session" as const,
    projectId,
    sessionId: id,
    provider: "codex",
  };

  const running = mcp.call("mcp.execute", planArgs, {
    principal,
    cwd: "/project",
    runtimeMode: "supervised",
    authorized: () => true,
    delegation: async () => undefined,
    onPlanProgress: (target) => engine.beginMcpExecuteProgress(id, target),
  });

  // Live progress reaches memory and sessionSync while page 2 is still in flight.
  await vi.waitFor(async () => {
    const block = await blockByCallId(store, id, "call-exec");
    const parsed = block ? mcpExecuteCall(block) : undefined;
    expect(parsed?.phase).toBe("running");
    expect(parsed?.progress?.stage).toBe("reading");
    expect(parsed?.progress?.stats?.sourcePages).toBeGreaterThanOrEqual(1);
    expect(parsed?.progress?.stats?.processedRows).toBe(2);
  });

  const liveBlock = (await blockByCallId(store, id, "call-exec"))!;
  expect(liveBlock.tool?.detail).not.toContain("ghp_secret_value_123456");
  expect(liveBlock.tool?.detail).not.toContain("sensitive-row-payload");

  const { sync } = await store.sessionSync(id, cursorBefore);
  expect(sync.kind).toBe("delta");
  if (sync.kind === "delta") {
    const syncedBlock = sync.blocks.find((block) => block.tool?.callId === "call-exec");
    expect(syncedBlock ? mcpExecuteCall(syncedBlock)?.progress?.stage : undefined).toBe("reading");
  }

  // Volatile live output wrote zero event rows to SQLite.
  expect((await storedEvents(store, id)).length).toBe(eventsBefore);

  // Release page 2 and finish the plan.
  releasePage2();
  const result = await running;

  // Provider delivers final tool completion with the real result envelope.
  emit({
    type: "tool.updated",
    callId: "call-exec",
    status: "completed",
    detail: JSON.stringify(result),
  });
  await vi.waitFor(async () => {
    const block = await blockByCallId(store, id, "call-exec");
    expect(block?.tool?.status).toBe("completed");
    expect(block?.streaming).toBe(false);
  });

  const completedBlock = (await blockByCallId(store, id, "call-exec"))!;
  const parsedCompleted = mcpExecuteCall(completedBlock);
  expect(parsedCompleted?.phase).toBe("completed");
  expect(parsedCompleted?.progress).toBeUndefined();
  expect(parsedCompleted?.stats?.processedRows).toBe(3);
  expect(parsedCompleted?.stats?.sourcePages).toBe(2);

  // A late progress update after completion must never reopen streaming or overwrite final status.
  const staleReporter = engine.beginMcpExecuteProgress(id, {
    sources: [{ server: "github", tool: "list_issues", requestId: "plan-1" }],
  });
  staleReporter.update(JSON.stringify({ progress: { stage: "reading", completed: 0, total: 2 } }));
  staleReporter.release();
  await new Promise((resolve) => setTimeout(resolve, 180));
  const afterLate = (await blockByCallId(store, id, "call-exec"))!;
  expect(afterLate.tool?.status).toBe("completed");
  expect(afterLate.streaming).toBe(false);
  expect(afterLate.tool?.detail).toBe(JSON.stringify(result));

  turns[0].finish();
  await engine.waitForRun(id, receipt.runId);
});

it("cleans up transient progress on failure and cancellation without leaking raw progress JSON or secrets", async () => {
  const fixture = await setup();
  const { engine, store, id, project, turns, waitForTurnStart } = fixture;
  const projectId = project.id;
  const receipt = await engine.command({
    type: "send",
    commandId: "run-fail-cancel",
    sessionId: id,
    text: "Run plans",
  });
  await waitForTurnStart();
  const emit = turns[0].input.onEvent;

  // 1) Failure replaces transient progress JSON with scrubbed error text.
  const failArgs = {
    sources: [
      {
        server: "github",
        tool: "list",
        arguments: {},
        requestId: "fail-1",
        stream: true,
        countBy: "k",
      },
    ],
  };
  emit(toolStartedEvent("call-fail", failArgs));
  await vi.waitFor(async () => expect(await blockByCallId(store, id, "call-fail")).toBeDefined());

  let failCalls = 0;
  const failTools = {
    classify: vi.fn(async () => "read" as const),
    call: vi.fn<ExternalMcpTools["call"]>(async () => {
      failCalls++;
      if (failCalls === 1) {
        return {
          text: "",
          structuredContent: { items: [{ k: "a" }], nextCursor: "next" },
          isError: false,
          truncated: false,
          omittedParts: 0,
        };
      }
      throw new Error("Upstream failed: Bearer sk-live-9999999999999999");
    }),
  };
  const mcpFail = new ConversationExternalMcp(() => failTools as unknown as ExternalMcpTools, {
    call: vi.fn(async () => ({ approved: true })),
  });
  await expect(
    mcpFail.call(
      "mcp.execute",
      { ...failArgs, sources: [{ ...failArgs.sources[0], path: "items" }] },
      {
        principal: { kind: "session", projectId, sessionId: id, provider: "codex" },
        cwd: "/project",
        runtimeMode: "supervised",
        authorized: () => true,
        delegation: async () => undefined,
        onPlanProgress: (target) => engine.beginMcpExecuteProgress(id, target),
      },
    ),
  ).rejects.toThrow(/Upstream failed/);

  await vi.waitFor(async () => {
    const detail = (await blockByCallId(store, id, "call-fail"))?.tool?.detail ?? "";
    expect(detail).toContain("Upstream failed");
    expect(detail).not.toContain("sk-live-9999999999999999");
    expect(detail).not.toContain('"progress"');
  });

  // Provider settles failure without supplying detail -> block still shows scrubbed error, not progress JSON.
  emit({ type: "tool.updated", callId: "call-fail", status: "failed" });
  await vi.waitFor(async () =>
    expect((await blockByCallId(store, id, "call-fail"))?.tool?.status).toBe("failed"),
  );
  const failedParsed = mcpExecuteCall((await blockByCallId(store, id, "call-fail"))!);
  expect(failedParsed?.phase).toBe("failed");
  expect(failedParsed?.error).toContain("Upstream failed");
  expect(failedParsed?.error).not.toContain('"progress"');

  // 2) Abort clears transient progress JSON back to absent detail.
  const cancelArgs = {
    sources: [
      {
        server: "jira",
        tool: "search",
        arguments: {},
        requestId: "cancel-1",
        path: "items",
        stream: true,
        countBy: "k",
      },
    ],
  };
  emit(toolStartedEvent("call-cancel", cancelArgs));
  await vi.waitFor(async () => expect(await blockByCallId(store, id, "call-cancel")).toBeDefined());

  const abortController = new AbortController();
  let page1Seen!: () => void;
  const page1Ready = new Promise<void>((resolve) => {
    page1Seen = resolve;
  });
  let cancelCalls = 0;
  const cancelTools = {
    classify: vi.fn(async () => "read" as const),
    call: vi.fn<ExternalMcpTools["call"]>(async (_ctx, input) => {
      cancelCalls++;
      if (cancelCalls === 1) {
        return {
          text: "",
          structuredContent: { items: [{ k: "x" }], nextCursor: "p2" },
          isError: false,
          truncated: false,
          omittedParts: 0,
        };
      }
      page1Seen();
      return await new Promise((_resolve, reject) => {
        input.signal?.addEventListener("abort", () => reject(input.signal?.reason), { once: true });
      });
    }),
  };
  const mcpCancel = new ConversationExternalMcp(() => cancelTools as unknown as ExternalMcpTools, {
    call: vi.fn(async () => ({ approved: true })),
  });
  const cancelledCall = mcpCancel.call("mcp.execute", cancelArgs, {
    principal: { kind: "session", projectId, sessionId: id, provider: "codex" },
    cwd: "/project",
    runtimeMode: "supervised",
    authorized: () => true,
    delegation: async () => undefined,
    signal: abortController.signal,
    onPlanProgress: (target) => engine.beginMcpExecuteProgress(id, target),
  });

  await page1Ready;
  await vi.waitFor(async () => {
    const detail = (await blockByCallId(store, id, "call-cancel"))?.tool?.detail;
    expect(detail).toContain('"progress"');
  });

  abortController.abort(new Error("MCP request cancelled."));
  await expect(cancelledCall).rejects.toThrow(/cancelled/i);

  await vi.waitFor(async () => {
    expect((await blockByCallId(store, id, "call-cancel"))?.tool?.detail).toBeUndefined();
  });

  turns[0].finish();
  await engine.waitForRun(id, receipt.runId);
});

it("handles tool.started drain races and isolates concurrent mcp.execute calls by requestId", async () => {
  const fixture = await setup();
  const { engine, store, id, turns, waitForTurnStart } = fixture;
  const receipt = await engine.command({
    type: "send",
    commandId: "run-concurrent",
    sessionId: id,
    text: "Run two plans",
  });
  await waitForTurnStart();
  const emit = turns[0].input.onEvent;

  const argsA = {
    sources: [{ server: "github", tool: "list", arguments: {}, requestId: "req-a" }],
  };
  const argsB = {
    sources: [{ server: "github", tool: "list", arguments: {}, requestId: "req-b" }],
  };

  // Emit tool.started and immediately report progress before awaiting drain (race test).
  emit(toolStartedEvent("call-a", argsA));
  emit(toolStartedEvent("call-b", argsB));

  const reporterA = engine.beginMcpExecuteProgress(id, {
    sources: [{ server: "github", tool: "list", requestId: "req-a" }],
  });
  const reporterB = engine.beginMcpExecuteProgress(id, {
    sources: [{ server: "github", tool: "list", requestId: "req-b" }],
  });

  reporterA.update(
    JSON.stringify({
      progress: { stage: "reading", completed: 1, total: 2, stats: { processedRows: 10 } },
    }),
  );
  reporterB.update(
    JSON.stringify({
      progress: { stage: "processing", completed: 2, total: 2, stats: { processedRows: 99 } },
    }),
  );

  await vi.waitFor(async () => {
    const a = await blockByCallId(store, id, "call-a");
    const b = await blockByCallId(store, id, "call-b");
    expect(a ? mcpExecuteCall(a)?.progress?.stats?.processedRows : undefined).toBe(10);
    expect(b ? mcpExecuteCall(b)?.progress?.stats?.processedRows : undefined).toBe(99);
  });

  reporterA.release();
  reporterB.release();
  turns[0].finish();
  await engine.waitForRun(id, receipt.runId);
});

it("forwards mcp.workflow read-step progress onto the workflow block and clears it before write approval", async () => {
  const fixture = await setup();
  const { engine, store, id, project, turns, waitForTurnStart } = fixture;
  const receipt = await engine.command({
    type: "send",
    commandId: "run-workflow",
    sessionId: id,
    text: "Run workflow",
  });
  await waitForTurnStart();
  const emit = turns[0].input.onEvent;

  const workflowArgs = {
    steps: [
      {
        name: "lookup",
        plan: {
          sources: [
            {
              server: "github",
              tool: "list_issues",
              arguments: {},
              requestId: "wf-r1",
              path: "items",
            },
          ],
        },
      },
      {
        name: "apply",
        write: {
          server: "github",
          tool: "update_issue",
          arguments: { id: { $from: "lookup.rows.0.id" } },
          requestId: "wf-w1",
        },
      },
    ],
  };

  emit(toolStartedEvent("call-wf", workflowArgs, "mcp.workflow"));
  await vi.waitFor(async () => expect(await blockByCallId(store, id, "call-wf")).toBeDefined());

  let detailAtApproval: string | undefined;
  let releaseApproval!: () => void;
  const approvalGate = new Promise<void>((resolve) => {
    releaseApproval = resolve;
  });
  let approvalEntered!: () => void;
  const approvalStarted = new Promise<void>((resolve) => {
    approvalEntered = resolve;
  });

  const tools = {
    classify: vi.fn(async (_ctx: unknown, _server: string, tool: string) =>
      tool === "list_issues" ? ("read" as const) : ("write" as const),
    ),
    call: vi.fn<ExternalMcpTools["call"]>(async (_ctx, input) => {
      if (input.tool === "list_issues") {
        return {
          text: "",
          structuredContent: { items: [{ id: 42 }] },
          isError: false,
          truncated: false,
          omittedParts: 0,
        };
      }
      return { text: "updated", isError: false, truncated: false, omittedParts: 0 };
    }),
  };
  const desktop = {
    call: vi.fn(async () => {
      approvalEntered();
      await approvalGate;
      detailAtApproval = (await blockByCallId(store, id, "call-wf"))?.tool?.detail;
      return { approved: true };
    }),
  };

  const mcp = new ConversationExternalMcp(() => tools as unknown as ExternalMcpTools, desktop);
  const running = mcp.call("mcp.workflow", workflowArgs, {
    principal: { kind: "session", projectId: project.id, sessionId: id, provider: "codex" },
    cwd: "/project",
    runtimeMode: "supervised",
    authorized: () => true,
    delegation: async () => undefined,
    onPlanProgress: (target) => engine.beginMcpExecuteProgress(id, target),
  });

  await approvalStarted;
  // Stale read-step progress is cleared while the write step waits for owner approval.
  await vi.waitFor(async () => {
    expect((await blockByCallId(store, id, "call-wf"))?.tool?.detail).toBeUndefined();
  });
  releaseApproval();

  const result = await running;
  expect(detailAtApproval).toBeUndefined();
  expect(result).toMatchObject({ untrusted: true });

  turns[0].finish();
  await engine.waitForRun(id, receipt.runId);
});
