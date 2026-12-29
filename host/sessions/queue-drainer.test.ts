import { StoreDatabase } from "../store-db";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isTransientDrainError, QueueDrainer, queueRowCommands } from "./queue-drainer";
import { CLAIM_GRACE_MS, SessionQueues } from "./session-queue";
import { QUEUE_LEASE_TTL_MS } from "../../src/features/connections/model/sharedQueue";

const row = (id: string, extra: object = {}) => ({ id, text: id, attachments: [], ...extra });
const databases: StoreDatabase[] = [];
const drainers: QueueDrainer[] = [];

function setup(ready = true) {
  const db = new StoreDatabase(":memory:");
  databases.push(db);
  const queues = new SessionQueues(db);
  const world = { ready, sent: [] as string[], refuse: undefined as string | undefined };
  const drainer = new QueueDrainer(queues, {
    ready: () => world.ready,
    send: (_id, message) => {
      if (world.refuse) throw new Error(world.refuse);
      world.sent.push(message.id);
      world.ready = false; // the turn it started is running
    },
    transaction: async (action) => await action(),
  });
  drainers.push(drainer);
  const enqueue = async (id = "chat", owner?: string, status: "active" | "paused" = "active") =>
    await queues.change(id, { messages: [] }, { messages: [row("a"), row("b")], status }, owner);
  return { queues, world, drainer, enqueue, db };
}
/** Microtasks run: the drainer looks at a queue after the current call stack. */
const settle = async () => {
  await Promise.all(drainers.map(async (drainer) => await drainer.idle()));
};

/**
 * The database's own deadline timers are faked too, and a reply from its worker thread
 * arrives over real IO. A round trip after the drainer settles drains that FIFO, so only
 * the drainer's timers are left to count, however slow the machine.
 */
const timerCount = async (queues: SessionQueues) => {
  await settle();
  await queues.get("chat");
  await settle();
  return vi.getTimerCount();
};

/**
 * Advances in slices and lets the database answer in between. The database's boundary deadline
 * is faked too, so one long jump over a pending real reply would read as a dead worker.
 */
const advance = async (queues: SessionQueues, ms: number) => {
  for (let left = ms; left > 0; left -= 1_000) {
    await vi.advanceTimersByTimeAsync(Math.min(left, 1_000));
    await settle();
    await queues.get("chat");
  }
};

it("drains immediately when a mobile client returns its own legacy lease on resume", async () => {
  const { queues, world, enqueue } = setup();
  const before = await enqueue("chat", "mobile:one", "paused");
  await settle();
  expect(world.sent).toEqual([]);
  await queues.serve(
    "change",
    "chat",
    "mobile:one",
    { leaseAware: true },
    {
      before,
      after: { ...before, status: "active" },
    },
  );
  await settle();
  expect(world.sent).toEqual(["a"]);
});

it("does not launch durable pending rows before explicit activation, and persists an interrupted hold after close", async () => {
  const db = new StoreDatabase(":memory:");
  databases.push(db);
  const queues = new SessionQueues(db);
  const send = vi.fn();
  const drainer = new QueueDrainer(
    queues,
    {
      ready: () => true,
      send,
      transaction: async (action) => await db.scope(action),
    },
    Date.now,
    false,
  );
  drainers.push(drainer);
  await drainer.ready;
  await queues.change(
    "chat",
    { messages: [] },
    { messages: [row("a"), row("b")], status: "active" },
  );
  await drainer.idle();
  expect(send).not.toHaveBeenCalled();
  await drainer.start();
  await drainer.idle();
  expect(send).toHaveBeenCalledTimes(2);
  await queues.change("chat", { messages: [] }, { messages: [row("c")], status: "active" });
  await drainer.close();
  await drainer.settled("chat", { interrupted: true, reason: "Host stopped" });
  const queue = await queues.get("chat");
  expect(queue.messages.map((message) => message.id)).toEqual(["c"]);
  expect(queue.status).toBe("paused");
  expect(queue.holdReason).toBe("Host stopped");
});

