import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionMessageAuthor } from "../src/features/sessions/model/session";
import { CONTINUE_PROMPT, RESUME_PROMPT } from "../src/features/sessions/model/userPromptText";
import { cleanups, setup } from "./engine-support/engine.test-support";
import { sessionMessageCovers } from "./conversation/conversation-session-control";
import { startSession } from "./conversation/conversation-session-start";
import { HostEpics } from "./epics/epics";
import { operatorCovers } from "./operator/operator-approval";
import { sessionOperatorRpc } from "./operator/operator-control";
import { isOperatorRun } from "./operator/operator-grant";
import { createConversationRuntime } from "./server/conversation";
import { recordSessionCaller } from "./sessions/session-caller";
import { HostStore } from "./store";
import { HostTasks } from "./tasks/service";
import { composeWork } from "./work/compose";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const own = { ownerClient: true } as const;
const author: SessionMessageAuthor = {
  kind: "conversation",
  id: "sender",
  name: "Checkout",
  reason: "message",
  operationId: "op",
};

async function chat() {
  const context = await setup("claude");
  context.engine.operatorOn = true;
  context.engine.orchestratorOn = true;
  const { engine, store, id } = context;
  /** What a client that can turn Operator off does before it sends the message. */
  const prepare = (text: string, messageId = "message", sessionId = id) =>
    sessionOperatorRpc.prepare(
      store,
      { sessionId, messageId, text },
      { authorized: async () => true },
    );
  const send = (text: string, extra: Record<string, unknown> = {}) => ({
    type: "send",
    commandId: "message",
    sessionId: id,
    text,
    ...extra,
  });
  /** A request from the current run's own process. */
  const covered = async () => {
    const value = await store.session(id);
    return operatorCovers(
      store,
      { action: "projects.organization.patch", input: { change: { kind: "folderMove" } } },
      ownCaller(id, value.runId),
      value,
      (sessionId) => store.session(sessionId),
    );
  };
  const configure = (commandId: string, runtimeMode: string) =>
    engine.command({
      type: "configure",
      commandId,
      sessionId: id,
      harness: "claude",
      model: "claude:test",
      modelSettings: {},
      runtimeMode,
    });
  return { ...context, send, prepare, covered, configure };
}

function ownCaller(sessionId: string, runId: string | undefined) {
  const principal = {};
  recordSessionCaller(principal, runId ? { sessionId, runId } : undefined);
  return principal;
}

