import { useMemo } from "react";
import type { RemoteMachine } from "../../connections";
import { goalKey, type BoardGoal } from "../model/goalClient";
import {
  sprintProjectKey,
  sprintTaskKey,
  type HostSprint,
  type SprintGoalContext,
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
import { ALL_GOALS } from "./TaskGoalsController";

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
  goalFilter,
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
  goalKeys,
  now,
}: {
  /** Epics listed as parent rows; a task of any other epic is its own row. */
  goalKeys?: ReadonlySet<string>;
  visibleTasks: readonly BoardTask[];
  goalFilter: string;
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
        goalFilter,
        machineFilter,
        projectFilter,
        sourceFilter,
        crewFilter,
        searchQuery,
        machines,
        sprintBoard: { planning: sprintBoard.planning, taskRef: sprintBoard.taskRef },
        accessibleSprints,
        sprintFilter,
        goalKeys,
      }),
    [
      goalKeys,
      goalFilter,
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
          (statusFilter === "all" ||
            task.status === statusFilter ||
            taskColumn(task.status) === statusFilter) &&
          (!countFilter || matchesTaskCount(task, countFilter, now)),
      ),
    [scoped, statusFilter, countFilter, now],
  );
  return { scoped, tasks };
}

/** The epics a sprint view lists: those whose planning context names the sprint, and
 * those with a task planned into it. */
export function goalsInSprint<T extends Pick<BoardGoal, "id" | "machineId">>(
  goals: readonly T[],
  {
    sprintId,
    contexts,
    tasks,
    sprintBoard,
    machines,
  }: {
    sprintId: string;
    contexts: readonly SprintGoalContext[];
    tasks: readonly BoardTask[];
    sprintBoard: Pick<SprintBoardController, "planning" | "taskRef">;
    machines: readonly Pick<RemoteMachine, "id" | "environmentId">[];
  },
): T[] {
  const held = new Set(
    contexts
      .filter((context) => context.sprintId === sprintId)
      .flatMap((context) =>
        machines
          .filter((machine) => machine.environmentId === context.environmentId)
          .map((machine) => goalKey(machine.id, context.goalId)),
      ),
  );
  for (const task of tasks) {
    const ref = task.goalId ? sprintBoard.taskRef(task) : undefined;
    if (ref && sprintBoard.planning.get(sprintTaskKey(ref))?.sprintId === sprintId)
      held.add(goalKey(task.machineId, task.goalId!));
  }
  return goals.filter((goal) => held.has(goalKey(goal.machineId, goal.id)));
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
  goals: readonly Pick<BoardGoal, "id" | "machineId">[],
  tasks: readonly BoardTask[],
  sprintBoard: Pick<SprintBoardController, "taskRef">,
): number {
  const listed = new Set(goals.map((goal) => goalKey(goal.machineId, goal.id)));
  const inside = new Set(sprint.projects.map(sprintProjectKey));
  return tasks.filter((task) => {
    if (!task.goalId || !listed.has(goalKey(task.machineId, task.goalId))) return false;
    const ref = sprintBoard.taskRef(task);
    return !!ref && !inside.has(sprintProjectKey(ref));
  }).length;
}

/** The Sprint filter's "No sprint": work no readable sprint holds (the former backlog). */
export const NO_SPRINT = "none";

