import { isDeepStrictEqual } from "node:util";
import { applyHarnessEvent } from "../../src/integrations/harness/core/apply";
import type { HarnessEvent } from "../../src/integrations/harness/core/types";
import type { Block, Session } from "../../src/features/sessions/model/session";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { perfMetrics } from "../diagnostics/perf-metrics";
import type { HostStore } from "../store";
import { HostAuthorityFenceError } from "./authority-fence";
import { withShortBusyTimeout } from "./short-busy-timeout";

/** Removal of the command output updates that Hosts before 0.7.46 logged once per chunk. The
 * Host runs it once in the background (event-compaction-task.ts); `compact-events` is the manual
 * and report-only path. Rows are never deleted: only superseded events leave a row's batch, so
 * revisions stay contiguous and every `events()` cursor keeps resolving. */
export const EVENT_COMPACTION_BATCH_ROWS = 50;
/** Original and replacement payload bytes sent to SQLite per write transaction. */
export const EVENT_COMPACTION_BATCH_BYTES = 256 * 1024;
const EVENT_COMPACTION_BUSY_TIMEOUT_MS = 25;
const READ_ROWS = 32;
/** Rows this large get a WAL checkpoint step of their own before they are rewritten. */
const LARGE_ROW_CHARS = 512 * 1024;
/** Synchronous planning time before the event loop gets a turn. */
const SLICE_MS = 8;
export const EVENT_COMPACTION_METRIC = "storage.eventCompaction";
/** Steps above this are counted: rewriting one multi-megabyte row can take this long. */
export const EVENT_COMPACTION_SLOW_STEP_MS = 50;
perfMetrics.register(EVENT_COMPACTION_METRIC);

const TERMINAL = new Set(["completed", "success", "failed", "stopped", "interrupted"]);

/** Why a stored `tool.updated` stays in the log. */
export type KeptReason =
  /** The newest update of its call: the final state. */
  | "last"
  /** The next update of the call lies after a non-batch row or a revision gap. */
  | "boundary"
  /** It ends the call; a finishing update can derive more than output. */
  | "terminal"
  /** It or its successor carries file changes or paths, which merge. */
  | "fileChanges"
  /** The successor has no readable output, so this output would remain. */
  | "emptyOutput"
  /** This one sets a status and the successor sets none, so the status would remain. */
  | "status"
  /** The successor does not repeat this one's preview, which merges. */
  | "preview"
  /** The successor does not repeat another field this one set. */
  | "fields"
  /** The first event of its call creates the block where it stands. */
  | "createsBlock"
  /** Another event of the same call lies in between. */
  | "sameCallEvent"
  /** An approval or question without a call id lies in between. */
  | "approval"
  /** Without a call id nothing can replace it. */
  | "noCallId"
  /** Its session did not replay identically without the removed updates. */
  | "replayCheck";

export type Tally = { count: number; bytes: number };

export type EventCompactionStats = {
  /** Sessions examined to the end. */
  sessions: number;
  compactedSessions: number;
  removedEvents: number;
  rewrittenRows: number;
  /** Payload bytes of the examined sessions before, and the bytes removed from them. */
  bytesBefore: number;
  bytesRemoved: number;
  toolUpdatesBefore: Tally;
  toolUpdatesRemoved: Tally;
  /** The `tool.updated` events that stay, by reason. */
  kept: Partial<Record<KeptReason, Tally>>;
  skippedRunning: string[];
  skippedFenced: string[];
  /** Sessions left untouched because replay without the candidates differed. */
  failedCheck: string[];
  /** Sessions left untouched because their log could not be read or replayed. */
  failed: { sessionId: string; error: string }[];
  /** Longest time one step held the database queue. */
  longestStepMs: number;
  /** What that step did: read, write, vacuum, checkpoint or check. */
  longestStep?: string;
  /** Steps that held the queue longer than `EVENT_COMPACTION_SLOW_STEP_MS`. */
  slowSteps: number;
  steps: number;
};

export type SessionOutcome =
  | "compacted"
  | "unchanged"
  | "running"
  | "fenced"
  | "failedCheck"
  | "error"
  | "paused";

