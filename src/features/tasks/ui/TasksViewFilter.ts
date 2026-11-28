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
import { isSubordinateTask } from "../model/taskRelatedWork";
import type { BoardTask } from "../model/taskClient";
import { taskGroup, type TaskGroup } from "../model/taskGroups";
import { ALL_GOALS } from "./TaskGoals";
import type { TaskSection } from "./TaskToolbar";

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
  searchQuery,
  machines,
  sprintBoard,
  accessibleSprints,
  section,
  sprintFilter,
  goalKeys,
  now,
}: {
  /** Epics the board knows; a task of any other epic is its own row. */
  goalKeys?: ReadonlySet<string>;
  visibleTasks: readonly BoardTask[];
  goalFilter: string;
  statusFilter: string;
  countFilter: TaskCountFilter | null;
  machineFilter: string;
  projectFilter: string;
  searchQuery: string;
  machines: RemoteMachine[];
  sprintBoard: SprintBoardController;
  accessibleSprints: readonly { id: string; state: string }[];
  section: TaskSection;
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
        searchQuery,
        machines,
        sprintBoard: { planning: sprintBoard.planning, taskRef: sprintBoard.taskRef },
        accessibleSprints,
        section,
        sprintFilter,
        goalKeys,
      }),
    [
      goalKeys,
      goalFilter,
      visibleTasks,
      machineFilter,
      projectFilter,
      searchQuery,
      machines,
      sprintBoard.planning,
      sprintBoard.taskRef,
      accessibleSprints,
      section,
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

/** The board's scope: goal, machine, project, section, sprint and search, before state filters. */
export function scopeTasks({
  visibleTasks,
  goalFilter,
  machineFilter,
  projectFilter,
  searchQuery,
  machines,
  sprintBoard,
  accessibleSprints,
  section,
  sprintFilter,
  goalKeys,
}: {
  /** Epics the board knows; a task of a deleted or unknown epic stays a board row. */
  goalKeys?: ReadonlySet<string>;
  visibleTasks: readonly BoardTask[];
  goalFilter: string;
  machineFilter: string;
  projectFilter: string;
  searchQuery: string;
  machines: RemoteMachine[];
  sprintBoard: Pick<SprintBoardController, "planning" | "taskRef">;
  accessibleSprints: readonly { id: string; state: string }[];
  section: TaskSection;
  sprintFilter: string;
}): BoardTask[] {
  const search = searchQuery.trim().toLocaleLowerCase();
  // Work kept by a closed sprint stays in that sprint's history, not in the backlog.
  const known = new Set(accessibleSprints.map((sprint) => sprint.id));
  // A sprint list shows its epic tasks as rows: their epic card may belong to another sprint.
  const rowGoals = section === "sprints" ? new Set<string>() : goalKeys;
  return visibleTasks.filter((task) => {
    if (goalFilter === ALL_GOALS) {
      // One row per independent work: epic tasks and crew assignments open in their owner, and search still finds them.
      if (!search && isSubordinateTask(task, visibleTasks, rowGoals)) return false;
    } else if (!task.goalId || goalKey(task.machineId, task.goalId) !== goalFilter) return false;
    if (machineFilter !== "all" && task.machineId !== machineFilter) return false;
    if (!taskMatchesProject(task, projectFilter, machines)) return false;
    const ref = sprintBoard.taskRef(task);
    const sprint = ref ? sprintBoard.planning.get(sprintTaskKey(ref))?.sprintId : undefined;
    if (section === "backlog" && sprint && known.has(sprint)) return false;
    if (section === "sprints" && sprintFilter && sprint !== sprintFilter) return false;
    return (
      !search || `${task.title}\n${task.prompt}\n${task.id}`.toLocaleLowerCase().includes(search)
    );
  });
}
