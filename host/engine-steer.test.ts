import { afterEach, describe, expect, it, vi } from "vitest";
import { TurnNotReadyError } from "../src/integrations/harness/core/types";
import { cleanups, setup } from "./engine-support/engine.test-support";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function running() {
  const context = await setup();
  context.provider.steer = vi.fn(async () => {});
  const receipt = await context.engine.command({
    type: "send",
    commandId: "start",
    sessionId: context.id,
    text: "first",
  });
  await context.waitForTurnStart();
  const runId = receipt.runId!;
  const command = (commandId: string, text = commandId) => ({
    type: "steer" as const,
    commandId,
    sessionId: context.id,
    runId,
    text,
  });
  // An owner's client sends through the command service, which says so; nobody else can.
  const steer = (commandId: string, text = commandId) =>
    context.engine.command(command(commandId, text), undefined, { ownerClient: true });
  // Delegation, the assistant and Work call the engine directly.
  const internal = (commandId: string, text = commandId) =>
    context.engine.command(command(commandId, text));
  const rows = async () => (await context.queues.get(context.id)).messages.map((row) => row.id);
  const block = async (id: string) =>
    (await context.store.session(context.id)).session.blocks.find((entry) => entry.id === id);
  const accept = () => context.turns[0].input.onAccepted?.();
  const event = () => context.turns[0].input.onEvent({ type: "reasoning.delta", text: "thinking" });
  const internals = (name: "steerAdmissions" | "parkedRuns") =>
    (context.engine as unknown as Record<string, Map<string, unknown>>)[name].size;
  return { ...context, runId, steer, internal, command, rows, block, accept, event, internals };
}

describe("steering a command the Host runs itself", () => {
  it("queues the owner's /task as an ordinary row", async () => {
    const t = await running();
    t.accept();
    const receipt = await t.steer("s1", "/task Fix the label");
    expect(await t.steer("s1", "/task Fix the label")).toEqual(receipt);
    const queue = await t.queues.get(t.id);
    expect(queue.messages.map((row) => row.id)).toEqual(["s1"]);
    expect(queue.steerWhenReady).toBeUndefined();
    expect(t.provider.steer).not.toHaveBeenCalled();
  });

  it("refuses the owner's /automation before it is queued", async () => {
    const t = await running();
    t.accept();
    await expect(t.steer("s1", "/automation Every day")).rejects.toMatchObject({
      code: "COMMAND_INVALID",
    });
    expect(await t.rows()).toEqual([]);
    expect(t.provider.steer).not.toHaveBeenCalled();
  });

  it("steers the same text as text when no owner sent it", async () => {
    const t = await running();
    t.accept();
    await t.internal("s1", "/task Fix the label");
    await vi.waitFor(() => expect(t.provider.steer).toHaveBeenCalledOnce());
    expect(vi.mocked(t.provider.steer!).mock.calls[0][0].text).toBe("/task Fix the label");
  });

  it("leaves a marked command queued and still delivers the steers behind it", async () => {
    const t = await running();
    await t.queues.park(t.id, t.runId, { id: "row", text: "/task Fix it", attachments: [] });
    await t.internal("agent");
    await t.steer("s1");
    t.accept();
    await vi.waitFor(() => expect(t.provider.steer).toHaveBeenCalledTimes(2));
    await vi.waitFor(async () => expect(await t.rows()).toEqual(["row"]));
    expect(vi.mocked(t.provider.steer!).mock.calls.map(([input]) => input.text)).toEqual([
      "agent",
      "s1",
    ]);
    expect((await t.queues.get(t.id)).steerWhenReady).toBeUndefined();
    expect(await t.block("row")).toBeUndefined();
    await vi.waitFor(() => expect(t.internals("parkedRuns")).toBe(0));
  });
});

