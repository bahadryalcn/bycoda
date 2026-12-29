import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StoreDatabase } from "../store-db";
import { afterEach, expect, it, vi } from "vitest";
import {
  CLAIM_GRACE_MS,
  QUEUE_RENEW_AFTER_MS,
  QueueLeaseError,
  SessionQueues,
} from "./session-queue";
import { QUEUE_LEASE_TTL_MS } from "../../src/features/connections/model/sharedQueue";
import type { RemoteQueue } from "../../src/features/connections/model/remoteQueue";
const databases: StoreDatabase[] = [];
const message = (id: string, text = id) => ({
  id,
  text,
  attachments: [],
  modelTarget: { harness: "codex" as const, model: "gpt", modelSettings: { effort: "high" } },
});
function setup() {
  const db = new StoreDatabase(":memory:");
  databases.push(db);
  return { db, queues: new SessionQueues(db) };
}
afterEach(async () => {
  for (const db of databases.splice(0)) await db.close();
});

it("reads the queue on the reader path for lease-aware clients", async () => {
  const { db, queues } = setup();
  await queues.ready;
  const readScope = vi.spyOn(db, "readScope");
  await expect(
    queues.serve("get", "chat", "desktop:one", { leaseAware: true }),
  ).resolves.toMatchObject({
    messages: [],
    revision: 0,
    hostTime: expect.any(Number),
  });
  expect(readScope).toHaveBeenCalledOnce();
});

