import { afterEach, expect, it, vi } from "vitest";
import {
  assertProviderOperation,
  finishProviderOperation,
} from "../src/integrations/harness/providers/turnWriter";
import type { CompactContextInput } from "../src/integrations/harness/core/types";
import type { RemoteProvider } from "../src/features/connections/model/protocol";
import { cleanups, setup } from "./engine-support/engine.test-support";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A conversation whose last turn left `used` tokens in its context. */
async function grown(harness: RemoteProvider, used: number, settings: Record<string, string>) {
  const t = await setup(harness);
  t.provider.compact = vi.fn(async (input: CompactContextInput) => {
    // Every real adapter ends its operation here; the message must have its own.
    finishProviderOperation(input.operationContext);
  });
  await t.engine.command({
    type: "configure",
    commandId: "settings",
    sessionId: t.id,
    model: `${harness}:test`,
    modelSettings: settings,
    runtimeMode: "supervised",
  });
  const send = (commandId: string) =>
    t.engine.command({ type: "send", commandId, sessionId: t.id, text: commandId });
  const first = await send("first");
  await t.waitForTurnStart();
  t.turns[0].input.onEvent({ type: "session.providerBound", providerSessionId: "thread" });
  t.turns[0].input.onEvent({ type: "context", used, window: 500_000 });
  t.turns[0].finish();
  await t.engine.waitForRun(t.id, first.runId);
  const texts = async () => (await t.store.session(t.id)).session.blocks.map((block) => block.text);
  return { ...t, send, texts };
}

it("compacts a grown Grok conversation before the next message and still sends it", async () => {
  const t = await grown("grok", 260_000, { autoCompactWindow: "250000" });
  const { runId } = await t.send("second");
  await t.waitForTurnStart(2);
  expect(t.provider.compact).toHaveBeenCalledOnce();
  const { input } = t.turns[1];
  expect(input.text).toContain("second");
  expect(() => assertProviderOperation(input.operationContext)).not.toThrow();
  t.turns[1].finish();
  await t.engine.waitForRun(t.id, runId);
  expect((await t.store.session(t.id)).session.context).toBeUndefined();
  expect(await t.texts()).toContain("Compacted context");
});

it.each([
  ["below the window", "grok", 240_000, { autoCompactWindow: "250000" }],
  ["at the provider default", "grok", 400_000, {}],
  [
    "with auto-compact off",
    "opencode",
    400_000,
    { autoCompact: "off", autoCompactWindow: "250000" },
  ],
  [
    "for a provider that applies the window itself",
    "codex",
    400_000,
    { autoCompactWindow: "250000" },
  ],
] as const)("does not compact %s", async (_name, harness, used, settings) => {
  const t = await grown(harness, used, { ...settings });
  const { runId } = await t.send("second");
  await t.waitForTurnStart(2);
  expect(t.provider.compact).not.toHaveBeenCalled();
  t.turns[1].finish();
  await t.engine.waitForRun(t.id, runId);
});

it("sends the message when compaction fails, and does not retry on every message", async () => {
  const t = await grown("grok", 260_000, { autoCompactWindow: "250000" });
  t.provider.compact = vi.fn(async () => {
    throw new Error("quota");
  });
  for (const [index, name] of ["second", "third"].entries()) {
    const { runId } = await t.send(name);
    await t.waitForTurnStart(index + 2);
    t.turns[index + 1].finish();
    await t.engine.waitForRun(t.id, runId);
  }
  expect(t.provider.compact).toHaveBeenCalledOnce();
  const texts = await t.texts();
  expect(texts).toContain("Could not compact context: quota");
  expect(texts).not.toContain("Compacting context…");
  expect((await t.store.session(t.id)).status).toBe("idle");
});

it("stops the compaction and holds the message back when the owner stops the run", async () => {
  const t = await grown("grok", 260_000, { autoCompactWindow: "250000" });
  let release!: () => void;
  let started!: () => void;
  const compacting = new Promise<void>((resolve) => (started = resolve));
  let operation: unknown;
  t.provider.compact = vi.fn((input: CompactContextInput) => {
    operation = input.operationContext?.operation;
    started();
    return new Promise<void>((resolve) => (release = resolve));
  });
  t.provider.cancel = vi.fn(async () => release());
  const { runId } = await t.send("second");
  await compacting;
  await t.engine.command({ type: "cancel", commandId: "stop", sessionId: t.id, runId });
  await t.engine.waitForRun(t.id, runId);
  expect(vi.mocked(t.provider.cancel).mock.calls[0][1]?.operation).toBe(operation);
  expect(t.turns).toHaveLength(1);
  expect((await t.store.session(t.id)).status).toBe("idle");
});