describe("Operator", () => {
  it("covers only the run that the owner's message started", async () => {
    const t = await chat();
    await t.prepare("/operator sort the chats");
    await t.engine.command(t.send("/operator sort the chats"), undefined, own);
    await t.waitForTurnStart();
    const { text } = t.turns[0].input;
    expect(text).toContain("sort the chats");
    expect(text).not.toContain("/operator");
    expect(text).toContain("Operator for this turn only");
    expect(await t.covered()).toBe(true);
    const { session } = await t.store.session(t.id);
    expect(session.blocks.find((block) => block.id === "message")).toMatchObject({
      text: "/operator sort the chats",
    });

    t.turns[0].finish();
    await vi.waitFor(async () => expect((await t.store.session(t.id)).status).not.toBe("running"));
    expect(await t.covered()).toBe(false);
    await t.engine.command(t.send("next", { commandId: "next" }), undefined, own);
    await t.waitForTurnStart(2);
    expect(await t.covered()).toBe(false);
    t.turns[1].finish();
  });

  it.each([
    ["no owner's client", {}, undefined],
    ["marked text", { ownerClient: true, agentText: true }, undefined],
    ["a row that is not stored", { ownerRow: "missing" }, undefined],
    ["an authored message", { ownerClient: true }, author],
  ] as const)("is never on for %s", async (_name, options, by) => {
    const t = await chat();
    const run = () => t.engine.command(t.send("/operator sort"), undefined, options);
    await (by ? t.engine.withMessageAuthor(by, run) : run());
    await t.waitForTurnStart();
    expect(t.turns[0].input.text).not.toContain("Operator for this turn only");
    expect(await t.covered()).toBe(false);
    t.turns[0].finish();
  });

  it("is off, and the text is an ordinary message, until its own switch is on", async () => {
    const t = await chat();
    t.engine.operatorOn = false;
    await t.prepare("/operator sort");
    await t.engine.command(t.send("/operator sort"), undefined, own);
    await t.waitForTurnStart();
    expect(t.turns[0].input.text).not.toContain("Operator for this turn only");
    expect(await t.covered()).toBe(false);
    t.turns[0].finish();
  });

  it.each([
    ["/operator /review", {}],
    ["/operator sort", { intent: "plan" }],
  ])("refuses %j with %o before anything is saved", async (text, extra) => {
    const t = await chat();
    const { revision } = await t.store.session(t.id);
    await expect(t.engine.command(t.send(text, extra), undefined, own)).rejects.toMatchObject({
      code: "COMMAND_INVALID",
    });
    expect((await t.store.session(t.id)).revision).toBe(revision);
    expect(t.turns).toHaveLength(0);
  });

  it("refuses a client that cannot turn it off, and an edit by one", async () => {
    const t = await chat();
    await t.prepare("/operator sort");
    for (const [text, extra] of [
      ["/operator send the plan", {}],
      ["/operator sort", { commandId: "another" }],
    ] as const)
      await expect(t.engine.command(t.send(text, extra), undefined, own)).rejects.toMatchObject({
        code: "COMMAND_INVALID",
        message: expect.stringContaining("Update this app"),
      });
    expect(t.turns).toHaveLength(0);
  });

  const item = {
    provider: "github",
    kind: "issue",
    identifier: "#42",
    title: "Shop filters",
    url: "https://github.com/acme/shop/issues/42",
    source: "acme/shop",
    labels: [],
    prompt: "Filters reset",
  };
  it.each([
    ["a note card", { noteCard: { id: "n", slug: "n", title: "Note", body: "Body" } }],
    ["an Inbox card", { inboxCard: item }],
    [
      "a handoff card",
      {
        handoffCard: {
          from: "codex",
          to: "claude",
          brief: "Search works",
          request: "Finish the filters",
          files: 2,
          source: { sessionId: "source-chat", blockId: "reply", title: "Shop search" },
        },
      },
    ],
    ["replayed context", { contextReplay: "Earlier work" }],
  ])("refuses %s, sent directly or from the queue, before anything is saved", async (_, extra) => {
    const t = await chat();
    const text = "/operator sort";
    await t.queues.park(t.id, undefined, { id: "row", text, attachments: [] });
    const { revision } = await t.store.session(t.id);
    for (const [id, options] of [
      ["message", own],
      ["row", { ownerRow: "row" }],
    ] as const) {
      await t.prepare(text, id);
      await expect(
        t.engine.command(t.send(text, { commandId: `send-${id}`, ...extra }), undefined, options),
      ).rejects.toMatchObject({ code: "COMMAND_INVALID" });
    }
    expect((await t.store.session(t.id)).revision).toBe(revision);
    expect(t.turns).toHaveLength(0);
  });

  it.each([
    ["/operator\n    @crews:release-team", 0],
    ["/operator     @crews:release-team", 0],
    ["/operator Ask @crews:release-team", 1],
  ])("starts a crew only when its name is not indented code: %j", async (text, starts) => {
    const t = await chat();
    const member = { id: "member-1", name: "Reviewer", handle: "reviewer" };
    const startRun = vi.fn(async () => ({ id: "run-1" }));
    createConversationRuntime({
      engine: t.engine,
      crews: {
        list: async () => ({
          agents: [member],
          definitions: [{ id: "host:release", name: "Release Team", agents: [member] }],
        }),
        call: vi.fn(),
        startRun,
      },
    } as never);
    await t.prepare(text);
    await t.engine.command(t.send(text), undefined, own);
    await t.waitForTurnStart();
    expect(t.turns[0].input.text).toContain("Operator for this turn only");
    expect(startRun).toHaveBeenCalledTimes(starts);
    t.turns[0].finish();
  });

  it("starts a new provider process that keeps the provider's conversation", async () => {
    const t = await chat();
    const value = await t.store.session(t.id);
    await t.store.save(
      {
        ...value,
        revision: value.revision + 1,
        session: { ...value.session, providerSessionId: "thread" },
      },
      { type: "test.thread" },
    );
    vi.mocked(t.provider.stop).mockClear();
    vi.mocked(t.provider.bind).mockClear();
    await t.prepare("/operator sort");
    await t.engine.command(t.send("/operator sort"), undefined, own);
    await t.waitForTurnStart();
    expect(t.provider.stop).toHaveBeenCalledExactlyOnceWith(t.id);
    const order = (mock: unknown) => vi.mocked(mock as () => void).mock.invocationCallOrder[0]!;
    expect(order(t.provider.stop)).toBeLessThan(order(t.provider.bind));
    expect(order(t.provider.bind)).toBeLessThan(order(t.provider.send));
    expect(vi.mocked(t.provider.bind).mock.calls[0]!.slice(0, 2)).toEqual([t.id, "thread"]);
    t.turns[0].finish();
  });

  it("keeps the process for an ordinary message", async () => {
    const t = await chat();
    vi.mocked(t.provider.stop).mockClear();
    await t.engine.command(t.send("Check the shop"), undefined, own);
    await t.waitForTurnStart();
    expect(t.provider.stop).not.toHaveBeenCalled();
    t.turns[0].finish();
  });

  it("sends nothing if the old process cannot be stopped", async () => {
    const t = await chat();
    await t.prepare("/operator sort");
    vi.mocked(t.provider.stop).mockRejectedValueOnce(new Error("Still running"));
    const { runId } = await t.engine.command(t.send("/operator sort"), undefined, own);
    await t.engine.waitForRun(t.id, runId);
    expect(t.provider.send).not.toHaveBeenCalled();
    expect(isOperatorRun(t.store, t.id, runId!)).toBe(false);
  });

  it("refuses a saved draft, whose author is not certain", async () => {
    const t = await chat();
    // Without the owner's client it would be an agent's draft, which never starts Operator.
    await t.engine.command(
      { type: "draft", commandId: "draft", sessionId: t.id, text: "/operator sort" },
      undefined,
      own,
    );
    await expect(
      t.engine.command(t.send("/operator sort", { draftBlockId: "draft" }), undefined, own),
    ).rejects.toThrow("not from a saved draft");
    expect(t.turns).toHaveLength(0);
  });

  async function running() {
    const t = await chat();
    t.provider.steer = vi.fn(async () => {});
    await t.prepare("/operator sort");
    const { runId } = await t.engine.command(t.send("/operator sort"), undefined, own);
    await t.waitForTurnStart();
    t.turns[0].input.onAccepted?.();
    const steer = (text: string, options = {}) =>
      t.engine.command(
        { type: "steer", commandId: "steer", sessionId: t.id, runId, text },
        undefined,
        options,
      );
    return { ...t, runId, steer };
  }

  const stop = (t: Awaited<ReturnType<typeof running>>, runId = t.runId) =>
    t.engine.command(
      { type: "cancel", commandId: `stop-${runId}`, sessionId: t.id, runId },
      undefined,
      own,
    );

  it.each(["works", "fails"])("has ended when Stop calls a provider that %s", async (result) => {
    const t = await running();
    const atProvider: boolean[] = [];
    t.provider.cancel = vi.fn(async () => {
      atProvider.push(isOperatorRun(t.store, t.id, t.runId!));
      if (result === "fails") throw new Error("Cancel failed");
    });
    await stop(t).catch(() => undefined);
    await vi.waitFor(() => expect(atProvider).toEqual([false]));
    expect(await t.covered()).toBe(false);
    t.turns[0].finish();
  });

  it("stays ended when a Stop cannot be saved, and ignores a Stop of another run", async () => {
    const t = await running();
    await stop(t, "earlier").catch(() => undefined);
    expect(await t.covered()).toBe(true);
    vi.spyOn(t.store, "receipt").mockRejectedValueOnce(new Error("storage failed"));
    await expect(stop(t)).rejects.toThrow("storage failed");
    expect(await t.covered()).toBe(false);
    t.turns[0].finish();
  });

  it("covers no voice, earlier or copied caller of the same chat", async () => {
    const t = await running();
    const value = await t.store.session(t.id);
    const current = ownCaller(t.id, t.runId);
    for (const principal of [{}, { ...current }, ownCaller(t.id, "earlier")])
      expect(
        await operatorCovers(
          t.store,
          { action: "projects.organization.patch", input: { change: { kind: "folderMove" } } },
          principal,
          value,
          (id) => t.store.session(id),
        ),
      ).toBe(false);
    expect(await t.covered()).toBe(true);
    t.turns[0].finish();
  });

  it("ends before an agent's steer reaches the provider, but not for the owner's", async () => {
    for (const [options, stays] of [
      [{}, false],
      [{ ownerClient: true, agentText: true }, false],
      [own, true],
    ] as const) {
      const t = await running();
      const atProvider: boolean[] = [];
      t.provider.steer = vi.fn(async () => {
        atProvider.push(await t.covered());
      });
      expect(await t.covered()).toBe(true);
      await t.steer("Also check the cart", options);
      await vi.waitFor(() => expect(atProvider).toEqual([stays]));
      t.turns[0].finish();
    }
  });

  it("keeps the owner's /operator steer in the queue as an ordinary row", async () => {
    const t = await running();
    await t.steer("/operator and the cart", own);
    const queue = await t.queues.get(t.id);
    expect(queue.messages.map((row) => row.id)).toEqual(["steer"]);
    expect(queue.steerWhenReady).toBeUndefined();
    expect(t.provider.steer).not.toHaveBeenCalled();
    t.turns[0].finish();
  });

  it.each([
    ["the owner", own, undefined, true],
    // The command service sets `ownerClient` for agents too.
    ["an agent through the command service", { ...own, agentText: true }, undefined, false],
    ["an agent with an author", own, author, false],
    ["a caller inside the Host", {}, undefined, false],
  ] as const)("checks who answers a question: %s", async (_name, options, by, stays) => {
    const t = await running();
    t.turns[0].input.onEvent({
      type: "question.asked",
      requestId: 9,
      questions: [
        { id: "q1", prompt: "Which one?", allowCustom: true, multiSelect: false, options: [] },
      ],
    });
    await vi.waitFor(async () =>
      expect((await t.store.session(t.id)).session.pendingQuestion?.requestId).toBe(9),
    );
    expect(await t.covered()).toBe(true);
    const run = () =>
      t.engine.command(
        {
          type: "answer",
          commandId: "answer",
          sessionId: t.id,
          runId: t.runId,
          requestId: 9,
          reply: { kind: "answered", answers: { q1: ["The cart"] } },
        },
        undefined,
        options,
      );
    await (by ? t.engine.withMessageAuthor(by, run) : run());
    const reply = { kind: "answered" as const, answers: { q1: ["The cart"] } };
    // Only the owner's answer may start skills.
    await vi.waitFor(() => expect(t.provider.answer).toHaveBeenCalled());
    expect(t.provider.answer).toHaveBeenCalledExactlyOnceWith(
      t.id,
      9,
      reply,
      ...(stays ? [true] : []),
    );
    expect(await t.covered()).toBe(stays);
    expect((await t.store.session(t.id)).session.pendingQuestion?.answeredByAgent).toBe(
      stays ? undefined : true,
    );
    // The same command again gives the same receipt and no second answer.
    await (by ? t.engine.withMessageAuthor(by, run) : run());
    expect(t.provider.answer).toHaveBeenCalledOnce();
    t.turns[0].input.onEvent({
      type: "question.resolved",
      requestId: 9,
      decision: "answered",
      reply,
    });
    const answered = async () =>
      (await t.store.session(t.id)).session.blocks.findLast((block) => block.role === "user");
    await vi.waitFor(async () => expect((await answered())?.text).toContain("The cart"));
    expect((await answered())?.agentText).toBe(stays ? undefined : true);
    expect((await answered())?.author).toEqual(by);
    t.turns[0].finish();
  });

  async function asked() {
    const t = await running();
    const { onEvent } = t.turns[0].input;
    const ask = async (requestId: number) => {
      onEvent({
        type: "question.asked",
        requestId,
        questions: [
          { id: "q1", prompt: "Which one?", allowCustom: true, multiSelect: false, options: [] },
        ],
      });
      await vi.waitFor(async () =>
        expect((await t.store.session(t.id)).session.pendingQuestion?.requestId).toBe(requestId),
      );
    };
    const reply = { kind: "answered" as const, answers: { q1: ["The cart"] } };
    const answer = (commandId: string, requestId: number, options = {}) =>
      t.engine.command(
        { type: "answer", commandId, sessionId: t.id, runId: t.runId, requestId, reply },
        undefined,
        options,
      );
    const answered = async () =>
      (await t.store.session(t.id)).session.blocks.findLast((block) =>
        block.text.includes("The cart"),
      );
    return { ...t, onEvent, ask, reply, answer, answered };
  }

  it("keeps an agent's answer marked when a newer question comes before it is confirmed", async () => {
    const t = await asked();
    await t.ask(9);
    await t.answer("answer", 9, { ...own, agentText: true });
    t.onEvent({ type: "question.updated", requestId: 9, delivery: "queued" });
    await t.ask(10);
    const stored = async () => {
      const reopened = new HostStore(join(t.directory, "host.db"));
      try {
        return (await reopened.session(t.id)).session;
      } finally {
        await reopened.close();
      }
    };
    // The mark is saved with the question, and then with its message.
    const question = async () =>
      (await stored()).submittedQuestions?.find((entry) => entry.requestId === 9);
    await vi.waitFor(async () => expect((await question())?.answeredByAgent).toBe(true));
    t.onEvent({
      type: "question.resolved",
      requestId: 9,
      decision: "answered",
      reply: t.reply,
    });
    await vi.waitFor(async () => expect((await t.answered())?.agentText).toBe(true));
    expect(
      (await stored()).blocks.find((block) => block.text.includes("The cart"))?.agentText,
    ).toBe(true);
    t.turns[0].finish();
  });

  it("drops the mark when the owner answers after an agent's answer failed", async () => {
    const t = await asked();
    await t.ask(9);
    await t.answer("agent", 9);
    t.onEvent({ type: "question.updated", requestId: 9, delivery: "failed", error: "Refused" });
    await vi.waitFor(async () =>
      expect((await t.store.session(t.id)).session.pendingQuestion?.delivery).toBe("failed"),
    );
    await t.answer("owner", 9, own);
    t.onEvent({
      type: "question.resolved",
      requestId: 9,
      decision: "answered",
      reply: t.reply,
    });
    await vi.waitFor(async () => expect(await t.answered()).toBeDefined());
    expect((await t.answered())?.agentText).toBeUndefined();
    t.turns[0].finish();
  });
});