describe("steering a turn that cannot take it yet", () => {
  it("parks the steer as a queued row, then delivers it once and in place when the turn is ready", async () => {
    const t = await running();
    const receipt = await t.steer("s1", "second");
    expect(receipt.runId).toBeUndefined();
    expect(await t.steer("s1", "second")).toEqual(receipt);
    // Nothing is written before the provider's first event, however long the steer waits.
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(t.provider.steer).not.toHaveBeenCalled();
    const queue = await t.queues.get(t.id);
    expect(queue.messages.map((row) => row.id)).toEqual(["s1"]);
    expect(queue.steerWhenReady).toEqual({ s1: t.runId });
    // The message is not in the transcript until the Host writes it.
    expect(await t.block("s1")).toBeUndefined();
    t.accept();
    await vi.waitFor(() => expect(t.provider.steer).toHaveBeenCalledOnce());
    await vi.waitFor(async () => expect(await t.rows()).toEqual([]));
    expect(await t.block("s1")).toMatchObject({
      text: "second",
      continuationOf: "start",
      ownerSubmittedAt: expect.any(Number),
    });
    expect((await t.block("s1"))?.draft).toBeUndefined();
    expect(await t.steer("s1", "second")).toEqual(receipt);
    expect(t.provider.steer).toHaveBeenCalledOnce();
    expect(t.provider.send).toHaveBeenCalledOnce();
    t.turns[0].finish();
    await t.engine.waitForRun(t.id, t.runId);
  });

  it("waits for the provider's own readiness and never writes before it", async () => {
    const t = await running();
    t.accept();
    let ready = false;
    t.provider.steerReady = () => ready;
    await t.steer("s1");
    t.event();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(t.provider.steer).not.toHaveBeenCalled();
    expect((await t.queues.get(t.id)).steerWhenReady).toEqual({ s1: t.runId });
    ready = true;
    t.event();
    await vi.waitFor(() => expect(t.provider.steer).toHaveBeenCalledOnce());
    await vi.waitFor(async () => expect(await t.rows()).toEqual([]));
  });

  it("runs the steer next from the queue when the turn ends before it was ready", async () => {
    const t = await running();
    t.accept();
    t.provider.steerReady = () => false;
    await t.steer("s1");
    t.turns[0].finish();
    await t.engine.waitForRun(t.id, t.runId);
    const queue = await t.queues.get(t.id);
    expect(queue.messages.map((row) => row.id)).toEqual(["s1"]);
    expect(queue.steerWhenReady).toBeUndefined();
    expect(queue.status).toBe("active");
    expect(queue.claim).toBeUndefined();
    expect(t.provider.steer).not.toHaveBeenCalled();
    expect(await t.block("s1")).toBeUndefined();
  });

  it("returns a steer the provider declined before writing to the queue in its place", async () => {
    const t = await running();
    t.provider.steer = vi.fn(async () => {
      throw new TurnNotReadyError("Turn ended before writing");
    });
    t.accept();
    await t.steer("s1");
    await t.steer("s2");
    await vi.waitFor(() => expect(t.provider.steer).toHaveBeenCalledOnce());
    await vi.waitFor(async () => expect((await t.queues.get(t.id)).steerWhenReady).toBeUndefined());
    const queue = await t.queues.get(t.id);
    expect(queue.messages.map((row) => row.id)).toEqual(["s1", "s2"]);
    expect(queue.claim).toBeUndefined();
    expect(queue.messages[0].deliveryUnknown).toBeUndefined();
    expect(await t.block("s1")).toBeUndefined();
    // The batch ended with the first steer that was not delivered.
    expect(t.provider.steer).toHaveBeenCalledOnce();
    t.turns[0].finish();
    await t.engine.waitForRun(t.id, t.runId);
    expect(t.provider.steer).toHaveBeenCalledOnce();
  });

  it("never sends a steer again whose delivery is in doubt", async () => {
    const t = await running();
    t.provider.steer = vi.fn(async () => {
      throw new Error("socket closed after the write began");
    });
    t.accept();
    await t.steer("s1");
    await t.steer("s2");
    await vi.waitFor(async () => expect((await t.queues.get(t.id)).status).toBe("paused"));
    const queue = await t.queues.get(t.id);
    expect(queue.messages.map((row) => row.id)).toEqual(["s1", "s2"]);
    expect(queue.messages[0].deliveryUnknown).toBe(true);
    expect(queue.steerWhenReady).toBeUndefined();
    expect(await t.block("s1")).toMatchObject({ draft: true, followUpDelivery: "uncertain" });
    t.turns[0].finish();
    await t.engine.waitForRun(t.id, t.runId);
    expect(t.provider.steer).toHaveBeenCalledOnce();
  });

  it("keeps the rows and writes nothing when the owner stops the turn", async () => {
    const t = await running();
    t.accept();
    t.provider.steerReady = () => false;
    await t.steer("s1");
    await t.engine.command({
      type: "cancel",
      commandId: "stop",
      sessionId: t.id,
      runId: t.runId,
    });
    await t.engine.waitForRun(t.id, t.runId);
    const queue = await t.queues.get(t.id);
    expect(queue.messages.map((row) => row.id)).toEqual(["s1"]);
    expect(queue.steerWhenReady).toBeUndefined();
    expect(t.provider.steer).not.toHaveBeenCalled();
    await expect(t.steer("after-stop")).rejects.toThrow();
  });

  it("delivers several steers in queue order and leaves normal rows where they are", async () => {
    const t = await running();
    await t.queues.change(
      t.id,
      { messages: [] },
      { messages: [{ id: "normal", text: "normal", attachments: [] }], status: "active" },
    );
    await t.steer("s1", "one");
    await t.steer("s2", "two");
    t.accept();
    await vi.waitFor(() => expect(t.provider.steer).toHaveBeenCalledTimes(2));
    expect(vi.mocked(t.provider.steer!).mock.calls.map(([input]) => input.text)).toEqual([
      "one",
      "two",
    ]);
    await vi.waitFor(async () => expect(await t.rows()).toEqual(["normal"]));
  });

  it("does not promote a steer while its owner edits it, and never one that was removed", async () => {
    const t = await running();
    t.accept();
    t.provider.steerReady = () => false;
    await t.steer("s1", "one");
    await t.steer("s2", "two");
    const before = await t.queues.get(t.id);
    await t.queues.change(t.id, before, { ...before, editingId: "s1" });
    t.provider.steerReady = () => true;
    t.event();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(t.provider.steer).not.toHaveBeenCalled();
    const editing = await t.queues.get(t.id);
    await t.queues.change(t.id, editing, {
      ...editing,
      editingId: undefined,
      messages: editing.messages.filter((row) => row.id !== "s1"),
    });
    t.event();
    await vi.waitFor(() => expect(t.provider.steer).toHaveBeenCalledOnce());
    expect(vi.mocked(t.provider.steer!).mock.calls[0][0].text).toBe("two");
    expect(await t.block("s1")).toBeUndefined();
  });

  it("accepts a steer sent while the turn is still starting", async () => {
    const t = await setup();
    t.provider.steer = vi.fn(async () => {});
    const receipt = await t.engine.command({
      type: "send",
      commandId: "start",
      sessionId: t.id,
      text: "first",
    });
    await t.engine.command(
      {
        type: "steer",
        commandId: "early",
        sessionId: t.id,
        runId: receipt.runId!,
        text: "second",
      },
      undefined,
      { ownerClient: true },
    );
    await t.waitForTurnStart();
    t.turns[0].input.onAccepted?.();
    await vi.waitFor(() => expect(t.provider.steer).toHaveBeenCalledOnce());
    expect(t.provider.send).toHaveBeenCalledOnce();
  });

  it("marks a queued row the owner chose to steer, without moving it", async () => {
    const t = await running();
    t.accept();
    t.provider.steerReady = () => false;
    await t.queues.change(
      t.id,
      { messages: [] },
      {
        messages: [
          { id: "q1", text: "queued one", attachments: [] },
          { id: "q2", text: "queued two", attachments: [] },
        ],
        status: "paused",
      },
    );
    await t.engine.command(
      {
        type: "steer",
        commandId: "steer-q2",
        sessionId: t.id,
        runId: t.runId,
        text: "queued two",
        queued: { id: "q2", clientId: "desktop:pc1", revision: 1 },
      },
      undefined,
      { ownerClient: true },
    );
    expect((await t.queues.get(t.id)).steerWhenReady).toEqual({ q2: t.runId });
    t.provider.steerReady = () => true;
    t.event();
    await vi.waitFor(() => expect(t.provider.steer).toHaveBeenCalledOnce());
    await vi.waitFor(async () => expect(await t.rows()).toEqual(["q1"]));
  });

  it("delivers an owner's parked steer although the client that sent it is gone", async () => {
    const t = await running();
    t.provider.steerReady = () => false;
    await t.steer("s1");
    // Nobody waits for the answer: the receipt was all the client needed.
    expect(await t.rows()).toEqual(["s1"]);
    expect((await t.queues.get(t.id)).steerWhenReady).toEqual({ s1: t.runId });
    t.provider.steerReady = () => true;
    t.accept();
    await vi.waitFor(() => expect(t.provider.steer).toHaveBeenCalledOnce());
    await vi.waitFor(async () => expect(await t.rows()).toEqual([]));
    expect(await t.block("s1")).toMatchObject({ text: "s1" });
  });

  it("keeps an owner's steer queued, and its mark through an edit, until it is delivered", async () => {
    const t = await running();
    t.accept();
    t.provider.steerReady = () => false;
    await t.steer("s1", "original");
    const before = await t.queues.get(t.id);
    await t.queues.change(t.id, before, { ...before, editingId: "s1" });
    const editing = await t.queues.get(t.id);
    await t.queues.change(t.id, editing, {
      ...editing,
      editingId: undefined,
      messages: [{ ...editing.messages[0], text: "edited" }],
    });
    // The edit keeps the mark; the edited text steers once the turn can take it.
    expect((await t.queues.get(t.id)).steerWhenReady).toEqual({ s1: t.runId });
    t.provider.steerReady = () => true;
    t.event();
    await vi.waitFor(() => expect(t.provider.steer).toHaveBeenCalledOnce());
    expect(vi.mocked(t.provider.steer!).mock.calls[0][0].text).toBe("edited");
  });

  it("keeps a parked row when the conversation is rewound after the turn ended", async () => {
    const t = await running();
    t.accept();
    t.provider.steerReady = () => false;
    await t.steer("s1");
    // A rewind waits for the turn; the parked row stays where it is.
    await expect(
      t.engine.rewind({ type: "rewind", commandId: "early", sessionId: t.id, blockId: "start" }),
    ).rejects.toThrow();
    expect((await t.queues.get(t.id)).steerWhenReady).toEqual({ s1: t.runId });
    t.turns[0].finish();
    await t.engine.waitForRun(t.id, t.runId);
    // The owner wrote the waiting message for this conversation, so it may not change under it.
    await expect(
      t.engine.rewind({ type: "rewind", commandId: "rewind", sessionId: t.id, blockId: "start" }),
    ).rejects.toThrow("queue changed");
    expect(await t.block("start")).toBeDefined();
    const queue = await t.queues.get(t.id);
    expect(queue.messages.map((row) => row.id)).toEqual(["s1"]);
    expect(queue.steerWhenReady).toBeUndefined();
    expect(t.provider.steer).not.toHaveBeenCalled();
  });
});

