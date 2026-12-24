import { afterEach, expect, it, vi } from "vitest";
import { cleanups, setup } from "../engine-support/engine.test-support";
import { WorkStorage } from "./storage";
import {
  bindSessionWork,
  markSessionWorkCoverage,
  type RegisteredWorkExecutor,
} from "./session-adapter";

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

it("qualifies coverage only after every background executor is registered and retains its first boundary", async () => {
  const f = await setup();
  const runtime = bindSessionWork(f.store, f.engine);
  await expect(markSessionWorkCoverage(f.store, 10)).rejects.toThrow("coverage executor");
  const executor: RegisteredWorkExecutor = {
    resolve: async () => {
      throw new Error("Not dispatched by this qualification test");
    },
    launch: async () => {
      throw new Error("Not dispatched by this qualification test");
    },
    observe: async () => ({ state: "unknown" }),
    stop: async () => {},
  };
  for (const key of ["assistant-text", "assistant-session", "room-automation"])
    runtime.registerExecutor(key, executor);
  await markSessionWorkCoverage(f.store, 10);
  await markSessionWorkCoverage(f.store, 20);
  const saved = await f.store.db
    .prepare("SELECT value FROM host_settings WHERE key='workCoverageSince'")
    .get();
  expect(Number(saved?.value)).toBe(10);
});

it("serializes shared queue maintenance and prevents dispatch after shutdown", async () => {
  const f = await setup();
  const runtime = bindSessionWork(f.store, f.engine);
  const retirement = Promise.withResolvers<void>();
  const reconcile = vi.spyOn(runtime.work, "reconcile").mockReturnValue(retirement.promise);
  const tick = vi.spyOn(runtime.work, "tick").mockResolvedValue(undefined);
  vi.useFakeTimers();
  try {
    runtime.start();
    await vi.advanceTimersByTimeAsync(3000);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(tick).not.toHaveBeenCalled();
    runtime.stop();
    retirement.resolve();
    await vi.advanceTimersByTimeAsync(3000);
    expect(tick).not.toHaveBeenCalled();
    expect(reconcile).toHaveBeenCalledTimes(1);
  } finally {
    runtime.stop();
    retirement.resolve();
  }
});

it("keeps the scheduler awake when an idle reader ran between submit and commit", async () => {
  const { store } = await setup();
  const storage = new WorkStorage(store, () => 10_000);
  await storage.ready;
  await storage.archiveCompleted();
  await store.transaction(async () => {
    await storage.submit({
      source: { kind: "assistant", id: "thread-1", occurrence: "occ-1" },
      rootWorkId: "room:thread-1",
      payload: { executor: "idle-test" },
    });
    expect(await store.db.outsideScope(() => storage.listPending())).toEqual([]);
  }, "critical");
  expect(storage.needsSchedule).toBe(true);
  expect(await storage.listPending()).toHaveLength(1);
});

it("stops polling SQLite on the 1s timer while the work queue is idle and wakes on submit", async () => {
  const f = await setup();
  let clock = 10_000;
  const runtime = bindSessionWork(f.store, f.engine, undefined, () => clock);
  await runtime.work.ready;
  let launched = 0;
  runtime.registerExecutor("idle-test", {
    resolve: async () => ({
      target: {
        execution: { kind: "room", threadId: "thread-1" },
        model: { harness: "codex", model: "gpt-5", modelSettings: {} },
        runtimeMode: "supervised",
        permissionRevision: "revision:1",
      },
    }),
    launch: async (_work, accept) => {
      launched++;
      const receipt = { sessionId: "s-idle", runId: "r-idle" };
      await accept(receipt);
      return receipt;
    },
    observe: async () => ({
      state: "completed",
      receipt: { sessionId: "s-idle", runId: "r-idle" },
      outcome: { status: "succeeded" },
    }),
    stop: async () => {},
  });
  vi.useFakeTimers();
  try {
    runtime.start();
    // Fake timers cannot flush SQLite worker messages. Wait for the actual pass.
    const pass = runtime as unknown as { advancing?: Promise<void> };
    await pass.advancing;
    const prepare = vi.spyOn(f.store.db, "prepare");
    for (let i = 0; i < 10; i++) {
      clock += 1000;
      await vi.advanceTimersByTimeAsync(1000);
    }
    // The Host also reads its settings on its own schedule; only queue reads are polling.
    expect(prepare.mock.calls.map(([sql]) => sql).filter((sql) => sql.includes("work_"))).toEqual(
      [],
    );

    // Submitting new work wakes the next 1s tick and dispatches without manual intervention.
    await runtime.work.submit({
      source: { kind: "assistant", id: "thread-1", occurrence: "occ-1" },
      rootWorkId: "room:thread-1",
      payload: { executor: "idle-test" },
    });
    clock += 1000;
    await vi.advanceTimersByTimeAsync(1000);
    await pass.advancing;
    expect(launched).toBe(1);
  } finally {
    runtime.stop();
  }
});
