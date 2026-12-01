import { afterEach, expect, it } from "vitest";
import { isSessionNotFound } from "./session-authority";
import { StoreDatabase } from "../store-db";
import { SessionQueues } from "./session-queue";
import { reconcileSteerClaims, steerBlockReader } from "./steer-reconcile";

const databases: StoreDatabase[] = [];
const row = (id: string, text = id) => ({ id, text, attachments: [] });
const runOnly = { runOnly: true };
function setup() {
  const db = new StoreDatabase(":memory:");
  databases.push(db);
  return { db, queues: new SessionQueues(db) };
}
afterEach(async () => {
  for (const db of databases.splice(0)) await db.close();
});
const ids = async (queues: SessionQueues) =>
  (await queues.get("chat")).messages.map((entry) => entry.id);

it("removes a run-only steer for good when its run ends, and keeps the owner's rows", async () => {
  const { queues } = setup();
  await queues.park("chat", "run-1", row("mine"));
  await queues.park("chat", "run-1", row("internal"), runOnly);
  await queues.park("chat", "run-2", row("later"), runOnly);
  await queues.clearRun("chat", "run-1");
  const queue = await queues.get("chat");
  expect(queue.messages.map((entry) => entry.id)).toEqual(["mine", "later"]);
  expect(queue.steerWhenReady).toEqual({ later: "run-2" });
  // It can never be added again, not even by a retry of the same command.
  await queues.park("chat", "run-1", row("internal"), runOnly);
  expect(await ids(queues)).toEqual(["mine", "later"]);
  expect(await queues.nextParked("chat", "run-1")).toEqual({ kind: "none" });
});

it("never lets a client choose run-only: the row a client round-trips stays as the Host marked it", async () => {
  const { queues } = setup();
  await queues.park("chat", "run-1", row("internal"), runOnly);
  const before = await queues.get("chat");
  await queues.change("chat", before, {
    ...before,
    steerRunOnly: [],
    messages: [...before.messages, row("later")],
  } as never);
  await queues.clearRun("chat", "run-1");
  expect(await ids(queues)).toEqual(["later"]);
});

it.each([
  ["not_delivered", ["later"], undefined, "active"],
  ["unknown", ["internal", "later"], true, "paused"],
] as const)(
  "settles a claimed run-only steer as %s: gone when certainly not written, held when in doubt",
  async (outcome, remaining, held, status) => {
    const { queues } = setup();
    await queues.park("chat", "run-1", row("internal"), runOnly);
    await queues.park("chat", "run-1", row("second"), runOnly);
    await queues.change("chat", await queues.get("chat"), {
      ...(await queues.get("chat")),
      messages: [...(await queues.get("chat")).messages, row("later")],
    });
    const first = await queues.nextParked("chat", "run-1");
    if (first.kind !== "claimed") throw new Error("expected a claim");
    await queues.settleParked("chat", first.token, outcome);
    const queue = await queues.get("chat");
    // The whole batch ended: the other run-only steer of the run is gone as well.
    expect(queue.messages.map((entry) => entry.id)).toEqual(remaining);
    expect(queue.messages[0].deliveryUnknown).toBe(held);
    expect(queue.status).toBe(status);
    expect(queue.claim).toBeUndefined();
    expect(queue.steerWhenReady).toBeUndefined();
    // A held row is never promoted or removed on its own, and run-only no longer applies to it.
    await queues.clearRun("chat", "run-1");
    expect(await ids(queues)).toEqual(remaining);
  },
);

it("never makes an agent's held steer the owner's, after a retry, an edit or a Host restart", async () => {
  const { db, queues } = setup();
  await queues.park("chat", "run-1", row("internal", "/epic Rebuild"), runOnly);
  const first = await queues.nextParked("chat", "run-1");
  if (first.kind !== "claimed") throw new Error("expected a claim");
  expect(first.ownerText).toBe(false);
  await queues.settleParked("chat", first.token, "unknown");
  // A client neither sees the mark nor can clear it.
  const seen = queues.view(await queues.get("chat"), true);
  expect(seen).not.toHaveProperty("agentRows");
  // The owner chose to send it again, edited or not.
  await queues.change("chat", seen, {
    ...seen,
    agentRows: [],
    messages: [row("internal", "/epic Rebuild it all")],
    status: "active",
  } as never);
  const restarted = new SessionQueues(db);
  expect(await restarted.rowSource("chat", "internal")).toEqual({ owner: false });
  await restarted.markSteer("chat", "internal", "run-2");
  expect(await restarted.nextParked("chat", "run-2")).toMatchObject({
    kind: "claimed",
    ownerText: false,
  });
});

