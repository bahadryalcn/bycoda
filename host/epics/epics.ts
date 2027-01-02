import { isSameProject, resolveCanonicalProject } from "../domains/projects/work-visibility";
import { withoutBackgroundOwner } from "../../src/shared/model/host-contracts/delegation";
import { retireReviewedPlanner } from "./planner-retirement";
import type { HostEngine } from "../engine";
import { resolveEpicRunModel } from "./model-routing";
import { readSessionWorkReceipt, retireAbandonedWork } from "../work/session-adapter";
import { routingRun, routingWait, routingWaitDue } from "../tasks/model-routing";
import { parseHostEpic } from "./routing-input";
import { lastTurnReply } from "../sessions/turn-reply";
import { flatMapAsync, mapAsync, someAsync } from "../async-collections";
import { deferredAssistantTurn } from "../assistant/core/assistant-turn-policy";
import { AsyncResource } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { epicStateFromTasks } from "../../src/shared/model/workProjection";
import { assertExpectedConfiguration } from "../configurationConflict";
import { resolveHostWorktreeAsync } from "../git/git-worktrees";
import {
  EPIC_CANCELLED,
  epicPlanNeedsApproval,
  epicPlanReviews,
  parseEpicPlan,
  type EpicPlan,
  type EpicSettings,
} from "../../src/features/tasks/model/hostEpics";
import {
  STOPPED_BY_USER,
  HOST_INTERRUPTED,
  cancelSessionRun,
  errorMessage,
  launchSessionRun,
  sessionRunState,
  type SessionRunEngine,
} from "../sessions/sessionRuns";
import type { HostStore } from "../store";
import type { HostTasks } from "../tasks/tasks";
import {
  FINAL_ACCEPTANCE_CRITERIA,
  finalReviewPrompt,
  finalTaskFingerprint,
  plannerPrompt,
  type HostEpic,
} from "./epic-prompts";
import { epicWords } from "../sessions/saved-words";
import {
  NO_VERDICT,
  parseReviewVerdict,
  type HostTask,
} from "../../src/features/tasks/model/hostTasks";
import {
  acceptanceReviewInstructions,
  hasTaskAcceptanceReport,
  parseTaskAcceptance,
} from "../../src/features/tasks/model/taskAcceptance";
import { hasUnmergedBranch, orderTasksForDeletion } from "../../src/features/tasks/model/taskRules";
const FEEDBACK_LIMIT = 8000;
const MAX_PLANNER_FORMAT_REPAIRS = 2;
const MISSING_EPIC_TASK = "An epic task was deleted. Create a new epic to plan the missing work.";
const EPIC_WORK_KINDS = ["goal.planner", "goal.finalReview"];
/** An owner decision made on an older read of the epic is refused; callers that did not
 * send a version (older desktops, mobile) keep the unguarded behavior. */
function assertReviewedVersion(epic: HostEpic, expectedUpdatedAt: number | undefined): void {
  if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== epic.updatedAt)
    throw new Error("This epic changed. Review the plan again before deciding.");
}
/** Plans a job in its lead project and follows ordinary board tasks across projects.
 * Tasks start after their dependencies are merged; progression uses the board timer. */
