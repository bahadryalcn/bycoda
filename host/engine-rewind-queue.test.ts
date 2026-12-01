import { afterEach, expect, it, vi } from "vitest";
import { cleanups, setup } from "./engine-support/engine.test-support";
import { QUEUED_REWIND_REFUSAL } from "./sessions/rewind-queue";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** One message to rewind, and one subagent result that waits in the queue. */
async function rewindable() {
  const t = await setup();
  const value = await t.store.session(t.id);
  await t.store.save(
    {
      ...value,
      revision: value.revision + 1,
      session: { ...value.session, blocks: [{ id: "u1", role: "user", text: "Check the shop" }] },
    },
    { type: "test.seed" },
  );
  await t.queues.park(t.id, undefined, {
    id: "result",
    text: "Done",
    attachments: [],
    author: { kind: "delegation", runId: "r", title: "Child", reason: "completion" },
  });
  const rewind = (extra = {}) =>
    t.engine.rewind({
      type: "rewind",
      commandId: "rewind",
      sessionId: t.id,
      blockId: "u1",
      ...extra,
    });
  const parkMessage = () =>
    t.queues.park(t.id, undefined, { id: "mine", text: "Next", attachments: [] });
  const blockIds = async () =>
    (await t.store.session(t.id)).session.blocks.map((block) => block.id);
  return { ...t, rewind, parkMessage, blockIds };
}

/** Starts a managed rewind up to its rescue, which happens before any Git change. */
async function managedRewind() {
  const t = await rewindable();
  const adapter = t.engine.conversationRewindAdapter();
  await adapter.settle(t.id);
  const { revision } = await adapter.read(t.id);
  const rescueId = await adapter.rescue("managed", t.id, revision);
  const request = {
    operationId: "managed",
    sessionId: t.id,
    userBlockId: "u1",
    direction: "rewind" as const,
    expectedRevision: revision,
  };
  return { ...t, adapter, rescueId, request };
}

const held = { status: "paused", holdReason: "stopped" };

it("holds waiting results only when the rewind commits, and not again for its retry", async () => {
  const t = await rewindable();
  const before = await t.queues.get(t.id);
  await expect(t.rewind({ blockId: "missing" })).rejects.toThrow("cannot be rewound");
  await expect(t.rewind({ expectedRevision: 0 })).rejects.toThrow("conversation changed");
  vi.mocked(t.provider.stop).mockRejectedValueOnce(new Error("provider failed"));
  await expect(t.rewind()).rejects.toThrow("provider failed");
  const record = vi.spyOn(t.store, "recordReceipt").mockRejectedValueOnce(new Error("disk full"));
  await expect(t.rewind()).rejects.toThrow("disk full");
  record.mockRestore();
  expect(await t.queues.get(t.id)).toEqual(before);

  await t.rewind();
  expect(await t.queues.get(t.id)).toMatchObject({ messages: [{ id: "result" }], ...held });
  await t.queues.resumeReports(t.id, "message");
  await t.rewind();
  expect((await t.queues.get(t.id)).status).toBe("active");
});

it("rewinds nothing when another message is queued meanwhile", async () => {
  const t = await rewindable();
  vi.mocked(t.provider.stop).mockImplementationOnce(async () => {
    await t.parkMessage();
  });
  await expect(t.rewind()).rejects.toThrow("queue changed");
  expect(await t.blockIds()).toEqual(["u1"]);
  expect((await t.queues.get(t.id)).status).toBe("active");
});

it("refuses a managed rewind or undo for a queued message before it stops the turn", async () => {
  const t = await rewindable();
  const { runId } = await t.engine.command({
    type: "send",
    commandId: "start",
    sessionId: t.id,
    text: "first",
  });
  await t.waitForTurnStart();
  await t.parkMessage();
  const before = await t.queues.get(t.id);
  // Rewind and undo both settle the conversation this way before they touch Git.
  await expect(t.engine.conversationRewindAdapter().settle(t.id)).rejects.toThrow(
    QUEUED_REWIND_REFUSAL,
  );
  expect(t.provider.cancel).not.toHaveBeenCalled();
  expect(t.provider.stop).not.toHaveBeenCalled();
  expect((await t.store.session(t.id)).status).toBe("running");
  expect(await t.queues.get(t.id)).toEqual(before);
  t.turns[0].finish();
  await t.engine.waitForRun(t.id, runId);
});

it("refuses a managed rewind for a message queued while the turn stops", async () => {
  const t = await rewindable();
  await t.engine.command({ type: "send", commandId: "start", sessionId: t.id, text: "first" });
  await t.waitForTurnStart();
  vi.mocked(t.provider.cancel).mockImplementationOnce(async () => {
    await t.parkMessage();
    t.turns[0].finish();
  });
  await expect(t.engine.conversationRewindAdapter().settle(t.id)).rejects.toThrow(
    QUEUED_REWIND_REFUSAL,
  );
});

it("holds waiting results for a managed rewind and its undo, once each", async () => {
  const t = await managedRewind();
  expect((await t.queues.get(t.id)).status).toBe("active");
  const receipt = await t.adapter.restore(t.request);
  expect(await t.queues.get(t.id)).toMatchObject({ messages: [{ id: "result" }], ...held });
  await t.queues.resumeReports(t.id, "message");
  expect(await t.adapter.restore(t.request)).toEqual(receipt);
  expect((await t.queues.get(t.id)).status).toBe("active");

  const undo = {
    ...t.request,
    operationId: "undo",
    direction: "undo" as const,
    transcriptRescueId: t.rescueId,
    expectedRevision: receipt.revision,
  };
  await t.adapter.restore(undo);
  expect(await t.blockIds()).toEqual(["u1"]);
  expect(await t.queues.get(t.id)).toMatchObject(held);
});

it("holds a message queued after a managed rewind was prepared, instead of refusing", async () => {
  const t = await managedRewind();
  await t.parkMessage();
  await t.adapter.restore(t.request);
  expect(await t.blockIds()).toEqual([]);
  expect(await t.queues.get(t.id)).toMatchObject({
    messages: [{ id: "result" }, { id: "mine" }],
    ...held,
  });
});

it("holds nothing when the managed receipt cannot be written", async () => {
  const t = await managedRewind();
  await t.adapter.receipt("managed");
  const before = await t.queues.get(t.id);
  const prepare = t.store.db.prepare.bind(t.store.db);
  const spy = vi.spyOn(t.store.db, "prepare").mockImplementation((sql) => {
    const statement = prepare(sql);
    if (sql.startsWith("INSERT INTO managed_rewind_receipts"))
      statement.run = async () => {
        throw new Error("receipt disk failure");
      };
    return statement;
  });
  await expect(t.adapter.restore(t.request)).rejects.toThrow("receipt disk failure");
  spy.mockRestore();
  expect(await t.queues.get(t.id)).toEqual(before);
  expect(await t.blockIds()).toEqual(["u1"]);
});