it("admits only the exact claimed row when handing a desktop send to its Host", async () => {
  const { queues } = setup();
  const before = await queues.change(
    "chat",
    { messages: [] },
    { messages: [message("a")], status: "active" },
    "desktop:pc1",
  );
  const claimed = await queues.claim("chat", "a", "desktop:pc1", before.revision, true, {
    legacy: true,
  });
  const authority = { legacy: true, claimToken: claimed.claim!.token };
  await expect(
    queues.assertSend("chat", "a", "desktop:pc1", claimed.revision, true, authority),
  ).resolves.toEqual(claimed);
  await expect(
    queues.assertSend("chat", "a", "desktop:pc1", claimed.revision, true, {
      ...authority,
      claimToken: "wrong",
    }),
  ).rejects.toThrow();
  await expect(
    queues.assertSend("chat", "a", "other", claimed.revision, true, authority),
  ).rejects.toThrow();
  await expect(
    queues.assertSend("chat", "b", "desktop:pc1", claimed.revision, true, authority),
  ).rejects.toThrow();
});
it("gives the home host an active mobile queue without waiting for that client's legacy lease", async () => {
  const { queues } = setup();
  const before = await queues.change(
    "chat",
    { messages: [] },
    {
      messages: [message("a")],
      status: "paused",
    },
    "mobile:one",
  );
  expect(queues.live(before)).toBe(true);
  const resumed = await queues.serve(
    "change",
    "chat",
    "mobile:one",
    { leaseAware: true },
    {
      before,
      after: { ...before, status: "active" },
    },
  );
  expect(resumed.status).toBe("active");
  expect(queues.live(resumed)).toBe(false);
  expect(resumed.messages).toEqual(before.messages);
});
it("does not give back foreign leases, modern leases, or a mobile send already in flight", async () => {
  const { queues } = setup();
  for (const [id, owner, modern] of [
    ["foreign-mobile", "mobile:other", false],
    ["legacy-desktop", "desktop:other", false],
    ["modern-desktop", "desktop:other", true],
    ["modern-mobile", "mobile:one", true],
    ["pending-mobile", "mobile:one", false],
  ] as const) {
    let before = await queues.change(
      id,
      { messages: [] },
      {
        messages: [message("a")],
        status: "paused",
      },
      modern ? undefined : owner,
    );
    if (modern) before = await queues.acquire(id, owner);
    if (id === "pending-mobile")
      before = await queues.claim(id, "a", owner, before.revision, true, { legacy: true });
    const resumed = await queues.serve(
      "change",
      id,
      "mobile:one",
      { leaseAware: true },
      {
        before,
        after: { ...before, status: "active" },
      },
    );
    expect(resumed.drain).toEqual(before.drain);
    expect(resumed.claim).toEqual(before.claim);
    expect(queues.live(resumed)).toBe(true);
  }
});
it("never claims a message with unconfirmed prior delivery", async () => {
  const { queues } = setup();
  const value = await queues.change(
    "chat",
    { messages: [] },
    { messages: [{ ...message("a"), deliveryUnknown: true }], status: "active" },
    "desktop:test",
  );
  await expect(
    (async () => await queues.claim("chat", "a", "desktop:test", value.revision, true))(),
  ).rejects.toThrow(/queue changed/i);
});
it("validates explicit selected-row sends without releasing a paused queue", async () => {
  const { queues } = setup();
  const paused = await queues.change(
    "chat",
    { messages: [] },
    { messages: [message("a"), message("b")], status: "paused" },
    "pc1",
  );
  await expect(
    (async () => await queues.assertSend("chat", "b", "pc1", paused.revision))(),
  ).rejects.toThrow(/queue changed/);
  expect(await queues.assertSend("chat", "b", "pc1", paused.revision, true)).toEqual(paused);
  await queues.consumed("chat", "b");
  expect((await queues.get("chat")).messages.map((row) => row.id)).toEqual(["a"]);
  expect((await queues.get("chat")).status).toBe("paused");
});
it("persists ordered messages and saved settings across queue service restarts", async () => {
  const { db, queues } = setup();
  const first = await queues.change(
    "chat",
    { messages: [] },
    { messages: [message("a"), message("b")], status: "paused" },
    "pc1",
  );
  expect(await new SessionQueues(db).get("chat")).toEqual(first);
  expect((await queues.get("other")).messages).toEqual([]);
});
it("retains each queued provider account across Host storage", async () => {
  const { db, queues } = setup();
  const rows = ["work", "personal"].map((providerAccountId) => ({
    ...message(providerAccountId),
    modelTarget: { ...message(providerAccountId).modelTarget, providerAccountId },
  }));
  await queues.change("accounts", { messages: [] }, { messages: rows, status: "active" });
  expect((await new SessionQueues(db).get("accounts")).messages).toEqual(rows);
});
it("keeps concurrent appends behind the head when a reservation is released", async () => {
  const { queues } = setup();
  const first = await queues.change(
    "fifo",
    { messages: [] },
    { messages: [message("a")], status: "active" },
  );
  const owned = await queues.acquire("fifo", "desktop:a");
  const claim = await queues.claim("fifo", "a", "desktop:a", owned.revision, false, {
    epoch: owned.drain!.epoch,
  });
  await queues.change("fifo", first, { ...first, messages: [...first.messages, message("b")] });
  await queues.change("fifo", first, { ...first, messages: [...first.messages, message("c")] });
  const released = await queues.finish("fifo", claim.claim!.token, false, owned.drain!.epoch);
  expect(released.messages.map((row) => row.id)).toEqual(["a", "b", "c"]);
  expect(released.status).toBe("active");
});
it("merges simultaneous appends and edits of different rows without losing either", async () => {
  const { queues } = setup();
  const empty = { messages: [] };
  await queues.change("chat", empty, { messages: [message("a")], status: "active" }, "pc1");
  await queues.change("chat", empty, { messages: [message("b")], status: "active" });
  const before = await queues.get("chat");
  await queues.change("chat", before, {
    ...before,
    messages: [message("a", "edit a"), message("b")],
  });
  const next = await queues.change("chat", before, {
    ...before,
    messages: [message("a"), message("b", "edit b")],
  });
  expect(next.messages.map((row) => row.text)).toEqual(["edit a", "edit b"]);
  expect(next.drain).toMatchObject({ holder: "pc1", epoch: 1 });
});
it("rejects competing edits and orders, leaving the first change intact", async () => {
  const { queues } = setup();
  const before = await queues.change(
    "chat",
    { messages: [] },
    { messages: [message("a"), message("b"), message("c")], status: "paused" },
  );
  await queues.change("chat", before, {
    ...before,
    messages: [message("a", "first"), message("b"), message("c")],
  });
  await expect(
    (async () =>
      await queues.change("chat", before, {
        ...before,
        messages: [message("a", "second"), message("b"), message("c")],
      }))(),
  ).rejects.toThrow(/another computer/);
  const order = await queues.get("chat");
  await queues.change("chat", order, {
    ...order,
    messages: [order.messages[1], order.messages[0], order.messages[2]],
  });
  await expect(
    (async () =>
      await queues.change("chat", order, { ...order, messages: [...order.messages].reverse() }))(),
  ).rejects.toThrow(/order changed/);
});
it("keeps an uncertain local send reserved and retries its acknowledgement idempotently", async () => {
  const { queues } = setup();
  const before = await queues.change(
    "chat",
    { messages: [] },
    { messages: [message("a")], status: "active" },
    "desktop:pc1",
  );
  const claimed = await queues.claim("chat", "a", "desktop:pc1", before.revision);
  await expect(
    (async () => await queues.assertSend("chat", "a", "pc2", claimed.revision))(),
  ).rejects.toThrow();
  await expect(
    (async () =>
      await queues.change("chat", claimed, { ...claimed, messages: [message("a", "edit")] }))(),
  ).rejects.toThrow(/being sent/);
  const finished = await queues.finish("chat", claimed.claim!.token, true);
  expect(finished.messages).toEqual([]);
  expect(await queues.finish("chat", claimed.claim!.token, true)).toEqual(finished);
});
it("does not resurrect consumed or removed rows when an enqueue reply was lost", async () => {
  const { queues } = setup();
  const empty = { messages: [] };
  const queued: RemoteQueue = { messages: [message("a")], status: "active" };
  await queues.change("chat", empty, queued, "pc1");
  await queues.consumed("chat", "a");
  expect((await queues.change("chat", empty, queued, "pc1")).messages).toEqual([]);
  expect(
    (await queues.change("chat", queued, { ...queued, messages: [message("a"), message("new")] }))
      .messages,
  ).toEqual([message("new")]);
  const b = await queues.change("chat", empty, { ...queued, messages: [message("b")] });
  await queues.change("chat", b, empty);
  expect(
    (await queues.change("chat", empty, { ...queued, messages: [message("b")] })).messages,
  ).toEqual([]);
});
it("guards saved state, ownership, revision and head before dispatch", async () => {
  const { queues } = setup();
  const queue = await queues.change(
    "chat",
    { messages: [] },
    { messages: [message("a"), message("b")], status: "paused" },
    "pc1",
  );
  await expect(
    (async () => await queues.assertSend("chat", "a", "pc1", queue.revision))(),
  ).rejects.toThrow();
  const active = await queues.change("chat", queue, { ...queue, status: "active" }, "pc2");
  await expect(
    (async () => await queues.assertSend("chat", "a", "pc1", active.revision))(),
  ).rejects.toThrow();
  await expect(
    (async () => await queues.assertSend("chat", "b", "pc2", active.revision))(),
  ).rejects.toThrow();
  await expect(
    (async () => await queues.assertSend("chat", "a", "pc2", queue.revision))(),
  ).rejects.toThrow();
  expect(await queues.assertSend("chat", "a", "pc2", active.revision)).toEqual(active);
});
it("reports which queues another computer changed since a cursor", async () => {
  const { queues } = setup();
  const first = queues.changesSince(undefined);
  const { seq: start, boot } = first;
  // No cursor yet: nothing can be said precisely, but the cursor to resume from is.
  expect(first).toEqual({ seq: start, ids: [], boot, reset: true });
  await queues.change(
    "a",
    { messages: [] },
    { messages: [message("m1")], status: "active" },
    "pc1",
  );
  await queues.change(
    "b",
    { messages: [] },
    { messages: [message("m2")], status: "active" },
    "pc1",
  );
  expect(queues.changesSince(start)).toEqual({ seq: start + 2, ids: ["a", "b"], boot });
  const current = await queues.get("a");
  await queues.change("a", current, { ...current, messages: [...current.messages, message("m3")] });
  expect(queues.changesSince(start + 2)).toEqual({ seq: start + 3, ids: ["a"], boot });
  // Nothing changed: no new sequence number and no ids.
  await queues.change("a", await queues.get("a"), await queues.get("a"));
  expect(queues.changesSince(start + 3)).toEqual({ seq: start + 3, ids: [], boot });
  // A cursor from before this host restarted may be ahead of it.
  expect(queues.changesSince(start + 99)).toMatchObject({ ids: [], reset: true });
});
const clock = { at: 1000000 };
function leased() {
  const db = new StoreDatabase(":memory:");
  databases.push(db);
  const queues = new SessionQueues(db, () => clock.at);
  return { db, queues };
}
const waiting = { messages: [message("a"), message("b")], status: "active" as const };
async function enqueue(queues: SessionQueues, owner?: string) {
  return await queues.change("chat", { messages: [] }, waiting, owner);
}
it("grants one lease per holder, renews it in place and bumps the epoch only on a takeover or after expiry", async () => {
  clock.at = 1000000;
  const { queues } = leased();
  const first = await enqueue(queues, "desktop:a");
  // Owning by asking is how an older client gets a lease: marked as such.
  expect(first.drain).toEqual({
    holder: "desktop:a",
    epoch: 1,
    expiresAt: clock.at + QUEUE_LEASE_TTL_MS,
    legacy: true,
  });
  expect(queues.live(first)).toBe(true);
  // The holder asking again keeps its epoch.
  expect((await queues.acquire("chat", "desktop:a")).drain?.epoch).toBe(1);
  // Another window is refused while the lease is live, unless it takes over.
  await expect((async () => await queues.acquire("chat", "desktop:b"))()).rejects.toThrow(
    QueueLeaseError,
  );
  expect((await queues.acquire("chat", "desktop:b", true)).drain).toMatchObject({
    holder: "desktop:b",
    epoch: 2,
  });
  // After expiry even the same holder starts a new epoch, and any window may take it.
  clock.at += QUEUE_LEASE_TTL_MS + 1;
  expect(queues.live(await queues.get("chat"))).toBe(false);
  expect((await queues.acquire("chat", "desktop:b")).drain).toMatchObject({
    holder: "desktop:b",
    epoch: 3,
  });
  clock.at += QUEUE_LEASE_TTL_MS + 1;
  expect((await queues.acquire("chat", "desktop:c")).drain).toMatchObject({
    holder: "desktop:c",
    epoch: 4,
  });
});
it("gives an empty queue no holder and lets go of the lease when the last row leaves", async () => {
  clock.at = 1000000;
  const { queues } = leased();
  expect((await queues.acquire("chat", "desktop:a")).drain).toBeUndefined();
  const owned = await enqueue(queues, "desktop:a");
  const claimed = await queues.claim("chat", "a", "desktop:a", owned.revision);
  await queues.finish("chat", claimed.claim!.token, true);
  const next = await queues.get("chat");
  const second = await queues.claim("chat", "b", "desktop:a", next.revision);
  const done = await queues.finish("chat", second.claim!.token, true);
  expect(done.messages).toEqual([]);
  expect(queues.live(done)).toBe(false);
  expect(done.drain?.epoch).toBe(1); // the epoch is kept so it only ever grows
  expect(queues.nextLeaseExpiry()).toBeUndefined();
});
it("renews a lease only for its holder and epoch, and writes only once a little of it is used", async () => {
  clock.at = 1000000;
  const { queues } = leased();
  const owned = await enqueue(queues, "desktop:a");
  const stored = (await queues.get("chat")).drain!;
  clock.at += 3000;
  expect(await queues.renew("chat", "desktop:a", 1)).toEqual(stored); // plenty left: nothing written
  clock.at += QUEUE_RENEW_AFTER_MS;
  const renewed = (await queues.renew("chat", "desktop:a", 1))!;
  expect(renewed.expiresAt).toBe(clock.at + QUEUE_LEASE_TTL_MS);
  expect((await queues.get("chat")).drain).toEqual(renewed);
  expect((await queues.get("chat")).revision).toBe(owned.revision); // a renewal never moves the revision
  expect(await queues.renew("chat", "desktop:b", 1)).toBeNull();
  expect(await queues.renew("chat", "desktop:a", 2)).toBeNull();
  clock.at += QUEUE_LEASE_TTL_MS + 1;
  expect(await queues.renew("chat", "desktop:a", 1)).toBeNull();
});
// A hidden, throttled window beats about once a minute: its lease must never lapse.
it("keeps a lease alive for a holder that beats once a minute, whenever its first beat came", async () => {
  for (const first of [0, 20, 31, 40, 45, 50, 59]) {
    clock.at = 1000000;
    const { queues } = leased();
    await enqueue(queues, "desktop:a");
    clock.at += first * 1000;
    expect(await queues.renew("chat", "desktop:a", 1)).not.toBeNull();
    for (let beat = 0; beat < 6; beat++) {
      clock.at += 60000;
      expect(
        await queues.renew("chat", "desktop:a", 1),
        `offset ${first}s, beat ${beat}`,
      ).not.toBeNull();
    }
  }
});
it("tracks the earliest live lease for the one host timer and forgets expired ones", async () => {
  clock.at = 1000000;
  const { queues } = leased();
  await enqueue(queues, "desktop:a");
  clock.at += 5000;
  await queues.change("other", { messages: [] }, waiting, "desktop:a");
  expect(queues.nextLeaseExpiry()).toBe(1000000 + QUEUE_LEASE_TTL_MS);
  expect(await queues.takeExpired()).toEqual([]);
  clock.at = 1000000 + QUEUE_LEASE_TTL_MS;
  expect(await queues.takeExpired()).toEqual(["chat"]);
  expect(queues.nextLeaseExpiry()).toBe(1005000 + QUEUE_LEASE_TTL_MS);
  expect(await queues.takeExpired()).toEqual([]);
});
it("rejects a stale holder: wrong epoch, taken over, or expired", async () => {
  clock.at = 1000000;
  const { queues } = leased();
  const owned = await enqueue(queues, "desktop:a");
  await expect(
    (async () =>
      await queues.claim("chat", "a", "desktop:a", owned.revision, false, { epoch: 7 }))(),
  ).rejects.toThrow(QueueLeaseError);
  const taken = await queues.acquire("chat", "desktop:b", true);
  await expect(
    (async () =>
      await queues.claim("chat", "a", "desktop:a", taken.revision, false, { epoch: 1 }))(),
  ).rejects.toThrow(QueueLeaseError);
  await expect(
    (async () => await queues.assertSend("chat", "a", "desktop:a", taken.revision))(),
  ).rejects.toThrow(QueueLeaseError);
  const claim = await queues.claim("chat", "a", "desktop:b", taken.revision, false, { epoch: 2 });
  expect(claim.claim).toMatchObject({ clientId: "desktop:b", epoch: 2 });
  await expect(
    (async () => await queues.finish("chat", claim.claim!.token, true, 1))(),
  ).rejects.toThrow(QueueLeaseError);
  expect(
    (await queues.finish("chat", claim.claim!.token, true, 2)).messages.map((row) => row.id),
  ).toEqual(["b"]);
  // Without a live lease only an explicit selection (steer) may send; the host drains otherwise.
  clock.at += QUEUE_LEASE_TTL_MS + 1;
  const idle = await queues.get("chat");
  await expect(
    (async () => await queues.assertSend("chat", "b", "desktop:b", idle.revision))(),
  ).rejects.toThrow(QueueLeaseError);
  expect(await queues.assertSend("chat", "b", "remote:mac", idle.revision, true)).toEqual(idle);
});
it("lets an older client send under a lease it never asked for", async () => {
  clock.at = 1000000;
  const { queues } = leased();
  const queue = await queues.change("chat", { messages: [] }, waiting); // an older client enqueued
  expect(queue.drain).toBeUndefined();
  const claimed = await queues.claim("chat", "a", "remote:old", queue.revision, false, {
    legacy: true,
  });
  expect(claimed.drain).toMatchObject({ holder: "remote:old", epoch: 1 });
  expect(claimed.claim?.epoch).toBe(1);
  // An older client sees the live holder as its consumer, a leased one the lease itself.
  expect(queues.view(claimed, false).consumer).toBe("remote:old");
  expect(queues.view(claimed, true)).toMatchObject({ leased: true, hostTime: clock.at });
  expect(queues.view(claimed, true).consumer).toBeUndefined();
  clock.at += QUEUE_LEASE_TTL_MS + 1;
  expect(queues.view(await queues.get("chat"), false).consumer).toBeUndefined();
});
it("turns a send whose sender is gone into an unconfirmed hold that the sender can still settle", async () => {
  clock.at = 1000000;
  const { queues } = leased();
  const owned = await enqueue(queues, "desktop:a");
  const claimed = await queues.claim("chat", "a", "desktop:a", owned.revision);
  // Its sender still holds a live lease: the send is in progress, not abandoned.
  expect((await queues.reapStale("chat")).claim?.token).toBe(claimed.claim!.token);
  clock.at += QUEUE_LEASE_TTL_MS + 1;
  const reaped = await queues.reapStale("chat");
  expect(reaped.claim).toBeUndefined();
  expect(reaped.status).toBe("paused");
  expect(reaped.messages[0]).toMatchObject({ id: "a", deliveryUnknown: true });
  // Never offered to anyone for sending again.
  await expect(
    (async () => await queues.assertSend("chat", "a", "remote:mac", reaped.revision, true))(),
  ).rejects.toThrow(/queue changed/);
  // The sender comes back and reports what happened.
  const accepted = await queues.finish("chat", claimed.claim!.token, true);
  expect(accepted.messages.map((row) => row.id)).toEqual(["b"]);
  expect(await queues.finish("chat", claimed.claim!.token, true)).toEqual(accepted);
});
it("keeps an explicitly edited queued steer after late delivery proof", async () => {
  const { queues } = leased();
  const owned = await enqueue(queues, "desktop:a");
  const claimed = await queues.claim("chat", "a", "desktop:a", owned.revision, true);
  const token = claimed.claim!.token;
  await queues.settleSteer("chat", token, "unknown");
  const held = await queues.get("chat");
  const edited = await queues.change("chat", held, {
    ...held,
    messages: held.messages.map((row) =>
      row.id === "a" ? { ...row, text: "edited", deliveryUnknown: undefined } : row,
    ),
  });
  await queues.settleSteer("chat", token, "delivered");
  expect(await queues.get("chat")).toEqual(edited);
});
it.each(["delivered", "not_delivered"] as const)(
  "holds an ambiguous steer once and reconciles late %s proof only for its claim",
  async (outcome) => {
    const { queues } = leased();
    const owned = await enqueue(queues, "desktop:a");
    const claimed = await queues.claim("chat", "a", "desktop:a", owned.revision, true);
    const token = claimed.claim!.token;
    await queues.settleSteer("chat", token, "unknown");
    const held = await queues.get("chat");
    expect(held.status).toBe("paused");
    expect(held.messages[0]).toMatchObject({ id: "a", deliveryUnknown: true });
    await queues.settleSteer("chat", "different-claim", "delivered");
    expect(await queues.get("chat")).toEqual(held);
    await queues.settleSteer("chat", token, outcome);
    const reconciled = await queues.get("chat");
    expect(reconciled.messages.map((row) => row.id)).toEqual(
      outcome === "delivered" ? ["b"] : ["a", "b"],
    );
    expect(reconciled.messages[0].deliveryUnknown).toBeUndefined();
    await queues.settleSteer("chat", token, outcome);
    expect(await queues.get("chat")).toEqual(reconciled);
  },
);
it("migrates rows owned by a permanent consumer: unleased, and the wait on a dead owner becomes a pause", async () => {
  clock.at = 1000000;
  const { db } = leased();
  const insert = (id: string, queue: object) =>
    db.prepare("INSERT INTO session_queues VALUES (?, ?)").run(id, JSON.stringify(queue));
  insert("dead-owner", {
    messages: [message("a")],
    status: "active",
    consumer: "desktop:dead",
    revision: 4,
  });
  insert("restored", { messages: [message("a")], status: "restored", revision: 1 });
  insert("empty", { messages: [], status: "active", consumer: "desktop:dead", revision: 9 });
  insert("paused", {
    messages: [message("a")],
    status: "paused",
    consumer: "desktop:dead",
    revision: 2,
  });
  insert("plain", { messages: [message("a")], status: "active", revision: 3 });
  const queues = new SessionQueues(db, () => clock.at);
  expect(await queues.get("dead-owner")).toMatchObject({ status: "paused", revision: 5 });
  expect("consumer" in (await queues.get("dead-owner"))).toBe(false);
  expect((await queues.get("dead-owner")).drain).toBeUndefined();
  expect(await queues.get("restored")).toMatchObject({ status: "paused", revision: 2 });
  expect((await queues.get("empty")).status).toBeUndefined();
  expect(await queues.get("paused")).toMatchObject({ status: "paused" });
  expect(await queues.get("plain")).toMatchObject({ status: "active", revision: 3 });
  expect(await queues.pending()).toEqual(["plain"]);
  // A second start changes nothing more.
  expect((await new SessionQueues(db, () => clock.at).get("dead-owner")).revision).toBe(5);
});
it("stores a restored status from an older client as a pause", async () => {
  const { queues } = leased();
  const queue = await queues.change(
    "chat",
    { messages: [] },
    { messages: [message("a")], status: "restored" },
  );
  expect(queue.status).toBe("paused");
});
it("resets a client whose queue cursor came from another host run, however few changes both saw", () => {
  const first = new SessionQueues(new StoreDatabase(":memory:"));
  const second = new SessionQueues(new StoreDatabase(":memory:"));
  const cursor = first.changesSince(undefined).seq;
  expect(second.boot).not.toBe(first.boot);
  expect(second.changesSince(cursor)).toMatchObject({ ids: [], reset: true });
  expect(second.changesSince(second.changesSince(undefined).seq).reset).toBeUndefined();
});
// A send that has no lease behind it (a steer, "send now") is in flight, not abandoned.
it("does not reap a fresh leaseless claim, and reaps it past the grace; a late acceptance restores the queue", async () => {
  clock.at = 1000000;
  const { queues } = leased();
  const queue = await queues.change("chat", { messages: [] }, waiting);
  const claimed = await queues.claim("chat", "a", "desktop:a", queue.revision, true);
  expect(claimed.drain).toBeUndefined();
  expect((await queues.reapStale("chat")).claim?.token).toBe(claimed.claim!.token);
  clock.at += CLAIM_GRACE_MS - 1;
  expect((await queues.reapStale("chat")).claim?.token).toBe(claimed.claim!.token);
  // The one timer is armed for the moment it may be given up on.
  expect(queues.nextLeaseExpiry()).toBe(1000000 + CLAIM_GRACE_MS);
  clock.at += 2;
  expect(await queues.takeExpired()).toEqual(["chat"]);
  const reaped = await queues.reapStale("chat");
  expect(reaped).toMatchObject({ status: "paused" });
  expect(reaped.messages[0]).toMatchObject({ id: "a", deliveryUnknown: true });
  // The sender was only slow: its acceptance puts the queue back as it was.
  const done = await queues.finish("chat", claimed.claim!.token, true);
  expect(done.messages.map((row) => row.id)).toEqual(["b"]);
  expect(done.status).toBe("active");
});
it("does not restore a queue its owner paused after the doubt", async () => {
  clock.at = 1000000;
  const { queues } = leased();
  const queue = await queues.change("chat", { messages: [] }, waiting);
  const claimed = await queues.claim("chat", "a", "desktop:a", queue.revision, true);
  clock.at += CLAIM_GRACE_MS + 1;
  const reaped = await queues.reapStale("chat");
  const active = await queues.change("chat", reaped, { ...reaped, status: "active" });
  await queues.change("chat", active, { ...active, status: "paused" });
  expect((await queues.finish("chat", claimed.claim!.token, true)).status).toBe("paused");
});
it("reaps a lost owner but retains long preparation while the exact lease keeps renewing", async () => {
  clock.at = 1000000;
  const { queues } = leased();
  const queue = await queues.change("chat", { messages: [] }, waiting);
  await queues.claim("chat", "a", "desktop:a", queue.revision, true);
  await queues.hold("chat");
  expect((await queues.get("chat")).claim).toBeDefined();
  clock.at += CLAIM_GRACE_MS + 1;
  expect(await queues.pending()).toEqual(["chat"]);
  expect((await queues.reapStale("chat")).claim).toBeUndefined();
  // Preparation may take longer than the old claim timeout while its owner is alive.
  const owned = await queues.change(
    "held",
    { messages: [] },
    { messages: [message("x")], status: "active" },
  );
  const lease = await queues.acquire("held", "desktop:a");
  await queues.claim("held", "x", "desktop:a", lease.revision, false, {
    epoch: lease.drain!.epoch,
  });
  expect(owned.messages).toHaveLength(1);
  const step = QUEUE_LEASE_TTL_MS / 4;
  const keepAlive = async (ms: number) => {
    for (let waited = 0; waited < ms; waited += step) {
      clock.at += Math.min(step, ms - waited);
      await queues.renew("held", "desktop:a", lease.drain!.epoch);
    }
  };
  await keepAlive(119_000);
  expect((await queues.reapStale("held")).claim).toBeDefined();
  await keepAlive(2000);
  expect((await queues.reapStale("held")).claim).toBeDefined();
  clock.at += QUEUE_LEASE_TTL_MS + 1;
  expect(await queues.reapStale("held")).toMatchObject({ status: "paused", claim: undefined });
});
it("keeps an in-flight claim across a takeover for the grace", async () => {
  clock.at = 1000000;
  const { queues } = leased();
  await enqueue(queues, undefined);
  const first = await queues.acquire("chat", "desktop:a");
  const claimed = await queues.claim("chat", "a", "desktop:a", first.revision, false, {
    epoch: first.drain!.epoch,
  });
  const taken = await queues.acquire("chat", "desktop:b", true);
  expect(taken.drain).toMatchObject({ holder: "desktop:b", epoch: 2 });
  expect(taken.claim?.token).toBe(claimed.claim!.token);
  expect(taken.status).toBe("active");
  // The old holder still settles with its own epoch.
  const done = await queues.finish("chat", claimed.claim!.token, true, first.drain!.epoch);
  expect(done.messages).toHaveLength(1);
});
it("does not let an older client's ownership request take a live lease from an aware window", async () => {
  clock.at = 1000000;
  const { queues } = leased();
  await enqueue(queues);
  await queues.acquire("chat", "desktop:aware");
  const current = await queues.get("chat");
  const changed = await queues.change(
    "chat",
    current,
    { ...current, messages: [...current.messages, message("c")] },
    "desktop:old",
  );
  expect(changed.drain).toMatchObject({ holder: "desktop:aware", epoch: 1 });
  expect(changed.messages.map((row) => row.id)).toEqual(["a", "b", "c"]);
  // Once it ended, an older client owns the queue by asking, as ever.
  clock.at += QUEUE_LEASE_TTL_MS + 1;
  const legacy = await queues.change(
    "chat",
    changed,
    { ...changed, status: "paused" },
    "desktop:old",
  );
  expect(legacy.drain).toMatchObject({ holder: "desktop:old", legacy: true });
  const next = await queues.change("chat", legacy, { ...legacy, status: "active" }, "desktop:old2");
  expect(next.drain).toMatchObject({ holder: "desktop:old2" });
});
it("lets only the holder's epoch release a lease", async () => {
  clock.at = 1000000;
  const { queues } = leased();
  const queue = await enqueue(queues);
  const lease = await queues.acquire("chat", "desktop:a");
  const claimed = await queues.claim("chat", "a", "desktop:a", lease.revision, false, {
    epoch: lease.drain!.epoch,
  });
  await queues.finish("chat", claimed.claim!.token, false);
  expect(queue.messages).toHaveLength(2);
  expect(await queues.release("chat", "desktop:other", lease.drain!.epoch)).toBeNull();
  expect(queues.live(await queues.get("chat"))).toBe(true);
  expect(await queues.release("chat", "desktop:a", lease.drain!.epoch + 1)).toBeNull();
  expect(queues.live(await queues.get("chat"))).toBe(true);
  expect(await queues.release("chat", "desktop:a", lease.drain!.epoch)).toBeNull();
  expect(queues.live(await queues.get("chat"))).toBe(false);
});
it("keeps the reason of a host hold until its owner resumes the queue", async () => {
  clock.at = 1000000;
  const { queues } = leased();
  await enqueue(queues);
  expect(await queues.hold("chat", "Provider failed")).toMatchObject({
    status: "paused",
    holdReason: "Provider failed",
  });
  const held = await queues.get("chat");
  const resumed = await queues.change("chat", held, { ...held, status: "active" });
  expect(resumed.status).toBe("active");
  expect(
    (
      resumed as {
        holdReason?: string;
      }
    ).holdReason,
  ).toBeUndefined();
});
it("gives a lease back on request of its holder and epoch only, and refuses an older client", async () => {
  clock.at = 1000000;
  const { queues } = leased();
  await enqueue(queues, "desktop:a");
  const call = async (clientId: string, params: Record<string, unknown>) =>
    await queues.serve("release", "chat", clientId, { leaseAware: true, ...params });
  await expect((async () => await call("remote:x", { epoch: 1 }))()).rejects.toThrow(/desktop/);
  expect(queues.live(await call("desktop:b", { epoch: 1 }))).toBe(true); // not its lease: nothing changes
  expect(queues.live(await call("desktop:a", { epoch: 9 }))).toBe(true); // not its epoch
  expect(queues.live(await call("desktop:a", { epoch: 1 }))).toBe(false);
  await expect(
    (async () => await queues.serve("release", "chat", "desktop:a", {}))(),
  ).rejects.toThrow(/desktop/);
});

