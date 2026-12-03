import { afterEach, expect, it, vi } from "vitest";
import { copyFileSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HarnessEvent } from "../src/integrations/harness/core/types";
import type { ToolPreview } from "../src/features/sessions/model/session";
import { previewFromTool as claudePreviewFromTool } from "../src/integrations/harness/providers/claude/claudeProtocol";
import { cleanups, setup } from "./engine-support/engine.test-support";
import { RECOVERY_REVISION_GAP, UNWRITTEN_REVISION_LIMIT } from "./storage/session-revision";
import { HostEngine } from "./engine";
import { HostStore } from "./store";
import type { LiveBatch } from "./sessions/live-batch-recovery";

// Live tool output is not persisted: an output-only update of a running tool reaches memory,
// readers and subscribers, but writes no event row and no block until a persisted event or
// the tool's completion carries it.

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const CHUNKS = 200;
// The block keeps output without its trailing newline, so lines are joined, not terminated.
const line = (index: number) => `${index ? "\n" : ""}line ${index} of the test output`;
const output = (detail: string, status = "in_progress"): HarnessEvent => ({
  type: "tool.updated",
  callId: "cmd",
  kind: "execute",
  detail,
  status,
});

type Fixture = Awaited<ReturnType<typeof setup>>;

/** Counts what reaches SQLite: event rows by kind and written blocks of the command. */
function watchWrites(store: HostStore) {
  const db = store.db as unknown as {
    batchWrites(operations: { sql: string; rows: unknown[][] }[]): Promise<unknown>;
  };
  const batch = db.batchWrites.bind(db);
  const counts = { checkpoints: 0, commandBlocks: 0, snapshots: store.snapshotWrites };
  vi.spyOn(db, "batchWrites").mockImplementation((operations) => {
    counts.checkpoints++;
    for (const operation of operations)
      if (operation.sql.startsWith("INSERT INTO session_journal_blocks"))
        for (const row of operation.rows)
          if (String(row[3]).includes('"callId":"cmd"')) counts.commandBlocks++;
    return batch(operations);
  });
  return {
    counts,
    snapshots: () => store.snapshotWrites - counts.snapshots,
  };
}

async function storedEvents(store: HostStore, id: string): Promise<HarnessEvent[]> {
  const rows = await store.db.scope(() =>
    store.db.prepare("SELECT payload FROM events WHERE session_id=? ORDER BY revision").all(id),
  );
  return rows.flatMap((row) => {
    const payload = JSON.parse(String(row.payload)) as { events?: HarnessEvent[] };
    return payload.events ?? [payload as HarnessEvent];
  });
}

const outputRows = (events: HarnessEvent[]) =>
  events.filter(
    (event) =>
      event.type === "tool.updated" && event.callId === "cmd" && event.status === "in_progress",
  );

const commandBlock = async (store: HostStore, id: string) =>
  (await store.session(id)).session.blocks.find((block) => block.tool?.callId === "cmd");

const liveOf = (engine: HostEngine, id: string) =>
  (engine as unknown as { live: Map<string, LiveBatch> }).live.get(id);

async function startCommand(
  fixture: Fixture,
  // As Codex starts a command: the status its output chunks repeat.
  started: HarnessEvent = {
    type: "tool.started",
    callId: "cmd",
    title: "pnpm test",
    kind: "execute",
    status: "in_progress",
  },
) {
  const { engine, id, turns, waitForTurnStart } = fixture;
  const receipt = await engine.command({
    type: "send",
    commandId: "run-tests",
    sessionId: id,
    text: "Run the tests",
  });
  await waitForTurnStart();
  const emit = turns[0].input.onEvent;
  emit(started);
  await vi.waitFor(async () => expect(await commandBlock(fixture.store, id)).toBeDefined());
  // The start reaches SQLite before counting begins.
  await fixture.store.flushAll();
  return { receipt, emit };
}

async function stream(
  emit: (event: HarnessEvent) => void,
  from: number,
  to: number,
  paced = false,
) {
  let text = "";
  for (let index = 0; index < to; index++) {
    text += line(index);
    if (index >= from) emit(output(text));
    if (paced) await new Promise((resolve) => setTimeout(resolve, 1));
  }
  return text;
}

