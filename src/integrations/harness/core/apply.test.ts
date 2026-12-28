import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newSession, type Session } from "../../../features/sessions/model/session";
import { planTurnKey } from "../../../features/sessions/model/plan";
import { changedBlocks } from "../../../features/sessions/model/blockChanges";
import { previewFromTool, streamDeltaFromEvent } from "../providers/claude/claudeProtocol";
import { snapshotRemainder } from "./streamText";
import {
  appendUser,
  applyHarnessEvent,
  applyHarnessEvents,
  appendSteerUser,
  promoteLastAssistantToPlan,
  setQuestionAnswerSource,
  stopStreaming,
} from "./apply";
import type { HarnessEvent } from "./types";
import { planComposerSwitch, withHarnessChoice } from "../../../features/sessions/model/handoff";

let now = 0;

it("keeps late Workflow subagent steps under their owning call without ending current prose", () => {
  const before: Session = {
    ...newSession("claude", "/repo"),
    blocks: [
      { id: "workflow", role: "tool", text: "Workflow", tool: { callId: "workflow-call" } },
      { id: "next-user", role: "user", text: "Next task" },
      { id: "prose", role: "assistant", text: "Current stream", streaming: true },
    ],
  };
  const workflow = { callId: "workflow-call", phase: "Review" };
  const status = {
    type: "tool.updated",
    callId: "workflow-child",
    kind: "agent",
    title: "Reviewer",
    status: "completed",
    workflow,
  } as const;
  const step = {
    type: "agent.step",
    callId: "workflow-child",
    stepId: "report",
    kind: "message",
    text: "Done",
  } as const;
  const after = applyHarnessEvents(before, [status, step, status]);
  expect(after.blocks).toHaveLength(4);
  expect(after.blocks[1].agentRun).toMatchObject({ workflow, steps: [{ id: "report" }] });
  expect(after.blocks[3]).toBe(before.blocks[2]);
  expect(applyHarnessEvent(before, { ...status, workflow: { callId: "unrelated" } })).toBe(before);
});

it("retains cumulative provider metrics on the root turn without changing a clarification reply's author", () => {
  const root = {
      id: "metrics-root",
      role: "user" as const,
      text: "Assigned work",
      author: { kind: "task" as const, id: "task", name: "Worker", reason: "kickoff" },
    },
    reply = {
      id: "metrics-answer",
      role: "user" as const,
      text: "By topic",
      continuationOf: "metrics-root",
      author: {
        kind: "assistant" as const,
        name: "Assistant",
        jobId: "job",
        reason: "answer" as const,
        operationId: "exact-answer",
      },
    };
  const session = { ...newSession("claude", "/repo"), busy: true, blocks: [root, reply] },
    next = applyHarnessEvent(session, { type: "turn.metrics", inputTokens: 100, outputTokens: 50 });
  expect(next.blocks[0].turnMetrics).toEqual({ inputTokens: 100, outputTokens: 50 });
  expect(next.blocks[1].turnMetrics).toBeUndefined();
  expect(next.blocks[0].author).toEqual(root.author);
  expect(next.blocks[1].author).toEqual(reply.author);
});

describe("the model that answered a turn", () => {
  const turn = (id: string, name: string): Session => ({
    ...newSession("claude", "/repo"),
    blocks: [
      { id: "older", role: "user", text: "Before", turnModel: { harness: "claude", id, name } },
      { id: "root", role: "user", text: "Go", turnModel: { harness: "claude", id, name } },
      {
        id: "steer",
        role: "user",
        text: "Also this",
        continuationOf: "root",
        turnModel: { harness: "claude", id, name },
      },
    ],
  });
  const names = (session: Session) => session.blocks.map((block) => block.turnModel?.name);

  it("adds the version to a turn that started before the model list loaded", () => {
    const next = applyHarnessEvent(turn("claude:opus", "Claude Opus"), {
      type: "turn.model",
      model: "claude-opus-5-6-20261201",
    });
    expect(names(next)).toEqual(["Claude Opus", "Opus 5.6", "Opus 5.6"]);
    // Usage and retry read the id: it stays what the owner chose.
    expect(next.blocks[1].turnModel?.id).toBe("claude:opus");
  });

  it("names the model that stood in for the chosen one", () => {
    const next = applyHarnessEvent(turn("claude:opus-5-5", "Claude Opus 5.5"), {
      type: "turn.model",
      model: "claude-sonnet-5-6",
    });
    expect(names(next).at(-1)).toBe("Sonnet 5.6");
  });

  it.each([
    ["Claude Opus 5.6", "claude-opus-5-6"],
    ["Opus 5.6 (1M context)", "claude-opus-5-6"],
    ["Claude Opus", "<synthetic>"],
    ["My proxy model", "vendor/other-1"],
  ])("keeps %s when the reply comes from %s", (name, model) => {
    const before = turn("claude:opus", name);
    expect(applyHarnessEvent(before, { type: "turn.model", model })).toBe(before);
  });
});

it("accepts native goals only for the selected provider conversation and clears on native receipt", () => {
  const session = { ...newSession("codex", "/repo"), providerSessionId: "thread" };
  const goal = {
    provider: "codex" as const,
    providerSessionId: "thread",
    objective: "Ship",
    status: "active" as const,
  };
  const updated = applyHarnessEvent(session, {
    type: "session.goalChanged",
    providerSessionId: "thread",
    goal,
  });
  expect(updated.providerGoal).toEqual(goal);
  expect(
    applyHarnessEvent(updated, {
      type: "session.goalChanged",
      providerSessionId: "other",
      goal: null,
    }),
  ).toBe(updated);
  expect(
    applyHarnessEvent(updated, {
      type: "session.goalChanged",
      providerSessionId: "thread",
      goal: { ...goal, providerSessionId: "other" },
    }),
  ).toBe(updated);
  expect(
    applyHarnessEvent(updated, {
      type: "session.goalChanged",
      providerSessionId: "thread",
      goal: null,
    }).providerGoal,
  ).toBeUndefined();
  const foreign = { ...updated, harness: "claude" as const };
  expect(
    applyHarnessEvent(foreign, { type: "session.goalChanged", providerSessionId: "thread", goal }),
  ).toBe(foreign);
});

it("keeps a late outgoing Codex thread identity out of the newly selected Gemini provider", () => {
  const source = {
    ...newSession("codex", "/repo"),
    busy: true,
    model: "codex:gpt-6.1-sol",
    blocks: [{ id: "u", role: "user" as const, text: "Preserve this conversation" }],
    runningModelTarget: {
      harness: "codex" as const,
      model: "codex:gpt-6.1-sol",
      modelSettings: {},
    },
  };
  const plan = planComposerSwitch(source, "antigravity");
  if (plan.kind !== "arm") throw new Error("expected provider handoff");
  const selected = {
    ...withHarnessChoice(source, "antigravity", "antigravity:gemini-3.8-flash-high", {}),
    pendingSwitch: plan.pending,
  };
  const result = applyHarnessEvent(selected, {
    type: "session.providerBound",
    providerSessionId: "codex-late-thread",
  });
  expect(result.harness).toBe("antigravity");
  expect(result.model).toBe(selected.model);
  expect(result.providerSessionId).toBeUndefined();
  expect(result.pendingSwitch?.fromProviderSessionId).toBe("codex-late-thread");
  expect(result.blocks).toBe(source.blocks);
});

it.each(["pi", "antigravity"] as const)(
  "keeps next selected %s model/settings when the running Pi config changes",
  (harness) => {
    const selected = {
      ...newSession(harness, "/repo"),
      busy: true,
      model: harness === "pi" ? "pi:provider/next" : "antigravity:gemini-3.8-flash-high",
      modelSettings: { thinking: "high" },
      runningModelTarget: {
        harness: "pi" as const,
        model: "pi:provider/old",
        modelSettings: { thinking: "medium" },
      },
    };
    const result = applyHarnessEvent(selected, {
      type: "session.configChanged",
      model: "pi:provider/fallback",
      modelSettings: { thinking: "low" },
    });
    expect(result.harness).toBe(harness);
    expect(result.model).toBe(selected.model);
    expect(result.modelSettings).toEqual(selected.modelSettings);
    expect(result.runningModelTarget).toMatchObject({
      harness: "pi",
      model: "pi:provider/fallback",
      modelSettings: { thinking: "low" },
    });
  },
);

it("applies configChanged settings but ignores only a foreign model", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const original = { ...newSession("codex", "/repo"), modelSettings: { effort: "low" } };
  const result = applyHarnessEvent(original, {
    type: "session.configChanged",
    model: "claude:opus",
    modelSettings: { effort: "high" },
  });
  expect(result.model).toBe(original.model);
  expect(result.modelSettings).toEqual({ effort: "high" });
  expect(applyHarnessEvent(original, { type: "session.configChanged", model: "claude:opus" })).toBe(
    original,
  );
  expect(warn).toHaveBeenCalled();
  warn.mockRestore();
});

it("drops model-specific context capacity on provider model changes but retains usage", () => {
  const original = {
    ...newSession("pi", "/repo"),
    model: "pi:provider/old",
    context: { used: 100_000, window: 200_000 },
  };
  expect(
    applyHarnessEvent(original, { type: "session.configChanged", model: "pi:provider/new" }),
  ).toMatchObject({ model: "pi:provider/new", context: { used: 100_000 } });
  expect(
    applyHarnessEvent(original, {
      type: "session.configChanged",
      model: original.model,
      modelSettings: { thinking: "high" },
    }).context,
  ).toEqual(original.context);
});

it.each([
  ["repeated words", ["ha", "ha", "!"], "haha!"],
  ["indentation", ["  ", "  ", "print('x')"], "    print('x')"],
  ["prefix shaped chunks", ["a", "abc"], "aabc"],
] as const)(
  "preserves actual Claude %s deltas in ordinary and batched delivery",
  (_, chunks, expected) => {
    for (const role of ["assistant", "reasoning"] as const) {
      const events: HarnessEvent[] = chunks.map((text) => {
        const delta = streamDeltaFromEvent({
          event: {
            type: "content_block_delta",
            delta:
              role === "assistant"
                ? { type: "text_delta", text }
                : { type: "thinking_delta", thinking: text },
          },
        });
        expect(delta).toEqual({ kind: role, text });
        return {
          type: role === "assistant" ? "message.delta" : "reasoning.delta",
          text: delta!.text,
        };
      });
      events.push({ type: role === "assistant" ? "message.completed" : "reasoning.completed" });
      expect(events.reduce(applyHarnessEvent, newSession("claude", "/tmp")).blocks[0].text).toBe(
        expected,
      );
      expect(applyHarnessEvents(newSession("claude", "/tmp"), events).blocks[0].text).toBe(
        expected,
      );
    }
  },
);