it("raises typed, not-sent refusals with stable codes before any queue change", async () => {
  clock.at = 1000000;
  const { queues } = leased();
  const owned = await enqueue(queues, "desktop:a");
  // A live drain lease held by another window: a wait the client can retry.
  await expect((async () => await queues.acquire("chat", "desktop:b"))()).rejects.toMatchObject({
    code: "QUEUE_DRAIN_HELD",
    category: "conflict",
    retryable: true,
    delivery: "not-sent",
    message: "Another window holds this queue's drain lease.",
  });
  // A stale claim against a changed revision: refresh before sending again.
  await expect(
    (async () => await queues.claim("chat", "a", "desktop:a", owned.revision + 1, false, {}))(),
  ).rejects.toMatchObject({
    code: "QUEUE_CHANGED",
    category: "conflict",
    retryable: false,
    delivery: "not-sent",
    message: "The shared queue changed. Refresh it before sending.",
  });
  // A client that cannot hold a lease is refused as an authority mismatch.
  await expect(
    (async () => await queues.serve("lease", "chat", "mobile:one", {}, undefined))(),
  ).rejects.toMatchObject({
    code: "QUEUE_AUTHORITY",
    category: "validation",
    retryable: false,
    delivery: "not-sent",
  });
  // A stale holder keeps the lease error's message and becomes a retryable conflict.
  const taken = await queues.acquire("chat", "desktop:b", true);
  await expect(
    (async () =>
      await queues.claim("chat", "a", "desktop:a", taken.revision, false, { epoch: 1 }))(),
  ).rejects.toMatchObject({
    code: "QUEUE_LEASE_CHANGED",
    category: "conflict",
    retryable: true,
    delivery: "not-sent",
  });
});