it.each([false, true])(
  "keeps a running command's output out of SQLite until it completes (paced %s)",
  async (paced) => {
    const fixture = await setup();
    const { engine, store, id, turns } = fixture;
    const { receipt, emit } = await startCommand(fixture);
    const before = (await storedEvents(store, id)).length;
    const writes = watchWrites(store);

    const text = await stream(emit, 0, CHUNKS, paced);
    // Readers see the newest output from memory.
    await vi.waitFor(async () => expect((await commandBlock(store, id))?.tool?.detail).toBe(text));
    // Past the flush window and the store checkpoint.
    await new Promise((resolve) => setTimeout(resolve, 1300));
    expect(outputRows(await storedEvents(store, id))).toHaveLength(0);
    expect((await storedEvents(store, id)).length).toBe(before);
    expect(writes.counts.commandBlocks).toBe(0);
    expect(writes.counts.checkpoints).toBe(0);
    expect(writes.snapshots()).toBe(0);

    const final = `${text}\ndone`;
    emit(output(final, "completed"));
    // The completion is streamed state as before: written at the next store checkpoint.
    await vi.waitFor(
      async () =>
        expect(
          (await storedEvents(store, id)).filter(
            (event) => event.type === "tool.updated" && event.status === "completed",
          ),
        ).toHaveLength(1),
      { timeout: 4000 },
    );
    expect(outputRows(await storedEvents(store, id))).toHaveLength(0);
    turns[0].finish();
    await engine.waitForRun(id, receipt.runId);
    const completed = (await storedEvents(store, id)).filter(
      (event) => event.type === "tool.updated" && event.callId === "cmd",
    );
    expect(completed).toEqual([output(final, "completed")]);
    expect((await commandBlock(store, id))?.tool).toMatchObject({
      detail: final,
      status: "completed",
    });
  },
);

it("persists another event at once and in order, carrying the latest output with it", async () => {
  const fixture = await setup();
  const { engine, store, id, turns } = fixture;
  const { receipt, emit } = await startCommand(fixture);
  const writes = watchWrites(store);
  const before = (await storedEvents(store, id)).length;
  const first = await stream(emit, 0, 20);
  emit({ type: "tool.started", callId: "read", title: "Read file", kind: "read" });
  await vi.waitFor(async () =>
    expect((await storedEvents(store, id)).slice(before).map((event) => event.type)).toEqual([
      "tool.started",
    ]),
  );
  // The persisted event's write carries the command's latest output; no output row.
  expect(writes.counts.commandBlocks).toBe(1);
  const reopened = new HostStore(join(fixture.directory, "host.db"));
  cleanups.push(() => reopened.close());
  expect(
    (await reopened.session(id)).session.blocks.find((block) => block.tool?.callId === "cmd")?.tool
      ?.detail,
  ).toBe(first);
  await stream(emit, 20, 40);
  emit({ type: "tool.updated", callId: "read", status: "completed", detail: "ok" });
  await vi.waitFor(
    async () =>
      expect(
        (await storedEvents(store, id))
          .slice(before)
          .map((event) => `${event.type}:${"callId" in event ? event.callId : ""}`),
      ).toEqual(["tool.started:read", "tool.updated:read"]),
    { timeout: 4000 },
  );
  turns[0].finish();
  await engine.waitForRun(id, receipt.runId);
});

