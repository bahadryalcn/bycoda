import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionMessageAuthor } from "../src/features/sessions/model/session";
import { cleanups, setup } from "./engine-support/engine.test-support";
import { HostEpics } from "./epics/epics";
import { operatorCovers } from "./operator/operator-access";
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
  context.engine.workModes = true;
  const { engine, store, id } = context;
  const send = (text: string, extra: Record<string, unknown> = {}) => ({
    type: "send",
    commandId: "message",
    sessionId: id,
    text,
    ...extra,
  });
  const covered = async () =>
    operatorCovers(
      store,
      { action: "projects.organization.patch", input: { change: { kind: "folderMove" } } },
      await store.session(id),
      (sessionId) => store.session(sessionId),
    );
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
  return { ...context, send, covered, configure };
}

describe("Operator", () => {
  it("covers only the run that the owner's message started", async () => {
    const t = await chat();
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

  it("is off, and the text is an ordinary message, until the Host has the modes", async () => {
    const t = await chat();
    t.engine.workModes = false;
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

  it("refuses a saved draft, whose author is not certain", async () => {
    const t = await chat();
    await t.engine.command({
      type: "draft",
      commandId: "draft",
      sessionId: t.id,
      text: "/operator sort",
    });
    await expect(
      t.engine.command(t.send("/operator sort", { draftBlockId: "draft" }), undefined, own),
    ).rejects.toThrow("not from a saved draft");
    expect(t.turns).toHaveLength(0);
  });

  async function running() {
    const t = await chat();
    t.provider.steer = vi.fn(async () => {});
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
    expect(t.provider.answer).toHaveBeenCalledExactlyOnceWith(
      ...[t.id, 9, reply],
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

describe("the access limit of a message that Operator approved", () => {
  const message = (sessionId: string, expectedRevision: number) => ({
    action: "sessions.message",
    input: { requestId: "op", sessionId, expectedRevision, text: "Please check" },
  });

  /** Another chat of the owner, with Operator on, gets one message to `t` approved. */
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
      { type: "send", commandId: "start", sessionId, text: "/operator ask the other chat" },
      undefined,
      own,
    );
    await t.waitForTurnStart();
    const { revision } = await t.store.session(t.id);
    expect(
      await operatorCovers(
        t.store,
        message(t.id, revision),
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
    await expect(run("refused")).rejects.toThrow("access is now higher");
    expect((await t.store.session(t.id)).revision).toBe(revision);
    expect(t.turns).toHaveLength(1);

    await t.configure("lower", "supervised");
    await run("allowed");
    await t.waitForTurnStart(2);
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
        "access is now higher",
      ),
    );
    expect(t.provider.steer).not.toHaveBeenCalled();
    for (const turn of t.turns) turn.finish();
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

  it("is refused until the Host has the modes, and never makes a task from /task", async () => {
    const t = await withEpics();
    await expect(
      t.engine.command(t.orchestrate("/task Fix the label"), undefined, own),
    ).rejects.toThrow("another command");
    t.engine.workModes = false;
    await expect(t.engine.command(t.orchestrate(), undefined, own)).rejects.toThrow(
      "Invalid turn intent",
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