it("refuses a full shared queue before it stores anything", async () => {
  const { queues } = setup();
  // Within the row count, but past the 3 MB budget once merged.
  const bulk = "x".repeat(40_000);
  const rows = Array.from({ length: 100 }, (_, index) => message(`row-${index}`, bulk));
  await expect(
    (async () =>
      await queues.change("chat", { messages: [] }, { messages: rows, status: "active" }))(),
  ).rejects.toMatchObject({
    code: "QUEUE_FULL",
    category: "validation",
    retryable: false,
    delivery: "not-sent",
  });
  expect((await queues.get("chat")).messages).toEqual([]);
});

it("keeps system notices intact: an owner client cannot edit, forge or strip one", async () => {
  const { queues } = setup();
  const author = {
    kind: "delegation" as const,
    runId: "run-1",
    title: "Check",
    reason: "completion" as const,
  };
  const notice = { id: "agent_message_1", text: "Subagent completion", attachments: [], author };
  const before = await queues.change("chat", { messages: [] }, { messages: [notice] });
  const serve = (after: unknown) =>
    queues.serve("change", "chat", "desktop:one", { leaseAware: true }, { before, after });
  await expect(serve({ ...before, messages: [{ ...notice, text: "edited" }] })).rejects.toThrow(
    "cannot be edited",
  );
  await expect(
    serve({ ...before, messages: [{ ...notice, text: "edited", author: undefined }] }),
  ).rejects.toThrow("cannot be edited");
  await expect(
    serve({ ...before, messages: [notice, { ...notice, id: "forged" }] }),
  ).rejects.toThrow("cannot be edited");
  const removed = await serve({ ...before, messages: [] });
  expect(removed.messages).toEqual([]);
  // A client that missed the send (the Host did not answer) still lists the delivered notice.
  // Its next change carries the row along: the Host drops it instead of refusing the change.
  const owned = message("owner-row", "Next");
  const stale = await serve({ ...before, messages: [notice, owned] });
  expect(stale.messages.map((row) => row.id)).toEqual(["owner-row"]);
  // A notice the Host never had is still a forgery.
  await expect(
    serve({ ...stale, messages: [...stale.messages, { ...notice, id: "never-queued" }] }),
  ).rejects.toThrow("cannot be edited");
});
it("never lets a stale client's retry add a removed row back, however old or many", async () => {
  const db = new StoreDatabase(":memory:");
  databases.push(db);
  let now = 1_000_000;
  const queues = new SessionQueues(db, () => now);
  const empty = { messages: [] };
  const add = (id: string): RemoteQueue => ({ messages: [message(id)], status: "active" });
  // A retry has no deadline: a saved offline mutation may arrive long after, in any number
  // of later removals, so a tombstone is neither aged out nor counted out.
  await queues.consumed("chat", "oldest");
  for (let i = 0; i < 1_100; i += 1) await queues.consumed("chat", `later-${i}`);
  now += 400 * 24 * 60 * 60 * 1000;
  await queues.consumed("chat", "latest");
  for (const id of ["oldest", "later-0", "later-1099", "latest"])
    expect((await queues.change("chat", empty, add(id), "pc1")).messages).toEqual([]);
  // A tombstone of one conversation is not another conversation's.
  expect((await queues.change("other", empty, add("oldest"), "pc1")).messages).toHaveLength(1);
});
it("keeps tombstones in a table that gained a removed_at column from an earlier build", async () => {
  const db = new StoreDatabase(":memory:");
  databases.push(db);
  await db.exec(
    "CREATE TABLE session_queue_removed (session_id TEXT NOT NULL, message_id TEXT NOT NULL, removed_at INTEGER, PRIMARY KEY(session_id, message_id)); INSERT INTO session_queue_removed VALUES ('chat', 'legacy', 5000)",
  );
  const queues = new SessionQueues(db, () => 9_000_000_000_000);
  await queues.consumed("chat", "fresh");
  for (const id of ["legacy", "fresh"])
    expect(
      (
        await queues.change(
          "chat",
          { messages: [] },
          { messages: [message(id)], status: "active" },
          "pc1",
        )
      ).messages,
    ).toEqual([]);
});

