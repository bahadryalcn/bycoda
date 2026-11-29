import { expect, it } from "vitest";
import type { RemoteMachine } from "../../connections";
import { goalKey, type BoardGoal } from "../model/goalClient";
import { sprintTaskKey, type SprintPlanItem } from "../model/hostSprints";
import type { SprintBoardController } from "../model/sprintClient";
import type { BoardTask } from "../model/taskClient";
import { ALL_GOALS } from "./TaskGoals";
import {
  NO_SPRINT,
  epicMatchesState,
  epicTasksOutsideSprint,
  goalsInSprint,
  scopeEpics,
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
  sprintFilter = "",
  extra: Partial<Parameters<typeof scopeTasks>[0]> = {},
) =>
  scopeTasks({
    visibleTasks: tasks,
    goalFilter: ALL_GOALS,
    machineFilter: "all",
    projectFilter: "all",
    sourceFilter: "all",
    crewFilter: "all",
    searchQuery: "",
    machines: [],
    sprintBoard: board(planned),
    accessibleSprints: [
      { id: "active", state: "active" },
      { id: "closed", state: "completed" },
    ],
    sprintFilter,
    ...extra,
  }).map((item) => item.id);

it("lists work in a sprint with every other task; No sprint is the old backlog", () => {
  const tasks = [task("free"), task("current"), task("left"), task("elsewhere")];
  const planned = {
    current: "active",
    left: "closed",
    elsewhere: "hidden-sprint",
  };
  expect(scope(tasks, planned)).toEqual(["free", "current", "left", "elsewhere"]);
  expect(scope(tasks, planned, NO_SPRINT)).toEqual(["free", "elsewhere"]);
  expect(scope(tasks, planned, "active")).toEqual(["current"]);
});

it("narrows rows by source and crew", () => {
  const tasks = [
    task("mine"),
    task("asked", { origin: { kind: "room" } }),
    task("crewed", { executor: { kind: "crew", crewDefinitionId: "c1" } }),
    task("other-crew", { executor: { kind: "crew", crewDefinitionId: "c2" } }),
  ];
  expect(scope(tasks, {}, "", { sourceFilter: "me" })).toEqual(["mine"]);
  expect(scope(tasks, {}, "", { sourceFilter: "assistant" })).toEqual(["asked"]);
  expect(scope(tasks, {}, "", { sourceFilter: "crew" })).toEqual(["crewed", "other-crew"]);
  expect(scope(tasks, {}, "", { crewFilter: "c1" })).toEqual(["crewed"]);
});

it("lists an epic when it, or one of its tasks, matches the board's scope", () => {
  const goals = [
    {
      id: "assistant-j",
      machineId: "m",
      title: "Job",
      prompt: "",
      taskIds: [],
    },
    {
      id: "mine",
      machineId: "m",
      title: "Refactor",
      prompt: "split it",
      taskIds: ["t1"],
    },
    {
      id: "crewed",
      machineId: "m",
      title: "Team",
      prompt: "",
      taskIds: ["t2"],
    },
  ] as unknown as BoardGoal[];
  const tasks = [
    task("t1", { goalId: "mine" }),
    task("t2", {
      goalId: "crewed",
      executor: { kind: "crew", crewDefinitionId: "c1" },
    }),
  ];
  const epics = (extra: Partial<Parameters<typeof scopeEpics>[1]>) =>
    scopeEpics(goals, {
      tasks,
      goalFilter: ALL_GOALS,
      sourceFilter: "all",
      crewFilter: "all",
      searchQuery: "",
      sprintFilter: "",
      contexts: [],
      sprintBoard: board({ t1: "active" }),
      accessibleSprints: [{ id: "active", state: "active" }],
      machines: [{ id: "m", environmentId: "pc" } as RemoteMachine],
      ...extra,
    }).map((goal) => goal.id);
  expect(epics({})).toEqual(["assistant-j", "mine", "crewed"]);
  expect(epics({ sourceFilter: "assistant" })).toEqual(["assistant-j"]);
  expect(epics({ sourceFilter: "me" })).toEqual(["mine"]);
  expect(epics({ crewFilter: "c1" })).toEqual(["crewed"]);
  expect(epics({ searchQuery: "SPLIT" })).toEqual(["mine"]);
  expect(epics({ sprintFilter: "active" })).toEqual(["mine"]);
  expect(epics({ sprintFilter: NO_SPRINT })).toEqual(["assistant-j", "crewed"]);
  expect(epics({ goalFilter: goalKey("m", "crewed") })).toEqual(["crewed"]);
});

it("filters epics by the state filter and the count chips through their own state", () => {
  const goals = [
    { id: "a", machineId: "m", status: "awaiting-approval" },
    { id: "b", machineId: "m", status: "running" },
    { id: "c", machineId: "m", status: "done" },
  ] as unknown as BoardGoal[];
  const ids = (status: string, count: Parameters<typeof epicMatchesState>[2]) =>
    goals.filter((goal) => epicMatchesState(goal, status, count)).map((goal) => goal.id);
  expect(ids("all", null)).toEqual(["a", "b", "c"]);
  expect(ids("review", null)).toEqual(["a"]);
  expect(ids("running", null)).toEqual(["b"]);
  expect(ids("all", "needsYou")).toEqual(["a"]);
  expect(ids("all", "doneToday")).toEqual([]);
});

it("keeps a task whose epic the board no longer knows as its own backlog row", () => {
  const tasks = [task("kept", { goalId: "live" }), task("orphan", { goalId: "deleted" })];
  expect(scope(tasks, {}, "", { goalKeys: new Set([goalKey("m", "live")]) })).toEqual(["orphan"]);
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

it("lists an epic's tasks as rows only when their epic is not a listed row", () => {
  const tasks = [task("epic-task", { goalId: "g" }), task("other", { goalId: "g" })];
  const planned = { "epic-task": "active", other: "closed" };
  expect(scope(tasks, planned, "active", { goalKeys: new Set() })).toEqual(["epic-task"]);
  // A listed epic opens its tasks under its own row.
  expect(scope(tasks, {}, "", { goalKeys: new Set([goalKey("m", "g")]) })).toEqual([]);
});