export class HostEpics {
  onDelete?: (epic: { id: string }) => void;
  readonly ready: Promise<void>;
  private readonly engine: SessionRunEngine;
  private readonly waitForRun?: HostEngine["waitForRun"];
  private readonly assistantPlanning = new Set<string>();
  private readonly retiredAssistantEpics = new Set<string>();
  /** Runs the scheduler outside the request that asked for it: work that starts later must not
   * take that request's admission or author. */
  private readonly wake = AsyncResource.bind(() => {
    this.store.db.outsideScope(() => {
      void this.tasks.tick().catch((error) => console.error("Epic scheduling failed:", error));
    });
  });
  constructor(
    private readonly store: HostStore,
    engine: SessionRunEngine & Partial<Pick<HostEngine, "waitForRun">>,
    private readonly tasks: HostTasks,
    private readonly now: () => number = Date.now,
  ) {
    // The Store's AsyncLocal authorization follows an admitted owner request
    // across preparation and SQL waits. Scheduler calls have no request grant.
    this.waitForRun = engine.waitForRun?.bind(engine);
    this.engine = {
      withCommandAdmission: engine.withCommandAdmission?.bind(engine),
      withMessageAuthor: (author, work) => {
        const perform = () =>
          engine.withMessageAuthor ? engine.withMessageAuthor(author, work) : work();
        if (author.kind !== "task") return perform();
        const check = async () => {
          if (this.tasks.isAssistantDeletionHeld(author.id))
            throw new Error("This epic is held for owner-reviewed deletion.");
          if (author.id.startsWith("assistant-")) {
            const current = await this.find(author.id);
            if (!current || current.status === "cancelled" || current.awaitingOwnerRestart)
              throw new Error(
                "The original assistant epic was deleted or awaits an explicit owner restart.",
              );
          }
        };
        if (engine.withCommandAdmission) return engine.withCommandAdmission({ check }, perform);
        return check().then(perform);
      },
      command: async (command) => {
        await store.db.checkAuthorization();
        return engine.command(command);
      },
      updateSession: async (id, patch) => {
        await store.db.checkAuthorization();
        return engine.updateSession(id, patch);
      },
    };
    this.ready = (async () => {
      await store.ready;
      await tasks.ready;
      await store.db.scope(async () => {
        await store.db.exec(
          "CREATE TABLE IF NOT EXISTS goals (id TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE INDEX IF NOT EXISTS goals_origin_session ON goals(json_extract(value, '$.origin.sessionId'));",
        );
        await store.db.exec(
          "CREATE INDEX IF NOT EXISTS goals_scheduler_status ON goals(json_extract(value, '$.status'))",
        );
        await store.db.exec(
          "UPDATE goals SET value=json_set(json_remove(value, '$.autoMerge'), '$.deliveryApprovalRequired', json('true')) WHERE json_extract(value, '$.autoMerge')=1",
        );
        // An upgraded host must not turn unrecorded planner/final-review history into zero usage.
        const hasRecordedRun = store.db.prepare(
          "SELECT 1 FROM task_run_budget_ledger WHERE session_id=? AND run_id=? AND goal_id=?",
        );
        for (const epic of await this.all()) {
          const finalReceipt = await this.finalReceipt(epic);
          if (
            finalReceipt?.runId &&
            epic.finalAcceptance?.startedAt !== undefined &&
            !(await hasRecordedRun.get(finalReceipt.sessionId, finalReceipt.runId, epic.id))
          )
            await tasks.budgets.register({
              epicId: epic.id,
              role: "final-review",
              sessionId: finalReceipt.sessionId,
              runId: finalReceipt.runId,
              startedAt: epic.finalAcceptance.startedAt,
            });
          const runs = [
            ...(epic.plannerSessionId || epic.plannerStartedAt !== undefined
              ? [{ sessionId: epic.plannerSessionId, runId: epic.plannerRunId }]
              : []),
            ...(epic.finalAcceptance?.sessionId || epic.finalAcceptance?.startedAt !== undefined
              ? [
                  {
                    sessionId: epic.finalAcceptance.sessionId ?? finalReceipt?.sessionId,
                    runId: epic.finalAcceptance.runId ?? finalReceipt?.runId,
                  },
                ]
              : []),
            ...(epic.finalAcceptanceHistory ?? []).filter((run) => run.sessionId),
          ];
          if (
            await someAsync(
              runs,
              async (run) =>
                !run.sessionId ||
                !run.runId ||
                !(await hasRecordedRun.get(run.sessionId, run.runId, epic.id)),
            )
          )
            await tasks.budgets.markUnknownHistory({ epicId: epic.id });
        }
        tasks.onTick(async () => await this.work());
        tasks.limits.trackRuns(async () =>
          (await this.all(false, true)).flatMap((epic) =>
            epic.status === "planning" && epic.plannerSessionId && epic.plannerRunId
              ? [{ sessionId: epic.plannerSessionId, runId: epic.plannerRunId }]
              : epic.status === "running" &&
                  epic.finalAcceptance?.status === "running" &&
                  epic.finalAcceptance.sessionId &&
                  epic.finalAcceptance.runId &&
                  epic.finalAcceptance.accountedRunId !== epic.finalAcceptance.runId
                ? [{ sessionId: epic.finalAcceptance.sessionId, runId: epic.finalAcceptance.runId }]
                : [],
          ),
        );
        tasks.trackExternalRuns(async () => await this.runningFinalReviews());
      });
    })();
  }
  /** Bind only this operation, never the persisted epic's autonomous lifetime. */
  withAuthorization<T>(authorized: () => Promise<boolean>, work: () => Promise<T>): Promise<T> {
    return this.store.db.withAuthorization(authorized, async () => {
      await this.store.db.checkAuthorization();
      return work();
    });
  }
  /** The task board's tick, which settles planners and epic progress. */
  tick(): Promise<void> {
    return this.tasks.tick();
  }
  /** Oldest first, with the last scheduler-observed progress and usage. */
  async list(): Promise<HostEpic[]> {
    await this.ready;

    return await this.store.db.readScope(async () => {
      const epics = await this.all();
      const usage = await this.tasks.budgets.readEpicUsage(epics.map((epic) => epic.id));
      return epics.map((epic) => ({
        ...epic,
        budgetUsage: usage.get(epic.id),
      }));
    });
  }
  /** One epic as stored, without usage; undefined when it does not exist. */
  async read(id: string): Promise<HostEpic | undefined> {
    await this.ready;
    return this.find(id);
  }
  /** Adds an epic and starts its planner. */
  async create(raw: unknown): Promise<HostEpic> {
    await this.ready;
    const epic = await this.newEpic(raw);
    const admitted = await this.store.transaction(() => this.write(epic, "insert"));
    return this.plan(admitted);
  }
  /**
   * Adds an epic and starts nothing. It may join the caller's transaction. After the commit the
   * scheduler starts the planner, and it does the same for an epic a stopped Host left here.
   */
  async admit(raw: unknown): Promise<HostEpic> {
    await this.ready;
    return this.store.transaction(async () => {
      const epic = await this.write(await this.newEpic(raw), "insert");
      this.store.afterCommit(this.wake);
      return epic;
    });
  }
  private async newEpic(raw: unknown): Promise<HostEpic> {
    const parsed = parseHostEpic(raw);
    if (await this.find(parsed.id)) throw new Error("This epic already exists.");
    const aliasToCanonical = new Map<string, string>();
    for (const projectId of parsed.projectIds)
      aliasToCanonical.set(projectId, (await resolveCanonicalProject(this.store, projectId)).id);
    const remapRecord = <T>(
      record: Record<string, T> | undefined,
    ): Record<string, T> | undefined => {
      if (!record) return undefined;
      const next: Record<string, T> = {};
      for (const [key, value] of Object.entries(record)) {
        const mapped = aliasToCanonical.get(key) ?? key;
        if (!(mapped in next) || mapped === key) next[mapped] = value;
      }
      return next;
    };
    const input: typeof parsed = {
      ...parsed,
      leadProjectId: aliasToCanonical.get(parsed.leadProjectId) ?? parsed.leadProjectId,
      projectIds: [...new Set(parsed.projectIds.map((id) => aliasToCanonical.get(id) ?? id))],
      ...(parsed.workspaces ? { workspaces: remapRecord(parsed.workspaces) } : {}),
      ...(parsed.verifyDefaults?.verifyCommand
        ? {
            verifyDefaults: {
              ...parsed.verifyDefaults,
              verifyCommand: remapRecord(parsed.verifyDefaults.verifyCommand),
            },
          }
        : {}),
    };
    const now = this.now();
    return { ...input, status: "planning", taskIds: [], createdAt: now, updatedAt: now };
  }
  /** Updates operational settings and existing tasks atomically. */
  async update(id: string, raw: unknown, expectedUpdatedAt: unknown): Promise<HostEpic> {
    await this.ready;

    const epic = await this.get(id);
    if (expectedUpdatedAt !== epic.updatedAt)
      throw new Error("This epic changed. Close and reopen settings before saving.");
    if (epic.status === "done" || epic.status === "cancelled")
      throw new Error("Only an active epic can be edited.");
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw new Error("Invalid epic settings");
    const settings = raw as EpicSettings;
    const keys = ["autoMerge", "continueUntilDone", "maxRunningTasks", "maxRunMinutes", "budget"];
    if (
      Object.keys(raw).some((key) => !keys.includes(key)) ||
      typeof settings.autoMerge !== "boolean" ||
      typeof settings.continueUntilDone !== "boolean" ||
      !Number.isInteger(settings.maxRunningTasks) ||
      settings.maxRunningTasks < 0 ||
      !Number.isInteger(settings.maxRunMinutes)
    )
      throw new Error("Invalid epic settings");
    if (settings.autoMerge && epic.isolate === false)
      throw new Error("Automatic merge requires isolated tasks.");
    if (epic.status === "planning" && settings.maxRunMinutes !== epic.maxRunMinutes)
      throw new Error("Wait for planning to finish before changing the run limit.");
    const parsed = parseHostEpic({
      ...epic,
      ...settings,
      maxRunningTasks: settings.maxRunningTasks || undefined,
    });
    const now = this.now();
    const updated = await this.tasks.transaction(async () => {
      const current = await this.get(id);
      if (current.updatedAt !== expectedUpdatedAt || !isDeepStrictEqual(current, epic))
        throw new Error("This epic changed. Close and reopen settings before saving.");
      await this.tasks.updateEpicSettings(epic.id, epic.taskIds, {
        autoMerge: false,
        ...(Boolean(epic.continueUntilDone) !== settings.continueUntilDone
          ? { continueUntilDone: settings.continueUntilDone }
          : {}),
        ...(epic.maxRunMinutes !== settings.maxRunMinutes
          ? { maxRunMinutes: settings.maxRunMinutes }
          : {}),
      });
      return await this.write({
        ...epic,
        autoMerge: undefined,
        deliveryApprovalRequired: parsed.autoMerge || epic.deliveryApprovalRequired || undefined,
        continueUntilDone: parsed.continueUntilDone,
        maxRunningTasks: parsed.maxRunningTasks,
        maxRunMinutes: parsed.maxRunMinutes,
        runLimitExplicit:
          (parsed.maxRunMinutes === 0 && (epic.maxRunMinutes !== 0 || epic.runLimitExplicit)) ||
          undefined,
        budget: parsed.budget,
        budgetStop: undefined,
        updatedAt: Math.max(now, epic.updatedAt + 1),
      });
    });
    this.store.afterCommit(() => {
      void this.tasks.tick().catch((error) => console.error("Epic task scheduling failed:", error));
    });
    return updated;
  }
  /** Creates the tasks of a plan the owner approved. `expectedUpdatedAt` is the version the
   * owner reviewed; an epic changed since is refused. */
  async approve(id: string, expectedUpdatedAt?: number): Promise<HostEpic> {
    await this.ready;

    const epic = await this.get(id);
    assertReviewedVersion(epic, expectedUpdatedAt);
    if (epic.status !== "awaiting-approval")
      throw new Error("Only a plan waiting for approval can be approved.");
    const next = await this.start(epic, this.now());
    this.store.afterCommit(() => {
      void this.tasks.tick().catch((error) => console.error("Epic task scheduling failed:", error));
    });
    return next;
  }
  /** Plans again, from a plan waiting for approval or a failed planning,
   * with the owner's feedback when given. */
  async replan(
    id: string,
    feedback?: unknown,
    reviewed?: HostEpic,
    expectedUpdatedAt?: number,
  ): Promise<HostEpic> {
    await this.ready;

    const epic = await this.get(id);
    assertReviewedVersion(epic, expectedUpdatedAt);
    if (reviewed) {
      assertExpectedConfiguration({ expectedConfiguration: reviewed }, epic, parseHostEpic);
      if (reviewed.updatedAt !== epic.updatedAt || reviewed.status !== epic.status)
        throw new Error("Epic changed after review. Read it again.");
    }
    const failedPlanning = epic.status === "blocked" && !epic.taskIds.length;
    if (epic.status !== "awaiting-approval" && !failedPlanning)
      throw new Error("Only an epic whose plan was not started can be planned again.");
    if (
      feedback !== undefined &&
      (typeof feedback !== "string" || feedback.length > FEEDBACK_LIMIT || feedback.includes("\0"))
    )
      throw new Error("Invalid plan feedback");
    const {
      plan,
      planError,
      plannerSessionId,
      plannerRunId,
      plannerStartedAt,
      plannerRequestId: _plannerRequestId,
      plannerRepairAttempts,
      plannerRecoveryPending,
      feedback: earlier,
      ...rest
    } = epic;
    const note = typeof feedback === "string" ? feedback.trim() : "";
    return await this.plan(
      {
        ...rest,
        ...(note ? { feedback: note } : {}),
        status: "planning",
        updatedAt: this.now(),
      },
      epic,
    );
  }
  /** Stops the epic: its planner, its running tasks as Stop does, and its
   * queued tasks, which are blocked. Branches stay. */
  async cancel(id: string): Promise<HostEpic> {
    await this.ready;

    // Read and written in one transaction, so a concurrent `start` either sees
    // the cancellation or has already listed the tasks this stops. Written
    // first, so a tick in between does not take the epic up again.
    // A cancelled epic whose tasks did not all stop retries only those.
    const { epic, cancelled } = await this.store.transaction(async () => {
      const epic = await this.get(id);
      if (epic.status === "cancelled" && epic.unstoppedTaskIds?.length)
        return { epic, cancelled: epic };
      if (epic.status === "done" || epic.status === "cancelled")
        throw new Error(`This epic is already ${epic.status}.`);
      const cancelled = await this.write({
        ...epic,
        status: "cancelled",
        updatedAt: this.now(),
      });
      return { epic, cancelled };
    });
    const retry = epic.status === "cancelled";
    if (epic.status === "planning") await this.stopPlanner(epic);
    if (!retry) {
      await this.stopFinalReview(epic);
      // A cancelled epic launches no planner or final review again.
      await retireAbandonedWork(this.store, id, EPIC_WORK_KINDS).catch((error) =>
        console.error("Could not retire an epic's queued Work:", errorMessage(error)),
      );
    }
    const unstopped: string[] = [];
    for (const taskId of retry ? epic.unstoppedTaskIds! : epic.taskIds) {
      await this.store.db.checkAuthorization();
      try {
        await this.tasks.cancel(taskId, EPIC_CANCELLED);
      } catch (error) {
        console.error("Could not stop an epic task:", errorMessage(error));
        // Decided by the task's state, not the error: a stop that threw after
        // the task left its active state is not a failure to stop it.
        const status = (await this.tasks.get(taskId))?.status;
        if (status === "running" || status === "verifying" || status === "queued")
          unstopped.push(taskId);
      }
    }
    if (!unstopped.length && !cancelled.unstoppedTaskIds) return cancelled;
    return await this.store.transaction(async () => {
      const current = await this.get(id);
      return await this.write({
        ...current,
        unstoppedTaskIds: unstopped.length ? unstopped : undefined,
        updatedAt: Math.max(this.now(), current.updatedAt + 1),
      });
    });
  }
  /** Deletes an epic none of whose tasks is running. Its tasks stay on the
   * board unless `withTasks`, which also discards their unmerged branches. */
  async delete(id: string, withTasks = false): Promise<void> {
    await this.ready;

    const epic = await this.find(id);
    if (!epic) return;
    const own = await flatMapAsync(epic.taskIds, async (taskId) => {
      const task = await this.tasks.get(taskId);
      return task ? [task] : [];
    });
    if (own.some((task) => task.status === "running" || task.status === "verifying"))
      throw new Error("Stop this epic’s running tasks before deleting it.");
    if (epic.status === "planning") await this.stopPlanner(epic);
    await this.stopFinalReview(epic);
    if (withTasks && own.some(hasUnmergedBranch))
      throw new Error(
        "Unmerged work is protected. Review or discard those tasks individually before deleting the epic with its tasks.",
      );
    if (withTasks)
      for (const task of orderTasksForDeletion(own)) {
        await this.store.db.checkAuthorization();
        await this.tasks.delete(task.id, false);
      }
    await this.tasks.transaction(async () => {
      const deleted = await this.store.db.prepare("DELETE FROM goals WHERE id=?").run(id);
      if (Number(deleted.changes) > 0) {
        await this.tasks.detachEpic(id);
        await this.closeAssistantJob(id);
        this.store.afterCommit(() => this.onDelete?.({ id }));
        this.store.afterCommit(async () => {
          await retireAbandonedWork(this.store, id, EPIC_WORK_KINDS);
        });
      }
    });
  }
  /** An Assistant job whose epic was deleted would be a permanent orphan; close it with the epic.
   * Written straight to the job row (version bumped like the repository does), not through
   * `controlEpic`, which would look for the epic just removed. */
  private async closeAssistantJob(epicId: string): Promise<void> {
    if (!epicId.startsWith("assistant-")) return;
    const table = await this.store.db
      .prepare("SELECT 1 AS found FROM sqlite_master WHERE type='table' AND name='assistant_jobs'")
      .get();
    if (!table) return;
    const now = this.now();
    await this.store.db
      .prepare(
        `UPDATE assistant_jobs SET
           value=json_set(value,'$.status','cancelled','$.summary','Epic deleted by owner.','$.updatedAt',?,'$.version',version+1),
           version=version+1, updated_at=?
         WHERE json_extract(value,'$.goalId')=? AND deleted_at IS NULL
           AND json_extract(value,'$.status') NOT IN ('done','failed','cancelled')`,
      )
      .run(now, now, epicId);
  }
  /** No cleanup or cancellation here: the exact chain was already retired. */
  async deleteStoppedAssistantEpic(id: string, expectedValue: string): Promise<void> {
    await this.ready;
    const row = await this.store.db.prepare("SELECT value FROM goals WHERE id=?").get(id);
    if (
      !id.startsWith("assistant-") ||
      row?.value !== expectedValue ||
      !this.tasks.isAssistantDeletionHeld(id)
    )
      throw new Error("The selected epic changed or lost its deletion hold.");
    const epic = JSON.parse(expectedValue) as HostEpic;
    if (
      !["done", "cancelled"].includes(epic.status) ||
      (await this.store.db
        .prepare("SELECT 1 FROM tasks WHERE json_extract(value,'$.goalId')=? LIMIT 1")
        .get(id))
    )
      throw new Error("The epic still has live task metadata or has not stopped.");
    const deleted = await this.store.db
      .prepare("DELETE FROM goals WHERE id=? AND value=?")
      .run(id, expectedValue);
    if (Number(deleted.changes) !== 1)
      throw new Error("The exact stopped epic changed before deletion.");
    this.store.afterCommit(() => {
      this.retiredAssistantEpics.add(id);
      this.onDelete?.({ id });
    });
  }
  async markAssistantDeletionQuiescent(id: string, expectedValue: string): Promise<void> {
    const row = await this.store.db.prepare("SELECT value FROM goals WHERE id=?").get(id);
    if (row?.value !== expectedValue || !this.tasks.isAssistantDeletionHeld(id))
      throw new Error("The selected epic changed during Stop.");
    const epic = JSON.parse(expectedValue) as HostEpic;
    await this.write({
      ...epic,
      status: epic.status === "done" ? "done" : "cancelled",
      awaitingOwnerRestart: true,
      plannerRecoveryPending: undefined,
      ...(epic.finalAcceptance?.status === "running"
        ? {
            finalAcceptance: {
              ...epic.finalAcceptance,
              status: "failed",
              recoveryPending: undefined,
              error: "Stopped for owner-reviewed job deletion.",
            },
          }
        : {}),
      updatedAt: this.now(),
    });
  }
  async restoreAssistantDeletedEpic(snapshot: HostEpic): Promise<HostEpic> {
    await this.ready;
    parseHostEpic(snapshot);
    if (!snapshot.id.startsWith("assistant-"))
      throw new Error("Only the original assistant epic may be restored.");
    return this.store.transaction(async () => {
      if (await this.find(snapshot.id))
        throw new Error("An epic with this identity already exists. Nothing was restored.");
      for (const id of snapshot.projectIds) await this.store.project(id);
      const value: HostEpic = {
        ...snapshot,
        status: snapshot.status === "done" ? "done" : "cancelled",
        awaitingOwnerRestart: true,
        plannerRecoveryPending: undefined,
        deliveryApprovalRequired: true,
        ...(snapshot.finalAcceptance?.status === "running"
          ? {
              finalAcceptance: {
                ...snapshot.finalAcceptance,
                status: "failed",
                recoveryPending: undefined,
                requestId: undefined,
                error: "Restored quiescent; independent review needs an explicit owner decision.",
              },
            }
          : {}),
        updatedAt: this.now(),
      };
      await this.store.db.checkAuthorization();
      await this.store.db
        .prepare("INSERT INTO goals(id,value) VALUES(?,?)")
        .run(value.id, JSON.stringify(value));
      return value;
    }, "critical");
  }
  /** Settles planners and brings every epic's progress up to date. Called by
   * the task board's tick, before queued tasks start. */
  private async work(): Promise<void> {
    const now = this.now();
    const active = await this.all(false, true);
    for (const epic of active) {
      if (this.tasks.isAssistantDeletionHeld(epic.id) || epic.awaitingOwnerRestart) continue;
      try {
        const budgetRun =
          epic.status === "planning" && epic.plannerSessionId
            ? {
                sessionId: epic.plannerSessionId,
                runId: epic.plannerRunId,
                startedAt: epic.plannerStartedAt ?? epic.createdAt,
              }
            : epic.finalAcceptance?.status === "running"
              ? {
                  ...epic.finalAcceptance,
                  startedAt: epic.finalAcceptance.startedAt ?? epic.updatedAt,
                }
              : undefined;
        if (
          epic.budget &&
          budgetRun &&
          (await sessionRunState(this.store, budgetRun, 0, now)).state === "running"
        ) {
          const budget = await this.tasks.budgets.evaluate({ epicId: epic.id }, epic.budget);
          if (budget.blocked) {
            const reason = budget.reasons.join(" ");
            if (epic.status === "planning") {
              await this.stopPlanner(epic);
              await this.blockPlanning(
                { ...epic, budgetStop: reason, budgetUsage: budget.usage },
                reason,
                now,
              );
            } else {
              await this.stopFinalReview(epic);
              await this.blockFinalReview(
                { ...epic, budgetStop: reason, budgetUsage: budget.usage },
                reason,
                now,
              );
            }
            continue;
          }
        }
        if (epic.status === "planning" && epic.plannerRecoveryPending) {
          await this.resumePlanner(epic, now);
        } else if (
          epic.status === "blocked" &&
          !epic.taskIds.length &&
          epic.planError === `The planner failed: ${HOST_INTERRUPTED}` &&
          (await this.canResumePlanner(epic))
        ) {
          await this.queuePlannerRecovery(epic, HOST_INTERRUPTED, now);
        } else if (epic.status === "planning" && !epic.plannerSessionId) {
          await this.plan(epic);
        } else if (epic.status === "planning") await this.settlePlanner(epic, now);
      } catch (error) {
        console.error("Could not settle an epic planner:", errorMessage(error));
      }
    }
    if (active.length) {
      const following = await this.follow(await this.all(true), now);
      for (const epic of following) {
        if (epic.status !== "running" && epic.status !== "blocked") continue;
        if (epic.finalReview && epic.finalAcceptance?.status === "pending")
          await this.startFinalReview(epic, now);
        else if (epic.finalReview && epic.finalAcceptance?.status === "running")
          await this.settleFinalReview(epic, now);
      }
    }
    await this.tasks.budgets.syncEpicUsage();
  }
  private async all(followOnly = false, planningOnly = false): Promise<HostEpic[]> {
    return await this.store.db.readScope(async () => {
      return (
        await this.store.db
          .prepare(
            followOnly
              ? "SELECT value FROM goals WHERE json_extract(value, '$.status') IN ('running', 'blocked')"
              : planningOnly
                ? "SELECT value FROM goals WHERE json_extract(value, '$.status') IN ('planning', 'blocked', 'running')"
                : "SELECT value FROM goals",
          )
          .all()
      )
        .map((row) => JSON.parse(String(row.value)) as HostEpic)
        .sort((a, b) => a.createdAt - b.createdAt);
    });
  }
  private async find(id: string): Promise<HostEpic | undefined> {
    const row = await this.store.db.prepare("SELECT value FROM goals WHERE id=?").get(id);
    return row ? (JSON.parse(String(row.value)) as HostEpic) : undefined;
  }
  private async get(id: string): Promise<HostEpic> {
    return await this.store.db.scope(async () => {
      const epic = await this.find(id);
      if (!epic) throw new Error("Epic not found.");
      return epic;
    });
  }
  private async write(epic: HostEpic, reviewed?: HostEpic | "insert"): Promise<HostEpic> {
    if (epic.autoMerge) epic = { ...epic, autoMerge: undefined, deliveryApprovalRequired: true };
    return await this.store.db.scope(async () => {
      // Nested scope reuse does not repeat FIFO admission. Recheck after any
      // awaited reconciliation/preparation before this concrete write as well.
      await this.store.db.checkAuthorization();
      const current = await this.find(epic.id);
      if (reviewed === "insert" && current) throw new Error("This epic already exists.");
      if (
        reviewed &&
        reviewed !== "insert" &&
        !isDeepStrictEqual(current, JSON.parse(JSON.stringify(reviewed)))
      )
        throw new Error("Epic changed after planning admission. Read it again.");
      if (epic.id.startsWith("assistant-")) {
        if (
          (!current && this.retiredAssistantEpics.has(epic.id)) ||
          (current?.awaitingOwnerRestart && !epic.awaitingOwnerRestart)
        )
          throw new Error(
            "The original assistant epic was deleted or awaits an explicit owner restart.",
          );
      }
      if (reviewed === "insert") {
        await this.store.db
          .prepare("INSERT INTO goals(id,value) VALUES(?,?)")
          .run(epic.id, JSON.stringify(epic));
        return epic;
      }
      if (!current || current.createdAt !== epic.createdAt) throw new Error("Epic not found.");
      // A cancel can land while the scheduler works from an older copy. The cancel always wins.
      if (current.status === "cancelled" && epic.status !== "cancelled") return current;
      epic = { ...epic, updatedAt: Math.max(epic.updatedAt, current.updatedAt + 1) };
      await this.store.db
        .prepare("UPDATE goals SET value=? WHERE id=?")
        .run(JSON.stringify(epic), epic.id);
      return epic;
    });
  }
  /** Checked before each automatic launch: no run starts for a cancelled epic. */
  private async mayLaunch(id: string): Promise<boolean> {
    const current = await this.find(id);
    return (
      !!current && current.status !== "cancelled" && (await this.tasks.epicExecutionAllowed(id))
    );
  }
  /** A cancel that landed during a launch did not know this run. Returns whether it stopped it. */
  private async stopIfCancelled(
    saved: HostEpic,
    run: { sessionId?: string; runId?: string },
  ): Promise<boolean> {
    if (saved.status !== "cancelled") return false;
    if (run.sessionId && run.runId) await cancelSessionRun(this.engine, run);
    return true;
  }
  /** A zero-provider proof does not authorize replacing a later owner decision. */
  private async resetDeferredTurn(epic: HostEpic, next: HostEpic): Promise<void> {
    const expected = JSON.stringify(epic);
    await this.store.transaction(async () => {
      const row = await this.store.db.prepare("SELECT value FROM goals WHERE id=?").get(epic.id);
      if (
        !row ||
        String(row.value) !== expected ||
        epic.status === "cancelled" ||
        epic.awaitingOwnerRestart ||
        this.tasks.isAssistantDeletionHeld(epic.id)
      )
        return;
      // The hours fence can remain while its unstarted turn is parked. Owner,
      // budget and deletion holds must not be consumed or rewritten by recovery.
      const held = await this.store.db
        .prepare(
          "SELECT goal_id FROM task_goal_holds WHERE goal_id=? UNION SELECT goal_id FROM task_goal_reason_holds WHERE goal_id=? AND reason<>'assistant-hours' UNION SELECT goal_id FROM task_goal_deletion_holds WHERE goal_id=? LIMIT 1",
        )
        .get(epic.id, epic.id, epic.id);
      if (held) return;
      await this.write(next);
    }, "critical");
  }
  private async blockPlanning(epic: HostEpic, planError: string, now: number, reviewed?: HostEpic) {
    return await this.write(
      {
        ...epic,
        status: "blocked",
        plannerRecoveryPending: undefined,
        planError,
        updatedAt: now,
      },
      reviewed,
    );
  }
  /** Starts the planner in the lead project's folder. */
  private async plan(epic: HostEpic, reviewed?: HostEpic): Promise<HostEpic> {
    if (epic.plannerSessionId || !routingWaitDue(epic, this.now())) return epic;
    if (!(await this.tasks.epicExecutionAllowed(epic.id))) return epic;
    if (this.assistantPlanning.has(epic.id)) return (await this.find(epic.id)) ?? epic;
    this.assistantPlanning.add(epic.id);
    try {
      // New epics already have an insert-only admission. A replan replaces its reviewed version.
      if (reviewed) epic = await this.store.transaction(() => this.write(epic, reviewed));
      if (this.tasks.isAssistantDeletionHeld(epic.id) || epic.awaitingOwnerRestart)
        throw new Error("The original assistant epic is held or awaits an owner restart.");
      let admitted = epic;
      const now = this.now();
      const budget = await this.tasks.budgets.evaluate({ epicId: epic.id }, epic.budget, {
        starting: true,
      });
      if (budget.blocked)
        return await this.blockPlanning(
          { ...epic, budgetStop: budget.reasons.join(" "), budgetUsage: budget.usage },
          budget.reasons.join(" "),
          now,
          admitted,
        );
      let projects;
      try {
        projects = await mapAsync(epic.projectIds, async (projectId) => {
          const project = await this.store.project(projectId);
          return {
            name: project.name,
            cwd: project.cwd,
            ...(epic.workspaces?.[projectId]?.checkoutCwd
              ? {
                  workingCwd: await resolveHostWorktreeAsync(
                    project.cwd,
                    epic.workspaces[projectId].checkoutCwd,
                  ),
                }
              : {}),
            lead: projectId === epic.leadProjectId,
          };
        });
      } catch (error) {
        return await this.blockPlanning(epic, errorMessage(error), now, admitted);
      }
      const { resolution, target: plannerTarget } = await resolveEpicRunModel(
        this.store,
        epic,
        "goal.planner",
      );
      if (!resolution.ok && resolution.reason === "noEligibleEntry") {
        const wait = routingWait(resolution);
        if (JSON.stringify(epic.modelRoutingWait) === JSON.stringify(wait)) return epic;
        return await this.write(
          { ...epic, modelRoutingWait: wait, error: wait.reason, updatedAt: now },
          admitted,
        );
      }
      epic = await this.write(
        {
          ...epic,
          plannerTarget,
          plannerRequestId: epic.plannerRequestId ?? randomUUID(),
          modelRoutingWait: undefined,
          error: undefined,
        },
        admitted,
      );
      admitted = epic;
      const checkAdmission = async () => {
        const current = await this.find(epic.id);
        assertExpectedConfiguration({ expectedConfiguration: admitted }, current, parseHostEpic);
        if (
          !current ||
          current.status !== "planning" ||
          current.awaitingOwnerRestart ||
          current.createdAt !== admitted.createdAt
        )
          throw new Error("Epic changed after planning admission. Read it again.");
      };
      const launch = async () =>
        launchSessionRun(
          this.store,
          this.engine,
          {
            projectId: epic.leadProjectId,
            work: { kind: "goal.planner", id: epic.id, occurrence: epic.plannerRequestId! },
            ...(epic.isolate !== undefined &&
            (epic.isolate === false || !epic.workspaces?.[epic.leadProjectId]?.checkoutCwd)
              ? { workspaceMode: epic.isolate ? ("worktree" as const) : ("current" as const) }
              : {}),
            ...(projects.find((project) => project.lead)?.workingCwd
              ? { worktreeCwd: projects.find((project) => project.lead)!.workingCwd }
              : {}),
            harness: plannerTarget.harness,
            providerAccountId: plannerTarget.providerAccountId,
            model: plannerTarget.model,
            modelSettings: plannerTarget.modelSettings,
            runtimeMode: epic.runtimeMode,
            title: `Plan: ${epic.title}`.slice(0, 200),
            author: { kind: "task", id: epic.id, name: epic.title, reason: "planning" },
            prompt: plannerPrompt(epic, projects),
            attachments: epic.attachments,
            savedWords: await epicWords(this.store.db, epic),
          },
          async () => {
            await checkAdmission();
            return this.tasks.epicExecutionAllowed(epic.id);
          },
        );
      const started = this.engine.withCommandAdmission
        ? await this.engine.withCommandAdmission({ check: checkAdmission }, launch)
        : await launch();
      if (started.deferred) {
        await checkAdmission();
        return epic;
      }
      const planning: HostEpic = {
        ...epic,
        status: "planning",
        plannerSessionId: started.sessionId,
        plannerRunId: started.runId,
        plannerStartedAt: now,
        updatedAt: now,
        budgetUsage: budget.usage,
        budgetStop: undefined,
      };
      try {
        if (started.sessionId && started.runId)
          await this.tasks.budgets.register({
            epicId: epic.id,
            role: "planner",
            sessionId: started.sessionId,
            runId: started.runId,
            startedAt: now,
          });
        if (started.error !== undefined)
          return await this.blockPlanning(
            planning,
            `Could not start the planner: ${started.error}`,
            now,
            admitted,
          );
        return await this.write(planning, admitted);
      } catch (error) {
        if (started.sessionId && started.runId)
          return retireReviewedPlanner(
            this.store,
            this.engine,
            this.waitForRun,
            epic.id,
            { sessionId: started.sessionId, runId: started.runId },
            error,
          );
        throw error;
      }
    } finally {
      this.assistantPlanning.delete(epic.id);
    }
  }
  private async stopPlanner(epic: HostEpic): Promise<void> {
    const run = {
      sessionId: epic.plannerSessionId,
      runId: epic.plannerRunId,
      startedAt: epic.plannerStartedAt ?? epic.createdAt,
    };
    if (
      epic.plannerSessionId &&
      (await sessionRunState(this.store, run, 0, this.now())).state === "running"
    ) {
      await cancelSessionRun(this.engine, run);
      await this.tasks.limits.recordRun(run, this.now());
    }
  }
  /** Resume only host-authored infrastructure interruptions, never an owner
   * stop, a stale turn, or a persistence failure carrying a different note. */
  private async canResumePlanner(epic: HostEpic): Promise<boolean> {
    try {
      const session = await this.store.session(epic.plannerSessionId ?? "");
      const last = session.session.blocks.at(-1);
      return (
        session.status === "interrupted" &&
        (!epic.plannerRunId || session.runId === epic.plannerRunId) &&
        last?.role === "system" &&
        (last.text.trim() === "Host stopped. This turn was interrupted." ||
          last.text.trim() ===
            "Host restarted. This turn was interrupted; inspect its work before continuing.")
      );
    } catch {
      return false;
    }
  }
  private async queuePlannerRecovery(
    epic: HostEpic,
    error: string,
    now: number,
    formatRepair = false,
  ): Promise<void> {
    const pending = await this.write(
      {
        ...epic,
        status: "planning",
        planError: error,
        plannerRecoveryPending: true,
        plannerRepairAttempts: (epic.plannerRepairAttempts ?? 0) + Number(formatRepair),
        updatedAt: now,
      },
      epic,
    );
    await this.resumePlanner(pending, now);
  }
  /** Retain the conversation and its inspected evidence. Daily limits delay
   * recovery rather than turning a recoverable interruption into a blocker. */
  private async resumePlanner(epic: HostEpic, now: number): Promise<void> {
    const budget = await this.tasks.budgets.evaluate({ epicId: epic.id }, epic.budget, {
      starting: true,
    });
    if (budget.blocked) {
      await this.blockPlanning(
        { ...epic, budgetStop: budget.reasons.join(" "), budgetUsage: budget.usage },
        budget.reasons.join(" "),
        now,
      );
      return;
    }
    try {
      const sessionId = epic.plannerSessionId!;
      const session = await this.store.session(sessionId);
      if (
        session.runId !== epic.plannerRunId ||
        session.status === "running" ||
        (session.status === "interrupted" && !(await this.canResumePlanner(epic)))
      ) {
        await this.blockPlanning(
          epic,
          "The planner recovery no longer owns its recorded turn. Replan to continue.",
          now,
        );
        return;
      }
      if (
        this.tasks.admissionClosed ||
        this.tasks.isAssistantDeletionHeld(epic.id) ||
        epic.awaitingOwnerRestart
      )
        return;
      const target = session.session;
      const resumedLaunch = await launchSessionRun(
        this.store,
        this.engine,
        {
          projectId: epic.leadProjectId,
          harness: target.harness,
          model: target.model,
          modelSettings: target.modelSettings,
          providerAccountId: target.providerAccountId,
          runtimeMode: target.runtimeMode,
          title: target.title ?? epic.title,
          resumeSessionId: sessionId,
          attachments: epic.attachments,
          work: { kind: "goal.planner", id: epic.id, occurrence: `resume:${epic.plannerRunId}` },
          author: { kind: "task", id: epic.id, name: epic.title, reason: "planner recovery" },
          prompt: [
            "Continue the existing read-only planning conversation. Reuse the projects and evidence already inspected; do not edit files, commit, start implementation, switch branches, ask for approval or enter plan mode.",
            `The host could not complete planning: ${epic.planError ?? HOST_INTERRUPTED}`,
            "Return a corrected, self-contained plan in the required fenced json shape, using only the project's allowed paths and valid acyclic dependencies. Preserve the original objective and constraints. If the host interrupted the turn, continue the unfinished plan from the existing evidence.",
          ].join("\n\n"),
        },
        () => this.mayLaunch(epic.id),
      );
      if (resumedLaunch.deferred) return;
      if (resumedLaunch.error) throw new Error(resumedLaunch.error);
      const { runId } = await this.store.session(sessionId);
      const saved = await this.write({
        ...epic,
        status: "planning",
        planError: undefined,
        plannerRunId: runId,
        plannerStartedAt: now,
        plannerRecoveryPending: undefined,
        updatedAt: now,
      });
      if (await this.stopIfCancelled(saved, { sessionId, runId })) return;
      const resumed = await this.store.session(sessionId);
      if (resumed.runId)
        await this.tasks.budgets.register({
          epicId: epic.id,
          role: "planner",
          sessionId,
          runId: resumed.runId,
          startedAt: now,
        });
    } catch (error) {
      await this.blockPlanning(epic, `Could not resume the planner: ${errorMessage(error)}`, now);
    }
  }
  /** Follows the planner to its reply and reads the plan from it. */
  private async settlePlanner(epic: HostEpic, now: number): Promise<void> {
    const run = {
      sessionId: epic.plannerSessionId,
      runId: epic.plannerRunId,
      startedAt: epic.plannerStartedAt ?? epic.createdAt,
      // Why the planner is being stopped, saved before it was cancelled.
      error: epic.planError,
    };
    const outcome = await sessionRunState(this.store, run, epic.maxRunMinutes, now);
    if (outcome.state === "running") return;
    if (outcome.state === "overLimit") {
      await this.write({ ...epic, planError: outcome.error }, epic);
      await cancelSessionRun(this.engine, run);
      return;
    }
    await this.tasks.limits.recordRun(run, now);
    if (outcome.status !== "succeeded") {
      if (
        await deferredAssistantTurn(this.store, epic.plannerSessionId, epic.plannerRunId, epic.id)
      ) {
        await this.resetDeferredTurn(epic, {
          ...epic,
          status: "planning",
          plannerSessionId: undefined,
          plannerRunId: undefined,
          plannerStartedAt: undefined,
          plannerRecoveryPending: undefined,
          planError: undefined,
          updatedAt: now,
        });
        return;
      }
      if (
        outcome.error === HOST_INTERRUPTED &&
        !epic.planError &&
        (await this.canResumePlanner(epic))
      ) {
        await this.queuePlannerRecovery(epic, HOST_INTERRUPTED, now);
        return;
      }
      await this.blockPlanning(
        epic,
        outcome.status === "cancelled"
          ? STOPPED_BY_USER
          : `The planner failed: ${outcome.error ?? "its run failed."}`,
        now,
        epic,
      );
      return;
    }
    // The planner's whole last turn: the plan may sit in an earlier message
    // than its last one, or in a plan block when it answered in plan mode.
    const blocks = (await this.store.session(epic.plannerSessionId ?? "")).session.blocks;
    const reply = lastTurnReply(blocks, { includePlan: true });
    const paths = new Map(
      await mapAsync(epic.projectIds, async (projectId) => [
        (await this.store.project(projectId)).cwd,
        projectId,
      ]),
    );
    let plan: EpicPlan;
    try {
      plan = parseEpicPlan(reply, [...paths.keys()]);
    } catch (error) {
      if (
        epic.continueUntilDone &&
        (epic.plannerRepairAttempts ?? 0) < MAX_PLANNER_FORMAT_REPAIRS
      ) {
        await this.queuePlannerRecovery(epic, errorMessage(error), now, true);
        return;
      }
      await this.blockPlanning(epic, errorMessage(error), now, epic);
      return;
    }
    const planned: HostEpic = {
      ...epic,
      plan: {
        ...plan,
        tasks: plan.tasks.map((task) => ({
          ...task,
          projectId: paths.get(task.project),
        })),
      },
      planError: undefined,
      updatedAt: now,
    };
    if (epicPlanNeedsApproval(planned))
      await this.write({ ...planned, status: "awaiting-approval" }, epic);
    else await this.start(planned, now, epic);
  }
  /** Creates a task on the board for every task of the plan. */
  private async start(epic: HostEpic, now: number, reviewed = epic): Promise<HostEpic> {
    const planned = epic.plan?.tasks ?? [];
    let missingProject: string | undefined;
    try {
      for (const task of planned) await this.store.project(task.projectId ?? "");
    } catch (error) {
      missingProject = errorMessage(error);
    }
    const ids = new Map(planned.map((task) => [task.key, randomUUID()]));
    const { verifyCommand } = epic.verifyDefaults;
    const review = epicPlanReviews(epic).task;
    // No queued task may escape without its owning epic's complete task list.
    return await this.tasks.transaction(async () => {
      // The caller read the epic before this transaction; an owner cancel, a
      // replan or another start may have landed since, and must stay as it is.
      const current = await this.get(epic.id);
      if (current.status === "cancelled" || current.taskIds.length) return current;
      if (!isDeepStrictEqual(current, reviewed))
        throw new Error("This epic changed. Review the plan again before deciding.");
      if (missingProject) return await this.blockPlanning(epic, missingProject, now);
      for (const task of planned) {
        await this.store.db.checkAuthorization();
        const projectId = task.projectId!;
        const command = verifyCommand?.[projectId];
        const dependsOn = task.dependsOn.map((key) => ids.get(key)!);
        await this.tasks.save({
          id: ids.get(task.key),
          title: task.title,
          prompt: task.prompt,
          ...(epic.attachments?.length ? { attachments: epic.attachments } : {}),
          projectId,
          ...(epic.executor ? { executor: epic.executor } : {}),
          ...(epic.helpers ? { helpers: epic.helpers } : {}),
          harness: epic.harness,
          modelChoice: routingRun(epic).modelChoice,
          providerAccountId: epic.providerAccountId,
          model: epic.model,
          modelSettings: epic.modelSettings,
          runtimeMode: epic.runtimeMode,
          // Zero is the Host default, which an omitted limit inherits; an explicit 0 is unlimited.
          ...(epic.maxRunMinutes || epic.runLimitExplicit
            ? { maxRunMinutes: epic.maxRunMinutes }
            : {}),
          ...(epic.isolate !== undefined ? { isolate: epic.isolate } : {}),
          ...(epic.workspaces?.[projectId] ? { workspace: epic.workspaces[projectId] } : {}),
          ...(epic.manualStart ? { status: "todo" } : {}),
          ...(command ? { verifyCommand: command } : {}),
          review,
          ...(epic.deliveryApprovalRequired ? { deliveryApprovalRequired: true } : {}),
          ...(epic.continueUntilDone ? { continueUntilDone: true } : {}),
          epicId: epic.id,
          ...(dependsOn.length ? { dependsOn } : {}),
          ...(epic.sprintIntent ? { sprintIntent: epic.sprintIntent } : {}),
        });
      }
      return await this.write({
        ...epic,
        status: "running",
        planError: undefined,
        error: undefined,
        taskIds: planned.map((task) => ids.get(task.key)!),
        updatedAt: now,
      });
    });
  }
  /** Brings the status of every epic with tasks in line with them. */
  private async follow(epics: HostEpic[], now: number): Promise<HostEpic[]> {
    if (!epics.some((epic) => epic.taskIds.length)) return epics;
    let tasks = await this.tasks.taskIndex(epics.flatMap((epic) => epic.taskIds));
    let recoveredTasks: Map<string, HostTask> | undefined;
    return await mapAsync(epics, async (epic) => {
      if (!epic.taskIds.length) return epic;
      for (const id of epic.taskIds) {
        const task = tasks.get(id);
        if (task?.status !== "blocked" || task.repairAttempts !== undefined) continue;
        const recovered = await this.tasks.recoverEpicReview(id, epic.id);
        if (recovered) {
          recoveredTasks ??= new Map(tasks);
          recoveredTasks.set(id, recovered);
          tasks = recoveredTasks;
        }
      }
      const state = epicStateFromTasks(epic, tasks);
      if (epic.finalReview && epic.finalAcceptance?.status === "pending") {
        const attached = await this.attachFinalReceipt(epic, now);
        if (attached) return attached;
      }
      if (epicPlanReviews(epic).final && state.status === "done") {
        const fingerprint = finalTaskFingerprint(epic, tasks);
        const final = epic.finalAcceptance;
        if (final?.status !== "running" && epic.taskIds.some((id) => !tasks.has(id))) {
          if (final?.missingTask && epic.status === "blocked") return epic;
          return this.blockFinalReview(
            {
              ...epic,
              finalAcceptance: {
                ...final,
                status: "failed",
                taskFingerprint: fingerprint,
                missingTask: true,
              },
            },
            MISSING_EPIC_TASK,
            now,
          );
        }
        if (final?.taskFingerprint === fingerprint && final.status === "passed") {
          return await this.write({ ...epic, status: "done", error: undefined, updatedAt: now });
        } else if (
          final?.status === "failed" &&
          (final.taskFingerprint === fingerprint ||
            final.invalidatedTaskFingerprint === fingerprint)
        ) {
          if (epic.status !== "blocked" || epic.error !== final.note)
            return await this.write({
              ...epic,
              status: "blocked",
              error: final.note,
              updatedAt: now,
            });
        } else if (final?.status === "running") {
          // The owning tick settles or rejects this exact review; reads never launch a run.
          if (epic.status !== "running")
            return await this.write({
              ...epic,
              status: "running",
              error: undefined,
              updatedAt: now,
            });
        } else if (
          final?.status !== "pending" ||
          final.taskFingerprint !== fingerprint ||
          epic.status !== "running"
        ) {
          return await this.write({
            ...epic,
            status: "running",
            error: undefined,
            finalAcceptance: {
              status: "pending",
              taskFingerprint: fingerprint,
              requestId: randomUUID(),
            },
            finalAcceptanceHistory: final?.sessionId
              ? [...(epic.finalAcceptanceHistory ?? []), final].slice(-5)
              : epic.finalAcceptanceHistory,
            updatedAt: now,
          });
        }
        return epic;
      }
      if (
        epic.finalReview &&
        epic.finalAcceptance?.status === "running" &&
        state.status !== "done"
      ) {
        // Retained until the tick can cancel its owned session and reject stale results.
        return epic;
      }
      if (state.status === epic.status && state.error === epic.error) return epic;
      return await this.write({
        ...epic,
        status: state.status,
        error: state.error,
        updatedAt: now,
      });
    });
  }
  /** The owner can request a fresh final check without rerunning implementation. */
  async recheckFinalReview(id: string, expectedUpdatedAt: unknown): Promise<HostEpic> {
    await this.ready;

    const epic = await this.get(id);
    if (epic.updatedAt !== expectedUpdatedAt)
      throw new Error("This epic changed. Refresh before rechecking.");
    if (
      !epic.finalReview ||
      epic.status === "cancelled" ||
      epic.status === "planning" ||
      epic.finalAcceptance?.status === "running"
    )
      throw new Error("Only a completed or failed final epic review can be rechecked.");
    const tasks = await this.tasks.taskIndex(epic.taskIds);
    if (epic.taskIds.some((id) => !tasks.has(id))) throw new Error(MISSING_EPIC_TASK);
    if (
      epic.taskIds.length === 0 ||
      epic.taskIds.some((taskId) => tasks.get(taskId)?.status !== "done")
    )
      throw new Error("Finish and deliver all epic tasks before the final review.");
    const now = this.now();
    const next = await this.write({
      ...epic,
      status: "running",
      error: undefined,
      finalAcceptanceHistory: epic.finalAcceptance?.sessionId
        ? [...(epic.finalAcceptanceHistory ?? []), epic.finalAcceptance].slice(-5)
        : epic.finalAcceptanceHistory,
      finalAcceptance: {
        status: "pending",
        taskFingerprint: finalTaskFingerprint(epic, tasks),
        requestId: randomUUID(),
      },
      updatedAt: Math.max(now, epic.updatedAt + 1),
    });
    this.store.afterCommit(() => {
      void this.tasks.tick().catch((error) => console.error("Epic task scheduling failed:", error));
    });
    return next;
  }
  private async runningFinalReviews(): Promise<number> {
    return (await this.all(false, true)).filter(
      (epic) => epic.status === "running" && epic.finalAcceptance?.status === "running",
    ).length;
  }
  /** A pending database write can lag an accepted provider launch at host shutdown. */
  private async finalReceipt(epic: HostEpic) {
    const requestId = epic.finalAcceptance?.requestId;
    if (!requestId) return;
    const work = await readSessionWorkReceipt(this.store, {
      kind: "goal.finalReview",
      id: epic.id,
      occurrence: requestId,
    });
    return work.exists ? work.receipt : this.store.receiptStatus(`goal-final:${requestId}:send`);
  }
  private async attachFinalReceipt(epic: HostEpic, now: number): Promise<HostEpic | undefined> {
    const final = epic.finalAcceptance;
    const receipt = await this.finalReceipt(epic);
    if (!receipt?.runId) return;
    let executionWorkspace: { cwd: string; workspaceId?: string };
    try {
      executionWorkspace = await this.reviewerExecutionWorkspace(receipt.sessionId, epic);
    } catch (error) {
      return await this.blockFinalReview(
        epic,
        `Final review no longer owns its recorded execution workspace: ${errorMessage(error)}`,
        now,
      );
    }
    if (
      final?.executionWorkspace &&
      (executionWorkspace.cwd !== final.executionWorkspace.cwd ||
        executionWorkspace.workspaceId !== final.executionWorkspace.workspaceId)
    )
      return await this.blockFinalReview(
        epic,
        "Final review no longer owns its recorded execution workspace.",
        now,
      );
    const startedAt = final?.startedAt ?? now;
    await this.tasks.budgets.register({
      epicId: epic.id,
      role: "final-review",
      sessionId: receipt.sessionId,
      runId: receipt.runId,
      startedAt,
    });
    return await this.write({
      ...epic,
      finalAcceptance: {
        ...final!,
        status: "running",
        sessionId: receipt.sessionId,
        runId: receipt.runId,
        executionWorkspace,
        startedAt,
        freshnessUnknown: !final?.workspaceFingerprint || undefined,
      },
      updatedAt: now,
    });
  }
  private async blockFinalReview(epic: HostEpic, note: string, now: number): Promise<HostEpic> {
    const missingTask =
      epic.finalAcceptance?.missingTask ||
      (await this.tasks.taskIndex(epic.taskIds)).size < epic.taskIds.length;
    if (missingTask) note = MISSING_EPIC_TASK;
    return await this.write({
      ...epic,
      status: "blocked",
      error: note,
      finalAcceptance: {
        ...epic.finalAcceptance!,
        status: "failed",
        missingTask: missingTask || undefined,
        note,
        completedAt: now,
        recoveryPending: undefined,
        formatRepairPending: undefined,
      },
      updatedAt: now,
    });
  }
  private async finalWorkspaceFingerprint(
    epic: HostEpic,
    tasks: ReadonlyMap<string, HostTask>,
  ): Promise<string | undefined> {
    const results: Array<[string, string]> = [];
    for (let index = 0; index < epic.taskIds.length; index += 4) {
      const batch = await Promise.all(
        epic.taskIds.slice(index, index + 4).map(async (id) => {
          const task = tasks.get(id);
          try {
            return [id, task ? await this.tasks.resultFingerprint(task) : undefined] as const;
          } catch {
            // A removed project or failed read is unknown evidence, never an unchanged result.
            return [id, undefined] as const;
          }
        }),
      );
      if (batch.some(([, fingerprint]) => !fingerprint)) return;
      results.push(...batch.map(([id, fingerprint]) => [id, fingerprint!] as [string, string]));
    }
    return createHash("sha256").update(JSON.stringify(results)).digest("hex");
  }
  private async startFinalReview(epic: HostEpic, now: number): Promise<void> {
    if (epic.status !== "running") return;
    if (!(await this.tasks.epicExecutionAllowed(epic.id))) return;
    if (await this.attachFinalReceipt(epic, now)) return;
    if (epic.finalAcceptance?.sessionId || !routingWaitDue(epic, now)) return;
    const budget = await this.tasks.budgets.evaluate({ epicId: epic.id }, epic.budget, {
      starting: true,
    });
    if (budget.blocked) {
      await this.blockFinalReview(
        { ...epic, budgetStop: budget.reasons.join(" "), budgetUsage: budget.usage },
        budget.reasons.join(" "),
        now,
      );
      return;
    }
    const tasks = await this.tasks.taskIndex(epic.taskIds);
    if (epic.taskIds.some((id) => tasks.get(id)?.status !== "done")) {
      await this.blockFinalReview(
        epic,
        "Finish and deliver all epic tasks before rechecking final acceptance.",
        now,
      );
      return;
    }
    try {
      const requestId = epic.finalAcceptance?.requestId ?? randomUUID();
      if (!epic.finalAcceptance?.requestId)
        epic = await this.write({
          ...epic,
          finalAcceptance: { ...epic.finalAcceptance!, requestId },
        });
      const workspaceFingerprint = await this.finalWorkspaceFingerprint(epic, tasks);
      const current = await this.find(epic.id);
      if (
        !current ||
        current.status !== "running" ||
        current.finalAcceptance?.status !== "pending" ||
        current.finalAcceptance.requestId !== requestId ||
        current.updatedAt !== epic.updatedAt
      )
        return;
      const currentTasks = await this.tasks.taskIndex(epic.taskIds);
      if (
        finalTaskFingerprint(current, currentTasks) !== epic.finalAcceptance!.taskFingerprint ||
        epic.taskIds.some((id) => currentTasks.get(id)?.status !== "done")
      ) {
        await this.blockFinalReview(
          {
            ...current,
            finalAcceptance: {
              ...current.finalAcceptance,
              invalidatedTaskFingerprint: finalTaskFingerprint(current, currentTasks),
            },
          },
          "Delivered tasks changed while preparing final review. Recheck the current result.",
          this.now(),
        );
        return;
      }
      const currentBudget = await this.tasks.budgets.evaluate({ epicId: epic.id }, current.budget, {
        starting: true,
      });
      if (currentBudget.blocked) {
        await this.blockFinalReview(
          {
            ...current,
            budgetStop: currentBudget.reasons.join(" "),
            budgetUsage: currentBudget.usage,
          },
          currentBudget.reasons.join(" "),
          this.now(),
        );
        return;
      }
      const projects = await mapAsync(epic.projectIds, async (id) => {
        const project = await this.store.project(id);
        return {
          id,
          cwd: await resolveHostWorktreeAsync(
            project.cwd,
            epic.workspaces?.[id]?.checkoutCwd ?? project.cwd,
          ),
        };
      });
      const { resolution, target: finalReviewTarget } = await resolveEpicRunModel(
        this.store,
        epic,
        "goal.finalReview",
      );
      const fresh = await this.find(epic.id);
      if (!fresh || fresh.updatedAt !== current.updatedAt || fresh.finalAcceptance?.sessionId)
        return;
      if (!resolution.ok && resolution.reason === "noEligibleEntry") {
        const wait = routingWait(resolution);
        if (JSON.stringify(epic.modelRoutingWait) !== JSON.stringify(wait))
          await this.write({
            ...fresh,
            modelRoutingWait: wait,
            error: wait.reason,
            updatedAt: now,
          });
        return;
      }
      const launchAt = this.now();
      epic = await this.write({
        ...current,
        finalReviewTarget,
        modelRoutingWait: undefined,
        error: undefined,
        finalAcceptance: {
          ...current.finalAcceptance!,
          startedAt: launchAt,
          workspaceFingerprint,
          freshnessUnknown: !workspaceFingerprint || undefined,
        },
      });
      const started = await launchSessionRun(
        this.store,
        this.engine,
        {
          requestId: `goal-final:${requestId}`,
          work: { kind: "goal.finalReview", id: epic.id, occurrence: requestId },
          projectId: epic.leadProjectId,
          ...(epic.isolate !== undefined &&
          (epic.isolate === false || !epic.workspaces?.[epic.leadProjectId]?.checkoutCwd)
            ? { workspaceMode: epic.isolate ? ("worktree" as const) : ("current" as const) }
            : {}),
          worktreeCwd: projects.find((project) => project.id === epic.leadProjectId)!.cwd,
          harness: finalReviewTarget.harness,
          providerAccountId: finalReviewTarget.providerAccountId,
          model: finalReviewTarget.model,
          modelSettings: finalReviewTarget.modelSettings,
          runtimeMode: epic.runtimeMode,
          title: `Final review: ${epic.title}`.slice(0, 200),
          author: { kind: "task", id: epic.id, name: epic.title, reason: "final review" },
          prompt: finalReviewPrompt(epic, tasks, projects),
          attachments: epic.attachments,
        },
        () => this.mayLaunch(epic.id),
      );
      if (started.deferred) return;
      const executionWorkspace = started.sessionId
        ? await this.reviewerExecutionWorkspace(started.sessionId, epic)
        : undefined;
      const reviewing: HostEpic = {
        ...epic,
        status: "running",
        error: undefined,
        finalAcceptance: {
          status: "running",
          taskFingerprint: finalTaskFingerprint(epic, tasks),
          requestId,
          workspaceFingerprint,
          freshnessUnknown: !workspaceFingerprint || undefined,
          sessionId: started.sessionId,
          runId: started.runId,
          executionWorkspace,
          startedAt: launchAt,
        },
        updatedAt: now,
        budgetUsage: currentBudget.usage,
        budgetStop: undefined,
      };
      if (started.sessionId && started.runId)
        await this.tasks.budgets.register({
          epicId: epic.id,
          role: "final-review",
          sessionId: started.sessionId,
          runId: started.runId,
          startedAt: launchAt,
        });
      if (started.error)
        await this.blockFinalReview(
          reviewing,
          `Could not start final review: ${started.error}`,
          now,
        );
      else await this.stopIfCancelled(await this.write(reviewing), started);
    } catch (error) {
      await this.blockFinalReview(epic, errorMessage(error), now);
    }
  }
  private async stopFinalReview(epic: HostEpic): Promise<void> {
    const final = epic.finalAcceptance;
    if (
      final?.status === "running" &&
      final.sessionId &&
      (
        await sessionRunState(
          this.store,
          {
            ...final,
            startedAt: final.startedAt ?? epic.updatedAt,
          },
          0,
          this.now(),
        )
      ).state === "running"
    ) {
      await cancelSessionRun(this.engine, final);
      await this.tasks.limits.recordRun(final, this.now());
    }
  }
  private async canResumeFinalReview(epic: HostEpic): Promise<boolean> {
    const final = epic.finalAcceptance;
    if (!final?.sessionId) return false;
    try {
      const session = await this.store.session(final.sessionId);
      const last = session.session.blocks.at(-1);
      return (
        session.status === "interrupted" &&
        session.runId === final.runId &&
        last?.role === "system" &&
        (last.text.trim() === "Host stopped. This turn was interrupted." ||
          last.text.trim() ===
            "Host restarted. This turn was interrupted; inspect its work before continuing.")
      );
    } catch {
      return false;
    }
  }
  private async reviewerExecutionWorkspace(sessionId: string, epic: HostEpic) {
    const projectId = epic.leadProjectId;
    const value = await this.store.session(sessionId);
    if (
      !(await isSameProject(this.store, value.projectId, projectId)) ||
      value.session.id !== sessionId
    )
      throw new Error("Reviewer execution identity changed");
    const session = value.session;
    if (session.workspaceId) {
      const workspace = await this.store.managedWorkspace(session.workspaceId);
      if (
        !workspace ||
        workspace.id !== session.workspaceId ||
        workspace.environmentId !== this.store.environmentId ||
        !(await isSameProject(this.store, workspace.projectId, projectId)) ||
        workspace.owner.kind !== "session" ||
        workspace.owner.id !== sessionId ||
        workspace.directoryState !== "present" ||
        workspace.path !== session.cwd ||
        session.worktreeCwd !== workspace.path
      )
        throw new Error("Reviewer managed workspace ownership changed");
    } else {
      const project = await this.store.project(projectId);
      const selected = await resolveHostWorktreeAsync(
        project.cwd,
        epic.workspaces?.[projectId]?.checkoutCwd ?? project.cwd,
      );
      if (session.cwd !== selected) throw new Error("Reviewer selected checkout changed");
    }
    return {
      cwd: session.cwd,
      ...(session.workspaceId ? { workspaceId: session.workspaceId } : {}),
    };
  }

