import type { TaskStatus } from "./hostTasks";

export const HOST_SPRINTS = "tasks.sprints.v1";
export const HOST_TASK_HISTORY = "tasks.history.v1";
export const SPRINT_STORY_POINTS = [0, 1, 2, 3, 5, 8, 13, 21] as const;
export type SprintProjectRef = {
  environmentId: string;
  projectId: string;
  cwd: string;
  name: string;
};
export type SprintTaskRef = Pick<SprintProjectRef, "environmentId" | "projectId"> & {
  taskId: string;
};
export const sprintProjectKey = (ref: Pick<SprintProjectRef, "environmentId" | "projectId">) =>
  JSON.stringify([ref.environmentId, ref.projectId]);
export const sprintTaskKey = (ref: SprintTaskRef) =>
  JSON.stringify([ref.environmentId, ref.projectId, ref.taskId]);
export type SprintState = "planned" | "active" | "completed" | "archived";
export type SprintFields = {
  name: string;
  goal?: string;
  projects: SprintProjectRef[];
  capacityPoints: number | null;
  projectCapacities: Record<string, number>;
  startsAt?: number;
  endsAt?: number;
};
export type HostSprint = SprintFields & {
  id: string;
  state: SprintState;
  revision: number;
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  completedAt?: number;
  /** True when the Host narrowed this sprint to exclude locked or inaccessible projects. */
  partial?: boolean;
};
/** True when at least one open sprint includes the task's machine and project. */
export function hasEligibleOpenSprint(
  sprints: readonly HostSprint[],
  ref: Pick<SprintProjectRef, "environmentId" | "projectId"> | undefined,
): boolean {
  if (!ref) return false;
  const target = sprintProjectKey(ref);
  return sprints.some(
    (sprint) =>
      (sprint.state === "planned" || sprint.state === "active") &&
      sprint.projects.some((project) => sprintProjectKey(project) === target),
  );
}
/** True when an epic can be assigned to an open sprint on its machine, or cleared from its current sprint. */
export function canAssignEpicToSprint(
  sprints: readonly HostSprint[],
  environmentId: string | undefined,
  currentSprintId?: string | null,
): boolean {
  if (!environmentId) return false;
  if (currentSprintId) return true;
  return sprints.some(
    (sprint) =>
      (sprint.state === "planned" || sprint.state === "active") &&
      sprint.projects.some((project) => project.environmentId === environmentId),
  );
}
/** Where a closing sprint's unfinished work goes by default: the earliest planned
 * sprint holding every task's project, else the backlog (`null`). The Host applies
 * it to an omitted rollover and the completion dialog preselects it. */
export function defaultRolloverTarget(
  sprints: readonly HostSprint[],
  completingId: string,
  tasks: readonly Pick<SprintProjectRef, "environmentId" | "projectId">[],
): string | null {
  const [next] = sprints
    .filter(
      (sprint) =>
        sprint.id !== completingId &&
        sprint.state === "planned" &&
        tasks.every((task) =>
          sprint.projects.some((project) => sprintProjectKey(project) === sprintProjectKey(task)),
        ),
    )
    .sort(
      (a, b) =>
        (a.startsAt ?? Infinity) - (b.startsAt ?? Infinity) ||
        a.createdAt - b.createdAt ||
        a.id.localeCompare(b.id),
    );
  return next?.id ?? null;
}
export type SprintCommand = { requestId: string; expectedRevision: number };
export type SprintCompleteInput = SprintCommand & {
  rollover?: { taskKeys: string[]; targetSprintId: string | null };
};
export type SprintCreateInput = SprintFields & { id: string; requestId: string };
export type SprintUpdateInput = Omit<Partial<SprintFields>, "goal" | "startsAt" | "endsAt"> & {
  goal?: string | null;
  startsAt?: number | null;
  endsAt?: number | null;
} & SprintCommand;
export type SprintPlanItem = SprintTaskRef & {
  sprintId: string | null;
  storyPoints: number | null;
  revision: number;
};
export type SprintPlanInput = SprintTaskRef & {
  sprintId: string | null;
  storyPoints?: number | null;
  expectedRevision: number;
  requestId: string;
};
export type SprintTaskSnapshot = {
  id: string;
  projectId: string;
  title: string;
  status: TaskStatus;
  updatedAt: number;
  epicId?: string;
  /** The sprint the task was created for; applied once when it has no planning yet. */
  sprintIntent?: { environmentId: string; sprintId: string; storyPoints?: number };
};
/** Why a task's sprint intent could not land; it stays listed until it lands or is planned. */
export type SprintIntentFailureReason = "sprint_missing" | "sprint_closed" | "project_outside";
export type SprintIntentFailure = SprintTaskRef & {
  sprintId: string;
  reason: SprintIntentFailureReason;
};
export type SprintEpicContext = {
  environmentId: string;
  epicId: string;
  sprintId: string | null;
  revision: number;
};
export type SprintEpicContextInput = Omit<SprintEpicContext, "revision"> & SprintCommand;
export type SprintSourceEvent = {
  sequence: number;
  projectId: string;
  taskId: string;
  status: TaskStatus;
  effectiveAt: number;
  deleted: boolean;
  task?: SprintTaskSnapshot;
};
export type SprintIngestInput = {
  environmentId: string;
  snapshot?: { tasks: SprintTaskSnapshot[]; cursor: number; historyAvailableFrom?: number };
  events?: SprintSourceEvent[];
  cursor: number;
  fromCursor?: number;
  historyGap?: boolean;
  visibleProjectIds?: string[];
  caughtUp?: boolean;
};
export type SprintSourceState = {
  environmentId: string;
  cursor: number;
  syncedAt: number;
  historyAvailableFrom?: number;
  visibleProjectIds?: string[];
  caughtUp?: boolean;
};
export type SprintReportTask = SprintPlanItem & {
  title: string;
  status: TaskStatus;
  deleted: boolean;
  updatedAt: number;
};
export type SprintTotals = {
  tasks: number;
  points: number;
  completedPoints: number;
  remainingPoints: number;
  unestimated: number;
  deleted: number;
};
export type SprintLedgerEntry = {
  sequence: number;
  sprintId: string;
  at: number;
  effectiveAt?: number;
  kind: "scope" | "estimate" | "status" | "start" | "complete" | "update";
  taskKey?: string;
  totals: SprintTotals;
  projects?: Record<string, SprintTotals>;
};
export type SprintReport = {
  sprint: HostSprint;
  tasks: SprintReportTask[];
  totals: SprintTotals;
  projects: Record<string, SprintTotals>;
  ledger: SprintLedgerEntry[];
  sources: SprintSourceState[];
  frozen: boolean;
};
export type SprintBoard = {
  sprints: HostSprint[];
  planning: SprintPlanItem[];
  sources: SprintSourceState[];
  contexts?: SprintEpicContext[];
  intentFailures?: SprintIntentFailure[];
};
