import { hostModelRoutingService } from "../model-routing/runtime";
import { someAsync } from "../async-collections";
import { resolveRunModel } from "./model-routing";
import { modelQuotaWait, sameWait, taskWaitDue, taskWaitFromWork } from "./stop-reasons";
import { taskAwaitsRestart, type TaskWait } from "../../src/shared/model/host-contracts/task-stop";
import {
  AssistantTurnPolicyDeferredError,
  recordDeferredAssistantTurn,
} from "../assistant/core/assistant-turn-policy";
import {
  assistantRecoveryHoldsTask,
  assistantRecoveryIdentity,
  readAssistantRecovery,
  writeAssistantRecovery,
} from "../assistant/work/assistant-worker-recovery";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { hasUnmergedBranch, type HostTask } from "../../src/features/tasks/model/hostTasks";
import type { EngineCommandAdmission } from "../engine";
import { createHostWorktree } from "../git/git-worktrees";
import { taskWorkspace } from "./task-workspace";
import { transferTaskArtifacts } from "./task-artifacts";
import { admitRunDuration, retractRunDuration } from "../execution/run-duration";
import { errorMessage, launchSessionRun } from "../sessions/sessionRuns";
import { assertShellOwnershipAvailable, hasShellPhysicalOwner } from "../execution/shell-ownership";
import { writerWorkspaceMode } from "./task-workspace-runtime";
import { SHARED_EDITS_LIMIT } from "./constants";
import { TaskPreparationSuperseded } from "./errors";
import { git } from "./git";
import { conflictChildAdmitted } from "./conflict-recovery";
import { available } from "./git";
import { workerPrompt } from "./prompts";
import { taskWords } from "../sessions/saved-words";
import { canResumeAfterUsageLimit } from "./usage-limit";
import type { TaskContext } from "./context";
import { withoutBackgroundOwner } from "../../src/shared/model/host-contracts/delegation";
import { chooseExecutor } from "./executor-choice";
import { crewResolution, workerResolution, workRole } from "./work-resolution";
import { parseHostTask } from "./routing-input";
import { deletedDependency } from "./storage";

/**
 * Whether a queued task still asks for the crew that just launched. Pressing Start again or moving
 * the task in the queue also writes it, and neither may stop a crew that already has its request.
 */
