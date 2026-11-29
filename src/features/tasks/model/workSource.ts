import { t } from "../../../shared/i18n/core";
import { workCrewId } from "../../../shared/model/host-contracts/work-executor";
import type { HostTask } from "./hostTasks";

/** Who asked for a piece of work, as the board's Source filter names it. */
export const WORK_SOURCES = ["me", "assistant", "repeat", "crew", "steward"] as const;
export type WorkSource = (typeof WORK_SOURCES)[number];
export type WorkSourceFilter = WorkSource | "all";

type SourcedTask = Pick<
  HostTask,
  "source" | "origin" | "goalId" | "automationId" | "executor" | "resolved" | "crewRunId"
>;

/** Every source a task has; one with none of the others is the owner's own. */
export function workSources(task: SourcedTask): ReadonlySet<WorkSource> {
  const found = new Set<WorkSource>();
  const origin = task.origin?.kind;
  if (
    origin === "assistant" ||
    origin === "room" ||
    origin === "voice" ||
    task.goalId?.startsWith("assistant-")
  )
    found.add("assistant");
  if (task.source === "automation" || task.automationId) found.add("repeat");
  if (task.source === "steward") found.add("steward");
  if (workCrewId(task) || task.crewRunId || task.origin?.kind === "crew") found.add("crew");
  if (!found.size) found.add("me");
  return found;
}

export function matchesWorkSource(task: SourcedTask, filter: string): boolean {
  return filter === "all" || workSources(task).has(filter as WorkSource);
}

/** `crewId` is a crew definition id, or "all". */
export function matchesWorkCrew(task: SourcedTask, crewId: string): boolean {
  return crewId === "all" || workCrewId(task) === crewId;
}

export function workSourceLabel(source: WorkSource): string {
  switch (source) {
    case "me":
      return t("Me");
    case "assistant":
      return t("Assistant");
    case "repeat":
      return t("Repeat");
    case "crew":
      return t("Crew");
    case "steward":
      return t("Steward");
  }
}
