import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { applyHarnessEvent } from "../../src/integrations/harness/core/apply";
import type { HarnessEvent } from "../../src/integrations/harness/core/types";
import { HostStore } from "../store";
import { compactSupersededToolUpdates, emptyReplaySession, sameReplay } from "./event-compaction";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

const output = (detail: string, patch: Record<string, unknown> = {}) =>
  ({ type: "tool.updated", callId: "cmd", detail, ...patch }) as HarnessEvent;
const started: HarnessEvent = {
  type: "tool.started",
  callId: "cmd",
  title: "pnpm test",
  kind: "execute",
};
const delta = (text: string): HarnessEvent => ({ type: "message.delta", text });
const approval = {
  type: "approval.requested",
  requestId: 1,
  title: "Run",
  options: [],
} as unknown as HarnessEvent;
const batch = (...events: HarnessEvent[]) => ({ type: "events", events });

/** Payload rows by revision, starting at 1. */
const LOGS: Record<string, unknown[]> = {
  mixed: [
    batch(started, output("a")),
    batch(output("ab")),
    batch(output("abc"), output("abcd")),
    batch(delta("thinking"), output("abcde"), approval),
    batch(output("abcdef"), output("other", { callId: "second" }), output("abcdefg")),
    batch(output("abcdefgh")),
    { type: "settled" },
    batch(output("after boundary")),
    batch(output("done", { status: "completed" })),
  ],
  running: [batch(started, output("a"), output("ab"), output("abc"))],
  edges: [
    // An update without readable output does not replace the one before it.
    batch(started, output("kept"), output("")),
    batch(output("x", { fileChanges: [] }), output("y")),
  ],
};
/** What each session must still hold: only superseded updates are gone. */
const EXPECTED: Record<string, unknown[]> = {
  mixed: [
    batch(started),
    batch(),
    batch(output("abcd")),
    batch(delta("thinking"), output("abcde"), approval),
    batch(output("abcdef"), output("other", { callId: "second" })),
    batch(output("abcdefgh")),
    { type: "settled" },
    batch(output("after boundary")),
    batch(output("done", { status: "completed" })),
  ],
  running: LOGS.running,
  edges: LOGS.edges,
};

async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-event-compaction-"));
  const store = new HostStore(join(directory, "host.db"));
  await store.ready;
  cleanups.push(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const project = await store.addProject(directory, "fixture");
  for (const [id, rows] of Object.entries(LOGS)) {
    const status = id === "running" ? "running" : "idle";
    await store.db
      .prepare(
        "INSERT INTO sessions (id, project_id, snapshot, revision, updated_at, status) VALUES (?, ?, ?, ?, 1, ?)",
      )
      .run(
        id,
        project.id,
        JSON.stringify({
          projectId: project.id,
          revision: rows.length,
          status,
          updatedAt: 1,
          session: { ...emptyReplaySession(), id },
        }),
        rows.length,
        status,
      );
    await store.db.runMany(
      "INSERT INTO events VALUES (?, ?, ?)",
      rows.map((row, index) => [id, index + 1, JSON.stringify(row)]),
    );
  }
  return store;
}

const logOf = async (store: HostStore, id: string) =>
  (
    await store.db
      .prepare("SELECT revision, payload FROM events WHERE session_id=? ORDER BY revision")
      .all(id)
  ).map((row) => ({ revision: Number(row.revision), row: JSON.parse(String(row.payload)) }));
const expectedLog = (rows: unknown[]) =>
  rows.map((row, index) => ({ revision: index + 1, row: JSON.parse(JSON.stringify(row)) }));
const replay = async (store: HostStore, id: string) =>
  (await logOf(store, id))
    .flatMap(({ row }) => (row.type === "events" ? (row.events as HarnessEvent[]) : []))
    .reduce((session, event) => applyHarnessEvent(session, event), emptyReplaySession());
const replayAll = async (store: HostStore) =>
  Promise.all(Object.keys(LOGS).map((id) => replay(store, id)));

