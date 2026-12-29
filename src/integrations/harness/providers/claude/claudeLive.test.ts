import { processConstructions } from "../processConstruction.testSupport";
import { CLAUDE_WORKSPACE_GLOB } from "../../../../shared/model/sessionApprovalGrant";
import {
  nativeOutputFrame,
  captureNativeOutputEvent,
  getNativeOutputEventOrigin,
} from "../../core/nativeOutputDelivery.testSupport";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyHarnessEvent, applyHarnessEvents } from "../../core/apply";
import { newSession } from "../../../../features/sessions/model/session";
import {
  foldableWork,
  foldedBlocks,
  groupTurnItems,
  workSummaryLine,
} from "../../../../features/sessions/model/transcriptActivity";

const sent: string[] = [];
const spawned: string[][] = [];
let onLine: ((line: string) => void) | undefined;
let onExit: ((code?: number | null) => void) | undefined;
let onStderr: ((line: string) => void) | undefined;
const spawnChild = vi.fn(async (_id: string, _path: string, args: string[]) => {
  spawned.push(args);
});
const writeChild = vi.fn(async (_id: string, line: string) => {
  sent.push(line);
});
const killChild = vi.fn(async (): Promise<undefined> => undefined);
const readHarnessTaskOutput = vi.fn(async () => ({ text: "live output\n", truncated: false }));
const invokeProviderCommand = vi.fn(
  async (): Promise<Array<{ agentId: string; metadata: string; transcript: string }>> => [],
);

beforeEach(() => processConstructions.reset());
vi.mock("../../core/child", () =>
  processConstructions.mock({
    resolveClaudeBinary: async () => ({ path: "/fake/claude" }),
    spawnChild,
    killChild,
    unwatchChild: () => undefined,
    watchChild: (
      _id: string,
      line: (l: string) => void,
      exit: (code?: number | null) => void,
      stderr?: (line: string) => void,
    ) => {
      onLine = line;
      onExit = exit;
      onStderr = stderr;
    },
    writeChild,
    readHarnessTaskOutput,
    invokeProviderCommand,
    runProviderCommand: (backend: { command: string; args?: Record<string, unknown> }) =>
      (invokeProviderCommand as (command: string, args?: unknown) => Promise<unknown>)(
        backend.command,
        backend.args,
      ),
  }),
);

const {
  bindClaudeSession,
  cancelClaudeTurn,
  compactClaudeContext,
  configureClaudeBykitActive,
  configureClaudeBykitHook,
  respondClaudeApproval,
  respondClaudeQuestion,
  restoreClaudeTaskLists,
  sendClaudeTurn,
  replayClaudeSession,
  stopClaudeBackgroundWork,
  stopClaudeSession,
  __claudeTestReset,
  nextOutputPollDelay,
} = await import("./claude");
const { acceptAgentDefaults } =
  await import("../../../../features/settings/model/agentDefaultsStore");
const { claudeMemoryExcludes, configureClaudeSkills, resetClaudeSkillsForTest } =
  await import("./claudeSkills");
const { getReportedCommands } = await import("../../core/reportedCommands");
const { claudeWorkflowReferences, loadClaudeWorkflowArtifacts } =
  await import("./claudeWorkflowArtifacts");
// Imports `claude.ts`, so it has to be loaded after the child mock like the rest.
const { buildImportedSession } =
  await import("../../../../features/sessions/model/claudeSessionImport");
const { hydrateImportedClaudeWorkflows } =
  await import("../../../../features/sessions/model/claudeSessionImport");
import type { HarnessEvent } from "../../core/types";
import type { RuntimeMode, TurnIntent } from "../../../../features/sessions/model/session";

function parse() {
  return sent.map((line) => JSON.parse(line) as Record<string, unknown>);
}

function emit(rec: Record<string, unknown>) {
  onLine!(JSON.stringify(rec));
}

