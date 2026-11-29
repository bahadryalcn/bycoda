// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BoardGoal } from "../model/goalClient";
import { TASK_COLUMNS, type TaskColumn } from "../model/hostTasks";
import type { BoardTask } from "../model/taskClient";
import { TaskBoardColumns } from "./TaskBoardColumns";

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

it("puts each epic card in the column of its own state, with the column count", async () => {
  const epics = [
    { id: "plan", machineId: "m", title: "Approve me", status: "awaiting-approval" },
    { id: "run", machineId: "m", title: "Working", status: "planning" },
  ] as unknown as BoardGoal[];
  const columns = new Map<TaskColumn, BoardTask[]>(TASK_COLUMNS.map((status) => [status, []]));
  await act(async () =>
    root.render(
      createElement(TaskBoardColumns, {
        tasks: [],
        visibleTasks: [],
        columns,
        orders: new Map(),
        compactColumn: "all",
        onCompactColumnChange: vi.fn(),
        now: 0,
        acting: null,
        bulkBusy: false,
        selectedKey: null,
        openingSessions: new Set<string>(),
        taskContext: () => ({ project: "", waitingFor: [] }),
        planningLabel: () => "",
        actionsFor: vi.fn(),
        onOpen: vi.fn(),
        onTaskDrop: async () => {},
        empty: createElement("p", null, "Nothing"),
        epics,
        renderEpic: (goal: BoardGoal) => createElement("article", null, goal.title),
      }),
    ),
  );
  expect(container.textContent).not.toContain("Nothing");
  const review = container.querySelector('[data-task-column="review"]')!;
  expect(review.textContent).toContain("Approve me");
  expect(review.hasAttribute("data-empty")).toBe(false);
  expect(container.querySelector('[data-task-column="running"]')!.textContent).toContain("Working");
  expect(container.querySelector('[data-task-column="todo"]')!.hasAttribute("data-empty")).toBe(
    true,
  );
});