async function expectCompacted(store: HostStore) {
  for (const id of Object.keys(LOGS))
    expect(await logOf(store, id)).toEqual(expectedLog(EXPECTED[id]));
}

it("reports without writing unless applied", async () => {
  const store = await fixture();
  const report = await compactSupersededToolUpdates(store);
  expect(report).toMatchObject({ applied: false, removedEvents: 4, rewrittenRows: 4 });
  expect(report.bytesAfter).toBeLessThan(report.bytesBefore);
  for (const id of Object.keys(LOGS)) expect(await logOf(store, id)).toEqual(expectedLog(LOGS[id]));
});

it("removes only superseded updates, replays identically and is idempotent", async () => {
  const store = await fixture();
  const before = await replayAll(store);
  const result = await compactSupersededToolUpdates(store, { apply: true, batchRows: 1 });
  expect(result).toMatchObject({
    sessions: 3,
    compactedSessions: 1,
    removedEvents: 4,
    rewrittenRows: 4,
    skippedRunning: ["running"],
    failed: [],
  });
  await expectCompacted(store);
  (await replayAll(store)).forEach((after, index) =>
    expect(sameReplay(after, before[index])).toBe(true),
  );
  expect(await compactSupersededToolUpdates(store, { apply: true })).toMatchObject({
    removedEvents: 0,
    rewrittenRows: 0,
    bytesBefore: result.bytesAfter,
  });
});

it("keeps every event cursor resolving", async () => {
  const store = await fixture();
  await compactSupersededToolUpdates(store, { apply: true });
  const total = LOGS.mixed.length;
  for (let after = 0; after <= total; after++) {
    const page = await store.events("mixed", after);
    expect(page.snapshot).toBeUndefined();
    expect((page.events as { revision: number }[]).map((row) => row.revision)).toEqual(
      Array.from({ length: total - after }, (_, index) => after + index + 1),
    );
  }
});

it("resumes after an interruption between batches", async () => {
  const store = await fixture();
  const before = await replayAll(store);
  await expect(
    compactSupersededToolUpdates(store, {
      apply: true,
      batchRows: 1,
      afterBatch: () => {
        throw new Error("interrupted");
      },
    }),
  ).rejects.toThrow("interrupted");
  // Half done already replays the same.
  (await replayAll(store)).forEach((half, index) =>
    expect(sameReplay(half, before[index])).toBe(true),
  );
  expect(await compactSupersededToolUpdates(store, { apply: true })).toMatchObject({
    removedEvents: 3,
    rewrittenRows: 3,
  });
  await expectCompacted(store);
});

it("stops a session that starts running between batches", async () => {
  const store = await fixture();
  const result = await compactSupersededToolUpdates(store, {
    apply: true,
    batchRows: 1,
    afterBatch: async (id) => {
      await store.db.prepare("UPDATE session_state SET status='running' WHERE id=?").run(id);
    },
  });
  expect(result).toMatchObject({ rewrittenRows: 1, skippedRunning: ["mixed", "running"] });
});

it("leaves a session whose write authority is fenced untouched", async () => {
  const store = await fixture();
  await store.db
    .prepare("INSERT INTO host_authority_heads VALUES (?, 'mixed', 1, 'm', 'native-fenced')")
    .run(store.environmentId);
  const result = await compactSupersededToolUpdates(store, { apply: true });
  expect(result).toMatchObject({ skippedFenced: ["mixed"], rewrittenRows: 0 });
  expect(await logOf(store, "mixed")).toEqual(expectedLog(LOGS.mixed));
});

it("leaves a session with an unreadable log untouched without quoting it", async () => {
  const store = await fixture();
  await store.db
    .prepare("UPDATE events SET payload=? WHERE session_id='mixed' AND revision=7")
    .run("secret text");
  const result = await compactSupersededToolUpdates(store, { apply: true });
  expect(result.failed).toEqual([{ sessionId: "mixed", error: "SyntaxError" }]);
  expect(result.rewrittenRows).toBe(0);
});
