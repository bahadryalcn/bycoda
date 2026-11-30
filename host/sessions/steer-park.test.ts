import { afterEach, expect, it } from "vitest";
import { StoreDatabase } from "../store-db";
import { SessionQueues } from "./session-queue";
import { reconcileSteerClaims } from "./steer-reconcile";

const databases: StoreDatabase[] = [];
const row = (id: string, text = id) => ({ id, text, attachments: [] });
function setup() {
  const db = new StoreDatabase(":memory:");
  databases.push(db);
  return { db, queues: new SessionQueues(db) };
}
afterEach(async () => {
  for (const db of databases.splice(0)) await db.close();
});

it("parks a steer as a queue row at the tail with a Host-only mark for its run", async () => {
  const { queues } = setup();
  await queues.change("chat", { messages: [] }, { messages: [row("normal")], status: "active" });
  await queues.park("chat", "run-1", row("steer-1"));
  const queue = await queues.get("chat");
  expect(queue.messages.map((entry) => entry.id)).toEqual(["normal", "steer-1"]);
  expect(queue.status).toBe("active");
  expect(queue.steerWhenReady).toEqual({ "steer-1": "run-1" });
  // The mark is not part of the row, so a client round trip cannot lose or forge it.
  expect(queue.messages[1]).toEqual(row("steer-1"));
  await queues.park("chat", "run-1", row("steer-1"));
  expect((await queues.get("chat")).messages).toHaveLength(2);
});

it("never parks a row again after it was delivered or removed", async () => {
  const { queues } = setup();
  await queues.park("chat", "run-1", row("steer-1"));
  const first = await queues.nextParked("chat", "run-1");
  if (first.kind !== "claimed") throw new Error("expected a claim");
  await queues.settleParked("chat", first.token, "delivered");
  expect((await queues.get("chat")).messages).toEqual([]);
  await queues.park("chat", "run-1", row("steer-1"));
  expect((await queues.get("chat")).messages).toEqual([]);
});

it("keeps the mark through a client change and drops it with a removed row", async () => {
  const { queues } = setup();
  await queues.park("chat", "run-1", row("steer-1"));
  await queues.park("chat", "run-1", row("steer-2"));
  const before = await queues.get("chat");
  const withNew = await queues.change("chat", before, {
    ...before,
    messages: [...before.messages, row("later")],
  });
  expect(withNew.steerWhenReady).toEqual({ "steer-1": "run-1", "steer-2": "run-1" });
  const removed = await queues.change("chat", withNew, {
    ...withNew,
    messages: withNew.messages.filter((entry) => entry.id !== "steer-1"),
  });
  expect(removed.steerWhenReady).toEqual({ "steer-2": "run-1" });
  const next = await queues.nextParked("chat", "run-1");
  expect(next).toMatchObject({ kind: "claimed", row: { id: "steer-2" } });
});

it("promotes marked rows one at a time in queue order and only for their run", async () => {
  const { queues } = setup();
  await queues.park("chat", "run-1", row("a"));
  await queues.change("chat", await queues.get("chat"), {
    ...(await queues.get("chat")),
    messages: [...(await queues.get("chat")).messages, row("normal")],
  });
  await queues.park("chat", "run-1", row("b"));
  expect(await queues.nextParked("chat", "other-run")).toEqual({ kind: "none" });
  const first = await queues.nextParked("chat", "run-1");
  expect(first).toMatchObject({ kind: "claimed", row: { id: "a" } });
  // Nothing else is promoted while one claim is in flight.
  expect(await queues.nextParked("chat", "run-1")).toEqual({ kind: "blocked" });
  if (first.kind !== "claimed") return;
  await queues.settleParked("chat", first.token, "delivered");
  const second = await queues.nextParked("chat", "run-1");
  expect(second).toMatchObject({ kind: "claimed", row: { id: "b" } });
  if (second.kind !== "claimed") return;
  await queues.settleParked("chat", second.token, "delivered");
  expect((await queues.get("chat")).messages.map((entry) => entry.id)).toEqual(["normal"]);
  expect(await queues.nextParked("chat", "run-1")).toEqual({ kind: "none" });
});

it("waits while the head steer is being edited", async () => {
  const { queues } = setup();
  await queues.park("chat", "run-1", row("a"));
  const before = await queues.get("chat");
  await queues.change("chat", before, { ...before, editingId: "a" });
  expect(await queues.nextParked("chat", "run-1")).toEqual({ kind: "blocked" });
  const editing = await queues.get("chat");
  await queues.change("chat", editing, { ...editing, editingId: undefined });
  expect(await queues.nextParked("chat", "run-1")).toMatchObject({ kind: "claimed" });
});

it("refuses a client send or steer claim on a parked row", async () => {
  const { queues } = setup();
  await queues.park("chat", "run-1", row("a"));
  const queue = await queues.get("chat");
  await expect(
    queues.assertSend("chat", "a", "desktop:pc1", queue.revision, true, { legacy: true }),
  ).rejects.toMatchObject({ code: "QUEUE_ROW_PARKED" });
  await expect(
    queues.claim("chat", "a", "desktop:pc1", queue.revision, false, { legacy: true }),
  ).rejects.toMatchObject({ code: "QUEUE_ROW_PARKED" });
});

