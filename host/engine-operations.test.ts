import { afterEach, expect, it } from "vitest";
import { EngineOperations } from "./engine-operations";
import { cleanups, setup } from "./engine-support/engine.test-support";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

it("waits for a busy session outside the global database writer", async () => {
  const { engine, store, id } = await setup("codex");
  const operations = (engine as unknown as { operations: EngineOperations }).operations;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const holding = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const predecessor = operations.run(id, async () => {
    entered();
    await held;
  });
  await holding;
  const command = engine.command({
    type: "configure",
    commandId: "configure-behind-busy-session",
    sessionId: id,
    harness: "codex",
    model: "codex:test",
    modelSettings: {},
    runtimeMode: "supervised",
  });
  // Let the command reach its same-session wait before an unrelated writer queues.
  await new Promise((resolve) => setTimeout(resolve, 50));
  const unrelated = store.db.scope(async () => "written");
  const outcome = await Promise.race([
    unrelated,
    new Promise((resolve) => setTimeout(resolve, 1_000, "blocked")),
  ]);
  release();
  await predecessor;
  expect(outcome).toBe("written");
  expect((await command).sessionId).toBe(id);
  // Same-session order still holds: the command applied after its predecessor.
  expect((await store.session(id)).session.runtimeMode).toBe("supervised");
});

it("reports whether a key would run now, including a reentrant owner", async () => {
  const operations = new EngineOperations();
  expect(operations.idle("a")).toBe(true);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const running = operations.run("a", async () => {
    expect(operations.idle("a")).toBe(true);
    await held;
  });
  expect(operations.idle("a")).toBe(false);
  expect(operations.idle("b")).toBe(true);
  release();
  await running;
  await operations.drain("a");
  expect(operations.idle("a")).toBe(true);
});

it("orders accepted events and settlement while an unrelated session progresses", async () => {
  const operations = new EngineOperations();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const seen: string[] = [];
  const event = operations.enqueue("a", async () => {
    seen.push("event-start");
    await held;
    seen.push("event-committed");
  });
  const settled = operations.enqueue("a", () => {
    seen.push("settled");
  });
  await operations.run("b", () => {
    seen.push("other-session");
  });
  expect(seen).toEqual(["event-start", "other-session"]);
  release();
  await Promise.all([event, settled]);
  expect(seen).toEqual(["event-start", "other-session", "event-committed", "settled"]);
});

it("allows awaited nested operations and retires inherited owners before later callbacks", async () => {
  const operations = new EngineOperations();
  let later!: () => Promise<string>;
  await operations.run("a", async () => {
    expect(await operations.run("a", () => "nested")).toBe("nested");
    later = () => operations.run("a", () => "later");
  });
  expect(await later()).toBe("later");
  await expect(
    operations.run("a", () => {
      throw new Error("failed");
    }),
  ).rejects.toThrow("failed");
  expect(await operations.run("a", () => "after failure")).toBe("after failure");
  await operations.drain();
});
