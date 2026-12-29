import { type HostTask } from "../../src/features/tasks/model/hostTasks";
import { hasShellPhysicalOwner } from "../execution/shell-ownership";
import { sessionRunState } from "../sessions/sessionRuns";
import { blockedTask } from "./recovery";
import { restartHold } from "./stop-reasons";
import type { HostEpic } from "../../src/features/tasks/model/hostEpics";
import type { TaskContext } from "./context";
import { readTaskRuntimeBudget } from "../work/runtime-budget";
export async function epicExecutionAllowed(
  context: TaskContext,
  epicId?: string,
): Promise<boolean> {
  await context.ready;
  return (
    !context.closing &&
    (!epicId ||
      (!context.pausedEpics.has(epicId) &&
        (!context.assistantEpicAdmission || (await context.assistantEpicAdmission(epicId)))))
  );
}

export async function setEpicPaused(
  context: TaskContext,
  epicId: string,
  paused: boolean,
): Promise<void> {
  await context.ready;
  await context.store.transaction(async () => {
    if (paused)
      await context.store.db
        .prepare("INSERT OR IGNORE INTO task_goal_holds(goal_id) VALUES (?)")
        .run(epicId);
    else await context.store.db.prepare("DELETE FROM task_goal_holds WHERE goal_id=?").run(epicId);
    await context.publishEpicPause(epicId);
  }, "critical");
}

export async function syncEpicPauseReason(
  context: TaskContext,
  reason: "assistant-budget" | "assistant-hours",
  epicIds: readonly string[],
): Promise<void> {
  if (reason !== "assistant-budget" && reason !== "assistant-hours")
    throw new Error("Unsupported epic pause reason.");
  await context.ready;
  await context.store.db.scope(async () => {
    const current = new Set(
      (
        await context.store.db
          .prepare("SELECT goal_id FROM task_goal_reason_holds WHERE reason=?")
          .all(reason)
      ).map((row) => String(row.goal_id)),
    );
    const desired = new Set(epicIds);
    const added = [...desired].filter((id) => !current.has(id));
    const removed = [...current].filter((id) => !desired.has(id));
    if (!added.length && !removed.length) return;
    await context.store.transaction(async () => {
      const insert = context.store.db.prepare(
        "INSERT INTO task_goal_reason_holds(goal_id,reason) VALUES (?,?)",
      );
      const remove = context.store.db.prepare(
        "DELETE FROM task_goal_reason_holds WHERE goal_id=? AND reason=?",
      );
      for (const id of added) await insert.run(id, reason);
      for (const id of removed) await remove.run(id, reason);
      for (const id of [...added, ...removed]) await context.publishEpicPause(id);
    }, "critical");
  });
}

export async function publishEpicPause(context: TaskContext, epicId: string): Promise<void> {
  const held = !!(await context.store.db
    .prepare(
      "SELECT goal_id FROM task_goal_holds WHERE goal_id=? UNION SELECT goal_id FROM task_goal_reason_holds WHERE goal_id=? UNION SELECT goal_id FROM task_goal_deletion_holds WHERE goal_id=? LIMIT 1",
    )
    .get(epicId, epicId, epicId));
  context.store.afterCommit(() => {
    if (held) context.pausedEpics.add(epicId);
    else context.pausedEpics.delete(epicId);
  });
}

export async function hasRunningEpicWork(
  context: TaskContext,
  epicIds: readonly string[],
): Promise<boolean> {
  await context.ready;
  const selected = new Set(epicIds);
  return (await context.list()).some(
    (task) => task.epicId && selected.has(task.epicId) && context.jobs.has(task.id),
  );
}

export async function budgetReason(
  context: TaskContext,
  task: HostTask,
  starting = false,
): Promise<string | undefined> {
  const runtime = await readTaskRuntimeBudget(context.budgets, task);
  if (runtime.blocked) return `Task ${task.title}: ${runtime.reason}`;
  const own = await context.budgets.evaluate({ taskId: task.id }, task.budget, { starting });
  const parent = await context.budgetParent(task);
  if (parent) {
    const parentRuntime = await readTaskRuntimeBudget(context.budgets, parent);
    if (parentRuntime.blocked) return `Crew task ${parent.title}: ${parentRuntime.reason}`;
  }
  const parentLimit = parent?.budget
    ? await context.budgets.evaluate({ taskId: parent.id }, parent.budget, { starting })
    : undefined;
  const epicId = task.epicId ?? parent?.epicId;
  const epic = epicId ? await context.owningEpic(epicId) : undefined;
  const family = epic?.budget
    ? await context.budgets.evaluate({ epicId: epic.id }, epic.budget, { starting })
    : undefined;
  return own.blocked
    ? `Task ${task.title}: ${own.reasons.join(" ")}`
    : parentLimit?.blocked
      ? `Crew task ${parent!.title}: ${parentLimit.reasons.join(" ")}`
      : family?.blocked
        ? `Epic ${epic!.title}: ${family.reasons.join(" ")}`
        : undefined;
}

export async function budgetParent(
  context: TaskContext,
  task: HostTask,
): Promise<HostTask | undefined> {
  if (task.conflictParent) {
    const parent = await context.find(task.conflictParent.id);
    if (
      parent &&
      parent.createdAt === task.conflictParent.createdAt &&
      parent.workInvocationId === task.conflictParent.workInvocationId &&
      parent.conflictRecovery?.childId === task.id
    )
      return parent;
    return;
  }
  if (!task.crewRunId) return;
  const row = await context.store.db
    .prepare(
      "SELECT value FROM tasks WHERE CASE WHEN json_valid(value) THEN json_extract(value,'$.crewExecutionId') END=? LIMIT 1",
    )
    .get(task.crewRunId);
  return row ? (JSON.parse(String(row.value)) as HostTask) : undefined;
}

