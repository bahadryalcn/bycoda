import { taskSessionIds, type HostTask } from "../../src/features/tasks/model/hostTasks";
import type { HostStore } from "../store";

export const CREW_MANAGED_SESSION_CODE = "crew_managed_session";
export const CREW_MANAGED_SESSION_MESSAGE =
  "This conversation is managed by a crew. Stop or delete the work from Crews.";
export const COORDINATOR_DELETED =
  "The coordinator conversation was deleted. Resume the crew or start a new crew conversation to continue.";
export const COORDINATOR_STOPPED =
  "The coordinator conversation was stopped outside Crews. Resume the crew to continue.";

/** Refusal for owner actions aimed at a conversation that a crew run owns. */
export class CrewManagedSessionError extends Error {
  readonly code = CREW_MANAGED_SESSION_CODE;
  constructor() {
    super(CREW_MANAGED_SESSION_MESSAGE);
    this.name = "CrewManagedSessionError";
  }
}

export type CrewManagedSession = { runId: string; role: "coordinator" | "member" };

/**
 * The unfinished crew run that owns a session as its coordinator, a member task
 * session or a task reviewer session. Finished runs release their conversations.
 */
export async function crewManagedSession(
  store: Pick<HostStore, "db">,
  sessionId: string,
): Promise<CrewManagedSession | undefined> {
  if (!sessionId) return undefined;
  try {
    return await lookup(store, sessionId);
  } catch (error) {
    // Hosts that never initialized crews or tasks have no managed sessions.
    if (error instanceof Error && /no such table/i.test(error.message)) return undefined;
    throw error;
  }
}

async function lookup(store: Pick<HostStore, "db">, sessionId: string) {
  const coordinator = await store.db
    .prepare(
      "SELECT run_id FROM crew_runs_v2 WHERE coordinator_session_id=? AND status<>'finished' LIMIT 1",
    )
    .get(sessionId);
  if (coordinator) return { runId: String(coordinator.run_id), role: "coordinator" } as const;
  const member = await store.db
    .prepare(
      `SELECT r.run_id FROM tasks t JOIN crew_runs_v2 r ON r.run_id=json_extract(t.value,'$.crewRunId')
       WHERE r.status<>'finished'
         AND (json_extract(t.value,'$.sessionId')=? OR json_extract(t.value,'$.reviewer.sessionId')=?)
       LIMIT 1`,
    )
    .get(sessionId, sessionId);
  return member ? ({ runId: String(member.run_id), role: "member" } as const) : undefined;
}

/** `crewManagedSession` for every session of the unfinished runs, in one read. */
export async function crewManagedSessions(
  store: Pick<HostStore, "db">,
): Promise<Map<string, CrewManagedSession>> {
  const result = new Map<string, CrewManagedSession>();
  try {
    const members = await store.db
      .prepare(
        `SELECT r.run_id, json_extract(t.value,'$.sessionId') AS worker,
                json_extract(t.value,'$.reviewer.sessionId') AS reviewer
           FROM crew_runs_v2 r
           JOIN tasks t
             ON CASE WHEN json_valid(t.value) THEN json_extract(t.value,'$.crewRunId') END = +r.run_id
          WHERE r.status<>'finished'
          ORDER BY r.ordinal DESC`,
      )
      .all();
    for (const row of members)
      for (const id of [row.worker, row.reviewer])
        if (typeof id === "string" && id)
          result.set(id, { runId: String(row.run_id), role: "member" });
    const coordinators = await store.db
      .prepare(
        "SELECT run_id, coordinator_session_id AS id FROM crew_runs_v2 WHERE status<>'finished' AND coordinator_session_id IS NOT NULL ORDER BY ordinal DESC",
      )
      .all();
    // Written last: a coordinator that is also a member is refused as the coordinator.
    for (const row of coordinators)
      if (row.id) result.set(String(row.id), { runId: String(row.run_id), role: "coordinator" });
    return result;
  } catch (error) {
    // Hosts that never initialized crews or tasks have no managed sessions.
    if (error instanceof Error && /no such table/i.test(error.message)) return new Map();
    throw error;
  }
}

/**
 * Ids of every unfinished crew run with a task whose worker or reviewer session is
 * `sessionId`, oldest run first. Seeks the `tasks_crew_run` index per unfinished run
 * so an ordinary conversation costs no run decoding.
 */
export async function crewMemberRunIds(
  store: Pick<HostStore, "db">,
  sessionId: string,
): Promise<string[]> {
  if (!sessionId) return [];
  try {
    const rows = await store.db
      .prepare(
        `SELECT r.run_id FROM crew_runs_v2 r
         WHERE r.status<>'finished' AND EXISTS (
           SELECT 1 FROM tasks t
           WHERE CASE WHEN json_valid(t.value) THEN json_extract(t.value,'$.crewRunId') END = +r.run_id
             AND CASE WHEN json_valid(t.value)
               THEN json_extract(t.value,'$.sessionId')=? OR json_extract(t.value,'$.reviewer.sessionId')=?
             END)
         ORDER BY r.ordinal`,
      )
      .all(sessionId, sessionId);
    return rows.map((row) => String(row.run_id));
  } catch (error) {
    // Hosts that never initialized crews or tasks have no member sessions.
    if (error instanceof Error && /no such table/i.test(error.message)) return [];
    throw error;
  }
}

/**
 * Session id -> crew run id for every crew run of a project, finished or not: the
 * coordinator plus each task's current worker and review session. Desktop hides
 * exactly these from its session lists (it reads them from `crews.list`).
 */
export async function crewSessionRuns(
  store: Pick<HostStore, "db">,
  projectId: string,
): Promise<Map<string, string>> {
  const owned = new Map<string, string>();
  try {
    for (const row of await store.db
      .prepare(
        "SELECT DISTINCT run_id, coordinator_session_id FROM crew_runs_v2 WHERE project_id=? AND coordinator_session_id IS NOT NULL",
      )
      .all(projectId))
      owned.set(String(row.coordinator_session_id), String(row.run_id));
    // Strip the subquery column's TEXT affinity so SQLite can seek the JSON expression index.
    for (const row of await store.db
      .prepare(
        `SELECT t.value FROM tasks t
         WHERE CASE WHEN json_valid(t.value) THEN json_extract(t.value,'$.crewRunId') END IN
           (SELECT +run_id FROM crew_runs_v2 WHERE project_id=?)`,
      )
      .all(projectId)) {
      let task: HostTask;
      let ids: ReturnType<typeof taskSessionIds>;
      try {
        task = JSON.parse(String(row.value)) as HostTask;
        if (!task || typeof task.crewRunId !== "string") continue;
        ids = taskSessionIds(task);
      } catch {
        continue; // One unreadable task must not hide the project's sessions.
      }
      for (const id of [ids.worker, ids.review])
        if (id && !owned.has(id)) owned.set(id, task.crewRunId);
    }
  } catch (error) {
    // Hosts that never initialized crews or tasks own no crew sessions.
    if (error instanceof Error && /no such table/i.test(error.message)) return owned;
    throw error;
  }
  return owned;
}

export async function assertNotCrewManaged(
  store: Pick<HostStore, "db">,
  sessionId: string,
): Promise<void> {
  if (await crewManagedSession(store, sessionId)) throw new CrewManagedSessionError();
}

/** `notifications` key counting coordinator relaunches; the first launch keeps the bare request id. */
export const LAUNCH_GENERATION = "launch:generation";
export function launchGeneration(run: { notifications: Record<string, string> }): number {
  const value = Number(run.notifications?.[LAUNCH_GENERATION]);
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}