it("lists the attachment ids of saved queues without taking a lease", async () => {
  const { queues } = setup();
  const file = (id: string) => ({
    id,
    name: id,
    mimeType: "text/plain",
    kind: "file" as const,
    size: 1,
  });
  const withFiles = (id: string, ...ids: string[]) => ({
    ...message(id),
    attachments: ids.map(file),
  });
  await queues.change(
    "a",
    { messages: [] },
    { messages: [withFiles("1", "x", "y"), withFiles("2", "x")] },
    "pc",
  );
  await queues.change("b", { messages: [] }, { messages: [withFiles("3", "z")] }, "pc");
  const before = await queues.get("a");
  expect(await queues.attachmentIds()).toEqual({ a: ["x", "y"], b: ["z"] });
  expect(await queues.attachmentIds(["b", "never"])).toEqual({ b: ["z"] });
  expect(await queues.get("a")).toEqual(before);
});

it("scopes attachmentIds queries on the reader path and fails closed on corrupt queue payloads", async () => {
  const root = await mkdtemp(join(tmpdir(), "queue-attachments-"));
  const db = new StoreDatabase(join(root, "host.db"));
  try {
    await db.exec("PRAGMA journal_mode=WAL");
    const queues = new SessionQueues(db);
    const file = (id: string) => ({
      id,
      name: id,
      mimeType: "text/plain",
      kind: "file" as const,
      size: 1,
    });
    const withFiles = (id: string, ...ids: string[]) => ({
      ...message(id),
      attachments: ids.map(file),
    });
    await queues.change(
      "target-a",
      { messages: [] },
      { messages: [withFiles("1", "x", "y"), withFiles("2", "x")] },
      "pc",
    );
    await queues.change("target-b", { messages: [] }, { messages: [withFiles("3", "z")] }, "pc");
    for (let index = 0; index < 12; index++) {
      await queues.change(
        `other-${index}`,
        { messages: [] },
        { messages: [withFiles(`m-${index}`, `f-${index}`)] },
        "pc",
      );
    }
    // Corrupt an unrelated queue row directly in SQLite: targeted lookups must not read it,
    // while global orphan reconciliation and lookups targeting it must fail closed.
    await db
      .prepare("INSERT INTO session_queues(session_id, payload) VALUES (?, ?)")
      .run("corrupt-other", "{");

    const readScope = vi.spyOn(db, "readScope");
    const scope = vi.spyOn(db, "scope");

    // Hold the writer FIFO open: attachmentIds must answer via readScope without waiting.
    let entered!: () => void;
    let release!: () => void;
    const holding = new Promise<void>((resolve) => (entered = resolve));
    const held = new Promise<void>((resolve) => (release = resolve));
    const writer = db.scope(async () => {
      entered();
      await held;
    });
    await holding;
    scope.mockClear();
    readScope.mockClear();

    try {
      expect(await queues.attachmentIds(["target-a"])).toEqual({ "target-a": ["x", "y"] });
      expect(await queues.attachmentIds(["target-a", "target-b", "missing", "target-a"])).toEqual({
        "target-a": ["x", "y"],
        "target-b": ["z"],
      });
      expect(await queues.attachmentIds([])).toEqual({});
      await expect(queues.attachmentIds(["corrupt-other"])).rejects.toThrow();
      await expect(queues.attachmentIds()).rejects.toThrow();
      expect(readScope).toHaveBeenCalledTimes(5);
      expect(scope).not.toHaveBeenCalled();
    } finally {
      release();
      await writer;
    }

    // Malformed attachment shapes must also fail closed rather than returning invalid ids.
    for (const payload of [
      "{}",
      JSON.stringify({ messages: "bad" }),
      JSON.stringify({ messages: [{}] }),
      JSON.stringify({ messages: [{ attachments: [{ id: "" }] }] }),
      JSON.stringify({ messages: [{ attachments: [{ id: 123 }] }] }),
    ]) {
      await db
        .prepare("UPDATE session_queues SET payload=? WHERE session_id='corrupt-other'")
        .run(payload);
      await expect(queues.attachmentIds(["corrupt-other"])).rejects.toThrow();
      await expect(queues.attachmentIds()).rejects.toThrow();
    }

    // Removing the corrupt row restores global orphan reconciliation across every saved queue.
    await db.prepare("DELETE FROM session_queues WHERE session_id='corrupt-other'").run();
    const all = await queues.attachmentIds();
    expect(Object.keys(all)).toHaveLength(14);
    expect(all["target-a"]).toEqual(["x", "y"]);
    expect(all["target-b"]).toEqual(["z"]);
    expect(all["other-0"]).toEqual(["f-0"]);

    // A session key that matches an Object prototype property is still an own JSON key.
    await db
      .prepare("INSERT INTO session_queues(session_id,payload) VALUES(?,?)")
      .run("__proto__", JSON.stringify({ messages: [{ attachments: [{ id: "retained" }] }] }));
    expect(Object.entries(await queues.attachmentIds(["__proto__"]))).toEqual([
      ["__proto__", ["retained"]],
    ]);

    // Verify both single-id and multi-id targeted queries use the primary key index.
    const singlePlan = await db
      .prepare(
        "EXPLAIN QUERY PLAN SELECT session_id, payload FROM session_queues WHERE session_id=?",
      )
      .all("target-a");
    expect(
      singlePlan.some((row) => String(row.detail).includes("SEARCH session_queues USING INDEX")),
    ).toBe(true);
    const multiPlan = await db
      .prepare(
        "EXPLAIN QUERY PLAN SELECT session_id, payload FROM session_queues WHERE session_id IN (SELECT value FROM json_each(?))",
      )
      .all(JSON.stringify(["target-a", "target-b"]));
    expect(
      multiPlan.some((row) => String(row.detail).includes("SEARCH session_queues USING INDEX")),
    ).toBe(true);
  } finally {
    await db.close();
    await rm(root, { recursive: true, force: true });
  }
});