describe("the access limit of a message another chat sent without approval", () => {
  /** Another chat of the owner, in a running turn, gets one message to `t` admitted. */
  async function approved() {
    const t = await chat();
    const { sessionId } = await t.engine.command({
      type: "create",
      commandId: "create-sender",
      workspaceMode: "current",
      projectId: t.project.id,
      harness: "claude",
      model: "claude:test",
      runtimeMode: "supervised",
    });
    await t.engine.command(
      { type: "send", commandId: "start", sessionId, text: "Ask the other chat" },
      undefined,
      own,
    );
    await t.waitForTurnStart();
    expect(
      await sessionMessageCovers(
        t.store,
        { requestId: "op", sessionId: t.id, text: "Please check" },
        await t.store.session(sessionId),
        (id) => t.store.session(id),
      ),
    ).toBe(true);
    return { ...t, author: { ...author, id: sessionId } };
  }

  it.each([
    ["drained", (row: string) => ({ ownerRow: row })],
    ["hand-sent", () => ({ ownerClient: true, agentText: true }) as const],
  ] as const)("holds a %s row when the access is higher now", async (_name, options) => {
    const t = await approved();
    const row = { id: "row", text: "Please check", attachments: [], author: t.author };
    await t.queues.park(t.id, undefined, row);
    await t.configure("raise", "full-access");
    const { revision } = await t.store.session(t.id);
    const run = (commandId: string) =>
      t.engine.withMessageAuthor(t.author, () =>
        t.engine.command(t.send(row.text, { commandId }), undefined, options(row.id)),
      );
    await expect(run("refused")).rejects.toThrow("more access or folders");
    expect((await t.store.session(t.id)).revision).toBe(revision);
    expect(t.turns).toHaveLength(1);

    await t.configure("lower", "supervised");
    await run("allowed");
    await t.waitForTurnStart(2);
    // The model is told who wrote it; the transcript keeps the text as written.
    expect(t.turns[1].input.text).toBe(
      `[bycoda: the agent in the conversation "Checkout" (${t.author.id}) sent this message. The owner did not write it.]\n\nPlease check`,
    );
    expect((await t.store.session(t.id)).session.blocks).toContainEqual(
      expect.objectContaining({
        text: "Please check",
        author: expect.objectContaining({ kind: "conversation", id: t.author.id }),
      }),
    );
    for (const turn of t.turns) turn.finish();
  });

  it("holds a steer when the access is higher now", async () => {
    const t = await approved();
    t.provider.steer = vi.fn(async () => {});
    await t.configure("raise", "full-access");
    const { runId } = await t.engine.command(
      t.send("Start", { commandId: "target" }),
      undefined,
      own,
    );
    await t.waitForTurnStart(2);
    t.turns[1].input.onAccepted?.();
    await t.engine.withMessageAuthor(t.author, () =>
      t.engine.command({
        type: "steer",
        commandId: "steer",
        sessionId: t.id,
        runId,
        text: "Please check",
      }),
    );
    await vi.waitFor(async () =>
      expect(JSON.stringify((await t.store.session(t.id)).session.blocks)).toContain(
        "more access or folders",
      ),
    );
    expect(t.provider.steer).not.toHaveBeenCalled();
    for (const turn of t.turns) turn.finish();
  });

  // Resume at reset and continuing after a restart send these texts without the author.
  it.each([RESUME_PROMPT, CONTINUE_PROMPT])(
    "holds it when the work continues: %s",
    async (text) => {
      const t = await approved();
      const { runId } = await t.engine.withMessageAuthor(t.author, () =>
        t.engine.command(t.send("Please check"), undefined, { ownerClient: true, agentText: true }),
      );
      await t.waitForTurnStart(2);
      t.turns[1].finish();
      await t.engine.waitForRun(t.id, runId);
      await t.configure("raise", "full-access");
      const resume = (commandId: string) =>
        t.engine.command(t.send(text, { commandId, automatic: true }), undefined, own);
      await expect(resume("refused")).rejects.toThrow("more access or folders");
      expect(t.turns).toHaveLength(2);
      await t.configure("lower", "supervised");
      await resume("allowed");
      await t.waitForTurnStart(3);
      for (const turn of t.turns) turn.finish();
    },
  );
});

