import type { HostStore } from "../../store";
import type { HostEpic } from "../../../src/features/tasks/model/hostEpics";
import type { HostTask } from "../../../src/features/tasks/model/hostTasks";
import type {
  AssistantJob,
  AssistantProfile,
} from "../../../src/shared/model/host-contracts/assistant";
import { assistantJobProjectIds } from "../../../src/shared/model/assistantProjects";
import { assistantActiveHours } from "../../../src/shared/model/assistantPolicy";
import type { AssistantRepository } from "../repository";
import { assertAssistantEpicProjects } from "./assistant-job-scope";
import { assistantProjectMutationAllowed } from "../management/assistant-permissions";

export interface EpicAdmissionDeps {
  store: HostStore;
  repository: AssistantRepository;
  profile(): Promise<AssistantProfile>;
  now(): number;
  /** Whether today's token budget is spent. Reporting mode (80%) restricts the
   * supervisor and new jobs only; dispatched children continue until exhaustion. */
  budgetExhausted(profile: AssistantProfile): Promise<boolean>;
  paused(): Promise<boolean>;
  /** Shutdown, emergency stop or a pending stop of this job. */
  stopping(jobId: string): boolean;
}

/** Read-only final admission; this restricts canonical assistant work and grants nothing. */
export async function autonomousJobAllowed(
  deps: EpicAdmissionDeps,
  epicId: string,
): Promise<boolean> {
  const { store, repository } = deps;
  return store.db.scope(async () => {
    if (!epicId.startsWith("assistant-"))
      return !(await store.db
        .prepare(
          "SELECT 1 FROM assistant_jobs WHERE deleted_at IS NULL AND json_extract(value,'$.goalId')=? LIMIT 1",
        )
        .get(epicId));
    const id = epicId.slice("assistant-".length),
      job = await repository.get<AssistantJob>("jobs", id);
    if (
      !job ||
      job.kind === "quick" ||
      (job.epicId !== undefined && job.epicId !== epicId) ||
      (job.epicId === undefined &&
        (job.status !== "planning" || job.dispatchState !== "unknown")) ||
      ["queued", "done", "failed", "paused", "cancelled"].includes(job.status) ||
      job.pendingTaskDeletion ||
      job.awaitingOwnerRestart
    )
      return false;
    try {
      const row = await store.db.prepare("SELECT value FROM goals WHERE id=?").get(epicId);
      if (!row) return false;
      const epic = JSON.parse(row.value) as HostEpic;
      assertAssistantEpicProjects(job, epic);
      if (epic.status === "cancelled" || epic.awaitingOwnerRestart) return false;
      const rows = await store.db
          .prepare("SELECT value FROM tasks WHERE json_extract(value,'$.goalId')=?")
          .all(epicId),
        tasks = rows.map((row) => JSON.parse(row.value) as HostTask);
      if (
        tasks.length !== epic.taskIds.length ||
        new Set(epic.taskIds).size !== epic.taskIds.length ||
        tasks.some(
          (task) =>
            !epic.taskIds.includes(task.id) ||
            !assistantJobProjectIds(job).includes(task.projectId),
        )
      )
        return false;
      if (
        await store.db
          .prepare(
            "SELECT goal_id FROM task_goal_holds WHERE goal_id=? UNION SELECT goal_id FROM task_goal_reason_holds WHERE goal_id=? AND reason='assistant-budget' UNION SELECT goal_id FROM task_goal_deletion_holds WHERE goal_id=? LIMIT 1",
          )
          .get(epicId, epicId, epicId)
      )
        return false;
    } catch {
      return false;
    }
    const profile = await deps.profile();
    if (
      !profile.enabled ||
      !assistantProjectMutationAllowed(profile, assistantJobProjectIds(job)) ||
      !profile.setupComplete ||
      profile.autonomy === "report" ||
      !assistantActiveHours(profile, deps.now()) ||
      (await deps.budgetExhausted(profile)) ||
      (await deps.paused())
    )
      return false;
    return !deps.stopping(job.id);
  });
}