it("keeps a polled command's output in its preview out of SQLite until it completes", async () => {
  const fixture = await setup();
  const { engine, store, id, turns } = fixture;
  // As Claude's background command watcher reports a Bash command: the row starts with the
  // command's preview, and each poll sends a rebuilt preview with the output so far.
  const input = { command: "tail -f logs/build.log" };
  const preview = (extra: Partial<ToolPreview> = {}): ToolPreview => ({
    ...claudePreviewFromTool("Bash", input)!,
    kind: "shell",
    ...extra,
  });
  const poll = (text: string, extra: Partial<ToolPreview> = {}): HarnessEvent => ({
    type: "tool.updated",
    callId: "cmd",
    preview: preview({ ...extra, output: text }),
  });
  const { receipt, emit } = await startCommand(fixture, {
    type: "tool.started",
    callId: "cmd",
    title: "tail -f logs/build.log",
    kind: "execute",
    status: "in_progress",
    background: true,
    preview: preview(),
  });
  const writes = watchWrites(store);
  const before = (await storedEvents(store, id)).length;
  const newRows = async () =>
    (await storedEvents(store, id))
      .slice(before)
      .filter((event) => "callId" in event && event.callId === "cmd");
  let cursor = (await store.sessionSync(id)).current.revision;
  let text = "";
  // Readers follow every poll's output from memory.
  for (let round = 0; round < 3; round++) {
    for (let index = round * 10; index < (round + 1) * 10; index++) {
      text += line(index);
      emit(poll(text));
    }
    await vi.waitFor(async () =>
      expect((await commandBlock(store, id))?.tool?.preview?.output).toBe(text),
    );
    const { sync } = await store.sessionSync(id, cursor);
    expect(sync.kind).toBe("delta");
    if (sync.kind !== "delta") return;
    expect(sync.blocks.find((block) => block.tool?.callId === "cmd")?.tool?.preview?.output).toBe(
      text,
    );
    cursor = sync.value.revision;
  }
  // Past the flush window and the store checkpoint.
  await new Promise((resolve) => setTimeout(resolve, 1300));
  expect(await newRows()).toEqual([]);
  expect(writes.counts.commandBlocks).toBe(0);
  expect(writes.counts.checkpoints).toBe(0);
  expect(writes.snapshots()).toBe(0);

  // A preview change besides the output is persisted at once, and so is one alone.
  const moved = poll(`${text}\nmoved`, { path: "logs/other.log" });
  emit(moved);
  await vi.waitFor(async () => expect(await newRows()).toEqual([moved]), { timeout: 4000 });
  const renamed: HarnessEvent = {
    type: "tool.updated",
    callId: "cmd",
    preview: preview({ path: "logs/other.log", fileName: "other.log" }),
  };
  emit(renamed);
  await vi.waitFor(async () => expect(await newRows()).toEqual([moved, renamed]), {
    timeout: 4000,
  });
  // Output after it is live again.
  emit(poll(`${text}\nagain`, { path: "logs/other.log", fileName: "other.log" }));
  await vi.waitFor(async () =>
    expect((await commandBlock(store, id))?.tool?.preview?.output).toBe(`${text}\nagain`),
  );
  await new Promise((resolve) => setTimeout(resolve, 1300));
  expect(await newRows()).toEqual([moved, renamed]);

  // The task notification settles the row, then the watcher's last read reports the output.
  const final = `${text}\ndone`;
  const settled: HarnessEvent = { type: "tool.updated", callId: "cmd", status: "completed" };
  const last = poll(final, { path: "logs/other.log", fileName: "other.log" });
  emit(settled);
  emit(last);
  turns[0].finish();
  await engine.waitForRun(id, receipt.runId);
  expect(await newRows()).toEqual([moved, renamed, settled, last]);
  const reopened = new HostStore(join(fixture.directory, "host.db"));
  cleanups.push(() => reopened.close());
  expect(
    (await reopened.session(id)).session.blocks.find((block) => block.tool?.callId === "cmd")?.tool,
  ).toMatchObject({ status: "completed", preview: { output: final, path: "logs/other.log" } });
});