it("leaves a steered head in the queue and skips it while marked to steer", async () => {
  const db = new StoreDatabase(":memory:");
  databases.push(db);
  const queues = new SessionQueues(db);
  const sent: string[] = [];
  const drainer = new QueueDrainer(queues, {
    ready: () => true,
    send: async (id, message) => {
      sent.push(message.id);
      await queues.markSteer(id, message.id, "run-1");
      return "steered" as const;
    },
    transaction: async (action) => await action(),
  });
  drainers.push(drainer);
  await queues.change("chat", { messages: [] }, { messages: [row("a")], status: "active" });
  await settle();
  expect(sent).toEqual(["a"]);
  const after = await queues.get("chat");
  expect(after.messages.map((message) => message.id)).toEqual(["a"]);
  expect(after.steerWhenReady).toEqual({ a: "run-1" });
  drainer.kick("chat");
  await settle();
  expect(sent).toEqual(["a"]);
});

beforeEach(() =>
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  }),
);
afterEach(async () => {
  for (const drainer of drainers.splice(0)) await drainer.close();
  for (const db of databases.splice(0)) await db.close();
  vi.useRealTimers();
});

it("sends the head of an unleased queue the moment it appears, then the next one when the turn settles", async () => {
  const { world, queues, drainer, enqueue } = setup();
  await enqueue();
  await settle();
  expect(world.sent).toEqual(["a"]);
  expect((await queues.get("chat")).messages.map((message) => message.id)).toEqual(["b"]);
  // The turn started by "a" is running: the rest waits, however often it is asked.
  drainer.kick("chat");
  await settle();
  expect(world.sent).toEqual(["a"]);
  world.ready = true;
  drainer.kick("chat"); // the engine's settled event
  await settle();
  expect(world.sent).toEqual(["a", "b"]);
  expect((await queues.get("chat")).messages).toEqual([]);
});

it("leaves a queue with a live lease to its holder and takes over once the lease runs out, with the one timer", async () => {
  const { world, queues, enqueue } = setup();
  await enqueue("chat", "desktop:a");
  await settle();
  expect(world.sent).toEqual([]);
  expect(await timerCount(queues)).toBe(1);
  await advance(queues, QUEUE_LEASE_TTL_MS - 1_000);
  expect(world.sent).toEqual([]);
  // The holder keeps it alive on its heartbeat: the timer moves, nothing is sent.
  expect(await queues.renew("chat", "desktop:a", 1)).not.toBeNull();
  await advance(queues, QUEUE_LEASE_TTL_MS - 1_000);
  expect(world.sent).toEqual([]);
  await advance(queues, 2_000);
  await settle();
  expect(world.sent).toEqual(["a"]);
  expect(await timerCount(queues)).toBe(0);
});

it("does not drain a paused queue, a row being edited or an unconfirmed head", async () => {
  const { world, queues, enqueue } = setup();
  await enqueue("paused", undefined, "paused");
  const editing = await queues.change(
    "editing",
    { messages: [] },
    { messages: [row("a")], status: "paused" },
  );
  await queues.change("editing", editing, { ...editing, status: "active", editingId: "a" });
  const flagged = await queues.change(
    "flagged",
    { messages: [] },
    { messages: [row("a", { deliveryUnknown: true })], status: "paused" },
  );
  await queues.change("flagged", flagged, { ...flagged, status: "active" });
  await settle();
  expect(world.sent).toEqual([]);
});

it("finds waiting queues again after a restart", async () => {
  const { world, db, drainer, queues } = setup();
  await drainer.close();
  await queues.change("chat", { messages: [] }, { messages: [row("a")], status: "active" });
  const restarted = new QueueDrainer(new SessionQueues(db), {
    ready: () => true,
    send: (_id, message) => void world.sent.push(message.id),
    transaction: async (action) => await action(),
  });
  drainers.push(restarted);
  await settle();
  expect(world.sent).toEqual(["a"]);
});