it("reads who wrote a row from the stored row", async () => {
  const { queues } = setup();
  const author = {
    kind: "conversation" as const,
    id: "other",
    name: "Other chat",
    reason: "message",
  };
  await queues.park("chat", undefined, row("mine"));
  await queues.park("chat", undefined, row("agent_message_1"));
  await queues.park("chat", undefined, { ...row("authored"), author });
  await queues.park("chat", undefined, row("crew"), { agentText: true });
  expect(await queues.rowSource("chat", "mine")).toEqual({ owner: true });
  expect(await queues.rowSource("chat", "agent_message_1")).toEqual({ owner: false });
  expect(await queues.rowSource("chat", "authored")).toEqual({ owner: false, author });
  expect(await queues.rowSource("chat", "crew")).toEqual({ owner: false });
  expect(await queues.rowSource("chat", "gone")).toEqual({ owner: false });
});

it("delivered removes the row and nothing else", async () => {
  const { queues } = setup();
  await queues.park("chat", "run-1", row("internal"), runOnly);
  const first = await queues.nextParked("chat", "run-1");
  if (first.kind !== "claimed") throw new Error("expected a claim");
  await queues.settleParked("chat", first.token, "delivered");
  expect(await ids(queues)).toEqual([]);
});

it("does not clear the mark of a steer that is being delivered", async () => {
  const { queues } = setup();
  await queues.park("chat", "run-1", row("a"), runOnly);
  await queues.park("chat", "run-1", row("b"), runOnly);
  const first = await queues.nextParked("chat", "run-1");
  if (first.kind !== "claimed") throw new Error("expected a claim");
  // A readiness timer fires while the first steer is being written.
  await queues.clearRun("chat", "run-1");
  const queue = await queues.get("chat");
  expect(queue.messages.map((entry) => entry.id)).toEqual(["a"]);
  expect(queue.claim?.id).toBe("a");
  expect(queue.steerWhenReady).toEqual({ a: "run-1" });
  await queues.settleParked("chat", first.token, "delivered");
  expect(await ids(queues)).toEqual([]);
});

it("withdraws an unclaimed run-only steer atomically", async () => {
  const { queues } = setup();
  await queues.park("chat", "run-1", row("a"), runOnly);
  expect(await queues.withdrawRunOnly("chat", "a")).toBe("withdrawn");
  expect(await ids(queues)).toEqual([]);
  expect(await queues.nextParked("chat", "run-1")).toEqual({ kind: "none" });
  expect(await queues.withdrawRunOnly("chat", "a")).toBe("gone");
  await queues.park("chat", "run-1", row("a"), runOnly);
  expect(await ids(queues)).toEqual([]);
});

it("withdrawal and claim race: exactly one of them wins", async () => {
  {
    const { queues } = setup();
    await queues.park("chat", "run-1", row("a"), runOnly);
    const claimed = await queues.nextParked("chat", "run-1");
    expect(claimed.kind).toBe("claimed");
    // The claim came first: the row is in flight, so it is not withdrawn.
    expect(await queues.withdrawRunOnly("chat", "a")).toBe("claimed");
    expect(await ids(queues)).toEqual(["a"]);
  }
  {
    const { queues } = setup();
    await queues.park("chat", "run-1", row("a"), runOnly);
    const [first, second] = await Promise.all([
      queues.withdrawRunOnly("chat", "a"),
      queues.nextParked("chat", "run-1"),
    ]);
    // Whichever ran first: never a claimed row that was also withdrawn.
    if (first === "withdrawn") expect(second).toEqual({ kind: "none" });
    else {
      expect(first).toBe("claimed");
      expect(second.kind).toBe("claimed");
    }
  }
});

it("never withdraws a held row or one the owner marked", async () => {
  const { queues } = setup();
  await queues.park("chat", "run-1", row("a"), runOnly);
  await queues.park("chat", "run-1", row("b"), runOnly);
  await queues.park("chat", "run-1", row("mine"));
  expect(await queues.withdrawRunOnly("chat", "mine")).toBe("kept");
  const first = await queues.nextParked("chat", "run-1");
  if (first.kind !== "claimed") throw new Error("expected a claim");
  await queues.settleParked("chat", first.token, "unknown");
  expect(await queues.withdrawRunOnly("chat", "a")).toBe("held");
  expect(await ids(queues)).toEqual(["a", "mine"]);
});

it("after a restart removes run-only steers that were never claimed", async () => {
  const { db, queues } = setup();
  await queues.park("chat", "run-1", row("mine"));
  await queues.park("chat", "run-1", row("internal"), runOnly);
  await queues.ready;
  const restarted = new SessionQueues(db);
  await restarted.ready;
  const queue = await restarted.get("chat");
  expect(queue.messages.map((entry) => entry.id)).toEqual(["mine"]);
  expect(queue.steerWhenReady).toBeUndefined();
  expect(queue.status).toBe("active");
});

