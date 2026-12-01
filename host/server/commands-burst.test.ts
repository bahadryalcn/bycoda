import { afterEach, expect, it, vi } from "vitest";
import { cleanups, setup } from "../engine-support/engine.test-support";
import { createCommandsRuntime } from "./commands";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const context = { authorized: async () => true, principalId: "owner" };
const message = (id: string) => ({ id, text: id, attachments: [] });

/** A running turn whose provider takes each steer only when the test releases it (a slow Host). */
async function slowTurn() {
  const t = await setup();
  const releases: Array<() => void> = [];
  const steered: string[] = [];
  t.provider.steerReady = () => true;
  t.provider.steer = vi.fn(async (input) => {
    steered.push(input.text);
    await new Promise<void>((resolve) => releases.push(resolve));
  });
  const { commandService } = createCommandsRuntime({
    engine: t.engine,
    readSessionView: (id: string) => t.store.session(id),
    featureMeta: async (id: string) => ({ session: (await t.store.session(id)).session }),
    touchSessionWorkspace: async () => {},
    questionBinding: async () => undefined,
    attachmentOwnership: {},
    sessionQueues: t.queues,
    queueDrainer: { kick: () => {} },
    crews: { ownerDirective: async () => {} },
  } as never);
  const started = await t.engine.command({
    type: "send",
    commandId: "start",
    sessionId: t.id,
    text: "first",
  });
  await t.waitForTurnStart();
  t.turns[0].input.onAccepted?.();
  const steer = (commandId: string, queued?: { id: string; revision: number }) =>
    commandService.dispatch(
      {
        type: "steer",
        commandId,
        sessionId: t.id,
        runId: started.runId!,
        text: queued?.id ?? commandId,
        ...(queued ? { queued: { ...queued, clientId: "desktop:shop", leaseAware: true } } : {}),
      },
      context,
    );
  const enqueue = async (...ids: string[]) => {
    const before = await t.queues.get(t.id);
    return t.queues.change(t.id, before, {
      ...before,
      status: "active",
      messages: [...before.messages, ...ids.map(message)],
    });
  };
  const finish = async () => {
    t.turns[0].finish();
    await t.engine.waitForRun(t.id, started.runId);
  };
  return { ...t, commandService, releases, steered, steer, enqueue, finish };
}

it("takes typed steers and a queued row's steer during a slow delivery, each exactly once", async () => {
  const t = await slowTurn();
  await t.steer("typed-one");
  await vi.waitFor(() => expect(t.releases).toHaveLength(1));
  // What the app knows of the queue when the owner presses Steer on a row.
  const seen = await t.enqueue("row-steered", "row-waiting");
  expect(seen.claim?.id).toBe("typed-one");
  // The queue moves on before that press arrives: another typed steer adds its own row.
  const accepted = await t.steer("typed-two");
  await expect(
    t.steer("press", { id: "row-steered", revision: seen.revision }),
  ).resolves.toMatchObject({ commandId: "press" });
  // Both replies were lost: the same requests again give the same receipts and no second row.
  await expect(t.steer("typed-two")).resolves.toEqual(accepted);
  await t.steer("press", { id: "row-steered", revision: seen.revision });
  expect((await t.queues.get(t.id)).messages.map((row) => row.id)).toEqual([
    "typed-one",
    "row-steered",
    "row-waiting",
    "typed-two",
  ]);
  for (let index = 0; index < 3; index++) {
    await vi.waitFor(() => expect(t.releases).toHaveLength(index + 1));
    t.releases[index]();
  }
  await vi.waitFor(async () =>
    expect((await t.queues.get(t.id)).messages.map((row) => row.id)).toEqual(["row-waiting"]),
  );
  expect(t.steered).toEqual(["typed-one", "row-steered", "typed-two"]);
  // A late copy of a delivered steer is not sent again either.
  await t.steer("press", { id: "row-steered", revision: seen.revision });
  expect(t.steered).toHaveLength(3);
  await t.finish();
  const after = await t.queues.get(t.id);
  expect(after.claim).toBeUndefined();
  expect(after).toMatchObject({ status: "active", messages: [{ id: "row-waiting" }] });
});

it("says a send during a running turn was not sent, so the app never holds it as unconfirmed", async () => {
  const t = await slowTurn();
  // A plain error becomes an unknown outcome on the wire, which the app may never send again.
  await expect(
    t.commandService.dispatch(
      { type: "send", commandId: "typed-send", sessionId: t.id, text: "Check the shop totals" },
      context,
    ),
  ).rejects.toMatchObject({
    name: "HostDomainRefusalError",
    code: "COMMAND_BUSY",
    delivery: "not-sent",
    message: "This session is already running",
  });
  await t.finish();
  // The refused message can be sent once the turn is over, under a new id.
  await expect(
    t.commandService.dispatch(
      { type: "send", commandId: "typed-again", sessionId: t.id, text: "Check the shop totals" },
      context,
    ),
  ).resolves.toMatchObject({ commandId: "typed-again" });
  await t.waitForTurnStart(2);
  expect(t.provider.send).toHaveBeenCalledTimes(2);
  t.turns[1].finish();
});

it("still refuses a steer of a changed row, or while a client sends another row", async () => {
  const t = await slowTurn();
  const seen = await t.enqueue("row-a", "row-b");
  const edited = await t.queues.change(t.id, seen, {
    ...seen,
    messages: seen.messages.map((row) => (row.id === "row-a" ? { ...row, text: "edited" } : row)),
  });
  await expect(t.steer("stale", { id: "row-a", revision: seen.revision })).rejects.toMatchObject({
    code: "QUEUE_ROW_CHANGED",
    delivery: "not-sent",
  });
  const claimed = await t.queues.claim(t.id, "row-a", "desktop:other", edited.revision, true);
  await expect(t.steer("held", { id: "row-b", revision: claimed.revision })).rejects.toMatchObject({
    code: "LEASE_HELD",
    delivery: "not-sent",
  });
  // Nothing refused was lost, marked to steer or written.
  const after = await t.queues.get(t.id);
  expect(after.messages.map((row) => row.text)).toEqual(["edited", "row-b"]);
  expect(after.steerWhenReady).toBeUndefined();
  expect(t.steered).toEqual([]);
  await t.queues.finish(t.id, claimed.claim!.token, false);
  await t.finish();
});
