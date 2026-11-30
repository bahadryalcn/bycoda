/**
 * Moving a running subagent to the background when the owner steers, so the steer is read at the
 * next step instead of after the subagent returns (another coding tool does the same). Claude Code answers
 * the control request `{ subtype: "background_tasks", tool_use_id }` by returning the blocking
 * Agent call at once with a "running in the background" result; the task keeps running and ends in
 * a `task_notification`. A foreground command is never moved.
 */

/** The longest a steer waits for the CLI to answer every move request. */
export const BACKGROUND_MOVE_TIMEOUT_MS = 5_000;

/** The wait in use; tests shorten it. */
export const moveLimit = { ms: BACKGROUND_MOVE_TIMEOUT_MS };

export type MovableTask = {
  taskId: string;
  toolUseId?: string;
  taskType?: string;
  backgrounded: boolean;
  /** Spawned from inside another subagent. */
  nested: boolean;
  /** A move request is out and unanswered. */
  moveRequested?: boolean;
};

/** The subagents a steer moves: top-level, foreground, with a call to answer, not already asked. */
export function foregroundSubagents<T extends MovableTask>(tasks: Iterable<T>): T[] {
  const targets: T[] = [];
  for (const task of tasks) {
    if (task.taskType !== "local_agent" || !task.toolUseId) continue;
    if (task.backgrounded || task.nested || task.moveRequested) continue;
    targets.push(task);
  }
  return targets;
}

/** Claude Code reports `backgrounded` only when it did not move the task. */
export function moveAnswered(payload: Record<string, unknown> | null | undefined): boolean {
  return payload?.backgrounded !== false;
}
