import type { HarnessEvent } from "../../src/integrations/harness/core/types";
import type { Session } from "../../src/features/sessions/model/session";
import {
  applyHarnessEvents,
  isSupersededToolUpdate,
  isToolOutputOnlyUpdate,
  nextToolBaseline,
} from "../../src/integrations/harness/core/apply";
import { changedBlocks } from "../../src/features/sessions/model/blockChanges";
import type { LiveBatch } from "../sessions/live-batch-recovery";

// Streamed output is written in batches. Anything a user may need to act on
// (approvals, questions, errors, completion) is written immediately.
export const FLUSH_MS = 120;
export const BATCHED = new Set<string>([
  "message.delta",
  "reasoning.delta",
  "tool.updated",
  "agent.step",
  "status",
  "context",
]);

/**
 * Live tool output revisions in a row before one is written after all (about two minutes
 * of uninterrupted output at one per flush window). It bounds what a crash can lose.
 */
export const LIVE_REVISION_LIMIT = 1024;
/**
 * Revisions crash recovery skips: covers the live revisions a crash can lose, plus the
 * write they wait for and the streamed text of an unwritten checkpoint, with margin.
 */
export const RECOVERY_REVISION_GAP = 4 * LIVE_REVISION_LIMIT;

/** One provider event waiting for its session's operation turn. */
export type PendingEvent = {
  runId: string;
  event: HarnessEvent;
  observedAt: number;
  /** Runs before the event is applied (accepted replay acknowledgements). */
  before?: () => Promise<void>;
};

type DeltaEvent = Extract<HarnessEvent, { type: "message.delta" | "reasoning.delta" }>;
export type DeltaItem = PendingEvent & { event: DeltaEvent };

/** Streaming text: its only side effect besides the transcript is `before`. */
export function isPlainDelta(item: PendingEvent): item is DeltaItem {
  return item.event.type === "message.delta" || item.event.type === "reasoning.delta";
}

/** Length of the run of plain deltas of one run id starting at `from`. */
export function plainDeltaRun(items: readonly PendingEvent[], from: number): number {
  let end = from;
  while (end < items.length && isPlainDelta(items[end]) && items[end].runId === items[from].runId)
    end++;
  return end - from;
}

/**
 * Number of command-output updates starting at `from` that the update after each
 * one replaces. A running command sends one update per chunk, each carrying the
 * whole tail so far, so only the last update of the run changes the transcript.
 */
export function supersededToolUpdateRun(items: readonly PendingEvent[], from: number): number {
  let end = from;
  while (end + 1 < items.length && items[end + 1].runId === items[from].runId) {
    const event = items[end].event;
    if (event.type !== "tool.updated" || !isSupersededToolUpdate(event, items[end + 1].event))
      break;
    end++;
  }
  return end - from;
}

/**
 * True when `event` only replaces the output of a running tool call of `live`. Such an
 * update reaches memory and subscribers but is never written by itself: no event row, no
 * block write, no store checkpoint. The next persisted event carries the latest output.
 */
export function isLiveToolOutput(live: LiveBatch, event: HarnessEvent): boolean {
  return (
    event.type === "tool.updated" &&
    isToolOutputOnlyUpdate(live.toolBaselines?.get(event.callId), event)
  );
}

/** Keeps the tool fields of each running call; a call that ended is released. */
export function trackToolBaseline(live: LiveBatch, event: HarnessEvent): void {
  if (event.type !== "tool.started" && event.type !== "tool.updated") return;
  const next = nextToolBaseline(live.toolBaselines?.get(event.callId), event);
  if (next) (live.toolBaselines ??= new Map()).set(event.callId, next);
  else live.toolBaselines?.delete(event.callId);
}

/** The first change no save carried yet starts the batch a revision conflict rebases. */
export function markUnsaved(live: LiveBatch): void {
  if (!live.events.length && !live.volatile) live.base = live.value;
}

