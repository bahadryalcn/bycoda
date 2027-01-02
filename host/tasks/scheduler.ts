import {
  assistantRecoveryHoldsTask,
  readAssistantRecovery,
} from "../assistant/work/assistant-worker-recovery";
import { isDeepStrictEqual } from "node:util";

import type { TaskRunBudgetUsage } from "../../src/features/tasks/model/taskBudget";
import {
  canTakeOverBlockedTask,
  TASK_INPUT_REQUIRED,
  taskRequiresInstructions,
  hasUnmergedBranch,
  type HostTask,
} from "../../src/features/tasks/model/hostTasks";
import { hostGitRepositoryKey } from "../git/git-mutations";
import { errorMessage, sessionRunState } from "../sessions/sessionRuns";
import { sameWait, taskWaitDue, type BlockReason } from "./stop-reasons";
import { blockedTask, cleanupBlockedWorkspaceActivity } from "./recovery";
import { sessionUsageLimit } from "./usage-limit";
import { deletedDependency } from "./storage";
import { taskAwaitsRestart, type TaskWait } from "../../src/shared/model/host-contracts/task-stop";
import { TICK_MS } from "./constants";
import { TASK_HISTORY_RETAINED } from "./constants";
import type { TaskContext } from "./context";
import { stopTaskRuntimeRuns } from "../work/runtime-budget";
import { workCrewId } from "../../src/shared/model/host-contracts/work-executor";

/**
 * Whether a fresh ledger reading differs from the persisted usage enough to rewrite the
 * task row. Every row write bumps the global task cache, the change etag and the history
 * journal, so the measurement time and the elapsed minutes of a still-running run (which
 * grow on every tick) never count: the ledger stays the metering source, budget deadlines
 * read it directly, and any real transition rewrites the row with exact usage.
 */
export function budgetUsageChanged(
  previous: TaskRunBudgetUsage | undefined,
  current: TaskRunBudgetUsage,
): boolean {
  const { measuredAt: _measuredAt, ...material } = current;
  if (previous && current.runningRuns > 0 && previous.runningRuns === current.runningRuns) {
    const { agentMinutes: _minutes, ...stable } = material;
    const {
      agentMinutes: _previousMinutes,
      measuredAt: _previousMeasuredAt,
      ...stableBefore
    } = previous;
    return !isDeepStrictEqual(stable, stableBefore);
  }
  const { measuredAt: _previousMeasuredAt, ...before } = previous ?? {};
  return !isDeepStrictEqual(material, before);
}

export function start(context: TaskContext): void {
  if (context.closing || context.timer) return;
  context.store.db.outsideScope(() => {
    const kick = () =>
      void context.ready
        .then(() => context.tick())
        .catch((error) => console.error("Task scheduling failed:", error));
    kick();
    context.timer = setInterval(kick, TICK_MS);
    context.timer.unref?.();
  });
}

export function stop(context: TaskContext): void {
  clearInterval(context.timer);
  context.timer = undefined;
}

export function close(context: TaskContext): Promise<void> {
  if (context.disposal) return context.disposal;
  context.closing = true;
  context.stop();
  for (const controller of context.jobControllers.values()) controller.abort();
  context.disposal = context.idle();
  return context.disposal;
}

export function onTick(context: TaskContext, hook: () => Promise<void> | void): void {
  context.beforeStart = hook;
}

export async function idle(context: TaskContext): Promise<void> {
  await context.ready;
  const failures: unknown[] = [];
  while (context.ticking || context.jobs.size) {
    const results = await Promise.allSettled([
      ...(context.ticking ? [context.ticking] : []),
      ...context.jobs.values(),
    ]);
    for (const result of results) if (result.status === "rejected") failures.push(result.reason);
  }
  if (failures.length) throw new AggregateError(failures, "Task work failed while draining.");
}

export function tick(context: TaskContext): Promise<void> {
  if (context.closing) return Promise.resolve();
  // A request made during a pass may concern a task saved or settled after that pass took its
  // snapshot, so it earns one more pass, however many requests arrive. Callers join the
  // promise that covers it. Nothing here requests a tick: passes cannot repeat on their own.
  if (context.ticking) {
    context.tickRequested = true;
    return context.ticking;
  }
  // The pass belongs to the scheduler, not to the request, turn or launch that asked for it.
  context.ticking = context.passScope.runInAsyncScope(async () => {
    try {
      do {
        context.tickRequested = false;
        try {
          await context.work();
        } finally {
          context.schedulerTasks = undefined;
        }
      } while (context.tickRequested && !context.closing);
    } finally {
      context.tickRequested = false;
      context.ticking = undefined;
    }
  });
  return context.ticking;
}

