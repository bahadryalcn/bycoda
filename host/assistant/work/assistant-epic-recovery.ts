import type {
  AssistantJob,
  AssistantProfile,
  AssistantProjectJob,
} from "../../../src/shared/model/host-contracts/assistant";
import type { AssistantPorts } from "../service";
import { assistantProjectMutationAllowed } from "../management/assistant-permissions";
import { assistantJobProjectIds } from "../../../src/shared/model/assistantProjects";

/** The job's linked epic row is missing: it was never written, or was lost. */
export class AssistantEpicMissingError extends Error {
  readonly code = "ASSISTANT_EPIC_MISSING";
  constructor(readonly epicId?: string) {
    super("The linked epic is unavailable.");
    this.name = "AssistantEpicMissingError";
  }
}

/** Summary of a job closed because its epic row is gone. */
export const EPIC_MISSING_CLOSED = "Epic missing; job closed.";
export const EPIC_RESENT = "The job's epic was missing; it was resubmitted to the planner.";

export function hasErrorCode(error: unknown, code: string): boolean {
  return !!error && typeof error === "object" && "code" in error && error.code === code;
}

/** Re-sends a job whose epic row never got written under the same stable epic id.
 * Only a job that was submitted but has no planner, task or session yet qualifies.
 * Returns true when the epic was resubmitted; a failed attempt is retried next tick. */
export async function resubmitEpic(
  error: unknown,
  job: AssistantProjectJob,
  profile: AssistantProfile,
  ports: Pick<AssistantPorts, "createEpic">,
): Promise<boolean> {
  if (
    !hasErrorCode(error, "ASSISTANT_EPIC_MISSING") ||
    !ports.createEpic ||
    !assistantProjectMutationAllowed(profile, assistantJobProjectIds(job)) ||
    job.dispatchState !== "submitted" ||
    job.status !== "planning" ||
    job.taskIds.length > 0 ||
    job.sessionIds.length > 0 ||
    job.awaitingOwnerRestart ||
    job.pendingTaskDeletion
  )
    return false;
  try {
    await ports.createEpic({ job: job as AssistantJob, profile });
    return true;
  } catch {
    return false;
  }
}
