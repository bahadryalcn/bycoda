import { isSameProject, resolveCanonicalProject } from "../domains/projects/work-visibility";
import { parseHostTask } from "./routing-input";
import { forEachAsync, mapAsync } from "../async-collections";
import { assertExpectedConfiguration } from "../configurationConflict";
import { assertExpectedWorkEdit } from "../work/attachment-refs";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  assertTaskWorkRetired,
  cancelSessionWorkRun,
  retireAbandonedTaskWork,
} from "../work/session-adapter";

import {
  canEditTask,
  canMoveTask,
  canTakeOverBlockedTask,
  EMPTY_PROMPT_ERROR,
  TASK_INPUT_REQUIRED,
  taskRequiresInstructions,
  hasUnmergedBranch,
  isNewTaskStatus,
  isTaskStatus,
  type HostTask,
} from "../../src/features/tasks/model/hostTasks";
import { cancelSessionRun, errorMessage, sessionRunState } from "../sessions/sessionRuns";
import { hasShellPhysicalOwner } from "../execution/shell-ownership";
import type { TaskContext } from "./context";
import { OWNER_STOP, restartHold } from "./stop-reasons";
import {
  conflictStopGeneration,
  fenceConflictChildren,
  releaseConflictStop,
} from "./conflict-recovery";
import { workCrewId } from "../../src/shared/model/host-contracts/work-executor";

// Shared by all boards on this store. The writer serializes reservation and
// dependency admission, but stays free for the duration of workspace removal.
const discarding = new WeakMap<TaskContext["store"], Set<string>>();
export function taskMessage<T>(
  context: TaskContext,
  task: HostTask,
  reason: string,
  work: () => Promise<T>,
): Promise<T> {
  return context.engine.withMessageAuthor
    ? context.engine.withMessageAuthor(
        { kind: "task", id: task.id, name: task.title, reason },
        work,
      )
    : work();
}

export function trackExternalRuns(
  context: TaskContext,
  source: () => number | Promise<number>,
): void {
  context.externalRunSources.push(source);
}

