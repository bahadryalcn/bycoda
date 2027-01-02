import type { HostTask, TaskStatus } from "./hostTasks";
import { NO_VERDICT } from "../../../shared/model/host-contracts/task-findings";
import { taskAwaitsRestart } from "../../../shared/model/host-contracts/task-stop";
export { NO_VERDICT };
/** Shared task rules. This module has no desktop or native runtime dependencies. */

/** Where the user may move a task from each status. Running or verifying to
 * blocked stops the run; anything to queued runs the task again in a fresh
 * session; review to done merges an isolated task's branch. A to-do item
 * goes to done when the owner did it by hand, and a queued task goes back to
 * to-do only while it has not started. */
export const TASK_MOVES: Record<TaskStatus, readonly TaskStatus[]> = {
  todo: ["queued", "done"],
  queued: ["todo"],
  running: ["blocked"],
  verifying: ["blocked"],
  review: ["done", "queued"],
  done: ["queued", "todo"],
  blocked: ["queued", "todo"],
};

export function canMoveTask(from: TaskStatus, to: TaskStatus, crewRunId?: string): boolean {
  return !(crewRunId && to === "done") && TASK_MOVES[from].includes(to);
}

/** A task can be edited while nothing has run or is running for it. */
export function canEditTask(status: TaskStatus): boolean {
  return status === "todo" || status === "queued" || status === "blocked";
}

/** Initial failed review plus the review of its one automatic repair. A task
 * whose worker succeeded then finishes with owner notices (completedWithFindings)
 * instead of blocking; only tasks that still end blocked need new instructions. */
export const MAX_TASK_REPAIR_ATTEMPTS = 1;
export const MAX_TASK_REVIEW_FAILURES = MAX_TASK_REPAIR_ATTEMPTS + 1;

export const TASK_INPUT_REQUIRED =
  "Update the task description before retrying: explain what changed, provide the missing evidence, or revise the requirement.";

export function taskReviewFailureCount(task: HostTask): number {
  if (task.reviewFailureCount !== undefined) return task.reviewFailureCount;
  // Older hosts reset repairAttempts on Retry. Recover the budget from history.
  const history = task.attemptHistory ?? [];
  let failures = 0;
  for (let index = history.length - 1; index >= 0; index--) {
    if (history[index].verdict === "pass") break;
    if (history[index].verdict === "fail") failures++;
  }
  return failures;
}

export function taskRequiresInstructions(task: HostTask): boolean {
  if (canTakeOverBlockedTask(task)) return false;
  // Only the scheduler queues a takeover; manual retries are checked while blocked.
  if (task.status === "queued" && task.blockedTakeover) return false;
  return (
    ["blocked", "todo", "queued"].includes(task.status) &&
    Boolean(
      (task.status === "blocked" &&
        (task.stop?.code === "repair_exhausted" || task.stop?.code === "input_required")) ||
      task.blockedTakeover ||
      (task.status !== "queued" && (task.repairAttempts ?? 0) >= MAX_TASK_REPAIR_ATTEMPTS) ||
      taskReviewFailureCount(task) >= MAX_TASK_REVIEW_FAILURES,
    )
  );
}

export function canTakeOverBlockedTask(
  task: HostTask & { blockedTakeoverSupported?: boolean },
): boolean {
  if (task.blockedTakeoverSupported === false) return false;
  if (
    task.status !== "blocked" ||
    task.stop?.code !== "run_failed" ||
    taskAwaitsRestart(task) ||
    (task.repairAttempts ?? 0) >= MAX_TASK_REPAIR_ATTEMPTS ||
    taskReviewFailureCount(task) >= MAX_TASK_REVIEW_FAILURES ||
    task.blockedTakeover ||
    !task.sessionId
  )
    return false;
  const review = task.verification?.review;
  const command = task.verification?.command;
  return Boolean(
    (task.stop.phase === "review" && review?.verdict === "fail" && review.note !== NO_VERDICT) ||
    (task.stop.phase === "check" &&
      command &&
      !command.timedOut &&
      command.exitCode !== null &&
      command.exitCode !== 0),
  );
}

/** The task has a branch of its own that has not been merged. */
export function hasUnmergedBranch(task: Pick<HostTask, "branch" | "merged">): boolean {
  return Boolean(task.branch) && !task.merged;
}

/** A queued task can only return to To do before anything has run or created a branch for it. */
export function canReturnToTodo(
  task: Pick<HostTask, "status" | "sessionId" | "startedAt" | "branch" | "merged">,
): boolean {
  return (
    task.status !== "queued" || (!task.sessionId && !task.startedAt && !hasUnmergedBranch(task))
  );
}

/** Remove dependents before their prerequisites, within one host's explicit selection. */
export function orderTasksForDeletion<T extends Pick<HostTask, "id" | "dependsOn">>(
  tasks: readonly T[],
): T[] {
  const dependents = new Map<string, T[]>();
  for (const task of tasks)
    for (const id of task.dependsOn ?? []) {
      const rows = dependents.get(id) ?? [];
      rows.push(task);
      dependents.set(id, rows);
    }
  const visited = new Set<string>();
  const ordered: T[] = [];
  const visit = (task: T) => {
    if (visited.has(task.id)) return;
    visited.add(task.id);
    for (const dependent of dependents.get(task.id) ?? []) visit(dependent);
    ordered.push(task);
  };
  for (const task of tasks) visit(task);
  return ordered;
}
