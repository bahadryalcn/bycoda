import { useMemo } from "react";
import type { RemoteMachine } from "../../connections";
import { epicKey, type BoardEpic } from "../model/epicClient";
import {
  sprintProjectKey,
  sprintTaskKey,
  type HostSprint,
  type SprintEpicContext,
} from "../model/hostSprints";
import { projectKey } from "../../../shared/lib/paths";
import type { RecentProject } from "../../projects/public/recents";
import { taskColumn } from "../model/hostTasks";
import type { SprintBoardController } from "../model/sprintClient";
import { taskMatchesProject } from "../model/taskBoardScope";
import { epicTasks, isSubordinateTask } from "../model/taskRelatedWork";
import type { BoardTask } from "../model/taskClient";
import {
  epicColumn,
  epicGroup,
  taskGroup,
  type GroupableEpic,
  type TaskGroup,
} from "../model/taskGroups";
import { matchesWorkCrew, matchesWorkSource } from "../model/workSource";
import { workCrewId } from "../../../shared/model/host-contracts/work-executor";
import { ALL_EPICS } from "./TaskEpicsController";

export type TaskCountFilter = Exclude<TaskGroup, "done"> | "doneToday" | "suggestions";

/** The chip and the list use the same state predicate, in the current local day. */
export function matchesTaskCount(task: BoardTask, filter: TaskCountFilter, now: number) {
  if (filter !== "doneToday" && filter !== "suggestions") return taskGroup(task) === filter;
  if (task.stale) return false;
  const at = filter === "doneToday" ? (task.completedAt ?? task.updatedAt) : task.createdAt;
  const today = new Date(now).setHours(0, 0, 0, 0);
  if (at < today || at > now) return false;
  return filter === "doneToday"
    ? taskGroup(task) === "done"
    : task.source === "steward" && task.status === "todo";
}

/** Scope and search come first. Chips count this population before the state filters apply. */
export function useFilteredTasks({
  visibleTasks,
  epicFilter,
  statusFilter,
  countFilter,
  machineFilter,
  projectFilter,
  sourceFilter,
  crewFilter,
  searchQuery,
  machines,
  sprintBoard,
  accessibleSprints,
  sprintFilter,
  epicKeys,
  now,
}: {
  /** Epics listed as parent rows; a task of any other epic is its own row. */
  epicKeys?: ReadonlySet<string>;
  visibleTasks: readonly BoardTask[];
  epicFilter: string;
  statusFilter: string;
  countFilter: TaskCountFilter | null;
  machineFilter: string;
  projectFilter: string;
  sourceFilter: string;
  crewFilter: string;
  searchQuery: string;
  machines: RemoteMachine[];
  sprintBoard: SprintBoardController;
  accessibleSprints: readonly { id: string; state: string }[];
  sprintFilter: string;
  now: number;
}) {
  const scoped = useMemo(
    () =>
      scopeTasks({
        visibleTasks,
        epicFilter,
        machineFilter,
        projectFilter,
        sourceFilter,
        crewFilter,
        searchQuery,
        machines,
        sprintBoard: { planning: sprintBoard.planning, taskRef: sprintBoard.taskRef },
        accessibleSprints,
        sprintFilter,
        epicKeys,
      }),
    [
      epicKeys,
      epicFilter,
      visibleTasks,
      machineFilter,
      projectFilter,
      sourceFilter,
      crewFilter,
      searchQuery,
      machines,
      sprintBoard.planning,
      sprintBoard.taskRef,
      accessibleSprints,
      sprintFilter,
    ],
  );
  const tasks = useMemo(
    () =>
      scoped.filter(
        (task) =>
          // Show decisions on their own only when explicitly requested. Otherwise the
          // owner already renders these children in its details.
          (countFilter === "needsYou" ||
            epicFilter !== ALL_EPICS ||
            searchQuery.trim() ||
            taskGroup(task) !== "needsYou" ||
            !isSubordinateTask(task, visibleTasks, epicKeys)) &&
          (statusFilter === "all" ||
            task.status === statusFilter ||
            taskColumn(task.status) === statusFilter) &&
          (!countFilter || matchesTaskCount(task, countFilter, now)),
      ),
    [scoped, statusFilter, countFilter, now, epicFilter, searchQuery, visibleTasks, epicKeys],
  );
  return { scoped, tasks };
}

/** The epics a sprint view lists: those whose planning context names the sprint,
 * those with a task planned into it, and newly planned epics carrying a pending sprint
 * intent before any context or child task overrides it. */
export function epicsInSprint<
  T extends Pick<BoardEpic, "id" | "machineId"> & Partial<Pick<BoardEpic, "sprintIntent">>,
