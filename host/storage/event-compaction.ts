import { isDeepStrictEqual } from "node:util";
import {
  applyHarnessEvent,
  isSupersededToolUpdate,
} from "../../src/integrations/harness/core/apply";
import type { HarnessEvent } from "../../src/integrations/harness/core/types";
import type { Block, Session } from "../../src/features/sessions/model/session";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import type { HostStore } from "../store";
import { HostAuthorityFenceError } from "./authority-fence";
import { withShortBusyTimeout } from "./short-busy-timeout";

/** One-time, owner-run removal of the command output updates that Hosts before 0.7.46 logged
 * once per chunk. Nothing schedules it. Rows are never deleted: only superseded events leave a
 * row's batch, so revisions stay contiguous and every `events()` cursor keeps resolving. */
export const EVENT_COMPACTION_BATCH_ROWS = 100;
const READ_ROWS = 200;
/** Synchronous replay time before the event loop gets a turn. */
const SLICE_MS = 8;

export type EventCompactionResult = {
  applied: boolean;
  sessions: number;
  skippedRunning: string[];
  skippedFenced: string[];
  /** Sessions left untouched because their log could not be read or replayed. */
  failed: { sessionId: string; error: string }[];
  compactedSessions: number;
  removedEvents: number;
  rewrittenRows: number;
  /** Payload bytes of all event rows seen, before and after. */
  bytesBefore: number;
  bytesAfter: number;
  longestBatchMs: number;
};

export type EventCompactionOptions = {
  /** False only reports what would be removed. */
  apply?: boolean;
  batchRows?: number;
  /** Called after each committed batch; a throw stops the run like a crash would. */
  afterBatch?: (sessionId: string) => void | Promise<void>;
};

type Row = { revision: number; payload: string; events?: HarnessEvent[] };
type Rewrite = { revision: number; before: string; after: string; removed: number };

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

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

/** A block without what a replay generates anew each time: random ids and clock readings. */
function replayStable(block: Block) {
  const { id: _id, startedAt: _startedAt, agentRun, approval, ...rest } = block;
  let run;
  if (agentRun) {
    const { startedAt: _runStartedAt, endedAt, ...stable } = agentRun;
    run = { ...stable, ended: endedAt !== undefined };
  }
  // A request logged without an occurrence id is given a random one on every replay.
  const { occurrenceId: _occurrenceId, ...request } = approval ?? {};
  return { ...rest, agentRun: run, approval: approval && request };
}

/** Whether two replays from one shared state ended in the same session. */
export function sameReplay(left: Session, right: Session): boolean {
  if (left === right) return true;
  const { blocks: a, ...leftSession } = left;
  const { blocks: b, ...rightSession } = right;
  return (
    a.length === b.length &&
    isDeepStrictEqual(leftSession, rightSession) &&
    a.every(
      (block, index) =>
        block === b[index] || isDeepStrictEqual(replayStable(block), replayStable(b[index])),
    )
  );
}

/**
 * Which rows to rewrite. An update is removed when the live path's predicate says the event
 * right after it replaces it, and replaying both ways really ends in the same session. Rows of
 * another kind and missing revisions end a run.
 */
async function planSession(rows: Row[]): Promise<Rewrite[]> {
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
  const removed = new Set<number>();
  let state = emptyReplaySession();
  let sliceStarted = monotonicNow();
  for (let index = 0; index < items.length; index++) {
    if (elapsedSince(sliceStarted) >= SLICE_MS) {
      await yieldToEventLoop();
      sliceStarted = monotonicNow();
    }
    const { event, segment: own } = items[index];
    const next = items[index + 1];
    const applied = applyHarnessEvent(state, event);
    if (
      event.type === "tool.updated" &&
      next?.segment === own &&
      isSupersededToolUpdate(event, next.event) &&
      sameReplay(applyHarnessEvent(applied, next.event), applyHarnessEvent(state, next.event))
    )
      removed.add(index);
    else state = applied;
  }
  const dropped = new Map<number, number>();
  for (const index of removed)
    dropped.set(items[index].row, (dropped.get(items[index].row) ?? 0) + 1);
  const kept = new Map<number, HarnessEvent[]>([...dropped.keys()].map((row) => [row, []]));
  items.forEach((item, index) => {
    if (!removed.has(index)) kept.get(item.row)?.push(item.event);
  });
  return [...kept].map(([index, events]) => ({
    revision: rows[index].revision,
    before: rows[index].payload,
    after: JSON.stringify({ ...(JSON.parse(rows[index].payload) as object), events }),
    removed: dropped.get(index)!,
  }));
}

async function isRunning(store: HostStore, id: string): Promise<boolean> {
  if (store.pendingSessionValues().some((value) => value.session.id === id)) return true;
  return !!(await store.db
    .prepare("SELECT 1 FROM session_state WHERE id=? AND (status='running' OR shell_running=1)")
    .get(id));
}

