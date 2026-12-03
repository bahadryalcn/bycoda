import { afterEach, expect, it, vi } from "vitest";
import type { HostStore } from "../store";
import { compactSupersededToolUpdates, sameReplay } from "./event-compaction";
import {
  EVENT_COMPACTION_MAX_ATTEMPTS,
  EVENT_COMPACTION_PROGRESS_KEY,
  readEventCompactionProgress,
  releaseFreePages,
  runEventCompaction,
  scheduleEventCompaction,
  VACUUM_SHORT_FREELIST,
  type EventCompactionControl,
} from "./event-compaction-task";
import {
  batch,
  compactionFixture,
  context,
  expectedLog,
  logOf,
  output,
  reopenFixture,
  replay,
  started,
} from "./event-compaction.test-support";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

const superseded = () => [
  batch(started(), output("a"), context(1)),
  batch(output("ab"), context(2)),
  batch(output("abc")),
];
const compacted = () => [batch(started(), context(1)), batch(context(2)), batch(output("abc"))];
const LOGS = { first: superseded(), second: superseded(), third: superseded() };
const IDS = Object.keys(LOGS);

const control = (patch: Partial<EventCompactionControl> = {}): EventCompactionControl => ({
  stopped: () => false,
  newStart: true,
  ...patch,
});

async function expectAll(store: HostStore, rows: () => unknown[], ids = IDS) {
  for (const id of ids) expect(await logOf(store, id)).toEqual(expectedLog(rows()));
}

it("compacts every session, keeps replay and cursors, then marks the database completed", async () => {
  const store = await compactionFixture(LOGS, cleanups);
  const before = await Promise.all(IDS.map((id) => replay(store, id)));
  const run = await runEventCompaction(store, control({ batchRows: 1 }));
  expect(run).toMatchObject({ state: "completed", abandoned: 0 });
  expect(run.stats).toMatchObject({ sessions: 3, compactedSessions: 3, removedEvents: 6 });
  expect(run.stats.longestStepMs).toBeGreaterThan(0);
  await expectAll(store, compacted);
  for (const [index, id] of IDS.entries()) {
    expect(sameReplay(await replay(store, id), before[index])).toBe(true);
    for (let after = 0; after <= 3; after++)
      expect((await store.events(id, after)).snapshot).toBeUndefined();
  }
  expect(await readEventCompactionProgress(store)).toMatchObject({
    run: 1,
    scanned: true,
    retry: {},
    completedAt: expect.any(String),
  });
});

it("never scans a completed database again", async () => {
  const store = await compactionFixture(LOGS, cleanups);
  await runEventCompaction(store, control());
  await store.db
    .prepare("UPDATE events SET payload=? WHERE session_id='first' AND revision=2")
    .run(JSON.stringify(batch(output("ab"), context(2))));
  const again = await runEventCompaction(store, control());
  expect(again).toMatchObject({ state: "alreadyCompleted", stats: { sessions: 0 } });
  expect((await logOf(store, "first"))[1].row).toEqual(batch(output("ab"), context(2)));
});

it("resumes after an interruption between batches and after a restart", async () => {
  const store = await compactionFixture(LOGS, cleanups);
  let batches = 0;
  let stopped = false;
  const interrupted = await runEventCompaction(
    store,
    control({
      stopped: () => stopped,
      batchRows: 1,
      afterBatch: () => {
        if (++batches === 3) stopped = true;
      },
    }),
  );
  expect(interrupted.state).toBe("stopped");
  // The first session finished and moved the cursor; the second is half done.
  expect(await readEventCompactionProgress(store)).toMatchObject({ run: 1, after: "first" });
  const restarted = await reopenFixture(store, cleanups);
  const run = await runEventCompaction(restarted, control());
  expect(run).toMatchObject({ state: "completed", stats: { sessions: 2, removedEvents: 3 } });
  await expectAll(restarted, compacted);
  expect(await readEventCompactionProgress(restarted)).toMatchObject({ run: 2 });
});

it("pauses as soon as a turn starts and resumes when the Host is quiet", async () => {
  const store = await compactionFixture(LOGS, cleanups);
  let busy = false;
  const quiet = async () => !busy;
  const first = await runEventCompaction(
    store,
    control({
      quiet,
      batchRows: 1,
      afterBatch: () => {
        busy = true;
      },
    }),
  );
  expect(first).toMatchObject({ state: "paused", stats: { sessions: 0, removedEvents: 1 } });
  expect((await readEventCompactionProgress(store))?.after).toBeUndefined();
  // A real running turn pauses the next attempt before it touches anything.
  busy = false;
  await store.db.prepare("UPDATE sessions SET status='running' WHERE id='third'").run();
  const blocked = await runEventCompaction(store, control({ newStart: false }));
  expect(blocked).toMatchObject({ state: "paused", stats: { sessions: 0, removedEvents: 0 } });
  await store.db.prepare("UPDATE sessions SET status='idle' WHERE id='third'").run();
  const resumed = await runEventCompaction(store, control({ newStart: false, quiet }));
  expect(resumed).toMatchObject({ state: "completed", stats: { sessions: 3, removedEvents: 5 } });
  await expectAll(store, compacted);
});

it("leaves a session whose write fails for a later start", async () => {
  const store = await compactionFixture(LOGS, cleanups);
  const run = await runEventCompaction(
    store,
    control({
      afterBatch: (id) => {
        if (id === "second") throw new Error("disk I/O error: stored text");
      },
    }),
  );
  expect(run.state).toBe("waiting");
  expect(run.stats.failed).toEqual([{ sessionId: "second", error: "Error" }]);
  expect((await readEventCompactionProgress(store))?.retry).toEqual({
    second: { attempts: 1, run: 1 },
  });
});

