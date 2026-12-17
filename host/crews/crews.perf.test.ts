import { forEachAsync } from "../async-collections";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostStore } from "../store";
import { HostCrews } from "./crews";
import type { HostTasks } from "../tasks/tasks";
import type { HostEngine } from "../engine";
// An idle host (no crew runs) must not spend CPU on the crew tick.
const stores: HostStore[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await forEachAsync(stores.splice(0), async (store) => await store.close());
});
async function setup() {
  const store = new HostStore(":memory:");
  stores.push(store);
  await store.addProject("/crew-idle", "Idle");
  const tasks = { list: () => [], tick: vi.fn() };
  const engine = { command: vi.fn(), updateSession: vi.fn() };
  const crews = new HostCrews(
    store,
    engine as unknown as HostEngine,
    tasks as unknown as HostTasks,
    async () => ({ models: { codex: [], claude: [] }, errors: {} }),
    () => 1000,
  );
  return { store, crews, engine };
}
describe("host crews idle tick (perf)", () => {
  it("drains a held tick on close and admits no later work", async () => {
    const { crews, engine } = await setup();
    const entered = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const read = vi.spyOn(crews as any, "readActiveRuns").mockImplementation(async () => {
      entered.resolve();
      await released.promise;
      return [];
    });
    const ticking = crews.tick();
    await entered.promise;
    let closed = false;
    const closing = crews.close().then(() => {
      closed = true;
    });
    await Promise.resolve();
    expect(closed).toBe(false);
    released.resolve();
    await Promise.all([ticking, closing]);
    await crews.tick();
    await expect(crews.call("crews.list", {}, "unused")).rejects.toThrow("closing");
    expect(read).toHaveBeenCalledOnce();
    expect(engine.command).not.toHaveBeenCalled();
  });
  // Idle polling still checks authoritative projection so another writer can activate a run.
  it("rechecks crew state without parsing unchanged idle history", async () => {
    const { store, crews, engine } = await setup();
    // Whatever the first tick needs to learn that nothing is running.
    await crews.tick();
    const prepare = vi.spyOn(store.db, "prepare");
    for (let i = 0; i < 5; i++) await crews.tick();
    expect(prepare).toHaveBeenCalledTimes(10);
    expect(
      prepare.mock.calls.every(
        ([sql]) => sql.includes("FROM crew_runs_v2") || sql.includes("FROM metadata WHERE key=?"),
      ),
    ).toBe(true);
    expect(engine.command).not.toHaveBeenCalled();
  });
  it("still ticks cleanly with no runs and sends nothing", async () => {
    const { crews, engine } = await setup();
    await expect(crews.tick()).resolves.toBeUndefined();
    expect(engine.command).not.toHaveBeenCalled();
  });
  it("stops background 1.5s SQLite polling when idle and wakes on crew_runs_v2 mutation", async () => {
    const { store, crews } = await setup();
    await crews.ready;
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const prepare = vi.spyOn(store.db, "prepare");
      crews.start();
      // First interval discovers there are no active runs.
      vi.advanceTimersByTime(1500);
      await vi.waitFor(() => {
        expect(prepare.mock.calls.some(([sql]) => String(sql).includes("FROM crew_runs_v2"))).toBe(
          true,
        );
      });
      await crews.tick();
      prepare.mockClear();

      // 10 subsequent 1.5s intervals perform zero SQLite reads while idle.
      vi.advanceTimersByTime(15_000);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(prepare).not.toHaveBeenCalled();

      // Any mutation to crew_runs_v2 wakes the next background interval.
      await store.transaction(async () => {
        await store.db
          .prepare(
            "INSERT INTO crew_runs_v2(ordinal,run_id,project_id,created_at,status,coordinator_session_id,payload) VALUES(0,'run-1','p',1,'paused',NULL,?)",
          )
          .run(JSON.stringify({ id: "run-1", projectId: "p", createdAt: 1, status: "paused" }));
      });
      prepare.mockClear();
      vi.advanceTimersByTime(1500);
      await vi.waitFor(() => {
        expect(prepare.mock.calls.some(([sql]) => String(sql).includes("FROM crew_runs_v2"))).toBe(
          true,
        );
      });
      // After observing no active runs again, subsequent intervals return to zero reads.
      await crews.tick();
      prepare.mockClear();
      vi.advanceTimersByTime(6000);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(prepare).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      await crews.close();
    }
  });
});
