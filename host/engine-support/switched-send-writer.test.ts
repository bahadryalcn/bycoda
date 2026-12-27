import { afterEach, expect, it, vi } from "vitest";
import { cleanups, setup } from "./engine.test-support";

vi.mock("../../src/integrations/harness/core/conversationToolsBridge", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../src/integrations/harness/core/conversationToolsBridge")
  >()),
  conversationToolsBridge: vi.fn(async () => ({ command: "bycoda", args: [] })),
}));

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

// The model catalog starts provider CLIs. Read inside the message's transaction, it once held the
// writer for 29 seconds, and every list and conversation of the Host waited behind it.
it("accepts the first message after a provider switch without waiting for the model catalog", async () => {
  const { engine, store, turns, id, waitForTurnStart } = await setup("claude");
  const value = await store.session(id);
  await store.save(
    {
      ...value,
      revision: value.revision + 1,
      session: {
        ...value.session,
        blocks: [
          { id: "earlier", role: "user", text: "Repair the model picker" },
          { id: "reply", role: "assistant", text: "Found the unfiltered host catalog" },
        ],
      },
    },
    { type: "session.test" },
  );
  await engine.command({
    type: "configure",
    commandId: "switch",
    sessionId: id,
    harness: "codex",
    model: "codex:test",
    modelSettings: { crossSubagents: "auto" },
    runtimeMode: "supervised",
  });
  const catalog = Promise.withResolvers<void>();
  engine.runtimeToolCapabilities = vi.fn(async () => {
    await catalog.promise;
    return { subagents: true };
  });
  const sent = engine.command({
    type: "send",
    commandId: "next",
    sessionId: id,
    text: "Continue the fix",
  });
  const held = new Promise<"held">((resolve) => setTimeout(() => resolve("held"), 2_000));
  try {
    expect(await Promise.race([sent.then(() => "accepted" as const), held])).toBe("accepted");
    expect(await Promise.race([store.db.scope(async () => "free" as const), held])).toBe("free");
  } finally {
    catalog.resolve();
    await sent.catch(() => {});
  }
  await waitForTurnStart();
  // The turn itself still gets the real answer.
  expect(engine.runtimeToolCapabilities).toHaveBeenCalled();
  expect(turns[0].input.text).toContain("Repair the model picker");
  turns[0].finish();
});
