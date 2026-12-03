import { elapsedSince, isoTimestamp, monotonicNow } from "../../src/shared/lib/time/timestamps";
import type { HostStore } from "../store";
import {
  compactionStep,
  compactSessionEvents,
  emptyCompactionStats,
  nextEventSession,
  yieldToEventLoop,
  type EventCompactionStats,
  type StepStats,
} from "./event-compaction";
import { withShortBusyTimeout } from "./short-busy-timeout";

/** Metadata row with the background compaction's progress; a new rule gets a new key. */
export const EVENT_COMPACTION_PROGRESS_KEY = "eventCompaction.v1";
/** Well after start-up, whose own work holds the database queue for up to seconds. */
export const EVENT_COMPACTION_FIRST_DELAY_MS = 5 * 60 * 1000;
/** How long a paused run waits before it looks for a quiet Host again. */
export const EVENT_COMPACTION_RESUME_DELAY_MS = 60 * 1000;
/** Starts on which a skipped session is tried again before it is left as it is. */
export const EVENT_COMPACTION_MAX_ATTEMPTS = 3;
/** Free pages released per step at first; adapted to keep a step within the budget. */
export const VACUUM_STEP_PAGES = 128;
const VACUUM_STEP_MIN_PAGES = 16;
const VACUUM_STEP_MAX_PAGES = 512;
const STEP_BUDGET_MS = 25;
/** The free list is short enough to leave to page reuse. */
export const VACUUM_SHORT_FREELIST = 256;

export type EventCompactionProgress = {
  /** Host starts that ran the task. */
  run: number;
  /** Scan cursor: the last session id done. */
  after?: string;
  scanned?: true;
  /** Sessions skipped (running, fenced, failed check, unreadable), tried again on a later start. */
  retry: Record<string, { attempts: number; run: number }>;
  /** Space freed by compaction still waits for the incremental vacuum. */
  vacuum?: true;
  /** Set once everything is done; the task never scans this database again. */
  completedAt?: string;
};

export type EventCompactionRun = {
  state: "completed" | "waiting" | "paused" | "stopped" | "alreadyCompleted";
  stats: EventCompactionStats;
  /** Sessions that ran out of attempts this run. */
  abandoned: number;
  vacuum?: { pages: number; steps: number; fileBefore: number; fileAfter: number };
  durationMs: number;
};

export type EventCompactionControl = {
  /** The Host is closing. */
  stopped: () => boolean;
  /** No turn runs and no session state waits to be written. */
  quiet?: () => Promise<boolean>;
  /** The first run of this Host start counts a new attempt for skipped sessions. */
  newStart: boolean;
  now?: () => number;
  batchRows?: number;
  batchBytes?: number;
  afterBatch?: (sessionId: string) => void | Promise<void>;
};

const freshProgress = (): EventCompactionProgress => ({ run: 0, retry: {} });

function parseProgress(value: unknown): EventCompactionProgress | undefined {
  if (typeof value !== "string") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }
  const record = parsed as Partial<EventCompactionProgress> | null;
  if (
    !record ||
    typeof record !== "object" ||
    !Number.isSafeInteger(record.run) ||
    (record.after !== undefined && typeof record.after !== "string") ||
    !record.retry ||
    typeof record.retry !== "object" ||
    Object.values(record.retry).some(
      (entry) =>
        !entry || !Number.isSafeInteger(entry.attempts) || !Number.isSafeInteger(entry.run),
    )
  )
    return undefined;
  return {
    run: record.run!,
    retry: record.retry,
    ...(record.after !== undefined ? { after: record.after } : {}),
    ...(record.scanned ? { scanned: true as const } : {}),
    ...(record.vacuum ? { vacuum: true as const } : {}),
    ...(typeof record.completedAt === "string" ? { completedAt: record.completedAt } : {}),
  };
}

export async function readEventCompactionProgress(
  store: HostStore,
  stats = { longestStepMs: 0, slowSteps: 0, steps: 0 },
): Promise<EventCompactionProgress | undefined> {
  const row = await compactionStep(store, stats, () =>
    store.db.prepare("SELECT value FROM metadata WHERE key = ?").get(EVENT_COMPACTION_PROGRESS_KEY),
  );
  if (!row) return undefined;
  const progress = parseProgress(row.value);
  // A damaged row starts over: every step is idempotent.
  if (!progress) console.warn("Host event log compaction progress was unreadable; starting over.");
  return progress ?? freshProgress();
}

async function saveProgress(store: HostStore, stats: StepStats, progress: EventCompactionProgress) {
  await compactionStep(store, stats, () =>
    withShortBusyTimeout(store.db, () =>
      store.db
        .prepare("INSERT OR REPLACE INTO metadata (key, value) VALUES (?, ?)")
        .run(EVENT_COMPACTION_PROGRESS_KEY, JSON.stringify(progress)),
    ),
  );
}