export type SessionCompactionOptions = {
  /** False only reports what would be removed. */
  apply?: boolean;
  batchRows?: number;
  batchBytes?: number;
  /** SQLite busy wait inside a write step. */
  busyTimeoutMs?: number;
  /** Called after each committed batch; a throw stops the run like a crash would. */
  afterBatch?: (sessionId: string) => void | Promise<void>;
  /** Checked before every write batch; true stops the session (written batches stay valid). */
  shouldPause?: () => boolean | Promise<boolean>;
};

type Row = { revision: number; payload: string; events?: HarnessEvent[] };
type Rewrite = { revision: number; before: string; after: string; removed: number };
type ToolUpdate = Extract<HarnessEvent, { type: "tool.updated" }>;

export const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

export function emptyCompactionStats(): EventCompactionStats {
  return {
    sessions: 0,
    compactedSessions: 0,
    removedEvents: 0,
    rewrittenRows: 0,
    bytesBefore: 0,
    bytesRemoved: 0,
    toolUpdatesBefore: { count: 0, bytes: 0 },
    toolUpdatesRemoved: { count: 0, bytes: 0 },
    kept: {},
    skippedRunning: [],
    skippedFenced: [],
    failedCheck: [],
    failed: [],
    longestStepMs: 0,
    slowSteps: 0,
    steps: 0,
  };
}

export type StepStats = {
  longestStepMs: number;
  longestStep?: string;
  slowSteps: number;
  steps: number;
};

/** One database step: a store scope whose time inside is measured and recorded. */
export async function compactionStep<T>(
  store: HostStore,
  stats: StepStats,
  work: () => Promise<T>,
  kind = "check",
): Promise<T> {
  return store.db.storeScope(async () => {
    const started = monotonicNow();
    try {
      return await work();
    } finally {
      const held = elapsedSince(started);
      perfMetrics.recordDuration(EVENT_COMPACTION_METRIC, held);
      stats.steps++;
      if (held > EVENT_COMPACTION_SLOW_STEP_MS) stats.slowSteps++;
      if (held > stats.longestStepMs) {
        stats.longestStepMs = held;
        stats.longestStep = kind;
      }
    }
  });
}

/** The events of a streamed batch row; undefined for every other row kind. */
function batchEvents(payload: string): HarnessEvent[] | undefined {
  const value = JSON.parse(payload) as { type?: unknown; events?: unknown } | null;
  return value?.type === "events" && Array.isArray(value.events)
    ? (value.events as HarnessEvent[])
    : undefined;
}

export function emptyReplaySession(): Session {
  return {
    id: "replay",
    harness: "claude",
    model: "",
    modelSettings: {},
    runtimeMode: "full-access",
    title: "",
    cwd: "~",
    blocks: [],
  };
}

/** A block without what a replay generates anew each time: random ids, references to them by
 * position instead, and clock readings. */
function replayStable(block: Block, positions: Map<string, number>) {
  const { id: _id, startedAt: _startedAt, continuationOf, agentRun, approval, ...rest } = block;
  let run;
  if (agentRun) {
    const { startedAt: _runStartedAt, endedAt, ...stable } = agentRun;
    run = { ...stable, ended: endedAt !== undefined };
  }
  // A request logged without an occurrence id is given a random one on every replay.
  const { occurrenceId: _occurrenceId, ...request } = approval ?? {};
  return {
    ...rest,
    continuationOf:
      continuationOf === undefined ? undefined : (positions.get(continuationOf) ?? -1),
    agentRun: run,
    approval: approval && request,
  };
}

const positionsOf = (blocks: Block[]) => new Map(blocks.map((block, index) => [block.id, index]));

/** Whether two replays from one shared state ended in the same session. */
export function sameReplay(left: Session, right: Session): boolean {
  if (left === right) return true;
  const { blocks: a, backgroundSince: leftSince, ...leftSession } = left;
  const { blocks: b, backgroundSince: rightSince, ...rightSession } = right;
  if (
    a.length !== b.length ||
    (leftSince === undefined) !== (rightSince === undefined) ||
    !isDeepStrictEqual(leftSession, rightSession)
  )
    return false;
  const leftPositions = positionsOf(a);
  const rightPositions = positionsOf(b);
  return a.every(
    (block, index) =>
      block === b[index] ||
      isDeepStrictEqual(replayStable(block, leftPositions), replayStable(b[index], rightPositions)),
  );
}