it("holds the queue for its owner when the host refuses the message, and keeps it when a turn raced in", async () => {
  const { world, queues, enqueue } = setup();
  world.refuse = "Draft not found";
  await enqueue();
  await settle();
  expect(world.sent).toEqual([]);
  expect(await queues.get("chat")).toMatchObject({ status: "paused" });
  expect((await queues.get("chat")).messages.map((message) => message.id)).toEqual(["a", "b"]);
  // A refusal because the conversation just started running is not a hold.
  const raced = setup();
  raced.world.refuse = "This session is already running";
  const original = raced.world;
  await raced.drainer.close();
  const drainer = new QueueDrainer(raced.queues, {
    ready: () => original.ready,
    send: () => {
      original.ready = false;
      throw new Error("This session is already running");
    },
    transaction: async (action) => await action(),
  });
  drainers.push(drainer);
  await raced.enqueue();
  await settle();
  expect((await raced.queues.get("chat")).status).toBe("active");
});

it("gives up on the claim of a sender that is gone and never sends that row again by itself", async () => {
  const { world, queues, drainer, enqueue } = setup();
  const owned = await enqueue("chat", "desktop:a");
  await queues.claim("chat", "a", "desktop:a", owned.revision);
  await advance(queues, QUEUE_LEASE_TTL_MS + 5);
  drainer.kick("chat");
  await settle();
  expect(world.sent).toEqual([]);
  expect(await queues.get("chat")).toMatchObject({ status: "paused" });
  expect((await queues.get("chat")).messages[0]).toMatchObject({ id: "a", deliveryUnknown: true });
});

it("reaps an expired non-holder edit without a claim and wakes automatic drain", async () => {
  const { world, queues } = setup();
  const initial = await queues.serve(
    "change",
    "chat",
    "remote:b",
    { leaseAware: true },
    {
      before: { messages: [] },
      after: { messages: [row("a"), row("b")], status: "active", editingId: "a" },
    },
  );
  expect(initial.editingId).toBe("a");
  await settle();
  expect(world.sent).toEqual([]);
  expect(await timerCount(queues)).toBe(1);

  // B renews halfway through: the edit still holds back automatic drain.
  await advance(queues, QUEUE_LEASE_TTL_MS / 2);
  expect((await queues.serve("get", "chat", "remote:b", { leaseAware: true })).editingId).toBe("a");
  await advance(queues, QUEUE_LEASE_TTL_MS / 2 + 1_000);
  expect(world.sent).toEqual([]);

  // B disappears: once its edit expires, the drainer reaps editingId and sends automatically.
  await advance(queues, QUEUE_LEASE_TTL_MS / 2 + 1_000);
  await settle();
  expect(world.sent).toEqual(["a"]);
  expect((await queues.get("chat")).editingId).toBeUndefined();
});

it("reaps a disconnected editor's edit even while another desktop renews its drain lease", async () => {
  const { world, queues } = setup();
  const queued = await queues.serve(
    "change",
    "chat",
    "desktop:a",
    { leaseAware: true },
    {
      before: { messages: [] },
      after: { messages: [row("a")], status: "active" },
    },
  );
  const leaseA = await queues.serve("lease", "chat", "desktop:a", { leaseAware: true });
  await queues.serve(
    "change",
    "chat",
    "remote:b",
    { leaseAware: true },
    { before: leaseA, after: { ...leaseA, editingId: "a" } },
  );
  await settle();
  expect(world.sent).toEqual([]);
  expect(queued.messages).toHaveLength(1);

  // Desktop A keeps renewing its lease while B disappears.
  await advance(queues, QUEUE_LEASE_TTL_MS / 2);
  expect(await queues.renew("chat", "desktop:a", leaseA.drain!.epoch)).not.toBeNull();
  expect((await queues.get("chat")).editingId).toBe("a");
  await advance(queues, QUEUE_LEASE_TTL_MS / 2 + 2_000);
  await settle();
  expect((await queues.get("chat")).editingId).toBeUndefined();
  // Desktop A still holds its lease so the Host does not steal drain, while A can now send.
  expect(world.sent).toEqual([]);
  expect(queues.live(await queues.get("chat"))).toBe(true);
});

