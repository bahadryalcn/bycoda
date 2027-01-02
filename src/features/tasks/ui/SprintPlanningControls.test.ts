// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sprintTaskKey, type HostSprint, type SprintProjectRef } from "../model/hostSprints";
import type { SprintBoardController } from "../model/sprintClient";
import type { BoardTask } from "../model/taskClient";
import { SprintPlanningControls } from "./SprintPlanningControls";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const project: SprintProjectRef = {
  environmentId: "env-local",
  projectId: "p1",
  cwd: "/p1",
  name: "Alpha",
};
const openSprint: HostSprint = {
  id: "s-open",
  name: "Open Sprint",
  state: "planned",
  revision: 1,
  createdAt: 1,
  updatedAt: 1,
  projects: [project],
  capacityPoints: null,
  projectCapacities: {},
};
const completedSprint: HostSprint = {
  ...openSprint,
  id: "s-done",
  name: "Completed Sprint",
  state: "completed",
};
const task1 = { id: "t1", machineId: "m-local", projectId: "p1", title: "Task 1" } as BoardTask;
const task2 = { id: "t2", machineId: "m-local", projectId: "p1", title: "Task 2" } as BoardTask;

const makeBoard = (plan = vi.fn().mockResolvedValue({}), planning = new Map()) =>
  ({
    supported: true,
    sprints: [openSprint, completedSprint],
    planning,
    taskRef: (t: BoardTask) => ({
      environmentId: "env-local",
      projectId: t.projectId,
      taskId: t.id,
    }),
    plan,
  }) as unknown as SprintBoardController;

it("disables bulk bar controls at 0 selected and stays in staged Apply mode at 1 and 2 tasks (7-13)", async () => {
  const plan = vi.fn().mockResolvedValue({});
  const board = makeBoard(plan);

  // 0 tasks selected: selects disabled, no Apply button.
  await act(async () =>
    root.render(createElement(SprintPlanningControls, { board, tasks: [], layout: "bar" })),
  );
  const sprintBtn0 = container.querySelector<HTMLButtonElement>('button[aria-label^="Sprint:"]')!;
  const pointsBtn0 = container.querySelector<HTMLButtonElement>(
    'button[aria-label^="Story points:"]',
  )!;
  expect(sprintBtn0.disabled).toBe(true);
  expect(pointsBtn0.disabled).toBe(true);
  expect(container.textContent).not.toContain("Apply");

  // 1 task selected in bulk bar: stays in staged Apply mode and does NOT mutate immediately.
  await act(async () =>
    root.render(createElement(SprintPlanningControls, { board, tasks: [task1], layout: "bar" })),
  );
  const pointsBtn1 = container.querySelector<HTMLButtonElement>(
    'button[aria-label^="Story points:"]',
  )!;
  expect(pointsBtn1.disabled).toBe(false);
  await act(async () => pointsBtn1.click());
  const opt5 = Array.from(document.querySelectorAll('[role="option"]')).find(
    (el) => el.textContent?.trim() === "5",
  ) as HTMLElement;
  await act(async () => opt5.click());
  expect(plan).not.toHaveBeenCalled();
  const apply1 = Array.from(container.querySelectorAll("button")).find(
    (b) => b.textContent?.trim() === "Apply to 1 task",
  )!;
  expect(apply1).toBeTruthy();
  await act(async () => apply1.click());
  expect(plan).toHaveBeenCalledTimes(1);
  expect(plan).toHaveBeenCalledWith(task1, null, 5);
  expect(container.textContent).toContain("Updated 1 of 1 tasks");

  // Changing selection clears stale result message.
  await act(async () =>
    root.render(
      createElement(SprintPlanningControls, { board, tasks: [task1, task2], layout: "bar" }),
    ),
  );
  expect(container.textContent).not.toContain("Updated 1 of 1 tasks");
});

it("keeps panel layout instant-save for 1 task and disables Points when the task is in a completed or archived sprint (7-13, 7-15)", async () => {
  const plan = vi.fn().mockResolvedValue({});
  const key = sprintTaskKey({ environmentId: "env-local", projectId: "p1", taskId: "t1" });
  const planning = new Map([
    [
      key,
      {
        environmentId: "env-local",
        projectId: "p1",
        taskId: "t1",
        sprintId: "s-done",
        storyPoints: 3,
        revision: 1,
      },
    ],
  ]);
  const board = makeBoard(plan, planning);

  await act(async () =>
    root.render(createElement(SprintPlanningControls, { board, tasks: [task1], layout: "panel" })),
  );
  const sprintBtn = container.querySelector<HTMLButtonElement>('button[aria-label^="Sprint:"]')!;
  const pointsBtn = container.querySelector<HTMLButtonElement>('button[aria-label^="Points:"]')!;
  // Points is disabled while in a completed sprint, but Sprint remains enabled to move the task out.
  expect(pointsBtn.disabled).toBe(true);
  expect(sprintBtn.disabled).toBe(false);

  // Moving to Backlog saves immediately in panel layout.
  await act(async () => sprintBtn.click());
  const backlogOpt = Array.from(document.querySelectorAll('[role="option"]')).find(
    (el) => el.textContent?.trim() === "Backlog",
  ) as HTMLElement;
  await act(async () => backlogOpt.click());
  expect(plan).toHaveBeenCalledWith(task1, null, undefined);
});