>(
  epics: readonly T[],
  {
    sprintId,
    contexts,
    tasks,
    sprintBoard,
    machines,
    coordinatorEnvironmentId,
  }: {
    sprintId: string;
    contexts: readonly SprintEpicContext[];
    tasks: readonly BoardTask[];
    sprintBoard: Pick<SprintBoardController, "planning" | "taskRef"> &
      Partial<Pick<SprintBoardController, "coordinatorEnvironmentId">>;
    machines: readonly Pick<RemoteMachine, "id" | "environmentId">[];
    coordinatorEnvironmentId?: string;
  },
): T[] {
  const explicitContext = new Set(
    contexts.flatMap((context) =>
      machines
        .filter((machine) => machine.environmentId === context.environmentId)
        .map((machine) => epicKey(machine.id, context.epicId)),
    ),
  );
  const held = new Set(
    contexts
      .filter((context) => context.sprintId === sprintId)
      .flatMap((context) =>
        machines
          .filter((machine) => machine.environmentId === context.environmentId)
          .map((machine) => epicKey(machine.id, context.epicId)),
      ),
  );
  const hasPlannedChild = new Set<string>();
  for (const task of tasks) {
    const ref = task.epicId ? sprintBoard.taskRef(task) : undefined;
    if (!ref) continue;
    const plan = sprintBoard.planning.get(sprintTaskKey(ref));
    if (!plan) continue;
    const key = epicKey(task.machineId, task.epicId!);
    hasPlannedChild.add(key);
    if (plan.sprintId === sprintId) held.add(key);
  }
  const coordinator = coordinatorEnvironmentId ?? sprintBoard.coordinatorEnvironmentId;
  for (const epic of epics) {
    const intent = epic.sprintIntent;
    if (!intent || intent.sprintId !== sprintId) continue;
    if (coordinator && intent.environmentId !== coordinator) continue;
    const key = epicKey(epic.machineId, epic.id);
    if (!explicitContext.has(key) && !hasPlannedChild.has(key)) held.add(key);
  }
  return epics.filter((epic) => held.has(epicKey(epic.machineId, epic.id)));
}

/** An epic drafted in a sprint offers only that sprint's projects, recently opened first. */
export function sprintProjectRecents(
  recents: RecentProject[],
  sprint: Pick<HostSprint, "projects"> | undefined,
): RecentProject[] {
  if (!sprint) return recents;
  const opened = new Map(recents.map((entry) => [projectKey(entry.path), entry.openedAt]));
  return sprint.projects
    .map((project) => ({ path: project.cwd, openedAt: opened.get(projectKey(project.cwd)) ?? 0 }))
    .sort((a, b) => b.openedAt - a.openedAt);
}

/** How many tasks of the listed epics sit in projects outside the sprint: the Host
 * leaves those out of the sprint instead of adding them. */
export function epicTasksOutsideSprint(
  sprint: Pick<HostSprint, "projects">,
  epics: readonly Pick<BoardEpic, "id" | "machineId">[],
  tasks: readonly BoardTask[],
  sprintBoard: Pick<SprintBoardController, "taskRef">,
): number {
  const listed = new Set(epics.map((epic) => epicKey(epic.machineId, epic.id)));
  const inside = new Set(sprint.projects.map(sprintProjectKey));
  return tasks.filter((task) => {
    if (!task.epicId || !listed.has(epicKey(task.machineId, task.epicId))) return false;
    const ref = sprintBoard.taskRef(task);
    return !!ref && !inside.has(sprintProjectKey(ref));
  }).length;
}

/** The Sprint filter's "No sprint": work no readable sprint holds (the former backlog). */
export const NO_SPRINT = "none";

type SprintScope = {
  sprintBoard: Pick<SprintBoardController, "planning" | "taskRef"> &
    Partial<Pick<SprintBoardController, "coordinatorEnvironmentId">>;
  accessibleSprints: readonly { id: string; state: string }[];
  sprintFilter: string;
};

/** Whether a task sits in the Sprint filter's choice: any, none, or one sprint. */
function inSprintScope(
  task: BoardTask,
  { sprintBoard, accessibleSprints, sprintFilter }: SprintScope,
) {
  if (!sprintFilter) return true;
  const ref = sprintBoard.taskRef(task);
  const sprint = ref ? sprintBoard.planning.get(sprintTaskKey(ref))?.sprintId : undefined;
  // Work planned into a sprint this board cannot read still counts as having none.
  if (sprintFilter === NO_SPRINT)
    return !sprint || !accessibleSprints.some((entry) => entry.id === sprint);
  return sprint === sprintFilter;
}