it("turns a queued row into the host's own commands", () => {
  const session = { harness: "codex", model: "gpt", runtimeMode: "supervised", modelSettings: {} };
  expect(queueRowCommands("s", row("r", { intent: "plan" }) as never, session)).toEqual([
    {
      type: "send",
      commandId: "queue-drain:s:r",
      sessionId: "s",
      text: "r",
      attachments: [],
      intent: "plan",
    },
  ]);
  const noteCard = { id: "note-a", slug: "review", title: "Review", body: "Check the totals" };
  expect(queueRowCommands("s", row("n", { text: "", noteCard }) as never, session)).toEqual([
    {
      type: "send",
      commandId: "queue-drain:s:n",
      sessionId: "s",
      text: "",
      attachments: [],
      noteCard,
    },
  ]);
  // A command takes no note, so the row is held instead of losing it.
  expect(() =>
    queueRowCommands("s", row("x", { text: "/compact", noteCard }) as never, session, true),
  ).toThrow(/desktop/);
  const handoffCard = { from: "claude", to: "codex", brief: "Finish search" };
  expect(queueRowCommands("s", row("h", { text: "", handoffCard }) as never, session)).toEqual([
    {
      type: "send",
      commandId: "queue-drain:s:h",
      sessionId: "s",
      text: "",
      attachments: [],
      handoffCard,
    },
  ]);
  expect(() =>
    queueRowCommands("s", row("x", { text: "/compact", handoffCard }) as never, session, true),
  ).toThrow(/desktop/);
  const inboxCard = { identifier: "#42", title: "Shop filters", prompt: "Fix the filters" };
  expect(queueRowCommands("s", row("i", { text: "", inboxCard }) as never, session)).toEqual([
    {
      type: "send",
      commandId: "queue-drain:s:i",
      sessionId: "s",
      text: "",
      attachments: [],
      inboxCard,
    },
  ]);
  expect(() =>
    queueRowCommands("s", row("x", { text: "/compact", inboxCard }) as never, session, true),
  ).toThrow(/desktop/);
  expect(queueRowCommands("s", row("c", { text: " /Compact " }) as never, session, true)).toEqual([
    { type: "compact", commandId: "queue-drain:s:c", sessionId: "s" },
  ]);
  // An agent's text is only sent, so it never compacts the conversation.
  for (const text of ["/compact", "  /Compact "])
    expect(queueRowCommands("s", row("a", { text }) as never, session, false)).toEqual([
      { type: "send", commandId: "queue-drain:s:a", sessionId: "s", text, attachments: [] },
    ]);
  const retargeted = queueRowCommands(
    "s",
    row("r", {
      modelTarget: { harness: "codex", model: "other", modelSettings: { effort: "high" } },
    }) as never,
    session,
  );
  expect(retargeted.map((command) => command.type)).toEqual(["configure", "send"]);
  expect(retargeted[0]).toMatchObject({ model: "other", runtimeMode: "supervised" });
  expect(() => queueRowCommands("s", row("x", { text: "/clear" }) as never, session)).toThrow(
    /desktop/,
  );
  const orchestrate = { intent: "orchestrate" };
  expect(queueRowCommands("s", row("o", orchestrate) as never, session)).toEqual([
    expect.objectContaining({ type: "send", text: "o", ...orchestrate }),
  ]);
  for (const text of ["/clear", "/compact"])
    expect(() =>
      queueRowCommands("s", row("x", { text, ...orchestrate }) as never, session, true),
    ).toThrow(/desktop/);
});

it("retains the queued authority on every command instead of adopting a newer owner", () => {
  const session = { harness: "codex", model: "gpt", runtimeMode: "supervised", modelSettings: {} };
  for (const text of ["Message from another conversation", "/compact"]) {
    const commands = queueRowCommands(
      "s",
      {
        ...row("approved", { text }),
        authorityGeneration: 4,
        modelTarget: { harness: "codex", model: "other", modelSettings: {} },
      } as never,
      session,
    );
    expect(commands).toHaveLength(2);
    expect(commands.every((command) => command.authorityGeneration === 4)).toBe(true);
  }
});

