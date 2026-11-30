import { afterEach, expect, it, vi } from "vitest";
import { cleanups, setup } from "../engine-support/engine.test-support";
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