const waitFor = async (pred: () => boolean, label: string) => {
  for (let i = 0; i < 200; i++) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timed out waiting for ${label}; sent=${JSON.stringify(parse())}`);
};

async function startTurn(
  sessionId: string,
  options: {
    runtimeMode?: RuntimeMode;
    intent?: TurnIntent;
    providerAccountId?: string;
    modelSettings?: Record<string, string>;
    providerSessionId?: string;
    privateDelegateHistory?: boolean;
    privateDelegateReplay?: string;
    launchInstructions?: string;
    launchMemory?: string;
    beforePrompt?: () => Promise<void>;
    installedSkills?: { name: string; path: string }[];
  } = {},
) {
  const events: HarnessEvent[] = [];
  const sentAtStart = sent.length;
  const usersAtStart = parse().filter((message) => message.type === "user").length;
  const turn = sendClaudeTurn({
    sessionId,
    cwd: "/repo",
    model: "claude:claude-sonnet-5",
    modelSettings: options.modelSettings ?? {},
    runtimeMode: options.runtimeMode ?? "supervised",
    intent: options.intent,
    providerAccountId: options.providerAccountId,
    privateDelegateHistory: options.privateDelegateHistory,
    privateDelegateReplay: options.privateDelegateReplay,
    launchInstructions: options.launchInstructions,
    launchMemory: options.launchMemory,
    beforePrompt: options.beforePrompt,
    installedSkills: options.installedSkills,
    text: "explore the codebase",
    attachments: [],
    onEvent: (event) => {
      captureNativeOutputEvent(sessionId, event);
      events.push(event);
    },
  });

  await waitFor(
    () =>
      parse()
        .slice(sentAtStart)
        .some((m) => {
          const request = m.request as Record<string, unknown> | undefined;
          return request?.subtype === "initialize";
        }),
    "initialize",
  );
  const initialize = parse()
    .slice(sentAtStart)
    .find(
      (message) =>
        (message.request as Record<string, unknown> | undefined)?.subtype === "initialize",
    )!;
  emit({ type: "system", subtype: "init", session_id: options.providerSessionId ?? "sess_1" });
  emit({
    type: "control_response",
    response: { subtype: "success", request_id: initialize.request_id },
  });
  await waitFor(
    () => parse().filter((message) => message.type === "user").length > usersAtStart,
    "user prompt",
  );
  return { events, turn };
}

/** What Claude streams when a finished task wakes it for another turn. */
function emitFollowUpTurn(text: string) {
  emit({ type: "system", subtype: "init", session_id: "sess_1" });
  emit({
    type: "stream_event",
    session_id: "sess_1",
    event: {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text },
    },
  });
  emit({
    type: "assistant",
    session_id: "sess_1",
    message: { content: [{ type: "text", text }] },
  });
  emit({ type: "result", subtype: "success", session_id: "sess_1" });
}

/** A subagent Claude ran inline: its report comes back on the parent's stream. */
function emitInlineSubagent(taskId = "t1") {
  emit({
    type: "assistant",
    session_id: "sess_1",
    message: {
      content: [
        {
          type: "tool_use",
          id: "toolu_agent",
          name: "Task",
          input: {
            description: "Explore the auth module",
            subagent_type: "explore",
          },
        },
      ],
    },
  });
  emit({
    type: "system",
    subtype: "task_started",
    task_id: taskId,
    tool_use_id: "toolu_agent",
    description: "Explore the auth module",
    task_type: "local_agent",
  });
  emit({
    type: "user",
    session_id: "sess_1",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_agent",
          content: "Auth lives in src/auth.",
        },
      ],
    },
  });
}

function emitBackgroundBashStart(taskId = "b1") {
  emit({
    type: "assistant",
    session_id: "sess_1",
    message: {
      content: [
        {
          type: "tool_use",
          id: "toolu_bash",
          name: "Bash",
          input: { command: "sleep 30 && echo done", run_in_background: true },
        },
      ],
    },
  });
  emit({
    type: "system",
    subtype: "background_tasks_changed",
    tasks: [
      {
        task_id: taskId,
        task_type: "local_bash",
        description: "Wait 30 seconds then print done",
      },
    ],
  });
  emit({
    type: "system",
    subtype: "task_started",
    task_id: taskId,
    tool_use_id: "toolu_bash",
    description: "Wait 30 seconds then print done",
    task_type: "local_bash",
  });
  emit({
    type: "user",
    session_id: "sess_1",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_bash",
          content: `Command running in background with ID: ${taskId}`,
        },
      ],
    },
  });
}

/** Claude's reply after starting background work, and the result that ends its query. */
function emitWaitingReply() {
  emit({
    type: "stream_event",
    session_id: "sess_1",
    event: {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "waiting" },
    },
  });
  emit({
    type: "assistant",
    session_id: "sess_1",
    message: { content: [{ type: "text", text: "waiting" }] },
  });
  emit({ type: "result", subtype: "success", session_id: "sess_1" });
}

/** Claude starts a background command and yields while it runs. */
function emitBackgroundBash(taskId = "b1") {
  emitBackgroundBashStart(taskId);
  emitWaitingReply();
}

function emitBashFinished(taskId = "b1") {
  emit({ type: "system", subtype: "background_tasks_changed", tasks: [] });
  emit({
    type: "system",
    subtype: "task_updated",
    task_id: taskId,
    patch: { status: "completed" },
  });
  emit({
    type: "system",
    subtype: "task_notification",
    task_id: taskId,
    tool_use_id: "toolu_bash",
    status: "completed",
    summary: 'Background command "sleep 30 && echo done" completed (exit code 0)',
  });
}

function backgroundUpdates(events: HarnessEvent[]): string[][] {
  return events.flatMap((event) => (event.type === "background.updated" ? [event.tasks] : []));
}

beforeEach(() => {
  sent.length = 0;
  spawned.length = 0;
  onLine = undefined;
  onExit = undefined;
  onStderr = undefined;
  spawnChild.mockClear();
  writeChild.mockClear();
  __claudeTestReset();
});

afterEach(async () => {
  await stopClaudeSession("s1");
  __claudeTestReset();
});

it("delivers bycoda guidance through Claude's system prompt on startup", async () => {
  const hint = "Trusted bycoda test instructions.";
  const { turn } = await startTurn("s1", { launchInstructions: hint });
  const args = spawned[0];
  expect(args[args.indexOf("--append-system-prompt") + 1]).toBe(hint);
  expect(parse().find((entry) => entry.type === "user")?.message).toMatchObject({
    content: [{ type: "text", text: "explore the codebase" }],
  });
  emit({ type: "result", subtype: "success", session_id: "sess_1" });
  await turn;
});

it("rebinds a retained conversation when owner guidance changes", async () => {
  const first = await startTurn("s1", { launchInstructions: "First owner instruction." });
  emit({ type: "result", subtype: "success", session_id: "sess_1" });
  await first.turn;
  const next = await startTurn("s1", { launchInstructions: "Updated owner instruction." });
  expect(spawned).toHaveLength(2);
  expect(spawned[1]).toContain("--resume");
  expect(spawned[1][spawned[1].indexOf("--append-system-prompt") + 1]).toBe(
    "Updated owner instruction.",
  );
  expect(
    parse()
      .filter((entry) => entry.type === "user")
      .at(-1)?.message,
  ).toMatchObject({
    content: [{ type: "text", text: "explore the codebase" }],
  });
  emit({ type: "result", subtype: "success", session_id: "sess_1" });
  await next.turn;
});

it("automatically allows a verified Hub read and keeps approval for an unresolved write", async () => {
  const { turn, events } = await startTurn("s1");
  const request = (requestId: string, id: string) =>
    emit({
      type: "control_request",
      request_id: requestId,
      request: {
        subtype: "can_use_tool",
        tool_name: "mcp__bycoda-conversation__conversation_tools_call",
        input: { id, input: {} },
      },
    });
  invokeProviderCommand.mockResolvedValueOnce("read" as never);
  request("hub-read", "conversation:notes.list");
  await waitFor(
    () =>
      parse().some(
        (entry) =>
          (entry.response as { request_id?: string } | undefined)?.request_id === "hub-read",
      ),
    "read permission response",
  );
  expect(parse()).toContainEqual(
    expect.objectContaining({
      response: expect.objectContaining({
        request_id: "hub-read",
        response: expect.objectContaining({ behavior: "allow" }),
      }),
    }),
  );
  expect(events.some((event) => event.type === "approval.requested")).toBe(false);
  request("hub-write", "conversation:notes.create");
  await waitFor(
    () => events.some((event) => event.type === "approval.requested"),
    "write approval",
  );
  const approval = events.find((event) => event.type === "approval.requested")!;
  respondClaudeApproval("s1", approval.requestId, "deny", approval.occurrenceId);
  emit({ type: "result", subtype: "success", session_id: "sess_1" });
  await turn;
});

it.each([
  ["supervised", false],
  ["auto", true],
] as const)(
  "leaves a Host-gated MCP call to the Host's one prompt in %s mode",
  async (runtimeMode, prompts) => {
    const { turn, events } = await startTurn("s1", { runtimeMode });
    invokeProviderCommand.mockResolvedValueOnce("host" as never);
    emit({
      type: "control_request",
      request_id: "wired",
      request: { subtype: "can_use_tool", tool_name: "mcp__docs__update", input: {} },
    });
    // In auto mode Claude's reviewer asked for a person, so its own prompt stays.
    const answered = () =>
      parse().some(
        (entry) => (entry.response as { request_id?: string } | undefined)?.request_id === "wired",
      );
    await waitFor(
      () => answered() || events.some((event) => event.type === "approval.requested"),
      "wired call decision",
    );
    expect(invokeProviderCommand).toHaveBeenCalledWith("harness_hub_tool_scope", {
      sessionId: "s1",
      toolName: "mcp__docs__update",
    });
    expect(events.some((event) => event.type === "approval.requested")).toBe(prompts);
    if (prompts) {
      const approval = events.find((event) => event.type === "approval.requested")!;
      respondClaudeApproval("s1", approval.requestId, "deny", approval.occurrenceId);
    } else
      expect(parse()).toContainEqual(
        expect.objectContaining({
          response: expect.objectContaining({
            request_id: "wired",
            response: expect.objectContaining({ behavior: "allow" }),
          }),
        }),
      );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  },
);

it("lets a planning advisor message its parent through the exact Hub action", async () => {
  const { turn } = await startTurn("s1", { intent: "plan" });
  const decisions = [
    ["parent-message", "conversation:agents.send", "parent", "allow"],
    ["other-recipient", "conversation:agents.send", "other", "deny"],
    ["other-write", "conversation:notes.create", "parent", "deny"],
  ];
  for (const [requestId, id, runId] of decisions) {
    emit({
      type: "control_request",
      request_id: requestId,
      request: {
        subtype: "can_use_tool",
        tool_name: "mcp__bycoda-conversation__conversation_tools_call",
        input: { id, input: { runId, requestId: "fixture", message: "Question" } },
      },
    });
  }
  try {
    for (const [requestId, , , behavior] of decisions) {
      await waitFor(
        () =>
          parse().some(
            (entry) =>
              (entry.response as { request_id?: string } | undefined)?.request_id === requestId,
          ),
        "planning permission response",
      );
      expect(parse()).toContainEqual(
        expect.objectContaining({
          response: expect.objectContaining({
            request_id: requestId,
            response: expect.objectContaining({ behavior }),
          }),
        }),
      );
    }
  } finally {
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  }
});

describe("Claude private delegated history", () => {
  it("replays Bycoda context only on the first turn of each fresh private process", async () => {
    const history = 'User: inspect the cache\nAssistant: found a "stale" entry';
    bindClaudeSession("s1", "old-provider-session", "/repo");
    const first = await startTurn("s1", {
      privateDelegateHistory: true,
      privateDelegateReplay: history,
    });
    expect(spawned[0]).toContain("--no-session-persistence");
    expect(spawned[0]).not.toContain("--resume");
    expect(spawned[0]).not.toContain("--strict-mcp-config");
    expect(spawned[0]).toEqual(expect.arrayContaining(["--permission-mode"]));
    expect(parse().find((entry) => entry.type === "user")?.message).toMatchObject({
      content: [
        { type: "text", text: expect.stringContaining(JSON.stringify(history)) },
        { type: "text", text: "explore the codebase" },
      ],
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;
    expect(first.events.some((event) => event.type === "session.providerBound")).toBe(false);

    const warmTurn = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "supervised",
      privateDelegateHistory: true,
      privateDelegateReplay: history,
      text: "continue in the same process",
      attachments: [],
      onEvent: () => undefined,
    });
    await waitFor(() => parse().filter((entry) => entry.type === "user").length === 2, "warm user");
    expect(spawned).toHaveLength(1);
    expect(parse().findLast((entry) => entry.type === "user")?.message).toMatchObject({
      content: [{ type: "text", text: "continue in the same process" }],
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await warmTurn;

    await stopClaudeSession("s1");
    const restarted = await startTurn("s1", {
      providerSessionId: "new-private-session",
      privateDelegateHistory: true,
      privateDelegateReplay: history,
    });
    expect(spawned[1]).toContain("--no-session-persistence");
    expect(spawned[1]).not.toContain("--resume");
    expect(parse().findLast((entry) => entry.type === "user")?.message).toMatchObject({
      content: [
        { type: "text", text: expect.stringContaining(JSON.stringify(history)) },
        { type: "text", text: "explore the codebase" },
      ],
    });
    emit({ type: "result", subtype: "success", session_id: "new-private-session" });
    await restarted.turn;
    expect(restarted.events.some((event) => event.type === "session.providerBound")).toBe(false);

    await stopClaudeSession("s1");
    const persistent = await startTurn("s1", { providerSessionId: "new-persistent-session" });
    expect(spawned[2]).not.toContain("--no-session-persistence");
    expect(spawned[2]).not.toContain("--resume");
    expect(persistent.events).toContainEqual({
      type: "session.providerBound",
      providerSessionId: "new-persistent-session",
    });
    emit({ type: "result", subtype: "success", session_id: "new-persistent-session" });
    await persistent.turn;
  });
});

describe("claude streamed tool inputs", () => {
  it("keeps A's callback and supervised approval policy while full-access B is queued and cancelled", async () => {
    const a = await startTurn("s1");
    const physical = processConstructions.created.at(-1)!;
    const bEvents: HarnessEvent[] = [];
    const bOperation = Object.freeze({});
    let selected!: () => void;
    const selection = new Promise<void>((resolve) => {
      selected = resolve;
    });
    const b = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "full-access",
      text: "never B",
      attachments: [],
      operationContext: Object.freeze({ operation: bOperation }),
      onOriginalProcess: () => selected(),
      onEvent: (event) => bEvents.push(event),
    });
    const outcome = b.catch((error: unknown) => error);
    await selection;
    emit({
      type: "control_request",
      request_id: "queued-policy-permission",
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        tool_use_id: "queued-policy-tool",
        input: { command: "git status" },
      },
    });
    await waitFor(
      () =>
        [...a.events, ...bEvents].some((event) => event.type === "approval.requested") ||
        parse().some(
          (message) =>
            (message.response as Record<string, unknown>)?.request_id ===
            "queued-policy-permission",
        ),
      "active A permission policy",
    );
    const asked = a.events.find(
      (event): event is Extract<HarnessEvent, { type: "approval.requested" }> =>
        event.type === "approval.requested",
    );
    expect(asked).toBeDefined();
    expect(bEvents).toEqual([]);
    expect(
      parse().some(
        (message) =>
          (message.response as Record<string, unknown>)?.request_id === "queued-policy-permission",
      ),
    ).toBe(false);
    respondClaudeApproval("s1", asked!.requestId, "deny", asked!.occurrenceId);
    await waitFor(
      () =>
        parse().some(
          (message) =>
            (message.response as Record<string, unknown>)?.request_id ===
            "queued-policy-permission",
        ),
      "original A permission reply",
    );
    await cancelClaudeTurn(
      "s1",
      Object.freeze({ operation: bOperation, originalProcesses: Object.freeze([physical]) }),
    );
    emitFollowUpTurn("still original A");
    await a.turn;
    expect(String(await outcome)).toContain("cancelled");
    expect(a.events).toContainEqual(
      expect.objectContaining({ type: "message.delta", text: "still original A" }),
    );
    expect(bEvents).toEqual([]);
    const cEvents: HarnessEvent[] = [];
    const c = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "supervised",
      text: "fresh C",
      attachments: [],
      onEvent: (event) => cEvents.push(event),
    });
    await waitFor(
      () => parse().filter((message) => message.type === "user").length === 2,
      "fresh C prompt",
    );
    emitFollowUpTurn("fresh C output");
    await c;
    expect(cEvents).toContainEqual(
      expect.objectContaining({ type: "message.delta", text: "fresh C output" }),
    );
    expect(processConstructions.created.filter((handle) => handle.sessionId === "s1")).toEqual([
      physical,
    ]);
  });

  it.each(["interrupt", "stop_task"])(
    "keeps a turn observable and retryable when Stop cannot deliver %s",
    async (request) => {
      const { turn, events } = await startTurn("s1");
      if (request === "stop_task") emitBackgroundBash("failed-stop-task");
      let settled = false;
      void turn.then(() => {
        settled = true;
      });
      writeChild.mockRejectedValueOnce(new Error("pipe unavailable"));
      await expect(cancelClaudeTurn("s1")).rejects.toThrow("pipe unavailable");
      expect(settled).toBe(false);
      expect(events.some((event) => event.type === "message.completed")).toBe(false);
      emit({
        type: "stream_event",
        session_id: "sess_1",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "still working" },
        },
      });
      expect(events.some((event) => event.type === "message.delta")).toBe(true);
      await cancelClaudeTurn("s1");
      await turn;
      expect(settled).toBe(true);
    },
  );
  it("holds the next prompt until the stopped query's result drains", async () => {
    const first = await startTurn("s1");
    await cancelClaudeTurn("s1");
    await first.turn;
    const users = () => parse().filter((message) => message.type === "user").length;
    const before = users();
    const send = () =>
      sendClaudeTurn({
        sessionId: "s1",
        cwd: "/repo",
        model: "claude:claude-sonnet-5",
        modelSettings: {},
        runtimeMode: "supervised",
        text: "next",
        attachments: [],
        onEvent: () => undefined,
      });
    await expect(send()).rejects.toThrow("still settling");
    expect(users()).toBe(before);
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    const next = send();
    await waitFor(() => users() === before + 1, "next admitted prompt");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await next;
  });
  it("launches the selected advisor and rebinds when it is disabled", async () => {
    const first = await startTurn("advisor-session", {
      modelSettings: { advisor: "opus", subagentModel: "haiku", subagentPolicy: "force" },
    });
    expect(spawned[0]).toContain("--advisor");
    expect(spawned[0][spawned[0].indexOf("--advisor") + 1]).toBe("opus");
    expect(JSON.parse(spawned[0][spawned[0].indexOf("--settings") + 1]).env).toMatchObject({
      CLAUDE_CODE_SUBAGENT_MODEL: "haiku",
      CLAUDE_CODE_SUBAGENT_MODEL_FORCE: "1",
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;
    sent.length = 0;
    const second = await startTurn("advisor-session", { modelSettings: { advisor: "off" } });
    expect(spawned).toHaveLength(2);
    const args = spawned[1];
    expect(
      JSON.parse(args[args.indexOf("--settings") + 1]).env.CLAUDE_CODE_DISABLE_ADVISOR_TOOL,
    ).toBe("1");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await second.turn;
  });
  it("replaces an empty Shell row with the complete assistant tool input", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "stream_event",
      session_id: "sess_1",
      event: {
        type: "content_block_start",
        index: 0,
        content_block: {
          type: "tool_use",
          id: "toolu_shell",
          name: "Bash",
          input: {},
        },
      },
    });
    emit({
      type: "stream_event",
      session_id: "sess_1",
      event: {
        type: "content_block_delta",
        index: 0,
        delta: {
          type: "input_json_delta",
          partial_json: '{"command":"git status',
        },
      },
    });
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_shell",
            name: "Bash",
            input: {
              command: "git status --short",
              description: "Check changes",
            },
          },
        ],
      },
    });
    emit({
      type: "user",
      session_id: "sess_1",
      message: {
        content: [{ type: "tool_result", tool_use_id: "toolu_shell", content: "clean" }],
      },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool.updated",
        callId: "toolu_shell",
        title: "git status --short",
        status: "pending",
      }),
    );
    const session = applyHarnessEvents(newSession("claude", "/repo"), events);
    const tool = session.blocks.find((block) => block.tool?.callId === "toolu_shell");
    expect(tool?.text).toBe("git status --short");
    expect(tool?.tool?.status).toBe("completed");
  });

  it("settles a server-side advisor call from its assistant result block", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "stream_event",
      session_id: "sess_1",
      event: {
        type: "content_block_start",
        index: 0,
        content_block: { type: "server_tool_use", id: "srvtoolu_adv", name: "advisor", input: {} },
      },
    });
    const pending = applyHarnessEvents(newSession("claude", "/repo"), events);
    const open = pending.blocks.find((block) => block.tool?.callId === "srvtoolu_adv");
    expect(open?.tool?.kind).toBe("advisor");
    expect(open?.streaming).toBe(true);
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          { type: "server_tool_use", id: "srvtoolu_adv", name: "advisor", input: {} },
          {
            type: "advisor_tool_result",
            tool_use_id: "srvtoolu_adv",
            content: { type: "advisor_result", text: "Looks fine" },
          },
        ],
      },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    const session = applyHarnessEvents(newSession("claude", "/repo"), events);
    const tool = session.blocks.find((block) => block.tool?.callId === "srvtoolu_adv");
    expect(tool?.tool?.status).toBe("completed");
    expect(tool?.streaming).toBeFalsy();
  });

  const streamEvent = (event: Record<string, unknown>) =>
    emit({ type: "stream_event", session_id: "sess_1", event });
  const advisorBlock = (events: HarnessEvent[], id: string) =>
    applyHarnessEvents(newSession("claude", "/repo"), events).blocks.find(
      (block) => block.tool?.callId === id,
    );
  /** One message calls the advisor and a client tool, so the API defers the advisor. */
  function deferAdvisor(id: string) {
    streamEvent({ type: "message_start", message: { id: "msg_1" } });
    streamEvent({
      type: "content_block_start",
      index: 0,
      content_block: { type: "server_tool_use", id, name: "advisor", input: {} },
    });
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          { type: "server_tool_use", id, name: "advisor", input: {} },
          { type: "tool_use", id: "toolu_ls", name: "Bash", input: { command: "ls" } },
        ],
        stop_reason: "tool_use",
      },
    });
    emit({
      type: "user",
      session_id: "sess_1",
      message: { content: [{ type: "tool_result", tool_use_id: "toolu_ls", content: "a" }] },
    });
    streamEvent({ type: "message_start", message: { id: "msg_2" } });
  }

  it("keeps a deferred advisor call open for the answer that starts the next message", async () => {
    const { events, turn } = await startTurn("s1");
    deferAdvisor("srvtoolu_late");
    expect(advisorBlock(events, "srvtoolu_late")).toMatchObject({
      streaming: true,
      tool: { status: "pending" },
    });
    streamEvent({
      type: "content_block_start",
      index: 0,
      content_block: {
        type: "advisor_tool_result",
        tool_use_id: "srvtoolu_late",
        content: { type: "advisor_result", text: "Check the order" },
      },
    });
    streamEvent({
      type: "content_block_start",
      index: 1,
      content_block: { type: "text", text: "" },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    expect(advisorBlock(events, "srvtoolu_late")?.tool).toMatchObject({
      status: "completed",
      detail: "Check the order",
    });
    expect(events).not.toContainEqual(expect.objectContaining({ status: "interrupted" }));
  });

  it("closes a deferred advisor call once the next message starts without its answer", async () => {
    const { events, turn } = await startTurn("s1");
    deferAdvisor("srvtoolu_lost");
    streamEvent({
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    });
    const closed = advisorBlock(events, "srvtoolu_lost");
    expect(closed?.tool?.status).toBe("interrupted");
    expect(closed?.streaming).toBeFalsy();
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });

  it.each([
    ["interrupted", { subtype: "error_during_execution", terminal_reason: "aborted_streaming" }],
    ["failed", { subtype: "error_during_execution", is_error: true, errors: ["Overloaded"] }],
  ])("never marks an advisor call unanswered when its turn was %s", async (_name, result) => {
    const { events, turn } = await startTurn("s1");
    streamEvent({
      type: "content_block_start",
      index: 0,
      content_block: { type: "server_tool_use", id: "srvtoolu_cut", name: "advisor", input: {} },
    });
    emit({ type: "result", session_id: "sess_1", ...result });
    await turn.catch(() => undefined);
    expect(events).not.toContainEqual(
      expect.objectContaining({ callId: "srvtoolu_cut", status: "interrupted" }),
    );
  });

  it("closes an advisor call still open when the turn ends", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "stream_event",
      session_id: "sess_1",
      event: {
        type: "content_block_start",
        index: 0,
        content_block: { type: "server_tool_use", id: "srvtoolu_end", name: "advisor", input: {} },
      },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    const session = applyHarnessEvents(newSession("claude", "/repo"), events);
    const tool = session.blocks.find((block) => block.tool?.callId === "srvtoolu_end");
    expect(tool?.tool?.status).toBe("interrupted");
  });
});

describe("claude task tools", () => {
  function emitTaskTool(
    id: string,
    name: string,
    input: Record<string, unknown>,
    result: string,
    providerSessionId = "sess_1",
  ) {
    emit({
      type: "assistant",
      session_id: providerSessionId,
      message: { content: [{ type: "tool_use", id, name, input }] },
    });
    emit({
      type: "user",
      session_id: providerSessionId,
      message: {
        content: [{ type: "tool_result", tool_use_id: id, content: result }],
      },
    });
  }

  it("builds the task list from TaskCreate and TaskUpdate, not subagent rows", async () => {
    const { events, turn } = await startTurn("s1");
    emitTaskTool(
      "toolu_c1",
      "TaskCreate",
      { subject: "Write tests", description: "Cover the parser" },
      "Task #1 created successfully: Write tests",
    );
    emitTaskTool(
      "toolu_c2",
      "TaskCreate",
      { subject: "Ship it", description: "Open the PR" },
      "Task #2 created successfully: Ship it",
    );
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "1", status: "in_progress" },
      "Updated task #1 status",
    );
    emitTaskTool(
      "toolu_u2",
      "TaskUpdate",
      { taskId: "1", status: "completed" },
      "Updated task #1 status",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    const session = applyHarnessEvents(newSession("claude", "/repo"), events);
    const lists = session.blocks.filter((block) => block.role === "tasks");
    expect(lists).toHaveLength(1);
    expect(lists[0].taskList?.items).toEqual([
      { id: "1", text: "Write tests", status: "completed" },
      { id: "2", text: "Ship it", status: "pending" },
    ]);
    expect(
      session.blocks.some((block) => block.tool?.kind === "agent" || block.agent !== undefined),
    ).toBe(false);
  });

  it("keeps earlier tasks updatable after a restart resumes the conversation", async () => {
    const first = await startTurn("s1");
    emitTaskTool(
      "toolu_c1",
      "TaskCreate",
      { subject: "Write tests", description: "Cover the parser" },
      "Task #1 created successfully: Write tests",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;

    const events: HarnessEvent[] = [...first.events];
    const userCount = parse().filter((message) => message.type === "user").length;
    const second = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:opus-5",
      modelSettings: {},
      runtimeMode: "supervised",
      text: "finish it",
      attachments: [],
      onEvent: (event) => events.push(event),
    });
    await waitFor(() => spawned.length === 2, "replacement Claude process");
    expect(spawned[1]).toEqual(expect.arrayContaining(["--resume", "sess_1"]));
    emit({ type: "system", subtype: "init", session_id: "sess_1" });
    await waitFor(
      () => parse().filter((message) => message.type === "user").length > userCount,
      "follow-up prompt",
    );
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "1", status: "completed" },
      "Updated task #1 status",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await second;

    const session = applyHarnessEvents(newSession("claude", "/repo"), events);
    const lists = session.blocks.filter((block) => block.role === "tasks");
    expect(lists.at(-1)?.taskList?.items).toEqual([
      { id: "1", text: "Write tests", status: "completed" },
    ]);
  });

  /** A later turn that must launch a new Claude process. */
  async function restartedTurn(
    events: HarnessEvent[],
    options: {
      intent?: TurnIntent;
      providerAccountId?: string;
      providerSessionId?: string;
    } = {},
  ) {
    const spawnCount = spawned.length;
    const initializeCount = parse().filter(
      (message) =>
        (message.request as Record<string, unknown> | undefined)?.subtype === "initialize",
    ).length;
    const userCount = parse().filter((message) => message.type === "user").length;
    const turn = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "supervised",
      intent: options.intent,
      providerAccountId: options.providerAccountId,
      text: "finish it",
      attachments: [],
      onEvent: (event) => events.push(event),
    });
    await waitFor(
      () =>
        spawned.length === spawnCount + 1 &&
        parse().filter(
          (message) =>
            (message.request as Record<string, unknown> | undefined)?.subtype === "initialize",
        ).length > initializeCount,
      "replacement Claude process initialization",
    );
    emit({
      type: "system",
      subtype: "init",
      session_id: options.providerSessionId ?? "sess_1",
    });
    await waitFor(
      () => parse().filter((message) => message.type === "user").length > userCount,
      "follow-up prompt",
    );
    return { turn };
  }

  function lastTaskItems(events: HarnessEvent[]) {
    const session = applyHarnessEvents(newSession("claude", "/repo"), events);
    return session.blocks.filter((block) => block.role === "tasks").at(-1)?.taskList?.items;
  }

  it("shows a TaskUpdate subject rename in the panel", async () => {
    const { events, turn } = await startTurn("s1");
    emitTaskTool(
      "toolu_c1",
      "TaskCreate",
      { subject: "Write tests", description: "Cover the parser" },
      "Task #1 created successfully: Write tests",
    );
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "1", subject: "Write parser tests", status: "in_progress" },
      "Updated task #1 subject, status",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    expect(lastTaskItems(events)).toEqual([
      { id: "1", text: "Write parser tests", status: "in_progress" },
    ]);
  });

  it("keeps earlier tasks across a plan to build restart", async () => {
    const first = await startTurn("s1", { intent: "plan" });
    emitTaskTool(
      "toolu_c1",
      "TaskCreate",
      { subject: "Write tests" },
      "Task #1 created successfully: Write tests",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;

    const events: HarnessEvent[] = [...first.events];
    const { turn: second } = await restartedTurn(events, { intent: "build" });
    expect(spawned[1]).toEqual(expect.arrayContaining(["--resume", "sess_1"]));
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "1", status: "completed" },
      "Updated task #1 status",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await second;

    expect(lastTaskItems(events)).toEqual([{ id: "1", text: "Write tests", status: "completed" }]);
  });

  it("keeps earlier tasks after the Claude child exits", async () => {
    const first = await startTurn("s1");
    emitTaskTool(
      "toolu_c1",
      "TaskCreate",
      { subject: "Write tests" },
      "Task #1 created successfully: Write tests",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;
    onExit!(1);

    const events: HarnessEvent[] = [...first.events];
    const { turn: second } = await restartedTurn(events);
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "1", status: "completed" },
      "Updated task #1 status",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await second;

    expect(lastTaskItems(events)).toEqual([{ id: "1", text: "Write tests", status: "completed" }]);
  });

  it("rehydrates tasks from the persisted panel after an app restart", async () => {
    const first = await startTurn("s1");
    emitTaskTool(
      "toolu_c1",
      "TaskCreate",
      { subject: "Write tests" },
      "Task #1 created successfully: Write tests",
    );
    emitTaskTool(
      "toolu_c2",
      "TaskCreate",
      { subject: "Ship it" },
      "Task #2 created successfully: Ship it",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;
    const restored = first.events.reduce(applyHarnessEvent, newSession("claude", "/repo"));

    // App restart: all module state is gone; only the saved transcript remains.
    await stopClaudeSession("s1");
    __claudeTestReset();
    bindClaudeSession("s1", "sess_1", "/repo");
    restoreClaudeTaskLists(
      "s1",
      restored.blocks.flatMap((block) => (block.taskList ? [block.taskList] : [])),
    );

    const events: HarnessEvent[] = [...first.events];
    const { turn: second } = await restartedTurn(events);
    expect(spawned.at(-1)).toEqual(expect.arrayContaining(["--resume", "sess_1"]));
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "1", status: "completed" },
      "Updated task #1 status",
    );
    emitTaskTool(
      "toolu_c3",
      "TaskCreate",
      { subject: "Tag release" },
      "Task #3 created successfully: Tag release",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await second;

    expect(lastTaskItems(events)).toEqual([
      { id: "1", text: "Write tests", status: "completed" },
      { id: "2", text: "Ship it", status: "pending" },
      { id: "3", text: "Tag release", status: "pending" },
    ]);
  });

  /** Conversation A: tasks #1 and #2 in sess_1, reduced like the saved transcript. */
  async function conversationWithTasks() {
    const first = await startTurn("s1");
    emitTaskTool(
      "toolu_c1",
      "TaskCreate",
      { subject: "Write tests" },
      "Task #1 created successfully: Write tests",
    );
    emitTaskTool(
      "toolu_c2",
      "TaskCreate",
      { subject: "Ship it" },
      "Task #2 created successfully: Ship it",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;
    return first.events.reduce(applyHarnessEvent, newSession("claude", "/repo"));
  }

  /** Conversation B updates A's #1, then creates its own #1. */
  function emitConversationB() {
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "1", status: "completed" },
      "Updated task #1 status",
      "sess_2",
    );
    emitTaskTool(
      "toolu_c3",
      "TaskCreate",
      { subject: "Fresh task" },
      "Task #1 created successfully: Fresh task",
      "sess_2",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_2" });
  }

  it("rehydrates the bound conversation's panel past a later conversation's panel", async () => {
    const restored = await conversationWithTasks();
    const lists = [
      ...restored.blocks.flatMap((block) => (block.taskList ? [block.taskList] : [])),
      {
        key: "claude-tasks",
        providerSessionId: "sess_2",
        items: [{ id: "1", text: "Other conversation", status: "pending" as const }],
      },
    ];

    await stopClaudeSession("s1");
    __claudeTestReset();
    bindClaudeSession("s1", "sess_1", "/repo");
    restoreClaudeTaskLists("s1", lists);

    const events: HarnessEvent[] = [];
    const { turn } = await restartedTurn(events);
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "2", status: "completed" },
      "Updated task #2 status",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    expect(lastTaskItems(events)).toEqual([
      { id: "1", text: "Write tests", status: "pending" },
      { id: "2", text: "Ship it", status: "completed" },
    ]);
  });

  it("does not carry tasks to another conversation bound to the same thread", async () => {
    const restored = await conversationWithTasks();
    expect(
      restored.blocks.find((block) => block.role === "tasks")?.taskList?.providerSessionId,
    ).toBe("sess_1");

    await stopClaudeSession("s1");
    bindClaudeSession("s1", "sess_2", "/repo");
    restoreClaudeTaskLists(
      "s1",
      restored.blocks.flatMap((block) => (block.taskList ? [block.taskList] : [])),
    );

    const events: HarnessEvent[] = [];
    const { turn } = await restartedTurn(events, { providerSessionId: "sess_2" });
    expect(spawned.at(-1)).toEqual(expect.arrayContaining(["--resume", "sess_2"]));
    emitConversationB();
    await turn;

    const updates = events.filter((event) => event.type === "tasks.updated");
    expect(updates).toEqual([
      expect.objectContaining({
        providerSessionId: "sess_2",
        items: [{ id: "1", text: "Fresh task", status: "pending" }],
      }),
    ]);
  });

  it("starts a clean task map when Claude reports a different conversation", async () => {
    await conversationWithTasks();

    const events: HarnessEvent[] = [];
    const turn = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "supervised",
      text: "keep going",
      attachments: [],
      onEvent: (event) => events.push(event),
    });
    await waitFor(
      () => parse().filter((message) => message.type === "user").length > 1,
      "follow-up prompt",
    );
    emitConversationB();
    await turn;

    expect(events.filter((event) => event.type === "tasks.updated").at(-1)).toEqual(
      expect.objectContaining({
        providerSessionId: "sess_2",
        items: [{ id: "1", text: "Fresh task", status: "pending" }],
      }),
    );
  });

  it("drops the task map when the conversation cannot resume", async () => {
    const first = await startTurn("s1", { providerAccountId: "work" });
    emitTaskTool(
      "toolu_c1",
      "TaskCreate",
      { subject: "Write tests" },
      "Task #1 created successfully: Write tests",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;

    const events: HarnessEvent[] = [];
    const { turn: second } = await restartedTurn(events, { providerAccountId: "home" });
    expect(spawned.at(-1)).not.toContain("--resume");
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "1", status: "completed" },
      "Updated task #1 status",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await second;

    expect(events.some((event) => event.type === "tasks.updated")).toBe(false);
  });
});

describe("claude assistant message boundaries", () => {
  it("keeps a follow-up paragraph separate and does not replay its snapshot", async () => {
    const { events, turn } = await startTurn("s1");
    const progress = "- update the notes and commit";
    const update =
      "Connect returned an empty file for one image on one post. The catch-up skips it and carries on, and I'll include it in the final tally.";
    for (const text of [progress, update]) {
      emit({
        type: "stream_event",
        session_id: "sess_1",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text },
        },
      });
      emit({
        type: "assistant",
        session_id: "sess_1",
        message: { content: [{ type: "text", text }] },
      });
    }
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    const session = applyHarnessEvents(newSession("claude", "/repo"), events);
    expect(session.blocks.map((block) => block.text)).toEqual([progress, update]);
    expect(events.filter((event) => event.type === "message.delta")).toEqual([
      { type: "message.delta", text: progress },
      { type: "message.delta", text: update },
    ]);
  });
});

describe("claude model switching", () => {
  it("restarts a named account with the new model while resuming the provider conversation", async () => {
    const first = await startTurn("s1", {
      providerAccountId: "account-work",
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;

    const userCount = parse().filter((message) => message.type === "user").length;
    const second = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:opus-5",
      modelSettings: {},
      runtimeMode: "supervised",
      providerAccountId: "account-work",
      text: "what did I ask before?",
      attachments: [],
      onEvent: () => undefined,
    });

    await waitFor(() => spawned.length === 2, "replacement Claude process");
    expect(spawned[1]).toEqual(
      expect.arrayContaining(["--model", "claude-opus-5", "--resume", "sess_1"]),
    );
    expect(spawned[1]).not.toContain("--session-id");

    emit({ type: "system", subtype: "init", session_id: "sess_1" });
    await waitFor(
      () => parse().filter((message) => message.type === "user").length > userCount,
      "follow-up prompt",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await second;
  });
});

describe("claude startup failures", () => {
  it("rejects a typed OAuth failure even when the CLI follows it with a success result", async () => {
    const { events, turn } = await startTurn("s1");
    const failed = expect(turn).rejects.toThrow("OAuth session expired");
    emit({
      type: "assistant",
      error: "authentication_failed",
      message: {
        content: [
          {
            type: "text",
            text: "Failed to authenticate: OAuth session expired and could not be refreshed",
          },
        ],
      },
    });
    emit({ type: "result", subtype: "success" });
    await failed;
    expect(events).toContainEqual({
      type: "session.error",
      message: "Failed to authenticate: OAuth session expired and could not be refreshed",
    });
  });
  function send(events: HarnessEvent[]) {
    return sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "supervised",
      text: "hello",
      attachments: [],
      onEvent: (event) => events.push(event),
    });
  }

  const initializes = () =>
    parse().filter(
      (message) =>
        (message.request as Record<string, unknown> | undefined)?.subtype === "initialize",
    );
  const prompts = () => parse().filter((message) => message.type === "user");
  function answerInitialize() {
    emit({ type: "system", subtype: "init", session_id: "sess_1" });
    emit({
      type: "control_response",
      response: { subtype: "success", request_id: initializes().at(-1)!.request_id },
    });
  }

  it("waits for a Claude start that needs longer than one slow MCP server", async () => {
    vi.useFakeTimers();
    try {
      const turn = send([]);
      await vi.advanceTimersByTimeAsync(45_000);
      expect(prompts()).toHaveLength(0);
      answerInitialize();
      await vi.advanceTimersByTimeAsync(10);
      expect(spawned).toHaveLength(1);
      expect(prompts()).toHaveLength(1);
      emit({ type: "result", subtype: "success", session_id: "sess_1" });
      await vi.advanceTimersByTimeAsync(10);
      await turn;
    } finally {
      vi.useRealTimers();
    }
  });

  it("restarts a silent Claude once, resumes the same conversation and sends the prompt once", async () => {
    bindClaudeSession("s1", "saved-session", "/repo");
    vi.useFakeTimers();
    try {
      const events: HarnessEvent[] = [];
      const turn = send(events);
      await vi.advanceTimersByTimeAsync(60_010);
      expect(spawned).toHaveLength(2);
      expect(initializes()).toHaveLength(2);
      expect(prompts()).toHaveLength(0);
      for (const args of spawned) expect(args[args.indexOf("--resume") + 1]).toBe("saved-session");
      answerInitialize();
      await vi.advanceTimersByTimeAsync(10);
      expect(prompts()).toHaveLength(1);
      emit({ type: "result", subtype: "success", session_id: "sess_1" });
      await vi.advanceTimersByTimeAsync(10);
      await turn;
      expect(events.filter((event) => event.type === "session.started")).toHaveLength(1);
      expect(events.some((event) => event.type === "session.ended")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not restart a silent Claude that the user stopped", async () => {
    vi.useFakeTimers();
    try {
      const outcome = send([]).catch((error: Error) => error.message);
      await vi.advanceTimersByTimeAsync(20_000);
      await cancelClaudeTurn("s1");
      await vi.advanceTimersByTimeAsync(120_000);
      expect(await outcome).toContain("Provider startup cancelled");
      expect(spawned).toHaveLength(1);
      expect(prompts()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a stop while the silent Claude is being ended prevents the restart", async () => {
    let ended!: () => void;
    killChild.mockImplementationOnce(
      () => new Promise<undefined>((done) => (ended = () => done(undefined))),
    );
    vi.useFakeTimers();
    try {
      const outcome = send([]).catch((error: Error) => error.message);
      await vi.advanceTimersByTimeAsync(60_010);
      const stopped = cancelClaudeTurn("s1");
      ended();
      await stopped;
      await vi.advanceTimersByTimeAsync(10);
      expect(await outcome).toContain("Provider startup cancelled");
      expect(spawned).toHaveLength(1);
      expect(prompts()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a Claude init unanswered twice is rejected and a later turn stays clean", async () => {
    vi.useFakeTimers();
    try {
      const events: HarnessEvent[] = [];
      const outcome = send(events).catch((error: Error) => error.message);
      await vi.advanceTimersByTimeAsync(120_010);
      expect(await outcome).toContain("initialize response timed out");
      expect(spawned).toHaveLength(2);
      const startNotices = events.filter(
        (event) => event.type === "status" && event.key === "provider-starting",
      );
      expect(startNotices.map((event) => (event as { text: string }).text)).toEqual([
        "Starting Claude…",
        "",
        "Starting Claude…",
        "",
      ]);
      expect(events.some((event) => event.type === "session.started")).toBe(false);
      expect(parse().some((message) => message.type === "user")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
    const retry = await startTurn("s1");
    expect(spawned).toHaveLength(3);
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await retry.turn;
  });

  it("rejects an exit during initialization without sending the user prompt", async () => {
    const events: HarnessEvent[] = [];
    const turn = send(events);
    const failed = expect(turn).rejects.toThrow("Claude Code exited");
    await waitFor(() => sent.length > 0, "initialize");
    onExit!(1);
    await failed;
    expect(parse().some((m) => m.type === "user")).toBe(false);
    expect(events.some((e) => e.type === "session.started")).toBe(false);
    expect(events.some((e) => e.type === "session.providerBound")).toBe(false);

    const retry = await startTurn("s1");
    expect(spawned[1]).not.toContain("--resume");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await retry.turn;
  });

  it("starts a fresh conversation with a warning when the resume session is missing", async () => {
    bindClaudeSession("s1", "missing-session", "/repo");
    const events: HarnessEvent[] = [];
    const turn = send(events);
    await waitFor(() => sent.length > 0, "initialize");
    onStderr!("No conversation found with session ID: missing-session");
    onExit!(1);
    await waitFor(() => spawned.length === 2 && sent.length >= 2, "fresh initialize");
    expect(spawned[1]).not.toContain("--resume");
    const initialize = parse().at(-1)!;
    emit({ type: "system", subtype: "init", session_id: "sess_fresh" });
    emit({
      type: "control_response",
      response: { subtype: "success", request_id: initialize.request_id },
    });
    await waitFor(() => parse().some((message) => message.type === "user"), "fresh prompt");
    expect(events).toContainEqual({
      type: "status",
      text: expect.stringContaining("Starting a new session"),
    });
    emit({ type: "result", subtype: "success", session_id: "sess_fresh" });
    await turn;
  });

  const sendTo = (requiredProviderSessionId: string, options: { cwd?: string } = {}) =>
    sendClaudeTurn({
      sessionId: "s1",
      cwd: options.cwd ?? "/repo",
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "supervised",
      text: "for the subagent",
      attachments: [],
      requiredProviderSessionId,
      onEvent: () => undefined,
    });
  const changed = { name: "ProviderSessionChangedError" };

  it("starts nothing when the required session cannot be resumed", async () => {
    await expect(sendTo("sess_1")).rejects.toMatchObject(changed);
    bindClaudeSession("s1", "other", "/repo");
    await expect(sendTo("sess_1")).rejects.toMatchObject(changed);
    bindClaudeSession("s1", "sess_1", "/repo");
    await expect(sendTo("sess_1", { cwd: "/moved" })).rejects.toMatchObject(changed);
    expect(spawned).toHaveLength(0);
    // The entry is kept: the next ordinary message still resumes the conversation.
    const { turn } = await startTurn("s1");
    expect(spawned[0]).toEqual(expect.arrayContaining(["--resume", "sess_1"]));
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });

  it("does not fall back to a new session when the required one is missing", async () => {
    bindClaudeSession("s1", "missing-session", "/repo");
    const failed = expect(sendTo("missing-session")).rejects.toMatchObject(changed);
    await waitFor(() => sent.length > 0, "initialize");
    onStderr!("No conversation found with session ID: missing-session");
    onExit!(1);
    await failed;
    expect(spawned).toHaveLength(1);
    expect(parse().some((message) => message.type === "user")).toBe(false);
  });

  it("compares the running session right before it writes", async () => {
    const { turn } = await startTurn("s1");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    const users = () => parse().filter((message) => message.type === "user").length;
    const before = users();
    await expect(sendTo("earlier")).rejects.toMatchObject(changed);
    expect(users()).toBe(before);
    expect(spawned).toHaveLength(1);
    const matching = sendTo("sess_1");
    await waitFor(() => users() === before + 1, "message for the required session");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await matching;
  });

  it("handles an exit before spawn resolves", async () => {
    spawnChild.mockImplementationOnce(async (_id, _path, args) => {
      spawned.push(args);
      onExit!(1);
    });
    const events: HarnessEvent[] = [];
    await expect(send(events)).rejects.toThrow("Claude Code exited");
    expect(sent).toHaveLength(0);
    expect(events.some((e) => e.type === "session.started")).toBe(false);
  });

  it("preserves the resume error when exit races the first user-message write", async () => {
    bindClaudeSession("s1", "missing-session", "/repo");
    const events: HarnessEvent[] = [];
    const turn = send(events);
    const failed = expect(turn).rejects.toThrow(
      "No conversation found with session ID: missing-session",
    );
    await waitFor(() => sent.length > 0, "initialize");
    writeChild.mockImplementationOnce(async () => {
      onStderr!("No conversation found with session ID: missing-session");
      onExit!(1);
      throw new Error("Harness process is not running");
    });
    emit({ type: "control_response", response: { subtype: "success" } });
    await failed;
    expect(events).toContainEqual({
      type: "session.error",
      message: expect.stringContaining("No conversation found with session ID: missing-session"),
    });
    expect(events).not.toContainEqual({
      type: "session.error",
      message: "Harness process is not running",
    });
  });

  it("does not resume a new id after the initialize write fails", async () => {
    writeChild.mockRejectedValueOnce(new Error("Harness process is not running"));
    await expect(send([])).rejects.toThrow("Harness process is not running");
    const retry = await startTurn("s1");
    expect(spawned[1]).not.toContain("--resume");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await retry.turn;
  });

  it("binds the allocated id only when Claude confirms it", async () => {
    const events: HarnessEvent[] = [];
    const turn = send(events);
    await waitFor(() => sent.length > 0, "initialize");
    const id = spawned[0][spawned[0].indexOf("--session-id") + 1];
    emit({ type: "control_response", response: { subtype: "success" } });
    await waitFor(() => parse().some((m) => m.type === "user"), "user prompt");
    expect(events.some((e) => e.type === "session.providerBound")).toBe(false);
    emit({ type: "system", subtype: "init", session_id: id });
    expect(events).toContainEqual({ type: "session.providerBound", providerSessionId: id });
    emit({ type: "result", subtype: "success", session_id: id });
    await turn;
  });
});

describe("claude legacy account resume", () => {
  it("resumes a legacy thread when the missing account resolves to default", async () => {
    bindClaudeSession("s1", "legacy-session", "/repo");
    const { turn } = await startTurn("s1", {
      providerAccountId: "default",
      providerSessionId: "legacy-session",
    });
    expect(spawned[0]).toEqual(expect.arrayContaining(["--resume", "legacy-session"]));
    expect(spawned[0]).not.toContain("--session-id");
    emit({ type: "result", subtype: "success", session_id: "legacy-session" });
    await turn;
  });

  it("does not resume a legacy default thread under a named account", async () => {
    bindClaudeSession("s1", "legacy-session", "/repo");
    const { turn } = await startTurn("s1", {
      providerAccountId: "account-work",
    });
    expect(spawned[0]).not.toContain("--resume");
    expect(spawned[0]).toContain("--session-id");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });
});

describe("claude session replay", () => {
  function replay(records: Array<Record<string, unknown>>) {
    const events: HarnessEvent[] = [];
    const prompts: string[] = [];
    replayClaudeSession({
      sessionId: "s1",
      cwd: "/repo",
      runtimeMode: "supervised",
      transcript: records.map((r) => JSON.stringify(r)).join("\n"),
      onEvent: (event) => events.push(event),
      onPrompt: (text) => prompts.push(text),
    });
    return { events, prompts };
  }

  it("rebuilds prompts, replies and tool rows from a stored conversation", () => {
    const { events, prompts } = replay([
      { type: "user", message: { role: "user", content: "ilk soru" } },
      {
        type: "assistant",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "cevap" }],
        },
      },
      {
        type: "assistant",
        message: {
          role: "assistant",
          content: [
            { type: "tool_use", id: "t1", name: "Read", input: { file_path: "/repo/a.ts" } },
          ],
        },
      },
      {
        type: "user",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "t1", content: "dosya" }],
        },
      },
    ]);

    expect(prompts).toEqual(["ilk soru"]);
    expect(events.map((e) => e.type)).toEqual([
      "message.delta",
      "tool.started",
      "tool.updated",
      "message.completed",
    ]);
    const started = events[1] as Extract<HarnessEvent, { type: "tool.started" }>;
    expect(started.title).toBe("Read /repo/a.ts");
    expect(started.kind).toBe("read");
    const updated = events[2] as Extract<HarnessEvent, { type: "tool.updated" }>;
    expect(updated.status).toBe("completed");
    expect(updated.detail).toBe("dosya");
  });

  it("closes the previous reply when the next prompt arrives", () => {
    const { events, prompts } = replay([
      { type: "user", message: { role: "user", content: "bir" } },
      {
        type: "assistant",
        message: { role: "assistant", content: [{ type: "text", text: "ilk cevap" }] },
      },
      { type: "user", message: { role: "user", content: "iki" } },
      {
        type: "assistant",
        message: { role: "assistant", content: [{ type: "text", text: "ikinci cevap" }] },
      },
    ]);

    expect(prompts).toEqual(["bir", "iki"]);
    // Each reply is closed before the next one opens, so the two turns stay
    // separate blocks instead of folding into one long answer.
    expect(events.map((e) => e.type)).toEqual([
      "message.delta",
      "message.completed",
      "message.delta",
      "message.completed",
    ]);
  });

  it("skips subagent traffic and records that carry no conversation", () => {
    const { events, prompts } = replay([
      { type: "mode", mode: "normal" },
      { type: "ai-title", aiTitle: "bir baslik" },
      { type: "file-history-snapshot", snapshot: {} },
      {
        type: "assistant",
        isSidechain: true,
        message: { role: "assistant", content: [{ type: "text", text: "alt ajan" }] },
      },
      { type: "user", message: { role: "user", content: "tek gercek mesaj" } },
    ]);

    expect(prompts).toEqual(["tek gercek mesaj"]);
    expect(events).toEqual([]);
  });

  it("treats a tool result wearing the user role as a tool row, not a prompt", () => {
    const { prompts } = replay([
      {
        type: "user",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "nope", content: "x" }],
        },
      },
    ]);
    expect(prompts).toEqual([]);
  });
});

it("keeps an actual held A control write on its original handle while B is active", async () => {
  // This is a protocol callback lifetime check; the fake does not enforce Native IPC fencing.
  const first = await startTurn("s1");
  const original = processConstructions.created[0];
  emit({
    type: "control_request",
    request_id: "held-original-question",
    request: {
      subtype: "can_use_tool",
      tool_name: "AskUserQuestion",
      input: { questions: [{ question: "Scope?", options: [{ label: "Local" }] }] },
    },
  });
  const question = first.events.find((event) => event.type === "question.asked")!;
  expect(question).toBeDefined();
  let release!: () => void;
  let entered = false;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  writeChild.mockImplementationOnce(async (_locator, line) => {
    entered = true;
    sent.push(line);
    await gate;
  });
  respondClaudeQuestion("s1", question.requestId, {
    kind: "answered",
    answers: { "Scope?": ["Local"] },
  });
  try {
    await waitFor(() => entered, "original control write entered");
    const originalWrite = processConstructions.operations.find(
      (operation) =>
        operation.kind === "write" &&
        JSON.parse(operation.args[0] as string).response?.request_id === "held-original-question",
    )!;
    expect(originalWrite).toBeDefined();
    expect(originalWrite.handle).toBe(original);
    await stopClaudeSession("s1");
    await first.turn;
    sent.length = 0;
    const second = await startTurn("s1");
    const replacement = processConstructions.created[1];
    expect(replacement).toBeDefined();
    expect(replacement).not.toBe(original);
    expect(
      processConstructions.operations.filter((operation) => operation.kind === "spawn").at(-1)
        ?.handle,
    ).toBe(replacement);
    release();
    await Promise.resolve();
    await Promise.resolve();
    const replies = processConstructions.operations.filter(
      (operation) =>
        operation.kind === "write" &&
        JSON.parse(operation.args[0] as string).response?.request_id === "held-original-question",
    );
    expect(replies).toHaveLength(1);
    expect(replies[0].handle).toBe(original);
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await second.turn;
  } finally {
    release();
    await stopClaudeSession("s1");
    await first.turn;
  }
});

it("does not let an earlier Live approval occurrence resolve a replacement with the same UI ID", async () => {
  let previous: { requestId: number; occurrenceId?: string } | undefined;
  for (let generation = 0; generation < 2; generation++) {
    sent.length = 0;
    const startupAt = processConstructions.operations.length;
    const { events, turn } = await startTurn("s1");
    const construction = processConstructions.created.filter((handle) => handle.sessionId === "s1")[
      generation
    ]!;
    expect(construction).toBeDefined();
    for (const kind of ["watch", "spawn", "write"] as const) {
      const startup = processConstructions.operations
        .slice(startupAt)
        .filter((operation) => operation.kind === kind);
      expect(startup.length).toBeGreaterThan(0);
      expect(startup.every((operation) => operation.handle === construction)).toBe(true);
    }
    emit({
      type: "control_request",
      request_id: "approval-reused",
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        tool_use_id: "same-tool",
        input: { command: "git status" },
      },
    });
    await waitFor(
      () => events.some((event) => event.type === "approval.requested"),
      "approval occurrence",
    );
    const asked = events.find(
      (event): event is Extract<HarnessEvent, { type: "approval.requested" }> =>
        event.type === "approval.requested",
    )!;
    const replies = () =>
      parse().filter(
        (message) =>
          (message.response as Record<string, unknown>)?.request_id === "approval-reused",
      );
    respondClaudeApproval("s1", asked.requestId, "allow");
    if (previous) {
      expect(asked.requestId).toBe(previous.requestId);
      expect(asked.occurrenceId).not.toBe(previous.occurrenceId);
      respondClaudeApproval("s1", asked.requestId, "allow", previous.occurrenceId);
    }
    await Promise.resolve();
    expect(replies()).toHaveLength(0);
    respondClaudeApproval("s1", asked.requestId, "deny", asked.occurrenceId);
    await waitFor(() => replies().length === 1, "source-owned reply");
    expect(
      processConstructions.operations
        .filter(
          (operation) =>
            operation.kind === "write" &&
            JSON.parse(operation.args[0] as string).response?.request_id === "approval-reused",
        )
        .at(-1)?.handle,
    ).toBe(construction);
    expect(events).toContainEqual({
      type: "approval.resolved",
      requestId: asked.requestId,
      occurrenceId: asked.occurrenceId,
      decision: "deny",
    });
    respondClaudeApproval("s1", asked.requestId, "allow", asked.occurrenceId);
    expect(replies()).toHaveLength(1);
    previous = asked;
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    await stopClaudeSession("s1");
    expect(
      processConstructions.operations.filter((operation) => operation.kind === "kill").at(-1)
        ?.handle,
    ).toBe(construction);
    __claudeTestReset();
  }
});

describe("claude subagents", () => {
  it.each(["allow", "deny"] as const)(
    "routes a child permission decision: %s",
    async (decision) => {
      const { events, turn } = await startTurn("s1");
      emit({
        type: "control_request",
        request_id: "child_permission",
        session_id: "sess_child",
        parent_tool_use_id: "toolu_agent",
        request: {
          subtype: "can_use_tool",
          tool_name: "Read",
          tool_use_id: "child_read",
          input: { file_path: "/home/user/.gitconfig" },
        },
      });
      const approval = events.find((event) => event.type === "approval.requested")!;
      expect(approval).toMatchObject({ callId: "child_read" });
      respondClaudeApproval("s1", approval.requestId, decision, approval.occurrenceId);
      await waitFor(
        () =>
          parse().some(
            (message) =>
              (message.response as Record<string, unknown>)?.request_id === "child_permission",
          ),
        "child decision",
      );
      expect(
        parse().find(
          (message) =>
            (message.response as Record<string, unknown>)?.request_id === "child_permission",
        ),
      ).toMatchObject({
        type: "control_response",
        response: { response: { behavior: decision } },
      });
      expect(events.filter((event) => event.type === "session.providerBound").at(-1)).toMatchObject(
        { providerSessionId: "sess_1" },
      );
      emit({ type: "result", subtype: "success", session_id: "sess_1" });
      await turn;
    },
  );

  it("emits session usage from the turn result and ignores subagent results", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "result",
      subtype: "success",
      session_id: "sess_1",
      parent_tool_use_id: "agent_1",
      total_cost_usd: 9,
      duration_api_ms: 9_000,
    });
    emit({
      type: "result",
      subtype: "success",
      session_id: "sess_1",
      total_cost_usd: 0.013,
      duration_api_ms: 2_751,
      usage: {
        input_tokens: 10,
        output_tokens: 31,
        cache_read_input_tokens: 19_640,
        cache_creation_input_tokens: 139,
      },
    });
    await turn;
    expect(events.filter((event) => event.type === "usage")).toEqual([
      {
        type: "usage",
        processCostUsd: 0.013,
        processApiMs: 2_751,
      },
    ]);
  });

  it("keeps simultaneous child questions reachable in the single-question UI", async () => {
    const { events, turn } = await startTurn("s1");
    for (const id of ["child_a", "child_b"]) {
      emit({
        type: "control_request",
        request_id: id,
        parent_tool_use_id: `agent_${id}`,
        request: {
          subtype: "can_use_tool",
          tool_name: "AskUserQuestion",
          input: {
            questions: [
              {
                question: `Question from ${id}`,
                options: [{ label: "Proceed" }],
              },
            ],
          },
        },
      });
    }
    expect(events.filter((event) => event.type === "question.asked")).toHaveLength(1);
    for (const id of ["child_a", "child_b"]) {
      const session = applyHarnessEvents(newSession("claude", "/repo"), events);
      const request = session.pendingQuestion!;
      expect(request.questions[0].prompt).toBe(`Question from ${id}`);
      respondClaudeQuestion(
        "s1",
        request.requestId,
        id === "child_a"
          ? {
              kind: "answered",
              answers: {
                [request.questions[0].id]: [request.questions[0].options[0].id],
              },
            }
          : { kind: "skipped" },
      );
      await waitFor(
        () =>
          parse().some(
            (message) => (message.response as Record<string, unknown>)?.request_id === id,
          ),
        "question response",
      );
      expect(
        parse().find((message) => (message.response as Record<string, unknown>)?.request_id === id),
      ).toMatchObject({
        response: {
          response: { behavior: id === "child_a" ? "allow" : "deny" },
        },
      });
    }
    expect(
      events.reduce(applyHarnessEvent, newSession("claude", "/repo")).pendingQuestion,
    ).toBeUndefined();
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });

  it("acknowledges a question only after its control response write and ignores duplicate submission", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "control_request",
      request_id: "question-delivery",
      request: {
        subtype: "can_use_tool",
        tool_name: "AskUserQuestion",
        input: { questions: [{ question: "Which scope?", options: [{ label: "Local" }] }] },
      },
    });
    const question = events.find((event) => event.type === "question.asked")!;
    expect(question).toMatchObject({ behavior: "blocking", dismissAction: "cancel" });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    writeChild.mockImplementationOnce(async (_id, line) => {
      sent.push(line);
      await gate;
    });
    const answer = { kind: "answered" as const, answers: { "Which scope?": ["Local"] } };
    respondClaudeQuestion("s1", question.requestId, answer);
    respondClaudeQuestion("s1", question.requestId, answer);
    await waitFor(
      () =>
        parse().some(
          (message) =>
            (message.response as Record<string, unknown>)?.request_id === "question-delivery",
        ),
      "control response write",
    );
    expect(events.some((event) => event.type === "question.resolved")).toBe(false);
    release();
    await waitFor(
      () => events.some((event) => event.type === "question.resolved"),
      "control response acknowledged",
    );
    expect(
      parse().filter(
        (message) =>
          (message.response as Record<string, unknown>)?.request_id === "question-delivery",
      ),
    ).toHaveLength(1);
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });

  it.each(["child_a", "child_b"])(
    "preserves the remaining question when %s is cancelled by the server",
    async (cancelled) => {
      const { events, turn } = await startTurn("s1");
      for (const id of ["child_a", "child_b"]) {
        emit({
          type: "control_request",
          request_id: id,
          parent_tool_use_id: `agent_${id}`,
          request: {
            subtype: "can_use_tool",
            tool_name: "AskUserQuestion",
            input: {
              questions: [{ question: id, options: [{ label: "Proceed" }] }],
            },
          },
        });
      }
      emit({ type: "control_cancel_request", request_id: cancelled });
      await waitFor(
        () => events.some((event) => event.type === "question.resolved"),
        "cancelled question",
      );
      const session = applyHarnessEvents(newSession("claude", "/repo"), events);
      const remaining = cancelled === "child_a" ? "child_b" : "child_a";
      expect(session.pendingQuestion?.questions[0].prompt).toBe(remaining);
      respondClaudeQuestion("s1", session.pendingQuestion!.requestId, {
        kind: "skipped",
      });
      await waitFor(
        () =>
          parse().some(
            (message) => (message.response as Record<string, unknown>)?.request_id === remaining,
          ),
        "remaining question response",
      );
      expect(
        parse().some(
          (message) => (message.response as Record<string, unknown>)?.request_id === cancelled,
        ),
      ).toBe(false);
      emit({ type: "result", subtype: "success", session_id: "sess_1" });
      await turn;
    },
  );

  it("fails the active turn if a child permission reply cannot be delivered", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "control_request",
      request_id: "child_permission",
      parent_tool_use_id: "toolu_agent",
      request: {
        subtype: "can_use_tool",
        tool_name: "Read",
        input: { file_path: "/home/user/.gitconfig" },
      },
    });
    const approval = events.find((event) => event.type === "approval.requested")!;
    let outcome: unknown;
    void turn.catch((error) => {
      outcome = error;
    });
    writeChild.mockRejectedValueOnce(new Error("Broken pipe"));
    respondClaudeApproval("s1", approval.requestId, "allow", approval.occurrenceId);
    await waitFor(() => outcome instanceof Error, "failed permission delivery");
    expect(outcome).toMatchObject({ message: "Broken pipe" });
    expect(events).toContainEqual({
      type: "session.error",
      message: "Broken pipe",
    });
  });

  it.each([
    {
      scenario: "different descriptions",
      descriptions: ["Explore the auth module", "Review the tests"],
    },
    {
      scenario: "identical descriptions",
      descriptions: ["Explore the auth module", "Explore the auth module"],
    },
  ])(
    "shows one row per background subagent when the task list comes first ($scenario)",
    async ({ descriptions }) => {
      const { events, turn } = await startTurn("s1");
      const agents = [
        { id: "toolu_a", task: "t1", description: descriptions[0] },
        { id: "toolu_b", task: "t2", description: descriptions[1] },
      ];

      emit({
        type: "assistant",
        session_id: "sess_1",
        message: {
          content: agents.map((agent) => ({
            type: "tool_use",
            id: agent.id,
            name: "Agent",
            input: {
              description: agent.description,
              subagent_type: "explore",
              run_in_background: true,
            },
          })),
        },
      });
      // Claude lists the tasks, with no tool_use_id, before it announces them.
      emit({
        type: "system",
        subtype: "background_tasks_changed",
        tasks: agents.map((agent) => ({
          task_id: agent.task,
          task_type: "local_agent",
          description: agent.description,
        })),
      });
      // Each listed task must claim a different call, even before task_started
      // supplies the authoritative IDs for agents with identical descriptions.
      expect(
        new Set(events.flatMap((event) => (event.type === "tool.updated" ? [event.callId] : []))),
      ).toEqual(new Set(["toolu_a", "toolu_b"]));
      for (const agent of agents) {
        emit({
          type: "system",
          subtype: "task_started",
          task_id: agent.task,
          tool_use_id: agent.id,
          description: agent.description,
          task_type: "local_agent",
          is_backgrounded: true,
        });
      }

      await waitFor(
        () =>
          events.filter((event) => event.type === "tool.updated" && event.callId === "toolu_b")
            .length > 0,
        "second task started",
      );
      const rows = events.flatMap((event) =>
        event.type === "tool.started" && event.kind === "agent" ? [event.callId] : [],
      );
      expect(rows).toEqual(["toolu_a", "toolu_b"]);

      emit({
        type: "system",
        subtype: "task_notification",
        task_id: "t1",
        tool_use_id: "toolu_a",
        status: "completed",
        summary: "First agent finished",
      });
      const session = applyHarnessEvents(newSession("claude", "/repo"), events);
      expect(session.blocks.find((block) => block.tool?.callId === "toolu_a")?.tool).toMatchObject({
        status: "completed",
        detail: "First agent finished",
      });
      expect(session.blocks.find((block) => block.tool?.callId === "toolu_b")?.tool).toMatchObject({
        status: "in_progress",
      });
      emit({
        type: "system",
        subtype: "task_notification",
        task_id: "t2",
        tool_use_id: "toolu_b",
        status: "completed",
        summary: "Second agent finished",
      });
      emit({ type: "result", subtype: "success", session_id: "sess_1" });
      emitFollowUpTurn("Both agents finished.");
      await turn;
    },
  );

  it("keeps an unmatched background subagent visible until it finishes", async () => {
    const { events, turn } = await startTurn("s1");
    const description = "Explore the auth module";
    const task = {
      task_id: "t1",
      task_type: "local_agent",
      description,
    };
    // A task can be listed without an Agent call in the parent transcript.
    for (let i = 0; i < 2; i++) {
      emit({
        type: "system",
        subtype: "background_tasks_changed",
        tasks: [task],
      });
    }
    emit({
      type: "system",
      subtype: "task_progress",
      task_id: "t1",
      description,
      summary: "Reading the auth module",
    });
    const session = applyHarnessEvents(newSession("claude", "/repo"), events);
    expect(session.blocks.filter((block) => block.tool?.kind === "agent")).toHaveLength(1);
    expect(
      session.blocks.find((block) => block.tool?.callId === `agent:${description}`)?.tool,
    ).toMatchObject({
      status: "in_progress",
      detail: "Reading the auth module",
    });

    emit({
      type: "system",
      subtype: "task_notification",
      task_id: "t1",
      status: "completed",
      summary: "Found the auth entry points",
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    emitFollowUpTurn("The agent finished.");
    await turn;

    const finished = applyHarnessEvents(newSession("claude", "/repo"), events);
    expect(finished.blocks.filter((block) => block.tool?.kind === "agent")).toHaveLength(1);
    expect(
      finished.blocks.find((block) => block.tool?.callId === `agent:${description}`)?.tool,
    ).toMatchObject({
      status: "completed",
      detail: "Found the auth entry points",
    });
  });

  it("settles a workflow without converting it into an agent", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [{ type: "tool_use", id: "toolu_workflow", name: "Workflow", input: {} }],
      },
    });
    emit({
      type: "system",
      subtype: "task_started",
      task_id: "wf1",
      task_type: "local_workflow",
      tool_use_id: "toolu_workflow",
      description: "Research",
    });
    emit({
      type: "system",
      subtype: "task_progress",
      task_id: "wf1",
      tool_use_id: "toolu_workflow",
      description: "Research",
    });
    emit({
      type: "system",
      subtype: "task_notification",
      task_id: "wf1",
      tool_use_id: "toolu_workflow",
      status: "completed",
      summary: "Done",
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    emitFollowUpTurn("The workflow finished.");
    await turn;
    const session = applyHarnessEvents(newSession("claude", "/repo"), events);
    expect(
      session.blocks.find((block) => block.tool?.callId === "toolu_workflow")?.tool,
    ).toMatchObject({ status: "completed" });
    expect(
      session.blocks.find((block) => block.tool?.callId === "toolu_workflow")?.tool?.kind,
    ).not.toBe("agent");
  });

  it("reads workflow agents by provider identity and maps their transcript", async () => {
    const parent = {
      type: "user",
      toolUseResult: {
        taskType: "local_workflow",
        taskId: "task",
        runId: "wf_123",
        transcriptDir: "ignored",
      },
      message: { content: [{ type: "tool_result", tool_use_id: "workflow-call" }] },
    };
    const call = {
      type: "assistant",
      message: {
        content: [{ type: "tool_use", id: "workflow-call", name: "Workflow", input: {} }],
      },
    };
    const notice = {
      type: "user",
      origin: { kind: "task-notification", producer: "session-task" },
      message: {
        content:
          "<task-notification><task-id>task</task-id><status>completed</status></task-notification>",
      },
    };
    expect(
      claudeWorkflowReferences(
        [call, parent, notice].map((record) => JSON.stringify(record)).join("\n"),
      ),
    ).toEqual([{ callId: "workflow-call", taskId: "task", runId: "wf_123", status: "completed" }]);
    expect(
      claudeWorkflowReferences(
        [call, parent, { ...notice, origin: {} }]
          .map((record) => JSON.stringify(record))
          .join("\n"),
      ),
    ).toEqual([{ callId: "workflow-call", taskId: "task", runId: "wf_123" }]);
    invokeProviderCommand.mockResolvedValueOnce([
      {
        agentId: "abc",
        metadata: JSON.stringify({
          agentType: "workflow-subagent",
          inWorkflowRun: true,
          description: "Research",
          workflowPhase: "Review",
          model: "opus",
        }),
        transcript: JSON.stringify({
          type: "assistant",
          uuid: "one",
          message: { stop_reason: "end_turn", content: [{ type: "text", text: "Found it" }] },
        }),
      },
    ]);
    const events: HarnessEvent[] = [];
    await loadClaudeWorkflowArtifacts({
      cwd: "/repo",
      providerSessionId: "session",
      runId: "wf_123",
      callId: "workflow-call",
      status: "completed",
      onEvent: (event) => events.push(event),
    });
    expect(invokeProviderCommand).toHaveBeenCalledWith("harness_claude_workflow_artifacts", {
      cwd: "/repo",
      providerAccountId: undefined,
      providerSessionId: "session",
      runId: "wf_123",
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool.started",
        callId: "workflow:workflow-call:abc",
        workflow: { callId: "workflow-call", phase: "Review" },
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({ type: "agent.step", text: "Found it" }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({ type: "tool.updated", status: "completed" }),
    );
  });

  it("loads live workflow artifacts and settles them on notification", async () => {
    invokeProviderCommand.mockResolvedValue([
      {
        agentId: "a",
        metadata: JSON.stringify({ agentType: "workflow-subagent", inWorkflowRun: true }),
        transcript: "",
      },
    ]);
    const { events, turn } = await startTurn("s1");
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: { content: [{ type: "tool_use", id: "w", name: "Workflow", input: {} }] },
    });
    emit({
      type: "system",
      subtype: "task_started",
      task_id: "task",
      task_type: "local_workflow",
      tool_use_id: "w",
      description: "Work",
    });
    emit({
      type: "user",
      toolUseResult: { taskType: "local_workflow", taskId: "task", runId: "wf_1" },
      message: { content: [{ type: "tool_result", tool_use_id: "w" }] },
    });
    await waitFor(
      () =>
        events.some((event) => event.type === "tool.started" && event.callId === "workflow:w:a"),
      "workflow agent",
    );
    emit({
      type: "system",
      subtype: "task_notification",
      task_id: "task",
      tool_use_id: "w",
      status: "completed",
    });
    await waitFor(
      () =>
        events.some(
          (event) =>
            event.type === "tool.updated" &&
            event.callId === "workflow:w:a" &&
            event.status === "interrupted",
        ),
      "workflow agent completion",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    emitFollowUpTurn("The workflow finished.");
    await turn;
    invokeProviderCommand.mockReset();
  });

  it("hydrates imported workflow trails without claiming unfinished agents completed", async () => {
    const transcript = [
      { type: "user", message: { content: "Start" } },
      {
        type: "assistant",
        message: { content: [{ type: "tool_use", id: "w", name: "Workflow", input: {} }] },
      },
      {
        type: "user",
        toolUseResult: { taskType: "local_workflow", taskId: "t", runId: "wf_1" },
        message: { content: [{ type: "tool_result", tool_use_id: "w" }] },
      },
      {
        type: "user",
        origin: { kind: "task-notification", producer: "session-task" },
        message: {
          content:
            "<task-notification><task-id>t</task-id><status>completed</status></task-notification>",
        },
      },
    ]
      .map((record) => JSON.stringify(record))
      .join("\n");
    invokeProviderCommand.mockResolvedValueOnce([
      {
        agentId: "a",
        metadata: JSON.stringify({ agentType: "workflow-subagent", inWorkflowRun: true }),
        transcript: "",
      },
    ]);
    const base = newSession("claude", "/repo");
    const session = buildImportedSession({ base, transcript, providerSessionId: "sess_1" });
    const hydrated = await hydrateImportedClaudeWorkflows({
      session,
      transcript,
      cwd: "/repo",
      providerSessionId: "sess_1",
    });
    expect(hydrated.blocks.find((block) => block.tool?.callId === "w")?.tool?.status).toBe(
      "completed",
    );
    expect(
      hydrated.blocks.find((block) => block.tool?.callId === "workflow:w:a")?.tool?.status,
    ).toBe("interrupted");
  });

  it("addresses only a local agent the main agent started itself", async () => {
    const { events, turn } = await startTurn("s1");
    emitInlineSubagent("agent-7");
    for (const [taskId, extra] of [
      ["nested", { tool_use_id: "toolu_nested", task_type: "local_agent", spawn_depth: 2 }],
      ["owned", { tool_use_id: "toolu_owned", task_type: "local_agent", owned_by_subagent: true }],
      ["no-call", { task_type: "local_agent" }],
      ["remote", { tool_use_id: "toolu_remote", task_type: "remote_agent" }],
    ] as const)
      emit({
        type: "system",
        subtype: "task_started",
        task_id: taskId,
        description: taskId,
        ...extra,
      });
    for (const taskId of ["agent-7", "nested", "owned", "no-call", "remote"])
      emit({
        type: "system",
        subtype: "task_notification",
        task_id: taskId,
        status: "completed",
        summary: "Done",
      });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    emitFollowUpTurn("The agents finished.");
    await turn;
    expect(events.filter((event) => event.type === "agent.address")).toEqual([
      { type: "agent.address", callId: "toolu_agent", agentId: "agent-7" },
    ]);
  });

  it("stays busy after a parent result while a background subagent is running", async () => {
    const { events, turn } = await startTurn("s1");
    let settled = false;
    void turn.then(() => {
      settled = true;
    });

    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_agent",
            name: "Agent",
            input: {
              description: "Explore the auth module",
              subagent_type: "explore",
            },
          },
        ],
      },
    });
    emit({
      type: "system",
      subtype: "task_started",
      task_id: "t1",
      tool_use_id: "toolu_agent",
      description: "Explore the auth module",
      task_type: "local_agent",
      is_backgrounded: true,
    });
    emit({
      type: "user",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_agent",
            content: "Backgrounded",
          },
        ],
      },
    });
    emit({
      type: "result",
      subtype: "success",
      session_id: "sess_1",
    });

    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);
    expect(
      events.some(
        (event) =>
          event.type === "tool.started" &&
          event.kind === "agent" &&
          event.title === "Explore the auth module",
      ),
    ).toBe(true);
    expect(events.some((event) => event.type === "message.completed")).toBe(false);

    emit({
      type: "system",
      subtype: "task_notification",
      task_id: "t1",
      tool_use_id: "toolu_agent",
      status: "completed",
      summary: "Found the tokens",
    });
    // The notification wakes Claude for a follow-up turn; that turn's result
    // is what ends the Bycoda turn.
    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);
    emitFollowUpTurn("The explorer found the tokens.");
    await turn;
    expect(settled).toBe(true);
    expect(events.some((event) => event.type === "message.completed")).toBe(true);
  });

  it("ignores the empty result a resume emits for a replayed background task", async () => {
    const { events, turn } = await startTurn("s1");
    let settled = false;
    void turn.then(() => {
      settled = true;
    });

    // After a resume, the CLI re-reports a background task the session had
    // started and answers it with an empty zero-turn result before the real
    // turn runs.
    emit({
      type: "system",
      subtype: "task_notification",
      task_id: "bash_1",
      status: "stopped",
      summary: "Background shell command didn't finish before the previous session ended",
      session_id: "sess_1",
    });
    emit({ type: "system", subtype: "init", session_id: "sess_1" });
    emit({
      type: "result",
      subtype: "success",
      session_id: "sess_1",
      num_turns: 0,
      result: "",
      origin: { kind: "task-notification" },
    });

    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);
    expect(events.some((event) => event.type === "message.completed")).toBe(false);

    emitFollowUpTurn("hello");
    await turn;
    expect(settled).toBe(true);
  });

  it("does not carry a replayed task's rate limit into the real turn", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "rate_limit_event",
      rate_limit_info: { status: "rejected", resetsAt: 1_800_000_000 },
    });
    emit({
      type: "result",
      subtype: "success",
      num_turns: 0,
      origin: { kind: "task-notification" },
      result: "",
    });
    emit({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      errors: ["Temporary provider error"],
      result: "Temporary provider error",
    });
    await turn;
    expect(events.some((event) => event.type === "usage.limited")).toBe(false);
  });

  it("emits a usage limit for a weekly rejection without a rate limit event", async () => {
    const { events, turn } = await startTurn("s1");
    const message = "You've hit your weekly limit · resets Nov 14, 8am (Europe/Istanbul)";
    emit({
      type: "result",
      subtype: "success",
      is_error: true,
      result: message,
    });
    await turn;
    expect(events).toContainEqual({ type: "session.error", message });
    expect(events).toContainEqual({ type: "usage.limited" });
  });

  it("emits a model credit hold for the Fable refusal", async () => {
    const { events, turn } = await startTurn("s1");
    const message = "Fable 5.2 requires usage credits. Switch to another model to continue.";
    emit({
      type: "result",
      subtype: "success",
      is_error: true,
      api_error_status: 429,
      result: message,
    });
    await turn;
    expect(events).toContainEqual({ type: "session.error", message: `${message} (HTTP 429)` });
    expect(events).toContainEqual({ type: "usage.limited", reason: "model-credits" });
  });

  it("does not end the turn on a subagent result", async () => {
    const { events, turn } = await startTurn("s1");
    let settled = false;
    void turn.then(() => {
      settled = true;
    });

    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_agent",
            name: "Agent",
            input: { description: "Explore", subagent_type: "explore" },
          },
        ],
      },
    });
    emit({
      type: "result",
      subtype: "success",
      session_id: "sess_sub",
      parent_tool_use_id: "toolu_agent",
    });

    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);
    expect(events.some((event) => event.type === "message.completed")).toBe(false);

    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    expect(settled).toBe(true);
  });

  it("does not dump subagent assistant text into the parent transcript", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_agent",
            name: "Agent",
            input: { description: "Explore", subagent_type: "explore" },
          },
        ],
      },
    });
    emit({
      type: "assistant",
      parent_tool_use_id: "toolu_agent",
      message: { content: [{ type: "text", text: "I will grep for tokens" }] },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    expect(
      events.some(
        (event) => event.type === "message.delta" && event.text.includes("I will grep for tokens"),
      ),
    ).toBe(false);
  });

  it("mirrors a subagent's tools, thinking and prose onto its own row", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_agent",
            name: "Agent",
            input: {
              description: "Correctness review",
              subagent_type: "explore",
            },
          },
        ],
      },
    });
    emit({
      type: "assistant",
      parent_tool_use_id: "toolu_agent",
      message: {
        id: "msg_sub_1",
        model: "claude-haiku-4-5",
        content: [
          { type: "thinking", thinking: "Start with the reducer." },
          { type: "text", text: "I will grep for tokens" },
          {
            type: "tool_use",
            id: "toolu_sub_read",
            name: "Read",
            input: { file_path: "/repo/src/App.tsx" },
          },
        ],
      },
    });
    emit({
      type: "user",
      parent_tool_use_id: "toolu_agent",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_sub_read",
            content: "export function App() {}",
          },
        ],
      },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    expect(
      events
        .reduce(applyHarnessEvent, newSession("claude", "/repo"))
        .blocks.find((block) => block.tool?.callId === "toolu_agent")?.agentRun?.model,
    ).toBe("claude-haiku-4-5");
    const steps = events.filter((event) => event.type === "agent.step");
    expect(steps.every((step) => step.callId === "toolu_agent")).toBe(true);
    expect(steps.map((step) => [step.stepId, step.kind, step.text, step.status])).toEqual([
      ["msg_sub_1:thinking", "reasoning", "Start with the reducer.", undefined],
      ["msg_sub_1:text", "message", "I will grep for tokens", undefined],
      ["toolu_sub_read", "tool", "Read /repo/src/App.tsx", "in_progress"],
      ["toolu_sub_read", "tool", "", "completed"],
    ]);
  });

  it.each(["before", "after"] as const)(
    "reports context capacity when the CLI replies %s the first usage",
    async (order) => {
      const { turn, events } = await startTurn("s1");
      const request = parse().find(
        (msg) => (msg.request as { subtype?: string } | undefined)?.subtype === "get_context_usage",
      );
      expect(request).toBeDefined();
      const firstUsage = {
        type: "stream_event",
        event: {
          type: "message_start",
          message: { model: "claude-sonnet-5", usage: { cache_read_input_tokens: 426_000 } },
        },
      };
      const capacity = {
        type: "control_response",
        response: {
          subtype: "success",
          request_id: request!.request_id,
          response: {
            model: "claude-sonnet-5",
            totalTokens: 20_000,
            maxTokens: 800_000,
            rawMaxTokens: 1_000_000,
          },
        },
      };
      if (order === "before") emit(capacity);
      emit(firstUsage);
      if (order === "after") emit(capacity);
      expect(events.filter((event) => event.type === "context")).toEqual(
        order === "before"
          ? [{ type: "context", used: 426_000, window: 1_000_000 }]
          : [
              { type: "context", used: 426_000 },
              { type: "context", window: 1_000_000 },
            ],
      );
      emit({
        type: "result",
        subtype: "success",
        modelUsage: {
          "claude-sonnet-5": { contextWindow: 200_000 },
          "claude-opus-5-5": { contextWindow: 1_000_000 },
        },
      });
      await turn;
      expect(events.filter((event) => event.type === "context").at(-1)?.window).toBe(200_000);
    },
  );

  it("reports the model that answers the turn, not a subagent's", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "assistant",
      message: { id: "m1", model: "claude-opus-5-6", content: [{ type: "text", text: "Hi" }] },
    });
    emit({
      type: "assistant",
      parent_tool_use_id: "toolu_agent",
      message: { id: "m2", model: "claude-haiku-5-5", content: [{ type: "text", text: "Sub" }] },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    expect(events.filter((event) => event.type === "turn.model")).toEqual([
      { type: "turn.model", model: "claude-opus-5-6" },
    ]);
  });

  it("reports subagent context to its parent without touching the main context", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        usage: { input_tokens: 10, cache_read_input_tokens: 90 },
        content: [
          {
            type: "tool_use",
            id: "toolu_agent",
            name: "Agent",
            input: { description: "Review" },
          },
        ],
      },
    });
    emit({
      type: "assistant",
      parent_tool_use_id: "toolu_agent",
      message: {
        id: "msg_sub_ctx",
        usage: { input_tokens: 5, cache_read_input_tokens: 1000 },
        content: [{ type: "text", text: "working" }],
      },
    });
    emit({
      type: "assistant",
      parent_tool_use_id: "toolu_unknown",
      message: {
        id: "msg_sub_orphan",
        usage: { input_tokens: 7 },
        content: [{ type: "text", text: "lost" }],
      },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    expect(events.filter((event) => event.type === "agent.context")).toEqual([
      { type: "agent.context", callId: "toolu_agent", used: 1005 },
    ]);
    expect(events.filter((event) => event.type === "context").map((e) => e.used)).toEqual([100]);
  });

  it("keeps a successful subagent result as output and the prompt on the run", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_agent",
            name: "Agent",
            input: {
              description: "Run tests",
              prompt: "Run the unit tests and report failures.",
            },
          },
        ],
      },
    });
    emit({
      type: "assistant",
      parent_tool_use_id: "toolu_agent",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_sub_bash",
            name: "Bash",
            input: { command: "npm test" },
          },
        ],
      },
    });
    emit({
      type: "user",
      parent_tool_use_id: "toolu_agent",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_sub_bash",
            content: [{ type: "text", text: "12 passed" }],
          },
        ],
      },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    const run = events
      .reduce(applyHarnessEvent, newSession("claude", "/repo"))
      .blocks.find((block) => block.tool?.callId === "toolu_agent")?.agentRun;
    expect(run?.prompt).toBe("Run the unit tests and report failures.");
    expect(run?.steps[0]).toMatchObject({
      id: "toolu_sub_bash",
      status: "completed",
      output: "12 passed",
    });
    expect(run?.steps[0]).not.toHaveProperty("detail");
  });

  it("keeps a failed subagent tool result on its tool row", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_agent",
            name: "Agent",
            input: { description: "Run tests" },
          },
        ],
      },
    });
    emit({
      type: "assistant",
      parent_tool_use_id: "toolu_agent",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_sub_bash",
            name: "Bash",
            input: { command: "npm test" },
          },
        ],
      },
    });
    emit({
      type: "user",
      parent_tool_use_id: "toolu_agent",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_sub_bash",
            is_error: true,
            content: [{ type: "text", text: "Tests failed: assertion error" }],
          },
        ],
      },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    const session = applyHarnessEvents(newSession("claude", "/repo"), events);
    expect(
      session.blocks.find((block) => block.tool?.callId === "toolu_agent")?.agentRun?.steps,
    ).toMatchObject([
      {
        id: "toolu_sub_bash",
        kind: "tool",
        text: "npm test",
        toolKind: "execute",
        status: "failed",
        detail: "Tests failed: assertion error",
      },
    ]);
  });

  it("does not mirror a subagent result onto the parent tool row", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_agent",
            name: "Agent",
            input: { description: "Correctness review" },
          },
        ],
      },
    });
    emit({
      type: "user",
      parent_tool_use_id: "toolu_agent",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_sub_read",
            content: "export function App() {}",
          },
        ],
      },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    // The parent stays in flight: only the subagent's own row settles.
    expect(
      events.some(
        (event) =>
          event.type === "tool.updated" &&
          event.callId === "toolu_agent" &&
          event.status === "completed",
      ),
    ).toBe(false);
  });

  it("ends the turn once a subagent has reported back inline", async () => {
    const { turn } = await startTurn("s1");
    let settled = false;
    void turn.then(() => {
      settled = true;
    });

    emitInlineSubagent();
    emit({ type: "result", subtype: "success", session_id: "sess_1" });

    await turn;
    expect(settled).toBe(true);
  });

  it("routes an unexpected provider exit to the turn that is actually running", async () => {
    const first = await startTurn("s1");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;

    const secondEvents: HarnessEvent[] = [];
    const userMessages = parse().filter((message) => message.type === "user").length;
    const second = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      runtimeMode: "supervised",
      text: "try again",
      attachments: [],
      onEvent: (event) => secondEvents.push(event),
    });
    await waitFor(
      () => parse().filter((message) => message.type === "user").length > userMessages,
      "second user prompt",
    );

    onExit?.(1);
    await expect(second).rejects.toThrow("Claude Code exited");
    expect(first.events.some((event) => event.type === "session.ended")).toBe(false);
    expect(secondEvents).toContainEqual({ type: "session.ended", code: 1 });
    expect(secondEvents).toContainEqual({
      type: "session.error",
      message: "Claude Code exited unexpectedly (exit code 1).",
    });
  });

  it("reports an exit after a refused usage window as the usage limit", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "rate_limit_event",
      rate_limit_info: { status: "rejected", resetsAt: 1_800_000_000 },
    });
    onExit!(1);
    await expect(turn).rejects.toThrow("Usage limit reached");
    expect(events).toContainEqual({ type: "usage.limited", resetsAt: 1_800_000_000_000 });
    expect(events).toContainEqual({ type: "session.error", message: "Usage limit reached" });
  });

  it("reports Claude's stderr limit wording when it exits at the limit", async () => {
    const { events, turn } = await startTurn("s1");
    const message = "You've hit your limit · resets 11pm (Europe/Istanbul)";
    onStderr!(message);
    onExit!(1);
    await expect(turn).rejects.toThrow(message);
    expect(events).toContainEqual({ type: "usage.limited" });
    expect(events).toContainEqual({ type: "session.error", message });
  });

  it("explains an unexpected exit with the code and Claude's last stderr lines", async () => {
    const { events, turn } = await startTurn("s1");
    onStderr!("first");
    onStderr!("   ");
    onStderr!("second");
    onStderr!("third");
    onStderr!("fourth");
    onExit!(2);
    const message = "Claude Code exited unexpectedly (exit code 2):\nsecond\nthird\nfourth";
    await expect(turn).rejects.toThrow(message);
    expect(events.some((event) => event.type === "usage.limited")).toBe(false);
    expect(events).toContainEqual({ type: "session.error", message });
  });
});

describe("claude background tasks", () => {
  it("backs off while output is unchanged and resets on new output", () => {
    let delay = 1_000;
    const seen: number[] = [];
    for (let i = 0; i < 8; i++) {
      delay = nextOutputPollDelay(delay, false);
      seen.push(delay);
    }
    expect(seen).toEqual([1500, 2250, 3375, 5000, 5000, 5000, 5000, 5000]);
    expect(nextOutputPollDelay(5_000, true)).toBe(1_000);
  });

  it("reads output reported only by the completion notification", async () => {
    readHarnessTaskOutput.mockClear();
    readHarnessTaskOutput.mockResolvedValue({ text: "completed output\n", truncated: false });
    const { events, turn } = await startTurn("s1");
    emitBackgroundBash();
    emit({
      type: "system",
      subtype: "task_notification",
      task_id: "b1",
      tool_use_id: "toolu_bash",
      status: "completed",
      summary: "Done",
      output_file: "/tmp/claude/project/tasks/b1.output",
    });
    await waitFor(
      () =>
        events.some(
          (e) =>
            e.type === "tool.updated" &&
            e.callId === "background:b1" &&
            e.preview?.output === "completed output\n",
        ),
      "notification output",
    );
    emitFollowUpTurn("Finished");
    await turn;
  });

  it("streams command output while the parent waits and reads the final output", async () => {
    readHarnessTaskOutput.mockClear();
    readHarnessTaskOutput.mockResolvedValue({ text: "first line\n", truncated: false });
    const { events, turn } = await startTurn("s1");
    emitBackgroundBash();
    emit({
      type: "user",
      tool_use_result: { outputFile: "/tmp/claude/project/tasks/b1.output" },
      message: {
        content: [{ type: "tool_result", tool_use_id: "toolu_bash", content: "Running" }],
      },
    });
    await waitFor(
      () =>
        events.some(
          (e) =>
            e.type === "tool.updated" &&
            e.callId === "background:b1" &&
            e.preview?.output === "first line\n",
        ),
      "live output",
    );
    readHarnessTaskOutput.mockResolvedValue({
      text: "first line\nsecond line\n",
      truncated: false,
    });
    await waitFor(
      () =>
        events.some((e) => e.type === "tool.updated" && e.preview?.output?.includes("second line")),
      "growing output",
    );
    readHarnessTaskOutput.mockResolvedValue({ text: "last line\n", truncated: true });
    emitBashFinished();
    await waitFor(
      () =>
        events.some((e) => e.type === "tool.updated" && e.preview?.output?.includes("last line")),
      "final output",
    );
    emitFollowUpTurn("Finished");
    await turn;
    const session = applyHarnessEvents(newSession("claude", "/repo"), events);
    expect(
      session.blocks.find((b) => b.tool?.callId === "background:b1")?.tool?.preview?.output,
    ).toContain("Earlier output omitted");
    const reads = readHarnessTaskOutput.mock.calls.length;
    await new Promise((r) => setTimeout(r, 1100));
    expect(readHarnessTaskOutput).toHaveBeenCalledTimes(reads);
  });

  it("says the output is unavailable when the final read keeps failing", async () => {
    readHarnessTaskOutput.mockClear();
    readHarnessTaskOutput.mockResolvedValue({ text: "first line\n", truncated: false });
    const { events, turn } = await startTurn("s1");
    emitBackgroundBash();
    emit({
      type: "user",
      tool_use_result: { outputFile: "/tmp/claude/project/tasks/b1.output" },
      message: {
        content: [{ type: "tool_result", tool_use_id: "toolu_bash", content: "Running" }],
      },
    });
    await waitFor(
      () => events.some((e) => e.type === "tool.updated" && e.preview?.output === "first line\n"),
      "live output",
    );
    readHarnessTaskOutput.mockRejectedValue(Object.assign(new Error("denied"), { code: "EACCES" }));
    emitBashFinished();
    await waitFor(
      () =>
        events.some(
          (e) => e.type === "tool.updated" && e.preview?.output?.includes("Output unavailable"),
        ),
      "unavailable note",
    );
    const note = events.find(
      (e) => e.type === "tool.updated" && e.preview?.output?.includes("Output unavailable"),
    );
    // The last good output stays above the note.
    expect(note?.type === "tool.updated" && note.preview?.output).toContain("first line");
    emitFollowUpTurn("Finished");
    await turn;
  });

  it("rejects unrelated output paths and ignores late reads after cancellation", async () => {
    readHarnessTaskOutput.mockClear();
    const { events } = await startTurn("s1");
    emitBackgroundBash();
    const result = (path: string) =>
      emit({
        type: "user",
        tool_use_result: { outputFile: path },
        message: {
          content: [{ type: "tool_result", tool_use_id: "toolu_bash", content: "Running" }],
        },
      });
    result("/tmp/credentials.json");
    expect(readHarnessTaskOutput).not.toHaveBeenCalled();
    let resolve!: (value: { text: string; truncated: boolean }) => void;
    readHarnessTaskOutput.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    result("/tmp/claude/project/tasks/b1.output");
    await cancelClaudeTurn("s1");
    resolve({ text: "late output", truncated: false });
    await new Promise((r) => setTimeout(r, 10));
    expect(
      events.some((e) => e.type === "tool.updated" && e.preview?.output === "late output"),
    ).toBe(false);
  });

  it("keeps the turn working through a background command and Claude's follow-up", async () => {
    const { events, turn } = await startTurn("s1");
    let settled = false;
    void turn.then(() => {
      settled = true;
    });

    emitBackgroundBash();
    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);
    expect(events.some((event) => event.type === "message.completed")).toBe(false);
    expect(backgroundUpdates(events)).toEqual([["Wait 30 seconds then print done"]]);

    emitBashFinished();
    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);

    emitFollowUpTurn("It finished and printed done.");
    await turn;
    expect(backgroundUpdates(events)).toEqual([["Wait 30 seconds then print done"], []]);
    // The command waited on sits under the message Claude left off with as
    // a row of its own, and the reply is a new message after it, once.
    const session = applyHarnessEvents(newSession("claude", "/repo"), events);
    const turn1 = session.blocks.slice(1);
    const background = turn1.find((block) => block.tool?.background);
    expect(background?.tool).toMatchObject({
      callId: "background:b1",
      status: "completed",
      detail: 'Background command "sleep 30 && echo done" completed (exit code 0)',
    });
    expect(background?.text).toContain("sleep 30");
    expect(
      turn1
        .filter((block) => block.role === "assistant" || block.tool?.background)
        .map((block) => (block.tool?.background ? "[background]" : block.text)),
    ).toEqual(["waiting", "[background]", "It finished and printed done."]);
    const items = groupTurnItems(turn1, { settled: true });
    const fold = foldableWork(items);
    const answer = items.at(-1);
    expect(answer?.type === "block" && answer.block.text).toBe("It finished and printed done.");
    // What Claude yielded with is its answer; the follow-up does not fold it.
    expect((fold ? foldedBlocks(items, fold) : []).map((block) => block.text)).not.toContain(
      "waiting",
    );
  });

  it("shows the waited-on command as a live row under Claude's last message", async () => {
    const { events } = await startTurn("s1");
    emitBackgroundBash();
    await new Promise((r) => setTimeout(r, 10));

    const session = applyHarnessEvents(newSession("claude", "/repo"), events);
    const last = session.blocks.at(-1);
    expect(session.blocks.at(-2)?.text).toBe("waiting");
    expect(last?.tool).toMatchObject({
      background: true,
      status: "in_progress",
      kind: "execute",
    });
    const items = groupTurnItems(session.blocks.slice(1));
    const group = items.at(-1);
    expect(group?.type === "activity" && workSummaryLine(group.blocks, true)).toBe(
      "Running in background",
    );
  });

  it("keeps the turn open when a command finishes while Claude is still replying", async () => {
    const { events, turn } = await startTurn("s1");
    let settled = false;
    void turn.then(() => {
      settled = true;
    });

    emitBackgroundBashStart();
    // The reply was already requested, so Claude reads the notification only after its result.
    emitBashFinished();
    emitWaitingReply();
    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);

    // Several queued notifications: all but the last are answered with an empty result.
    emit({ type: "system", subtype: "init", session_id: "sess_1" });
    emit({
      type: "result",
      subtype: "success",
      session_id: "sess_1",
      num_turns: 0,
      result: "",
      origin: { kind: "task-notification" },
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);

    emitFollowUpTurn("It finished and printed done.");
    await turn;
    const session = applyHarnessEvents(newSession("claude", "/repo"), events);
    expect(
      session.blocks.filter((block) => block.role === "assistant").map((block) => block.text),
    ).toEqual(["waiting", "It finished and printed done."]);
  });

  it("lets the turn go if a command finished mid-reply never wakes Claude", async () => {
    const { turn } = await startTurn("s1");
    let settled = false;
    void turn.then(() => {
      settled = true;
    });

    vi.useFakeTimers();
    try {
      emitBackgroundBashStart();
      emitBashFinished();
      emitWaitingReply();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends at the result when Claude read the notification with a later tool result", async () => {
    const { turn } = await startTurn("s1");
    let settled = false;
    void turn.then(() => {
      settled = true;
    });

    emitBackgroundBashStart();
    emitBashFinished();
    // Claude attaches queued notifications to the request that carries this result.
    emit({
      type: "user",
      session_id: "sess_1",
      message: {
        content: [{ type: "tool_result", tool_use_id: "toolu_other", content: "ok" }],
      },
    });
    emitWaitingReply();
    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(true);
  });

  it("lets the turn go if a finished task never wakes Claude", async () => {
    const { turn } = await startTurn("s1");
    let settled = false;
    void turn.then(() => {
      settled = true;
    });
    emitBackgroundBash();

    vi.useFakeTimers();
    try {
      emitBashFinished();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops background commands when the turn is stopped", async () => {
    const { events, turn } = await startTurn("s1");
    emitBackgroundBash("b7");

    await cancelClaudeTurn("s1");
    await turn;
    const requests = parse().flatMap((m) => {
      const request = m.request as Record<string, unknown> | undefined;
      return request ? [request] : [];
    });
    expect(requests).toContainEqual({ subtype: "stop_task", task_id: "b7" });
    expect(requests.at(-1)).toEqual({ subtype: "interrupt" });
    expect(events.some((event) => event.type === "message.completed")).toBe(true);
  });
});

describe("claude stopping background work", () => {
  const stopRequests = () =>
    parse().flatMap((m) => {
      const request = m.request as Record<string, unknown> | undefined;
      return request?.subtype === "stop_task" ? [request.task_id] : [];
    });
  const interrupts = () =>
    parse().filter(
      (m) => (m.request as Record<string, unknown> | undefined)?.subtype === "interrupt",
    );

  /** A backgrounded shell (b7) and a backgrounded subagent (t9) at yield. */
  function emitShellAndAgent() {
    emitBackgroundBash("b7");
    emit({
      type: "system",
      subtype: "task_started",
      task_id: "t9",
      tool_use_id: "toolu_agent9",
      description: "Review the diff",
      task_type: "local_agent",
      is_backgrounded: true,
    });
  }

  function endShell(status: string) {
    emit({
      type: "system",
      subtype: "background_tasks_changed",
      tasks: [{ task_id: "t9", task_type: "local_agent", description: "Review the diff" }],
    });
    emit({
      type: "system",
      subtype: "task_updated",
      task_id: "b7",
      patch: { status },
    });
    emit({
      type: "system",
      subtype: "task_notification",
      task_id: "b7",
      tool_use_id: "toolu_bash",
      status,
      summary: "Background command was stopped",
    });
  }

  it("stops one command by its row without touching the turn or the other task", async () => {
    const { events } = await startTurn("s1");
    emitShellAndAgent();

    await stopClaudeBackgroundWork("s1", "background:b7");
    expect(stopRequests()).toEqual(["b7"]);
    expect(interrupts()).toHaveLength(0);

    endShell("killed");
    const session = applyHarnessEvents(newSession("claude", "/repo"), events);
    const row = session.blocks.find((b) => b.tool?.callId === "background:b7");
    expect(row?.tool).toMatchObject({
      status: "stopped",
      detail: "Stopped by you.",
    });
    expect(row?.streaming).toBe(false);
    // The subagent is still what the turn waits on.
    expect(session.backgroundTasks).toEqual(["Review the diff"]);
    expect(session.backgroundAgents).toBe(1);
  });

  it("stops one subagent by its Agent call", async () => {
    const { events } = await startTurn("s1");
    emitShellAndAgent();

    await stopClaudeBackgroundWork("s1", "toolu_agent9");
    expect(stopRequests()).toEqual(["t9"]);

    emit({
      type: "system",
      subtype: "task_notification",
      task_id: "t9",
      tool_use_id: "toolu_agent9",
      status: "stopped",
      summary: "Agent stopped",
    });
    const session = applyHarnessEvents(newSession("claude", "/repo"), events);
    expect(session.blocks.find((b) => b.tool?.callId === "toolu_agent9")?.tool).toMatchObject({
      status: "stopped",
      detail: "Stopped by you.",
    });
  });

  it("stops every task at once, still without interrupting the turn", async () => {
    await startTurn("s1");
    emitShellAndAgent();

    await stopClaudeBackgroundWork("s1");
    expect(stopRequests().sort()).toEqual(["b7", "t9"]);
    expect(interrupts()).toHaveLength(0);
  });

  it("keeps a foreground subagent's stop through the error its call returns", async () => {
    const { events } = await startTurn("s1");
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_inline",
            name: "Agent",
            input: { description: "Inline helper", subagent_type: "explore" },
          },
        ],
      },
    });
    emit({
      type: "system",
      subtype: "task_started",
      task_id: "t5",
      tool_use_id: "toolu_inline",
      description: "Inline helper",
      task_type: "local_agent",
      is_backgrounded: false,
    });

    await stopClaudeBackgroundWork("s1", "toolu_inline");
    expect(stopRequests()).toEqual(["t5"]);
    emit({
      type: "system",
      subtype: "task_notification",
      task_id: "t5",
      tool_use_id: "toolu_inline",
      status: "killed",
      summary: "",
    });
    emit({
      type: "user",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_inline",
            is_error: true,
            content: "Agent was stopped by the user",
          },
        ],
      },
    });
    const session = applyHarnessEvents(newSession("claude", "/repo"), events);
    const block = session.blocks.find((b) => b.tool?.callId === "toolu_inline");
    expect(block?.tool?.status).toBe("stopped");
    expect(block?.tool?.detail).toContain("stopped by the user");
  });

  it("does not claim a task that finished before the stop took effect", async () => {
    const { events } = await startTurn("s1");
    emitBackgroundBash("b7");

    await stopClaudeBackgroundWork("s1", "background:b7");
    emitBashFinished("b7");
    const session = applyHarnessEvents(newSession("claude", "/repo"), events);
    expect(session.blocks.find((b) => b.tool?.callId === "background:b7")?.tool?.status).toBe(
      "completed",
    );
  });

  it("sends nothing for a call whose task is already gone", async () => {
    await startTurn("s1");
    emitBackgroundBash("b7");
    const before = parse().length;

    await stopClaudeBackgroundWork("s1", "toolu_gone");
    await stopClaudeBackgroundWork("nobody");
    expect(parse()).toHaveLength(before);
  });

  it("takes back its claim when the request never reached Claude", async () => {
    const { events } = await startTurn("s1");
    emitBackgroundBash("b7");

    writeChild.mockRejectedValueOnce(new Error("pipe closed"));
    await expect(stopClaudeBackgroundWork("s1", "background:b7")).rejects.toThrow("pipe closed");
    // Claude ends it on its own: not asked for, so not "stopped by you".
    emit({
      type: "system",
      subtype: "task_notification",
      task_id: "b7",
      status: "killed",
      summary: "",
    });
    const session = applyHarnessEvents(newSession("claude", "/repo"), events);
    expect(session.blocks.find((b) => b.tool?.callId === "background:b7")?.tool?.status).toBe(
      "failed",
    );
  });
});

it("only accepts scoped consent for the original top-level Glob and pins the approved path", async () => {
  const { events, turn } = await startTurn("s1");
  const sendGlob = (id: string, parent: string | null) => {
    emit({
      type: "assistant",
      parent_tool_use_id: parent,
      message: { content: [{ type: "tool_use", id, name: "Glob", input: { pattern: "**/*.ts" } }] },
    });
    emit({
      type: "control_request",
      request_id: id,
      parent_tool_use_id: parent,
      request: {
        subtype: "can_use_tool",
        tool_name: "Glob",
        tool_use_id: id,
        input: { pattern: "**/*.ts" },
      },
    });
  };
  sendGlob("child-glob", "agent");
  sendGlob("root-glob", null);
  const child = events.find(
    (event) => event.type === "approval.requested" && event.callId === "child-glob",
  );
  const root = events.find(
    (event) => event.type === "approval.requested" && event.callId === "root-glob",
  );
  if (child?.type !== "approval.requested" || root?.type !== "approval.requested")
    throw new Error("Expected both original permission requests");
  expect(child.sessionApprovalScope).toBeUndefined();
  expect(root.sessionApprovalScope).toBe(CLAUDE_WORKSPACE_GLOB);
  expect(
    respondClaudeApproval(
      "s1",
      child.requestId,
      "allow",
      child.occurrenceId,
      CLAUDE_WORKSPACE_GLOB,
    ),
  ).toBe(false);
  respondClaudeApproval("s1", child.requestId, "deny", child.occurrenceId);
  expect(
    respondClaudeApproval("s1", root.requestId, "allow", root.occurrenceId, CLAUDE_WORKSPACE_GLOB),
  ).toBe(true);
  expect(
    respondClaudeApproval("s1", root.requestId, "allow", root.occurrenceId, CLAUDE_WORKSPACE_GLOB),
  ).toBe(false);
  await waitFor(
    () => parse().filter((message) => message.type === "control_response").length >= 2,
    "original child and scoped root approval responses",
  );
  expect(parse()).toContainEqual({
    type: "control_response",
    response: {
      subtype: "success",
      request_id: "root-glob",
      response: { behavior: "allow", updatedInput: { pattern: "**/*.ts", path: "/repo" } },
    },
  });
  emit({ type: "result", subtype: "success", session_id: "sess_1" });
  await turn;
});

describe("claude plan permissions", () => {
  it("answers residual plan-mode permissions without prompting the user", async () => {
    const { events, turn } = await startTurn("s1", {
      runtimeMode: "auto",
      intent: "plan",
    });

    emit({
      type: "control_request",
      request_id: "read_1",
      request: {
        subtype: "can_use_tool",
        tool_name: "Read",
        input: { file_path: "/repo/src/App.tsx" },
      },
    });
    emit({
      type: "control_request",
      request_id: "write_1",
      request: {
        subtype: "can_use_tool",
        tool_name: "Write",
        input: { file_path: "/repo/src/new.ts" },
      },
    });

    await waitFor(
      () => parse().filter((message) => message.type === "control_response").length >= 2,
      "plan permission responses",
    );
    const responses = parse().filter((message) => message.type === "control_response");
    const read = responses.find(
      (message) => (message.response as Record<string, unknown>)?.request_id === "read_1",
    );
    const write = responses.find(
      (message) => (message.response as Record<string, unknown>)?.request_id === "write_1",
    );
    expect(
      ((read?.response as Record<string, unknown>)?.response as Record<string, unknown>)?.behavior,
    ).toBe("allow");
    expect(
      ((write?.response as Record<string, unknown>)?.response as Record<string, unknown>)?.behavior,
    ).toBe("deny");
    expect(events.some((event) => event.type === "approval.requested")).toBe(false);

    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });

  it("leaves the captured plan ready to build after a subagent explored for it", async () => {
    const { events, turn } = await startTurn("s1", { intent: "plan" });
    let settled = false;
    void turn.then(() => {
      settled = true;
    });

    emitInlineSubagent();
    emit({
      type: "control_request",
      request_id: "exit_1",
      request: {
        subtype: "can_use_tool",
        tool_name: "ExitPlanMode",
        tool_use_id: "toolu_exit",
        input: { plan: "# Plan\n\nRewrite the auth module." },
      },
    });
    await waitFor(
      () =>
        parse().some(
          (message) => (message.response as Record<string, unknown>)?.request_id === "exit_1",
        ),
      "exit plan mode response",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });

    // The turn must end for the session to stop being busy; until it does, the
    // plan's Build control stays disabled however the plan block itself reads.
    await turn;
    expect(settled).toBe(true);

    let session = newSession("claude", "/repo");
    for (const event of events) session = applyHarnessEvent(session, event);
    const plan = session.blocks.find((block) => block.role === "plan");
    expect(plan?.text).toContain("Rewrite the auth module.");
    expect(plan?.streaming).toBeFalsy();
    expect(plan?.plan?.status).toBe("ready");
  });

  it("requests the full final plan when ExitPlanMode provides only file-backed metadata", async () => {
    const { turn } = await startTurn("missing-plan", { intent: "plan" });
    emit({
      type: "control_request",
      request_id: "exit_missing",
      request: {
        subtype: "can_use_tool",
        tool_name: "ExitPlanMode",
        input: { allowedPrompts: [] },
      },
    });
    await waitFor(
      () =>
        parse().some((m) => (m.response as Record<string, unknown>)?.request_id === "exit_missing"),
      "missing plan response",
    );
    const response = parse().find(
      (m) => (m.response as Record<string, unknown>)?.request_id === "exit_missing",
    )?.response as { response: { behavior: string; message: string } };
    expect(response.response.behavior).toBe("deny");
    expect(response.response.message).toContain("complete implementation plan");
    expect(response.response.message).not.toContain("captured your proposed plan");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });
});

describe("claude manual compaction", () => {
  it("runs the built-in command and requires a compact boundary", async () => {
    const { turn } = await startTurn("s1");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    sent.length = 0;

    const events: HarnessEvent[] = [];
    const compact = compactClaudeContext({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      runtimeMode: "supervised",
      onEvent: (event) => events.push(event),
    });
    await waitFor(() => parse().some((message) => message.type === "user"), "compact command");
    expect(parse().find((message) => message.type === "user")).toMatchObject({
      message: { content: [{ type: "text", text: "/compact" }] },
    });

    emit({
      type: "assistant",
      session_id: "sess_1",
      message: { content: [{ type: "text", text: "not transcript output" }] },
    });
    emit({
      type: "system",
      subtype: "compact_boundary",
      session_id: "sess_1",
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await compact;

    expect(events).toContainEqual({
      type: "status",
      key: "compaction",
      running: false,
      text: "Compacted context",
    });
    expect(events.some((event) => event.type === "message.delta")).toBe(false);
  });
});

describe("claude replay bindings", () => {
  // `handleLine` keys the resume binding to the directory replay is given, so
  // an imported worktree thread has to be replayed against its checkout: a
  // binding under the project root is dropped once the next turn runs in the
  // checkout, and Claude starts a new conversation instead of continuing.
  async function turnIn(cwd: string) {
    const turn = sendClaudeTurn({
      sessionId: "s1",
      cwd,
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "supervised",
      text: "devam",
      attachments: [],
      onEvent: () => undefined,
    });
    await waitFor(() => spawned.length === 1, "claude process");
    void turn.catch(() => undefined);
    return spawned[0] ?? [];
  }

  it("imports a worktree thread against its checkout", async () => {
    const session = buildImportedSession({
      base: {
        ...newSession("claude", "/repo", "claude:claude-sonnet-5"),
        id: "s1",
        worktreeCwd: "/repo/.worktrees/a",
      },
      // Records reach `handleLine` in the shape the live stream sends, which
      // is where the session id is read from.
      transcript: JSON.stringify({
        type: "assistant",
        session_id: "stored-conv",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "cevap" }],
        },
      }),
      providerSessionId: "stored-conv",
    });
    expect(session.providerSessionId).toBe("stored-conv");

    const args = await turnIn("/repo/.worktrees/a");
    expect(args).toEqual(expect.arrayContaining(["--resume", "stored-conv"]));
    expect(args).not.toContain("--session-id");
  });
});

it("Claude exit resolves pending approvals and questions", async () => {
  const { events, turn } = await startTurn("s1");
  const outcome = turn.catch(() => undefined);
  emit({
    type: "control_request",
    request_id: "approval-exit",
    request: {
      subtype: "can_use_tool",
      tool_name: "Bash",
      input: { command: "rm file" },
    },
  });
  emit({
    type: "control_request",
    request_id: "question-exit",
    request: {
      subtype: "can_use_tool",
      tool_name: "AskUserQuestion",
      input: {
        questions: [{ question: "Proceed?", options: [{ label: "Yes" }] }],
      },
    },
  });
  await waitFor(() => events.some((event) => event.type === "question.asked"), "question");
  onExit!(1);
  await outcome;
  await waitFor(
    () =>
      events.some((event) => event.type === "approval.resolved") &&
      events.some((event) => event.type === "question.resolved"),
    "interaction cleanup",
  );
});

it("preserves the original control-request lineage after an asynchronous user decision", async () => {
  const { events, turn } = await startTurn("claude-causal");
  const frame = JSON.stringify({
    type: "control_request",
    request_id: "causal-permission",
    request: {
      subtype: "can_use_tool",
      tool_name: "Read",
      tool_use_id: "causal-read",
      input: { file_path: "/tmp/causal" },
    },
  });
  const inspect = nativeOutputFrame("claude-causal", frame, () => onLine!(frame));
  const asked = events.find((e) => e.type === "approval.requested")!;
  expect(asked).toBeDefined();
  expect(inspect().pendingCausalWork).toBeGreaterThan(0);
  const origin = getNativeOutputEventOrigin(asked);
  expect(origin).not.toBeNull();
  respondClaudeApproval("claude-causal", asked.requestId, "allow", asked.occurrenceId);
  await waitFor(
    () => events.some((e) => e.type === "approval.resolved"),
    "causal approval settlement",
  );
  expect(getNativeOutputEventOrigin(events.find((e) => e.type === "approval.resolved")!)).toBe(
    origin,
  );
  await vi.waitFor(() => expect(inspect().pendingCausalWork).toBe(0));
  emit({ type: "result", subtype: "success", session_id: "sess_1" });
  await turn;
});

it("parses a brace-heavy streamed Write input once on its original live tool", async () => {
  const { events, turn } = await startTurn("s1");
  emit({
    type: "stream_event",
    session_id: "sess_1",
    event: {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "toolu_large", name: "Write", input: {} },
    },
  });
  const parse = vi.spyOn(JSON, "parse");
  try {
    const delta = (partial_json: string) =>
      emit({
        type: "stream_event",
        session_id: "sess_1",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "input_json_delta", partial_json },
        },
      });
    delta('{"file_path":"a.ts","content":"');
    for (let index = 0; index < 500; index++) delta("}".repeat(20));
    expect(
      events.filter((event) => event.type === "tool.updated" && event.callId === "toolu_large"),
    ).toHaveLength(0);
    delta('"}');
    expect(
      events.filter((event) => event.type === "tool.updated" && event.callId === "toolu_large"),
    ).toHaveLength(1);
    expect(
      parse.mock.calls.filter(([text]) =>
        String(text).startsWith('{"file_path":"a.ts","content":"'),
      ),
    ).toHaveLength(1);
  } finally {
    parse.mockRestore();
  }
  emit({ type: "result", subtype: "success", session_id: "sess_1" });
  await turn;
});

it("opens the process first and sends the prompt only after the turn's gate", async () => {
  const prompts = () => parse().filter((message) => message.type === "user").length;
  let atGate: { processes: number; prompts: number } | undefined;
  const { turn } = await startTurn("s-gate", {
    beforePrompt: async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      atGate = { processes: spawned.length, prompts: prompts() };
    },
  });
  expect(atGate).toEqual({ processes: 1, prompts: 0 });
  expect(prompts()).toBe(1);
  emit({ type: "result", subtype: "success", session_id: "sess_1" });
  await turn;
});

it("fails the turn when Claude exits while the prompt waits for the gate", async () => {
  let gated = false;
  const failed = sendClaudeTurn({
    sessionId: "s-gate-exit",
    cwd: "/repo",
    model: "claude:claude-sonnet-5",
    modelSettings: {},
    runtimeMode: "supervised",
    text: "explore the codebase",
    attachments: [],
    beforePrompt: async () => {
      gated = true;
      onExit?.(1);
    },
    onEvent: () => {},
  });
  const rejected = expect(failed).rejects.toThrow();
  await waitFor(() => sent.length > 0, "initialize");
  emit({ type: "system", subtype: "init", session_id: "sess_1" });
  emit({
    type: "control_response",
    response: { subtype: "success", request_id: parse()[0]!.request_id },
  });
  await rejected;
  expect(gated).toBe(true);
  expect(parse().filter((message) => message.type === "user")).toHaveLength(0);
});

it("gives a delegated child the bykit hook, and a read-only child none", async () => {
  const command = '"/opt/bycoda/bin/bykit" hook claude';
  const accounts: (string | undefined)[] = [];
  configureClaudeBykitHook(async (accountId) => {
    accounts.push(accountId);
    return command;
  });
  const hooksOf = async (sessionId: string, modelSettings: Record<string, string>) => {
    const { turn } = await startTurn(sessionId, {
      modelSettings,
      providerAccountId: "account-work",
      privateDelegateHistory: true,
    });
    const args = spawned[spawned.length - 1];
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    return JSON.parse(args[args.indexOf("--settings") + 1]).hooks;
  };
  try {
    // The MCP scope of a child is about MCP servers. The hook is a local command.
    expect(await hooksOf("s-child-hook", { mcpScope: "bycoda" })).toEqual({
      PreToolUse: [{ matcher: "Bash|PowerShell|Grep", hooks: [{ type: "command", command }] }],
      PostToolUse: [{ matcher: "Bash|PowerShell|Grep", hooks: [{ type: "command", command }] }],
    });
    expect(accounts).toContain("account-work");
    expect(
      await hooksOf("s-read-only-child-hook", { mcpScope: "bycoda", nativeTools: "read-only" }),
    ).toBeUndefined();
  } finally {
    configureClaudeBykitHook(undefined);
  }
});

it("injects the launch-time bykit hook only when enabled and Claude hooks are allowed", async () => {
  let activeCommand: string | undefined = '"/opt/bycoda/bin/bykit" hook claude';
  configureClaudeBykitHook(async () => activeCommand);
  try {
    const first = await startTurn("s-bykit-hook");
    const firstArgs = spawned[spawned.length - 1];
    const firstSettings = JSON.parse(firstArgs[firstArgs.indexOf("--settings") + 1]);
    expect(firstSettings.hooks).toEqual({
      PreToolUse: [
        {
          matcher: "Bash|PowerShell|Grep",
          hooks: [{ type: "command", command: activeCommand }],
        },
      ],
      PostToolUse: [
        {
          matcher: "Bash|PowerShell|Grep",
          hooks: [{ type: "command", command: activeCommand }],
        },
      ],
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;

    // Turning bykit off respawns Claude without the hook in --settings.
    activeCommand = undefined;
    const second = await startTurn("s-bykit-hook");
    const secondArgs = spawned[spawned.length - 1];
    const secondSettings = JSON.parse(secondArgs[secondArgs.indexOf("--settings") + 1]);
    expect(secondSettings.hooks).toBeUndefined();
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await second.turn;

    // Disabling Claude hooks suppresses the bykit hook even when bykit is active.
    activeCommand = '"/opt/bycoda/bin/bykit" hook claude';
    acceptAgentDefaults({ agentDefaults: { version: 1, schemaVersion: 1, claudeHooks: false } });
    const third = await startTurn("s-bykit-hook");
    const thirdArgs = spawned[spawned.length - 1];
    const thirdSettings = JSON.parse(thirdArgs[thirdArgs.indexOf("--settings") + 1]);
    expect(thirdSettings.disableAllHooks).toBe(true);
    expect(thirdSettings.hooks).toBeUndefined();
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await third.turn;
  } finally {
    acceptAgentDefaults({ agentDefaults: { version: 1, schemaVersion: 1, claudeHooks: true } });
    configureClaudeBykitHook(undefined);
  }
});

it("asks for bykit reads only while bykit is on, also in a conversation that already runs", async () => {
  let active = true;
  configureClaudeBykitActive(async () => active);
  const answer = invokeProviderCommand.getMockImplementation()!;
  (invokeProviderCommand as ReturnType<typeof vi.fn>).mockImplementation(async (command: string) =>
    command === "harness_conversation_tools_bridge"
      ? { command: "node", args: ["host.mjs"] }
      : await answer(),
  );
  const commands = async () => {
    const { turn } = await startTurn("s-bykit-reads");
    const args = spawned[spawned.length - 1];
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    return JSON.stringify(JSON.parse(args[args.indexOf("--settings") + 1]).hooks);
  };
  try {
    expect(await commands()).toContain("pre-tool-hook claude --bykit");
    active = false;
    const off = await commands();
    expect(off).toContain("pre-tool-hook claude");
    expect(off).not.toContain("bykit");
  } finally {
    configureClaudeBykitActive(undefined);
    invokeProviderCommand.mockImplementation(answer);
  }
});

describe("skills and instructions of a launch", () => {
  const offered = {
    addDir: "/views/a/bycoda-skills",
    pluginDirs: ["/views/a/plugins/kit"],
    disabledPlugins: ["kit@market"],
    hiddenNames: ["kit:review"],
    offered: { "good-css": "good-css", "kit:plan": "kit:plan" } as Record<string, string>,
    key: "one",
  };
  const settingsOf = (args: string[]) => JSON.parse(args[args.indexOf("--settings") + 1]);
  const finish = async (turn: Promise<void>) => {
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  };
  afterEach(() => resetClaudeSkillsForTest());

  it("starts Claude with the Host's skill list and resumes with the new one after a change", async () => {
    const missing: string[][] = [];
    let current = offered;
    configureClaudeSkills({
      prepare: async () => current,
      observed: (report) => missing.push(report.missing),
    });
    const options = { installedSkills: [{ name: "good-css", path: "/s/good-css/SKILL.md" }] };
    const first = await startTurn("s-skills", options);
    const args = spawned[spawned.length - 1];
    expect(args.join(" ")).toContain(
      "--add-dir /views/a/bycoda-skills --plugin-dir /views/a/plugins/kit",
    );
    expect(settingsOf(args)).toMatchObject({
      enabledPlugins: { "kit@market": false },
      skillOverrides: { "kit:review": "off" },
    });
    // Only what Claude lists is reported as reachable.
    emit({ type: "system", subtype: "init", session_id: "sess_1", skills: ["good-css"] });
    expect(missing[missing.length - 1]).toEqual(["kit:plan"]);
    expect(getReportedCommands("s-skills")).toEqual([
      { name: "good-css", kind: "skill", enabled: true },
    ]);
    await finish(first.turn);

    // The same list keeps the running process; a changed one restarts it on the next message.
    const starts = spawned.length;
    const users = () => parse().filter((message) => message.type === "user").length;
    const before = users();
    const second = sendClaudeTurn({
      sessionId: "s-skills",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "supervised",
      ...options,
      text: "again",
      onEvent: () => undefined,
    });
    await waitFor(() => users() > before, "second prompt");
    await finish(second);
    expect(spawned).toHaveLength(starts);
    current = { ...offered, offered: {}, key: "two" };
    await finish((await startTurn("s-skills", options)).turn);
    expect(spawned).toHaveLength(starts + 1);
    expect(spawned[spawned.length - 1]).toContain("--resume");
  });

  it("does not start a turn when a disabled skill could not be taken away", async () => {
    configureClaudeSkills({ prepare: async () => Promise.reject(new Error("view is locked")) });
    const starts = spawned.length;
    await expect(
      sendClaudeTurn({
        sessionId: "s-skills-locked",
        cwd: "/repo",
        model: "claude:claude-sonnet-5",
        runtimeMode: "supervised",
        installedSkills: [],
        text: "go",
        onEvent: () => undefined,
      }),
    ).rejects.toThrow("view is locked");
    expect(spawned).toHaveLength(starts);
  });

  it("gives Claude the memory text as a file and takes it away on the next message", async () => {
    configureClaudeSkills({
      prepare: async () => offered,
      memoryDir: async (text) => `/views/${text.length}`,
    });
    const launch = async (launchMemory: string) => {
      await finish((await startTurn("s-memory", { launchMemory })).turn);
      return spawned[spawned.length - 1];
    };
    const on = await launch("Use bykit.");
    expect(on.join(" ")).toContain("--add-dir /views/10");
    expect(settingsOf(on)).toMatchObject({
      env: { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: "1" },
    });
    const off = await launch("");
    expect(off).toContain("--resume");
    expect(off.join(" ")).not.toContain("/views/10");
    expect(settingsOf(off).env).toBeUndefined();
  });

  it("keeps the memory text when the Host cannot write its file", async () => {
    configureClaudeSkills({
      prepare: async () => offered,
      memoryDir: async () => Promise.reject(new Error("disk is full")),
    });
    await finish((await startTurn("s-memory-lost", { launchMemory: "Use bykit." })).turn);
    const args = spawned[spawned.length - 1];
    expect(args[args.indexOf("--append-system-prompt") + 1]).toContain("Use bykit.");
  });

  it("keeps memory files of the owner's extra folders out, except around the project", () => {
    const memory = claudeMemoryExcludes("C:\\work\\app", [
      "C:\\work",
      "C:\\work\\app\\web",
      "D:\\docs",
    ]);
    expect(memory).toEqual([
      "D:/docs/CLAUDE.md",
      "D:/docs/CLAUDE.local.md",
      "D:/docs/.claude/CLAUDE.md",
      "D:/docs/.claude/rules/**",
    ]);
  });

  it("replaces recorded start instructions on a resume only when they changed", async () => {
    const launch = async (launchInstructions: string, effort: string) => {
      const { turn } = await startTurn("s-snapshot", {
        launchInstructions,
        modelSettings: { effort },
      });
      await finish(turn);
      return spawned[spawned.length - 1];
    };
    expect(await launch("Use bykit.", "low")).not.toContain("--system-prompt-snapshot");
    // Claude still holds this exact text, so its cached prompt stays in use.
    expect(await launch("Use bykit.", "high")).not.toContain("--system-prompt-snapshot");
    const off = await launch("", "high");
    expect(off.slice(off.indexOf("--system-prompt-snapshot"))[1]).toBe("off");
    expect(off).not.toContain("--append-system-prompt");
  });
});