const historyCutoff = (context: TaskContext) =>
  context.store.db
    .prepare("SELECT sequence FROM task_history ORDER BY sequence DESC LIMIT 1 OFFSET ?")
    .get(TASK_HISTORY_RETAINED);

export async function work(context: TaskContext): Promise<void> {
  const now = context.now();
  // Idle Hosts have nothing to prune on most ticks: check via readScope so an idle tick
  // neither holds the writer queue nor opens a write transaction until a row is due.
  const due = await context.store.db.readScope(async () => Boolean(await historyCutoff(context)));
  if (due) {
    await context.store.transaction(async () => {
      // Re-check inside the transaction: another writer may have pruned or shrunk history since.
      const cutoff = await historyCutoff(context);
      if (!cutoff) return;
      const sequence = Number(cutoff.sequence);
      const removed = await context.store.db
        .prepare(
          "SELECT coalesce(max(effective_at),0) AS latest FROM task_history WHERE sequence<=?",
        )
        .get(sequence);
      await context.store.db
        .prepare("UPDATE task_history_floor SET sequence=max(sequence, ?) WHERE id=1")
        .run(sequence);
      await context.store.db
        .prepare("UPDATE task_history_meta SET available_from=max(available_from, ?) WHERE id=1")
        .run(Math.max(now, Number(removed!.latest)));
      await context.store.db.prepare("DELETE FROM task_history WHERE sequence<=?").run(sequence);
    });
  }
  // Refresh once per tick, including persisted recovery edits made outside
  // this board. All later reads in this pass use the live index below.
  const maintenanceRows = new Map<string, string>();
  const byId = await context.schedulerSnapshot(true, maintenanceRows);
  const initial = [...byId.values()].sort((a, b) => a.createdAt - b.createdAt);
  context.schedulerTasks = byId;
  const maintenance: Promise<void>[] = [];
  const maintenanceLanes = new Map<string, Promise<void>>();
  let maintenanceAdmission: Promise<unknown> = Promise.resolve();
  let maintenanceActive = 0;
  const maintenanceWaiters: (() => void)[] = [];
  const maintain = (task: HostTask, work: (fresh: HostTask) => Promise<unknown>) => {
    const expected = maintenanceRows.get(task.id);
    // Resolve aliases in enqueue order without holding admission for the work.
    const admitted = maintenanceAdmission.then(async () => {
      const key = await hostGitRepositoryKey((await context.store.project(task.projectId)).cwd);
      const operation = (maintenanceLanes.get(key) ?? Promise.resolve()).then(async () => {
        if (maintenanceActive >= 4)
          await new Promise<void>((resolve) => maintenanceWaiters.push(resolve));
        else maintenanceActive++;
        try {
          // An epic hook, owner edit or another board may have stopped/replaced
          // this task while its lane was queued, even at the same timestamp.
          const fresh = await context.unchangedTask(task.id, expected);
          if (fresh) await work(fresh);
        } finally {
          const next = maintenanceWaiters.shift();
          if (next) next();
          else maintenanceActive--;
        }
      });
      maintenanceLanes.set(
        key,
        operation.catch(() => undefined),
      );
      return { operation };
    });
    maintenanceAdmission = admitted.then(
      () => undefined,
      () => undefined,
    );
    const operation = admitted
      .then(({ operation }) => operation)
      .catch((error) => {
        console.error("Could not settle a task:", errorMessage(error));
      });
    maintenance.push(operation);
    return operation;
  };
  type Dependency = Pick<HostTask, "id" | "title" | "status" | "stop">;
  const unfinishedDependency = async (task: HostTask): Promise<Dependency | undefined> => {
    const unfinished: Dependency[] = [];
    for (const id of task.dependsOn ?? []) {
      const dependency = await context.scheduledTask(id);
      if (!dependency) {
        if (!(await deletedDependency(context, id)))
          unfinished.push({ id, title: id, status: "todo" });
      } else if (dependency.status === "blocked" && dependency.stop?.code === "owner_stopped")
        return dependency;
      else if (dependency.status !== "done" || hasUnmergedBranch(dependency))
        unfinished.push(dependency);
    }
    // A stopped dependency explains the wait better than one that is merely unfinished.
    return unfinished.find((dependency) => dependency.status === "blocked") ?? unfinished[0];
  };
  const hasUnfinishedDependencies = async (task: HostTask) =>
    (await unfinishedDependency(task)) !== undefined;
  // Decisions can outlive the row they describe. Only the original queued
  // revision may receive a wait, a cleared wait or a scheduling stop.
  const hold = async (task: HostTask, wait?: TaskWait, stop?: BlockReason, parent?: Dependency) => {
    if (!stop && sameWait(task.wait, wait)) return task;
    const result = await context.store.transaction(async () => {
      const current = await context.unchangedTask(task.id, JSON.stringify(task));
      if (current?.status !== "queued") return;
      if (parent) {
        const latest = await context.taskValue(parent.id);
        if (!latest || latest !== JSON.stringify(parent)) return;
      }
      return context.write(
        stop
          ? blockedTask(current, stop, now)
          : { ...current, wait, error: undefined, updatedAt: now },
      );
    });
    if (stop && result?.workspaceActivityId)
      return cleanupBlockedWorkspaceActivity(context, result, JSON.stringify(result), now);
    return result;
  };
  /** A queued task waits on its unfinished dependency; one the owner stopped stops it too. */
  const holdOnDependency = async (task: HostTask, dependency: Dependency): Promise<void> => {
    if (dependency.status === "blocked" && dependency.stop?.code === "owner_stopped") {
      await hold(
        task,
        undefined,
        {
          code: "dependency_stopped",
          phase: "scheduling",
          message: `Dependency ${dependency.title} was stopped. Restart or remove it before this task can run.`,
        },
        dependency,
      );
      return;
    }
    await hold(task, {
      code: "dependency",
      waitsOn: {
        taskId: dependency.id,
        ...(dependency.status === "blocked" && dependency.stop
          ? { code: dependency.stop.code }
          : {}),
      },
      message: `Waiting for ${dependency.title}.`,
    });
  };
  // A newly failed task remains visibly blocked until the next scheduler tick.
  const takeoverCandidates = new Set(initial.filter(canTakeOverBlockedTask).map((task) => task.id));
  for (let task of initial) {
    if (taskAwaitsRestart(task) && task.status !== "running" && task.status !== "verifying")
      continue;
    try {
      const activeStatus = task.status === "running" || task.status === "verifying";
      const parent = activeStatus ? await context.budgetParent(task) : undefined;
      const epicId = task.epicId ?? parent?.epicId;
      const configuredBudget =
        task.budget ??
        parent?.budget ??
        (activeStatus && epicId ? (await context.owningEpic(epicId))?.budget : undefined);
      if (activeStatus && configuredBudget && task.budgetUsage?.measuredAt !== now) {
        const usage = await context.budgets.read({ taskId: task.id });
        if (budgetUsageChanged(task.budgetUsage, usage)) {
          // Owner edits made by onChange still invalidate the queued operation.
          const refreshed = await context.store.transaction(async () => {
            const fresh = await context.unchangedTask(task.id, maintenanceRows.get(task.id));
            if (fresh) return context.write(fresh, maintenanceRows);
          });
          if (!refreshed) continue;
          task = refreshed;
        } else if (!(await context.unchangedTask(task.id, maintenanceRows.get(task.id)))) continue;
      }
      const budgetReason = activeStatus ? await context.budgetReason(task) : undefined;
      const budgetRun = task.status === "verifying" && task.reviewer ? task.reviewer : task;
      const budgetRunActive =
        (task.status === "running" || task.status === "verifying") &&
        (
          await sessionRunState(
            context.store,
            { ...budgetRun, startedAt: budgetRun.startedAt ?? task.createdAt },
            0,
            now,
          )
        ).state === "running";
      if (
        budgetReason &&
        (budgetRunActive ||
          (await context.budgets.read({ taskId: parent?.id ?? task.id })).runningRuns > 0)
      ) {
        const expected = maintenanceRows.get(task.id);
        const current = expected
          ? await context.unchangedTask(task.id, expected)
          : await context.find(task.id);
        if (
          !current ||
          current.status !== task.status ||
          current.crewExecutionId !== task.crewExecutionId ||
          current.runId !== task.runId ||
          current.sessionId !== task.sessionId ||
          current.reviewer?.runId !== task.reviewer?.runId
        )
          continue;
        await stopTaskRuntimeRuns(context.store, context.engine, parent?.id ?? task.id, budgetRun);
        if (workCrewId(task)) await context.crewRunner?.stop(task);
        context.jobControllers.get(task.id)?.abort();
        await context.budgetBlock(task, budgetReason, now, expected);
        continue;
      }
      if (assistantRecoveryHoldsTask(await readAssistantRecovery(context.store, task.id), task))
        continue;
      const cycle = task.status === "queued" ? context.dependencyCycle(task.id, byId) : undefined;
      if (cycle)
        await hold(task, undefined, {
          code: "dependency_cycle",
          phase: "scheduling",
          message: `Task dependency cycle: ${cycle.join(" -> ")}. Edit the dependencies before requeuing.`,
        });
      else if (
        task.status === "blocked" &&
        task.stop?.code === "host_interrupted" &&
        (await context.canResumeAfterHostStop(task))
      )
        await context.requeueInterrupted(task, now);
      else if (task.status === "running" && workCrewId(task))
        maintain(task, async (fresh) => await context.settleCrew(fresh, now));
      else if (task.status === "running") await context.settle(task, now);
      else if (task.status === "verifying")
        maintain(task, async (fresh) => await context.settleVerification(fresh, now));
      else if (
        task.status === "review" &&
        (task.autoMerge || task.deliveryRequested) &&
        !task.deliveryApprovalRequired &&
        hasUnmergedBranch(task)
      )
        maintain(task, async (fresh) => await context.recoverMerge(fresh, now));
      else if (
        task.status === "done" &&
        task.merged &&
        !context.delivering.has(task.id) &&
        (task.worktreeCwd || task.historyRecovery?.some((entry) => entry.worktreeCwd))
      ) {
        context.delivering.add(task.id);
        maintain(task, async (fresh) => await context.cleanupDelivered(fresh, now)).finally(() => {
          context.delivering.delete(task.id);
        });
      }
    } catch (error) {
      console.error("Could not settle a task:", errorMessage(error));
    }
  }
  try {
    if (!context.closing) await context.beforeStart?.();
  } catch (error) {
    console.error("Could not update epics:", errorMessage(error));
  }
  const launchQueued = async () => {
    if (context.closing || byId.size === 0) return;
    const tasks = Array.from(byId.values()).sort(
      (a, b) => (a.position ?? a.createdAt) - (b.position ?? b.createdAt),
    );
    // Coordinators wait for their workers; counting them as a worker slot
    // deadlocks a team on hosts configured to run one task at a time.
    const active: HostTask[] = [];
    for (const task of tasks) {
      if (workCrewId(task) || (task.status !== "running" && task.status !== "verifying")) continue;
      if (
        task.status === "running" &&
        task.wait?.code === "usage_limit" &&
        (await sessionUsageLimit(context, task))?.resumeAtReset
      )
        continue;
      active.push(task);
    }
    // Logical crew parents can wait idle after their coordinator turn retires.
    // Bound only preparations in this pass; shared Work enforces physical capacity.
    const teams: HostTask[] = [];
    const { maxRunningTasks } = await context.limits.settings();
    let dailyLimit: boolean | undefined;
    const limited = async () => (dailyLimit ??= await context.limits.reached());
    const launches = new Set<Promise<void>>();
    candidates: for (const candidate of tasks) {
      if (context.closing) break;
      // An awaited launch may have allowed edits/deletions to later tasks.
      let task = byId.get(candidate.id);
      if (!task || context.jobs.has(task.id)) continue;
      if (assistantRecoveryHoldsTask(await readAssistantRecovery(context.store, task.id), task))
        continue;
      // Keep instruction errors visible, but avoid expensive admission reads
      // for work whose dependency is already known to be unfinished.
      if (
        task.status !== "queued" &&
        !(takeoverCandidates.has(task.id) && canTakeOverBlockedTask(task))
      )
        continue;
      if (task.status === "queued" && !taskRequiresInstructions(task)) {
        const dependency = await unfinishedDependency(task);
        if (dependency) {
          await holdOnDependency(task, dependency);
          continue;
        }
        if (task.wait?.code === "dependency") {
          task = await hold(task);
          if (!task) continue;
        }
      } else if (
        takeoverCandidates.has(task.id) &&
        canTakeOverBlockedTask(task) &&
        (await hasUnfinishedDependencies(task))
      )
        continue;
      if (task.wait?.code === "daily_limit" && !(await limited())) {
        task = await hold(task);
        if (!task) continue;
      }
      if (!taskWaitDue(task, now)) continue;
      const slots = workCrewId(task) ? teams : active;
      // A pending launch can resolve to a wait without using its reserved slot.
      // Recheck capacity for this candidate as reservations settle.
      for (;;) {
        const external =
          slots === teams
            ? 0
            : (await Promise.all(context.externalRunSources.map((source) => source()))).reduce(
                (sum, value) => sum + value,
                0,
              );
        if (slots.length + external < maxRunningTasks) break;
        if (!launches.size) continue candidates;
        await Promise.race(launches);
      }
      if (context.closing) break;
      if (
        takeoverCandidates.has(task.id) &&
        canTakeOverBlockedTask(task) &&
        (await context.takeoverEpicActive(task))
      ) {
        if ((await limited()) || (await hasUnfinishedDependencies(task))) continue;
        task = await context.queueTakeover(task, now);
      }
      if (task.status !== "queued") continue;
      if (context.assistantTaskAdmission && !(await context.assistantTaskAdmission(task))) {
        await hold(task, {
          code: "assistant_hold",
          message: "Held by the assistant job that owns this task.",
        });
        continue;
      }
      if (task.repairAdvisor) {
        await context.repairOrBlock(task, task.repairAdvisor.error, now);
        continue;
      }
      if (task.epicId && context.pausedEpics.has(task.epicId)) continue;
      if (context.crewCanStart && !(await context.crewCanStart(task))) {
        await hold(task, {
          code: "crew_capacity",
          message: "Waiting for the crew to have capacity to start this task.",
        });
        continue;
      }
      const epicId = task.epicId;
      if (epicId) {
        const epic = await context.owningEpic(epicId);
        if (epic?.status === "cancelled") continue;
        while (
          epic?.maxRunningTasks &&
          active.filter((item) => item.epicId === epicId).length >= epic.maxRunningTasks
        ) {
          if (!launches.size) continue candidates;
          await Promise.race(launches);
        }
      }
      if (taskRequiresInstructions(task)) {
        await hold(task, undefined, {
          code: "input_required",
          phase: "scheduling",
          message: TASK_INPUT_REQUIRED,
        });
        continue;
      }
      // Used-up daily time holds queued work back; running work finishes.
      if (await limited()) {
        const daily: TaskWait = {
          code: "daily_limit",
          message: "The daily agent-time limit is reached. Queued work starts once it resets.",
        };
        // Every queued task that is not already waiting on something more specific.
        for (const queued of byId.values())
          if (queued.status === "queued" && !queued.wait) await hold(queued, daily);
        break;
      }
      // A task waits for every task it depends on to be merged, and then
      // starts from the project as it is, with their work in it.
      if (await hasUnfinishedDependencies(task)) continue;
      if (task.wait && ["dependency", "crew_capacity", "assistant_hold"].includes(task.wait.code)) {
        task = await hold(task);
        if (!task) continue;
      }
      // Reserve policy capacity before any asynchronous preparation. Independent
      // work may prepare concurrently; dependencies and final revision checks stay
      // inside launch, and fallback shared checkouts retain their ordered gate.
      const reserved = task;
      slots.push(reserved);
      const launch = context
        .launch(task, now, active)
        .then((started) => {
          const index = slots.indexOf(reserved);
          if (index < 0) return;
          if (started.status === "running" || started.status === "verifying")
            slots[index] = started;
          else slots.splice(index, 1);
        })
        .catch((error) => {
          const index = slots.indexOf(reserved);
          if (index >= 0) slots.splice(index, 1);
          console.error("Could not start a task:", errorMessage(error));
        })
        .finally(() => launches.delete(launch));
      launches.add(launch);
    }
    await Promise.all(launches);
  };
  await launchQueued();
  if (maintenance.length) {
    await Promise.all(maintenance);
    // Settlement may free slots or complete a dependency. Preserve the public
    // tick's completed-settlement contract without holding independent starts.
    try {
      if (!context.closing) await context.beforeStart?.();
    } catch (error) {
      console.error("Could not update epics:", errorMessage(error));
    }
    await launchQueued();
  }
}