export async function save(context: TaskContext, raw: unknown): Promise<HostTask> {
  await context.ready;
  return context.store.db.scope(async () => {
    await context.ready;

    const input = parseHostTask(raw);
    if (workCrewId(input)) {
      if (!context.crewRunner) throw new Error("Update this host to run tasks with a crew.");
      await context.crewRunner.validate(input);
    }
    const graph = context.schedulerTasks
      ? new Map(context.schedulerTasks)
      : new Map((await context.list()).map((task) => [task.id, task]));
    graph.set(input.id, input as HostTask);
    await context.hydrateDependencies(graph, [input as HostTask]);
    const cycle = context.dependencyCycle(input.id, graph);
    if (cycle)
      throw new Error(
        `Task dependency cycle: ${cycle.join(" -> ")}. Remove a dependency to continue.`,
      );
    const requested = (
      raw as {
        status?: unknown;
      }
    ).status;
    if (requested !== undefined && !isNewTaskStatus(requested))
      throw new Error("A new task starts as to do or queued.");
    const now = context.now();
    const previous = await context.find(input.id);
    const reserved = discarding.get(context.store);
    if (
      reserved &&
      input.dependsOn?.some((id) => reserved.has(id) && !previous?.dependsOn?.includes(id))
    )
      throw new Error("A prerequisite is being deleted. Refresh the task before saving.");
    if ((raw as { expectedAbsent?: unknown }).expectedAbsent === true && previous)
      throw new Error("Task ID already exists. Choose a new ID.");
    assertExpectedWorkEdit(raw, previous, parseHostTask);
    if (workCrewId(input) && previous && (previous.crewRunId || hasUnmergedBranch(previous)))
      throw new Error(
        "Create a separate crew task; this task already belongs to a crew or has retained branch work.",
      );
    if (!previous) {
      await assertTaskWorkRetired(context.store, input.id);
      const status = requested ?? "queued";
      if (status === "queued" && !input.prompt.trim()) throw new Error(EMPTY_PROMPT_ERROR);
      const project = await resolveCanonicalProject(context.store, input.projectId);
      return await context.write({
        ...input,
        projectId: project.id,
        workInvocationId: randomUUID(),
        status,
        createdAt: now,
        updatedAt: now,
        reviewNotes: [],
      });
    }
    if (previous.status === "running" || previous.status === "verifying")
      throw new Error("Stop this task before editing it.");
    if (!canEditTask(previous.status))
      throw new Error("Only a to-do, queued or blocked task can be edited.");
    if (previous.status === "queued" && !input.prompt.trim()) throw new Error(EMPTY_PROMPT_ERROR);
    await context.store.project(previous.projectId);
    const {
      verifyCommand: _verifyCommand,
      autoMerge: _autoMerge,
      continueUntilDone: _continueUntilDone,
      executor: _executor,
      helpers: _helpers,
      // An edit starts a fresh choice of executor, model and helpers.
      resolved: _resolved,
      workspace: _workspace,
      ...kept
    } = previous;
    const updated = {
      ...kept,
      ...input,
      ...(input.inheritMaxRunMinutes && previous.runtimeLimitResolvedAt !== undefined
        ? { maxRunMinutes: previous.maxRunMinutes }
        : {}),
      wait: undefined,
      projectId: previous.projectId,
      // Work already on a branch stays there.
      ...(hasUnmergedBranch(previous) ? { isolate: true } : {}),
      ...(previous.sessionId || previous.branch ? { workspace: previous.workspace } : {}),
      // An external check still needs the owner's resource after a setting changes.
      ...(previous.status === "blocked" &&
      Boolean(input.continueUntilDone) !== Boolean(previous.continueUntilDone) &&
      !(previous.stop?.code === "repair_exhausted" && previous.stop.repair === "external")
        ? { stop: restartHold(now) }
        : {}),
      ...(input.continueUntilDone &&
      !previous.continueUntilDone &&
      previous.stop?.repair === "limit"
        ? { stop: restartHold(now) }
        : {}),
      ...(input.prompt.trim().replace(/\s+/g, " ") !==
        previous.prompt.trim().replace(/\s+/g, " ") ||
      (input.attachments !== undefined &&
        !isDeepStrictEqual(input.attachments, previous.attachments ?? []))
        ? {
            reviewFailureCount: 0,
            blockedTakeover: undefined,
            // An edited prompt is no longer the owner's original request.
            request: undefined,
            stop: restartHold(now),
            // Zero records owner input; undefined lets legacy epic recovery run.
            repairAttempts: 0,
            repairNote: undefined,
            checkFailureFingerprint: undefined,
          }
        : {}),
      updatedAt: now,
    };
    if (!isDeepStrictEqual(parseHostTask(previous), parseHostTask(updated))) {
      await assertTaskWorkRetired(context.store, previous.id);
      updated.workInvocationId = randomUUID();
      updated.conflictRecovery = undefined;
      updated.conflictParent = undefined;
      updated.repairAdvisor = undefined;
      fenceConflictChildren(previous.id);
      const fence = conflictStopGeneration(previous.id);
      const saved = await context.write(updated);
      context.store.afterCommit(() => releaseConflictStop(previous.id, fence));
      retireAbandonedTaskWork(context.store, previous.id, () => context.find(previous.id));
      return saved;
    }
    return await context.write(updated);
  });
}