it.each(["...", " — ", "!!!"])(
  "drops punctuation-only assistant streams (%s) without removing user messages",
  (text) => {
    const session = {
      ...newSession("claude", "/repo"),
      blocks: [
        { id: "u", role: "user" as const, text },
        { id: "a", role: "assistant" as const, text, streaming: true },
      ],
    };
    expect(stopStreaming(session).blocks.map((block) => block.id)).toEqual(["u"]);
    const completed = applyHarnessEvent(session, { type: "message.completed" });
    expect(completed.blocks.map((block) => block.id)).toEqual(["u"]);
    expect(changedBlocks(session.blocks, completed.blocks)?.get("a")).toBeNull();
  },
);

it.each(["✅", "はい。", "1", "=", "Done."])(
  "preserves meaningful assistant output (%s)",
  (text) => {
    const session = {
      ...newSession("claude", "/repo"),
      blocks: [{ id: "a", role: "assistant" as const, text, streaming: true }],
    };
    expect(stopStreaming(session).blocks[0].text).toBe(text);
  },
);

beforeEach(() => {
  now = 0;
  vi.spyOn(Date, "now").mockImplementation(() => now);
});

afterEach(() => {
  vi.restoreAllMocks();
});

it("keeps retained code through result updates and persisted history", () => {
  const preview = previewFromTool("Write", { file_path: "app.ts", content: "saved-code-marker" });
  let session = applyHarnessEvent(newSession("claude", "/repo"), {
    type: "tool.started",
    callId: "write-code",
    title: "Write app.ts",
    kind: "write",
    preview,
  });
  session = applyHarnessEvent(session, {
    type: "tool.updated",
    callId: "write-code",
    status: "completed",
    detail: "File written",
  });
  expect(session.blocks[0].tool?.preview?.inspection).toEqual({
    kind: "content",
    text: "saved-code-marker",
  });
});

it("budgets subagent code inputs even before tool output arrives", () => {
  let session = applyHarnessEvent(newSession("claude", "/repo"), {
    type: "tool.started",
    callId: "writer",
    title: "Writer",
    kind: "agent",
  });
  for (let index = 0; index < 8; index++) {
    session = applyHarnessEvent(session, {
      type: "agent.step",
      callId: "writer",
      stepId: `edit-${index}`,
      kind: "tool",
      text: "Write app.ts",
      preview: { kind: "write", inspection: { kind: "content", text: "x".repeat(24_000) } },
    });
  }
  const steps = session.blocks[0].agentRun!.steps;
  expect(
    steps.reduce((sum, step) => sum + (step.preview?.inspection?.text.length ?? 0), 0),
  ).toBeLessThanOrEqual(64_000);
  expect(steps[0].preview?.inspection?.truncated).toBe(true);
});

describe("background work", () => {
  it("tracks what a yielded turn waits on and drops it when the turn ends", () => {
    let session = appendUser(newSession("claude", "/tmp"), "hi");
    session = applyHarnessEvent(session, {
      type: "background.updated",
      tasks: ["npm test"],
    });
    expect(session.backgroundTasks).toEqual(["npm test"]);

    session = applyHarnessEvent(session, {
      type: "background.updated",
      tasks: [],
    });
    expect(session.backgroundTasks).toBeUndefined();

    session = applyHarnessEvent(session, {
      type: "background.updated",
      tasks: ["npm run dev"],
    });
    session = stopStreaming(session);
    expect(session.backgroundTasks).toBeUndefined();
  });

  it("promotes an existing in-flight tool to background on tool.updated without dropping it", () => {
    let session = appendUser(newSession("antigravity", "/tmp"), "deploy");
    session = applyHarnessEvent(session, {
      type: "tool.updated",
      callId: "bg-1",
      title: "Ship images",
      kind: "execute",
      status: "in_progress",
    });
    expect(session.blocks[1]?.tool?.background).toBeUndefined();

    session = applyHarnessEvent(session, {
      type: "tool.updated",
      callId: "bg-1",
      background: true,
    });
    expect(session.blocks[1]?.tool?.background).toBe(true);
    expect(session.blocks[1]?.tool?.status).toBe("in_progress");
    expect(session.blocks[1]?.tool?.title).toBe("Ship images");
  });
});

describe("turn duration", () => {
  it("records the selected provider and model on a user turn", () => {
    const session = appendUser(newSession("claude", "/tmp", "claude:opus-5"), "hi");
    expect(session.blocks[0]?.turnModel).toEqual({
      harness: "claude",
      id: "claude:opus-5",
      name: "Claude Opus 5",
    });
  });

  it("stamps how long the agent worked when the turn ends", () => {
    now = 1_000;
    let session = appendUser(newSession("cursor", "/tmp"), "hi");
    session = applyHarnessEvent(session, { type: "turn.started" });
    expect(session.busy).toBe(true);
    expect(session.blocks[0]?.startedAt).toBe(1_000);
    expect(session.blocks[0]?.durationMs).toBeUndefined();

    now = 26_000;
    session = stopStreaming(session);
    expect(session.busy).toBe(false);
    expect(session.blocks[0]?.durationMs).toBe(25_000);
  });

  it("does not overwrite a duration already recorded", () => {
    now = 1_000;
    let session = appendUser(newSession("cursor", "/tmp"), "hi");
    session = applyHarnessEvent(session, { type: "turn.started" });
    now = 5_000;
    session = stopStreaming(session);
    now = 90_000;
    session = stopStreaming(session);
    expect(session.blocks[0]?.durationMs).toBe(4_000);
  });

  it("records duration when the turn errors", () => {
    now = 1_000;
    let session = appendUser(newSession("cursor", "/tmp"), "hi");
    session = applyHarnessEvent(session, { type: "turn.started" });
    now = 8_000;
    session = applyHarnessEvent(session, {
      type: "session.error",
      message: "boom",
    });
    expect(session.busy).toBe(false);
    expect(session.blocks[0]?.durationMs).toBe(7_000);
  });

  it("marks orphaned subagent work failed when the provider dies", () => {
    let session = appendUser(newSession("codex", "/tmp"), "delegate it");
    session = applyHarnessEvent(session, {
      type: "tool.started",
      callId: "agent-1",
      title: "Inspect auth",
      kind: "agent",
      status: "in_progress",
    });
    session = applyHarnessEvent(session, {
      type: "session.error",
      message: "Codex app-server exited",
    });

    expect(session.busy).toBe(false);
    expect(session.blocks.find((block) => block.tool?.callId === "agent-1")).toMatchObject({
      streaming: false,
      tool: { kind: "agent", status: "failed" },
    });
    expect(session.blocks.at(-1)).toMatchObject({
      role: "system",
      text: "Codex app-server exited",
      notice: "error",
    });
  });
});

describe("approval lifetime", () => {
  function waitingForApproval() {
    let session = appendUser(newSession("codex", "/tmp"), "check it");
    session = applyHarnessEvent(session, {
      type: "tool.started",
      callId: "shell-1",
      title: "Run npm test",
      kind: "execute",
      status: "pending",
    });
    return applyHarnessEvent(session, {
      type: "approval.requested",
      requestId: 7,
      callId: "shell-1",
      title: "Run npm test",
      kind: "execute",
    });
  }

  it("cancels an unresolved request when its turn stops", () => {
    const session = stopStreaming(waitingForApproval());
    const tool = session.blocks.find((block) => block.tool?.callId === "shell-1");

    expect(session.busy).toBe(false);
    expect(tool).toMatchObject({
      streaming: false,
      tool: { status: "cancelled" },
      approval: { requestId: 7, decided: "cancelled" },
    });
  });

  it("cancels a stale request before a later turn is appended", () => {
    const stale = { ...waitingForApproval(), busy: false };
    const session = appendUser(stale, "continue");
    const tool = session.blocks.find((block) => block.tool?.callId === "shell-1");

    expect(tool?.approval).toEqual({
      ...stale.blocks.find((block) => block.tool?.callId === "shell-1")!.approval,
      decided: "cancelled",
    });
    expect(session.blocks.at(-1)).toMatchObject({
      role: "user",
      text: "continue",
    });
  });
});