it("stops between steps when the Host closes", async () => {
  const store = await compactionFixture(LOGS, cleanups);
  let stopped = false;
  const run = await runEventCompaction(
    store,
    control({
      stopped: () => stopped,
      afterBatch: () => {
        stopped = true;
      },
    }),
  );
  expect(run.state).toBe("stopped");
  expect((await readEventCompactionProgress(store))?.completedAt).toBeUndefined();
});

async function blockSessions(store: HostStore) {
  await store.db.prepare("UPDATE sessions SET shell_running=1 WHERE id='first'").run();
  await store.db
    .prepare("INSERT INTO host_authority_heads VALUES (?, 'second', 1, 'm', 'native-fenced')")
    .run(store.environmentId);
}

it("skips sessions with a running shell or fenced authority and retries them on a later start", async () => {
  const store = await compactionFixture(LOGS, cleanups);
  await blockSessions(store);
  const first = await runEventCompaction(store, control());
  expect(first.state).toBe("waiting");
  expect(first.stats).toMatchObject({ skippedRunning: ["first"], skippedFenced: ["second"] });
  expect((await readEventCompactionProgress(store))?.retry).toEqual({
    first: { attempts: 1, run: 1 },
    second: { attempts: 1, run: 1 },
  });
  await expectAll(store, superseded, ["first", "second"]);
  await expectAll(store, compacted, ["third"]);
  // Not again within the same start.
  const same = await runEventCompaction(store, control({ newStart: false }));
  expect(same).toMatchObject({ state: "waiting", stats: { sessions: 0 } });
  await store.db.prepare("UPDATE sessions SET shell_running=0 WHERE id='first'").run();
  await store.db.prepare("DELETE FROM host_authority_heads").run();
  const later = await runEventCompaction(store, control());
  expect(later).toMatchObject({ state: "completed", stats: { compactedSessions: 2 } });
  await expectAll(store, compacted);
});

it("leaves a session that stays blocked after the bounded number of starts", async () => {
  const store = await compactionFixture(LOGS, cleanups);
  await blockSessions(store);
  const states = [];
  for (let start = 0; start < EVENT_COMPACTION_MAX_ATTEMPTS; start++)
    states.push(await runEventCompaction(store, control()));
  expect(states.map((run) => run.state)).toEqual(["waiting", "waiting", "completed"]);
  expect(states.at(-1)?.abandoned).toBe(2);
  await expectAll(store, superseded, ["first", "second"]);
});

it("starts over from a damaged progress row", async () => {
  const store = await compactionFixture(LOGS, cleanups);
  await store.db
    .prepare("INSERT INTO metadata (key, value) VALUES (?, 'not json')")
    .run(EVENT_COMPACTION_PROGRESS_KEY);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  expect((await runEventCompaction(store, control())).state).toBe("completed");
  expect(warn).toHaveBeenCalledTimes(1);
  warn.mockRestore();
});

async function freePages(store: HostStore) {
  await store.db.exec("PRAGMA auto_vacuum=INCREMENTAL");
  await store.db.exec("VACUUM");
  await store.db.exec("CREATE TABLE filler (value BLOB)");
  await store.db.runMany(
    "INSERT INTO filler VALUES (randomblob(?))",
    Array.from({ length: 1500 }, () => [4000]),
  );
  await store.db.exec("DROP TABLE filler");
  const row = await store.db.prepare("PRAGMA freelist_count").get();
  return Number(row && Object.values(row)[0]);
}

it("returns free pages in bounded steps until the free list is short", async () => {
  const store = await compactionFixture({}, cleanups);
  const free = await freePages(store);
  expect(free).toBeGreaterThan(1000);
  const stats = { longestStepMs: 0, slowSteps: 0, steps: 0 };
  const released = await releaseFreePages(store, stats, async () => false);
  expect(released.done).toBe(true);
  expect(released.steps).toBeGreaterThan(1);
  // No step releases more than the largest step size.
  expect(released.pages / released.steps).toBeLessThanOrEqual(512);
  expect(released.fileAfter).toBeLessThan(released.fileBefore);
  const row = await store.db.prepare("PRAGMA freelist_count").get();
  expect(Number(row && Object.values(row)[0])).toBeLessThanOrEqual(VACUUM_SHORT_FREELIST);
});

it("releases space the manual command left before it completes", async () => {
  const store = await compactionFixture(LOGS, cleanups);
  await compactSupersededToolUpdates(store, { apply: true });
  await freePages(store);
  const run = await runEventCompaction(store, control());
  expect(run).toMatchObject({ state: "completed", stats: { removedEvents: 0 } });
  expect(run.vacuum?.pages).toBeGreaterThan(1000);
});

it("stops releasing pages when a turn starts", async () => {
  const store = await compactionFixture({}, cleanups);
  await freePages(store);
  let checks = 0;
  const released = await releaseFreePages(
    store,
    { longestStepMs: 0, slowSteps: 0, steps: 0 },
    async () => ++checks > 1,
  );
  expect(released).toMatchObject({ done: false, steps: 1 });
});

it("runs in the background once and logs one line", async () => {
  const store = await compactionFixture(LOGS, cleanups);
  const lines: string[] = [];
  const task = scheduleEventCompaction(store, { first: 0, resume: 0 }, (line) => lines.push(line));
  cleanups.push(async () => task.stop());
  await vi.waitFor(() => expect(lines).toHaveLength(1));
  expect(lines[0]).toMatch(/^Host event log compaction completed: sessions=3 .*removedEvents=6 /);
  await expectAll(store, compacted);
});