export async function move(
  context: TaskContext,
  id: string,
  to: unknown,
  reviewed?: HostTask,
  expectedGeneration?: number,
): Promise<HostTask> {
  if (to === "blocked" && expectedGeneration === undefined) {
    fenceConflictChildren(id);
    context.automaticDeliveryControllers.get(id)?.abort();
  }
  await context.ready;

  if (
    context.delivering.has(id) &&
    (to !== "blocked" || !context.automaticDeliveryControllers.has(id))
  )
    throw new Error("This task is being merged.");
  const { task, generation, guardedController } = await context.transaction(async () => {
    const task = await context.find(id);
    const generation = Number(
      (
        await context.store.db
          .prepare("SELECT generation FROM task_admission_generation WHERE id=?")
          .get(id)
      )?.generation ?? 0,
    );
    if (!task) throw new Error("Task not found.");
    if (expectedGeneration !== undefined && generation !== expectedGeneration)
      throw new Error("Task changed before starting. Refresh and try again.");
    const guardedController =
      to === "blocked" && expectedGeneration !== undefined
        ? context.jobControllers.get(id)
        : undefined;
    if (to === "blocked" && expectedGeneration !== undefined) {
      fenceConflictChildren(id);
      context.automaticDeliveryControllers.get(id)?.abort();
    }
    return { task, generation, guardedController };
  });
  if (reviewed) {
    assertExpectedConfiguration({ expectedConfiguration: reviewed }, task, parseHostTask);
    if (reviewed.status !== task.status)
      throw new Error("Task changed after review. Read it again.");
    if (to !== "queued" && !(to === "todo" && reviewed.status === "queued"))
      throw new Error("Reviewed task admission only queues work or pauses an unstarted task.");
  }
  if (!isTaskStatus(to)) throw new Error("Invalid task status");
  if (task.artifactDeliveryPending && ["todo", "queued", "done"].includes(to))
    throw new Error(
      "Finish the recorded artifact delivery before restarting or completing this task.",
    );
  if ((task.crewRunId || workCrewId(task)) && to === "done")
    throw new Error(
      "Accept this assignment through its crew coordinator after independent review.",
    );
  if (!canMoveTask(task.status, to))
    throw new Error(`A ${task.status} task cannot be moved to ${to}.`);
  if (to === "blocked" && task.conflictRecovery) {
    const child = await context.find(task.conflictRecovery.childId);
    if (
      child?.conflictParent?.id === task.id &&
      child.conflictParent.createdAt === task.createdAt &&
      child.conflictParent.workInvocationId === task.workInvocationId &&
      child.conflictParent.sourceHead === task.conflictRecovery.sourceHead &&
      child.conflictParent.targetHead === task.conflictRecovery.targetHead &&
      child.conflictParent.targetDirectory === task.conflictRecovery.targetDirectory &&
      child.conflictParent.targetBranch === task.conflictRecovery.targetBranch
    )
      await cancel(context, child.id, "Conflict recovery parent was stopped.", child);
  }
  const now = context.now();
  if ((to === "queued" || to === "todo") && context.jobs.has(id))
    throw new Error("The previous verification is still stopping. Retry after it finishes.");
  if (
    ["todo", "queued", "done"].includes(to) &&
    (await hasShellPhysicalOwner(context.store, "task", id))
  )
    throw new Error(
      "The original verification command tree is not proven stopped. Inspect Host diagnostics before retrying.",
    );
  if (to === "queued" && !task.prompt.trim()) throw new Error(EMPTY_PROMPT_ERROR);
  if (to === "queued") await context.resolveAssistantRecoveryForOwner(task);
  if (to === "queued" && canTakeOverBlockedTask(task)) {
    await assertTaskWorkRetired(context.store, task.id);
    const invocation = randomUUID();
    fenceConflictChildren(id);
    const fence = conflictStopGeneration(id);
    const saved = await context.queueTakeover(
      {
        ...task,
        workInvocationId: invocation,
        conflictRecovery: undefined,
        conflictParent: undefined,
        wait: undefined,
        repairAdvisor: undefined,
      },
      now,
      task,
      generation,
    );
    if (saved.workInvocationId === invocation)
      context.store.afterCommit(() => releaseConflictStop(id, fence));
    retireAbandonedTaskWork(context.store, id, () => context.find(id));
    return saved;
  }
  if (to === "queued" && taskRequiresInstructions(task)) throw new Error(TASK_INPUT_REQUIRED);
  if (to === "todo" && task.status === "queued") {
    const saved = await context.store.transaction(async () => {
      const current = await context.unchangedTask(id, JSON.stringify(task));
      if (
        !current ||
        current.status !== "queued" ||
        (reviewed &&
          (reviewed.id !== id ||
            reviewed.updatedAt !== current.updatedAt ||
            reviewed.workInvocationId !== current.workInvocationId ||
            reviewed.projectId !== current.projectId))
      )
        throw new Error("Task changed after review. Read it again.");
      if (
        current.sessionId ||
        current.startedAt !== undefined ||
        current.runId ||
        current.crewExecutionId ||
        hasUnmergedBranch(current)
      )
        throw new Error("This task already started, so it cannot go back to To do.");
      return context.write({ ...current, status: "todo", updatedAt: now });
    });
    // A to-do task launches nothing; queueing it again starts a new invocation.
    retireAbandonedTaskWork(context.store, id, async () => {
      const latest = await context.find(id);
      return latest?.status === "todo" ? undefined : latest;
    });
    return saved;
  }
  if (to === "done" && task.status === "todo") {
    if (hasUnmergedBranch(task))
      throw new Error(
        `This task’s earlier work is on ${task.branch}. Run it again to review and merge that, or delete it to discard.`,
      );
    // The owner did it by hand: nothing ran, so there is nothing to merge.
    return await context.write({
      ...task,
      status: "done",
      retryFeedback: undefined,
      completedAt: now,
      updatedAt: now,
    });
  }
  if (to === "queued" || to === "todo") {
    await assertTaskWorkRetired(context.store, task.id);
    const workInvocationId = randomUUID();
    fenceConflictChildren(id);
    const conflictFence = conflictStopGeneration(id);
    // A task that runs again starts over in a fresh session. Unmerged work
    // stays on its branch, and the next run continues there. A task put
    // back to to-do is cleared the same way.
    const {
      sessionId: _sessionId,
      runId: _runId,
      error: _error,
      stop: _stop,
      wait: _wait,
      startedAt: _startedAt,
      completedAt: _completedAt,
      verification: _verification,
      reviewOnly: _reviewOnly,
      reviewer: _reviewer,
      crewExecutionId: _crewExecutionId,
      conflictRecovery: _conflictRecovery,
      conflictParent: _conflictParent,
      repairAdvisor: _repairAdvisor,
      diffStat: _diffStat,
      mergeError: _mergeError,
      mergeRetry: _mergeRetry,
      autoMerged: _autoMerged,
      mergedAt: _mergedAt,
      deliveredCommit: _deliveredCommit,
      ownerNotices: _ownerNotices,
      completedWithFindings,
      ...rest
    } = task;
    if (!task.merged) {
      const saved = await context.write(
        {
          ...rest,
          workInvocationId,
          ...(rest.mergeRepair ? { mergeRepair: { ...rest.mergeRepair, attempts: 0 } } : {}),
          retryFeedback: await context.retryFeedback(task),
          // An owner rerun of work finished with findings gets a fresh correction budget.
          repairAttempts: completedWithFindings ? 0 : task.repairAttempts,
          ...(completedWithFindings ? { reviewFailureCount: 0 } : {}),
          repairNote: task.repairNote,
          status: to,
          updatedAt: now,
        },
        undefined,
        task,
        generation,
      );
      context.store.afterCommit(() => releaseConflictStop(id, conflictFence));
      retireAbandonedTaskWork(context.store, id, () => context.find(id));
      return saved;
    }
    const {
      branch: _branch,
      worktreeCwd: _worktreeCwd,
      workspaceId: _workspaceId,
      workspaceGenerationId: _workspaceGenerationId,
      workspaceActivityId: _workspaceActivityId,
      deliveryState: _deliveryState,
      deliveryOperationId: _deliveryOperationId,
      deliveryArtifacts: _deliveryArtifacts,
      artifactDeliveryPending: _artifactDeliveryPending,
      artifactDeliveryActivityId: _artifactDeliveryActivityId,
      finalization: _finalization,
      baseBranch: _baseBranch,
      baseCommit: _baseCommit,
      deliveryCwd: _deliveryCwd,
      merged: _merged,
      retryFeedback: _retryFeedback,
      repairAttempts: _repairAttempts,
      repairNote: _repairNote,
      attemptHistory: _attemptHistory,
      mergeRepair: _mergeRepair,
      cleanupError: _cleanupError,
      cleanupRetryAfter: _cleanupRetryAfter,
      dependencyArtifactsPrepared: _dependencyArtifactsPrepared,
      artifactPaths: _artifactPaths,
      artifactHashes: _artifactHashes,
      deliveryRequested: _deliveryRequested,
      ...fresh
    } = rest;
    const saved = await context.write(
      { ...fresh, workInvocationId, status: to, updatedAt: now },
      undefined,
      task,
      generation,
    );
    context.store.afterCommit(() => releaseConflictStop(id, conflictFence));
    retireAbandonedTaskWork(context.store, id, () => context.find(id));
    return saved;
  }
  if (to === "blocked") {
    const ownedController = guardedController;
    const blockStopped = async () => {
      if (expectedGeneration === undefined)
        return context.block({ ...task, deliveryRequested: undefined }, OWNER_STOP, now);
      return context.transaction(async () => {
        const latest = await context.find(id);
        const currentGeneration = Number(
          (
            await context.store.db
              .prepare("SELECT generation FROM task_admission_generation WHERE id=?")
              .get(id)
          )?.generation ?? 0,
        );
        if (
          !latest ||
          currentGeneration !== expectedGeneration ||
          latest.createdAt !== task.createdAt ||
          latest.workInvocationId !== task.workInvocationId ||
          latest.status !== task.status
        )
          return latest ?? task;
        return context.block({ ...latest, deliveryRequested: undefined }, OWNER_STOP, now);
      });
    };
    if (workCrewId(task) && context.crewRunner) {
      await context.store.db.checkAuthorization();
      await context.crewRunner.stop(task);
      return await blockStopped();
    }
    if (task.status === "verifying") {
      // Keep the job registered until its shell and descendants have exited.
      await context.store.db.checkAuthorization();
      if (expectedGeneration === undefined) context.jobControllers.get(id)?.abort();
      else ownedController?.abort();
      if (
        task.reviewer &&
        (await sessionRunState(context.store, task.reviewer, 0, now)).state === "running"
      ) {
        if (
          !(await cancelSessionWorkRun(context.store, {
            sessionId: task.reviewer.sessionId!,
            runId: task.reviewer.runId!,
          }))
        )
          await cancelSessionRun(context.engine, task.reviewer);
        await context.limits.recordRun(task.reviewer, now);
      }
      return await blockStopped();
    }
    const run = { ...task, startedAt: task.startedAt ?? task.createdAt };
    if ((await sessionRunState(context.store, run, 0, now)).state === "running") {
      if (
        !(await cancelSessionWorkRun(context.store, {
          sessionId: run.sessionId!,
          runId: run.runId!,
        }))
      )
        await cancelSessionRun(context.engine, run);
      await context.limits.recordRun(run, now);
    }
    return await blockStopped();
  }
  if (to === "done" && hasUnmergedBranch(task)) {
    throw new Error(
      "Task completion does not authorize delivery. Review changes and approve the exact delivery plan.",
    );
  }
  return await context.write({
    ...task,
    status: to,
    updatedAt: now,
  });
}