describe("streamed markdown", () => {
  it("keeps heading breaks, tables, and doubled letters", () => {
    const chunks = [
      "# Result",
      "\n",
      "\n",
      "book",
      "keeper..\n",
      "\n",
      "| a | b |\n",
      "| --- | --- |\n",
      "| 1 | 2 |",
    ];
    const session = chunks.reduce(
      (current, text) => applyHarnessEvent(current, { type: "message.delta", text }),
      newSession("pi", "/tmp"),
    );
    expect(session.blocks[0]?.text).toBe(chunks.join(""));
  });

  it("stores generated images as standalone blocks without assistant text", () => {
    const session = applyHarnessEvent(newSession("codex", "/tmp"), {
      type: "image.generated",
      itemId: "image_1",
      path: "/app-data/generated-images/image.png",
      name: "generated-image",
      mimeType: "image/png",
      size: 8,
      alt: "A clean product photo",
    });

    expect(session.blocks).toMatchObject([
      {
        role: "image",
        text: "",
        image: {
          path: "/app-data/generated-images/image.png",
          name: "generated-image",
          mimeType: "image/png",
          size: 8,
          alt: "A clean product photo",
        },
      },
    ]);
  });

  it("reserves the original image block through intervening reply text and delivery", () => {
    const start = { type: "image.generationStarted", itemId: "image_1", aspectRatio: 0.8 } as const;
    const running = applyHarnessEvent(newSession("codex", "/tmp"), start);
    expect(applyHarnessEvent(running, start)).toBe(running);
    const reply = applyHarnessEvent(running, { type: "message.delta", text: "Here it comes." });
    const result = {
      type: "image.generated",
      itemId: "image_1",
      path: "/tmp/image.png",
      name: "image",
      mimeType: "image/png",
      size: 8,
    } as const;
    const finished = applyHarnessEvent(reply, result);
    expect(finished.blocks).toMatchObject([
      {
        id: running.blocks[0].id,
        role: "image",
        imageGeneration: { itemId: "image_1", aspectRatio: 0.8, status: "completed" },
        image: { path: result.path },
      },
      { role: "assistant", text: "Here it comes.", streaming: true },
    ]);
    expect(changedBlocks(reply.blocks, finished.blocks)?.get(running.blocks[0].id)).toBe(
      finished.blocks[0],
    );
    expect(applyHarnessEvent(finished, result)).toBe(finished);
  });

  it("settles only the matching failed image and stops any pending images when the turn stops", () => {
    const running = applyHarnessEvents(newSession("codex", "/tmp"), [
      { type: "image.generationStarted", itemId: "first" },
      { type: "image.generationStarted", itemId: "second" },
    ]);
    const failed = applyHarnessEvent(running, {
      type: "image.generationEnded",
      itemId: "first",
      status: "failed",
    });
    expect(failed.blocks.map((block) => block.imageGeneration?.status)).toEqual([
      "failed",
      "running",
    ]);
    expect(stopStreaming(failed).blocks.map((block) => block.imageGeneration?.status)).toEqual([
      "failed",
      "stopped",
    ]);
    const turnError = applyHarnessEvent(failed, { type: "session.error", message: "Turn failed" });
    expect(turnError.blocks[1].imageGeneration?.status).toBe("failed");
  });

  it("does not double an assistant block when a completed snapshot repeats it", () => {
    let session = newSession("claude", "/tmp");
    session = applyHarnessEvent(session, {
      type: "message.delta",
      text: "I'll read the file",
    });
    session = applyHarnessEvent(session, {
      type: "message.delta",
      text: snapshotRemainder(session.blocks[0].text, "I'll read the file"),
    });
    expect(session.blocks).toHaveLength(1);
    expect(session.blocks[0]?.text).toBe("I'll read the file");
  });

  it("keeps a status that the reader must not miss as a notice", () => {
    const session = applyHarnessEvent(newSession("omp", "/tmp"), {
      type: "status",
      text: "No undo point",
      notice: "info",
    });
    expect(session.blocks).toMatchObject([
      { role: "system", text: "No undo point", notice: "info" },
    ]);
  });

  it("continues open prose through status rows, then completes it", () => {
    let session = newSession("omp", "/tmp");
    session = applyHarnessEvent(session, { type: "message.delta", text: "contributor（" });
    const id = session.blocks[0].id;
    session = applyHarnessEvent(session, { type: "status", text: "Advisor reviewed this turn" });
    session = applyHarnessEvent(session, { type: "message.delta", text: "邮箱归属链已验证）" });
    expect(session.blocks.map((block) => block.text)).toEqual([
      "contributor（邮箱归属链已验证）",
      "Advisor reviewed this turn",
    ]);
    expect(session.blocks[0]).toMatchObject({ id, streaming: true });
    session = applyHarnessEvent(session, { type: "message.completed" });
    session = applyHarnessEvent(session, { type: "message.delta", text: "Next message." });
    expect(session.blocks[0].streaming).toBe(false);
    expect(session.blocks[2]).toMatchObject({ role: "assistant", text: "Next message." });
  });

  it("keeps adjacent completed assistant messages in separate blocks", () => {
    let session = newSession("codex", "/tmp");
    session = applyHarnessEvent(session, {
      type: "message.delta",
      text: "- update the notes and commit",
    });
    session = applyHarnessEvent(session, { type: "message.completed" });
    session = applyHarnessEvent(session, {
      type: "message.delta",
      text: "Connect returned an empty file for one image.",
    });
    session = applyHarnessEvent(session, { type: "message.completed" });

    expect(session.blocks).toMatchObject([
      {
        role: "assistant",
        text: "- update the notes and commit",
        streaming: false,
      },
      {
        role: "assistant",
        text: "Connect returned an empty file for one image.",
        streaming: false,
      },
    ]);
    expect(session.blocks[0].id).not.toBe(session.blocks[1].id);
  });

  it.each([false, true])(
    "seals open prose at an interjection, with preceding status: %s",
    (status) => {
      let session = newSession("omp", "/tmp");
      session = applyHarnessEvent(session, { type: "message.delta", text: "contributor（" });
      const id = session.blocks[0].id;
      if (status) session = applyHarnessEvent(session, { type: "status", text: "Reviewed" });
      session = applyHarnessEvent(session, {
        type: "interjection",
        text: "Review",
        customType: "advisor",
      });
      expect(session.blocks[0]).toMatchObject({ id, streaming: false });
      session = applyHarnessEvent(session, { type: "message.delta", text: "邮箱归属链已验证）" });
      expect(session.blocks.map((block) => block.text)).toEqual([
        "contributor（",
        ...(status ? ["Reviewed"] : []),
        "Review",
        "邮箱归属链已验证）",
      ]);
      expect(session.blocks.at(-1)).toMatchObject({ role: "assistant", streaming: true });
      expect(session.blocks.at(-1)!.id).not.toBe(id);
    },
  );

  it("does not resume a sealed assistant through status after an interjection", () => {
    let session = newSession("omp", "/tmp");
    session = applyHarnessEvent(session, { type: "message.delta", text: "First." });
    const id = session.blocks[0].id;
    session = applyHarnessEvent(session, {
      type: "interjection",
      text: "Review",
      customType: "advisor",
    });
    session = applyHarnessEvent(session, { type: "status", text: "Advisor reviewed this turn" });
    session = applyHarnessEvent(session, { type: "message.delta", text: "Second." });
    expect(session.blocks.map((block) => block.text)).toEqual([
      "First.",
      "Review",
      "Advisor reviewed this turn",
      "Second.",
    ]);
    expect(session.blocks[0]).toMatchObject({ id, streaming: false, text: "First." });
    expect(session.blocks.at(-1)!.id).not.toBe(id);
  });

  it("keeps stacked interjections as hard boundaries", () => {
    let session = newSession("omp", "/tmp");
    session = applyHarnessEvent(session, { type: "message.delta", text: "First." });
    session = applyHarnessEvent(session, {
      type: "interjection",
      text: "One",
      customType: "advisor",
    });
    session = applyHarnessEvent(session, {
      type: "interjection",
      text: "Two",
      customType: "advisor",
    });
    session = applyHarnessEvent(session, { type: "message.delta", text: "Second." });
    expect(session.blocks.map((block) => [block.role, block.text])).toEqual([
      ["assistant", "First."],
      ["system", "One"],
      ["system", "Two"],
      ["assistant", "Second."],
    ]);
  });

  it("seals open reasoning at an interjection", () => {
    let session = newSession("omp", "/tmp");
    session = applyHarnessEvent(session, { type: "reasoning.delta", text: "Think" });
    const id = session.blocks[0].id;
    session = applyHarnessEvent(session, {
      type: "interjection",
      text: "Review",
      customType: "advisor",
    });
    session = applyHarnessEvent(session, { type: "reasoning.delta", text: " more" });
    expect(session.blocks[0]).toMatchObject({ id, text: "Think", streaming: false });
    expect(session.blocks.at(-1)).toMatchObject({
      role: "reasoning",
      text: " more",
      streaming: true,
    });
    expect(session.blocks.at(-1)!.id).not.toBe(id);
  });

  it("continues open prose through many status rows", () => {
    let session = newSession("omp", "/tmp");
    session = applyHarnessEvent(session, { type: "message.delta", text: "Hel" });
    const id = session.blocks[0].id;
    for (const text of ["A", "B", "C", "D", "E"]) {
      session = applyHarnessEvent(session, { type: "status", text });
    }
    session = applyHarnessEvent(session, { type: "message.delta", text: "lo" });
    expect(session.blocks[0]).toMatchObject({ id, text: "Hello", streaming: true });
    expect(session.blocks.filter((block) => block.role === "system")).toHaveLength(5);
  });

  it("continues reasoning across status but seals it when a tool starts", () => {
    let session = newSession("omp", "/tmp");
    session = applyHarnessEvent(session, { type: "reasoning.delta", text: "Think" });
    session = applyHarnessEvent(session, { type: "status", text: "Reviewing" });
    session = applyHarnessEvent(session, { type: "reasoning.delta", text: " more" });
    expect(session.blocks[0]).toMatchObject({ text: "Think more", streaming: true });
    session = applyHarnessEvent(session, { type: "tool.started", callId: "call", title: "Read" });
    expect(session.blocks[0].streaming).toBe(false);
    session = applyHarnessEvent(session, { type: "status", text: "Waiting" });
    session = applyHarnessEvent(session, {
      type: "tool.updated",
      callId: "call",
      status: "completed",
    });
    expect(session.blocks.filter((block) => block.role === "tool")).toMatchObject([
      { streaming: false, tool: { callId: "call", status: "completed" } },
    ]);
    session = applyHarnessEvent(session, { type: "reasoning.delta", text: "New thought" });
    expect(session.blocks.at(-1)).toMatchObject({ role: "reasoning", text: "New thought" });
  });
});

describe("appendSteerUser", () => {
  it("continues the open assistant message through steer and starts fresh after completion", () => {
    let session = appendUser(newSession("codex", "/tmp"), "Start");
    session = applyHarnessEvent(session, { type: "message.delta", text: "Mes" });
    const original = session.blocks[1].id;
    session = appendSteerUser(session, "First steer");
    session = appendSteerUser(session, "Second steer");
    session = applyHarnessEvent(session, { type: "message.delta", text: "ajları aldım." });
    session = applyHarnessEvent(session, { type: "message.completed" });
    session = applyHarnessEvent(session, { type: "message.delta", text: "A separate answer." });

    expect(session.blocks.map((block) => block.text)).toEqual([
      "Start",
      "Mesajları aldım.",
      "First steer",
      "Second steer",
      "A separate answer.",
    ]);
    expect(session.blocks[1]).toMatchObject({ id: original, streaming: false });
  });

  it("appends a user message without sealing an in-flight assistant block", () => {
    let session = appendUser(newSession("cursor", "/tmp"), "build it");
    session = applyHarnessEvent(session, {
      type: "message.delta",
      text: "Working on it",
    });
    expect(session.blocks[1]?.streaming).toBe(true);

    session = appendSteerUser(session, "focus on tests");
    expect(session.blocks).toHaveLength(3);
    expect(session.blocks[1]?.streaming).toBe(true);
    expect(session.blocks[2]).toMatchObject({
      role: "user",
      text: "focus on tests",
      turnModel: {
        harness: "cursor",
        id: session.model,
      },
    });
    expect(session.blocks[2]?.startedAt).toBeUndefined();
    expect(session.busy).toBe(true);
  });

  it("keeps a note card on a steered user turn", () => {
    let session = appendUser(newSession("cursor", "/tmp"), "build it");
    session = appendSteerUser(session, "hi", [], {
      noteCard: { id: "n1", slug: "overview", title: "Overview" },
    });
    expect(session.blocks[1]).toMatchObject({
      role: "user",
      text: "hi",
      noteCard: { id: "n1", slug: "overview", title: "Overview" },
    });
  });
});

