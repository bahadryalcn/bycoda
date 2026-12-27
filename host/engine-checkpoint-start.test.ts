import { afterEach, expect, it, vi } from "vitest";
import type { SendTurnInput } from "../src/integrations/harness/core/types";
import { cleanups, setup } from "./engine-support/engine.test-support";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** An engine whose checkpoint waits for `release`, and a provider that waits for the checkpoint. */
async function held(checkpoint: "completes" | "fails" = "completes") {
  const t = await setup();
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const begin = t.engine.checkpoints.beginFilesTurn.bind(t.engine.checkpoints);
  vi.spyOn(t.engine.checkpoints, "beginFilesTurn").mockImplementation(async (...args) => {
    await hold;
    if (checkpoint === "fails") throw new Error("disk full");
    return begin(...args);
  });
  const steps: string[] = [];
  const open = new Set<string>();
  t.provider.awaitsBeforePrompt = true;
  t.provider.send = vi.fn(async (input: SendTurnInput) => {
    open.add(input.sessionId);
    steps.push("process");
    await input.beforePrompt?.();
    steps.push("prompt");
  });
  t.provider.stop = vi.fn(async (id: string) => {
    open.delete(id);
  });
  t.provider.retireOriginal = t.provider.stop;
  const send = () =>
    t.engine.command({ type: "send", commandId: "send", sessionId: t.id, text: "hello" });
  return { ...t, send, steps, open, release };
}

it("starts the provider while the checkpoint runs and sends the prompt only after it", async () => {
  const t = await held();
  const { runId } = await t.send();
  await vi.waitFor(() => expect(t.steps).toEqual(["process"]));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(t.steps).toEqual(["process"]);
  t.release();
  await t.engine.waitForRun(t.id, runId);
  expect(t.steps).toEqual(["process", "prompt"]);
});

it("closes the process and never sends the prompt when stopped during the checkpoint", async () => {
  const t = await held();
  const { runId } = await t.send();
  await vi.waitFor(() => expect(t.steps).toEqual(["process"]));
  await t.engine.command({ type: "cancel", commandId: "stop", sessionId: t.id, runId });
  t.release();
  await t.engine.waitForRun(t.id, runId).catch(() => undefined);
  expect(t.steps).toEqual(["process"]);
  expect(t.open.size).toBe(0);
});

it("asks again whether the turn may go out once the checkpoint is done", async () => {
  const t = await held();
  let refuse = false;
  t.engine.beforeProviderTurn = async () => {
    if (refuse) throw new Error("The budget is used up");
  };
  const { runId } = await t.send();
  await vi.waitFor(() => expect(t.steps).toEqual(["process"]));
  refuse = true;
  t.release();
  await t.engine.waitForRun(t.id, runId).catch(() => undefined);
  expect(t.steps).toEqual(["process"]);
  expect(t.open.size).toBe(0);
});

it("lets a crew start only after the checkpoint", async () => {
  const t = await held();
  const order: string[] = [];
  t.engine.messageReferences = {
    notes: async () => "",
    noteImages: async () => ({ files: [], note: "" }),
    files: async () => "",
    servers: async () => "",
    workItems: async () => "",
    crews: async (_message, chat) => {
      order.push("asked");
      await chat.beforeWork?.();
      order.push("crew");
      return "";
    },
  };
  const { runId } = await t.engine.command(
    { type: "send", commandId: "send", sessionId: t.id, text: "@reviewer check this" },
    undefined,
    { ownerClient: true },
  );
  await vi.waitFor(() => expect(order).toEqual(["asked"]));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(order).toEqual(["asked"]);
  t.release();
  await t.engine.waitForRun(t.id, runId);
  expect(order).toEqual(["asked", "crew"]);
});

it("starts a thread with an active goal after the checkpoint, as it may go on by itself", async () => {
  const t = await held();
  const saved = await t.store.session(t.id);
  await t.store.save(
    {
      ...saved,
      revision: saved.revision + 1,
      session: {
        ...saved.session,
        providerGoal: {
          provider: "codex",
          providerSessionId: "thread",
          objective: "Ship",
          status: "active",
        },
      },
    },
    { type: "fixture" },
  );
  const { runId } = await t.send();
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(t.steps).toEqual([]);
  t.release();
  await t.engine.waitForRun(t.id, runId);
  expect(t.steps).toEqual(["process", "prompt"]);
});

it("still sends the message when the checkpoint fails", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const t = await held("fails");
  const { runId } = await t.send();
  t.release();
  await t.engine.waitForRun(t.id, runId);
  expect(t.steps).toEqual(["process", "prompt"]);
});

it("waits for the checkpoint before a provider that does not wait for it itself", async () => {
  const t = await held();
  t.provider.awaitsBeforePrompt = undefined;
  const { runId } = await t.send();
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(t.steps).toEqual([]);
  t.release();
  await t.engine.waitForRun(t.id, runId);
  expect(t.steps).toEqual(["process", "prompt"]);
});