export async function startTask(
  context: TaskContext,
  id: string,
  reviewed?: HostTask,
): Promise<HostTask> {
  const conflictFence = conflictStopGeneration(id);
  await context.ready;

  let { task, generation } = await context.transaction(async () => ({
    task: await context.find(id),
    generation: Number(
      (
        await context.store.db
          .prepare("SELECT generation FROM task_admission_generation WHERE id=?")
          .get(id)
      )?.generation ?? 0,
    ),
  }));
  if (!task) throw new Error("Task not found.");
  if (await hasShellPhysicalOwner(context.store, "task", id))
    throw new Error(
      "The original verification command tree is not proven stopped. Inspect Host diagnostics before retrying.",
    );
  if (reviewed) {
    assertExpectedConfiguration({ expectedConfiguration: reviewed }, task, parseHostTask);
    if (reviewed.status !== task.status)
      throw new Error("Task changed after review. Read it again.");
  }
  if (task.status === "queued") await context.resolveAssistantRecoveryForOwner(task);
  if (task.epicId && context.pausedEpics.has(task.epicId))
    throw new Error("This epic is paused. Resume it before starting its tasks.");
  if (task.epicId) {
    if ((await context.owningEpic(task.epicId))?.status === "cancelled")
      throw new Error("This epic was cancelled. Create a new task to continue its retained work.");
  }
  if (task.status !== "queued") {
    task = await context.move(id, "queued", reviewed ?? task, generation);
    const moved = task;
    generation = await context.transaction(async () => {
      const current = await context.find(id);
      const currentGeneration = Number(
        (
          await context.store.db
            .prepare("SELECT generation FROM task_admission_generation WHERE id=?")
            .get(id)
        )?.generation ?? 0,
      );
      if (!current || current.status !== "queued" || currentGeneration !== generation + 1)
        throw new Error("Task changed before starting. Refresh and try again.");
      assertExpectedConfiguration({ expectedConfiguration: moved }, current, parseHostTask);
      return currentGeneration;
    });
  }
  const accepted = await context.transaction(async () => {
    const current = await context.find(id);
    const currentGeneration = Number(
      (
        await context.store.db
          .prepare("SELECT generation FROM task_admission_generation WHERE id=?")
          .get(id)
      )?.generation ?? 0,
    );
    if (!current || current.status !== "queued" || currentGeneration !== generation)
      throw new Error("Task changed before starting. Refresh and try again.");
    assertExpectedConfiguration({ expectedConfiguration: task }, current, parseHostTask);
    await context.store.db
      .prepare("UPDATE task_admission_generation SET generation=generation+1 WHERE id=?")
      .run(id);
    generation = currentGeneration + 1;
    // Read the queue under the same transaction as its ordering writes. A
    // previous snapshot could restore another task that was stopped or edited.
    const ordered = (await context.list())
      .filter((item) => item.status === "queued" && item.id !== id)
      .sort((a, b) => (a.position ?? a.createdAt) - (b.position ?? b.createdAt));
    const accepted = await context.write({ ...current, position: 0, updatedAt: context.now() });
    await forEachAsync(
      ordered,
      async (item, index) =>
        await context.write({ ...item, position: index + 1, updatedAt: context.now() }),
    );
    return accepted;
  });
  // Acceptance is durable; the scheduler still owns capacity and dependency
  // gates. Unrelated maintenance must not hold the owner's Start response.
  // Schedule only after the enclosing commit, outside the caller's
  // short-lived Room or voice authorization.
  context.store.afterCommit(() => {
    releaseConflictStop(id, conflictFence);
    void context.tick().catch(async (error) => {
      try {
        await context.transaction(async () => {
          const current = await context.find(id);
          const currentGeneration = Number(
            (
              await context.store.db
                .prepare("SELECT generation FROM task_admission_generation WHERE id=?")
                .get(id)
            )?.generation ?? 0,
          );
          if (current?.status === "queued" && currentGeneration === generation)
            await context.block(
              current,
              {
                code: "scheduling_failed",
                phase: "scheduling",
                message: `Task scheduling failed: ${errorMessage(error)}`,
              },
              context.now(),
            );
        });
      } catch (reportError) {
        console.error("Task scheduling failure could not be recorded:", errorMessage(reportError));
      }
    });
  });
  return accepted;
}