it("keeps the conversation's current account on the same provider and takes the row's on a switch", () => {
  const session = {
    harness: "codex",
    model: "gpt",
    runtimeMode: "supervised",
    modelSettings: {},
    providerAccountId: "work",
  };
  const targeted = (providerAccountId?: string, harness = "codex", model = "gpt") =>
    row("r", {
      modelTarget: {
        harness,
        model,
        modelSettings: {},
        ...(providerAccountId ? { providerAccountId } : {}),
      },
    }) as never;
  // Queued on "personal", then the owner switched to "work" (say after a usage limit).
  expect(
    queueRowCommands("s", targeted("personal"), session).map((command) => command.type),
  ).toEqual(["send"]);
  expect(queueRowCommands("s", targeted(), session).map((command) => command.type)).toEqual([
    "send",
  ]);
  const [model] = queueRowCommands("s", targeted("personal", "codex", "gpt-mini"), session);
  expect(model).toMatchObject({ type: "configure", model: "gpt-mini" });
  expect(model).not.toHaveProperty("providerAccountId");
  expect(queueRowCommands("s", targeted("personal", "claude", "opus"), session)[0]).toMatchObject({
    type: "configure",
    harness: "claude",
    providerAccountId: "personal",
  });
});

it("drains six distinct targets in insertion order after each successful turn", async () => {
  const { queues, world, drainer } = setup(false);
  const targets = ["claude", "codex", "grok", "cursor", "opencode", "pi"] as const;
  const rows = targets.map((harness, index) =>
    row(String(index), {
      modelTarget: { harness, model: `model-${index}`, modelSettings: { effort: String(index) } },
    }),
  );
  await queues.change("chat", { messages: [] }, { messages: rows, status: "active" });
  for (let index = 0; index < rows.length; index++) {
    world.ready = true;
    await drainer.settled("chat");
    await settle();
    expect(world.sent).toEqual(rows.slice(0, index + 1).map((message) => message.id));
    if (index < rows.length - 1) expect((await queues.get("chat")).status).toBe("active");
  }
});

// H1: a steer or "send now" claim carries no lease; the drainer must not mistake it for a dead sender.
it("leaves a fresh leaseless claim alone and gives up on it only after the grace", async () => {
  const { world, queues, drainer, enqueue } = setup();
  const queue = await enqueue("chat", undefined, "paused");
  const active = await queues.change("chat", queue, { ...queue, status: "active" });
  world.ready = false; // a turn runs on the host; the steer goes to it
  const claimed = await queues.claim("chat", "a", "desktop:a", active.revision, true);
  drainer.kick("chat");
  await settle();
  expect(await queues.get("chat")).toMatchObject({ status: "active", claim: { id: "a" } });
  expect((await queues.get("chat")).messages[0].deliveryUnknown).toBeUndefined();
  // The steer is accepted: the queue goes on, nothing is held.
  const done = await queues.finish("chat", claimed.claim!.token, true);
  expect(done).toMatchObject({ status: "active" });
  expect(done.messages.map((message) => message.id)).toEqual(["b"]);
  // A sender that never answers is given up on, by the one timer, past the grace.
  const stuck = await queues.claim("chat", "b", "desktop:a", done.revision, true);
  expect(stuck.claim).toBeDefined();
  expect(await timerCount(queues)).toBe(1);
  await vi.advanceTimersByTimeAsync(CLAIM_GRACE_MS + 10);
  await settle();
  expect(await queues.get("chat")).toMatchObject({ status: "paused" });
  expect((await queues.get("chat")).messages[0]).toMatchObject({ id: "b", deliveryUnknown: true });
});

// M4: a stale claim must not block the conversation just because its queue is paused.
it("gives up on a stale claim of a paused queue", async () => {
  const { queues, enqueue } = setup();
  const queue = await enqueue("chat", undefined, "active");
  await queues.claim("chat", "a", "desktop:a", queue.revision, true);
  await queues.hold("chat");
  expect((await queues.get("chat")).claim).toBeDefined();
  await vi.advanceTimersByTimeAsync(CLAIM_GRACE_MS + 10);
  await settle();
  expect((await queues.get("chat")).claim).toBeUndefined();
  expect((await queues.get("chat")).messages[0].deliveryUnknown).toBe(true);
});