/**
 * Apply a burst of deltas with one transcript copy. `events` holds what the
 * sequential path would have recorded: events with text, or all when the
 * transcript changed. `lastActivityAt` is the newest observation with text.
 */
export function applyDeltaBurst(
  session: Session,
  items: readonly DeltaItem[],
): { session: Session; events: HarnessEvent[]; lastActivityAt?: number } {
  const next = applyHarnessEvents(
    session,
    items.map((item) => item.event),
  );
  const changed = next !== session;
  const kept = items.filter((item) => changed || item.event.text.length > 0);
  const active = items.filter((item) => item.event.text.length > 0);
  return {
    session: next,
    events: kept.map((item) => item.event),
    lastActivityAt: active.length ? Math.max(...active.map((item) => item.observedAt)) : undefined,
  };
}

/** Records an applied burst on the running turn; false when nothing changed. */
function recordDeltaBurst(live: LiveBatch, runId: string, items: readonly DeltaItem[]): boolean {
  const burst = applyDeltaBurst(live.value.session, items);
  if (!burst.events.length) return false;
  if (live.blockChanges) {
    const changed = changedBlocks(live.value.session.blocks, burst.session.blocks);
    if (changed === undefined) live.blockChanges = undefined;
    else for (const [blockId, block] of changed) live.blockChanges.set(blockId, block);
  }
  markUnsaved(live);
  const previous = live.value.runActivity;
  const seen = previous?.runId === runId ? previous.lastActivityAt : 0;
  live.value = {
    ...live.value,
    session: burst.session,
    ...(burst.lastActivityAt === undefined
      ? {}
      : { runActivity: { runId, lastActivityAt: Math.max(burst.lastActivityAt, seen) } }),
  };
  live.events.push(...burst.events);
  return true;
}

/** Events queued for a session; the first one of a burst starts the drain. */
export class PendingEvents {
  private readonly queues = new Map<string, PendingEvent[]>();

  /** True when the caller must queue a drain, false when one is already waiting. */
  add(id: string, item: PendingEvent): boolean {
    const queue = this.queues.get(id);
    if (queue) queue.push(item);
    else this.queues.set(id, [item]);
    return !queue;
  }

  take(id: string): PendingEvent[] {
    const queue = this.queues.get(id) ?? [];
    this.queues.delete(id);
    return queue;
  }
}

type DrainHooks = {
  live: () => LiveBatch | undefined;
  assertAuthority: (generation: number | undefined) => Promise<unknown>;
  applyOne: (item: PendingEvent) => Promise<void>;
  /** A burst changed the transcript. */
  recorded: (runId: string) => void;
};

/**
 * Applies queued events in order. Consecutive deltas are one burst: one authority
 * check, one hook run and one transcript copy. Consecutive output updates of one
 * command apply as their last one. A failing event does not drop the rest; the
 * first failure is rethrown after everything was attempted.
 */
export async function drainPendingEvents(
  items: readonly PendingEvent[],
  hooks: DrainHooks,
): Promise<void> {
  let failure: { error: unknown } | undefined;
  for (let index = 0; index < items.length;) {
    const item = items[index];
    const count = isPlainDelta(item)
      ? plainDeltaRun(items, index)
      : supersededToolUpdateRun(items, index) + 1;
    index += count;
    try {
      const live = hooks.live();
      if (!live || live.value.runId !== item.runId) continue;
      await hooks.assertAuthority(live.value.authorityGeneration);
      const run = items.slice(index - count, index);
      // The same hook rides on every event of a turn; once per run is enough.
      for (const before of new Set(run.map((entry) => entry.before))) await before?.();
      if (!isPlainDelta(item)) {
        await hooks.applyOne(run[run.length - 1]);
        continue;
      }
      const burst = run.filter(isPlainDelta);
      const current = hooks.live();
      if (current?.value.runId === item.runId && current.value.status === "running")
        if (recordDeltaBurst(current, item.runId, burst)) hooks.recorded(item.runId);
    } catch (error) {
      failure ??= { error };
    }
  }
  if (failure) throw failure.error;
}