type SprintScope = {
  sprintBoard: Pick<SprintBoardController, "planning" | "taskRef">;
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

/** The board's scope: goal, machine, project, source, crew, sprint and search, before state filters. */
export function scopeTasks({
  visibleTasks,
  goalFilter,
  machineFilter,
  projectFilter,
  sourceFilter,
  crewFilter,
  searchQuery,
  machines,
  sprintBoard,
  accessibleSprints,
  sprintFilter,
  goalKeys,
}: {
  /** Epics listed as parent rows; a task of any other epic is its own row. */
  goalKeys?: ReadonlySet<string>;
  visibleTasks: readonly BoardTask[];
  goalFilter: string;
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
    if (goalFilter === ALL_GOALS) {
      // One row per independent work: epic tasks and crew assignments open in their owner, and search still finds them.
      if (!search && isSubordinateTask(task, visibleTasks, goalKeys)) return false;
    } else if (!task.goalId || goalKey(task.machineId, task.goalId) !== goalFilter) return false;
    if (machineFilter !== "all" && task.machineId !== machineFilter) return false;
    if (!taskMatchesProject(task, projectFilter, machines)) return false;
    if (!matchesWorkSource(task, sourceFilter) || !matchesWorkCrew(task, crewFilter)) return false;
    if (!inSprintScope(task, sprints)) return false;
    return (
      !search || `${task.title}\n${task.prompt}\n${task.id}`.toLocaleLowerCase().includes(search)
    );
  });
}

type ScopedEpic = Pick<BoardGoal, "id" | "machineId" | "title" | "prompt" | "taskIds"> &
  Partial<Pick<BoardGoal, "executor" | "origin">>;

/** The epics listed as parent rows: the goal filter, search on the epic itself, and source, crew
 * and sprint through the epic and its tasks. An assistant job's epic counts as the assistant's. */
export function scopeEpics<T extends ScopedEpic>(
  goals: readonly T[],
  {
    tasks,
    goalFilter,
    sourceFilter,
    crewFilter,
    searchQuery,
    contexts,
    machines,
    ...sprints
  }: {
    tasks: readonly BoardTask[];
    goalFilter: string;
    sourceFilter: string;
    crewFilter: string;
    searchQuery: string;
    contexts: readonly SprintGoalContext[];
    machines: readonly Pick<RemoteMachine, "id" | "environmentId">[];
  } & SprintScope,
): T[] {
  const search = searchQuery.trim().toLocaleLowerCase();
  const { sprintFilter, accessibleSprints, sprintBoard } = sprints;
  const inSprint = (sprintId: string) =>
    new Set(
      goalsInSprint(goals, { sprintId, contexts, tasks, sprintBoard, machines }).map((goal) =>
        goalKey(goal.machineId, goal.id),
      ),
    );
  const held =
    sprintFilter === NO_SPRINT
      ? new Set(accessibleSprints.flatMap((sprint) => [...inSprint(sprint.id)]))
      : sprintFilter
        ? inSprint(sprintFilter)
        : undefined;
  return goals.filter((goal) => {
    const key = goalKey(goal.machineId, goal.id);
    if (goalFilter !== ALL_GOALS && key !== goalFilter) return false;
    if (search && !`${goal.title}\n${goal.prompt}`.toLocaleLowerCase().includes(search))
      return false;
    if (held && (sprintFilter === NO_SPRINT ? held.has(key) : !held.has(key))) return false;
    const own = epicTasks(goal, tasks);
    const assistant = goal.origin?.kind === "assistant" || goal.id.startsWith("assistant-");
    if (sourceFilter !== "all") {
      const sourced =
        (sourceFilter === "assistant" && assistant) ||
        (sourceFilter === "crew" && Boolean(workCrewId(goal))) ||
        (sourceFilter === "me" && !assistant && !workCrewId(goal) && !own.length) ||
        own.some((task) => matchesWorkSource(task, sourceFilter));
      if (!sourced) return false;
    }
    if (
      crewFilter !== "all" &&
      workCrewId(goal) !== crewFilter &&
      !own.some((task) => matchesWorkCrew(task, crewFilter))
    )
      return false;
    return true;
  });
}

/** The state filter and count chips for an epic, through its own state. Daily chips are task
 * counts; an epic is never one of them. */
export function epicMatchesState(
  goal: GroupableEpic,
  statusFilter: string,
  countFilter: TaskCountFilter | null,
): boolean {
  if (countFilter === "doneToday" || countFilter === "suggestions") return false;
  if (countFilter && epicGroup(goal) !== countFilter) return false;
  return statusFilter === "all" || epicColumn(goal) === statusFilter;
}