// H2: what the turn that just ended says about the queue behind it.
it("goes on after a turn that ended well, but holds the queue after a Stop or a failure", async () => {
  const { world, drainer, enqueue } = setup();
  await enqueue();
  await settle();
  expect(world.sent).toEqual(["a"]);
  world.ready = true;
  await drainer.settled("chat", {});
  await settle();
  expect(world.sent).toEqual(["a", "b"]);

  // The user stopped the turn: the owner decides when the rest goes.
  const stopped = setup();
  await stopped.enqueue();
  await settle();
  stopped.world.ready = true;
  await stopped.drainer.settled("chat", { cancelled: true });
  await settle();
  expect(stopped.world.sent).toEqual(["a"]);
  expect(await stopped.queues.get("chat")).toMatchObject({
    status: "paused",
    holdReason: "stopped",
  });
  stopped.drainer.kick("chat");
  await settle();
  expect(stopped.world.sent).toEqual(["a"]);

  // The provider failed: one failure does not burn the whole queue.
  const failed = setup();
  await failed.queues.change(
    "chat",
    { messages: [] },
    { messages: [row("a"), row("b"), row("c")], status: "active" },
  );
  await settle();
  failed.world.ready = true;
  await failed.drainer.settled("chat", { error: "Provider crashed" });
  await settle();
  await failed.drainer.kickAll();
  await settle();
  expect(failed.world.sent).toEqual(["a"]);
  expect(await failed.queues.get("chat")).toMatchObject({
    status: "paused",
    holdReason: "Provider crashed",
  });
  expect((await failed.queues.get("chat")).messages.map((message) => message.id)).toEqual([
    "b",
    "c",
  ]);

  // A turn cut short (the host stopped or restarted, its storage failed) is not a
  // turn that ended well: the owner decides, so nothing is sent on its own.
  const closing = setup();
  await closing.enqueue();
  await settle();
  closing.world.ready = true;
  await closing.drainer.settled("chat", {
    interrupted: true,
    reason: "Host restarted. This turn was interrupted; inspect its work before continuing.",
  });
  await settle();
  await closing.drainer.kickAll();
  await settle();
  expect(closing.world.sent).toEqual(["a"]);
  expect(await closing.queues.get("chat")).toMatchObject({
    status: "paused",
    holdReason: "Host restarted. This turn was interrupted; inspect its work before continuing.",
  });
});

// F6: a Stop discards the results of the children it stopped and holds what the owner wrote.
it("drops delegation notices on a Stop and sends nothing of a notices-only queue", async () => {
  const notice = (id: string) =>
    row(id, { author: { kind: "delegation", runId: "r1", title: "Child", reason: "completion" } });
  const mixed = setup(false);
  await mixed.queues.change(
    "chat",
    { messages: [] },
    { messages: [notice("n1"), row("mine"), notice("n2")], status: "active" },
  );
  await settle();
  mixed.world.ready = true;
  await mixed.drainer.settled("chat", { cancelled: true });
  await settle();
  expect(mixed.world.sent).toEqual([]);
  expect(await mixed.queues.get("chat")).toMatchObject({
    status: "paused",
    holdReason: "stopped",
  });
  expect((await mixed.queues.get("chat")).messages.map((message) => message.id)).toEqual(["mine"]);

  const only = setup(false);
  await only.queues.change(
    "chat",
    { messages: [] },
    { messages: [notice("n1")], status: "active" },
  );
  await settle();
  only.world.ready = true;
  await only.drainer.settled("chat", { cancelled: true });
  await settle();
  only.drainer.kick("chat");
  await settle();
  expect(only.world.sent).toEqual([]);
  expect((await only.queues.get("chat")).messages).toEqual([]);

  // A failure or a restart is not a Stop: its notices wait for the owner with the rest.
  const failed = setup(false);
  await failed.queues.change(
    "chat",
    { messages: [] },
    { messages: [notice("n1")], status: "active" },
  );
  await failed.drainer.settled("chat", { error: "Provider crashed" });
  expect((await failed.queues.get("chat")).messages.map((message) => message.id)).toEqual(["n1"]);
});

