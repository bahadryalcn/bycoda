import { afterEach, expect, it, vi } from "vitest";
import { copyFileSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HarnessEvent } from "../../src/integrations/harness/core/types";
import { cleanups as engineCleanups, setup } from "../engine-support/engine.test-support";
import { HostEngine } from "../engine";
import { HostStore } from "../store";
import { compactSessionEvents, emptyCompactionStats, sameReplay } from "./event-compaction";
import {
  EVENT_COMPACTION_PROGRESS_KEY,
  hostQuietForCompaction,
  readEventCompactionProgress,
  runEventCompaction,
} from "./event-compaction-task";
import {
  batch,
  compactionFixture,
  logOf,
  output,
  replay,
  started,
} from "./event-compaction.test-support";
import { RECOVERY_REVISION_GAP } from "./session-revision";

// Live tool output moves a session's revision without an event row, so a log the current
// engine writes has revision gaps wherever a command printed. The compaction segments by those
// gaps, replays the log, and waits for unwritten session state; crash recovery jumps a revision
// far past the event cap. These tests run the compaction against what that engine writes.

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const cleanup of engineCleanups.splice(0).reverse()) await cleanup();
});

const chunk = (detail: string): HarnessEvent => ({
  type: "tool.updated",
  callId: "cmd",
  kind: "execute",
  detail,
  status: "in_progress",
});

type Fixture = Awaited<ReturnType<typeof setup>>;

/** Starts a command and streams `lines` output chunks, with another call started midway. */
async function streamCommand(fixture: Fixture, lines: number) {
  const { engine, id, store, turns, waitForTurnStart } = fixture;
  const receipt = await engine.command({
    type: "send",
    commandId: "run",
    sessionId: id,
    text: "Run the tests",
  });
  await waitForTurnStart();
  const emit = turns[0].input.onEvent;
  emit({
    type: "tool.started",
    callId: "cmd",
    title: "pnpm test",
    kind: "execute",
    status: "in_progress",
  });
  let text = "";
  for (let index = 0; index < lines; index++) {
    text += `${index ? "\n" : ""}line ${index}`;
    emit(chunk(text));
    // Let flush windows pass, so live output takes revisions of its own between written events.
    if (index % 10 === 9) await new Promise((resolve) => setTimeout(resolve, 150));
    if (index === Math.floor(lines / 2))
      emit({ type: "tool.started", callId: "other", title: "Read", kind: "read" });
  }
  await vi.waitFor(async () =>
    expect(
      (await store.session(id)).session.blocks.find((block) => block.tool?.callId === "cmd")?.tool
        ?.detail,
    ).toBe(text),
  );
  return { receipt, emit, text };
}

const gaps = (log: { revision: number }[]) =>
  log.filter((row, index) => index && row.revision !== log[index - 1].revision + 1).length;

it("waits for live output state, then leaves an engine-written log replay-equal", async () => {
  const fixture = await setup();
  const { engine, store, id, turns } = fixture;
  const { receipt, emit, text } = await streamCommand(fixture, 40);
  // Live output is unwritten session state: the session counts as running and the Host as busy.
  expect(store.pendingSessionValues().some((value) => value.session.id === id)).toBe(true);
  expect(await hostQuietForCompaction(store)).toBe(false);
  const stats = emptyCompactionStats();
  expect(await compactSessionEvents(store, id, stats, { apply: true })).toBe("running");

  emit({ ...chunk(`${text}\ndone`), status: "completed" });
  emit({ type: "tool.updated", callId: "other", detail: "read", status: "completed" });
  turns[0].finish();
  await engine.waitForRun(id, receipt.runId);
  await store.flushAll();
  expect(store.pendingSessionValues()).toHaveLength(0);
  expect(await hostQuietForCompaction(store)).toBe(true);

  const before = await logOf(store, id);
  // The engine left revisions without event rows where the command printed.
  expect(gaps(before)).toBeGreaterThan(0);
  const replayed = await replay(store, id);
  const session = await store.session(id);
  const run = await runEventCompaction(store, { stopped: () => false, newStart: true });
  expect(run.state).toBe("completed");
  expect(run.stats.failed).toEqual([]);
  expect(run.stats.failedCheck).toEqual([]);
  expect(sameReplay(await replay(store, id), replayed)).toBe(true);
  // Every revision that has a row keeps it, and the stored state is untouched.
  expect((await logOf(store, id)).map((row) => row.revision)).toEqual(
    before.map((row) => row.revision),
  );
  expect((await store.session(id)).revision).toBe(session.revision);
  expect(
    (await store.session(id)).session.blocks.find((block) => block.tool?.callId === "cmd")?.tool,
  ).toMatchObject({ detail: `${text}\ndone`, status: "completed" });
});