describe("an owner's steer that loses the race with the end of its turn", () => {
  it("is queued once as an ordinary message when the turn already ended", async () => {
    const t = await running();
    t.accept();
    t.turns[0].finish();
    await t.engine.waitForRun(t.id, t.runId);
    const receipt = await t.steer("late");
    expect(await t.steer("late")).toEqual(receipt);
    const queue = await t.queues.get(t.id);
    expect(queue.messages.map((row) => row.id)).toEqual(["late"]);
    expect(queue.status).toBe("active");
    expect(queue.steerWhenReady).toBeUndefined();
    expect(t.internals("parkedRuns")).toBe(0);
    expect(await t.block("late")).toBeUndefined();
    expect(t.provider.steer).not.toHaveBeenCalled();
  });

  it("is queued when the turn is ending, but refused when it ends because of a Stop", async () => {
    const t = await running();
    t.accept();
    const active = (
      t.engine as unknown as { running: Map<string, { ending: boolean; cancelled: boolean }> }
    ).running.get(t.id)!;
    active.ending = true;
    await t.steer("late");
    expect(await t.rows()).toEqual(["late"]);
    expect((await t.queues.get(t.id)).steerWhenReady).toBeUndefined();
    await expect(t.internal("internal")).rejects.toMatchObject({ code: "CONTEXT_CHANGED" });
    active.cancelled = true;
    await expect(t.steer("stopped")).rejects.toMatchObject({ code: "CONTEXT_CHANGED" });
    expect(await t.rows()).toEqual(["late"]);
    expect(t.provider.steer).not.toHaveBeenCalled();
  });

  it("is never written into the turn that replaced its own", async () => {
    const t = await running();
    t.accept();
    t.turns[0].finish();
    await t.engine.waitForRun(t.id, t.runId);
    const next = await t.engine.command({
      type: "send",
      commandId: "second",
      sessionId: t.id,
      text: "second",
    });
    await vi.waitFor(() => expect(t.turns).toHaveLength(2));
    await t.steer("late");
    t.turns[1].input.onAccepted?.();
    t.turns[1].input.onEvent({ type: "reasoning.delta", text: "thinking" });
    const queue = await t.queues.get(t.id);
    expect(queue.messages.map((row) => row.id)).toEqual(["late"]);
    expect(queue.steerWhenReady).toBeUndefined();
    t.turns[1].finish();
    await t.engine.waitForRun(t.id, next.runId);
    expect(await t.rows()).toEqual(["late"]);
    expect(t.provider.steer).not.toHaveBeenCalled();
  });

  it("leaves a queued row it names in its place, unmarked", async () => {
    const t = await running();
    t.accept();
    await t.queues.change(
      t.id,
      { messages: [] },
      {
        messages: [
          { id: "q1", text: "queued one", attachments: [] },
          { id: "q2", text: "queued two", attachments: [] },
        ],
        status: "active",
      },
    );
    t.turns[0].finish();
    await t.engine.waitForRun(t.id, t.runId);
    await t.engine.command(
      {
        ...t.command("steer-q2", "queued two"),
        queued: { id: "q2", clientId: "desktop:pc1", revision: 1 },
      },
      undefined,
      { ownerClient: true },
    );
    const queue = await t.queues.get(t.id);
    expect(queue.messages.map((row) => row.id)).toEqual(["q1", "q2"]);
    expect(queue.steerWhenReady).toBeUndefined();
  });
});

