// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BoardEpic } from "../model/epicClient";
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
  ] as unknown as BoardEpic[];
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
        renderEpic: (epic: BoardEpic) => createElement("article", null, epic.title),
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

const baseHandlers = () =>
  ({
    busy: false,
    onStart: vi.fn(),
    onDelivery: vi.fn(),
    onPauseMerge: vi.fn(),
    onMove: vi.fn(),
    onReviewWorkspace: async () => {},
    onEdit: vi.fn(),
    onDelete: vi.fn(),
    onDecline: vi.fn(),
    openingWorkerSession: false,
    openingReviewSession: false,
    isOpeningSession: () => false,
    onReadNotes: vi.fn(),
    onResolveNote: vi.fn(),
    onOpenReview: vi.fn(),
    onRecheckReview: vi.fn(),
  }) as const;

const makeTask = (patch: Partial<BoardTask> = {}): BoardTask =>
  ({
    id: "t1",
    projectId: "p1",
    machineId: "machine-a",
    machineName: "Machine A",
    cwd: "/work/app",
    title: "Board task",
    prompt: "Do the work",
    harness: "claude",
    model: "claude:test",
    modelSettings: {},
    runtimeMode: "auto",
    maxRunMinutes: 0,
    status: "todo",
    createdAt: 1000,
    updatedAt: 1000,
    workspaceControlsSupported: true,
    ...patch,
  }) as BoardTask;

it("renders sprint planning labels, failed sprint intent notices, and assistant follow-up badges on board cards", async () => {
  const planned = makeTask({
    id: "planned",
    title: "Planned card",
    assistantFollowups: { delivered: 2, unconfirmed: 1 },
  });
  const failed = makeTask({ id: "failed", title: "Failed sprint card" });
  const columns = new Map<TaskColumn, BoardTask[]>(TASK_COLUMNS.map((status) => [status, []]));
  columns.set("todo", [planned, failed]);
  await act(async () =>
    root.render(
      createElement(TaskBoardColumns, {
        tasks: [planned, failed],
        visibleTasks: [planned, failed],
        columns,
        orders: new Map(),
        compactColumn: "all",
        onCompactColumnChange: vi.fn(),
        now: 60_000,
        acting: null,
        bulkBusy: false,
        selectedKey: null,
        openingSessions: new Set<string>(),
        taskContext: () => ({ project: "App", waitingFor: [] }),
        planningLabel: (task) =>
          task.id === "planned"
            ? "Sprint 43, 3 points"
            : "Couldn't add to sprint: The sprint is closed",
        actionsFor: () => baseHandlers(),
        onOpen: vi.fn(),
        onTaskDrop: async () => {},
        empty: null,
      }),
    ),
  );
  const plannedCard = container.querySelector('[data-task-key="machine-a:planned"]')!;
  const failedCard = container.querySelector('[data-task-key="machine-a:failed"]')!;
  expect(plannedCard.textContent).toContain("Sprint 43, 3 points");
  expect(plannedCard.textContent).toContain("Assistant follow-ups (2)");
  expect(failedCard.textContent).toContain("Couldn't add to sprint: The sprint is closed");
});

it("rejects cross-machine same-column dragover without showing a drop-before cue", async () => {
  const localTask = makeTask({ id: "local-1", machineId: "machine-a", title: "Local task" });
  const remoteTask = makeTask({
    id: "remote-1",
    machineId: "machine-b",
    machineName: "MacBook",
    title: "Remote task",
  });
  const columns = new Map<TaskColumn, BoardTask[]>(TASK_COLUMNS.map((status) => [status, []]));
  columns.set("todo", [localTask, remoteTask]);
  const onTaskDrop = vi.fn(async () => {});
  await act(async () =>
    root.render(
      createElement(TaskBoardColumns, {
        tasks: [localTask, remoteTask],
        visibleTasks: [localTask, remoteTask],
        columns,
        orders: new Map(),
        compactColumn: "all",
        onCompactColumnChange: vi.fn(),
        now: 60_000,
        acting: null,
        bulkBusy: false,
        selectedKey: null,
        openingSessions: new Set<string>(),
        taskContext: () => ({ project: "App", waitingFor: [] }),
        planningLabel: () => "",
        actionsFor: () => baseHandlers(),
        onOpen: vi.fn(),
        onTaskDrop,
        empty: null,
      }),
    ),
  );
  const localItem = container.querySelector<HTMLLIElement>('[data-task-key="machine-a:local-1"]')!;
  const remoteItem = container.querySelector<HTMLLIElement>(
    '[data-task-key="machine-b:remote-1"]',
  )!;
  const dragStart = new Event("dragstart", { bubbles: true, cancelable: true });
  Object.defineProperty(dragStart, "dataTransfer", {
    value: { setData: vi.fn(), effectAllowed: "" },
  });
  await act(async () => {
    localItem.dispatchEvent(dragStart);
  });
  const dragOver = new Event("dragover", { bubbles: true, cancelable: true });
  Object.defineProperty(dragOver, "dataTransfer", { value: { dropEffect: "" } });
  await act(async () => {
    remoteItem.dispatchEvent(dragOver);
  });
  expect(dragOver.defaultPrevented).toBe(false);
  expect(remoteItem.getAttribute("data-drop-before")).toBeNull();
  const drop = new Event("drop", { bubbles: true, cancelable: true });
  await act(async () => {
    remoteItem.dispatchEvent(drop);
  });
  expect(onTaskDrop).not.toHaveBeenCalled();
});

it("refuses dropping a started queued task onto the To do column", async () => {
  const startedQueued = makeTask({
    id: "q1",
    status: "queued",
    startedAt: 500,
    title: "Started queued",
  });
  const columns = new Map<TaskColumn, BoardTask[]>(TASK_COLUMNS.map((status) => [status, []]));
  columns.set("queued", [startedQueued]);
  const onTaskDrop = vi.fn(async () => {});
  await act(async () =>
    root.render(
      createElement(TaskBoardColumns, {
        tasks: [startedQueued],
        visibleTasks: [startedQueued],
        columns,
        orders: new Map(),
        compactColumn: "all",
        onCompactColumnChange: vi.fn(),
        now: 60_000,
        acting: null,
        bulkBusy: false,
        selectedKey: null,
        openingSessions: new Set<string>(),
        taskContext: () => ({ project: "App", waitingFor: [] }),
        planningLabel: () => "",
        actionsFor: () => baseHandlers(),
        onOpen: vi.fn(),
        onTaskDrop,
        empty: null,
      }),
    ),
  );
  const queuedItem = container.querySelector<HTMLLIElement>('[data-task-key="machine-a:q1"]')!;
  const todoCol = container.querySelector<HTMLElement>('[data-task-column="todo"]')!;
  const dragStart = new Event("dragstart", { bubbles: true, cancelable: true });
  Object.defineProperty(dragStart, "dataTransfer", {
    value: { setData: vi.fn(), effectAllowed: "" },
  });
  await act(async () => {
    queuedItem.dispatchEvent(dragStart);
  });
  const dragOver = new Event("dragover", { bubbles: true, cancelable: true });
  Object.defineProperty(dragOver, "dataTransfer", { value: { dropEffect: "" } });
  await act(async () => {
    todoCol.dispatchEvent(dragOver);
  });
  expect(dragOver.defaultPrevented).toBe(false);
  expect(todoCol.hasAttribute("data-drop-active")).toBe(false);
});
