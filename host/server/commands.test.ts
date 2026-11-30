import { afterEach, expect, it, vi } from "vitest";
import { cleanups, setup } from "../engine-support/engine.test-support";
import { previewBlock } from "../sessions/transcriptPage";
import { createCommandsRuntime } from "./commands";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

it("lets only a steer sent through the command service run next from the queue", async () => {
  const t = await setup();
  t.provider.steer = vi.fn(async () => {});
  t.provider.steerReady = () => false;
  const runtime = createCommandsRuntime({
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
  const steer = (commandId: string) => ({
    type: "steer" as const,
    commandId,
    sessionId: t.id,
    runId: started.runId!,
    text: commandId,
  });
  await runtime.commandService.dispatch(steer("from-client"), {
    authorized: async () => true,
    principalId: "owner",
  });
  // Delegation, the assistant and Work call the engine directly.
  await t.engine.command(steer("from-delegation"));
  expect((await t.queues.get(t.id)).messages.map((row) => row.id)).toEqual([
    "from-client",
    "from-delegation",
  ]);
  t.turns[0].finish();
  await t.engine.waitForRun(t.id, started.runId);
  // The client's steer runs next from the queue; the other one is gone for good.
  expect((await t.queues.get(t.id)).messages.map((row) => row.id)).toEqual(["from-client"]);
  expect(t.provider.steer).not.toHaveBeenCalled();
});

it("accepts a steer while the Host is writing the one before it, and delivers both in order", async () => {
  const t = await setup();
  const releases: Array<() => void> = [];
  const steered: string[] = [];
  t.provider.steerReady = () => true;
  t.provider.steer = vi.fn(async (input) => {
    steered.push(input.text);
    await new Promise<void>((resolve) => releases.push(resolve));
  });
  const runtime = createCommandsRuntime({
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
  const steer = (commandId: string) =>
    runtime.commandService.dispatch(
      { type: "steer", commandId, sessionId: t.id, runId: started.runId!, text: commandId },
      { authorized: async () => true, principalId: "owner" },
    );
  await steer("one");
  await vi.waitFor(() => expect(releases).toHaveLength(1));
  // The Host holds the queue claim while it writes a steer. That must not turn the next one away.
  expect((await t.queues.get(t.id)).claim?.id).toBe("one");
  await expect(steer("two")).resolves.toMatchObject({ commandId: "two" });
  releases[0]();
  await vi.waitFor(() => expect(releases).toHaveLength(2));
  releases[1]();
  await vi.waitFor(async () => expect((await t.queues.get(t.id)).messages).toEqual([]));
  expect(steered.map((text) => ["one", "two"].find((name) => text.includes(name)))).toEqual([
    "one",
    "two",
  ]);
  // A delivered steer is a short message that was sent whole: nothing is left to load.
  const { session } = await t.store.session(t.id);
  for (const id of ["one", "two"]) {
    const block = session.blocks.find((entry) => entry.id === id)!;
    expect(block).toBeDefined();
    expect(previewBlock(block, 1).remoteContent).toBeUndefined();
  }
  t.turns[0].finish();
  await t.engine.waitForRun(t.id, started.runId);
});