/**
 * Reorders `ids` among themselves inside the Host's full queue for their status.
 * The caller may list only the tasks it can see; every other task keeps its place
 * and the listed ones take over the slots they already occupied. With
 * `expectedUpdatedAt` the whole move is rejected when any listed task changed
 * since the caller read it. Returns the tasks whose position changed.
 */
export async function reorder(
  context: TaskContext,
  ids: unknown,
  expectedUpdatedAt?: Readonly<Record<string, number>>,
): Promise<HostTask[]> {
  await context.ready;
  return context.store.db.scope(async () => {
    await context.ready;

    if (
      !Array.isArray(ids) ||
      ids.length > 1000 ||
      ids.some((id) => typeof id !== "string") ||
      new Set(ids).size !== ids.length ||
      (expectedUpdatedAt !== undefined &&
        ids.some((id) => typeof expectedUpdatedAt[id] !== "number"))
    )
      throw new Error("Invalid task order");
    // Check, read the queue and write under one transaction so a concurrent edit
    // cannot land between the revision check and the position writes.
    return await context.transaction(async () => {
      const tasks = await mapAsync(ids as string[], async (id) => await context.get(id));
      if (tasks.some((task) => !task)) throw new Error("Task not found.");
      if (tasks.some((task) => !["todo", "queued"].includes(task!.status)))
        throw new Error("Only queued or to-do tasks can be reordered");
      if (tasks.some((task) => task!.status !== tasks[0]!.status))
        throw new Error("Reorder tasks within one status");
      if (
        tasks.some((task) => expectedUpdatedAt && task!.updatedAt !== expectedUpdatedAt[task!.id])
      )
        throw new Error("The task queue changed. Refresh it before reordering.");
      if (!tasks.length) return [];

      const peers = (await context.list())
        .filter((item) => item.status === tasks[0]!.status)
        .sort((a, b) => (a.position ?? a.createdAt) - (b.position ?? b.createdAt));
      const listed = new Set(ids as string[]);
      const slots = peers.flatMap((peer, index) => (listed.has(peer.id) ? [index] : []));
      if (slots.length !== listed.size) throw new Error("Task not found.");
      const order = peers.map((peer) => peer.id);
      slots.forEach((slot, index) => {
        order[slot] = (ids as string[])[index]!;
      });
      const byId = new Map(peers.map((peer) => [peer.id, peer]));
      const changed = order.flatMap((id, position) => {
        const peer = byId.get(id)!;
        return peer.position === position ? [] : [{ peer, position }];
      });
      return await mapAsync(
        changed,
        async ({ peer, position }) =>
          await context.write({ ...peer, position, updatedAt: context.now() }),
      );
    });
  });
}