it("lets a session reader follow live output through deltas without a store write", async () => {
  const fixture = await setup();
  const { engine, store, id, turns } = fixture;
  const { receipt, emit } = await startCommand(fixture);
  const writes = watchWrites(store);
  let wakes = 0;
  const unsubscribe = store.subscribeLiveChanges(() => wakes++);
  cleanups.push(unsubscribe);
  const version = store.versions.session(id, false);
  let cursor = (await store.sessionSync(id)).current.revision;
  const started = Date.now();
  let text = "";
  for (let round = 0; round < 3; round++) {
    text = await stream(emit, round * 30, (round + 1) * 30);
    // The stream wakes as soon as the store's version moved, then reads a delta from memory.
    await vi.waitFor(() => expect(store.versions.session(id, false)).not.toBe(version));
    await vi.waitFor(async () => expect((await commandBlock(store, id))?.tool?.detail).toBe(text));
    const { sync } = await store.sessionSync(id, cursor);
    expect(sync.kind).toBe("delta");
    if (sync.kind !== "delta") return;
    expect(sync.value.revision).toBeGreaterThan(cursor);
    expect(sync.base).toBe(cursor);
    expect(sync.blocks.map((block) => block.tool?.callId)).toEqual(["cmd"]);
    expect(sync.blocks[0].tool?.detail).toBe(text);
    cursor = sync.value.revision;
  }
  const elapsed = Date.now() - started;
  // At most one wake per flush window, not one per chunk.
  expect(wakes).toBeGreaterThan(0);
  expect(wakes).toBeLessThanOrEqual(Math.ceil(elapsed / 120) + 3);
  expect(writes.counts.commandBlocks).toBe(0);
  emit(output(`${text}\nend`, "completed"));
  turns[0].finish();
  await engine.waitForRun(id, receipt.runId);
  const { sync } = await store.sessionSync(id, cursor);
  expect(sync.kind).toBe("delta");
  if (sync.kind !== "delta") return;
  expect(sync.value.revision).toBeGreaterThan(cursor);
  expect(sync.blocks.find((block) => block.tool?.callId === "cmd")?.tool).toMatchObject({
    detail: `${text}\nend`,
    status: "completed",
  });
  const revisions = Object.values((await store.session(id)).blockRevisions ?? {});
  expect(Math.max(...revisions)).toBeLessThanOrEqual(sync.value.revision);
  // Event replay never skips a revision: with live output in between it answers a snapshot.
  const replay = await store.events(id, cursor - 1);
  expect(replay.events ?? replay.snapshot).toBeDefined();
  if (replay.events) expect(replay.events.length).toBe(replay.revision - (cursor - 1));
});

it("keeps run activity fed by live output", async () => {
  const fixture = await setup();
  const { engine, store, id, turns } = fixture;
  const { receipt, emit } = await startCommand(fixture);
  const first = (await store.session(id)).runActivity?.lastActivityAt ?? 0;
  await new Promise((resolve) => setTimeout(resolve, 20));
  await stream(emit, 0, 5);
  await vi.waitFor(async () =>
    expect((await store.session(id)).runActivity?.lastActivityAt ?? 0).toBeGreaterThan(first),
  );
  expect((await store.session(id)).runActivity?.runId).toBe(receipt.runId);
  turns[0].finish();
  await engine.waitForRun(id, receipt.runId);
});

it("releases a tool's live state when the tool and the turn end", async () => {
  const fixture = await setup();
  const { engine, store, id, turns } = fixture;
  const { receipt, emit } = await startCommand(fixture);
  emit({ type: "tool.started", callId: "other", title: "Read", kind: "read" });
  const text = await stream(emit, 0, 5);
  await vi.waitFor(async () => expect((await commandBlock(store, id))?.tool?.detail).toBe(text));
  expect([...(liveOf(engine, id)?.toolBaselines?.keys() ?? [])].sort()).toEqual(["cmd", "other"]);
  // Baselines never hold output.
  expect(liveOf(engine, id)?.toolBaselines?.get("cmd")).not.toHaveProperty("detail");
  emit(output(`${text}\ndone`, "completed"));
  await vi.waitFor(() =>
    expect([...(liveOf(engine, id)?.toolBaselines?.keys() ?? [])]).toEqual(["other"]),
  );
  await engine.command({
    type: "cancel",
    commandId: "stop",
    sessionId: id,
    runId: receipt.runId!,
  });
  await engine.waitForRun(id, receipt.runId);
  expect(liveOf(engine, id)).toBeUndefined();
  expect(turns).toHaveLength(1);
});

