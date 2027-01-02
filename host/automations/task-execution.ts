import { getSessionWork, assertTaskWorkRetired } from "../work/session-adapter";
import type { HostStore } from "../store";
import { createWork } from "../tasks/work-request";
import type { HostTasks } from "../tasks/service";
import type { HostEpics } from "../epics/epics";
import type { HostEpic } from "../epics/epic-prompts";
import { workDefaults } from "../work/defaults";
import type { HostTask } from "../../src/features/tasks/model/hostTasks";
import { automationRunStatusOf, projectTask } from "../../src/shared/model/workProjection";
import { STOPPED_BY_USER } from "../sessions/sessionRuns";
import type {
  HostAutomation,
  HostAutomationRun,
} from "../../src/features/automations/model/hostAutomations";

/** Task and occurrence link commit together. Replays never edit/requeue a Task. */
export async function createAutomationTask(
  store: HostStore,
  tasks: HostTasks,
  automation: HostAutomation,
  run: HostAutomationRun,
): Promise<HostAutomationRun> {
  await tasks.ready;
  return store.transaction(async () => {
    const row = await store.db
      .prepare("SELECT value FROM automation_runs WHERE id=? AND automation_id=?")
      .get(run.id, automation.id);
    if (!row) throw new Error("Automation occurrence no longer exists.");
    const current = JSON.parse(String(row.value)) as HostAutomationRun;
    if (current.taskId || current.status !== "pending") return current;
    const mapping = await store.db
      .prepare("SELECT task_id FROM automation_tasks WHERE run_id=?")
      .get(run.id);
    if (mapping) throw new Error("Automation Task link exists without its occurrence receipt.");
    const taskId = `automation-${run.id}`;
    if (await tasks.get(taskId)) throw new Error("Automation Task identity is already occupied.");
    const defaults = workDefaults({
      shape: "task",
      when: "now",
      executor: automation.executor,
      review: automation.review,
    });
    await createWork(
      { store, tasks },
      {
        id: taskId,
        projectId: automation.projectId,
        request: automation.prompt,
        title: automation.name,
        source: { kind: "automation", automationRunId: run.id },
        executor: automation.executor,
        helpers: automation.helpers,
        execution: {
          // Use settings re-resolves on every occurrence; a fixed choice keeps its own model.
          modelChoice: automation.modelChoice ?? { kind: "default" },
          ...(automation.attachments?.length ? { attachments: automation.attachments } : {}),
          harness: automation.harness,
          providerAccountId: automation.providerAccountId,
          model: automation.model,
          modelSettings: automation.modelSettings,
          runtimeMode: automation.runtimeMode,
        },
        options: {
          source: "automation",
          automationId: automation.id,
          maxRunMinutes: run.maxRunMinutes ?? automation.maxRunMinutes,
          isolate: automation.isolate,
          status: defaults.status,
          review: defaults.review,
        },
      },
      { requestId: run.id },
    );
    await store.db
      .prepare("INSERT INTO automation_tasks(run_id,automation_id,task_id) VALUES(?,?,?)")
      .run(run.id, automation.id, taskId);
    const linked = { ...current, taskId };
    await store.db
      .prepare("UPDATE automation_runs SET value=? WHERE id=? AND value=?")
      .run(JSON.stringify(linked), run.id, String(row.value));
    return linked;
  });
}

/** The epics service a plan automation uses: HostEpics on the Host. */
export type AutomationEpics = Pick<HostEpics, "read" | "admit" | "cancel">;

/**
 * One epic per plan occurrence (K11: in the automation's one project). Its identity derives from
 * the run, so a re-claim, or a restart between creating the epic and linking it, finds the same
 * epic instead of making a second. Recipe steps stay tasks; only `action: "plan"` comes here.
 */