describe("a steer no owner's client sent is run-only", () => {
  it("is refused, and queues nothing, when its turn already ended", async () => {
    const t = await running();
    t.accept();
    t.turns[0].finish();
    await t.engine.waitForRun(t.id, t.runId);
    await expect(t.internal("late")).rejects.toMatchObject({ code: "CONTEXT_CHANGED" });
    expect(await t.rows()).toEqual([]);
  });

  it("does not block a provider event when it was admitted first", async () => {
    const t = await running();
    t.accept();
    const { store, engine } = t;
    const holding = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    // A provider event takes the writer and then the session, as `HostEngine.event` does.
    const event = store.db.scope(async () => {
      holding.resolve();
      await release.promise;
      await (
        engine as unknown as { operations: { run(id: string, work: () => void): Promise<void> } }
      ).operations.run(t.id, () => undefined);
    });
    await holding.promise;
    const command = engine.withCommandAdmission({ check: async () => {} }, () => t.internal("i1"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    release.resolve();
    const timeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error("The command and the event wait for each other")), 2000),
    );
    await Promise.race([Promise.all([event, command]), timeout]);
  });

  it("is removed for good, never queued to run, when the turn ends before it was ready", async () => {
    const t = await running();
    t.accept();
    t.provider.steerReady = () => false;
    await t.internal("i1");
    expect(await t.rows()).toEqual(["i1"]);
    t.turns[0].finish();
    await t.engine.waitForRun(t.id, t.runId);
    expect(await t.rows()).toEqual([]);
    expect(t.provider.steer).not.toHaveBeenCalled();
    expect(await t.block("i1")).toBeUndefined();
    // A retry of the same command is answered from its receipt and never brings it back.
    await t.internal("i1");
    expect(await t.rows()).toEqual([]);
    expect(t.provider.send).toHaveBeenCalledOnce();
  });

  it("is removed when the owner stops the turn, while an owner's row stays", async () => {
    const t = await running();
    t.accept();
    t.provider.steerReady = () => false;
    await t.steer("mine");
    await t.internal("i1");
    await t.engine.command({ type: "cancel", commandId: "stop", sessionId: t.id, runId: t.runId });
    await t.engine.waitForRun(t.id, t.runId);
    expect(await t.rows()).toEqual(["mine"]);
    expect(t.provider.steer).not.toHaveBeenCalled();
  });

  it("is removed when the provider declines it before writing", async () => {
    const t = await running();
    t.provider.steer = vi.fn(async () => {
      throw new TurnNotReadyError("Turn ended before writing");
    });
    t.accept();
    await t.internal("i1");
    await vi.waitFor(() => expect(t.provider.steer).toHaveBeenCalledOnce());
    await vi.waitFor(async () => expect(await t.rows()).toEqual([]));
    expect(await t.block("i1")).toBeUndefined();
    t.turns[0].finish();
    await t.engine.waitForRun(t.id, t.runId);
    expect(await t.rows()).toEqual([]);
    expect(t.provider.send).toHaveBeenCalledOnce();
  });

  it("is removed at the readiness limit, and only that run's rows", async () => {
    const t = await running();
    t.engine.steerReadyLimitMs = 40;
    t.accept();
    t.provider.steerReady = () => false;
    await t.internal("i1");
    await t.steer("mine");
    await vi.waitFor(async () => expect(await t.rows()).toEqual(["mine"]));
    expect((await t.queues.get(t.id)).steerWhenReady).toBeUndefined();
    expect(t.provider.steer).not.toHaveBeenCalled();
  });

  it("is held, never sent again, when its delivery is in doubt", async () => {
    const t = await running();
    t.provider.steer = vi.fn(async () => {
      throw new Error("socket closed after the write began");
    });
    t.accept();
    await t.internal("i1");
    await t.internal("i2");
    await vi.waitFor(async () => expect((await t.queues.get(t.id)).status).toBe("paused"));
    const queue = await t.queues.get(t.id);
    // The one that may have been written stays; the one that certainly was not is gone.
    expect(queue.messages.map((row) => row.id)).toEqual(["i1"]);
    expect(queue.messages[0].deliveryUnknown).toBe(true);
    t.turns[0].finish();
    await t.engine.waitForRun(t.id, t.runId);
    expect(t.provider.steer).toHaveBeenCalledOnce();
    expect(await t.rows()).toEqual(["i1"]);
  });

  it("cannot be turned into a run-next steer by the client's own fields", async () => {
    const t = await running();
    t.accept();
    t.provider.steerReady = () => false;
    await t.engine.command({
      ...t.command("i1"),
      ownerClient: true,
      runNext: true,
      steerRunOnly: [],
    } as never);
    t.turns[0].finish();
    await t.engine.waitForRun(t.id, t.runId);
    expect(await t.rows()).toEqual([]);
  });

  it("refuses to mark a queued row unless an owner's client sent the steer", async () => {
    const t = await running();
    t.accept();
    await t.queues.change(
      t.id,
      { messages: [] },
      { messages: [{ id: "q1", text: "queued", attachments: [] }], status: "paused" },
    );
    await expect(
      t.engine.command({
        ...t.command("steer-q1"),
        queued: { id: "q1", clientId: "desktop:pc1", revision: 1 },
      }),
    ).rejects.toThrow();
    expect((await t.queues.get(t.id)).steerWhenReady).toBeUndefined();
    expect(t.internals("parkedRuns")).toBe(0);
  });

  it("is delivered, and answers delivered", async () => {
    const t = await running();
    t.accept();
    await t.internal("i1");
    const controller = new AbortController();
    expect(await t.engine.commandDelivery(t.id, t.runId, "i1", true, controller.signal)).toBe(
      "delivered",
    );
    expect(t.provider.steer).toHaveBeenCalledOnce();
    await vi.waitFor(async () => expect(await t.rows()).toEqual([]));
  });

  it("answers not delivered once its run ended without writing it", async () => {
    const t = await running();
    t.accept();
    t.provider.steerReady = () => false;
    await t.internal("i1");
    const controller = new AbortController();
    const waiting = t.engine.commandDelivery(t.id, t.runId, "i1", true, controller.signal);
    t.turns[0].finish();
    await t.engine.waitForRun(t.id, t.runId);
    expect(await waiting).toBe("not_delivered");
    expect(await t.rows()).toEqual([]);
  });

  it("at its deadline or on abort withdraws the unclaimed row and answers not delivered", async () => {
    const t = await running();
    t.accept();
    t.provider.steerReady = () => false;
    await t.internal("i1");
    const controller = new AbortController();
    const waiting = t.engine.commandDelivery(t.id, t.runId, "i1", true, controller.signal);
    controller.abort();
    expect(await waiting).toBe("not_delivered");
    expect(await t.rows()).toEqual([]);
    // It can no longer be delivered, whatever the provider does later.
    t.provider.steerReady = () => true;
    t.event();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(t.provider.steer).not.toHaveBeenCalled();
    expect(await t.block("i1")).toBeUndefined();
  });

  it("answers unknown when the abort comes while the row is claimed and being written", async () => {
    const t = await running();
    let finish!: () => void;
    t.provider.steer = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    t.accept();
    await t.internal("i1");
    await vi.waitFor(() => expect(t.provider.steer).toHaveBeenCalledOnce());
    const controller = new AbortController();
    const waiting = t.engine.commandDelivery(t.id, t.runId, "i1", true, controller.signal);
    controller.abort();
    expect(await waiting).toBe("unknown");
    finish();
    await vi.waitFor(async () => expect(await t.rows()).toEqual([]));
    expect(await t.block("i1")).toMatchObject({ text: "i1" });
  });

  it("never both withdraws a row and writes it", async () => {
    for (let round = 0; round < 8; round++) {
      const t = await running();
      t.accept();
      t.provider.steerReady = () => false;
      await t.internal("i1");
      const controller = new AbortController();
      t.provider.steerReady = () => true;
      const waiting = t.engine.commandDelivery(t.id, t.runId, "i1", true, controller.signal);
      t.event();
      if (round % 2) await Promise.resolve();
      controller.abort();
      const answer = await waiting;
      const written = () => vi.mocked(t.provider.steer!).mock.calls.length;
      // Withdrawn means not written; written means it is not reported as not delivered.
      if (answer !== "not_delivered") await vi.waitFor(() => expect(written()).toBe(1));
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(written()).toBe(answer === "not_delivered" ? 0 : 1);
      t.turns[0].finish();
      await t.engine.waitForRun(t.id, t.runId);
      expect(await t.rows()).toEqual(answer === "unknown" ? expect.any(Array) : []);
    }
  });
});