it("never lets a session run more revisions ahead of SQLite than crash recovery skips", async () => {
  const { store, id } = await setup();
  const stored = async () =>
    Number(
      (
        await store.db.scope(() =>
          store.db.prepare("SELECT revision FROM session_state WHERE id=?").get(id),
        )
      )?.revision,
    );
  let value = await store.session(id);
  const save = async (options: { volatile?: boolean; deferred?: boolean }) => {
    value = await store.save(
      { ...value, revision: value.revision + 1, updatedAt: Date.now() },
      { type: "events", events: [] },
      options,
    );
  };
  // Healthy storage: the save past the limit writes what memory holds, whatever kind of
  // unwritten save (live output or a streamed delta waiting for its checkpoint) came before.
  for (let index = 0; index < UNWRITTEN_REVISION_LIMIT + 10; index++) {
    await save(index % 7 ? { volatile: true } : { deferred: true });
    expect(value.revision - (await stored())).toBeLessThanOrEqual(UNWRITTEN_REVISION_LIMIT);
  }
  // Failing storage: memory stops at the limit instead of running on past what recovery skips.
  const db = store.db as unknown as { batchWrites(...args: unknown[]): Promise<unknown> };
  vi.spyOn(db, "batchWrites").mockRejectedValue(new Error("disk I/O error"));
  let refused = 0;
  for (let index = 0; index < UNWRITTEN_REVISION_LIMIT + 10; index++)
    await save({ volatile: true }).catch(() => refused++);
  expect(refused).toBeGreaterThan(0);
  expect((await store.session(id)).revision - (await stored())).toBeLessThanOrEqual(
    UNWRITTEN_REVISION_LIMIT,
  );
  expect(RECOVERY_REVISION_GAP).toBeGreaterThan(UNWRITTEN_REVISION_LIMIT);
  vi.restoreAllMocks();
});

it("reloads a session left mid-command by a crash consistently", async () => {
  const fixture = await setup();
  const { store, id, provider, directory } = fixture;
  const { emit } = await startCommand(fixture);
  const persisted = (await commandBlock(store, id))?.tool?.detail;
  const text = await stream(emit, 0, 50);
  await vi.waitFor(async () => expect((await commandBlock(store, id))?.tool?.detail).toBe(text));
  const live = await store.session(id);
  await new Promise((resolve) => setTimeout(resolve, 1300));
  // The crash image: what SQLite holds while the Host still has the output in memory.
  const crashed = mkdtempSync(join(tmpdir(), "bycoda-live-output-crash-"));
  cleanups.push(() => rmSync(crashed, { recursive: true, force: true }));
  for (const name of readdirSync(directory))
    if (name.startsWith("host.db") && statSync(join(directory, name)).isFile())
      copyFileSync(join(directory, name), join(crashed, name));
  const reopened = new HostStore(join(crashed, "host.db"));
  const stored = await reopened.session(id);
  expect(stored.status).toBe("running");
  expect(stored.revision).toBeLessThan(live.revision);
  const storedBlock = stored.session.blocks.find((block) => block.tool?.callId === "cmd");
  expect(storedBlock?.tool?.detail).toBe(persisted);
  for (const revision of Object.values(stored.blockRevisions ?? {}))
    expect(revision).toBeLessThanOrEqual(stored.revision);
  const restarted = new HostEngine(reopened, { codex: provider });
  cleanups.push(async () => {
    await restarted.close();
    await reopened.close();
  });
  await restarted.ready;
  const recovered = await reopened.session(id);
  expect(recovered.status).toBe("interrupted");
  // Recovery skips every revision a reader may have seen from memory before the crash.
  expect(recovered.revision).toBe(stored.revision + RECOVERY_REVISION_GAP);
  expect(live.revision).toBeLessThan(recovered.revision);
  const recoveredBlock = recovered.session.blocks.find((block) => block.tool?.callId === "cmd");
  expect(recoveredBlock?.streaming).toBe(false);
  expect(recoveredBlock?.tool?.detail).toBe(persisted);
  // Readers at the persisted revision and at a lost live revision both get every block, so
  // none keeps the lost output or the running state.
  for (const cursor of [stored.revision, live.revision]) {
    const { sync } = await reopened.sessionSync(id, cursor);
    expect(sync.kind).toBe("delta");
    if (sync.kind !== "delta") continue;
    expect(sync.value.revision).toBe(recovered.revision);
    expect(sync.blocks.map((block) => block.id)).toEqual(sync.blockIds);
    expect(sync.blocks.find((block) => block.tool?.callId === "cmd")?.tool?.detail).toBe(persisted);
  }
  // Writes after recovery follow on normally.
  await reopened.updateSession(id, { pinned: true });
  expect((await reopened.session(id)).revision).toBe(recovered.revision + 1);
});