/** Fields whose replacement `supersededBy` checks itself. */
const REPLACED_BY_OUTPUT = new Set(["type", "callId", "detail", "detailTruncated"]);

/**
 * Undefined when `later`, the next event of the same call, replaces everything `earlier` set:
 * readable output (which also replaces the truncation flag), a status when `earlier` set one, and
 * the same value of every other field `earlier` carries, `preview` included. A finishing update
 * can derive more than output (an inline visual, an app reference) and file changes merge, so
 * those are never replaced; a finishing successor replaces a running update like any other.
 * Stored-data rule; the live path keeps its own `isSupersededToolUpdate`, which also counts
 * output carried in `preview.output`. This rule keeps such an update (`emptyOutput`).
 */
export function supersededBy(earlier: ToolUpdate, later: ToolUpdate): KeptReason | undefined {
  if (TERMINAL.has(earlier.status ?? "")) return "terminal";
  if (earlier.fileChanges || earlier.paths || later.fileChanges || later.paths)
    return "fileChanges";
  if (typeof later.detail !== "string" || !later.detail) return "emptyOutput";
  if (earlier.status !== undefined && later.status === undefined) return "status";
  if (earlier.preview !== undefined && !isDeepStrictEqual(earlier.preview, later.preview))
    return "preview";
  for (const [key, value] of Object.entries(earlier)) {
    if (value === undefined || REPLACED_BY_OUTPUT.has(key) || key === "status" || key === "preview")
      continue;
    if (!isDeepStrictEqual(value, (later as Record<string, unknown>)[key])) return "fields";
  }
  return undefined;
}

const eventBytes = (event: HarnessEvent) => Buffer.byteLength(JSON.stringify(event));

type Plan = {
  rewrites: Rewrite[];
  toolUpdates: Tally;
  removed: Tally;
  kept: Map<KeptReason, Tally>;
  failedCheck: boolean;
};

function tally(map: Map<KeptReason, Tally>, reason: KeptReason, bytes: number) {
  const entry = map.get(reason) ?? { count: 0, bytes: 0 };
  entry.count++;
  entry.bytes += bytes;
  map.set(reason, entry);
}

/** Identifies changed tool calls when both replays still agree on block order and identity. */
function changedToolCalls(full: Session, lean: Session): Set<string> | undefined {
  if (full.blocks.length !== lean.blocks.length) return;
  const fullPositions = positionsOf(full.blocks);
  const leanPositions = positionsOf(lean.blocks);
  const calls = new Set<string>();
  for (const [index, block] of full.blocks.entries()) {
    const other = lean.blocks[index];
    if (block === other) continue;
    if (isDeepStrictEqual(replayStable(block, fullPositions), replayStable(other, leanPositions)))
      continue;
    const callId = block.tool?.callId;
    if (!callId || callId !== other.tool?.callId) return;
    calls.add(callId);
  }
  return calls;
}

async function replaySelected(items: { event: HarnessEvent }[], removed: Set<number>) {
  let session = emptyReplaySession();
  let sliceStarted = monotonicNow();
  for (const [index, { event }] of items.entries()) {
    if (elapsedSince(sliceStarted) >= SLICE_MS) {
      await yieldToEventLoop();
      sliceStarted = monotonicNow();
    }
    if (!removed.has(index)) session = applyHarnessEvent(session, event);
  }
  return session;
}

/**
 * Which rows to rewrite. Candidates are updates that the next event of their call, a
 * `tool.updated` in the same run of contiguous batch rows, replaces (`supersededBy`), whatever
 * other calls' events lie between. They are removed only when replaying the whole log with and
 * without them ends in the same session; otherwise the session stays as it is.
 */
