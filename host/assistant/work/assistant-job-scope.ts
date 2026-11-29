import type { HostStore } from "../../store";
import type {
  AssistantJob,
  AssistantProjectJob,
} from "../../../src/shared/model/host-contracts/assistant";
import type { HostEpic } from "../../../src/features/tasks/model/hostEpics";
import type { HostTask } from "../../../src/features/tasks/model/hostTasks";
import {
  assistantJobProjectIds,
  sameAssistantProjectSet,
} from "../../../src/shared/model/assistantProjects";

export class AssistantJobScopeError extends Error {
  readonly code = "ASSISTANT_JOB_SCOPE";
}

export function assertAssistantEpicProjects(
  job: Pick<AssistantJob, "kind" | "id" | "projectId" | "projectIds">,
  epic: Pick<HostEpic, "id" | "projectIds" | "leadProjectId">,
) {
  if (job.kind === "quick" || job.projectId === null)
    throw new AssistantJobScopeError(
      "Global quick jobs cannot own an epic, task or managed session.",
    );
  if (
    epic.id !== `assistant-${job.id}` ||
    epic.leadProjectId !== job.projectId ||
    !sameAssistantProjectSet(epic.projectIds, assistantJobProjectIds(job))
  )
    throw new AssistantJobScopeError(
      "The canonical epic no longer matches this assistant job's complete project scope and lead.",
    );
}
export function assistantEpicSessionIds(
  epic: HostEpic,
  children: HostTask[],
  known: string[] = [],
) {
  return [
    ...new Set(
      [
        ...known,
        epic.plannerSessionId,
        epic.finalAcceptance?.sessionId,
        ...(epic.finalAcceptanceHistory ?? []).map((review) => review.sessionId),
        ...children.flatMap(assistantTaskSessionIds),
      ].filter((id): id is string => !!id),
    ),
  ];
}
function assistantTaskSessionIds(task: HostTask) {
  return [
    task.sessionId,
    task.reviewer?.sessionId,
    task.verification?.review?.sessionId,
    task.blockedTakeover?.previousSessionId,
    ...(task.attemptHistory ?? []).flatMap((attempt) => [
      attempt.workerSessionId,
      attempt.reviewerSessionId,
    ]),
  ].filter((id): id is string => !!id);
}
/**
 * The projects in which the job's canonical epic and its current tasks reference each session.
 * Undefined when the epic is not stored. Throws when the epic no longer matches the job.
 */
async function assistantJobSessionProjects(
  store: HostStore,
  job: AssistantProjectJob,
): Promise<Map<string, Set<string>> | undefined> {
  const tables = await store.db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('goals','tasks')")
    .all();
  if (!job.epicId || !tables.some((row) => row.name === "goals")) return undefined;
  const row = await store.db.prepare("SELECT value FROM goals WHERE id=?").get(job.epicId);
  if (!row) return undefined;
  const epic = JSON.parse(row.value) as HostEpic;
  assertAssistantEpicProjects(job, epic);
  const projects = new Map<string, Set<string>>();
  const reference = (sessionId: string | undefined, projectId: string) => {
    if (sessionId) projects.set(sessionId, (projects.get(sessionId) ?? new Set()).add(projectId));
  };
  for (const sessionId of [
    epic.plannerSessionId,
    epic.finalAcceptance?.sessionId,
    ...(epic.finalAcceptanceHistory ?? []).map((review) => review.sessionId),
  ])
    reference(sessionId, epic.leadProjectId);
  if (tables.some((row) => row.name === "tasks"))
    for (const taskRow of await store.db
      .prepare("SELECT value FROM tasks WHERE id IN (SELECT value FROM json_each(?))")
      .all(JSON.stringify(epic.taskIds))) {
      const task = JSON.parse(taskRow.value) as HostTask;
      if (
        task.epicId === epic.id &&
        epic.taskIds.includes(task.id) &&
        assistantJobProjectIds(job).includes(task.projectId)
      )
        for (const sessionId of assistantTaskSessionIds(task)) reference(sessionId, task.projectId);
    }
  return projects;
}
/** A saved project/session array is provenance, not an independent run grant. */
export async function assistantJobSessionBelongs(
  store: HostStore,
  job: AssistantJob,
  sessionId: string,
  projectId: string,
): Promise<boolean> {
  if (job.kind === "quick") return false;
  if (
    job.epicId !== `assistant-${job.id}` ||
    !job.sessionIds.includes(sessionId) ||
    !assistantJobProjectIds(job).includes(projectId)
  )
    return false;
  const expectedProjects = (await assistantJobSessionProjects(store, job))?.get(sessionId);
  return expectedProjects?.size === 1 && expectedProjects.has(projectId);
}
/**
 * The saved session ids the job's canonical epic or one of its current tasks still references.
 * `job.sessionIds` also keeps ids of removed tasks and replaced attempts so their usage stays
 * counted; those are provenance only and are left out here. Membership of one session in one
 * project is still decided by `assistantJobSessionBelongs`.
 */
export async function assistantJobCurrentSessionIds(
  store: HostStore,
  job: AssistantJob,
): Promise<string[]> {
  if (job.kind === "quick" || job.epicId !== `assistant-${job.id}`) return [];
  const projects = await assistantJobSessionProjects(store, job);
  return job.sessionIds.filter((id) => projects?.has(id));
}