async function readRows(store: HostStore, id: string): Promise<Row[]> {
  const rows: Row[] = [];
  for (let after = -1; ;) {
    const slice = await store.db.storeScope(() =>
      store.db
        .prepare(
          "SELECT revision, payload FROM events WHERE session_id=? AND revision>? ORDER BY revision LIMIT ?",
        )
        .all(id, after, READ_ROWS),
    );
    // shortcut: one session's log is held in memory (capped at 4 MB per session); stream it if
    // that cap grows.
    for (const row of slice) {
      const payload = String(row.payload);
      rows.push({ revision: Number(row.revision), payload });
    }
    if (slice.length < READ_ROWS) return rows;
    after = Number(slice[slice.length - 1].revision);
    await yieldToEventLoop();
  }
}

/** Writes one bounded batch; false when the session started running meanwhile. */
async function writeBatch(
  store: HostStore,
  id: string,
  batch: Rewrite[],
  result: EventCompactionResult,
): Promise<boolean> {
  const started = monotonicNow();
  const counted = await store.db.storeScope(() =>
    withShortBusyTimeout(
      store.db,
      async () => {
        const generation = (await store.sessionStateMetadata(id))?.authorityGeneration;
        return store.withAuthorityGeneration(id, generation, async () => {
          if (await isRunning(store, id)) return undefined;
          const update = store.db.prepare(
            "UPDATE events SET payload=? WHERE session_id=? AND revision=? AND payload=?",
          );
          const done: Rewrite[] = [];
          // A row that retention trimmed since it was read no longer matches and is left alone.
          for (const row of batch)
            if (Number((await update.run(row.after, id, row.revision, row.before)).changes))
              done.push(row);
          return done;
        });
      },
      5000,
    ),
  );
  if (!counted) return false;
  for (const row of counted) {
    result.rewrittenRows++;
    result.removedEvents += row.removed;
    result.bytesAfter -= Buffer.byteLength(row.before) - Buffer.byteLength(row.after);
  }
  result.longestBatchMs = Math.max(result.longestBatchMs, elapsedSince(started));
  return true;
}

/**
 * Compacts every session's event log, one bounded transaction at a time. Idempotent, and safe to
 * run again after an interruption: batches commit in revision order and the update that replaces
 * a removed one is always still in the log. Does not shrink the database file.
 */
export async function compactSupersededToolUpdates(
  store: HostStore,
  options: EventCompactionOptions = {},
): Promise<EventCompactionResult> {
  const batchRows = options.batchRows ?? EVENT_COMPACTION_BATCH_ROWS;
  if (!Number.isSafeInteger(batchRows) || batchRows < 1)
    throw new Error("Invalid compaction batch size");
  const result: EventCompactionResult = {
    applied: options.apply === true,
    sessions: 0,
    skippedRunning: [],
    skippedFenced: [],
    failed: [],
    compactedSessions: 0,
    removedEvents: 0,
    rewrittenRows: 0,
    bytesBefore: 0,
    bytesAfter: 0,
    longestBatchMs: 0,
  };
  for (let after = ""; ;) {
    const found = await store.db.storeScope(() =>
      store.db
        .prepare(
          "SELECT session_id FROM events WHERE session_id>? ORDER BY session_id, revision LIMIT 1",
        )
        .get(after),
    );
    if (!found) return result;
    const id = String(found.session_id);
    after = id;
    result.sessions++;
    await yieldToEventLoop();
    const running = await store.db.storeScope(() => isRunning(store, id));
    const rows = await readRows(store, id);
    const bytes = rows.reduce((sum, row) => sum + Buffer.byteLength(row.payload), 0);
    result.bytesBefore += bytes;
    result.bytesAfter += bytes;
    if (running) {
      result.skippedRunning.push(id);
      continue;
    }
    let rewrites: Rewrite[];
    try {
      for (let index = 0; index < rows.length; index++) {
        rows[index].events = batchEvents(rows[index].payload);
        if (index % READ_ROWS === READ_ROWS - 1) await yieldToEventLoop();
      }
      rewrites = await planSession(rows);
    } catch (error) {
      // The name only: parser messages quote the stored text.
      result.failed.push({
        sessionId: id,
        error: error instanceof Error ? error.name : "Error",
      });
      continue;
    }
    if (!rewrites.length) continue;
    if (!result.applied) {
      for (const row of rewrites) {
        result.rewrittenRows++;
        result.removedEvents += row.removed;
        result.bytesAfter -= Buffer.byteLength(row.before) - Buffer.byteLength(row.after);
      }
      result.compactedSessions++;
      continue;
    }
    const rewritten = result.rewrittenRows;
    try {
      for (let start = 0; start < rewrites.length; start += batchRows) {
        if (!(await writeBatch(store, id, rewrites.slice(start, start + batchRows), result))) {
          result.skippedRunning.push(id);
          break;
        }
        await options.afterBatch?.(id);
        await yieldToEventLoop();
      }
    } catch (error) {
      if (!(error instanceof HostAuthorityFenceError)) throw error;
      result.skippedFenced.push(id);
    }
    if (result.rewrittenRows > rewritten) result.compactedSessions++;
  }
}