const report = (id: string) => ({
  id,
  text: id,
  attachments: [],
  author: {
    kind: "delegation" as const,
    runId: "r",
    title: "Child",
    reason: "completion" as const,
  },
});
it("ends the owner's pause of a queue of only reports with their next message", async () => {
  const { queues } = setup();
  await queues.change("chat", { messages: [] }, { messages: [report("n")], status: "paused" });
  expect((await queues.resumeReports("chat", "turn")).status).toBe("paused");
  expect((await queues.resumeReports("chat", "message")).status).toBe("active");
  await queues.hold("chat", "stopped");
  expect((await queues.resumeReports("chat", "turn")).status).toBe("paused");
  expect((await queues.resumeReports("chat", "message")).status).toBe("active");
  // A message of the owner is still waiting: they decide with Resume.
  await queues.change(
    "mixed",
    { messages: [] },
    { messages: [report("n"), message("mine")], status: "paused" },
  );
  expect((await queues.resumeReports("mixed", "message")).status).toBe("paused");
});
it("never takes an owner's pause for an earlier hold of the Host", async () => {
  const { queues } = setup();
  await queues.change("chat", { messages: [] }, { messages: [message("a")], status: "active" });
  await queues.hold("chat", "Provider failed");
  // The held message goes out on its own, which empties the queue.
  await queues.consumed("chat", "a");
  const empty = await queues.get("chat");
  expect(empty).not.toHaveProperty("holdReason");
  await queues.change("chat", empty, { messages: [report("n")], status: "active" });
  const active = await queues.get("chat");
  const paused = await queues.change("chat", active, { ...active, status: "paused" });
  expect(paused).not.toHaveProperty("holdReason");
  expect((await queues.resumeReports("chat", "turn")).status).toBe("paused");
});
it("does not leave a queue paused that a Stop emptied", async () => {
  const { queues } = setup();
  await queues.change("chat", { messages: [] }, { messages: [report("n")], status: "paused" });
  const emptied = await queues.dropNotices("chat");
  expect(emptied.messages).toEqual([]);
  expect(emptied.status).toBeUndefined();
});
it("holds waiting reports for a rewind and refuses when anything else is queued", async () => {
  const { queues } = setup();
  expect(await queues.holdReports("empty")).toBe(true);
  await queues.change("chat", { messages: [] }, { messages: [report("n")], status: "active" });
  expect(await queues.holdReports("chat")).toBe(true);
  expect(await queues.get("chat")).toMatchObject({
    messages: [{ id: "n" }],
    status: "paused",
    holdReason: "stopped",
  });
  for (const other of [message("mine"), { ...report("doubt"), deliveryUnknown: true as const }]) {
    const id = `with-${other.id}`;
    await queues.change(id, { messages: [] }, { messages: [report("n"), other], status: "active" });
    const before = await queues.get(id);
    expect(await queues.holdReports(id)).toBe(false);
    expect(await queues.get(id)).toEqual(before);
  }
});
it("marks a row to steer while the Host writes another one, and nothing else gets past", async () => {
  const { queues } = setup();
  const joins = { joinsTurn: true };
  await queues.change(
    "chat",
    { messages: [] },
    { messages: [message("a"), message("b")], status: "active" },
  );
  const seen = await queues.get("chat");
  await queues.markSteer("chat", "a", "run");
  expect((await queues.nextParked("chat", "run")).kind).toBe("claimed");
  const steer = (id: string, authority: object) =>
    queues.assertSend("chat", id, "desktop:a", seen.revision, true, authority);
  // The write moved the revision. Only a mark of another row may go on.
  expect((await steer("b", joins)).messages.map((row) => row.id)).toEqual(["a", "b"]);
  await expect(steer("a", joins)).rejects.toThrow();
  await expect(steer("b", {})).rejects.toMatchObject({ code: "QUEUE_CHANGED" });
  await expect(steer("missing", joins)).rejects.toMatchObject({ code: "QUEUE_CHANGED" });
  // It never becomes a send or a second claim.
  const { revision } = await queues.get("chat");
  await expect(
    queues.assertSend("chat", "b", "desktop:a", revision, false, { ...joins, legacy: true }),
  ).rejects.toMatchObject({ code: "QUEUE_CHANGED" });
  await expect(queues.claim("chat", "b", "desktop:a", revision, true)).rejects.toMatchObject({
    code: "QUEUE_CHANGED",
  });
});
it("takes only a row that needs its own turn out of the batch", async () => {
  const { queues } = setup();
  await queues.park("chat", "run", message("command"));
  await queues.park("chat", "run", message("agent"), { runOnly: true });
  await queues.park("chat", "run", message("owner"));
  const claim = async () => {
    const next = await queues.nextParked("chat", "run");
    if (next.kind !== "claimed") throw new Error(next.kind);
    return next;
  };

  const command = await claim();
  expect(command.row.id).toBe("command");
  await queues.settleParked("chat", command.token, "own_turn");
  let queue = await queues.get("chat");
  expect(queue.messages.map((row) => row.id)).toEqual(["command", "agent", "owner"]);
  expect(queue.steerWhenReady).toEqual({ agent: "run", owner: "run" });
  expect(queue).toMatchObject({ status: "active" });
  expect(queue.claim).toBeUndefined();
  expect(queue.messages[0].deliveryUnknown).toBeUndefined();

  for (const id of ["agent", "owner"]) {
    const next = await claim();
    expect(next.row.id).toBe(id);
    await queues.settleParked("chat", next.token, "delivered");
  }
  expect((await queues.nextParked("chat", "run")).kind).toBe("none");
  queue = await queues.get("chat");
  expect(queue.messages.map((row) => row.id)).toEqual(["command"]);
  // It is an ordinary row now, so the run's end leaves it alone.
  await queues.clearRun("chat", "run");
  expect((await queues.get("chat")).messages.map((row) => row.id)).toEqual(["command"]);
});
it("still refuses to mark a row during a client's send, an edit, a lease or a doubt", async () => {
  const refused = async (prepare: (queues: SessionQueues) => Promise<unknown>) => {
    const { queues } = setup();
    await queues.change(
      "chat",
      { messages: [] },
      { messages: [message("a"), message("b")], status: "active" },
    );
    await prepare(queues);
    const { revision } = await queues.get("chat");
    await expect(
      queues.assertSend("chat", "b", "desktop:b", revision, true, { joinsTurn: true }),
    ).rejects.toThrow();
  };
  const change = async (queues: SessionQueues, next: object) => {
    const before = await queues.get("chat");
    await queues.change("chat", before, { ...before, ...next });
  };
  await refused(async (queues) =>
    queues.claim("chat", "a", "desktop:a", (await queues.get("chat")).revision, true),
  );
  await refused((queues) => change(queues, { editingId: "a" }));
  await refused((queues) => queues.acquire("chat", "desktop:a"));
  await refused((queues) =>
    change(queues, { messages: [message("a"), { ...message("b"), deliveryUnknown: true }] }),
  );
});

it.each(["after its removal", "together with its removal"])(
  "keeps an agent's row the agent's when Undo adds it back %s",
  async (when) => {
    const { db, queues } = setup();
    const author = { kind: "conversation" as const, id: "other", name: "Other", reason: "send" };
    const signed = { ...message("signed", "Check the cart"), author };
    await queues.park("chat", undefined, message("plain", "/epic Shop"), { agentText: true });
    await queues.park("chat", undefined, signed);
    await queues.park("chat", undefined, message("mine", "/epic Cart"));
    const before = await queues.get("chat");
    const back = {
      ...before,
      messages: [
        { ...message("plain-2"), text: " /epic Shop " },
        { ...signed, id: "signed-2" },
        message("mine-2", "/epic Cart"),
      ],
    };
    const serve = (host: SessionQueues, from: unknown, after: unknown) =>
      host.serve("change", "chat", "desktop:pc1", { leaseAware: true }, { before: from, after });
    let host = queues;
    let from: unknown = before;
    if (when === "after its removal") {
      from = await serve(queues, before, { ...before, messages: [] });
      // The Host restarts before Undo.
      host = new SessionQueues(db);
    }
    await serve(host, from, back);
    expect(await host.rowSource("chat", "plain-2")).toEqual({ owner: false });
    expect(await host.rowSource("chat", "signed-2")).toEqual({ owner: false, author });
    expect(await host.rowSource("chat", "mine-2")).toEqual({ owner: true });

    // The row with an author comes back only once. Changed or invented ones are refused.
    const now = await host.get("chat");
    const add = (row: object) => serve(host, now, { ...now, messages: [...now.messages, row] });
    await expect(add({ ...signed, id: "signed-3" })).rejects.toThrow("cannot be edited");
    await expect(add({ ...signed, id: "forged", text: "Other" })).rejects.toThrow(
      "cannot be edited",
    );
  },
);

it.each([
  ["Invalid queue", null],
  ["Invalid queue messages", { messages: "none" }],
  [
    "Invalid queue messages",
    { messages: Array.from({ length: 101 }, (_, index) => message(`row-${index}`)) },
  ],
  ["Invalid queued message", { messages: [message("a"), message("a")] }],
  ["Invalid queued message", { messages: [{ id: "a", attachments: [] }] }],
  ["Invalid queue status", { messages: [message("a")], status: "later" }],
  ["Invalid queued edit", { messages: [message("a")], editingId: "gone" }],
  [
    "Invalid queued intent authority generation",
    { messages: [{ ...message("a"), authorityGeneration: 0 }] },
  ],
])("refuses a change it cannot read and stores nothing: %s", async (reason, broken) => {
  const { queues } = setup();
  await queues.park("chat", undefined, message("stored"));
  const stored = await queues.get("chat");
  const good = { messages: stored.messages };
  for (const [from, to] of [
    [good, broken],
    [broken, good],
  ])
    await expect(
      queues.serve(
        "change",
        "chat",
        "desktop:pc1",
        { leaseAware: true },
        { before: from, after: to },
      ),
    ).rejects.toMatchObject({
      code: "COMMAND_INVALID",
      category: "validation",
      retryable: false,
      delivery: "not-sent",
      message: expect.stringContaining(reason),
    });
  expect((await queues.get("chat")).messages).toEqual(stored.messages);
});

it.each([
  ["active", "active"],
  ["paused", "paused"],
] as const)(
  "keeps the status a client saw when its %s queue was emptied before a row was added",
  async (status, expected) => {
    const { queues } = setup();
    const seen = await queues.change(
      "chat",
      { messages: [] },
      { messages: [message("m")], status },
    );
    const emptied = await queues.change("chat", seen, { ...seen, messages: [] });
    expect(emptied.status).toBeUndefined();
    const added = await queues.change("chat", seen, {
      ...seen,
      messages: [...seen.messages, message("r")],
    });
    expect(added.messages.map((row) => row.id)).toEqual(["r"]);
    expect(added.status).toBe(expected);
  },
);

it("sends a row once that was added after the queue's only message was sent", async () => {
  const { queues } = setup();
  const seen = await queues.change(
    "chat",
    { messages: [] },
    { messages: [message("m")], status: "active" },
  );
  const first = await queues.acquire("chat", "host");
  const sending = await queues.claim("chat", "m", "host", first.revision, false, {
    epoch: first.drain!.epoch,
  });
  await queues.finish("chat", sending.claim!.token, true);
  const added = await queues.change("chat", seen, {
    ...seen,
    messages: [...seen.messages, message("r")],
  });
  expect(added).toMatchObject({ status: "active", messages: [{ id: "r" }] });
  expect(await queues.pending()).toEqual(["chat"]);
  const lease = await queues.acquire("chat", "host");
  const claimed = await queues.claim("chat", "r", "host", lease.revision, false, {
    epoch: lease.drain!.epoch,
  });
  await queues.finish("chat", claimed.claim!.token, true);
  expect((await queues.get("chat")).messages).toEqual([]);
});