function sameCrewLaunch(latest: HostTask, launched: HostTask): boolean {
  if (latest.crewExecutionId !== launched.crewExecutionId) return false;
  const request = (task: HostTask) => ({ ...parseHostTask(task), position: undefined });
  return isDeepStrictEqual(request(latest), request(launched));
}
export async function workingCopy(context: TaskContext, task: HostTask): Promise<HostTask> {
  const expected = await context.taskValue(task.id);
  const project = await context.store.project(task.projectId);
  // Legacy interrupted tasks already own their execution identity. They are
  // deliberately outside registry lifecycle ownership until an explicit migration.
  if (!task.workspaceId && hasUnmergedBranch(task)) {
    if (task.worktreeCwd && available(task.worktreeCwd)) {
      if ((await git(task.worktreeCwd, ["symbolic-ref", "--short", "HEAD"])) !== task.branch)
        throw new Error("The retained task checkout is no longer on its recorded branch.");
      return task;
    }
    const tree = await createHostWorktree(project.cwd, task.branch!, "", true);
    return {
      ...task,
      worktreeCwd: tree.path,
      ...(task.mergeRepair ? { mergeRepair: { ...task.mergeRepair, prepared: false } } : {}),
    };
  }
  const mode = task.workspaceId
    ? "worktree"
    : await writerWorkspaceMode(context.store, context.managed, task.projectId, task.isolate);
  task = { ...task, isolate: mode === "worktree" };
  if (context.managed && (task.isolate !== false || task.workspaceId)) {
    const selected = task.workspace ? await taskWorkspace(project.cwd, task.workspace) : undefined;
    if (!task.workspaceId && task.workspace?.branchName)
      throw new Error(
        "Managed tasks generate an owned branch name. Remove the legacy custom branch name before starting.",
      );
    let workspace = task.workspaceId
      ? await context.managed.registry.get({ workspaceId: task.workspaceId })
      : (
          await context.managed.registry.prepare({
            idempotencyKey: `task-workspace:${task.id}:${task.workspaceGenerationId ?? task.createdAt}`,
            projectId: task.projectId,
            environmentId: context.managed.environmentId,
            owner: { kind: "task", id: task.id },
            slug: task.title,
            choice: {
              defaultMode: "worktree",
              ...(selected ? { integrationBranchRef: `refs/heads/${selected.branch}` } : {}),
            },
            ...(selected ? { baseRef: `refs/heads/${selected.branch}` } : {}),
          })
        ).workspace;
    if (
      !workspace ||
      workspace.owner.kind !== "task" ||
      workspace.owner.id !== task.id ||
      workspace.projectId !== task.projectId
    )
      throw new Error("The managed workspace does not belong to this task.");
    if (workspace.directoryState !== "present" || workspace.state !== "active")
      workspace = await context.managed.registry.resume({
        workspaceId: workspace.id,
        expectedRevision: workspace.revision,
        idempotencyKey: `task-resume:${task.id}:${workspace.revision}`,
      });
    for (const id of task.dependsOn ?? []) {
      const dependency = await context.find(id);
      if (dependency?.projectId === task.projectId && dependency.deliveredCommit)
        await git(workspace.path, [
          "merge-base",
          "--is-ancestor",
          dependency.deliveredCommit,
          "HEAD",
        ]);
    }
    return context.transaction(async () => {
      const current = await context.unchangedTask(task.id, expected);
      if (!current)
        throw new TaskPreparationSuperseded("Task changed during workspace preparation.");
      return context.write({
        ...current,
        isolate: true,
        workspaceId: workspace.id,
        branch: workspace.branchRef.replace(/^refs\/heads\//, ""),
        worktreeCwd: workspace.path,
        baseBranch: workspace.targetBranchRef.replace(/^refs\/heads\//, ""),
        baseCommit: workspace.baseCommit,
        deliveryCwd: selected?.cwd ?? task.deliveryCwd ?? project.cwd,
      });
    });
  }
  if (task.isolate !== false && !task.branch)
    throw new Error(
      "Update this host to create a managed task workspace. No work was started in the project checkout.",
    );
  if (hasUnmergedBranch(task)) {
    if (task.worktreeCwd && available(task.worktreeCwd)) return task;
    // The worktree was removed; the branch still holds the work.
    const tree = await createHostWorktree(project.cwd, task.branch, "", true);
    return {
      ...task,
      worktreeCwd: tree.path,
      ...(task.mergeRepair ? { mergeRepair: { ...task.mergeRepair, prepared: false } } : {}),
    };
  }
  const target = task.workspace ? await taskWorkspace(project.cwd, task.workspace) : undefined;
  const targetCwd = target?.cwd ?? project.cwd;
  for (const id of task.dependsOn ?? []) {
    const dependency = await context.find(id);
    if (dependency?.projectId === task.projectId && dependency.deliveredCommit) {
      try {
        await git(targetCwd, ["merge-base", "--is-ancestor", dependency.deliveredCommit, "HEAD"]);
      } catch {
        throw new Error(
          `The selected base does not contain completed dependency ${dependency.title}. Choose its integration worktree.`,
        );
      }
    }
  }
  if (task.isolate === false)
    return { ...task, worktreeCwd: targetCwd !== project.cwd ? targetCwd : undefined };
  throw new Error(
    "Update this host to create a managed task workspace. The legacy branch is retained.",
  );
}

export async function launch(
  context: TaskContext,
  task: HostTask,
  now: number,
  active: readonly HostTask[],
): Promise<HostTask> {
  if (!taskWaitDue(task, now)) return task;
  // A parent can be reopened, replaced or delivered again without changing the
  // child. Bind preparation and dispatch to the same completed prerequisites.
  const dependencies = new Map<string, string | undefined>();
  const dependenciesReady = async () => {
    for (const id of task.dependsOn ?? []) {
      const value = await context.taskValue(id);
      if (dependencies.has(id)) {
        if (dependencies.get(id) !== value) return false;
        continue;
      }
      if (value === undefined) {
        if (!(await deletedDependency(context, id))) return false;
      } else {
        const parent = JSON.parse(value) as HostTask;
        if (parent.status !== "done" || hasUnmergedBranch(parent)) return false;
      }
      dependencies.set(id, value);
    }
    return true;
  };
  if (!(await dependenciesReady())) return task;
  if (context.assistantTaskAdmission && !(await context.assistantTaskAdmission(task))) return task;
  if (task.inheritMaxRunMinutes && task.runtimeLimitResolvedAt === undefined) {
    const routing = await hostModelRoutingService(context.store).get();
    const resolved = await context.store.transaction(async () => {
      const current = await context.unchangedTask(task.id, JSON.stringify(task));
      if (!current) return;
      return context.write({
        ...current,
        maxRunMinutes: routing.defaultMaxRunMinutes ?? 0,
        runtimeLimitResolvedAt: now,
      });
    });
    if (!resolved) return (await context.find(task.id)) ?? task;
    task = resolved;
  }
  if (await hasShellPhysicalOwner(context.store, "task", task.id))
    throw new Error(
      "The original verification command tree is not proven stopped. Inspect Host diagnostics before retrying.",
    );
  await assertShellOwnershipAvailable(
    context.store,
    task.worktreeCwd ?? (await context.store.project(task.projectId)).cwd,
  );
  if (
    !(await context.epicExecutionAllowed(task.epicId)) ||
    (context.assistantTaskAdmission && !(await context.assistantTaskAdmission(task)))
  )
    return task;
  if (assistantRecoveryHoldsTask(await readAssistantRecovery(context.store, task.id), task))
    return task;
  const launchBudgetExpected = await context.taskValue(task.id);
  if (launchBudgetExpected !== JSON.stringify(task)) return (await context.find(task.id)) ?? task;
  const budgetReason = await context.budgetReason(task, true);
  if (budgetReason) return await context.budgetBlock(task, budgetReason, now, launchBudgetExpected);
  // Who runs it is settled once: a crew by id, or for `auto` the Host's recorded choice.
  const chosen = await chooseExecutor(
    { crews: context.crewRunner?.choices, decisions: context.executorDecisions },
    task,
  );
  if (chosen.executor.kind === "crew") {
    if (!context.crewRunner)
      return await context.block(
        task,
        {
          code: "crew_unavailable",
          phase: "crew",
          message: "Crew execution is unavailable on this host.",
        },
        now,
      );
    if (task.preflightRequirements?.length) {
      const report = await context.preflightAt(
        task,
        (await context.store.project(task.projectId)).cwd,
      );
      const latest = await context.find(task.id);
      if (!latest || latest.status !== "queued" || latest.updatedAt !== task.updatedAt)
        return latest ?? task;
      task = { ...task, preflight: report };
      if (report.items.some((item) => item.required && item.state !== "ready"))
        return await context.block(
          task,
          {
            code: "preparation_failed",
            phase: "crew",
            message: "Preparation requires checked resources before starting the crew.",
          },
          now,
        );
    }
    const resolved = task.resolved ?? (await crewResolution(context.store, task, chosen, now));
    const pending = await context.store.transaction(async () => {
      if (
        !(await context.unchangedTask(task.id, launchBudgetExpected)) ||
        !(await dependenciesReady())
      )
        return;
      if (task.crewExecutionId && task.resolved) return task;
      return context.write({
        ...task,
        resolved,
        crewExecutionId: task.crewExecutionId ?? randomUUID(),
        updatedAt: context.now(),
      });
    });
    if (!pending) return (await context.find(task.id)) ?? task;
    try {
      if (context.closing || (task.epicId && context.pausedEpics.has(task.epicId))) return pending;
      if (context.assistantTaskAdmission && !(await context.assistantTaskAdmission(pending)))
        return pending;
      // Only admit duration for a crew that is still ready to dispatch. Reusing
      // an existing run is idempotent and never resets the recorded time.
      const admitted = await context.store.transaction(async () => {
        const latest = await context.find(pending.id);
        if (
          latest?.status !== "queued" ||
          !sameCrewLaunch(latest, pending) ||
          !(await dependenciesReady())
        )
          return false;
        await admitRunDuration(
          context.store,
          `\u0000crew-task:${task.id}`,
          pending.crewExecutionId!,
          now,
        );
        return true;
      });
      if (!admitted) return (await context.find(task.id)) ?? pending;
      const coordinator = await context.crewRunner.start(pending);
      const latest = await context.find(task.id);
      if (
        context.closing ||
        !latest ||
        latest.status !== "queued" ||
        !sameCrewLaunch(latest, pending)
      ) {
        await context.crewRunner.stop(pending);
        // The stopped crew never resumes by itself, so the edited task starts a new one.
        if (latest?.status === "queued" && latest.crewExecutionId === pending.crewExecutionId)
          return await context.write({
            ...latest,
            crewExecutionId: undefined,
            updatedAt: context.now(),
          });
        return latest ?? task;
      }
      const started = {
        ...latest,
        ...coordinator,
        status: "running" as const,
        startedAt: now,
        updatedAt: context.now(),
        error: undefined,
        stop: undefined,
        wait: undefined,
      };
      return await context.write(started);
    } catch (error) {
      const latest = await context.find(task.id);
      if (!latest || latest.status !== "queued" || latest.updatedAt !== pending.updatedAt)
        return latest ?? task;
      if (error instanceof Error && error.name === "CrewWorkWait") {
        const unstarted = (error as Error & { unstarted?: boolean }).unstarted === true;
        if (unstarted)
          await retractRunDuration(
            context.store,
            `\u0000crew-task:${task.id}`,
            pending.crewExecutionId!,
          );
        const wait: TaskWait = { code: "crew_capacity", message: error.message, unstarted };
        if (sameWait(latest.wait, wait)) return latest;
        return await context.write({
          ...latest,
          wait,
          error: wait.message,
          updatedAt: context.now(),
        });
      }
      if (error instanceof Error && error.name === "CrewRoutingWait") {
        // No eligible model for a crew member: keep the task queued until the next reset.
        const wait = modelQuotaWait(error as Error & { nextResetAt?: number });
        // No coordinator was dispatched: the wait is not run time.
        await retractRunDuration(
          context.store,
          `\u0000crew-task:${task.id}`,
          pending.crewExecutionId!,
        );
        const waiting = {
          ...latest,
          wait,
          error: wait.message,
          updatedAt: context.now(),
        };
        return await context.write(waiting);
      }
      return await context.block(
        latest,
        { code: "run_failed", phase: "crew", message: errorMessage(error) },
        context.now(),
      );
    }
  }
  if (!task.sessionId) {
    const resolution = await resolveRunModel(
      context.store,
      workRole(task),
      task,
      undefined,
      task.projectId,
    );
    const applied = await workerResolution(context.store, task, resolution, chosen, now);
    const routed = await context.transaction(async () => {
      const current = await context.unchangedTask(task.id, launchBudgetExpected);
      if (!current) return undefined;
      if (!resolution.ok && resolution.reason === "noEligibleEntry") {
        const wait = modelQuotaWait(resolution);
        if (sameWait(current.wait, wait)) return current;
        const waiting = {
          ...current,
          wait,
          error: wait.message,
          updatedAt: now,
        };
        return context.write(waiting);
      }
      const resolved = {
        ...current,
        ...(resolution.ok ? resolution.target : {}),
        modelSettings: applied.modelSettings,
        resolved: applied.resolved,
        wait: undefined,
        error: current.wait?.code === "model_quota" ? undefined : current.error,
      };
      return context.write(resolved);
    });
    if (!routed) return (await context.find(task.id)) ?? task;
    if (!resolution.ok && resolution.reason === "noEligibleEntry") return routed;
    task = routed;
  }
  let ready: HostTask;
  try {
    ready = await context.workingCopy(task);
  } catch (error) {
    if (!(await dependenciesReady())) return (await context.find(task.id)) ?? task;
    if (error instanceof TaskPreparationSuperseded) return (await context.find(task.id)) ?? task;
    if ((await context.find(task.id))?.updatedAt !== task.updatedAt) return task;
    return await context.block(
      { ...task, startedAt: now },
      { code: "preparation_failed", phase: "preparation", message: errorMessage(error) },
      now,
    );
  }
  // workingCopy may persist its own managed identity. Capture that exact row,
  // accepting only our original input or its prepared result, never a same-clock
  // owner edit made while preparation awaited the filesystem.
  let preparationExpected = await context.taskValue(task.id);
  const preparedSource =
    preparationExpected === undefined ? undefined : JSON.parse(preparationExpected);
  if (
    !isDeepStrictEqual(preparedSource, JSON.parse(JSON.stringify(task))) &&
    !isDeepStrictEqual(preparedSource, JSON.parse(JSON.stringify(ready)))
  ) {
    if (ready.branch && !task.branch) await context.discard(ready);
    return (await context.find(task.id)) ?? task;
  }
  if (context.closing || (ready.epicId && context.pausedEpics.has(ready.epicId)))
    return (await context.find(task.id)) ?? task;
  if (!(await dependenciesReady())) return (await context.find(task.id)) ?? task;
  task = ready;
  if (ready.branch && !ready.dependencyArtifactsPrepared) {
    try {
      for (const id of ready.dependsOn ?? []) {
        const dependency = await context.find(id);
        if (dependency?.projectId !== ready.projectId) continue;
        const source = dependency.deliveryCwd ?? (await context.store.project(ready.projectId)).cwd;
        await transferTaskArtifacts(
          source,
          ready.worktreeCwd!,
          dependency.artifactPaths ?? [],
          dependency.artifactHashes,
        );
      }
      ready = { ...ready, dependencyArtifactsPrepared: true };
    } catch (error) {
      // Keep the newly created checkout discoverable and retryable.
      return await context.block(
        ready,
        { code: "preparation_failed", phase: "preparation", message: errorMessage(error) },
        now,
      );
    }
  }
  // Legacy non-isolated fallbacks retain serialization. Explicit direct tasks
  // may share a checkout within the owner's configured concurrency limits.
  if (
    ready.isolate !== false &&
    (await someAsync(
      active,
      async (other, index) =>
        other.id !== ready.id &&
        (active.findIndex((entry) => entry.id === ready.id) < 0 ||
          index < active.findIndex((entry) => entry.id === ready.id)) &&
        (other.worktreeCwd ?? (await context.store.project(other.projectId)).cwd) ===
          (ready.worktreeCwd ?? (await context.store.project(ready.projectId)).cwd),
    ))
  )
    return task;
  if (ready.mergeRepair && !ready.mergeRepair.prepared) {
    try {
      const cwd = ready.worktreeCwd!;
      if (!cwd || (await git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"])) !== ready.branch)
        throw new Error("The retained task checkout is not on its recorded branch.");
      const pending = await git(cwd, ["rev-parse", "--verify", "MERGE_HEAD"]).catch(() => "");
      if (pending && pending !== ready.mergeRepair.baseHead)
        throw new Error("The task checkout has a different merge in progress. Work is retained.");
      if (!pending) {
        const dirty = await git(cwd, ["status", "--porcelain"]);
        const resumedReplay = ready.mergeRepair.replayCommit && ready.mergeRepair.replayStarted;
        if (dirty && !resumedReplay)
          throw new Error(
            "The task checkout has changes after review. Work is retained; inspect before integration.",
          );
        // A replay interrupted after staging or committing resumes from those
        // files. Reapply only if the new checkout is still at its empty base.
        const appliedReplay =
          resumedReplay &&
          (dirty || (await git(cwd, ["rev-parse", "HEAD"])) !== ready.mergeRepair.baseHead);
        if (!appliedReplay) {
          if (ready.mergeRepair.replayCommit) {
            if ((await context.find(task.id))?.updatedAt !== task.updatedAt)
              return (await context.find(task.id)) ?? task;
            task = await context.write({
              ...ready,
              mergeRepair: { ...ready.mergeRepair, replayStarted: true },
              updatedAt: now,
            });
            ready = task;
            preparationExpected = await context.taskValue(task.id);
          }
          try {
            await git(
              cwd,
              ready.mergeRepair!.replayCommit
                ? ["cherry-pick", "--no-commit", ready.mergeRepair!.replayCommit]
                : ["merge", "--no-ff", "--no-edit", ready.mergeRepair!.baseHead],
              120000,
            );
          } catch (error) {
            const conflicts = await git(cwd, ["diff", "--name-only", "--diff-filter=U"]);
            if (!conflicts) throw error;
          }
        }
        const conflicts = await git(cwd, ["diff", "--name-only", "--diff-filter=U"]);
        if (conflicts) {
          ready = {
            ...ready,
            mergeRepair: {
              ...ready.mergeRepair!,
              conflicts: conflicts.split(/\r?\n/),
            },
          };
        }
      }
      // A base update with no conflicts needs checks, not a worker turn.
      ready = {
        ...ready,
        mergeRepair: { ...ready.mergeRepair!, prepared: true },
      };
      if (!(await git(cwd, ["diff", "--name-only", "--diff-filter=U"]))) {
        if (ready.mergeRepair!.replayCommit) await context.requireFinalized(ready, cwd);
        if ((await context.find(task.id))?.updatedAt !== task.updatedAt)
          return (await context.find(task.id)) ?? task;
        const next = await context.write({
          ...ready,
          status: "verifying",
          updatedAt: now,
        });
        await context.verify(next);
        return next;
      }
    } catch (error) {
      if ((await context.find(task.id))?.updatedAt !== task.updatedAt)
        return (await context.find(task.id)) ?? task;
      return await context.block(
        ready,
        { code: "preparation_failed", phase: "preparation", message: errorMessage(error) },
        now,
      );
    }
  }
  const projectCwd = (await context.store.project(ready.projectId)).cwd;
  const sharedEdits = ready.worktreeCwd ? await context.sharedEdits(projectCwd) : [];
  if ((await context.find(task.id))?.updatedAt !== task.updatedAt)
    return (await context.find(task.id)) ?? task;
  const launchBudget = await context.budgetReason(ready, true);
  if (launchBudget)
    return await context.budgetBlock(ready, launchBudget, context.now(), preparationExpected);
  if (ready.preflightRequirements?.length) {
    const report = await context.preflightAt(ready, ready.worktreeCwd ?? projectCwd);
    const current = await context.find(task.id);
    if (!current || current.status !== "queued" || current.updatedAt !== task.updatedAt)
      return current ?? task;
    ready = { ...ready, preflight: report };
    const missing = report.items.filter((item) => item.required && item.state !== "ready");
    if (missing.length)
      return await context.block(
        ready,
        {
          code: "preparation_failed",
          phase: "preparation",
          message: `Preparation requires checked resources: ${missing.map((item) => item.label).join(", ")}.`,
        },
        context.now(),
      );
  }
  const finalLaunchBudget = await context.budgetReason(ready, true);
  if (finalLaunchBudget)
    return await context.budgetBlock(ready, finalLaunchBudget, context.now(), preparationExpected);
  const resumable =
    (await context.canResumeAfterHostStop(ready)) ||
    (await canResumeAfterUsageLimit(context, ready, context.now()));
  if (context.closing) return (await context.find(task.id)) ?? task;
  // Persist normalization (including current-checkout defaults and execution
  // cwd) before admission. Every later guard and receipt uses this same source.
  const persistedReady = await context.store.transaction(async () => {
    if (!(await context.unchangedTask(ready.id, preparationExpected))) return undefined;
    if (!(await dependenciesReady())) return undefined;
    const task = await context.write(ready);
    return { task, value: await context.taskValue(task.id) };
  }, "critical");
  if (!persistedReady) return (await context.find(task.id)) ?? task;
  ready = persistedReady.task;
  preparationExpected = persistedReady.value;
  if (ready.workspaceId && context.managed && !ready.workspaceActivityId) {
    const activity = await context.managed.activity.start({
      workspaceId: ready.workspaceId,
      kind: "provider",
      ownerId: ready.id,
    });
    try {
      const activeReady = await context.store.transaction(async () => {
        const current = await context.unchangedTask(ready.id, preparationExpected);
        if (!current) return undefined;
        const task = await context.write({ ...current, workspaceActivityId: activity.id });
        return { task, value: await context.taskValue(task.id) };
      }, "critical");
      if (!activeReady) {
        await context.managed.activity.stop(activity.id);
        return (await context.find(ready.id)) ?? ready;
      }
      ready = activeReady.task;
      preparationExpected = activeReady.value;
    } catch (error) {
      await context.managed.activity.stop(activity.id);
      throw error;
    }
  }
  const recovery = await readAssistantRecovery(context.store, ready.id);
  const recovering = recovery?.state === "queued";
  let launchExpected = preparationExpected;
  let associated: HostTask | undefined;
  const launchState = (task: HostTask) =>
    JSON.stringify(
      Object.fromEntries(
        Object.entries(task)
          .filter(([key]) => !["updatedAt", "budgetUsage", "runStall"].includes(key))
          .sort(([left], [right]) => left.localeCompare(right)),
      ),
    );
  const launchCurrent = async () => {
    const candidate = associated
      ? await context.find(ready.id)
      : await context.unchangedTask(ready.id, launchExpected);
    const current =
      candidate && (!associated || launchState(candidate) === launchState(associated))
        ? candidate
        : undefined;
    if (
      !current ||
      !["queued", "running"].includes(current.status) ||
      (!recovering && !associated && current.status !== "queued") ||
      taskAwaitsRestart(current) ||
      context.closing ||
      assistantRecoveryIdentity(current) !== assistantRecoveryIdentity(ready)
    )
      throw new Error("The task was stopped or changed before worker dispatch.");
    return current;
  };
  // The accepted run becomes the task's run before any provider dispatch check reads it.
  const associateAccepted = async (receipt: { sessionId: string; runId?: string }) => {
    if (!receipt.runId) return;
    await context.store.transaction(async () => {
      const current = await launchCurrent();
      if (!(await dependenciesReady())) throw new AssistantTurnPolicyDeferredError();
      associated = await context.write({
        ...current,
        stop: undefined,
        sessionId: receipt.sessionId,
        runId: receipt.runId,
        startedAt: now,
        status: "running",
        wait: undefined,
        updatedAt: now,
      });
      launchExpected = await context.taskValue(ready.id);
    }, "critical");
  };
  // The first provider gate precedes engine dispatch. A later gate can run on
  // an already active turn, so it cannot by itself prove zero provider entry.
  let admittedProvider = false;
  const checkDependencies: EngineCommandAdmission["check"] = async (stage) => {
    if (!(await dependenciesReady())) {
      if (
        stage.phase === "provider" &&
        stage.runId &&
        associated?.runId === stage.runId &&
        associated.sessionId === stage.sessionId &&
        !admittedProvider
      ) {
        await recordDeferredAssistantTurn(
          context.store,
          stage.sessionId,
          stage.runId,
          ready.id,
          () => !admittedProvider,
        );
      }
      throw new TaskPreparationSuperseded("A prerequisite changed before worker dispatch.");
    }
    if (stage.phase === "provider" && stage.runId) admittedProvider = true;
  };
  const ordinaryAdmission: EngineCommandAdmission = {
    check: async (stage) => {
      const current = await launchCurrent();
      if (!(await conflictChildAdmitted(context, current)))
        throw new Error("Conflict recovery parent or commits changed before dispatch.");
      if (context.assistantTaskAdmission && !(await context.assistantTaskAdmission(current)))
        throw new AssistantTurnPolicyDeferredError();
      if (!(await context.epicExecutionAllowed(current.epicId)))
        throw new AssistantTurnPolicyDeferredError();
      if (stage.sessionId) {
        const record = await context.store.session(stage.sessionId),
          session = record.session;
        const expectedCwd = ready.worktreeCwd ?? (await context.store.project(ready.projectId)).cwd;
        if (
          record.projectId !== ready.projectId ||
          (session.worktreeCwd ?? session.cwd) !== expectedCwd ||
          session.harness !== ready.harness ||
          session.model !== ready.model ||
          session.runtimeMode !== ready.runtimeMode ||
          JSON.stringify(withoutBackgroundOwner(session.modelSettings)) !==
            JSON.stringify(ready.modelSettings) ||
          (session.providerAccountId ?? "default") !== (ready.providerAccountId ?? "default") ||
          (stage.runId && record.runId !== stage.runId) ||
          (associated &&
            (current.sessionId !== stage.sessionId ||
              (current.runId !== stage.runId && stage.phase === "provider")))
        )
          throw new Error("The worker launch no longer owns its exact task and session.");
      }
      await checkDependencies(stage);
    },
    onAccepted: associateAccepted,
  };
  if (recovering) {
    if (!context.admitCommand || !context.assistantRecoveryAdmission)
      throw new Error("Guarded assistant recovery admission is unavailable.");
    await context.assistantRecoveryAdmission(ready);
  }
  const launch = async () =>
    launchSessionRun(
      context.store,
      context.engine,
      {
        ...ready,
        ...(recovering ? { requestId: recovery!.launchRequestId } : {}),
        work: {
          kind: recovering ? "task.recovery" : ready.repairAttempts ? "task.repair" : "task.worker",
          id: ready.id,
          occurrence: JSON.stringify([
            ...(ready.workInvocationId ? [ready.workInvocationId] : []),
            ready.createdAt,
            ready.repairAttempts ?? 0,
            ready.ownerNotices?.length ?? 0,
            ready.attemptHistory?.length ?? 0,
          ]),
        },
        ...(ready.isolate === false ? { workspaceMode: "current" as const } : {}),
        author: {
          kind: "task",
          id: ready.id,
          name: ready.title,
          reason: "kickoff",
          ...(recovering ? { operationId: recovery!.operationId } : {}),
        },
        prompt: workerPrompt(ready, projectCwd, sharedEdits),
        savedWords: await taskWords(context.store.db, ready),
      },
      async () => {
        const current = await launchCurrent();
        return (
          (await conflictChildAdmitted(context, current)) &&
          (await context.epicExecutionAllowed(current.epicId)) &&
          (!context.assistantTaskAdmission || (await context.assistantTaskAdmission(current))) &&
          (await dependenciesReady())
        );
      },
    );
  if (ready.conflictParent && !context.admitCommand)
    throw new Error("Guarded conflict recovery dispatch is unavailable on this host.");
  const ordinaryLaunch = () => (resumable ? context.resumeInterrupted(ready) : launch());
  const started = !recovering
    ? context.admitCommand
      ? await context.admitCommand(ordinaryAdmission, ordinaryLaunch)
      : await ordinaryLaunch()
    : await context.admitCommand!(
        {
          check: async (stage) => {
            try {
              const current = await context.find(ready.id);
              if (
                !current ||
                !["queued", "running"].includes(current.status) ||
                context.closing ||
                (current.epicId && context.pausedEpics.has(current.epicId)) ||
                assistantRecoveryIdentity(current) !== recovery!.source.identity
              )
                throw new Error("The queued recovery task changed before provider dispatch.");
              const budget = await context.budgetReason(current, true);
              if (budget) throw new Error(budget);
              if (stage.sessionId) {
                const record = await context.store.session(stage.sessionId),
                  session = record.session;
                if (
                  record.projectId !== ready.projectId ||
                  (session.worktreeCwd ?? session.cwd) !== recovery!.source.executionCwd ||
                  session.harness !== ready.harness ||
                  session.model !== ready.model ||
                  session.runtimeMode !== ready.runtimeMode ||
                  JSON.stringify(withoutBackgroundOwner(session.modelSettings)) !==
                    JSON.stringify(ready.modelSettings) ||
                  (session.providerAccountId ?? "default") !==
                    (ready.providerAccountId ?? "default") ||
                  (stage.runId && record.runId !== stage.runId) ||
                  (current.status === "running" &&
                    (current.sessionId !== stage.sessionId || current.runId !== stage.runId))
                )
                  throw new Error(
                    "The recovery launch no longer owns its exact new worker source.",
                  );
              }
              await context.assistantRecoveryAdmission!(current, stage);
            } catch (error) {
              await context.assistantRecoveryFailed?.(
                ready,
                `The automatic retry was fenced before provider dispatch: ${String(error).slice(0, 500)}`,
              );
              throw error;
            }
            await checkDependencies(stage);
          },
          onAccepted: async (receipt) => {
            if (!receipt.runId) return;
            const current = await readAssistantRecovery(context.store, ready.id);
            if (
              !current ||
              current.operationId !== recovery!.operationId ||
              current.state !== "queued"
            )
              throw new Error("The recovery launch receipt changed before acceptance.");
            await writeAssistantRecovery(context.store, {
              ...current,
              state: "running",
              launchedSessionId: receipt.sessionId,
              launchedRunId: receipt.runId,
              launchedAuthorityGeneration: receipt.authorityGeneration,
              updatedAt: context.now(),
            });
            await associateAccepted(receipt);
          },
        },
        launch,
      );
  if (started.deferred) {
    await context.stopWorkspaceActivity(ready);
    return await context.store.transaction(async () => {
      const current = await context.unchangedTask(ready.id, launchExpected);
      const wait: TaskWait | undefined = started.wait ? taskWaitFromWork(started.wait) : undefined;
      if (
        current?.status === "queued" &&
        current.workspaceActivityId === undefined &&
        sameWait(current.wait, wait)
      )
        return current;
      return current
        ? await context.write({
            ...current,
            workspaceActivityId: undefined,
            status: "queued",
            wait,
          })
        : ((await context.find(ready.id)) ?? ready);
    }, "critical");
  }
  return await context.store.transaction(async () => {
    const current = await context.unchangedTask(ready.id, launchExpected);
    if (!current) return (await context.find(ready.id)) ?? ready;
    const next = {
      ...current,
      stop: undefined,
      sessionId: started.sessionId,
      wait: undefined,
      runId: started.runId,
      startedAt: now,
    };
    if (started.error !== undefined)
      return context.block(
        next,
        { code: "run_failed", phase: "worker", message: started.error },
        now,
      );
    if (associated) return current;
    // Work may have dispatched this run from its own timer, outside this call's admission, so
    // no receipt callback associated it. Recording it here is the same step: the checks that
    // are still ahead of the provider compare against this row, not the one they started from.
    associated = await context.write({ ...next, status: "running", updatedAt: now });
    launchExpected = await context.taskValue(ready.id);
    return associated;
  }, "critical");
}

export async function sharedEdits(_context: TaskContext, projectCwd: string): Promise<string[]> {
  const status = await git(projectCwd, ["status", "--porcelain", "--untracked-files=no"]).catch(
    () => "",
  );
  // `git()` trims the output, so the first line may have lost its leading space.
  const files = status
    .split(/\r?\n/)
    .map((line) =>
      line
        .trim()
        .replace(/^\S{1,2}\s+/, "")
        .replace(/^.* -> /, ""),
    )
    .filter(Boolean);
  return files.length > SHARED_EDITS_LIMIT
    ? [...files.slice(0, SHARED_EDITS_LIMIT), `and ${files.length - SHARED_EDITS_LIMIT} more`]
    : files;
}
