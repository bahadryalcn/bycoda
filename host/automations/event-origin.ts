import type { HostTask, WorkOrigin } from "../../src/features/tasks/model/hostTasks";
import { sessionDelegationParent } from "../../src/shared/model/host-contracts/delegation";
import type { HostStore } from "../store";

/** Work an event names: the task it is about, the chat that asks, or an epic. */
export type EventSubject = { taskId?: string; epicId?: string; sessionId?: string };

/**
 * Whether an automation or steward started this work, directly or through the epics, crews,
 * helpers and chats between them. Such work never starts an event automation, so no automation
 * can start itself or another. Reads only durable records, so a restart answers the same.
 */
export async function startedByAutomation(
  store: HostStore,
  subject: EventSubject,
): Promise<boolean> {
  const tables = new Set(
    (await store.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).map((row) =>
      String(row.name),
    ),
  );
  const rows = async (table: string, where: string, ...values: string[]) =>
    tables.has(table)
      ? await store.db.prepare(`SELECT * FROM ${table} WHERE ${where}`).all(...values)
      : [];
  const seen = new Set<string>();
  const open: [kind: keyof EventSubject | "crew", id: string][] = [];
  const add = (kind: (typeof open)[number][0], id: unknown) => {
    if (typeof id !== "string" || !id || seen.has(`${kind}:${id}`)) return;
    seen.add(`${kind}:${id}`);
    open.push([kind, id]);
  };
  const addOrigin = (origin?: WorkOrigin) => add("sessionId", origin?.sessionId);
  add("taskId", subject.taskId);
  add("epicId", subject.epicId);
  add("sessionId", subject.sessionId);
  for (let next = open.pop(); next; next = open.pop()) {
    const [kind, id] = next;
    if (kind === "taskId") {
      for (const row of await rows("tasks", "id=?", id)) {
        const task = JSON.parse(String(row.value)) as HostTask;
        if (
          task.source === "automation" ||
          task.source === "steward" ||
          task.automationId ||
          task.stewardId ||
          task.origin?.kind === "automation" ||
          task.origin?.kind === "steward"
        )
          return true;
        add("epicId", task.epicId);
        add("crew", task.crewRunId);
        add("taskId", task.conflictParent?.id);
        addOrigin(task.origin);
        add("sessionId", sessionDelegationParent(task)?.parentSessionId);
        // A crew a chat started keeps that chat on its run, not on its task.
        for (const run of await rows(
          "crew_runs_v2",
          "json_extract(payload,'$.sourceTaskId')=?",
          id,
        ))
          add("crew", run.run_id);
      }
    } else if (kind === "epicId") {
      if (id.startsWith("automation-")) return true;
      for (const row of await rows("goals", "id=?", id)) {
        const epic = JSON.parse(String(row.value)) as {
          automationId?: string;
          origin?: WorkOrigin;
        };
        if (epic.automationId || epic.origin?.kind === "automation") return true;
        addOrigin(epic.origin);
      }
    } else if (kind === "crew") {
      for (const row of await rows("crew_runs_v2", "run_id=?", id)) {
        const run = JSON.parse(String(row.payload)) as Record<string, unknown>;
        add("taskId", run.sourceTaskId);
        add("sessionId", run.requestedBySessionId);
        add("sessionId", run.coordinatorSessionId);
      }
    } else {
      for (const table of ["work_queue", "work_history"])
        for (const row of await rows(table, "json_extract(value,'$.receipt.sessionId')=?", id)) {
          const { source } = JSON.parse(String(row.value)) as { source: { kind: string } };
          if (source.kind === "automation" || source.kind === "steward") return true;
        }
      for (const row of await rows("task_run_budget_ledger", "session_id=?", id)) {
        add("taskId", row.task_id);
        add("taskId", row.parent_task_id);
        add("epicId", row.goal_id);
      }
      for (const row of await rows("tasks", "json_extract(value,'$.sessionId')=?", id))
        add("taskId", row.id);
      if (tables.has("session_state")) {
        const exists = await store.db.prepare("SELECT 1 FROM session_state WHERE id=?").get(id);
        if (exists)
          add(
            "sessionId",
            sessionDelegationParent((await store.session(id)).session)?.parentSessionId,
          );
      }
    }
  }
  return false;
}

/** A provider or `gh` finishes a little before or after the Host records it. */
const BEFORE_MS = 2 * 60_000;
const AFTER_MS = 10 * 60_000;
/** An interrupted helper never records its end; without this it would count as working forever. */
const UNSETTLED_MS = 24 * 60 * 60_000;

/** Whether an agent run that an automation or steward started was going at this time. */
export async function automationWorkedAt(store: HostStore, at: number): Promise<boolean> {
  const ledger = await store.db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_run_budget_ledger'")
    .get();
  if (!ledger) return false;
  const runs = await store.db
    .prepare(
      `SELECT session_id,run_id,task_id,goal_id,
          json_extract(value,'$.settledAt') IS NULL
            AND json_extract(value,'$.startedAt')<? AS unsettled_long
        FROM task_run_budget_ledger
        WHERE json_extract(value,'$.startedAt')<=?
          AND coalesce(json_extract(value,'$.settledAt'),?)>=?`,
    )
    .all(at - UNSETTLED_MS, at + BEFORE_MS, at, at - AFTER_MS);
  const running = runs.some((run) => run.unsettled_long) ? await store.runningSessionRuns() : [];
  for (const run of runs)
    if (
      (!run.unsettled_long ||
        running.some(
          (entry) => entry.sessionId === run.session_id && entry.runId === run.run_id,
        )) &&
      (await startedByAutomation(store, {
        sessionId: String(run.session_id),
        ...(typeof run.task_id === "string" ? { taskId: run.task_id } : {}),
        ...(typeof run.goal_id === "string" ? { epicId: run.goal_id } : {}),
      }))
    )
      return true;
  return false;
}

/** Whether this branch belongs to a task that an automation or steward started. */
export async function automationBranch(store: HostStore, branch: string): Promise<boolean> {
  const table = await store.db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tasks'")
    .get();
  if (!table) return false;
  const tasks = await store.db
    .prepare("SELECT id FROM tasks WHERE json_extract(value,'$.branch')=?")
    .all(branch);
  for (const task of tasks)
    if (await startedByAutomation(store, { taskId: String(task.id) })) return true;
  return false;
}