describe("a conversation another one started", () => {
  it("runs on its own, with the starter named to the owner and to the model", async () => {
    const t = await chat();
    await t.configure("limit", "auto");
    const start = (input: Record<string, unknown>) =>
      startSession(
        { requestId: "hand-out", prompt: "Fix the cart totals", ...input },
        { projectId: t.project.id, sessionId: t.id },
        async () => true,
        {
          session: (id) => t.store.session(id),
          owned: async () => false,
          offered: async () => false,
          create: (command, by) => t.engine.withMessageAuthor(by, () => t.engine.command(command)),
          link: async (id) => `link:${id}`,
        },
      );
    await expect(start({ runtimeMode: "full-access" })).rejects.toThrow("more access");
    const started = await start({ runtimeMode: "supervised" });
    expect(started).toMatchObject({ delivery: "started", link: `link:${started.sessionId}` });
    expect(started.sessionId).not.toBe(t.id);
    await t.waitForTurnStart();
    // An untitled starter is named by its id.
    const title = (await t.store.session(t.id)).session.title || t.id;
    expect(t.turns[0].input.text).toBe(
      `[bycoda: the agent in the conversation ${JSON.stringify(title)} (${t.id}) sent this message. The owner did not write it.]\n\nFix the cart totals`,
    );
    const created = await t.store.session(started.sessionId);
    expect(created.projectId).toBe(t.project.id);
    expect(created.session).toMatchObject({ runtimeMode: "supervised", model: "claude:test" });
    // The sidebar row reads who started it from the summary.
    expect(
      (await t.store.summaries(t.project.id)).find((row) => row.id === started.sessionId),
    ).toMatchObject({ startedBy: t.id });
    expect(created.session.blocks).toContainEqual(
      expect.objectContaining({
        role: "user",
        text: "Fix the cart totals",
        agentText: true,
        author: {
          kind: "conversation",
          id: t.id,
          name: title,
          reason: "kickoff",
          operationId: "hand-out",
        },
      }),
    );
    // A retry of the same request starts nothing new.
    expect(await start({ runtimeMode: "supervised" })).toEqual(started);
    expect(t.turns).toHaveLength(1);
    t.turns[0].finish();
  });
});