it("marks an existing queued row to steer when ready", async () => {
  const { queues } = setup();
  await queues.change(
    "chat",
    { messages: [] },
    { messages: [row("a"), row("b")], status: "paused" },
  );
  await queues.markSteer("chat", "b", "run-1");
  const queue = await queues.get("chat");
  expect(queue.steerWhenReady).toEqual({ b: "run-1" });
  expect(queue.messages.map((entry) => entry.id)).toEqual(["a", "b"]);
  expect(queue.status).toBe("paused");
  await expect(queues.markSteer("chat", "gone", "run-1")).rejects.toThrow();
});

it.each(["not_delivered", "unknown"] as const)(
  "ends the whole batch when a steer is %s, keeping every row in place",
  async (outcome) => {
    const { queues } = setup();
    await queues.park("chat", "run-1", row("a"));
    await queues.park("chat", "run-1", row("b"));
    const first = await queues.nextParked("chat", "run-1");
    if (first.kind !== "claimed") throw new Error("expected a claim");
    await queues.settleParked("chat", first.token, outcome);
    const queue = await queues.get("chat");
    expect(queue.steerWhenReady).toBeUndefined();
    expect(queue.claim).toBeUndefined();
    expect(queue.messages.map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(queue.messages[0].deliveryUnknown).toBe(outcome === "unknown" ? true : undefined);
    expect(queue.status).toBe(outcome === "unknown" ? "paused" : "active");
    expect(await queues.nextParked("chat", "run-1")).toEqual({ kind: "none" });
  },
);

it("clears the marks of a run and leaves the rows queued", async () => {
  const { queues } = setup();
  await queues.park("chat", "run-1", row("a"));
  await queues.park("chat", "run-2", row("b"));
  await queues.clearRun("chat", "run-1");
  const queue = await queues.get("chat");
  expect(queue.steerWhenReady).toEqual({ b: "run-2" });
  expect(queue.messages.map((entry) => entry.id)).toEqual(["a", "b"]);
});

it("drops every mark when the Host starts: no run survives a restart", async () => {
  const { db, queues } = setup();
  await queues.park("chat", "run-1", row("a"));
  await queues.ready;
  const restarted = new SessionQueues(db);
  await restarted.ready;
  const queue = await restarted.get("chat");
  expect(queue.steerWhenReady).toBeUndefined();
  expect(queue.messages.map((entry) => entry.id)).toEqual(["a"]);
});

it.each([
  ["missing", "not_delivered"],
  ["pending", "not_delivered"],
  ["uncertain", "unknown"],
  ["delivered", "delivered"],
] as const)(
  "after a restart, a claimed steer whose block is %s settles as %s",
  async (state, outcome) => {
    const { db, queues } = setup();
    await queues.park("chat", "run-1", row("a"));
    await queues.park("chat", "run-1", row("b"));
    const first = await queues.nextParked("chat", "run-1");
    if (first.kind !== "claimed") throw new Error("expected a claim");
    // The Host stopped here. A new Host sees the claim and no marks.
    const restarted = new SessionQueues(db);
    await restarted.ready;
    expect((await restarted.get("chat")).claim?.token).toBe(first.token);
    expect(await reconcileSteerClaims(restarted, async () => state)).toBe(1);
    const queue = await restarted.get("chat");
    expect(queue.claim).toBeUndefined();
    expect(queue.steerWhenReady).toBeUndefined();
    expect(queue.messages.map((entry) => entry.id)).toEqual(
      outcome === "delivered" ? ["b"] : ["a", "b"],
    );
    expect(queue.messages[0].deliveryUnknown).toBe(outcome === "unknown" ? true : undefined);
    expect(queue.status).toBe(outcome === "unknown" ? "paused" : "active");
    // Nothing is left to settle: a second pass changes nothing.
    expect(await reconcileSteerClaims(restarted, async () => state)).toBe(0);
  },
);

it("leaves a claim that is not the Host's steer to its own sender", async () => {
  const { queues } = setup();
  const before = await queues.change(
    "chat",
    { messages: [] },
    { messages: [row("a")], status: "active" },
    "desktop:pc1",
  );
  const claimed = await queues.claim("chat", "a", "desktop:pc1", before.revision, false, {
    legacy: true,
  });
  expect(await reconcileSteerClaims(queues, async () => "missing")).toBe(0);
  expect((await queues.get("chat")).claim?.token).toBe(claimed.claim!.token);
});

it("refuses a parked row when the queue is full", async () => {
  const { queues } = setup();
  const messages = Array.from({ length: 100 }, (_, index) => row(`m${index}`));
  await queues.change("chat", { messages: [] }, { messages, status: "active" });
  await expect(queues.park("chat", "run-1", row("one-more"))).rejects.toMatchObject({
    code: "QUEUE_FULL",
  });
});