export async function deleteTask(
  context: TaskContext,
  id: string,
  discard = false,
  expectedUpdatedAt?: number,
): Promise<void> {
  await context.ready;

  // Capture the exact persisted value before any awaited cleanup. A timestamp
  // alone cannot distinguish two edits made within the same millisecond.
  const expected = await context.taskValue(id);
  const task =
    expected === undefined
      ? undefined
      : await context.withReviewNotes(JSON.parse(expected) as HostTask);
  let workspaceCleanupCompleted = false;
  if (task?.artifactDeliveryPending || task?.artifactDeliveryActivityId)
    throw new Error(
      "Reconcile the recorded artifact delivery before deleting this task; its source is retained.",
    );
  if (
    expectedUpdatedAt !== undefined &&
    (!Number.isSafeInteger(expectedUpdatedAt) || expectedUpdatedAt < 0)
  )
    throw new Error("Invalid task revision.");
  if (task && expectedUpdatedAt !== undefined && task.updatedAt !== expectedUpdatedAt)
    throw new Error("This task changed. Refresh it before deleting.");
  if (task) await context.deletionHold?.(task);
  if (!task || expected === undefined) return;
  const completed = task.status === "done" && !hasUnmergedBranch(task);
  const dependencyError = "Other unfinished tasks depend on this task. Remove those tasks first.";
  if (
    !completed &&
    (await context.list()).some(
      (other) => other.id !== id && other.status !== "done" && other.dependsOn?.includes(id),
    )
  )
    throw new Error(dependencyError);
  const checkDependents = async () => {
    if (
      !completed &&
      (await context.store.db
        .prepare(`SELECT 1 FROM tasks AS t, json_each(t.value, '$.dependsOn') AS dependency
        WHERE t.id<>? AND json_extract(t.value,'$.status')<>'done' AND dependency.value=? LIMIT 1`)
        .get(id, id))
    )
      throw new Error(dependencyError);
  };
  if (context.jobs.has(id))
    throw new Error("The previous verification is still stopping. Retry after it finishes.");
  if (await hasShellPhysicalOwner(context.store, "task", id))
    throw new Error(
      "The original verification command tree is not proven stopped. Inspect Host diagnostics before deleting.",
    );
  if (task?.status === "running" || task?.status === "verifying")
    throw new Error("Stop this task before deleting it.");
  let reservation: Set<string> | undefined;
  try {
    if (hasUnmergedBranch(task)) {
      if (context.delivering.has(id)) throw new Error("This task is being merged.");
      if (!discard)
        throw new Error(
          `This task’s work is on ${task.branch} and was never merged. Deleting it discards that branch.`,
        );
      await context.store.transaction(async () => {
        if ((await context.taskValue(id)) !== expected)
          throw new Error("Task changed. Refresh before deleting.");
        await checkDependents();
        const holds = discarding.get(context.store) ?? new Set<string>();
        if (holds.has(id)) throw new Error("This task is already being deleted.");
        discarding.set(context.store, holds);
        holds.add(id);
        reservation = holds;
      });
      await context.discard(task);
      workspaceCleanupCompleted = true;
    }
    await context.transaction(async () => {
      await context.store.db.checkAuthorization();
      await checkDependents();
      const deleted = await context.store.db
        .prepare("DELETE FROM tasks WHERE id=? AND value=?")
        .run(id, expected);
      if (Number(deleted.changes) !== 1)
        throw Object.assign(
          new Error(
            workspaceCleanupCompleted
              ? "Task changed during workspace cleanup. Cleanup completed, but the updated task was retained. Refresh before retrying."
              : "Task changed. The updated task was retained; refresh before deleting.",
          ),
          {
            code: "TASK_REVISION_CONFLICT",
            taskId: id,
            workspaceCleanupCompleted,
          },
        );
      context.store.afterCommit(() => {
        context.invalidateAssistantGeneration(task);
        context.onDelete?.({ id, projectId: task.projectId });
        context.onChange?.();
        context.schedulerTasks?.delete(id);
        context.registeredBudgetRuns.delete(id);
      });
      context.listCache = undefined;
      context.projectListCache.clear();
    });
    // A deleted task launches nothing again; its undispatched Work must not wait forever.
    retireAbandonedTaskWork(context.store, id, () => context.find(id));
  } finally {
    reservation?.delete(id);
  }
}