export async function createAutomationEpic(
  store: HostStore,
  epics: AutomationEpics,
  automation: HostAutomation,
  run: HostAutomationRun,
  now = Date.now(),
): Promise<HostAutomationRun> {
  const epicId = `automation-${run.id}`;
  const readRun = async () => {
    const row = await store.db
      .prepare("SELECT value FROM automation_runs WHERE id=? AND automation_id=?")
      .get(run.id, automation.id);
    if (!row) throw new Error("Automation occurrence no longer exists.");
    return { value: String(row.value), run: JSON.parse(String(row.value)) as HostAutomationRun };
  };
  return store.transaction(async () => {
    const { value, run: current } = await readRun();
    if (current.epicId || current.status !== "pending") return current;
    const existing = await epics.read(epicId);
    if (
      existing &&
      (existing.automationId !== automation.id || existing.automationRunId !== run.id)
    )
      throw new Error("Automation epic identity is already occupied.");
    if (!existing) {
      const { review } = workDefaults({
        shape: "plan",
        when: "now",
        executor: automation.executor,
        review: automation.review,
      });
      // The planner wakes only after the occurrence and epic commit together.
      await epics.admit({
        id: epicId,
        title: automation.name,
        prompt: automation.prompt,
        ...(automation.attachments?.length ? { attachments: automation.attachments } : {}),
        projectIds: [automation.projectId],
        leadProjectId: automation.projectId,
        ...(automation.executor && automation.executor.kind !== "agent"
          ? { executor: automation.executor }
          : {}),
        ...(automation.helpers ? { helpers: automation.helpers } : {}),
        // Use settings re-resolves on every occurrence; a fixed choice keeps its own model.
        modelChoice: automation.modelChoice ?? { kind: "default" },
        harness: automation.harness,
        providerAccountId: automation.providerAccountId,
        model: automation.model,
        modelSettings: automation.modelSettings,
        runtimeMode: automation.runtimeMode,
        maxRunMinutes: run.maxRunMinutes ?? automation.maxRunMinutes,
        ...(automation.isolate === undefined ? {} : { isolate: automation.isolate }),
        verifyDefaults: { review },
        approvePlan: false,
        automationId: automation.id,
        automationRunId: run.id,
        expectedAbsent: true,
      });
    }
    const linked: HostAutomationRun = {
      ...current,
      epicId,
      status: "running",
      startedAt: current.startedAt ?? now,
    };
    await store.db
      .prepare("UPDATE automation_runs SET value=? WHERE id=? AND value=?")
      .run(JSON.stringify(linked), run.id, value);
    return linked;
  });
}

/** What an occurrence shows for its epic; a blocked epic fails the occurrence. */
export function automationEpicProjection(
  epic: HostEpic,
): Pick<HostAutomationRun, "status" | "error" | "needsInput"> {
  if (epic.status === "done") return { status: "succeeded" };
  if (epic.status === "cancelled") return { status: "cancelled" };
  if (epic.status === "blocked")
    return { status: "failed", error: epic.error ?? epic.planError ?? "The epic is blocked." };
  return { status: "running", needsInput: epic.status === "awaiting-approval" || undefined };
}

/** Review is still owner work. Report success only once canonical Task is done. */
export function automationTaskProjection(
  run: HostAutomationRun,
  task: HostTask,
  waitingForInput = false,
): Partial<HostAutomationRun> & Pick<HostAutomationRun, "status"> {
  const { phase } = projectTask(task);
  return {
    status: automationRunStatusOf(phase, run.cancellationRequested),
    sessionId: task.sessionId,
    runId: task.runId,
    startedAt: task.startedAt ?? run.startedAt,
    error: task.error,
    needsInput:
      phase === "review" ||
      phase === "input" ||
      (phase === "running" && waitingForInput) ||
      undefined,
  };
}

/** Durable mapping, not a caller-supplied taskId, grants producer stop ownership. */
export async function assertAutomationTaskOwnership(
  store: HostStore,
  run: HostAutomationRun,
  task: HostTask,
): Promise<void> {
  const mapping = await store.db
    .prepare("SELECT task_id,automation_id FROM automation_tasks WHERE run_id=?")
    .get(run.id);
  if (
    !mapping ||
    mapping.task_id !== task.id ||
    mapping.automation_id !== run.automationId ||
    run.taskId !== task.id ||
    task.source !== "automation" ||
    task.automationId !== run.automationId ||
    task.automationRunId !== run.id
  )
    throw new Error("Automation Task ownership does not match this occurrence.");
}

/** A retained to-do item is not restarted or completed as a side effect of Stop. */
export async function assertUnstartedAutomationTaskRetired(
  store: HostStore,
  task: HostTask,
): Promise<void> {
  if (
    task.status !== "todo" ||
    task.sessionId ||
    task.runId ||
    task.startedAt !== undefined ||
    task.branch ||
    task.workspaceId ||
    task.worktreeCwd
  )
    throw new Error(
      "Automation Task is not proven unstarted. Read its current state before stopping.",
    );
  const runtime = getSessionWork(store);
  if (!runtime)
    throw new Error("Shared Work admission is unavailable; Task retirement is unknown.");
  await assertTaskWorkRetired(store, task.id);
  const records = (await runtime.listBySourceId(task.id)).filter(
    (work) => work.source.kind.startsWith("task.") || work.source.kind === "crew.member",
  );
  if (records.some((work) => work.state !== "completed" || work.reserved))
    throw new Error("The previous task execution is not proven stopped. Retry after it retires.");
}

/** Stop the canonical Task, then prove every exact Work occurrence retired. */
export async function stopAutomationTask(
  store: HostStore,
  tasks: HostTasks,
  task: HostTask,
): Promise<void> {
  await tasks.cancel(task.id, STOPPED_BY_USER);
  const runtime = getSessionWork(store);
  if (!runtime)
    throw new Error("Shared Work admission is unavailable; Task retirement is unknown.");
  for (const work of await runtime.listBySourceId(task.id)) {
    if (work.source.kind.startsWith("task.") || work.source.kind === "crew.member")
      await runtime.stop(work.id);
  }
  await assertTaskWorkRetired(store, task.id);
}