describe("compact", () => {
  it.each([
    ["an agent through the command service", { ...own, agentText: true }],
    ["a row that is not the owner's", { ownerRow: "missing" }],
  ] as const)("is refused for %s", async (_name, options) => {
    const t = await chat();
    t.provider.compact = vi.fn(async () => {});
    await expect(
      t.engine.command(
        { type: "compact", commandId: "compact", sessionId: t.id },
        undefined,
        options,
      ),
    ).rejects.toThrow("Only your own message");
    expect(t.provider.compact).not.toHaveBeenCalled();
  });

  it("runs for the owner, and for the assistant's own tool, which has an author", async () => {
    for (const by of [undefined, author]) {
      const t = await chat();
      t.provider.compact = vi.fn(async () => {});
      const run = () =>
        t.engine.command(
          { type: "compact", commandId: "compact", sessionId: t.id },
          undefined,
          by ? {} : own,
        );
      const { runId } = await (by ? t.engine.withMessageAuthor(by, run) : run());
      await t.engine.waitForRun(t.id, runId);
      expect(t.provider.compact).toHaveBeenCalledOnce();
    }
  });
});

describe("Orchestrator", () => {
  async function withEpics() {
    const t = await chat();
    const tasks = new HostTasks(t.store, t.engine, () => 1000);
    vi.spyOn(tasks, "tick").mockResolvedValue(undefined);
    const epics = new HostEpics(t.store, t.engine, tasks, () => 1000);
    await epics.ready;
    const compose = vi.fn((draft: Parameters<typeof composeWork>[1]) =>
      composeWork(
        {
          store: t.store,
          tasks,
          epics: {
            create: (raw) => epics.admit(raw),
            exists: async (id) => Boolean(await epics.read(id)),
          },
          automations: { save: vi.fn(), exists: async () => false },
        },
        draft,
      ),
    );
    t.engine.composeWork = compose;
    const orchestrate = (text = "Rebuild the checkout", extra: Record<string, unknown> = {}) =>
      t.send(text, { intent: "orchestrate", ...extra });
    return { ...t, tasks, epics, compose, orchestrate };
  }

  it("makes one epic and one row without a turn, also after a lost reply", async () => {
    const t = await withEpics();
    const receipt = await t.engine.command(t.orchestrate(), undefined, own);
    expect(await t.engine.command(t.orchestrate(), undefined, own)).toEqual(receipt);
    expect(receipt.runId).toBeUndefined();
    expect(receipt.turn).toBe("none");
    expect(t.compose).toHaveBeenCalledOnce();
    expect(await t.epics.list()).toEqual([
      expect.objectContaining({
        origin: { kind: "session", sessionId: t.id, messageId: "message" },
      }),
    ]);
    const { session, status } = await t.store.session(t.id);
    expect(status).not.toBe("running");
    expect(session.blocks).toEqual([
      expect.objectContaining({
        id: "message",
        role: "system",
        text: "Epic created: Rebuild the checkout",
      }),
    ]);
    expect(t.turns).toHaveLength(0);
  });

  it("keeps one epic when two windows send the same queued row", async () => {
    const t = await withEpics();
    await t.queues.park(t.id, undefined, {
      id: "row",
      text: "Rebuild the checkout",
      attachments: [],
      intent: "orchestrate",
    });
    for (const commandId of ["first", "second"])
      await t.engine.command(t.orchestrate(undefined, { commandId }), undefined, {
        ownerRow: "row",
      });
    expect(await t.epics.list()).toHaveLength(1);
  });

  it("leaves no epic behind when the send rolls back", async () => {
    const t = await withEpics();
    vi.spyOn(t.store, "recordReceipt").mockRejectedValueOnce(new Error("storage failed"));
    await expect(t.engine.command(t.orchestrate(), undefined, own)).rejects.toThrow(
      "storage failed",
    );
    expect(await t.epics.list()).toEqual([]);
    expect((await t.store.session(t.id)).session.blocks).toEqual([]);
  });

  it.each([
    ["an agent's text", {}, { ownerClient: true, agentText: true }, undefined],
    ["a caller inside the Host", {}, {}, undefined],
    ["an authored row", {}, own, author],
    ["a row that is not stored", {}, { ownerRow: "missing" }, undefined],
  ] as const)("refuses %s, and saves nothing", async (_name, extra, options, by) => {
    const t = await withEpics();
    const { revision } = await t.store.session(t.id);
    const run = () => t.engine.command(t.orchestrate(undefined, extra), undefined, options);
    await expect(by ? t.engine.withMessageAuthor(by, run) : run()).rejects.toThrow(
      "only your own messages",
    );
    expect((await t.store.session(t.id)).revision).toBe(revision);
    expect(t.compose).not.toHaveBeenCalled();
    expect(t.turns).toHaveLength(0);
  });

  it("refuses CI evidence when it reads the command", async () => {
    const t = await withEpics();
    await expect(
      t.engine.command(t.orchestrate(undefined, { ciContext: "Build failed" }), undefined, own),
    ).rejects.toThrow("Send CI context as a new regular message");
    expect(t.compose).not.toHaveBeenCalled();
  });

  it("is refused until its own switch is on, and never makes a task from /task", async () => {
    const t = await withEpics();
    await expect(
      t.engine.command(t.orchestrate("/task Fix the label"), undefined, own),
    ).rejects.toThrow("another command");
    // Operator is still on. An old queued row gets the same answer.
    t.engine.orchestratorOn = false;
    await t.queues.park(t.id, undefined, {
      id: "row",
      text: "Rebuild the checkout",
      attachments: [],
      intent: "orchestrate",
    });
    for (const options of [own, { ownerRow: "row" }])
      await expect(t.engine.command(t.orchestrate(), undefined, options)).rejects.toThrow(
        "Orchestrator is off. Edit or remove this message.",
      );
    expect(t.compose).not.toHaveBeenCalled();
    expect(t.turns).toHaveLength(0);
  });

  it("is refused while the chat is being deleted", async () => {
    const t = await withEpics();
    const { deletingSessions } = t.engine as unknown as { deletingSessions: Set<string> };
    deletingSessions.add(t.id);
    await expect(t.engine.command(t.orchestrate(), undefined, own)).rejects.toMatchObject({
      code: "COMMAND_BUSY",
    });
    deletingSessions.delete(t.id);
    expect(t.compose).not.toHaveBeenCalled();
  });

  it("refuses rewind and clear before any provider call while its epic is open", async () => {
    const t = await withEpics();
    const value = await t.store.session(t.id);
    await t.store.save(
      {
        ...value,
        revision: value.revision + 1,
        session: {
          ...value.session,
          blocks: [{ id: "u1", role: "user", text: "Check the shop" }],
        },
      },
      { type: "test.seed" },
    );
    await t.engine.command(t.orchestrate(), undefined, own);
    const rewind = () =>
      t.engine.rewind({ type: "rewind", commandId: "rewind", sessionId: t.id, blockId: "u1" });
    const clear = () => t.engine.clearConversation(t.send("/clear", { commandId: "clear" }));
    await expect(rewind()).rejects.toThrow("open epic");
    await expect(clear()).rejects.toThrow("open epic");
    expect(t.provider.stop).not.toHaveBeenCalled();

    const [epic] = await t.epics.list();
    await t.epics.cancel(epic.id);
    await clear();
    expect((await t.store.session(t.id)).session.blocks).toEqual([]);
  });
});