  private async finalReviewOwnsSession(epic: HostEpic): Promise<boolean> {
    const final = epic.finalAcceptance;
    if (!final?.sessionId) return false;
    try {
      const session = await this.store.session(final.sessionId);
      const project = await this.store.project(epic.leadProjectId);
      const cwd =
        final.executionWorkspace?.cwd ??
        (await resolveHostWorktreeAsync(
          project.cwd,
          epic.workspaces?.[epic.leadProjectId]?.checkoutCwd ?? project.cwd,
        ));
      if (final.executionWorkspace) {
        const current = await this.reviewerExecutionWorkspace(final.sessionId, epic);
        if (
          current.cwd !== final.executionWorkspace.cwd ||
          current.workspaceId !== final.executionWorkspace.workspaceId
        )
          return false;
      }
      return (
        session.runId === final.runId &&
        (await isSameProject(this.store, session.projectId, epic.leadProjectId)) &&
        session.session.cwd === cwd &&
        session.session.harness === (epic.finalReviewTarget ?? epic).harness &&
        (session.session.providerAccountId ?? "default") ===
          ((epic.finalReviewTarget ?? epic).providerAccountId ?? "default") &&
        session.session.model === (epic.finalReviewTarget ?? epic).model &&
        session.session.runtimeMode === epic.runtimeMode &&
        JSON.stringify(withoutBackgroundOwner(session.session.modelSettings)) ===
          JSON.stringify((epic.finalReviewTarget ?? epic).modelSettings)
      );
    } catch {
      return false;
    }
  }
  private async resumeFinalReview(epic: HostEpic, now: number): Promise<void> {
    const budget = await this.tasks.budgets.evaluate({ epicId: epic.id }, epic.budget, {
      starting: true,
    });
    if (budget.blocked) {
      await this.blockFinalReview(
        { ...epic, budgetStop: budget.reasons.join(" "), budgetUsage: budget.usage },
        budget.reasons.join(" "),
        now,
      );
      return;
    }
    const final = epic.finalAcceptance!;
    try {
      const session = await this.store.session(final.sessionId!);
      if (
        !(await this.finalReviewOwnsSession(epic)) ||
        (final.recoveryPending
          ? !(await this.canResumeFinalReview(epic))
          : session.status !== "idle")
      ) {
        await this.blockFinalReview(
          epic,
          "The final reviewer no longer owns its recorded turn. Recheck the final review.",
          now,
        );
        return;
      }
      if (
        this.tasks.admissionClosed ||
        this.tasks.isAssistantDeletionHeld(epic.id) ||
        epic.awaitingOwnerRestart
      )
        return;
      const target = (await this.store.session(final.sessionId!)).session;
      const resumedLaunch = await launchSessionRun(
        this.store,
        this.engine,
        {
          projectId: epic.leadProjectId,
          harness: target.harness,
          model: target.model,
          modelSettings: target.modelSettings,
          providerAccountId: target.providerAccountId,
          runtimeMode: target.runtimeMode,
          title: target.title ?? epic.title,
          resumeSessionId: final.sessionId!,
          attachments: epic.attachments,
          work: { kind: "goal.finalReview", id: epic.id, occurrence: `resume:${final.runId}` },
          author: { kind: "task", id: epic.id, name: epic.title, reason: "final recovery" },
          prompt: [
            "Continue the existing independent read-only final epic review. Preserve inspected evidence, inspect current delivered files, and verify the complete original objective. Do not edit files, launch implementation, commit, merge or publish.",
            acceptanceReviewInstructions(FINAL_ACCEPTANCE_CRITERIA),
            "End with VERDICT: PASS only if both conditions are verified, otherwise VERDICT: FAIL - <concrete missing proof and next action>.",
          ].join("\n\n"),
        },
        () => this.mayLaunch(epic.id),
      );
      if (resumedLaunch.deferred) return;
      if (resumedLaunch.error) throw new Error(resumedLaunch.error);
      const { runId } = await this.store.session(final.sessionId!);
      const saved = await this.write({
        ...epic,
        finalAcceptance: {
          ...final,
          runId,
          startedAt: now,
          recoveryPending: undefined,
          formatRepairPending: undefined,
        },
        updatedAt: now,
      });
      if (await this.stopIfCancelled(saved, { sessionId: final.sessionId, runId })) return;
      const resumed = await this.store.session(final.sessionId!);
      if (resumed.runId)
        await this.tasks.budgets.register({
          epicId: epic.id,
          role: "final-review",
          sessionId: final.sessionId!,
          runId: resumed.runId,
          startedAt: now,
        });
    } catch (error) {
      await this.blockFinalReview(epic, errorMessage(error), now);
    }
  }
  private async settleFinalReview(epic: HostEpic, now: number): Promise<void> {
    let final = epic.finalAcceptance!;
    if (!(await this.finalReviewOwnsSession(epic))) {
      await this.blockFinalReview(
        epic,
        "The final reviewer no longer owns its recorded session and turn. Recheck the final review.",
        now,
      );
      return;
    }
    const tasks = await this.tasks.taskIndex(epic.taskIds);
    if (
      epic.taskIds.some((id) => tasks.get(id)?.status !== "done") ||
      finalTaskFingerprint(epic, tasks) !== final.taskFingerprint
    ) {
      await this.stopFinalReview(epic);
      await this.blockFinalReview(
        {
          ...epic,
          finalAcceptance: {
            ...final,
            invalidatedTaskFingerprint: finalTaskFingerprint(epic, tasks),
          },
        },
        "Delivered task results changed during final review. Recheck the integrated result.",
        now,
      );
      return;
    }
    // A counted format repair whose launch was deferred is resumed, never counted again.
    if (final.recoveryPending || final.formatRepairPending) {
      await this.resumeFinalReview(epic, now);
      return;
    }
    const run = { ...final, startedAt: final.startedAt ?? epic.updatedAt };
    const outcome = await sessionRunState(this.store, run, epic.maxRunMinutes, now);
    if (outcome.state === "running") return;
    if (outcome.state === "overLimit") {
      await this.write({
        ...epic,
        finalAcceptance: { ...final, error: outcome.error },
        updatedAt: now,
      });
      await cancelSessionRun(this.engine, final);
      return;
    }
    if (final.accountedRunId !== final.runId) {
      await this.tasks.limits.recordRun(final, now);
      epic = await this.write({
        ...epic,
        finalAcceptance: { ...final, accountedRunId: final.runId },
      });
      final = epic.finalAcceptance!;
    }
    if (outcome.status !== "succeeded") {
      if (await deferredAssistantTurn(this.store, final.sessionId, final.runId, epic.id)) {
        await this.resetDeferredTurn(epic, {
          ...epic,
          finalAcceptance: {
            ...final,
            status: "pending",
            sessionId: undefined,
            runId: undefined,
            requestId: undefined,
            startedAt: undefined,
            accountedRunId: undefined,
            recoveryPending: undefined,
            formatRepairPending: undefined,
            error: undefined,
          },
          updatedAt: now,
        });
        return;
      }
      if (
        outcome.error === HOST_INTERRUPTED &&
        !final.error &&
        (await this.canResumeFinalReview(epic))
      ) {
        const pending = await this.write({
          ...epic,
          finalAcceptance: { ...final, recoveryPending: true },
          updatedAt: now,
        });
        await this.resumeFinalReview(pending, now);
      } else
        await this.blockFinalReview(
          epic,
          outcome.status === "cancelled"
            ? STOPPED_BY_USER
            : (outcome.error ?? "The final review failed."),
          now,
        );
      return;
    }
    const workspaceFingerprint = await this.finalWorkspaceFingerprint(epic, tasks);
    const current = await this.find(epic.id);
    if (
      !current ||
      current.status !== "running" ||
      current.finalAcceptance?.status !== "running" ||
      current.finalAcceptance.runId !== final.runId ||
      current.finalAcceptance.requestId !== final.requestId ||
      current.updatedAt !== epic.updatedAt
    )
      return;
    const currentTasks = await this.tasks.taskIndex(epic.taskIds);
    if (
      finalTaskFingerprint(current, currentTasks) !== final.taskFingerprint ||
      epic.taskIds.some((id) => currentTasks.get(id)?.status !== "done")
    ) {
      await this.blockFinalReview(
        {
          ...current,
          finalAcceptance: {
            ...final,
            invalidatedTaskFingerprint: finalTaskFingerprint(current, currentTasks),
          },
        },
        "Delivered task results changed during final review. Recheck the integrated result.",
        this.now(),
      );
      return;
    }
    if (final.workspaceFingerprint && workspaceFingerprint !== final.workspaceFingerprint) {
      await this.blockFinalReview(
        epic,
        "The integrated working copies changed during final review. Recheck the current result.",
        this.now(),
      );
      return;
    }
    const reviewedSession = await this.store.session(final.sessionId!);
    if (reviewedSession.runId !== final.runId || !(await this.finalReviewOwnsSession(current))) {
      await this.blockFinalReview(
        current,
        "The final reviewer no longer owns its recorded session and turn. Recheck the final review.",
        this.now(),
      );
      return;
    }
    const blocks = reviewedSession.session.blocks;
    const reply = lastTurnReply(blocks);
    const review = parseReviewVerdict(reply);
    if (
      (review.note === NO_VERDICT || !hasTaskAcceptanceReport(reply, FINAL_ACCEPTANCE_CRITERIA)) &&
      epic.continueUntilDone &&
      (final.formatRepairAttempts ?? 0) < 2
    ) {
      const pending = await this.write({
        ...epic,
        finalAcceptance: {
          ...final,
          formatRepairAttempts: (final.formatRepairAttempts ?? 0) + 1,
          formatRepairPending: true,
        },
        updatedAt: now,
      });
      await this.resumeFinalReview(pending, now);
      return;
    }
    const acceptance = parseTaskAcceptance(reply, FINAL_ACCEPTANCE_CRITERIA, {
      checkedAt: now,
      sessionId: final.sessionId!,
      workspaceFingerprint: final.workspaceFingerprint ? workspaceFingerprint : undefined,
    });
    const incomplete = acceptance.criteria.filter((row) => row.verdict !== "verified");
    const passed = review.verdict === "pass" && !incomplete.length;
    const note = passed
      ? review.note || "The complete integrated epic was independently verified."
      : incomplete.length
        ? `Final acceptance evidence is incomplete: ${incomplete.map((row) => row.criterion).join("; ")}`
        : review.note;
    await this.write({
      ...epic,
      status: passed ? "done" : "blocked",
      error: passed ? undefined : note,
      finalAcceptance: {
        ...final,
        status: passed ? "passed" : "failed",
        acceptance,
        note,
        completedAt: now,
      },
      updatedAt: now,
    });
  }
}