describe("steer bookkeeping", () => {
  it("clears the readiness timer when the provider becomes ready, so it cannot clear other rows", async () => {
    const t = await running();
    t.engine.steerReadyLimitMs = 120;
    t.accept();
    t.provider.steerReady = () => false;
    await t.steer("s1");
    await t.steer("s2");
    let finishFirst!: () => void;
    t.provider.steer = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishFirst = resolve;
        }),
    );
    t.provider.steerReady = () => true;
    t.event();
    await vi.waitFor(() => expect(t.provider.steer).toHaveBeenCalledOnce());
    // The old timer would have fired here, in the middle of the first delivery.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await t.queues.get(t.id)).steerWhenReady).toEqual({ s1: t.runId, s2: t.runId });
    t.provider.steer = vi.fn(async () => {});
    finishFirst();
    await vi.waitFor(async () => expect(await t.rows()).toEqual([]));
    expect(await t.block("s2")).toMatchObject({ text: "s2" });
  });

  it("lets an old timer end no newer wait", async () => {
    const t = await running();
    t.engine.steerReadyLimitMs = 300;
    t.accept();
    t.provider.steerReady = () => false;
    await t.steer("s1");
    await new Promise((resolve) => setTimeout(resolve, 150));
    t.provider.steerReady = () => true;
    t.event();
    await vi.waitFor(async () => expect(await t.rows()).toEqual([]));
    t.provider.steerReady = () => false;
    await t.steer("s2");
    // The first timer would end here (300 ms after it was armed); the new wait is only 150 ms old.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await t.queues.get(t.id)).steerWhenReady).toEqual({ s2: t.runId });
    await vi.waitFor(async () => expect((await t.queues.get(t.id)).steerWhenReady).toBeUndefined());
    expect(await t.rows()).toEqual(["s2"]);
  });

  it("removes an uncertain block when the steer certainly was not written", async () => {
    for (const [owner, how] of [
      [true, "fails"],
      [false, "fails"],
      [true, "retires"],
      [false, "retires"],
    ] as const) {
      const t = await running();
      t.accept();
      t.provider.steerReady = () => false;
      // After the delivery was marked `uncertain`, before the write, the turn is replaced or
      // retired (it only fails the check, or it is cancelled).
      const engine = t.engine as unknown as {
        checkProviderSchedule: (id: string, runId?: string) => Promise<void>;
        running: Map<string, { cancelled: boolean }>;
      };
      const check = engine.checkProviderSchedule.bind(engine);
      vi.spyOn(engine, "checkProviderSchedule").mockImplementation(async (id, runId) => {
        const marked = (await t.store.session(id)).session.blocks.some(
          (block) => block.id === "s1" && block.followUpDelivery === "uncertain",
        );
        if (!marked) return check(id, runId);
        if (how === "fails") throw new Error("The turn changed");
        engine.running.get(id)!.cancelled = true;
      });
      await (owner ? t.steer("s1") : t.internal("s1"));
      t.provider.steerReady = () => true;
      t.event();
      await vi.waitFor(async () =>
        expect((await t.queues.get(t.id)).steerWhenReady).toBeUndefined(),
      );
      expect(t.provider.steer).not.toHaveBeenCalled();
      expect(await t.block("s1")).toBeUndefined();
      expect(await t.rows()).toEqual(owner ? ["s1"] : []);
      t.turns[0].finish();
      await t.engine.waitForRun(t.id, t.runId);
      expect(await t.block("s1")).toBeUndefined();
    }
  });

  it("forgets an admission when its steer is delivered", async () => {
    const t = await running();
    const check = vi.fn(async () => {});
    // Sent before the provider's first event: an admitted command and a provider event do not
    // overlap here, as they do not need to for what this checks.
    await t.engine.withCommandAdmission({ check }, () => t.internal("i1"));
    expect(t.internals("steerAdmissions")).toBe(1);
    t.accept();
    await vi.waitFor(() => expect(t.provider.steer).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(t.internals("steerAdmissions")).toBe(0));
  });

  it("forgets the admission of a steer that never ran, a removed row and a retired run", async () => {
    const t = await running();
    t.provider.steerReady = () => false;
    const check = vi.fn(async () => {});
    await t.engine.withCommandAdmission({ check }, () => t.internal("i1"));
    await t.engine.withCommandAdmission({ check }, () => t.internal("i2"));
    expect(t.internals("steerAdmissions")).toBe(2);
    // The owner removes one row; the run ends before the other was promoted.
    const queue = await t.queues.get(t.id);
    await t.queues.change(t.id, queue, {
      ...queue,
      messages: queue.messages.filter((row) => row.id !== "i1"),
    });
    t.turns[0].finish();
    await t.engine.waitForRun(t.id, t.runId);
    expect(t.internals("steerAdmissions")).toBe(0);
    expect(t.internals("parkedRuns")).toBe(0);
  });

  describe("a steer never stops or restarts running work (guards: the Host never did)", () => {
    const stoppedNothing = (t: Awaited<ReturnType<typeof running>>) => {
      expect(t.provider.cancel).not.toHaveBeenCalled();
      expect(t.provider.stop).not.toHaveBeenCalled();
      expect(t.provider.send).toHaveBeenCalledOnce();
    };

    it("delivers a steer to a ready turn without stopping it", async () => {
      const t = await running();
      t.accept();
      await t.steer("s1", "now");
      await vi.waitFor(() => expect(t.provider.steer).toHaveBeenCalledOnce());
      stoppedNothing(t);
      t.turns[0].finish();
      await t.engine.waitForRun(t.id, t.runId);
    });

    it("waits for steerReady, then delivers once, without stopping the turn", async () => {
      const t = await running();
      t.accept();
      let ready = false;
      t.provider.steerReady = () => ready;
      await t.steer("s1", "later");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(t.provider.steer).not.toHaveBeenCalled();
      stoppedNothing(t);
      ready = true;
      t.event();
      await vi.waitFor(() => expect(t.provider.steer).toHaveBeenCalledOnce());
      t.event();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(t.provider.steer).toHaveBeenCalledOnce();
      stoppedNothing(t);
      t.turns[0].finish();
      await t.engine.waitForRun(t.id, t.runId);
    });

    it("steers a queued row among other waiting rows in place, without stopping the turn", async () => {
      const t = await running();
      t.accept();
      await t.queues.change(
        t.id,
        { messages: [] },
        {
          messages: [
            { id: "q1", text: "one", attachments: [] },
            { id: "q2", text: "two", attachments: [] },
            { id: "q3", text: "three", attachments: [] },
          ],
          status: "paused",
        },
      );
      await t.engine.command(
        {
          type: "steer",
          commandId: "steer-q2",
          sessionId: t.id,
          runId: t.runId,
          text: "two",
          queued: { id: "q2", clientId: "desktop:pc1", revision: 1 },
        },
        undefined,
        { ownerClient: true },
      );
      await vi.waitFor(() => expect(t.provider.steer).toHaveBeenCalledOnce());
      await vi.waitFor(async () => expect(await t.rows()).toEqual(["q1", "q3"]));
      stoppedNothing(t);
    });

    it("delivers several steers in order without stopping the turn", async () => {
      const t = await running();
      await t.steer("s1", "one");
      await t.steer("s2", "two");
      await t.steer("s3", "three");
      t.accept();
      await vi.waitFor(() => expect(t.provider.steer).toHaveBeenCalledTimes(3));
      expect(vi.mocked(t.provider.steer!).mock.calls.map(([input]) => input.text)).toEqual([
        "one",
        "two",
        "three",
      ]);
      stoppedNothing(t);
    });

    it("still stops the turn when the owner presses Stop", async () => {
      const t = await running();
      t.accept();
      t.provider.steerReady = () => false;
      await t.steer("s1");
      await t.engine.command({
        type: "cancel",
        commandId: "stop",
        sessionId: t.id,
        runId: t.runId,
      });
      await t.engine.waitForRun(t.id, t.runId);
      expect(t.provider.cancel).toHaveBeenCalledOnce();
      expect(t.provider.steer).not.toHaveBeenCalled();
    });
  });

  it("leaves nothing behind when the transaction of a steer is rolled back", async () => {
    const t = await running();
    const refused = new Error("Admission refused the accepted command");
    await expect(
      t.engine.withCommandAdmission(
        {
          check: async () => {},
          onAccepted: async () => {
            throw refused;
          },
        },
        () => t.internal("i1"),
      ),
    ).rejects.toThrow("Admission refused");
    expect(await t.rows()).toEqual([]);
    expect(t.internals("steerAdmissions")).toBe(0);
    expect(t.internals("parkedRuns")).toBe(0);
    expect(t.provider.steer).not.toHaveBeenCalled();
  });
});
