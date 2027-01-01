import { AsyncLocalStorage } from "node:async_hooks";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { createLogger } from "../diagnostics/logger";
import { collectGitTimings, emptyGitTimings } from "../git/git-exec-pool";
import type { LaunchTiming } from "./spawn-worker";

const log = createLogger("operations");
/** An operation that takes longer than this names its stages in the log. */
export const SLOW_OPERATION_MS = 5_000;

type Operation = { stages: Map<string, number>; done: boolean };
const scope = new AsyncLocalStorage<Operation>();

/**
 * Whether a caller waits for the running work, so its processes start before screen refreshes.
 * Work that an operation left behind, such as an exit listener, is no longer waited for.
 */
export const isAwaitedOperation = () => scope.getStore()?.done === false;

/**
 * Runs work that an agent or the owner waits for. When it is slow, one warning says where the
 * time went: each `operationStage`, and the waits of the helper commands. A nested call belongs to
 * the operation around it.
 */
export async function awaitedOperation<T>(
  name: string,
  work: () => Promise<T>,
  slowMs = SLOW_OPERATION_MS,
): Promise<T> {
  if (isAwaitedOperation()) return await work();
  const startedAt = monotonicNow();
  const operation: Operation = { stages: new Map(), done: false };
  const helpers = emptyGitTimings();
  let failed = true;
  try {
    const result = await scope.run(operation, () => collectGitTimings(helpers, work));
    failed = false;
    return result;
  } finally {
    operation.done = true;
    const totalMs = elapsedSince(startedAt);
    if (totalMs >= slowMs)
      log.warn(`slow ${name}`, {
        totalMs: Math.round(totalMs),
        failed,
        // Stages that run side by side can add up to more than the total.
        ...Object.fromEntries(
          [...operation.stages].map(([stage, ms]) => [`${stage}Ms`, Math.round(ms)]),
        ),
        helperCommands: helpers.commands,
        helperQueueMs: Math.round(helpers.queueMs),
        helperLaunchWaitMs: Math.round(helpers.launchWaitMs),
        helperLaunchMs: Math.round(helpers.launchMs),
        helperRunMs: Math.round(helpers.runMs),
      });
  }
}

/** Times one named part of the operation around it; repeated parts add up. */
export async function operationStage<T>(stage: string, work: () => T | Promise<T>): Promise<T> {
  const startedAt = monotonicNow();
  try {
    return await work();
  } finally {
    addStage(stage, elapsedSince(startedAt));
  }
}

/** Adds how long a process waited for its turn and how long the system took to create it. */
export function addLaunchStage(stage: string, timing: LaunchTiming | undefined): void {
  if (!timing) return;
  addStage(`${stage}LaunchWait`, timing.waitMs);
  addStage(`${stage}Launch`, timing.launchMs);
}

function addStage(stage: string, ms: number) {
  const stages = scope.getStore()?.stages;
  stages?.set(stage, (stages.get(stage) ?? 0) + ms);
}
