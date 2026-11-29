import { t } from "../../../shared/i18n";
import type { AssistantJob } from "../../../shared/model/host-contracts/assistant";
import {
  assistantJobProjectIds,
  sameAssistantProjectSet,
} from "../../../shared/model/assistantProjects";
import type { AssistantJobTasksTarget } from "./assistantJobDeletion";

/** Reviewing retained tasks grants neither plan approval nor execution authority. */
export function assistantJobTasksEpic(
  target: AssistantJobTasksTarget,
  actualEnvironmentId: string,
  job: AssistantJob | undefined,
  epics: readonly { id: string; projectIds: string[]; leadProjectId: string }[],
  projects: readonly { id: string; path: string }[],
  canOpenProject: (path: string) => boolean,
) {
  const epic = epics.find((row) => row.id === target.epicId);
  const participants = job && job.kind !== "quick" ? assistantJobProjectIds(job) : undefined;
  if (
    !target.environmentId ||
    actualEnvironmentId !== target.environmentId ||
    !job ||
    job.kind === "quick" ||
    job.id !== target.jobId ||
    job.epicId !== target.epicId ||
    job.epicId !== `assistant-${job.id}` ||
    job.projectId !== target.projectId ||
    !epic ||
    epic.leadProjectId !== target.projectId ||
    !participants?.length ||
    !sameAssistantProjectSet(participants, target.projectIds) ||
    !sameAssistantProjectSet(participants, epic.projectIds) ||
    !participants.every((id) => {
      const project = projects.find((row) => row.id === id);
      return !!project && canOpenProject(project.path);
    })
  )
    throw new Error(t("The linked job tasks changed or their projects are unavailable."));
  return epic;
}