it("never removes an update whose successor lies across a revision gap", async () => {
  // Rows 1-3 as an older Host wrote them; rows 7-8 after live output took revisions 4-6.
  const rows = [
    batch(started(), output("a")),
    batch(output("ab")),
    batch(output("abc")),
    batch(output("abcdef")),
    batch(output("abcdefg")),
  ];
  const revisions = [1, 2, 3, 7, 8];
  const store = await compactionFixture({}, cleanups);
  const project = (await store.projects())[0];
  await store.db
    .prepare(
      "INSERT INTO sessions (id, project_id, snapshot, revision, updated_at, status) VALUES (?, ?, ?, ?, 1, 'idle')",
    )
    .run(
      "gap",
      project.id,
      JSON.stringify({
        projectId: project.id,
        revision: 8,
        status: "idle",
        updatedAt: 1,
        session: {
          id: "gap",
          harness: "claude",
          model: "",
          modelSettings: {},
          runtimeMode: "full-access",
          title: "",
          cwd: "~",
          blocks: [],
        },
      }),
      8,
    );
  await store.db.runMany(
    "INSERT INTO events VALUES (?, ?, ?)",
    rows.map((row, index) => ["gap", revisions[index], JSON.stringify(row)]),
  );
  const replayed = await replay(store, "gap");
  const stats = emptyCompactionStats();
  expect(await compactSessionEvents(store, "gap", stats, { apply: true })).toBe("compacted");
  // Within each contiguous run the superseded output goes; the last update before the gap stays.
  expect((await logOf(store, "gap")).map(({ revision, row }) => [revision, row])).toEqual([
    [1, batch(started())],
    [2, batch()],
    [3, batch(output("abc"))],
    [7, batch()],
    [8, batch(output("abcdefg"))],
  ]);
  expect(stats.kept.boundary?.count).toBe(1);
  expect(sameReplay(await replay(store, "gap"), replayed)).toBe(true);
});

it("finishes a run whose cursor and retries name a session that crash recovery emptied", async () => {
  const fixture = await setup();
  const { store, id, provider, directory } = fixture;
  await streamCommand(fixture, 20);
  await store.flushAll();
  const stored = Number(
    (
      await store.db.scope(() =>
        store.db.prepare("SELECT revision FROM session_state WHERE id=?").get(id),
      )
    )?.revision,
  );
  // The crash image, taken while the command printed.
  const crashed = mkdtempSync(join(tmpdir(), "bycoda-compaction-crash-"));
  cleanups.push(async () => rmSync(crashed, { recursive: true, force: true }));
  for (const name of readdirSync(directory))
    if (name.startsWith("host.db") && statSync(join(directory, name)).isFile())
      copyFileSync(join(directory, name), join(crashed, name));
  const reopened = new HostStore(join(crashed, "host.db"));
  await reopened.ready;
  // An earlier start skipped the running session and stopped with the cursor on it.
  await reopened.db
    .prepare("INSERT OR REPLACE INTO metadata (key, value) VALUES (?, ?)")
    .run(
      EVENT_COMPACTION_PROGRESS_KEY,
      JSON.stringify({ run: 1, after: id, retry: { [id]: { attempts: 1, run: 1 } } }),
    );
  const before = await logOf(reopened, id);
  expect(before.length).toBeGreaterThan(1);
  const restarted = new HostEngine(reopened, { codex: provider });
  cleanups.push(async () => {
    await restarted.close();
    await reopened.close();
  });
  await restarted.ready;
  await reopened.flushAll();
  const recovered = await reopened.session(id);
  expect(recovered.status).toBe("interrupted");
  expect(recovered.revision).toBe(stored + RECOVERY_REVISION_GAP);
  // The jump is wider than the event cap: only the recovery's own row is left.
  expect((await logOf(reopened, id)).map((row) => row.revision)).toEqual([recovered.revision]);

  const run = await runEventCompaction(reopened, { stopped: () => false, newStart: true });
  expect(run.state).toBe("completed");
  expect(run.abandoned).toBe(0);
  expect(run.stats.failed).toEqual([]);
  const progress = await readEventCompactionProgress(reopened);
  expect(progress?.retry).toEqual({});
  expect(progress?.completedAt).toBeDefined();
  expect((await logOf(reopened, id)).map((row) => row.revision)).toEqual([recovered.revision]);
  expect((await reopened.session(id)).revision).toBe(recovered.revision);
  // Event replay from a pre-crash cursor answers a snapshot, not rows across the jump.
  const replayFrom = await reopened.events(id, stored);
  expect(replayFrom.events).toBeUndefined();
});