const sameExecutionIdentity = (expected: HostTask, actual: HostTask): boolean =>
  actual.status === expected.status &&
  actual.crewExecutionId === expected.crewExecutionId &&
  actual.runId === expected.runId &&
  actual.sessionId === expected.sessionId &&
  actual.reviewer?.runId === expected.reviewer?.runId &&
  actual.reviewer?.sessionId === expected.reviewer?.sessionId;

export async function budgetBlock(
  context: TaskContext,
  task: HostTask,
  reason: string,
  now: number,
  expected?: string,
): Promise<HostTask> {
  const stopReason = {
    code: "budget_exhausted" as const,
    message: reason,
    error: `Run budget: ${reason}`,
  };
  if (expected === undefined) return await context.block(task, stopReason, now, true);
  const blocked = await context.transaction(async () => {
    const fresh = await context.unchangedTask(task.id, expected);
    if (!fresh || !sameExecutionIdentity(task, fresh)) return undefined;
    // The stored row is verified unchanged since `expected`; write the caller's `task`
    // so computed verification, review findings, attempt history and preflight results stay intact.
    const next =
      task.reviewNotes === undefined && fresh.reviewNotes !== undefined
        ? { ...task, reviewNotes: fresh.reviewNotes }
        : task;
    const saved = await context.write(blockedTask(next, stopReason, now, true));
    return { saved, value: await context.taskValue(task.id) };
  });
  if (!blocked) return (await context.find(task.id)) ?? task;
  const { saved, value } = blocked;
  if (
    !context.store?.transactionActive &&
    saved.workspaceActivityId &&
    context.managed &&
    !context.jobs.has(saved.id) &&
    !(await hasShellPhysicalOwner(context.store, "task", saved.id))
  ) {
    const run = saved.reviewer ?? saved;
    if (
      (
        await sessionRunState(
          context.store,
          { ...run, startedAt: run.startedAt ?? saved.createdAt },
          0,
          now,
        )
      ).state === "finished"
    ) {
      await context.stopWorkspaceActivity(saved);
      await context.transaction(async () => {
        const latest = await context.unchangedTask(saved.id, value);
        if (latest && latest.workspaceActivityId === saved.workspaceActivityId)
          await context.write({ ...latest, workspaceActivityId: undefined });
      });
    }
  }
  return saved;
}

export async function updateEpicSettings(
  context: TaskContext,
  epicId: string,
  taskIds: readonly string[],
  settings: {
    autoMerge?: boolean;
    continueUntilDone?: boolean;
    maxRunMinutes?: number;
  },
): Promise<void> {
  await context.ready;
  return context.store.db.scope(async () => {
    await context.ready;

    if (!Object.keys(settings).length) return;
    for (const id of taskIds) {
      const task = await context.find(id);
      if (!task || task.epicId !== epicId || task.status === "done") continue;
      if (context.delivering.has(id))
        throw new Error("An epic task is being merged. Try again later.");
      const active = task.status === "running" || task.status === "verifying";
      const changedContinue =
        settings.continueUntilDone !== undefined &&
        Boolean(task.continueUntilDone) !== settings.continueUntilDone;
      await context.write({
        ...task,
        ...(settings.autoMerge !== undefined
          ? { autoMerge: settings.autoMerge && task.isolate !== false ? true : undefined }
          : {}),
        ...(settings.continueUntilDone !== undefined
          ? { continueUntilDone: settings.continueUntilDone || undefined }
          : {}),
        // Do not shorten a run that is already in progress.
        ...(!active && settings.maxRunMinutes !== undefined
          ? { maxRunMinutes: settings.maxRunMinutes }
          : {}),
        ...(task.status === "blocked" &&
        changedContinue &&
        !(task.stop?.code === "repair_exhausted" && task.stop.repair === "external")
          ? { stop: restartHold(context.now()) }
          : {}),
        ...(settings.continueUntilDone && !task.continueUntilDone && task.stop?.repair === "limit"
          ? { stop: restartHold(context.now()) }
          : {}),
        updatedAt: context.now(),
      });
    }
  });
}

/** Called by the epic's delete transaction: the tasks it keeps become independent board work. */
export async function detachEpic(context: TaskContext, epicId: string): Promise<void> {
  await context.ready;
  return context.store.db.scope(async () => {
    const rows = await context.store.db
      .prepare("SELECT id FROM tasks WHERE json_extract(value,'$.goalId')=?")
      .all(epicId);
    for (const row of rows) {
      const task = await context.find(String(row.id));
      if (!task || task.epicId !== epicId) continue;
      if (context.delivering.has(task.id))
        throw new Error("An epic task is being merged. Try again later.");
      const { epicId: _goalId, ...rest } = task;
      await context.write({ ...rest, updatedAt: Math.max(context.now(), task.updatedAt + 1) });
    }
  });
}

export async function owningEpic(context: TaskContext, id: string): Promise<HostEpic | undefined> {
  if (
    !(await context.store.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='goals'")
      .get())
  )
    return undefined;
  const row = await context.store.db.prepare("SELECT value FROM goals WHERE id=?").get(id);
  return row ? (JSON.parse(String(row.value)) as HostEpic) : undefined;
}