describe("usage limits", () => {
  it("records when a limited turn can resume", () => {
    const limited = applyHarnessEvent(newSession("codex", "/tmp"), {
      type: "usage.limited",
      resetsAt: 5_000,
    });
    expect(limited.usageLimit).toEqual({
      resetsAt: 5_000,
      resumeAtReset: true,
    });
    expect(
      applyHarnessEvent(newSession("codex", "/tmp"), { type: "usage.limited" }).usageLimit,
    ).toEqual({ resumeAtReset: true });
  });

  it("leaves the notice unarmed when resume at reset is off", () => {
    vi.stubGlobal("localStorage", { getItem: () => "0" });
    try {
      expect(
        applyHarnessEvent(newSession("codex", "/tmp"), {
          type: "usage.limited",
          resetsAt: 5_000,
        }).usageLimit,
      ).toEqual({ resetsAt: 5_000, resumeAtReset: false });
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("keeps the choice already made when the limit is reported again", () => {
    const cancelled = {
      ...newSession("codex", "/tmp"),
      usageLimit: { resumeAtReset: false },
    };
    expect(
      applyHarnessEvent(cancelled, { type: "usage.limited", resetsAt: 9_000 }).usageLimit,
    ).toEqual({ resetsAt: 9_000, resumeAtReset: false });
  });

  it("uses the caller's setting when it cannot read the desktop's", () => {
    expect(
      applyHarnessEvent(
        newSession("codex", "/tmp"),
        { type: "usage.limited", resetsAt: 5_000 },
        { resumeAtReset: false },
      ).usageLimit,
    ).toEqual({ resetsAt: 5_000, resumeAtReset: false });
  });
});

describe("status blocks", () => {
  it("keeps one row when the same status repeats", () => {
    let session = appendUser(newSession("claude", "/tmp"), "go");
    session = applyHarnessEvent(session, {
      type: "status",
      text: "Retrying in 3s",
    });
    session = applyHarnessEvent(session, {
      type: "status",
      text: "Retrying in 3s",
    });
    const system = session.blocks.filter((block) => block.role === "system");
    expect(system).toHaveLength(1);
    expect(system[0]?.text).toBe("Retrying in 3s");
  });

  it("still appends a status that differs from the last one", () => {
    let session = appendUser(newSession("claude", "/tmp"), "go");
    session = applyHarnessEvent(session, { type: "status", text: "Retrying" });
    session = applyHarnessEvent(session, {
      type: "status",
      text: "Compacting",
    });
    expect(session.blocks.filter((block) => block.role === "system")).toHaveLength(2);
  });

  it("ignores blank status text", () => {
    let session = appendUser(newSession("claude", "/tmp"), "go");
    session = applyHarnessEvent(session, { type: "status", text: "  " });
    expect(session.blocks.some((block) => block.role === "system")).toBe(false);
  });

  it("updates a keyed status in place for the rest of the turn", () => {
    let session = appendUser(newSession("pi", "/tmp"), "go");
    session = applyHarnessEvent(session, {
      type: "status",
      key: "caveman",
      text: "⠋ caveman level: ULTRA",
    });
    const id = session.blocks[1]?.id;
    session = applyHarnessEvent(session, {
      type: "message.delta",
      text: "Working.",
    });
    for (const frame of ["⠙", "⠹", "⠸"]) {
      session = applyHarnessEvent(session, {
        type: "status",
        key: "caveman",
        text: `${frame} caveman level: ULTRA`,
      });
    }
    expect(session.blocks.map((block) => [block.role, block.text])).toEqual([
      ["user", "go"],
      ["system", "⠸ caveman level: ULTRA"],
      ["assistant", "Working."],
    ]);
    expect(session.blocks[1]).toMatchObject({ id, statusKey: "caveman" });
    expect(session.blocks[2]?.streaming).toBe(true);
  });

  it("removes a keyed status when its text is cleared", () => {
    let session = appendUser(newSession("pi", "/tmp"), "go");
    session = applyHarnessEvent(session, {
      type: "status",
      key: "caveman",
      text: "caveman level: ULTRA",
    });
    session = applyHarnessEvent(session, {
      type: "status",
      key: "caveman",
      text: " ",
    });
    expect(session.blocks.map((block) => block.role)).toEqual(["user"]);
  });

  it("keeps one row per status key", () => {
    let session = appendUser(newSession("pi", "/tmp"), "go");
    session = applyHarnessEvent(session, {
      type: "status",
      key: "caveman",
      text: "caveman level: ULTRA",
    });
    session = applyHarnessEvent(session, {
      type: "status",
      key: "ponytail",
      text: "ponytail: FULL",
    });
    session = applyHarnessEvent(session, {
      type: "status",
      key: "caveman",
      text: "caveman level: LITE",
    });
    expect(
      session.blocks.filter((block) => block.role === "system").map((block) => block.text),
    ).toEqual(["caveman level: LITE", "ponytail: FULL"]);
  });

  it("starts a new keyed status row in the next turn", () => {
    let session = appendUser(newSession("pi", "/tmp"), "go");
    session = applyHarnessEvent(session, {
      type: "status",
      key: "caveman",
      text: "caveman level: ULTRA",
    });
    session = appendUser(session, "again");
    session = applyHarnessEvent(session, {
      type: "status",
      key: "caveman",
      text: "caveman level: LITE",
    });
    expect(session.blocks.map((block) => block.text)).toEqual([
      "go",
      "caveman level: ULTRA",
      "again",
      "caveman level: LITE",
    ]);
  });
});

describe("interjection blocks", () => {
  it("keeps a boundary between completed assistant messages", () => {
    let session = appendUser(newSession("pi", "/tmp"), "go");
    session = applyHarnessEvent(session, {
      type: "message.delta",
      text: "Complete answer.",
    });
    session = applyHarnessEvent(session, { type: "message.completed" });
    session = applyHarnessEvent(session, {
      type: "interjection",
      text: "Check the fallback.",
      customType: "advisor",
    });
    session = applyHarnessEvent(session, {
      type: "message.delta",
      text: "Checked.",
    });

    expect(session.blocks.slice(1)).toMatchObject([
      { role: "assistant", text: "Complete answer.", streaming: false },
      { role: "system", interjection: { customType: "advisor" } },
      { role: "assistant", text: "Checked.", streaming: true },
    ]);
  });

  it("appends every interjection as a distinct persisted boundary", () => {
    let session = appendUser(newSession("pi", "/tmp"), "go");
    session = applyHarnessEvent(session, {
      type: "interjection",
      text: "Check the fallback.",
      customType: "advisor",
      severity: "concern",
    });
    session = applyHarnessEvent(session, {
      type: "interjection",
      text: "Check the fallback.",
      customType: "advisor",
      severity: "concern",
    });

    const interjections = session.blocks.filter((block) => block.interjection);
    expect(interjections).toHaveLength(2);
    expect(interjections[0]).toMatchObject({
      role: "system",
      text: "Check the fallback.",
      interjection: { customType: "advisor", severity: "concern" },
    });
  });
});

describe("task list updates", () => {
  it("updates one structured checklist instead of appending plan cards", () => {
    let session = appendUser(newSession("codex", "/tmp"), "fix it");
    session = applyHarnessEvent(session, {
      type: "tasks.updated",
      key: "turn_1",
      explanation: "Starting with the regression.",
      items: [
        { text: "Inspect", status: "in_progress" },
        { text: "Verify", status: "pending" },
      ],
    });
    const taskId = session.blocks.find((block) => block.role === "tasks")?.id;

    session = applyHarnessEvent(session, {
      type: "tool.started",
      callId: "call_1",
      title: "Read src/App.tsx",
    });
    session = applyHarnessEvent(session, {
      type: "tasks.updated",
      key: "turn_1",
      items: [
        { text: "Inspect", status: "completed" },
        { text: "Verify", status: "in_progress" },
      ],
    });

    const tasks = session.blocks.filter((block) => block.role === "tasks");
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      id: taskId,
      text: "[x] Inspect\n[~] Verify",
      taskList: {
        key: "turn_1",
        items: [
          { text: "Inspect", status: "completed" },
          { text: "Verify", status: "in_progress" },
        ],
      },
    });
    expect(tasks[0]?.taskList?.explanation).toBeUndefined();
    expect(session.blocks.some((block) => block.role === "plan")).toBe(false);
  });

  it("merges partial status updates without removing or renaming tasks", () => {
    let session = appendUser(newSession("cursor", "/tmp"), "fix it");
    session = applyHarnessEvent(session, {
      type: "tasks.updated",
      items: [
        { id: "1", text: "Inspect", status: "completed" },
        { id: "2", text: "Implement", status: "in_progress" },
        { id: "3", text: "Verify", status: "pending" },
      ],
    });
    session = applyHarnessEvent(session, {
      type: "tasks.updated",
      merge: true,
      items: [{ id: "2", text: "Implementing the fix", status: "completed" }],
    });

    expect(session.blocks.find((block) => block.role === "tasks")?.taskList?.items).toEqual([
      { id: "1", text: "Inspect", status: "completed" },
      { id: "2", text: "Implement", status: "completed" },
      { id: "3", text: "Verify", status: "pending" },
    ]);
  });

  it("keeps known labels stable when a full snapshot changes membership", () => {
    let session = appendUser(newSession("cursor", "/tmp"), "fix it");
    session = applyHarnessEvent(session, {
      type: "tasks.updated",
      items: [
        { id: "1", text: "Inspect", status: "completed" },
        { id: "2", text: "Implement", status: "in_progress" },
      ],
    });
    session = applyHarnessEvent(session, {
      type: "tasks.updated",
      items: [
        { id: "2", text: "Implementing the fix", status: "completed" },
        { id: "3", text: "Verify", status: "in_progress" },
      ],
    });

    expect(session.blocks.find((block) => block.role === "tasks")?.taskList?.items).toEqual([
      { id: "2", text: "Implement", status: "completed" },
      { id: "3", text: "Verify", status: "in_progress" },
    ]);
  });

  it("keeps a keyed task list from another provider conversation", () => {
    let session = appendUser(newSession("claude", "/tmp"), "first");
    session = applyHarnessEvent(session, {
      type: "tasks.updated",
      key: "claude-tasks",
      providerSessionId: "sess_1",
      authoritative: true,
      items: [{ id: "1", text: "Old task", status: "completed" }],
    });
    session = appendUser(session, "second");
    session = applyHarnessEvent(session, {
      type: "tasks.updated",
      key: "claude-tasks",
      providerSessionId: "sess_2",
      authoritative: true,
      items: [{ id: "1", text: "New task", status: "pending" }],
    });
    session = applyHarnessEvent(session, {
      type: "tasks.updated",
      key: "claude-tasks",
      providerSessionId: "sess_2",
      authoritative: true,
      items: [{ id: "1", text: "New task", status: "completed" }],
    });

    const lists = session.blocks
      .filter((block) => block.role === "tasks")
      .map((block) => block.taskList);
    expect(lists).toEqual([
      {
        key: "claude-tasks",
        providerSessionId: "sess_1",
        items: [{ id: "1", text: "Old task", status: "completed" }],
      },
      {
        key: "claude-tasks",
        providerSessionId: "sess_2",
        items: [{ id: "1", text: "New task", status: "completed" }],
      },
    ]);
  });

  it("resets an in-progress task to pending when the turn stops", () => {
    let session = appendUser(newSession("cursor", "/tmp"), "fix it");
    session = applyHarnessEvent(session, {
      type: "tasks.updated",
      items: [
        { text: "Inspect", status: "completed" },
        { text: "Implement", status: "in_progress" },
      ],
    });
    session = stopStreaming(session);

    const tasks = session.blocks.find((block) => block.role === "tasks");
    expect(tasks?.text).toBe("[x] Inspect\n[ ] Implement");
    expect(tasks?.taskList?.items).toEqual([
      { text: "Inspect", status: "completed" },
      { text: "Implement", status: "pending" },
    ]);
  });

  it("keeps authored plans as separate document blocks", () => {
    let session = appendUser(newSession("codex", "/tmp"), "plan it");
    session = applyHarnessEvent(session, {
      type: "tasks.updated",
      items: [{ text: "Inspect", status: "pending" }],
    });
    session = applyHarnessEvent(session, {
      type: "plan",
      text: "# Proposed approach\n\nUse two layers.",
    });
    expect(session.blocks.map((block) => block.role)).toEqual(["user", "tasks", "plan"]);
  });

  it("streams one plan block and marks the final snapshot ready", () => {
    let session = appendUser(newSession("codex", "/tmp"), "plan it");
    session = applyHarnessEvent(session, {
      type: "plan",
      key: "plan_1",
      text: "# Approach",
      append: true,
      streaming: true,
    });
    session = applyHarnessEvent(session, {
      type: "plan",
      key: "plan_1",
      text: "\n\nDo the work.",
      append: true,
      streaming: true,
    });
    session = applyHarnessEvent(session, {
      type: "plan",
      key: "plan_1",
      text: "# Approach\n\nDo the work.",
      streaming: false,
    });

    const plans = session.blocks.filter((block) => block.role === "plan");
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({
      text: "# Approach\n\nDo the work.",
      streaming: false,
      plan: {
        key: "plan_1",
        status: "ready",
        originalText: "# Approach\n\nDo the work.",
        edited: false,
      },
    });
  });
  it("appends exact repeated and prefix-shaped plan deltas", () => {
    let session = appendUser(newSession("codex", "/tmp"), "plan it");
    for (const text of ["ha", "ha", "-", "--", "\n", "\n"])
      session = applyHarnessEvent(session, {
        type: "plan",
        key: "exact",
        text,
        append: true,
        streaming: true,
      });
    expect(session.blocks.find((block) => block.role === "plan")?.text).toBe("haha---\n\n");
  });

  it("promotes only the final assistant message when no native plan exists", () => {
    let session = appendUser(newSession("pi", "/tmp"), "plan it");
    session = applyHarnessEvent(session, {
      type: "message.delta",
      text: "I'll inspect the relevant files first.",
    });
    session = applyHarnessEvent(session, { type: "message.completed" });
    session = applyHarnessEvent(session, {
      type: "tool.started",
      callId: "read_1",
      title: "Read src/App.tsx",
      kind: "read",
    });
    session = applyHarnessEvent(session, {
      type: "tool.updated",
      callId: "read_1",
      title: "Read src/App.tsx",
      kind: "read",
      status: "completed",
    });
    session = applyHarnessEvent(session, {
      type: "message.delta",
      text: "# Implementation plan\n\n1. Make the change.\n2. Test it.",
    });
    session = applyHarnessEvent(session, { type: "message.completed" });

    session = promoteLastAssistantToPlan(stopStreaming(session), "turn:1");

    expect(session.blocks.map((block) => block.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "plan",
    ]);
    expect(session.blocks[1]?.text).toBe("I'll inspect the relevant files first.");
    expect(session.blocks[3]).toMatchObject({
      text: "# Implementation plan\n\n1. Make the change.\n2. Test it.",
      streaming: false,
      plan: {
        key: "turn:1",
        status: "ready",
        originalText: "# Implementation plan\n\n1. Make the change.\n2. Test it.",
        edited: false,
      },
    });
  });

  it("does not replace assistant text when a native plan already exists", () => {
    let session = appendUser(newSession("codex", "/tmp"), "plan it");
    session = applyHarnessEvent(session, {
      type: "message.delta",
      text: "Planning complete.",
    });
    session = applyHarnessEvent(session, { type: "message.completed" });
    session = applyHarnessEvent(session, {
      type: "plan",
      text: "# Native plan\n\nUse the provider artifact.",
      key: "turn:1",
    });

    const promoted = promoteLastAssistantToPlan(session, "turn:1");

    expect(promoted).toBe(session);
    expect(promoted.blocks.map((block) => block.role)).toEqual(["user", "assistant", "plan"]);
  });

  it("does not promote a provider billing message into a plan", () => {
    let session = appendUser(newSession("cursor", "/tmp"), "plan it");
    session = applyHarnessEvent(session, {
      type: "message.delta",
      text: "Upgrade your plan to continue",
    });
    session = applyHarnessEvent(session, { type: "message.completed" });

    const promoted = promoteLastAssistantToPlan(stopStreaming(session), "turn:1");

    expect(promoted.blocks.map((block) => block.role)).toEqual(["user", "assistant"]);
  });
});

describe("plan keys", () => {
  it("reaches this turn's plan block past a mid-turn follow-up", () => {
    const key = planTurnKey(1);
    let session = appendUser(newSession("claude", "/repo"), "plan it");
    session = applyHarnessEvent(session, {
      type: "plan",
      key,
      text: "# Approach",
      streaming: true,
    });
    session = appendSteerUser(session, "also cover the tests");
    session = applyHarnessEvent(session, {
      type: "plan",
      key,
      text: "# Approach\n\nCover the tests too.",
    });

    const plans = session.blocks.filter((block) => block.role === "plan");
    expect(plans).toHaveLength(1);
    expect(plans[0].text).toBe("# Approach\n\nCover the tests too.");
  });

  it("does not adopt a saved plan block when the turn counter starts over", () => {
    // First run of the app: this is the session's first turn, so gen is 1.
    let session = appendUser(newSession("claude", "/repo"), "plan the refactor");
    session = applyHarnessEvent(session, {
      type: "plan",
      key: planTurnKey(1),
      text: "# Old plan",
    });

    // Second run: the counter is back to 1 and the user plans again.
    let reopened: Session = session;
    reopened = appendUser(reopened, "plan the follow-up");
    reopened = applyHarnessEvent(reopened, {
      type: "plan",
      key: planTurnKey(1),
      text: "# New plan",
    });

    const plans = reopened.blocks.filter((block) => block.role === "plan");
    expect(plans.map((block) => block.text)).toEqual(["# Old plan", "# New plan"]);
    // The new plan belongs to the turn that produced it, not to the old one.
    expect(reopened.blocks.at(-1)?.text).toBe("# New plan");
  });
});

describe("applyHarnessEvent context", () => {
  it("tracks the newest level instead of summing turns", () => {
    let session = newSession("claude", "/repo");
    session = applyHarnessEvent(session, {
      type: "context",
      used: 30_000,
      window: 200_000,
    });
    session = applyHarnessEvent(session, { type: "context", used: 55_000 });
    expect(session.context).toEqual({ used: 55_000, window: 200_000 });
  });

  it("keeps the level when only a window arrives", () => {
    let session = newSession("claude", "/repo");
    session = applyHarnessEvent(session, { type: "context", used: 12_000 });
    session = applyHarnessEvent(session, { type: "context", window: 400_000 });
    expect(session.context).toEqual({ used: 12_000, window: 400_000 });
  });

  it("leaves blocks alone", () => {
    const session = applyHarnessEvent(newSession("codex", "/repo"), {
      type: "context",
      used: 1_000,
      window: 200_000,
    });
    expect(session.blocks).toEqual([]);
  });
});

describe("usage totals", () => {
  it("folds result totals into the session and leaves blocks alone", () => {
    let session = newSession("claude", "/repo");
    session = applyHarnessEvent(session, {
      type: "usage",
      processCostUsd: 0.01,
      processApiMs: 1_000,
    });
    session = applyHarnessEvent(session, {
      type: "usage",
      processCostUsd: 0.03,
      processApiMs: 2_500,
    });
    expect(session.usage).toEqual({
      costUsd: 0.03,
      apiMs: 2_500,
      lastProcessCostUsd: 0.03,
      lastProcessApiMs: 2_500,
    });
    expect(session.blocks).toEqual([]);
  });

  it("adds a new child's counters on top of the old total after a restart", () => {
    let session = newSession("claude", "/repo");
    session = applyHarnessEvent(session, {
      type: "usage",
      processCostUsd: 0.5,
      processApiMs: 100,
    });
    session = applyHarnessEvent(session, { type: "session.started" });
    session = applyHarnessEvent(session, {
      type: "usage",
      processCostUsd: 0.6,
      processApiMs: 200,
    });
    expect(session.usage?.costUsd).toBeCloseTo(1.1);
    expect(session.usage?.apiMs).toBe(300);
  });

  it("ignores session.started before any usage arrived", () => {
    const session = applyHarnessEvent(newSession("claude", "/repo"), {
      type: "session.started",
    });
    expect(session.usage).toBeUndefined();
  });
});

describe("applyHarnessEvent turn metrics", () => {
  it("attaches provider metrics to the latest user turn", () => {
    let session = appendUser(newSession("claude", "/repo"), "Explain this");
    session = applyHarnessEvent(session, {
      type: "turn.metrics",
      inputTokens: 1_000,
      outputTokens: 250,
      cacheReadTokens: 800,
      cacheHitPercent: 44.4,
    });
    expect(session.blocks[0]?.turnMetrics).toEqual({
      inputTokens: 1_000,
      outputTokens: 250,
      cacheReadTokens: 800,
      cacheHitPercent: 44.4,
    });
  });
});

describe("tool enrichment", () => {
  it("retains Edit and Write previews when a tool completes without repeating its input", () => {
    for (const [name, input] of [
      ["Edit", { file_path: "/notes.md", old_string: "old", new_string: "new" }],
      ["Write", { file_path: "/notes.md", content: "  content\n" }],
      ["Write", { file_path: "/notes.md", content: "" }],
    ] as const) {
      const preview = previewFromTool(name, input)!;
      let session = applyHarnessEvent(newSession("claude", "/repo"), {
        type: "tool.started",
        callId: "edit",
        title: name,
        kind: "edit",
        status: "pending",
        preview,
      });
      session = applyHarnessEvent(session, {
        type: "tool.updated",
        callId: "edit",
        status: "completed",
      });
      expect(session.blocks[0].tool?.preview).toMatchObject(preview);
      expect(session.blocks[0].tool?.preview?.lines).toEqual(preview.lines);
    }
  });

  it("fills in a bare Read row when approval carries the path", () => {
    let session = newSession("cursor", "/repo");
    session = applyHarnessEvent(session, {
      type: "tool.updated",
      callId: "call_1",
      title: "Read",
      kind: "read",
      status: "pending",
    });
    session = applyHarnessEvent(session, {
      type: "approval.requested",
      requestId: 1,
      title: "Read src/App.tsx",
      kind: "read",
      callId: "call_1",
      preview: { kind: "read", path: "src/App.tsx", fileName: "App.tsx" },
    });
    const tool = session.blocks.find((block) => block.tool?.callId === "call_1");
    expect(tool?.text).toBe("Read src/App.tsx");
    expect(tool?.tool?.preview?.path).toBe("src/App.tsx");
  });

  it("replaces a bare Bash label with the command once input arrives", () => {
    let session = newSession("claude", "/repo");
    session = applyHarnessEvent(session, {
      type: "tool.started",
      callId: "call_1",
      title: "Bash",
      kind: "execute",
      status: "pending",
    });
    session = applyHarnessEvent(session, {
      type: "tool.updated",
      callId: "call_1",
      title: "ls",
      kind: "execute",
      status: "pending",
    });
    const tool = session.blocks.find((block) => block.tool?.callId === "call_1");
    expect(tool?.text).toBe("ls");
  });

  it("keeps a long shell command instead of the earlier Shell placeholder", () => {
    const command = `npm run check:web 2>&1 | grep -E "${"test output".repeat(28)}"`;
    expect(command.length).toBeGreaterThan(240);
    let session = applyHarnessEvent(newSession("claude", "/repo"), {
      type: "tool.started",
      callId: "call_1",
      title: "Shell",
      kind: "execute",
      status: "pending",
    });
    session = applyHarnessEvent(session, {
      type: "tool.updated",
      callId: "call_1",
      title: command,
      kind: "execute",
      status: "pending",
    });
    session = applyHarnessEvent(session, {
      type: "tool.updated",
      callId: "call_1",
      status: "completed",
    });
    expect(session.blocks[0].text).toBe(command);
    expect(session.blocks[0].tool?.status).toBe("completed");
  });
});

describe("clarifying questions", () => {
  const questions = [
    {
      id: "Which file?",
      prompt: "Which file?",
      multiSelect: false,
      allowCustom: true,
      options: [
        { id: "a.ts", label: "a.ts" },
        { id: "b.ts", label: "b.ts" },
      ],
    },
  ];

  it("retains provider behavior and delivery state without losing the question deadline", () => {
    let session = applyHarnessEvent(newSession("codex", "/repo"), {
      type: "question.asked",
      requestId: 3,
      questions,
      behavior: "nonBlocking",
      dismissAction: "skip",
      callId: "item-3",
      providerTurnId: "turn-1",
      autoResolveAt: 12345,
    });
    session = applyHarnessEvent(session, {
      type: "question.updated",
      requestId: 3,
      delivery: "sending",
    });
    expect(session.pendingQuestion).toMatchObject({
      behavior: "nonBlocking",
      dismissAction: "skip",
      callId: "item-3",
      providerTurnId: "turn-1",
      delivery: "sending",
      autoResolveAt: 12345,
    });
    session = applyHarnessEvent(session, {
      type: "question.updated",
      requestId: 3,
      delivery: "unknown",
      error: "Delivery unconfirmed",
    });
    expect(session.pendingQuestion?.error).toBe("Delivery unconfirmed");
    expect(session.blocks).toEqual([]);
    session = applyHarnessEvent(session, {
      type: "question.updated",
      requestId: 3,
      autoResolveAt: undefined,
    });
    expect(session.pendingQuestion?.autoResolveAt).toBeUndefined();
    expect(session.pendingQuestion?.delivery).toBe("unknown");
  });

  it("records queued answers only after provider acceptance without hiding a newer question", () => {
    let session = applyHarnessEvent(newSession("codex", "/repo"), {
      type: "question.asked",
      requestId: 3,
      questions,
    });
    session = applyHarnessEvent(session, {
      type: "question.updated",
      requestId: 3,
      delivery: "queued",
    });
    session = applyHarnessEvent(session, { type: "question.asked", requestId: 4, questions });
    expect(session.blocks).toEqual([]);
    session = applyHarnessEvent(session, {
      type: "question.updated",
      requestId: 3,
      delivery: "unknown",
      error: "Connection lost",
    });
    expect(session.pendingQuestion?.requestId).toBe(4);
    expect(session.submittedQuestions?.[0].delivery).toBe("unknown");
    const accepted: HarnessEvent = {
      type: "question.resolved",
      requestId: 3,
      decision: "answered",
      reply: { kind: "answered", answers: { "Which file?": ["a.ts"] } },
    };
    session = applyHarnessEvent(session, accepted);
    expect(session.pendingQuestion?.requestId).toBe(4);
    expect(session.submittedQuestions).toBeUndefined();
    expect(session.blocks.at(-1)?.questionAnswers).toEqual([
      { prompt: "Which file?", answers: ["a.ts"] },
    ]);
    expect(applyHarnessEvent(session, accepted)).toBe(session);
    expect(stopStreaming(session).submittedQuestions).toBeUndefined();
  });

  it("keeps an agent's answer the agent's, also after a newer question", () => {
    const ask = (requestId: number): HarnessEvent => ({
      type: "question.asked",
      requestId,
      questions,
      behavior: "nonBlocking",
    });
    const resolve = (requestId: number): HarnessEvent => ({
      type: "question.resolved",
      requestId,
      decision: "answered",
      reply: { kind: "answered", answers: { "Which file?": ["a.ts"] } },
    });
    // An agent's answer stays the agent's, also when a newer question is asked first.
    let marked = applyHarnessEvent(newSession("codex", "/repo"), ask(3));
    marked = setQuestionAnswerSource(marked, 3, true);
    marked = applyHarnessEvent(marked, {
      type: "question.updated",
      requestId: 3,
      delivery: "queued",
    });
    marked = applyHarnessEvent(marked, ask(4));
    marked = setQuestionAnswerSource(marked, 4, false);
    // Saved and read again, as after a restart.
    marked = JSON.parse(JSON.stringify(marked));
    marked = applyHarnessEvent(marked, resolve(3));
    expect(marked.blocks.at(-1)).toMatchObject({ role: "user", agentText: true });
    marked = applyHarnessEvent(marked, resolve(4));
    expect(marked.blocks).toHaveLength(2);
    expect(marked.blocks[1]).not.toHaveProperty("agentText");
    // The owner answers after an agent's answer failed.
    let replaced = applyHarnessEvent(newSession("codex", "/repo"), ask(5));
    replaced = setQuestionAnswerSource(replaced, 5, true);
    replaced = setQuestionAnswerSource(replaced, 5, false);
    replaced = applyHarnessEvent(replaced, resolve(5));
    expect(replaced.blocks.at(-1)).not.toHaveProperty("agentText");
  });

  it("clears an uncertain answer card once the provider process is gone, keeping it only while the process lives", () => {
    let session = applyHarnessEvent(newSession("codex", "/repo"), {
      type: "question.asked",
      requestId: 3,
      questions,
      behavior: "nonBlocking",
    });
    session = applyHarnessEvent(session, {
      type: "question.updated",
      requestId: 3,
      delivery: "queued",
    });
    session = applyHarnessEvent(session, {
      type: "question.updated",
      requestId: 3,
      delivery: "unknown",
    });
    // A cancelled resolution alone cannot prove the write never arrived.
    session = applyHarnessEvent(session, {
      type: "question.resolved",
      requestId: 3,
      decision: "cancelled",
    });
    expect(session.pendingQuestion?.delivery).toBe("unknown");
    // The provider process ending (or failing) clears the unconfirmable card.
    const ended = applyHarnessEvent(session, { type: "session.ended", code: 1 });
    expect(ended.pendingQuestion).toBeUndefined();
    expect(ended.submittedQuestions).toBeUndefined();
    const failed = applyHarnessEvent(session, {
      type: "session.error",
      message: "Provider disconnected",
    });
    expect(failed.busy).toBe(false);
    expect(failed.pendingQuestion).toBeUndefined();
    expect(failed.submittedQuestions).toBeUndefined();
    expect(stopStreaming(session).pendingQuestion).toBeUndefined();
    const next = appendUser(session, "Continue after inspecting the provider");
    expect(next.pendingQuestion).toBeUndefined();
    expect(next.submittedQuestions).toBeUndefined();
    expect(next.blocks.some((block) => block.questionAnswers?.length)).toBe(false);
  });

  it("parks the prompt on the session instead of an Allow/Deny row", () => {
    let session = newSession("claude", "/repo");
    session = applyHarnessEvent(session, {
      type: "question.asked",
      requestId: 3,
      title: "Which file?",
      questions,
    });
    expect(session.pendingQuestion).toEqual({
      requestId: 3,
      title: "Which file?",
      questions,
    });
    expect(session.blocks).toEqual([]);
  });

  it("clears the prompt when the user answers or skips", () => {
    let session = newSession("claude", "/repo");
    session = applyHarnessEvent(session, {
      type: "question.asked",
      requestId: 3,
      questions,
    });
    session = applyHarnessEvent(session, {
      type: "question.resolved",
      requestId: 3,
      decision: "answered",
    });
    expect(session.pendingQuestion).toBeUndefined();
  });

  it("drops a parked prompt when the turn stops", () => {
    let session = newSession("claude", "/repo");
    session = applyHarnessEvent(session, {
      type: "question.asked",
      requestId: 3,
      questions,
    });
    session = stopStreaming(session);
    expect(session.pendingQuestion).toBeUndefined();
  });

  it("persists selected and custom answers with their prompts without sealing the active turn", () => {
    let session = appendUser(newSession("codex", "/repo"), "Work");
    session = applyHarnessEvent(session, { type: "message.delta", text: "Still working" });
    const streaming = session.blocks.at(-1)!;
    session = applyHarnessEvent(session, {
      type: "question.asked",
      requestId: 3,
      questions: [
        { ...questions[0], multiSelect: true },
        {
          id: "details",
          prompt: "Any details?",
          multiSelect: false,
          allowCustom: true,
          options: [],
        },
        {
          id: "optional",
          prompt: "Anything else?",
          multiSelect: false,
          allowCustom: true,
          options: [],
        },
      ],
    });
    const event: HarnessEvent = {
      type: "question.resolved",
      requestId: 3,
      decision: "answered",
      reply: {
        kind: "answered",
        answers: { "Which file?": ["a.ts", "b.ts"] },
        custom: { details: "  Keep the API  " },
      },
    };
    session = applyHarnessEvent(session, event);
    expect(session.pendingQuestion).toBeUndefined();
    expect(session.busy).toBe(true);
    expect(session.blocks[1]).toBe(streaming);
    expect(streaming.streaming).toBe(true);
    expect(session.blocks.at(-1)).toMatchObject({
      role: "user",
      text: "Which file?\na.ts\nb.ts\n\nAny details?\nKeep the API",
      questionAnswers: [
        { prompt: "Which file?", answers: ["a.ts", "b.ts"] },
        { prompt: "Any details?", answers: ["Keep the API"] },
      ],
    });
    expect(session.blocks.at(-1)?.startedAt).toBeUndefined();
    expect(applyHarnessEvent(session, event)).toBe(session);
  });

  it("keeps literal form whitespace and the idle state for an optional answer", () => {
    let session = { ...newSession("codex", "/repo"), busy: false };
    session = applyHarnessEvent(session, {
      type: "question.asked",
      requestId: 4,
      questions: [{ ...questions[0], preserveCustomWhitespace: true }],
    });
    session = applyHarnessEvent(session, {
      type: "question.resolved",
      requestId: 4,
      decision: "answered",
      reply: { kind: "answered", answers: {}, custom: { "Which file?": "  value  " } },
    });
    expect(session.busy).toBe(false);
    expect(session.blocks[0].text).toBe("Which file?\n  value  ");
  });

  it.each(["skipped", "cancelled"] as const)("does not invent an answer when %s", (decision) => {
    let session = newSession("claude", "/repo");
    session = applyHarnessEvent(session, { type: "question.asked", requestId: 3, questions });
    const stale = applyHarnessEvent(session, {
      type: "question.resolved",
      requestId: 2,
      decision,
    });
    expect(stale).toBe(session);
    session = applyHarnessEvent(session, { type: "question.resolved", requestId: 3, decision });
    expect(session.pendingQuestion).toBeUndefined();
    expect(session.blocks).toEqual([]);
  });
});

describe("subagent context", () => {
  it("retains a child's window and accepts window-only changes without replacing parent usage", () => {
    let session = applyHarnessEvent(newSession("codex", "/tmp"), {
      type: "tool.started",
      callId: "child",
      kind: "agent",
      title: "Review",
    });
    session = { ...session, context: { used: 80_000, window: 400_000 } };
    for (const reading of [
      { used: 12_000, window: 272_000 },
      { used: 12_000, window: 400_000 },
      { used: 6_000 },
    ]) {
      session = applyHarnessEvent(session, { type: "agent.context", callId: "child", ...reading });
    }
    expect(session.blocks[0].tool?.agentContext).toEqual({ used: 6_000, window: 400_000 });
    expect(session.context).toEqual({ used: 80_000, window: 400_000 });
  });
  it("stores the latest reading on the matching agent block and survives updates", () => {
    let session = newSession("claude", "/tmp");
    for (const callId of ["a", "b"]) {
      session = applyHarnessEvent(session, {
        type: "tool.started",
        callId,
        kind: "agent",
        title: callId,
      });
    }
    session = applyHarnessEvent(session, {
      type: "agent.context",
      callId: "b",
      used: 100,
    });
    session = applyHarnessEvent(session, {
      type: "agent.context",
      callId: "b",
      used: 40,
    });
    session = applyHarnessEvent(session, {
      type: "tool.updated",
      callId: "b",
      status: "completed",
    });
    session = applyHarnessEvent(session, {
      type: "agent.context",
      callId: "missing",
      used: 5,
    });
    expect(session.blocks[0].tool?.agentContext).toBeUndefined();
    expect(session.blocks[1].tool?.agentContext).toEqual({ used: 40 });
  });
});

describe("subagent steps", () => {
  it("keeps model metadata before steps arrive and preserves it through later updates", () => {
    let session = applyHarnessEvent(newSession("codex", "/tmp"), {
      type: "tool.started",
      callId: "spawn",
      kind: "agent",
      title: "Review",
      agentModel: "gpt-5.6-sol",
    });
    expect(session.blocks[0].agentRun).toEqual({
      name: "Review",
      model: "gpt-5.6-sol",
      steps: [],
      startedAt: expect.any(Number),
    });
    session = applyHarnessEvent(session, {
      type: "tool.updated",
      callId: "spawn",
      title: "Review auth",
    });
    session = applyHarnessEvent(session, {
      type: "agent.step",
      callId: "spawn",
      stepId: "s1",
      kind: "message",
      text: "Checking auth",
    });
    session = applyHarnessEvent(session, {
      type: "tool.updated",
      callId: "spawn",
      agentModel: "gpt-5.6-terra",
    });
    session = applyHarnessEvent(session, {
      type: "tool.updated",
      callId: "spawn",
      status: "completed",
    });
    expect(session.blocks[0].agentRun).toMatchObject({
      name: "Review auth",
      model: "gpt-5.6-terra",
      steps: [{ text: "Checking auth" }],
    });
    expect(session.blocks[0].tool?.status).toBe("completed");
  });

  const spawn = () =>
    applyHarnessEvent(newSession("claude", "/tmp"), {
      type: "tool.started",
      callId: "agent-1",
      title: "Correctness review",
      kind: "agent",
      status: "in_progress",
    });

  describe("results and prompt", () => {
    const step = (callId: string, stepId: string, extra: Record<string, unknown>) =>
      ({
        type: "agent.step",
        callId,
        stepId,
        kind: "tool",
        text: "Bash",
        ...extra,
      }) as HarnessEvent;

    it("keeps a successful result as bounded output, not detail", () => {
      let session = spawn();
      session = applyHarnessEvent(session, step("agent-1", "t1", { status: "in_progress" }));
      session = applyHarnessEvent(
        session,
        step("agent-1", "t1", { status: "completed", output: "ok\n" }),
      );
      const [only] = session.blocks[0].agentRun?.steps ?? [];
      expect(only).toMatchObject({ status: "completed", output: "ok" });
      expect(only).not.toHaveProperty("detail");
      expect(only).not.toHaveProperty("outputTruncated");
    });

    it("cuts one long result to head and tail and says so", () => {
      const long = `HEAD${"x".repeat(50_000)}TAIL`;
      const session = applyHarnessEvent(
        spawn(),
        step("agent-1", "t1", { status: "completed", output: long }),
      );
      const [only] = session.blocks[0].agentRun?.steps ?? [];
      expect(only.outputTruncated).toBe(true);
      expect(only.output?.length).toBeLessThan(4_200);
      expect(only.output?.startsWith("HEAD")).toBe(true);
      expect(only.output?.endsWith("TAIL")).toBe(true);
      expect(only.output).toContain("characters omitted");
    });

    it("holds a run's outputs to a total, dropping the oldest first", () => {
      let session = spawn();
      for (let index = 0; index < 40; index += 1) {
        session = applyHarnessEvent(
          session,
          step("agent-1", `t${index}`, {
            status: "completed",
            output: "y".repeat(3_900),
          }),
        );
      }
      const steps = session.blocks[0].agentRun?.steps ?? [];
      const kept = steps.reduce((sum, s) => sum + (s.output?.length ?? 0), 0);
      expect(kept).toBeLessThanOrEqual(64_000);
      expect(steps[0].output).toBeUndefined();
      expect(steps[0].outputTruncated).toBe(true);
      expect(steps[39].output).toHaveLength(3_900);
    });

    it("stores a preview's own output once, as the step's output", () => {
      const session = applyHarnessEvent(
        spawn(),
        step("agent-1", "t1", {
          status: "completed",
          preview: { kind: "read", output: "file contents" },
        }),
      );
      const [only] = session.blocks[0].agentRun?.steps ?? [];
      expect(only.output).toBe("file contents");
      expect(only.preview?.output).toBeUndefined();
    });

    it("records the prompt on the run and bounds it", () => {
      let session = applyHarnessEvent(newSession("claude", "/tmp"), {
        type: "tool.started",
        callId: "agent-1",
        title: "Review",
        kind: "agent",
        agentPrompt: "Look at the reducer.",
      });
      expect(session.blocks[0].agentRun?.prompt).toBe("Look at the reducer.");
      session = applyHarnessEvent(session, {
        type: "tool.updated",
        callId: "agent-1",
        status: "completed",
      });
      expect(session.blocks[0].agentRun?.prompt).toBe("Look at the reducer.");
      const big = applyHarnessEvent(newSession("claude", "/tmp"), {
        type: "tool.started",
        callId: "agent-2",
        title: "Review",
        kind: "agent",
        agentPrompt: "p".repeat(40_000),
      });
      expect(big.blocks[0].agentRun?.prompt?.length).toBeLessThan(6_200);
    });
  });

  it("mirrors a subagent's work onto the call that spawned it", () => {
    let session = spawn();
    session = applyHarnessEvent(session, {
      type: "agent.step",
      callId: "agent-1",
      stepId: "t1",
      kind: "tool",
      text: "Read src/App.tsx",
      toolKind: "read",
      status: "in_progress",
    });
    session = applyHarnessEvent(session, {
      type: "agent.step",
      callId: "agent-1",
      stepId: "m1",
      kind: "message",
      text: "Two regressions stand out.",
    });

    const run = session.blocks[0].agentRun;
    expect(run?.name).toBe("Correctness review");
    expect(run?.steps).toHaveLength(2);
    expect(run?.steps[0]).toMatchObject({
      kind: "tool",
      text: "Read src/App.tsx",
      status: "in_progress",
    });
    expect(run?.steps[1]).toMatchObject({ kind: "message" });
  });

  it("settles a step in place instead of repeating it", () => {
    let session = spawn();
    session = applyHarnessEvent(session, {
      type: "agent.step",
      callId: "agent-1",
      stepId: "t1",
      kind: "tool",
      text: "Read src/App.tsx",
      status: "in_progress",
    });
    session = applyHarnessEvent(session, {
      type: "agent.step",
      callId: "agent-1",
      stepId: "t1",
      kind: "tool",
      text: "",
      status: "completed",
    });

    const steps = session.blocks[0].agentRun?.steps ?? [];
    expect(steps).toHaveLength(1);
    // The result renames nothing: the row keeps the label the call announced.
    expect(steps[0]).toMatchObject({
      text: "Read src/App.tsx",
      status: "completed",
    });
  });

  it("drops a step with no parent call to hang it on", () => {
    const session = spawn();
    expect(
      applyHarnessEvent(session, {
        type: "agent.step",
        callId: "agent-missing",
        stepId: "t1",
        kind: "tool",
        text: "Read src/App.tsx",
      }),
    ).toBe(session);
  });

  it("caps a failed step's error output like the parent's own", () => {
    let session = spawn();
    session = applyHarnessEvent(session, {
      type: "agent.step",
      callId: "agent-1",
      stepId: "t1",
      kind: "tool",
      text: "npm test",
      status: "failed",
      detail: "boom ".repeat(4_000),
    });

    const detail = session.blocks[0].agentRun?.steps[0].detail ?? "";
    expect(detail.length).toBeLessThanOrEqual(8_002);
    expect(detail.endsWith("…")).toBe(true);
  });

  it("drops a blank error output rather than carrying it around", () => {
    let session = spawn();
    session = applyHarnessEvent(session, {
      type: "agent.step",
      callId: "agent-1",
      stepId: "t1",
      kind: "tool",
      text: "npm test",
      status: "failed",
      detail: "   ",
    });

    expect(session.blocks[0].agentRun?.steps[0]).not.toHaveProperty("detail");
  });

  it("keeps the parent tool block's own identity", () => {
    let session = spawn();
    session = applyHarnessEvent(session, {
      type: "agent.step",
      callId: "agent-1",
      stepId: "t1",
      kind: "tool",
      text: "Read src/App.tsx",
    });
    session = applyHarnessEvent(session, {
      type: "tool.updated",
      callId: "agent-1",
      title: "Correctness review",
      kind: "agent",
      status: "completed",
      detail: "No regressions found.",
    });

    expect(session.blocks[0].tool?.status).toBe("completed");
    expect(session.blocks[0].agentRun?.steps).toHaveLength(1);
  });
});

describe("subagent timing", () => {
  const start = () =>
    applyHarnessEvent(newSession("claude", "/tmp"), {
      type: "tool.started",
      callId: "agent-1",
      title: "Correctness review",
      kind: "agent",
      status: "in_progress",
    });

  afterEach(() => vi.useRealTimers());

  it("stamps the start once, when the block is created", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    let session = start();
    expect(session.blocks[0].agentRun).toMatchObject({ startedAt: 1_000 });
    expect(session.blocks[0].agentRun?.endedAt).toBeUndefined();

    vi.setSystemTime(5_000);
    session = applyHarnessEvent(session, {
      type: "tool.updated",
      callId: "agent-1",
      status: "in_progress",
      agentModel: "opus",
    });
    session = applyHarnessEvent(session, {
      type: "agent.step",
      callId: "agent-1",
      stepId: "t1",
      kind: "tool",
      text: "Read a.ts",
    });
    expect(session.blocks[0].agentRun).toMatchObject({ startedAt: 1_000 });
    expect(session.blocks[0].agentRun?.endedAt).toBeUndefined();
  });

  it("stamps the end on completion and never overwrites it", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    let session = start();
    vi.setSystemTime(9_000);
    session = applyHarnessEvent(session, {
      type: "tool.updated",
      callId: "agent-1",
      status: "completed",
    });
    expect(session.blocks[0].agentRun).toMatchObject({
      startedAt: 1_000,
      endedAt: 9_000,
    });
    vi.setSystemTime(20_000);
    session = applyHarnessEvent(session, {
      type: "tool.updated",
      callId: "agent-1",
      status: "completed",
      detail: "late result",
    });
    session = applyHarnessEvent(session, {
      type: "agent.step",
      callId: "agent-1",
      stepId: "m1",
      kind: "message",
      text: "late",
    });
    expect(session.blocks[0].agentRun).toMatchObject({
      startedAt: 1_000,
      endedAt: 9_000,
    });
  });

  it("stamps the end when the run fails", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    let session = start();
    vi.setSystemTime(4_000);
    session = applyHarnessEvent(session, {
      type: "tool.updated",
      callId: "agent-1",
      status: "failed",
    });
    expect(session.blocks[0].agentRun).toMatchObject({
      startedAt: 1_000,
      endedAt: 4_000,
    });
  });

  it("stamps the end of a run orphaned by a provider failure", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    let session = start();
    vi.setSystemTime(3_000);
    session = applyHarnessEvent(session, {
      type: "session.error",
      message: "exited",
    });
    expect(session.blocks[0].agentRun).toMatchObject({
      startedAt: 1_000,
      endedAt: 3_000,
    });
  });

  it("leaves a run restored without timing untimed", () => {
    let session = start();
    const { startedAt: _s, ...legacy } = session.blocks[0].agentRun!;
    session = {
      ...session,
      blocks: [{ ...session.blocks[0], agentRun: legacy }],
    };
    session = applyHarnessEvent(session, {
      type: "tool.updated",
      callId: "agent-1",
      status: "in_progress",
    });
    expect(session.blocks[0].agentRun?.startedAt).toBeUndefined();
  });
});