async function planSession(rows: Row[]): Promise<Plan> {
  const items: { row: number; event: HarnessEvent; segment: number }[] = [];
  let segment = 0;
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    if (index && row.revision !== rows[index - 1].revision + 1) segment++;
    if (!row.events) {
      segment++;
      continue;
    }
    for (const event of row.events) items.push({ row: index, event, segment });
  }
  const lastOfCall = new Map<string, number>();
  items.forEach(({ event }, index) => {
    if (event.type === "tool.updated" && event.callId) lastOfCall.set(event.callId, index);
  });
  const sizes = new Map<number, number>();
  const toolUpdates: Tally = { count: 0, bytes: 0 };
  const removed = new Set<number>();
  const kept = new Map<number, KeptReason>();
  const pending = new Map<string, number>();
  /** Calls with an earlier event, and the updates that are the first event of their call. */
  const seen = new Set<string>();
  const creators = new Set<number>();
  const flush = () => {
    for (const [callId, index] of pending)
      kept.set(index, lastOfCall.get(callId) === index ? "last" : "boundary");
    pending.clear();
  };
  let currentSegment = 0;
  let sliceStarted = monotonicNow();
  for (let index = 0; index < items.length; index++) {
    if (elapsedSince(sliceStarted) >= SLICE_MS) {
      await yieldToEventLoop();
      sliceStarted = monotonicNow();
    }
    const { event, segment: own } = items[index];
    if (own !== currentSegment) {
      flush();
      currentSegment = own;
    }
    if (event.type === "tool.updated") {
      const bytes = eventBytes(event);
      sizes.set(index, bytes);
      toolUpdates.count++;
      toolUpdates.bytes += bytes;
      if (!event.callId) {
        kept.set(index, "noCallId");
        continue;
      }
      const earlier = pending.get(event.callId);
      if (earlier !== undefined) {
        const previous = items[earlier].event as ToolUpdate;
        const reason = creators.has(earlier) ? "createsBlock" : supersededBy(previous, event);
        if (reason) kept.set(earlier, reason);
        else removed.add(earlier);
      }
      // The first event of a call creates its block in place; without it the next one would
      // create the block at a later position.
      if (!seen.has(event.callId)) creators.add(index);
      seen.add(event.callId);
      pending.set(event.callId, index);
      continue;
    }
    const callId = (event as { callId?: unknown }).callId;
    if (typeof callId === "string" && callId) {
      seen.add(callId);
      const earlier = pending.get(callId);
      if (earlier !== undefined) {
        kept.set(earlier, "sameCallEvent");
        pending.delete(callId);
      }
    } else if (event.type.startsWith("approval.") || event.type.startsWith("question.")) {
      for (const earlier of pending.values()) kept.set(earlier, "approval");
      pending.clear();
    }
  }
  flush();
  const plan: Plan = {
    rewrites: [],
    toolUpdates,
    removed: { count: 0, bytes: 0 },
    kept: new Map(),
    failedCheck: false,
  };
  for (const [index, reason] of kept) tally(plan.kept, reason, sizes.get(index) ?? 0);
  if (!removed.size) return plan;
  // Replay the log both ways in lockstep and compare the sessions they end in.
  let full = emptyReplaySession();
  let lean = full;
  sliceStarted = monotonicNow();
  for (let index = 0; index < items.length; index++) {
    if (elapsedSince(sliceStarted) >= SLICE_MS) {
      await yieldToEventLoop();
      sliceStarted = monotonicNow();
    }
    const { event } = items[index];
    full = applyHarnessEvent(full, event);
    if (!removed.has(index)) lean = applyHarnessEvent(lean, event);
  }
  if (!sameReplay(full, lean)) {
    // Tool labels can depend on the previous rendered label even when two
    // updates carry the same title. Keep the affected calls and prove the
    // remaining removals with one more whole-session replay before writing.
    const calls = changedToolCalls(full, lean);
    const restore = [...removed].filter((index) =>
      calls?.has((items[index].event as ToolUpdate).callId),
    );
    for (const index of restore) {
      removed.delete(index);
      tally(plan.kept, "replayCheck", sizes.get(index) ?? 0);
    }
    if (!restore.length || !sameReplay(full, await replaySelected(items, removed))) {
      plan.failedCheck = true;
      for (const index of removed) tally(plan.kept, "replayCheck", sizes.get(index) ?? 0);
      return plan;
    }
  }
  const dropped = new Map<number, number>();
  for (const index of removed) {
    plan.removed.count++;
    plan.removed.bytes += sizes.get(index) ?? 0;
    dropped.set(items[index].row, (dropped.get(items[index].row) ?? 0) + 1);
  }
  const rowsKept = new Map<number, HarnessEvent[]>([...dropped.keys()].map((row) => [row, []]));
  items.forEach((item, index) => {
    if (!removed.has(index)) rowsKept.get(item.row)?.push(item.event);
  });
  plan.rewrites = [...rowsKept]
    .sort(([left], [right]) => left - right)
    .map(([index, events]) => ({
      revision: rows[index].revision,
      before: rows[index].payload,
      after: JSON.stringify({ ...(JSON.parse(rows[index].payload) as object), events }),
      removed: dropped.get(index)!,
    }));
  return plan;
}