export async function validateTransfer(
  context: TaskContext,
  id: string,
  targetProjectId: string,
  expectedUpdatedAt: number,
): Promise<HostTask> {
  await context.ready;

  const task = await context.get(id);
  if (!task || task.updatedAt !== expectedUpdatedAt)
    throw new Error("Task changed; read it before transferring.");
  const target = await resolveCanonicalProject(context.store, targetProjectId);
  if (await isSameProject(context.store, task.projectId, target.id))
    throw new Error("Choose a different project.");
  if (
    task.status !== "todo" ||
    task.startedAt ||
    task.sessionId ||
    task.branch ||
    task.worktreeCwd ||
    task.epicId ||
    task.stewardId ||
    workCrewId(task) ||
    task.crewRunId ||
    task.workspace ||
    task.deliveryCwd ||
    task.reviewer ||
    task.dependsOn?.length ||
    (await context.list()).some((other) => other.dependsOn?.includes(id))
  )
    throw new Error("Only an unstarted independent to-do task can move between projects.");
  if (context.jobs.has(id)) throw new Error("Wait for task verification to stop.");
  return task;
}

export async function transfer(
  context: TaskContext,
  id: string,
  targetProjectId: string,
  expectedUpdatedAt: number,
): Promise<HostTask> {
  await context.ready;

  return await context.transaction(async () => {
    const target = await resolveCanonicalProject(context.store, targetProjectId);
    const task = await context.validateTransfer(id, target.id, expectedUpdatedAt);
    return await context.write({ ...task, projectId: target.id, updatedAt: context.now() });
  });
}

export async function readNotes(
  context: TaskContext,
  id: string,
  rawIds: unknown,
): Promise<HostTask> {
  await context.ready;
  return context.store.db.scope(async () => {
    await context.ready;

    const task = await context.find(id);
    if (!task) throw new Error("Task not found.");
    if (
      !Array.isArray(rawIds) ||
      rawIds.length > 10000 ||
      rawIds.some((id) => typeof id !== "string")
    )
      throw new Error("Invalid review note IDs.");
    const ids = new Set(rawIds as string[]);
    if ([...ids].some((id) => !task.reviewNotes?.some((note) => note.id === id)))
      throw new Error("Review note not found.");
    if (!task.reviewNotes?.some((note) => ids.has(note.id) && note.readAt === undefined))
      return task;
    const now = context.now();
    return await context.write({
      ...task,
      reviewNotes: task.reviewNotes?.map((note) =>
        ids.has(note.id) && note.readAt === undefined ? { ...note, readAt: now } : note,
      ),
      updatedAt: now,
    });
  });
}

