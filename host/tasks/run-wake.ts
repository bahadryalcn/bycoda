import { setTimeout as delay } from "node:timers/promises";
import { errorMessage } from "../sessions/sessionRuns";
import type { TaskContext } from "./context";

const REMEMBERED_RUNS = 512;
/** `waitForRun` returns at once for a turn that is accepted but not yet installed; ask again. */
const RECHECK_MS = 100;
const MAX_RECHECKS = 50;

/** Whether the stored session still shows this run as running. */
async function running(context: TaskContext, sessionId: string, runId: string): Promise<boolean> {
  const stored = await context.store.session(sessionId).catch(() => undefined);
  return stored?.runId === runId && stored.status === "running";
}

async function untilRunEnds(context: TaskContext, sessionId: string, runId: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    // A run that is not (or no longer) the session's active turn rejects: it has ended either way.
    await context.waitRecoveryRun!(sessionId, runId).catch(() => undefined);
    if (context.closing || !(await running(context, sessionId, runId))) return;
    // Still stored as running: either the turn is not installed yet, or the record is stale.
    // The first is brief; a stale record is the scheduler pass's to settle, so stop waiting.
    if (attempt >= MAX_RECHECKS || (attempt > 0 && !context.activeRecoveryRun?.(sessionId))) return;
    await delay(RECHECK_MS);
  }
}

/**
 * Asks for one scheduler pass when the session run behind an active task or its reviewer ends,
 * so a finished run is settled, and the work waiting on it starts, without waiting for the
 * 30 s timer. Each run is watched once: a pass that finds the task still unsettled does not
 * watch the already finished run again, so this can never loop.
 */
export function wakeWhenRunEnds(
  context: TaskContext,
  run: { sessionId?: string; runId?: string },
): void {
  const { sessionId, runId } = run;
  if (!sessionId || !runId || !context.waitRecoveryRun || context.closing) return;
  const key = JSON.stringify([sessionId, runId]);
  if (context.runWakes.has(key)) return;
  context.runWakes.add(key);
  if (context.runWakes.size > REMEMBERED_RUNS)
    context.runWakes.delete(context.runWakes.values().next().value!);
  void untilRunEnds(context, sessionId, runId)
    .then(() => (context.closing ? undefined : context.wake()))
    .catch((error) => console.error("Task scheduling failed:", errorMessage(error)));
}