/** A turn or shell runs in the session, or its newest state is not written yet. */
async function isRunning(store: HostStore, id: string): Promise<boolean> {
  if (store.pendingSessionValues().some((value) => value.session.id === id)) return true;
  return !!(await store.db
    .prepare("SELECT 1 FROM session_state WHERE id=? AND (status='running' OR shell_running=1)")
    .get(id));
}

async function readRows(store: HostStore, id: string, stats: StepStats): Promise<Row[]> {
  const rows: Row[] = [];
  for (let after = -1; ;) {
    const slice = await compactionStep(
      store,
      stats,
      () =>
        store.db
          .prepare(
            "SELECT revision, payload FROM events WHERE session_id=? AND revision>? ORDER BY revision LIMIT ?",
          )
          .all(id, after, READ_ROWS),
      "read",
    );
    // shortcut: one session's log is held in memory (capped at 4 MB per session); stream it if
    // that cap grows.
    for (const row of slice)
      rows.push({ revision: Number(row.revision), payload: String(row.payload) });
    if (slice.length < READ_ROWS) return rows;
    after = Number(slice[slice.length - 1].revision);
    await yieldToEventLoop();
  }
}

/** Writes one bounded batch; undefined when the session started running meanwhile. */
async function writeBatch(
  store: HostStore,
  id: string,
  batch: Rewrite[],
  stats: EventCompactionStats,
  busyTimeoutMs: number,
): Promise<Rewrite[] | undefined> {
  return compactionStep(
    store,
    stats,
    () =>
      withShortBusyTimeout(
        store.db,
        async () => {
          const generation = (await store.sessionStateMetadata(id))?.authorityGeneration;
          return store.withAuthorityGeneration(id, generation, async () => {
            if (await isRunning(store, id)) return undefined;
            // A row that retention trimmed since it was read no longer matches and is left alone.
            const updated = await store.db
              .prepare(
                `WITH rewrites(revision, original, replacement) AS (VALUES ${batch
                  .map(() => "(?, ?, ?)")
                  .join(", ")})
                 UPDATE events SET payload=rewrites.replacement FROM rewrites
                 WHERE events.session_id=? AND events.revision=rewrites.revision
                   AND events.payload=rewrites.original
                 RETURNING revision`,
              )
              .all(...batch.flatMap((row) => [row.revision, row.before, row.after]), id);
            const revisions = new Set(updated.map((row) => Number(row.revision)));
            return batch.filter((row) => revisions.has(row.revision));
          });
        },
        busyTimeoutMs,
      ),
    "write",
  );
}

function bounded(rewrites: Rewrite[], rows: number, bytes: number): Rewrite[][] {
  const batches: Rewrite[][] = [];
  let current: Rewrite[] = [];
  let size = 0;
  for (const rewrite of rewrites) {
    const next = Buffer.byteLength(rewrite.before) + Buffer.byteLength(rewrite.after);
    if (current.length && (current.length >= rows || size + next > bytes)) {
      batches.push(current);
      current = [];
      size = 0;
    }
    current.push(rewrite);
    size += next;
  }
  if (current.length) batches.push(current);
  return batches;
}

/**
 * Compacts one session's log in bounded write steps, adding to `stats`. Idempotent, and safe to
 * repeat after an interruption: batches commit in revision order and the update that replaces a
 * removed one is always still in the log.
 */