it("reads and changes a queue without another change in between", async () => {
  const { queues } = setup();
  const seen = await queues.change(
    "chat",
    { messages: [] },
    { messages: [message("m")], status: "paused" },
  );
  const emptying = queues.change("chat", seen, { ...seen, messages: [] });
  const added = await queues.update("chat", (queue) => ({
    ...queue,
    status: queue.status ?? "active",
    messages: [...queue.messages, message("r")],
  }));
  await emptying;
  expect(added.messages.map((row) => row.id)).toEqual(["r"]);
  expect(added.status).toBe("active");
  expect(await queues.update("chat", () => undefined)).toEqual(added);
});

it("clears stale editingId on Host restart, lease release, and expired editor lease", async () => {
  // 1. Host restart clears persisted editingId.
  const { db, queues } = setup();
  const initial = await queues.serve(
    "change",
    "chat",
    "desktop:a",
    { leaseAware: true },
    {
      before: { messages: [] },
      after: { messages: [message("m")], status: "paused", editingId: "m" },
    },
  );
  expect(initial.editingId).toBe("m");
  expect("editingClientId" in initial).toBe(false);

  const restarted = new SessionQueues(db);
  expect((await restarted.get("chat")).editingId).toBeUndefined();

  // 2. Releasing the editor's lease clears editingId; another client's release does not.
  const leased = await restarted.serve("lease", "chat", "desktop:a", { leaseAware: true });
  const editingA = await restarted.serve(
    "change",
    "chat",
    "desktop:a",
    { leaseAware: true },
    { before: leased, after: { ...leased, editingId: "m" } },
  );
  expect(editingA.editingId).toBe("m");
  await restarted.serve("release", "chat", "desktop:other", {
    leaseAware: true,
    epoch: leased.drain!.epoch,
  });
  expect((await restarted.get("chat")).editingId).toBe("m");
  await restarted.serve("release", "chat", "desktop:a", {
    leaseAware: true,
    epoch: leased.drain!.epoch,
  });
  expect((await restarted.get("chat")).editingId).toBeUndefined();

  // 3. When the editing window's lease expires without release, acquiring the queue clears its stale editingId.
  let clock = 10_000;
  const timed = new SessionQueues(db, () => clock);
  const owned = await timed.serve("lease", "chat", "desktop:dead", { leaseAware: true });
  const editingDead = await timed.serve(
    "change",
    "chat",
    "desktop:dead",
    { leaseAware: true },
    { before: owned, after: { ...owned, editingId: "m" } },
  );
  expect(editingDead.editingId).toBe("m");
  clock += 120_000;
  const taken = await timed.serve("lease", "chat", "desktop:fresh", { leaseAware: true });
  expect(taken.editingId).toBeUndefined();
});

it("expires an edit from a non-holder independently of another client's lease renewals and live takeover", async () => {
  const db = new StoreDatabase(":memory:");
  databases.push(db);
  const clock = { at: 10_000 };
  const queues = new SessionQueues(db, () => clock.at);
  const initial = await queues.serve(
    "change",
    "chat",
    "desktop:a",
    { leaseAware: true },
    {
      before: { messages: [] },
      after: { messages: [message("m")], status: "active" },
    },
  );
  const leasedA = await queues.serve("lease", "chat", "desktop:a", { leaseAware: true });
  expect(leasedA.drain?.holder).toBe("desktop:a");

  // Client B edits without holding the drain lease while A keeps renewing its lease.
  const editingB = await queues.serve(
    "change",
    "chat",
    "remote:b",
    { leaseAware: true },
    { before: leasedA, after: { ...leasedA, editingId: "m" } },
  );
  expect(editingB.editingId).toBe("m");
  expect("editingClientId" in editingB).toBe(false);
  expect("editingExpiresAt" in editingB).toBe(false);
  await queues.markSteer("chat", "m", "run-1");

  // Halfway through, both A (lease) and B (editor get) renew: B's edit still blocks sends and parked steers.
  clock.at += QUEUE_LEASE_TTL_MS / 2;
  expect(await queues.renew("chat", "desktop:a", leasedA.drain!.epoch)).not.toBeNull();
  const seenB = await queues.serve("get", "chat", "remote:b", { leaseAware: true });
  expect(seenB.editingId).toBe("m");

  clock.at += QUEUE_LEASE_TTL_MS / 2 + 1_000;
  // Past the initial expiry, B's renewal keeps the edit alive.
  expect(await queues.renew("chat", "desktop:a", leasedA.drain!.epoch)).not.toBeNull();
  expect((await queues.reapStale("chat")).editingId).toBe("m");
  expect(await queues.nextParked("chat", "run-1")).toEqual({ kind: "blocked" });

  // Now B disappears while A keeps renewing its lease: B's edit expires on its own clock.
  clock.at += QUEUE_LEASE_TTL_MS / 2;
  expect(await queues.renew("chat", "desktop:a", leasedA.drain!.epoch)).not.toBeNull();
  // Parked delivery succeeds immediately once B's edit expired, without needing a restart.
  const parked = await queues.nextParked("chat", "run-1");
  expect(parked).toMatchObject({ kind: "claimed", row: { id: "m" } });
  expect((await queues.get("chat")).editingId).toBeUndefined();
  // Release the parked claim to test live takeover next.
  await queues.settleParked("chat", (parked as { token: string }).token, "not_delivered");

  // Live takeover: B holds the lease and edits, A takes over the lease, B disappears.
  const bLease = await queues.serve("lease", "chat", "desktop:b", {
    leaseAware: true,
    takeover: true,
  });
  const bEditing = await queues.serve(
    "change",
    "chat",
    "desktop:b",
    { leaseAware: true },
    { before: bLease, after: { ...bLease, editingId: "m" } },
  );
  expect(bEditing.editingId).toBe("m");
  const aTakeover = await queues.serve("lease", "chat", "desktop:a", {
    leaseAware: true,
    takeover: true,
  });
  expect(aTakeover.drain?.holder).toBe("desktop:a");
  expect(aTakeover.editingId).toBe("m"); // Active editor's draft is preserved on takeover.

  // A keeps renewing its lease; B disappears. B's edit expires and unblocks A's queued send.
  clock.at += QUEUE_LEASE_TTL_MS / 2;
  expect(await queues.renew("chat", "desktop:a", aTakeover.drain!.epoch)).not.toBeNull();
  expect((await queues.reapStale("chat")).editingId).toBe("m");
  clock.at += QUEUE_LEASE_TTL_MS / 2 + 1_000;
  expect(await queues.renew("chat", "desktop:a", aTakeover.drain!.epoch)).not.toBeNull();
  const afterExpiry = await queues.reapStale("chat");
  expect(afterExpiry.editingId).toBeUndefined();
  const asserted = await queues.assertSend("chat", "m", "desktop:a", afterExpiry.revision, false, {
    epoch: aTakeover.drain!.epoch,
  });
  expect(asserted.messages[0].id).toBe("m");
  expect(initial.revision).toBeGreaterThan(0);
});

it("keeps an installed mobile edit alive without editToken while refusing zombie renewal of tokenized edits", async () => {
  const db = new StoreDatabase(":memory:");
  databases.push(db);
  const clock = { at: 10_000 };
  const queues = new SessionQueues(db, () => clock.at);
  const initial = await queues.serve(
    "change",
    "chat",
    "desktop:win",
    { leaseAware: true },
    { before: { messages: [] }, after: { messages: [message("m")], status: "active" } },
  );
  const leased = await queues.serve("lease", "chat", "desktop:win", { leaseAware: true });
  const edited = await queues.serve(
    "change",
    "chat",
    "desktop:win",
    { leaseAware: true, editToken: "tok-crashed" },
    { before: leased, after: { ...leased, editingId: "m" } },
  );
  expect(edited.editingId).toBe("m");
  expect("editingHolders" in edited).toBe(false);

  // Crashed desktop restarts with the same persistent clientId and no open editor: plain GETs and
  // drain-lease renewals across several TTLs must not renew the crashed edit.
  for (let i = 0; i < 4; i++) {
    clock.at += QUEUE_LEASE_TTL_MS / 2;
    expect(await queues.renew("chat", "desktop:win", leased.drain!.epoch)).not.toBeNull();
    await queues.serve("get", "chat", "desktop:win", { leaseAware: true });
  }
  const reaped = await queues.reapStale("chat");
  expect(reaped.editingId).toBeUndefined();

  // Installed mobile build (no editToken) opens an edit and polls GET: edit stays alive across TTLs.
  const mobileEditing = await queues.serve(
    "change",
    "chat",
    "mobile:phone",
    { leaseAware: false, takeOwnership: false },
    { before: reaped, after: { ...reaped, editingId: "m" } },
  );
  expect(mobileEditing.editingId).toBe("m");
  for (let i = 0; i < 4; i++) {
    clock.at += QUEUE_LEASE_TTL_MS / 2;
    const polled = await queues.serve("get", "chat", "mobile:phone", { leaseAware: true });
    expect(polled.editingId).toBe("m");
  }
  expect((await queues.reapStale("chat")).editingId).toBe("m");
  expect(initial.revision).toBeGreaterThan(0);
});