// H2: a host that is busy for a moment says nothing about the message.
it("keeps a queue that met a host which is stopping, rewinding or switching, and sends when it can", async () => {
  for (const message of [
    "Host is stopping",
    "A conversation change is in progress",
    "Wait for the branch switch to finish",
    "LEASE_HELD: This session is running in bycoda on that computer.",
  ]) {
    const { world, queues, drainer, enqueue } = setup();
    world.refuse = message;
    await enqueue();
    await settle();
    expect(world.sent).toEqual([]);
    expect((await queues.get("chat")).status).toBe("active");
    expect((await queues.get("chat")).messages).toHaveLength(2);
    world.refuse = undefined;
    drainer.kickWaiting();
    await settle();
    expect(world.sent).toEqual(["a"]);
  }
});

it("holds the queue with the reason when the host refuses a message for good", async () => {
  const { world, queues, enqueue } = setup();
  world.refuse = "Draft not found";
  await enqueue();
  await settle();
  expect(await queues.get("chat")).toMatchObject({
    status: "paused",
    holdReason: "Draft not found",
  });
});

// M5: a holder that could send but does not is not kept alive.
it("classifies refusals that only mean the conversation is busy", () => {
  for (const text of [
    "This session is already running",
    "Host is stopping",
    "A conversation change is in progress",
    "Wait for the branch switch to finish",
    "Session cleanup is still pending.",
    "Wait for the current turn before changing settings",
    "LEASE_HELD: busy",
  ])
    expect(isTransientDrainError(new Error(text))).toBe(true);
  for (const text of ["Draft not found", "The host cannot send this queued message."])
    expect(isTransientDrainError(new Error(text))).toBe(false);
});

const report = (id: string, extra: object = {}) =>
  row(id, {
    author: { kind: "delegation", runId: "r1", title: "Child", reason: "completion" },
    ...extra,
  });

// Nobody sees a queue of only subagent results, so nobody can resume it.
it("sends held subagent results after the next turn that ends well, each one once", async () => {
  const { world, queues, drainer } = setup(false);
  await queues.change(
    "chat",
    { messages: [] },
    { messages: [report("n1"), report("n2")], status: "active" },
  );
  await drainer.settled("chat", { interrupted: true, reason: "Host restarted." });
  world.ready = true;
  // Another failed or cut short turn changes nothing, so a failure never starts a retry.
  await drainer.settled("chat", { error: "Provider crashed" });
  await drainer.settled("chat", { interrupted: true });
  await drainer.kickAll();
  await settle();
  expect(world.sent).toEqual([]);
  expect(await queues.get("chat")).toMatchObject({
    status: "paused",
    holdReason: "Host restarted.",
  });

  await drainer.settled("chat", {});
  await settle();
  expect(world.sent).toEqual(["n1"]);
  expect((await queues.get("chat")) as object).not.toHaveProperty("holdReason");
  // The turn of the first result fails: the second one waits again instead of being tried.
  world.ready = true;
  await drainer.settled("chat", { error: "Provider crashed" });
  await settle();
  expect(world.sent).toEqual(["n1"]);
  expect(await queues.get("chat")).toMatchObject({
    status: "paused",
    holdReason: "Provider crashed",
  });
  await drainer.settled("chat", {});
  await settle();
  expect(world.sent).toEqual(["n1", "n2"]);
  world.ready = true;
  await drainer.settled("chat", {});
  await settle();
  expect(world.sent).toEqual(["n1", "n2"]);
  expect((await queues.get("chat")).messages).toEqual([]);
});

it("tries a refused subagent result once per turn that ends well", async () => {
  const { world, queues, drainer } = setup();
  world.refuse = "Draft not found";
  await queues.change("chat", { messages: [] }, { messages: [report("n1")], status: "active" });
  await settle();
  const refused = vi.spyOn(queues, "hold");
  await drainer.kickAll();
  await settle();
  expect(refused).not.toHaveBeenCalled();
  await drainer.settled("chat", {});
  await settle();
  expect(refused).toHaveBeenCalledTimes(1);
  expect(await queues.get("chat")).toMatchObject({
    status: "paused",
    holdReason: "Draft not found",
  });
  expect((await queues.get("chat")).messages.map((message) => message.id)).toEqual(["n1"]);
});