describe("approval association", () => {
  it("does not attach an approval to a single unrelated tool", () => {
    let session = appendUser(newSession("codex", "/tmp"), "check");
    session = applyHarnessEvent(session, {
      type: "tool.started",
      callId: "read-1",
      title: "Read README",
      kind: "read",
    });
    session = applyHarnessEvent(session, {
      type: "approval.requested",
      requestId: 42,
      title: "Delete repository",
      kind: "execute",
    });
    expect(
      session.blocks.find((block) => block.tool?.callId === "read-1")?.approval,
    ).toBeUndefined();
    expect(session.blocks.find((block) => block.approval?.requestId === 42)?.text).toContain(
      "Delete repository",
    );
  });
});

it("does not attach an approval to an existing tool when the call id differs even with the same title", () => {
  let session = appendUser(newSession("codex", "/tmp"), "check");
  session = applyHarnessEvent(session, {
    type: "tool.started",
    callId: "old",
    title: "Run command",
    kind: "execute",
  });
  session = applyHarnessEvent(session, {
    type: "approval.requested",
    requestId: 43,
    callId: "new",
    title: "Run command",
    kind: "execute",
  });
  expect(session.blocks.find((block) => block.tool?.callId === "old")?.approval).toBeUndefined();
  expect(session.blocks.find((block) => block.tool?.callId === "new")?.approval?.requestId).toBe(
    43,
  );
});

