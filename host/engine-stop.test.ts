import { afterEach, expect, it } from "vitest";
import { cleanups, setup } from "./engine-support/engine.test-support";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** One finished turn; the next start (`waitForTurnStart(2)`) is the one a late Stop must spare. */
async function finishedTurn() {
  const context = await setup();
  const first = await context.engine.command({
    type: "send",
    commandId: "first",
    sessionId: context.id,
    text: "one",
  });
  await context.waitForTurnStart();
  context.turns[0].finish();
  await context.engine.waitForRun(context.id, first.runId);
  return { ...context, runId: first.runId! };
}

it("accepts a Stop for a run that already ended and changes nothing", async () => {
  const { engine, store, id, provider, runId } = await finishedTurn();
  const before = await store.session(id);
  expect(before.status).toBe("idle");

  const receipt = await engine.command(
    { type: "cancel", commandId: "late-stop", sessionId: id, runId },
    undefined,
    { ownerClient: true },
  );

  expect(receipt).toMatchObject({
    commandId: "late-stop",
    sessionId: id,
    revision: before.revision,
  });
  const after = await store.session(id);
  // No new revision or timestamp: a finished chat does not move in lists for a Stop that did nothing.
  expect(after.revision).toBe(before.revision);
  expect(after.updatedAt).toBe(before.updatedAt);
  expect(after.status).toBe("idle");
  expect(provider.cancel).not.toHaveBeenCalled();
  // The same Stop sent again (a lost acknowledgement) returns the same receipt.
  await expect(
    engine.command({ type: "cancel", commandId: "late-stop", sessionId: id, runId }, undefined, {
      ownerClient: true,
    }),
  ).resolves.toEqual(receipt);
});

it("refuses a late Stop from anything but the owner's client, which must not read it as stopped", async () => {
  const { engine, store, id, provider, runId, waitForTurnStart } = await finishedTurn();
  const second = await engine.command({
    type: "send",
    commandId: "second",
    sessionId: id,
    text: "two",
  });
  await waitForTurnStart(2);

  await expect(
    engine.command({ type: "cancel", commandId: "late-stop", sessionId: id, runId }),
  ).rejects.toThrow("finished or replaced turn");

  expect(provider.cancel).not.toHaveBeenCalled();
  expect((await store.session(id)).runId).toBe(second.runId);
});

it("never lets a late Stop for an older run stop the newer run", async () => {
  const { engine, store, id, provider, runId, turns, waitForTurnStart } = await finishedTurn();
  const second = await engine.command({
    type: "send",
    commandId: "second",
    sessionId: id,
    text: "two",
  });
  await waitForTurnStart(2);
  expect(second.runId).not.toBe(runId);

  await expect(
    engine.command({ type: "cancel", commandId: "late-stop", sessionId: id, runId }, undefined, {
      ownerClient: true,
    }),
  ).resolves.toMatchObject({ commandId: "late-stop", sessionId: id });

  expect(provider.cancel).not.toHaveBeenCalled();
  const running = await store.session(id);
  expect(running.status).toBe("running");
  expect(running.runId).toBe(second.runId);
  // The newer turn still ends the way it would have, not as cancelled.
  const outcomes: Array<{ cancelled?: boolean }> = [];
  engine.onSettled = (_id, outcome) => void outcomes.push(outcome);
  turns[1].finish();
  await engine.waitForRun(id, second.runId);
  expect(outcomes).toEqual([{}]);
});

it("still stops the current run when Stop is sent twice before it ends", async () => {
  const { engine, store, id, provider, turns, waitForTurnStart } = await setup();
  const started = await engine.command({
    type: "send",
    commandId: "start",
    sessionId: id,
    text: "go",
  });
  await waitForTurnStart();
  await engine.command({
    type: "cancel",
    commandId: "stop-1",
    sessionId: id,
    runId: started.runId!,
  });
  await engine.command({
    type: "cancel",
    commandId: "stop-2",
    sessionId: id,
    runId: started.runId!,
  });
  turns[0].finish();
  await engine.waitForRun(id, started.runId);
  expect(provider.cancel).toHaveBeenCalled();
  expect((await store.session(id)).status).toBe("idle");
});

it("never starts an accepted turn that was stopped while its dispatch was pending", async () => {
  const { engine, store, id, provider } = await setup();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reached!: () => void;
  const atGate = new Promise<void>((resolve) => {
    reached = resolve;
  });
  engine.beforeProviderTurn = async () => {
    reached();
    await gate;
  };
  const accepted = await engine.command({
    type: "send",
    commandId: "send",
    sessionId: id,
    text: "go",
  });
  await atGate;
  await engine.command({
    type: "cancel",
    commandId: "stop",
    sessionId: id,
    runId: accepted.runId!,
  });
  release();
  await engine.waitForRun(id, accepted.runId).catch(() => undefined);
  expect(provider.send).not.toHaveBeenCalled();
  const settled = await store.session(id);
  expect(settled.status).toBe("idle");
  expect(JSON.stringify(settled.session.blocks)).toContain("Stopped by you.");
});