export async function compactSessionEvents(
  store: HostStore,
  id: string,
  stats: EventCompactionStats,
  options: SessionCompactionOptions = {},
): Promise<SessionOutcome> {
  const batchRows = options.batchRows ?? EVENT_COMPACTION_BATCH_ROWS;
  const batchBytes = options.batchBytes ?? EVENT_COMPACTION_BATCH_BYTES;
  if (!Number.isSafeInteger(batchRows) || batchRows < 1 || !(batchBytes > 0))
    throw new Error("Invalid compaction batch size");
  if (await compactionStep(store, stats, () => isRunning(store, id))) {
    stats.skippedRunning.push(id);
    return "running";
  }
  let plan: Plan;
  let bytes = 0;
  try {
    const rows = await readRows(store, id, stats);
    for (let index = 0; index < rows.length; index++) {
      bytes += Buffer.byteLength(rows[index].payload);
      rows[index].events = batchEvents(rows[index].payload);
      if (index % READ_ROWS === READ_ROWS - 1) await yieldToEventLoop();
    }
    plan = await planSession(rows);
  } catch (error) {
    // The name only: parser messages quote the stored text.
    stats.failed.push({ sessionId: id, error: error instanceof Error ? error.name : "Error" });
    return "error";
  }
  const count = (removedEvents: Tally) => {
    stats.toolUpdatesRemoved.count += removedEvents.count;
    stats.toolUpdatesRemoved.bytes += removedEvents.bytes;
  };
  const finish = () => {
    stats.sessions++;
    stats.bytesBefore += bytes;
    stats.toolUpdatesBefore.count += plan.toolUpdates.count;
    stats.toolUpdatesBefore.bytes += plan.toolUpdates.bytes;
    for (const [reason, entry] of plan.kept) {
      const total = (stats.kept[reason] ??= { count: 0, bytes: 0 });
      total.count += entry.count;
      total.bytes += entry.bytes;
    }
  };
  if (plan.failedCheck) {
    finish();
    stats.failedCheck.push(id);
    return "failedCheck";
  }
  if (!plan.rewrites.length) {
    finish();
    return "unchanged";
  }
  const record = (rows: Rewrite[]) => {
    for (const row of rows) {
      stats.rewrittenRows++;
      stats.removedEvents += row.removed;
      stats.bytesRemoved += Buffer.byteLength(row.before) - Buffer.byteLength(row.after);
    }
  };
  if (!options.apply) {
    record(plan.rewrites);
    count(plan.removed);
    stats.compactedSessions++;
    finish();
    return "compacted";
  }
  try {
    for (const batch of bounded(plan.rewrites, batchRows, batchBytes)) {
      if (await options.shouldPause?.()) return "paused";
      // A multi-megabyte row fills most of the WAL by itself; checkpoint first, in its own
      // step, so the automatic checkpoint does not land inside the write.
      if (
        batch.some(
          (row) => row.before.length > LARGE_ROW_CHARS || row.after.length > LARGE_ROW_CHARS,
        )
      ) {
        await compactionStep(
          store,
          stats,
          () =>
            withShortBusyTimeout(store.db, () =>
              store.db.prepare("PRAGMA wal_checkpoint(PASSIVE)").get(),
            ),
          "checkpoint",
        );
        await yieldToEventLoop();
      }
      const done = await writeBatch(
        store,
        id,
        batch,
        stats,
        options.busyTimeoutMs ?? EVENT_COMPACTION_BUSY_TIMEOUT_MS,
      );
      if (!done) {
        stats.skippedRunning.push(id);
        return "running";
      }
      record(done);
      await options.afterBatch?.(id);
      await yieldToEventLoop();
    }
  } catch (error) {
    if (!(error instanceof HostAuthorityFenceError)) throw error;
    stats.skippedFenced.push(id);
    return "fenced";
  }
  count(plan.removed);
  stats.compactedSessions++;
  finish();
  return "compacted";
}

/** The next session id with stored events after `after`, in id order. */
export async function nextEventSession(
  store: HostStore,
  after: string,
  stats: StepStats,
): Promise<string | undefined> {
  const found = await compactionStep(store, stats, () =>
    store.db
      .prepare(
        "SELECT session_id FROM events WHERE session_id>? ORDER BY session_id, revision LIMIT 1",
      )
      .get(after),
  );
  return found ? String(found.session_id) : undefined;
}

export type EventCompactionResult = EventCompactionStats & { applied: boolean };

/** Every session at once: the `compact-events` command (stopped Host only). */
export async function compactSupersededToolUpdates(
  store: HostStore,
  options: Omit<SessionCompactionOptions, "shouldPause"> = {},
): Promise<EventCompactionResult> {
  const stats = emptyCompactionStats();
  for (let after = ""; ;) {
    const id = await nextEventSession(store, after, stats);
    if (id === undefined) return { applied: options.apply === true, ...stats };
    after = id;
    await yieldToEventLoop();
    await compactSessionEvents(store, id, stats, options);
  }
}