/** No turn runs anywhere and every session state is written. Shells do not count: they can run
 * for days; their sessions are skipped instead. */
export async function hostQuietForCompaction(
  store: HostStore,
  stats = { longestStepMs: 0, slowSteps: 0, steps: 0 },
): Promise<boolean> {
  if (store.pendingSessionValues().length) return false;
  return !(await compactionStep(store, stats, () =>
    store.db.prepare("SELECT 1 FROM session_state WHERE status='running' LIMIT 1").get(),
  ));
}

async function pragmaNumber(store: HostStore, name: string) {
  const row = await store.db.prepare(`PRAGMA ${name}`).get();
  return Number(row && Object.values(row)[0]);
}

/**
 * Returns free pages to the file system in small `incremental_vacuum` steps until the free list
 * is short, then truncates the WAL. A step's page count halves when it took more than half the
 * budget and doubles when it took less than a quarter. Never a full VACUUM. A database without
 * `auto_vacuum=INCREMENTAL` keeps its free pages for reuse.
 */
export async function releaseFreePages(
  store: HostStore,
  stats: StepStats,
  shouldPause: () => Promise<boolean>,
): Promise<{ done: boolean; pages: number; steps: number; fileBefore: number; fileAfter: number }> {
  const size = () =>
    compactionStep(store, stats, async () => ({
      mode: await pragmaNumber(store, "auto_vacuum"),
      bytes: (await pragmaNumber(store, "page_count")) * (await pragmaNumber(store, "page_size")),
      free: await pragmaNumber(store, "freelist_count"),
    }));
  const before = await size();
  const result = {
    done: false,
    pages: 0,
    steps: 0,
    fileBefore: before.bytes,
    fileAfter: before.bytes,
  };
  if (before.mode !== 2) return { ...result, done: true };
  let free = before.free;
  let pages = VACUUM_STEP_PAGES;
  while (free > VACUUM_SHORT_FREELIST) {
    if (await shouldPause()) return result;
    const step = await compactionStep(
      store,
      stats,
      () =>
        withShortBusyTimeout(store.db, async () => {
          const started = monotonicNow();
          await store.db.prepare(`PRAGMA incremental_vacuum(${pages})`).all();
          return { ms: elapsedSince(started), free: await pragmaNumber(store, "freelist_count") };
        }),
      "vacuum",
    );
    result.steps++;
    if (step.free >= free) break;
    result.pages += free - step.free;
    free = step.free;
    if (step.ms > STEP_BUDGET_MS / 2) pages = Math.max(VACUUM_STEP_MIN_PAGES, pages >> 1);
    else if (step.ms < STEP_BUDGET_MS / 4) pages = Math.min(VACUUM_STEP_MAX_PAGES, pages << 1);
    await yieldToEventLoop();
    // Checkpoint the moved pages in a step of their own, so the automatic checkpoint never
    // lands inside a vacuum step and the final truncation finds the WAL nearly empty.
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
  if (await shouldPause()) return result;
  // The checkpoints kept the WAL small during the steps, so truncating it is short too.
  await compactionStep(
    store,
    stats,
    () =>
      withShortBusyTimeout(store.db, () =>
        store.db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get(),
      ),
    "checkpoint",
  );
  return { ...result, done: true, fileAfter: (await size()).bytes };
}

/**
 * One run of the background compaction: scans sessions in id order from the stored cursor, then
 * retries sessions skipped on earlier starts, then releases the freed pages. Pauses as soon as a
 * turn starts and leaves the cursor at the last finished session; a completed database is never
 * scanned again. See docs/reference/host-runtime.md.
 */
export async function runEventCompaction(
  store: HostStore,
  control: EventCompactionControl,
): Promise<EventCompactionRun> {
  const started = monotonicNow();
  const stats = emptyCompactionStats();
  let abandoned = 0;
  const quiet = control.quiet ?? (() => hostQuietForCompaction(store, stats));
  const shouldPause = async () => control.stopped() || !(await quiet());
  const end = (state: EventCompactionRun["state"], vacuum?: EventCompactionRun["vacuum"]) => ({
    state,
    stats,
    abandoned,
    ...(vacuum ? { vacuum } : {}),
    durationMs: elapsedSince(started),
  });
  const paused = () => end(control.stopped() ? "stopped" : "paused");
  const progress = (await readEventCompactionProgress(store, stats)) ?? freshProgress();
  if (progress.completedAt) return end("alreadyCompleted");
  if (control.newStart) {
    progress.run++;
    await saveProgress(store, stats, progress);
  }
  const options = {
    apply: true,
    shouldPause,
    ...(control.batchRows ? { batchRows: control.batchRows } : {}),
    ...(control.batchBytes ? { batchBytes: control.batchBytes } : {}),
    ...(control.afterBatch ? { afterBatch: control.afterBatch } : {}),
  };
  const compact = async (id: string) => {
    try {
      return await compactSessionEvents(store, id, stats, options);
    } catch (error) {
      // A busy or failing write leaves the session for a later start; the name only, since
      // SQLite and parser messages can quote stored text.
      stats.failed.push({ sessionId: id, error: error instanceof Error ? error.name : "Error" });
      return "error" as const;
    }
  };
  const settle = (id: string, outcome: string, entry?: { attempts: number }) => {
    if (outcome === "compacted") progress.vacuum = true;
    if (outcome === "compacted" || outcome === "unchanged") {
      delete progress.retry[id];
      return;
    }
    const attempts = (entry?.attempts ?? 0) + 1;
    if (attempts >= EVENT_COMPACTION_MAX_ATTEMPTS) {
      delete progress.retry[id];
      abandoned++;
    } else progress.retry[id] = { attempts, run: progress.run };
  };
  while (!progress.scanned) {
    if (await shouldPause()) return paused();
    const id = await nextEventSession(store, progress.after ?? "", stats);
    if (id === undefined) {
      progress.scanned = true;
      delete progress.after;
    } else {
      const outcome = await compact(id);
      if (outcome === "paused") return paused();
      settle(id, outcome, progress.retry[id]);
      progress.after = id;
    }
    await saveProgress(store, stats, progress);
    await yieldToEventLoop();
  }
  for (const [id, entry] of Object.entries(progress.retry)) {
    if (entry.run >= progress.run) continue;
    if (await shouldPause()) return paused();
    const outcome = await compact(id);
    if (outcome === "paused") return paused();
    settle(id, outcome, entry);
    await saveProgress(store, stats, progress);
    await yieldToEventLoop();
  }
  let vacuum: EventCompactionRun["vacuum"];
  // Also before completion when this run freed nothing: `compact-events` may have.
  if (progress.vacuum || !Object.keys(progress.retry).length) {
    const released = await releaseFreePages(store, stats, shouldPause);
    vacuum = {
      pages: released.pages,
      steps: released.steps,
      fileBefore: released.fileBefore,
      fileAfter: released.fileAfter,
    };
    if (!released.done) return { ...paused(), vacuum };
    delete progress.vacuum;
  }
  if (Object.keys(progress.retry).length) {
    await saveProgress(store, stats, progress);
    return end("waiting", vacuum);
  }
  const now = control.now?.() ?? Date.now();
  // Only its presence matters; an unreadable clock still completes the run.
  progress.completedAt = isoTimestamp(now) ?? "completed";
  await saveProgress(store, stats, progress);
  return end("completed", vacuum);
}

/** One line, ids and numbers only. */
export function describeEventCompactionRun(run: EventCompactionRun): string {
  const { stats } = run;
  const vacuum = run.vacuum
    ? ` vacuumPages=${run.vacuum.pages} vacuumSteps=${run.vacuum.steps} file=${run.vacuum.fileBefore}->${run.vacuum.fileAfter}`
    : "";
  return (
    `Host event log compaction ${run.state}: sessions=${stats.sessions} compacted=${stats.compactedSessions} ` +
    `removedEvents=${stats.removedEvents} bytesRemoved=${stats.bytesRemoved} ` +
    `skipped=${stats.skippedRunning.length + stats.skippedFenced.length} failedCheck=${stats.failedCheck.length} ` +
    `failed=${stats.failed.length} abandoned=${run.abandoned}${vacuum} ` +
    `durationMs=${Math.round(run.durationMs)} longestStepMs=${Math.round(stats.longestStepMs)} longestStep=${stats.longestStep ?? "none"} slowSteps=${stats.slowSteps}/${stats.steps}`
  );
}

/**
 * Starts the background compaction some minutes after Host start and continues it whenever the
 * Host is quiet again, until the database is marked completed. A stopped Host continues on its
 * next start from the stored progress.
 */
export function scheduleEventCompaction(
  store: HostStore,
  delays = { first: EVENT_COMPACTION_FIRST_DELAY_MS, resume: EVENT_COMPACTION_RESUME_DELAY_MS },
  log: (line: string) => void = console.info,
) {
  let stopped = false;
  let newStart = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = (delay: number) => {
    timer = setTimeout(() => {
      timer = undefined;
      const control = { stopped: () => stopped, newStart };
      newStart = false;
      runEventCompaction(store, control)
        .then((run) => {
          if (run.state === "alreadyCompleted") return;
          // A run that paused before it finished anything is not worth a line.
          if (run.state !== "paused" || run.stats.sessions || run.stats.rewrittenRows || run.vacuum)
            log(describeEventCompactionRun(run));
          if (run.state === "paused" && !stopped) schedule(delays.resume);
        })
        .catch((error: unknown) => {
          // Retried on the next start from the stored progress.
          if (!stopped) console.warn("Host event log compaction failed:", error);
        });
    }, delay);
    timer.unref?.();
  };
  schedule(delays.first);
  return {
    stop() {
      stopped = true;
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
