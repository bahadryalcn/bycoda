import { expect, it } from "vitest";
import type { RemoteMachine } from "../../connections";
import { goalKey, type BoardGoal } from "../model/goalClient";
import { sprintTaskKey, type SprintPlanItem } from "../model/hostSprints";
import type { SprintBoardController } from "../model/sprintClient";
import type { BoardTask } from "../model/taskClient";
import { ALL_GOALS } from "./TaskGoals";
import {
  epicTasksOutsideSprint,
  goalsInSprint,
  scopeTasks,
  sprintProjectRecents,
} from "./TasksViewFilter";

const task = (id: string, extra: Partial<BoardTask> = {}) =>
  ({ id, machineId: "m", title: id, prompt: "", ...extra }) as BoardTask;
const ref = (item: BoardTask) => ({ environmentId: "pc", projectId: "a", taskId: item.id });
const board = (planned: Record<string, string>) =>
  ({
    taskRef: ref,
    planning: new Map(
      Object.entries(planned).map(([id, sprintId]) => {
        const item = { ...ref(task(id)), sprintId } as SprintPlanItem;
        return [sprintTaskKey(item), item];
      }),
    ),
  }) as unknown as SprintBoardController;
const scope = (
  tasks: BoardTask[],
  planned: Record<string, string>,
  section: "backlog" | "sprints",
  sprintFilter = "",
) =>
  scopeTasks({
    visibleTasks: tasks,
    goalFilter: ALL_GOALS,
    machineFilter: "all",
    projectFilter: "all",
    searchQuery: "",
    machines: [],
    sprintBoard: board(planned),
    accessibleSprints: [
      { id: "active", state: "active" },
      { id: "closed", state: "completed" },
    ],
    section,
    sprintFilter,
  }).map((item) => item.id);

it("keeps work left in a completed sprint out of the backlog", () => {
  const tasks = [task("free"), task("current"), task("left"), task("elsewhere")];
  expect(
    scope(tasks, { current: "active", left: "closed", elsewhere: "hidden-sprint" }, "backlog"),
  ).toEqual(["free", "elsewhere"]);
});

it("keeps a task whose epic the board no longer knows as its own backlog row", () => {
  const tasks = [task("kept", { goalId: "live" }), task("orphan", { goalId: "deleted" })];
  const shown = scopeTasks({
    visibleTasks: tasks,
    goalFilter: ALL_GOALS,
    machineFilter: "all",
    projectFilter: "all",
    searchQuery: "",
    machines: [],
    sprintBoard: board({}),
    accessibleSprints: [],
    section: "backlog",
    sprintFilter: "",
    goalKeys: new Set([goalKey("m", "live")]),
  });
  expect(shown.map((item) => item.id)).toEqual(["orphan"]);
});

it("shows only the epics the selected sprint holds by context or planned tasks", () => {
  const goals = ["held", "planned", "other", "none"].map(
    (id) => ({ id, machineId: "m" }) as BoardGoal,
  );
  const shown = goalsInSprint(goals, {
    sprintId: "active",
    contexts: [
      { environmentId: "pc", goalId: "held", sprintId: "active", revision: 1 },
      { environmentId: "pc", goalId: "other", sprintId: "closed", revision: 1 },
    ],
    tasks: [task("t1", { goalId: "planned" }), task("t2", { goalId: "other" })],
    sprintBoard: board({ t1: "active", t2: "closed" }),
    machines: [{ id: "m", environmentId: "pc" } as RemoteMachine],
  });
  expect(shown.map((goal) => goal.id)).toEqual(["held", "planned"]);
});

it("limits a sprint's epic projects to the sprint, most recently opened first", () => {
  const sprint = {
    projects: [
      { environmentId: "pc", projectId: "a", cwd: "/a", name: "A" },
      { environmentId: "pc", projectId: "b", cwd: "/b", name: "B" },
    ],
  };
  const recents = [
    { path: "/outside", openedAt: 9 },
    { path: "/b", openedAt: 5 },
  ];
  expect(sprintProjectRecents(recents, sprint)).toEqual([
    { path: "/b", openedAt: 5 },
    { path: "/a", openedAt: 0 },
  ]);
  expect(sprintProjectRecents(recents, undefined)).toBe(recents);
});

it("counts a listed epic's tasks the sprint cannot hold", () => {
  const sprint = { projects: [{ environmentId: "pc", projectId: "a", cwd: "/a", name: "A" }] };
  const tasks = [
    task("inside", { goalId: "g" }),
    task("outside", { goalId: "g", projectId: "b" }),
    task("other-epic", { goalId: "x", projectId: "b" }),
  ];
  const sprintBoard = {
    taskRef: (item: BoardTask) => ({
      environmentId: "pc",
      projectId: item.projectId ?? "a",
      taskId: item.id,
    }),
  } as unknown as SprintBoardController;
  expect(
    epicTasksOutsideSprint(sprint, [{ id: "g", machineId: "m" } as BoardGoal], tasks, sprintBoard),
  ).toBe(1);
});

it("lists an epic's tasks in the sprint that plans them", () => {
  const tasks = [task("epic-task", { goalId: "g" }), task("other", { goalId: "g" })];
  expect(scope(tasks, { "epic-task": "active", other: "closed" }, "sprints", "active")).toEqual([
    "epic-task",
  ]);
  // The backlog still opens epic tasks inside their epic.
  expect(scope(tasks, {}, "backlog")).toEqual([]);
});