it("keeps updating one plan, task list and status row after an answer continues the turn", () => {
  let session: Session = {
    ...newSession("codex", "/tmp"),
    busy: true,
    blocks: [{ id: "owner", role: "user", text: "Build it", startedAt: 1 }],
  };
  session = applyHarnessEvent(session, { type: "plan", text: "1. Inspect" });
  session = applyHarnessEvent(session, {
    type: "tasks.updated",
    items: [{ id: "t1", text: "Inspect", status: "in_progress" }],
  } as HarnessEvent);
  session = applyHarnessEvent(session, { type: "status", text: "Reading", key: "phase" });
  session = {
    ...session,
    blocks: [
      ...session.blocks,
      {
        id: "answer",
        role: "user",
        text: "Default?\nLet the user choose",
        continuationOf: "owner",
        questionAnswers: [{ prompt: "Default?", answers: ["Let the user choose"] }],
      },
    ],
  };
  session = applyHarnessEvent(session, { type: "plan", text: "1. Inspect\n2. Build" });
  session = applyHarnessEvent(session, {
    type: "tasks.updated",
    items: [{ id: "t1", text: "Inspect", status: "completed" }],
  } as HarnessEvent);
  session = applyHarnessEvent(session, { type: "status", text: "Writing", key: "phase" });

  expect(
    session.blocks.filter((block) => block.role === "plan").map((block) => block.text),
  ).toEqual(["1. Inspect\n2. Build"]);
  expect(session.blocks.filter((block) => block.role === "tasks")).toHaveLength(1);
  expect(
    session.blocks.filter((block) => block.statusKey === "phase").map((block) => block.text),
  ).toEqual(["Writing"]);
});