it.each([
  ["missing", ["later"], undefined],
  ["pending", ["later"], undefined],
  ["uncertain", ["internal", "later"], true],
  ["delivered", ["later"], undefined],
] as const)(
  "after a restart a claimed run-only steer whose block is %s",
  async (state, remaining, held) => {
    const { db, queues } = setup();
    await queues.park("chat", "run-1", row("internal"), runOnly);
    await queues.park("chat", "run-1", row("second"), runOnly);
    await queues.change("chat", await queues.get("chat"), {
      ...(await queues.get("chat")),
      messages: [...(await queues.get("chat")).messages, row("later")],
    });
    const claim = await queues.nextParked("chat", "run-1");
    if (claim.kind !== "claimed") throw new Error("expected a claim");
    const restarted = new SessionQueues(db);
    await restarted.ready;
    // The unclaimed run-only steer is already gone; the claimed one waits for its block.
    expect((await restarted.get("chat")).messages.map((entry) => entry.id)).toEqual([
      "internal",
      "later",
    ]);
    expect(await reconcileSteerClaims(restarted, async () => state)).toBe(1);
    const queue = await restarted.get("chat");
    expect(queue.messages.map((entry) => entry.id)).toEqual(remaining);
    expect(queue.messages[0].deliveryUnknown).toBe(held);
    expect(queue.claim).toBeUndefined();
  },
);

it("a block lookup that fails for any reason but a missing session leaves the steer in doubt", async () => {
  const notFound = new Error("Session not found on this machine");
  expect(isSessionNotFound(notFound)).toBe(true);
  const read = (error: unknown) =>
    steerBlockReader(async () => {
      throw error;
    });
  expect(await read(notFound)("chat", "a")).toBe("missing");
  expect(await read(new Error("database is locked"))("chat", "a")).toBe("uncertain");
  expect(await read("odd")("chat", "a")).toBe("uncertain");
  const blocks = (list: object[]) =>
    steerBlockReader(async () => ({ session: { blocks: list } }) as never);
  expect(await blocks([])("chat", "a")).toBe("missing");
  expect(await blocks([{ id: "a", followUpDelivery: "pending" }])("chat", "a")).toBe("pending");
  expect(await blocks([{ id: "a", draft: true }])("chat", "a")).toBe("missing");
  expect(await blocks([{ id: "a" }])("chat", "a")).toBe("delivered");
});

it("a read error at startup never makes a claimed steer run again", async () => {
  const { db, queues } = setup();
  await queues.park("chat", "run-1", row("internal"), runOnly);
  await queues.nextParked("chat", "run-1");
  const restarted = new SessionQueues(db);
  await restarted.ready;
  const failing = steerBlockReader(async () => {
    throw new Error("database is locked");
  });
  await reconcileSteerClaims(restarted, failing);
  const queue = await restarted.get("chat");
  expect(queue.messages.map((entry) => entry.id)).toEqual(["internal"]);
  expect(queue.messages[0].deliveryUnknown).toBe(true);
  expect(queue.status).toBe("paused");
});

async function givenUp() {
  const { db, queues } = setup();
  await queues.park("chat", "run-1", row("internal"), runOnly);
  const first = await queues.nextParked("chat", "run-1");
  if (first.kind !== "claimed") throw new Error("expected a claim");
  await queues.reapStale("chat", first.token);
  return { db, queues, token: first.token };
}

it.each([
  ["unknown", ["internal"]],
  ["not_delivered", []],
  ["delivered", []],
] as const)(
  "a run that ends never drops a steer given up on mid-write; it then settles as %s",
  async (outcome, remaining) => {
    const { queues, token } = await givenUp();
    await queues.clearRun("chat", "run-1");
    expect((await queues.get("chat")).messages).toMatchObject([
      { id: "internal", deliveryUnknown: true },
    ]);
    expect(await queues.rowSource("chat", "internal")).toEqual({ owner: false });
    await queues.settleParked("chat", token, outcome);
    expect(await ids(queues)).toEqual(remaining);
    expect((await queues.get("chat")).steerWhenReady).toBeUndefined();
  },
);

it("a restart keeps a steer given up on mid-write, held and never the owner's", async () => {
  const { db } = await givenUp();
  const restarted = new SessionQueues(db);
  await restarted.ready;
  const queue = await restarted.get("chat");
  expect(queue.messages).toMatchObject([{ id: "internal", deliveryUnknown: true }]);
  expect(queue.status).toBe("paused");
  expect(await restarted.rowSource("chat", "internal")).toEqual({ owner: false });
});