it("keeps a held queue with any other message, a claim, an edit, a doubt or a live lease", async () => {
  const held = async (
    messages: object[],
    prepare?: (queues: SessionQueues) => Promise<unknown>,
  ) => {
    const { world, queues, drainer } = setup(false);
    await queues.change("chat", { messages: [] }, { messages, status: "active" } as never);
    await prepare?.(queues);
    await queues.hold("chat", "Provider crashed");
    world.ready = true;
    await drainer.settled("chat", {});
    await settle();
    expect(world.sent).toEqual([]);
    expect(await queues.get("chat")).toMatchObject({
      status: "paused",
      holdReason: "Provider crashed",
    });
  };
  await held([report("n1"), row("mine")]);
  // The queue panel lists an agent message without an author, so the owner decides.
  await held([row("agent_message_1")]);
  await held([report("n1"), row("session_control_1")]);
  await held([report("n1"), report("n2", { deliveryUnknown: true })]);
  await held([report("n1")], async (queues) => {
    const { revision } = await queues.get("chat");
    await queues.claim("chat", "n1", "desktop:a", revision, true);
  });
  await held([report("n1")], async (queues) => {
    const before = await queues.get("chat");
    await queues.change("chat", before, { ...before, editingId: "n1" });
  });
  await held([report("n1")], (queues) => queues.acquire("chat", "desktop:a"));
});

it("leaves the owner's pause and Stop alone after a turn that ended well", async () => {
  // The app's own Stop pauses without a reason, also when the turn ended well before the Stop
  // reached it.
  const paused = setup();
  await paused.queues.change(
    "chat",
    { messages: [] },
    { messages: [report("n1")], status: "paused" },
  );
  await paused.drainer.settled("chat", {});
  await settle();
  expect(paused.world.sent).toEqual([]);
  expect((await paused.queues.get("chat")).status).toBe("paused");

  // A Stop during a turn that ran behind a hold of the Host makes the pause the owner's.
  const stopped = setup(false);
  await stopped.queues.change(
    "chat",
    { messages: [] },
    { messages: [row("agent_message_1")], status: "active" },
  );
  await stopped.queues.hold("chat", "Provider crashed");
  await stopped.drainer.settled("chat", { cancelled: true });
  expect(await stopped.queues.get("chat")).toMatchObject({
    status: "paused",
    holdReason: "stopped",
  });
  stopped.world.ready = true;
  await stopped.drainer.settled("chat", {});
  await settle();
  expect(stopped.world.sent).toEqual([]);
  expect((await stopped.queues.get("chat")).status).toBe("paused");
});

it("keeps reports from starting a turn when Stop arrives after a turn that ended well", async () => {
  const { world, queues, drainer } = setup(false);
  await queues.change("chat", { messages: [] }, { messages: [report("n1")], status: "active" });
  await queues.hold("chat", "Provider crashed");
  await drainer.settled("chat", {});
  expect((await queues.get("chat")).status).toBe("active");
  // The late Stop, in the command service's transaction.
  expect(await queues.holdReports("chat")).toBe(true);
  world.ready = true;
  await drainer.kickAll();
  await drainer.settled("chat", {});
  await settle();
  expect(world.sent).toEqual([]);
  expect(await queues.get("chat")).toMatchObject({ status: "paused", holdReason: "stopped" });
  // Their next message lets the report go on.
  await queues.resumeReports("chat", "message");
  await settle();
  expect(world.sent).toEqual(["n1"]);
});

it("sends a row unchanged after its chat moved to another account", () => {
  const modelSettings = {
    crossAdvisor: '{"harness":"claude","model":"claude:fable","providerAccountId":"personal"}',
  };
  const target = { harness: "claude", model: "opus", modelSettings };
  expect(
    queueRowCommands(
      "s",
      row("r", { modelTarget: { ...target, providerAccountId: "personal" } }) as never,
      { ...target, runtimeMode: "supervised", providerAccountId: "work" },
    ).map((command) => command.type),
  ).toEqual(["send"]);
});