export async function resolveNote(
  context: TaskContext,
  id: string,
  noteId: unknown,
  resolved: unknown,
): Promise<HostTask> {
  await context.ready;
  return context.store.db.scope(async () => {
    await context.ready;

    const task = await context.find(id);
    if (!task) throw new Error("Task not found.");
    if (typeof resolved !== "boolean") throw new Error("Invalid review note status.");
    if (typeof noteId !== "string" || !task.reviewNotes?.some((note) => note.id === noteId))
      throw new Error("Review note not found.");
    if (
      (task.reviewNotes.find((note) => note.id === noteId)!.resolvedAt !== undefined) ===
      resolved
    )
      return task;
    const now = context.now();
    return await context.write({
      ...task,
      reviewNotes: task.reviewNotes.map((note) =>
        note.id === noteId
          ? { ...note, resolvedAt: resolved ? now : undefined, updatedAt: now }
          : note,
      ),
      updatedAt: now,
    });
  });
}

export async function cancel(
  context: TaskContext,
  id: string,
  reason: string,
  expectedChild?: HostTask,
): Promise<void> {
  if (!expectedChild) {
    fenceConflictChildren(id);
    context.automaticDeliveryControllers.get(id)?.abort();
  }
  await context.ready;

  const { task, generation } = expectedChild
    ? await context.transaction(async () => ({
        task: await context.find(id),
        generation: Number(
          (
            await context.store.db
              .prepare("SELECT generation FROM task_admission_generation WHERE id=?")
              .get(id)
          )?.generation ?? 0,
        ),
      }))
    : { task: await context.find(id), generation: 0 };
  if (
    expectedChild &&
    (!task ||
      task.createdAt !== expectedChild.createdAt ||
      task.workInvocationId !== expectedChild.workInvocationId ||
      JSON.stringify(task.conflictParent) !== JSON.stringify(expectedChild.conflictParent))
  )
    return;
  if (task?.conflictRecovery) {
    const child = await context.find(task.conflictRecovery.childId);
    if (
      child?.conflictParent?.id === task.id &&
      child.conflictParent.createdAt === task.createdAt &&
      child.conflictParent.workInvocationId === task.workInvocationId &&
      child.conflictParent.sourceHead === task.conflictRecovery.sourceHead &&
      child.conflictParent.targetHead === task.conflictRecovery.targetHead &&
      child.conflictParent.targetDirectory === task.conflictRecovery.targetDirectory &&
      child.conflictParent.targetBranch === task.conflictRecovery.targetBranch
    )
      await cancel(context, child.id, reason, child);
  }
  // Active verification must reach Stop so its controller is aborted. The job
  // stays registered during process-tree cleanup, retaining retry/delete gates.
  if (context.jobs.has(id) && task?.status !== "running" && task?.status !== "verifying")
    throw new Error("The previous verification is still stopping. Retry after it finishes.");
  if (task?.status === "running" || task?.status === "verifying")
    await context.move(id, "blocked", undefined, expectedChild ? generation : undefined);
  else if (
    task?.status === "queued" ||
    (task?.status === "review" &&
      (task.autoMerge || task.deliveryRequested || context.automaticDeliveryControllers.has(id)))
  ) {
    if (!expectedChild)
      await context.block(
        { ...task, deliveryRequested: undefined },
        { code: "owner_stopped", message: reason },
        context.now(),
      );
    else
      await context.transaction(async () => {
        const current = await context.find(id);
        const currentGeneration = Number(
          (
            await context.store.db
              .prepare("SELECT generation FROM task_admission_generation WHERE id=?")
              .get(id)
          )?.generation ?? 0,
        );
        if (
          !current ||
          current.status !== task.status ||
          currentGeneration !== generation ||
          current.createdAt !== expectedChild.createdAt ||
          current.workInvocationId !== expectedChild.workInvocationId ||
          JSON.stringify(current.conflictParent) !== JSON.stringify(expectedChild.conflictParent)
        )
          return;
        fenceConflictChildren(id);
        context.automaticDeliveryControllers.get(id)?.abort();
        await context.block(
          { ...current, deliveryRequested: undefined },
          { code: "owner_stopped", message: reason },
          context.now(),
        );
      });
  }
}