it("keeps a row locked while editor B stays open after editor A disappears", async () => {
  const db = new StoreDatabase(":memory:");
  databases.push(db);
  const clock = { at: 10_000 };
  const queues = new SessionQueues(db, () => clock.at);
  const seeded = await queues.serve(
    "change",
    "chat",
    "desktop:a",
    { leaseAware: true },
    { before: { messages: [] }, after: { messages: [message("m", "original")], status: "active" } },
  );
  const editingA = await queues.serve(
    "change",
    "chat",
    "desktop:a",
    { leaseAware: true, editToken: "tok-a" },
    { before: seeded, after: { ...seeded, editingId: "m" } },
  );
  // B opens the same row while A already holds it.
  const editingB = await queues.serve(
    "change",
    "chat",
    "desktop:b",
    { leaseAware: true, editToken: "tok-b" },
    { before: editingA, after: { ...editingA, editingId: "m" } },
  );
  expect(editingB.editingId).toBe("m");
  await queues.markSteer("chat", "m", "run-1");

  // A disappears while B keeps renewing: past several TTLs, nothing is sent and B keeps its draft.
  for (let i = 0; i < 4; i++) {
    clock.at += QUEUE_LEASE_TTL_MS / 2;
    await queues.serve("get", "chat", "desktop:b", { leaseAware: true, editToken: "tok-b" });
    expect((await queues.reapStale("chat")).editingId).toBe("m");
    expect(await queues.nextParked("chat", "run-1")).toEqual({ kind: "blocked" });
  }
  // B saves its edited draft cleanly.
  const current = await queues.serve("get", "chat", "desktop:b", {
    leaseAware: true,
    editToken: "tok-b",
  });
  const saved = await queues.serve(
    "change",
    "chat",
    "desktop:b",
    { leaseAware: true, editToken: "tok-b" },
    {
      before: current,
      after: { ...current, messages: [message("m", "edited by B")], editingId: undefined },
    },
  );
  expect(saved.editingId).toBeUndefined();
  expect(saved.messages[0].text).toBe("edited by B");
});

it("does not let a delayed release with an old epoch clear a newer lease or edit of the same client", async () => {
  const db = new StoreDatabase(":memory:");
  databases.push(db);
  const clock = { at: 10_000 };
  const queues = new SessionQueues(db, () => clock.at);
  await queues.serve(
    "change",
    "chat",
    "desktop:a",
    { leaseAware: true },
    { before: { messages: [] }, after: { messages: [message("m")], status: "active" } },
  );
  const lease1 = await queues.serve("lease", "chat", "desktop:a", { leaseAware: true });
  expect(lease1.drain?.epoch).toBe(1);
  // Lease expires and the same client acquires epoch 2 and opens a new edit.
  clock.at += QUEUE_LEASE_TTL_MS + 1_000;
  const lease2 = await queues.serve("lease", "chat", "desktop:a", { leaseAware: true });
  expect(lease2.drain?.epoch).toBe(2);
  const editing2 = await queues.serve(
    "change",
    "chat",
    "desktop:a",
    { leaseAware: true, editToken: "tok-2" },
    { before: lease2, after: { ...lease2, editingId: "m" } },
  );
  expect(editing2.editingId).toBe("m");

  // Delayed releases from epoch 1 (with no token or with an old token) must not clear epoch 2 or its edit.
  await queues.serve("release", "chat", "desktop:a", { leaseAware: true, epoch: 1 });
  await queues.serve("release", "chat", "desktop:a", {
    leaseAware: true,
    epoch: 1,
    editToken: "tok-1",
  });
  const afterDelayed = await queues.get("chat");
  expect(queues.live(afterDelayed)).toBe(true);
  expect(afterDelayed.drain?.epoch).toBe(2);
  expect(afterDelayed.editingId).toBe("m");

  // Also verify legacy (tokenless) edit under epoch 2 is protected from delayed epoch 1 release.
  const cleared = await queues.serve(
    "change",
    "chat",
    "desktop:a",
    { leaseAware: true, editToken: "tok-2" },
    { before: editing2, after: { ...editing2, editingId: undefined } },
  );
  await queues.serve(
    "change",
    "chat",
    "desktop:a",
    { leaseAware: true },
    { before: cleared, after: { ...cleared, editingId: "m" } },
  );
  await queues.serve("release", "chat", "desktop:a", { leaseAware: true, epoch: 1 });
  expect((await queues.get("chat")).editingId).toBe("m");
});

it("keeps a row locked when one of two live editors saves changed text until the other ends", async () => {
  const db = new StoreDatabase(":memory:");
  databases.push(db);
  const clock = { at: 10_000 };
  const queues = new SessionQueues(db, () => clock.at);
  const seeded = await queues.serve(
    "change",
    "chat",
    "desktop:a",
    { leaseAware: true },
    { before: { messages: [] }, after: { messages: [message("m", "original")], status: "active" } },
  );
  const editingA = await queues.serve(
    "change",
    "chat",
    "desktop:a",
    { leaseAware: true, editToken: "tok-a" },
    { before: seeded, after: { ...seeded, editingId: "m" } },
  );
  const editingB = await queues.serve(
    "change",
    "chat",
    "desktop:b",
    { leaseAware: true, editToken: "tok-b" },
    { before: editingA, after: { ...editingA, editingId: "m" } },
  );
  await queues.markSteer("chat", "m", "run-1");

  // A saves edited text while B is still editing the same row: text updates, but B keeps the row locked.
  const savedByA = await queues.serve(
    "change",
    "chat",
    "desktop:a",
    { leaseAware: true, editToken: "tok-a" },
    {
      before: editingB,
      after: { ...editingB, messages: [message("m", "edited by A")], editingId: undefined },
    },
  );
  expect(savedByA.messages[0].text).toBe("edited by A");
  expect(savedByA.editingId).toBe("m");
  expect(await queues.nextParked("chat", "run-1")).toEqual({ kind: "blocked" });

  // Once B ends its edit, the row unlocks and can be sent.
  const endedB = await queues.serve(
    "change",
    "chat",
    "desktop:b",
    { leaseAware: true, editToken: "tok-b" },
    { before: savedByA, after: { ...savedByA, editingId: undefined } },
  );
  expect(endedB.editingId).toBeUndefined();
  expect(await queues.nextParked("chat", "run-1")).toMatchObject({
    kind: "claimed",
    row: { id: "m", text: "edited by A" },
  });
});

it("keeps B locked when A retries the same tokenized save after its token was already removed", async () => {
  const db = new StoreDatabase(":memory:");
  databases.push(db);
  const clock = { at: 10_000 };
  const queues = new SessionQueues(db, () => clock.at);
  const seeded = await queues.serve(
    "change",
    "chat",
    "desktop:a",
    { leaseAware: true },
    { before: { messages: [] }, after: { messages: [message("m", "original")], status: "active" } },
  );
  const editingA = await queues.serve(
    "change",
    "chat",
    "desktop:a",
    { leaseAware: true, editToken: "tok-a" },
    { before: seeded, after: { ...seeded, editingId: "m" } },
  );
  const editingB = await queues.serve(
    "change",
    "chat",
    "desktop:b",
    { leaseAware: true, editToken: "tok-b" },
    { before: editingA, after: { ...editingA, editingId: "m" } },
  );
  const savePayload = {
    before: editingB,
    after: { ...editingB, messages: [message("m", "edited by A")], editingId: undefined },
  };
  // First save removes A's token and keeps B locked.
  const firstSave = await queues.serve(
    "change",
    "chat",
    "desktop:a",
    { leaseAware: true, editToken: "tok-a" },
    savePayload,
  );
  expect(firstSave.editingId).toBe("m");
  // Lost reply: A retries the exact same tokenized save; A's token is already gone, yet B must stay locked.
  const retriedSave = await queues.serve(
    "change",
    "chat",
    "desktop:a",
    { leaseAware: true, editToken: "tok-a" },
    savePayload,
  );
  expect(retriedSave.editingId).toBe("m");
  expect(retriedSave.messages[0].text).toBe("edited by A");
  // A caller without an editToken keeps existing behavior (clears editingId).
  const clearedWithoutToken = await queues.serve(
    "change",
    "chat",
    "desktop:c",
    { leaseAware: true },
    { before: retriedSave, after: { ...retriedSave, editingId: undefined } },
  );
  expect(clearedWithoutToken.editingId).toBeUndefined();
});

it("does not let a delayed epoch 1 release clear a new edit opened after a takeover", async () => {
  const db = new StoreDatabase(":memory:");
  databases.push(db);
  const clock = { at: 10_000 };
  const queues = new SessionQueues(db, () => clock.at);
  await queues.serve(
    "change",
    "chat",
    "desktop:a",
    { leaseAware: true },
    { before: { messages: [] }, after: { messages: [message("m")], status: "active" } },
  );
  const leaseA = await queues.serve("lease", "chat", "desktop:a", { leaseAware: true });
  expect(leaseA.drain?.epoch).toBe(1);
  // B takes over A's epoch 1 lease.
  const leaseB = await queues.serve("lease", "chat", "desktop:b", {
    leaseAware: true,
    takeover: true,
  });
  expect(leaseB.drain).toMatchObject({ holder: "desktop:b", epoch: 2 });

  // A opens a new edit without holding a lease (recorded without an epoch), then A's delayed epoch 1 release arrives.
  const editingA = await queues.serve(
    "change",
    "chat",
    "desktop:a",
    { leaseAware: true },
    { before: leaseB, after: { ...leaseB, editingId: "m" } },
  );
  expect(editingA.editingId).toBe("m");
  await queues.serve("release", "chat", "desktop:a", { leaseAware: true, epoch: 1 });
  const after = await queues.get("chat");
  expect(after.editingId).toBe("m");
  expect(after.drain).toMatchObject({ holder: "desktop:b", epoch: 2 });
});