/** The board's scope: epic, machine, project, source, crew, sprint and search, before state filters. */
export function scopeTasks({
  visibleTasks,
  epicFilter,
  machineFilter,
  projectFilter,
  sourceFilter,
  crewFilter,
  searchQuery,
  machines,
  sprintBoard,
  accessibleSprints,
  sprintFilter,
  epicKeys,
}: {
  /** Epics listed as parent rows; a task of any other epic is its own row. */
  epicKeys?: ReadonlySet<string>;
  visibleTasks: readonly BoardTask[];
  epicFilter: string;
  machineFilter: string;
  projectFilter: string;
  sourceFilter: string;
  crewFilter: string;
  searchQuery: string;
  machines: RemoteMachine[];
} & SprintScope): BoardTask[] {
  const search = searchQuery.trim().toLocaleLowerCase();
  const sprints = { sprintBoard, accessibleSprints, sprintFilter };
  return visibleTasks.filter((task) => {
    if (epicFilter === ALL_EPICS) {
      // Count decisions in an epic or crew even if its parent is still running. The same
      // project, machine, source and sprint checks below apply to every decision.
      if (
        !search &&
        taskGroup(task) !== "needsYou" &&
        isSubordinateTask(task, visibleTasks, epicKeys)
      )
        return false;
    } else if (!task.epicId || epicKey(task.machineId, task.epicId) !== epicFilter) return false;
    if (machineFilter !== "all" && task.machineId !== machineFilter) return false;
    if (!taskMatchesProject(task, projectFilter, machines)) return false;
    if (!matchesWorkSource(task, sourceFilter) || !matchesWorkCrew(task, crewFilter)) return false;
    if (!inSprintScope(task, sprints)) return false;
    return (
      !search || `${task.title}\n${task.prompt}\n${task.id}`.toLocaleLowerCase().includes(search)
    );
  });
}

type ScopedEpic = Pick<BoardEpic, "id" | "machineId" | "title" | "prompt" | "taskIds"> &
  Partial<Pick<BoardEpic, "executor" | "origin" | "sprintIntent">>;

/** The epics listed as parent rows: the epic filter, search on the epic itself, and source, crew
 * and sprint through the epic and its tasks. An assistant job's epic counts as the assistant's. */
export function scopeEpics<T extends ScopedEpic>(
  epics: readonly T[],
  {
    tasks,
    epicFilter,
    sourceFilter,
    crewFilter,
    searchQuery,
    contexts,
    machines,
    ...sprints
  }: {
    tasks: readonly BoardTask[];
    epicFilter: string;
    sourceFilter: string;
    crewFilter: string;
    searchQuery: string;
    contexts: readonly SprintEpicContext[];
    machines: readonly Pick<RemoteMachine, "id" | "environmentId">[];
  } & SprintScope,
): T[] {
  const search = searchQuery.trim().toLocaleLowerCase();
  const { sprintFilter, accessibleSprints, sprintBoard } = sprints;
  const inSprint = (sprintId: string) =>
    new Set(
      epicsInSprint(epics, { sprintId, contexts, tasks, sprintBoard, machines }).map((epic) =>
        epicKey(epic.machineId, epic.id),
      ),
    );
  const held =
    sprintFilter === NO_SPRINT
      ? new Set(accessibleSprints.flatMap((sprint) => [...inSprint(sprint.id)]))
      : sprintFilter
        ? inSprint(sprintFilter)
        : undefined;
  return epics.filter((epic) => {
    const key = epicKey(epic.machineId, epic.id);
    if (epicFilter !== ALL_EPICS && key !== epicFilter) return false;
    if (search && !`${epic.title}\n${epic.prompt}`.toLocaleLowerCase().includes(search))
      return false;
    if (held && (sprintFilter === NO_SPRINT ? held.has(key) : !held.has(key))) return false;
    // Only the source and crew filters read the epic's tasks: skip the pass over every task
    // for every epic when neither is set.
    if (sourceFilter === "all" && crewFilter === "all") return true;
    const own = epicTasks(epic, tasks);
    const assistant = epic.origin?.kind === "assistant" || epic.id.startsWith("assistant-");
    if (sourceFilter !== "all") {
      const sourced =
        (sourceFilter === "assistant" && assistant) ||
        (sourceFilter === "crew" && Boolean(workCrewId(epic))) ||
        (sourceFilter === "me" && !assistant && !workCrewId(epic) && !own.length) ||
        own.some((task) => matchesWorkSource(task, sourceFilter));
      if (!sourced) return false;
    }
    if (
      crewFilter !== "all" &&
      workCrewId(epic) !== crewFilter &&
      !own.some((task) => matchesWorkCrew(task, crewFilter))
    )
      return false;
    return true;
  });
}

/** The state filter and count chips for an epic, through its own state. Daily chips are task
 * counts; an epic is never one of them. */
export function epicMatchesState(
  epic: GroupableEpic,
  statusFilter: string,
  countFilter: TaskCountFilter | null,
): boolean {
  if (countFilter === "doneToday" || countFilter === "suggestions") return false;
  if (countFilter && epicGroup(epic) !== countFilter) return false;
  return statusFilter === "all" || epicColumn(epic) === statusFilter;
}
