// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import type { BoardEpic } from "../model/epicClient";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TaskList } from "./TaskList";
import { buildTaskStop } from "../../../shared/model/host-contracts/task-stop";
import type { TaskActionHandlers } from "./TaskCardActions";
import type { BoardTask } from "../model/taskClient";
import { bulkTaskKey } from "../model/taskBulkActions";
vi.mock("./AssistantTaskBadge", () => ({ AssistantTaskBadge: () => null }));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(80);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const base = {
  prompt: "Do it",
  machineId: "a",
  machineName: "Workstation",
  cwd: "/project",
} as const;

const draw = (tasks: BoardTask[], extra: Record<string, unknown> = {}) =>
  act(async () =>
    root.render(
      createElement(TaskList, {
        tasks,
        selection: false,
        selected: new Set<string>(),
        onOpen: vi.fn(),
        onToggle: vi.fn(),
        ...extra,
      }),
    ),
  );

it("keeps bulk selection and active task through bounded scroll and appended rows", async () => {
  const tasks = Array.from({ length: 1000 }, (_, index) => ({
    id: String(index),
    projectId: "project",
    title: `Task ${index}`,
    status: "todo",
    machineId: "machine",
    machineName: "Workstation",
    cwd: "/project",
  })) as BoardTask[];
  const selected = new Set(tasks.map(bulkTaskKey));
  const onOpen = vi.fn();
  const onToggle = vi.fn();
  const render = (count: number) =>
    act(async () =>
      root.render(
        createElement(TaskList, {
          tasks: tasks.slice(0, count),
          selection: true,
          selected,
          activeKey: "machine:999",
          onOpen,
          onToggle,
        }),
      ),
    );
  await render(1000);
  expect(container.querySelectorAll(".task-management-row").length).toBeLessThan(64);
  expect(container.querySelector("[data-active]")?.textContent).toContain("Task 999");
  expect(
    [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].every(
      (node) => node.checked,
    ),
  ).toBe(true);
  const scroller = container.querySelector<HTMLElement>("[data-continuous-list]")!;
  await act(async () => {
    scroller.scrollTop = 26600;
    scroller.dispatchEvent(new Event("scroll"));
  });
  expect(container.textContent).toContain("Task 500");
  await render(900);
  await render(1000);
  expect(scroller.scrollTop).toBe(26600);
  expect(container.querySelectorAll(".task-management-row").length).toBeLessThan(64);
  expect(container.textContent).not.toContain("Previous");
  expect(container.textContent).not.toContain("Next");
});

it("shows the assignment title without repeating crew role instructions", async () => {
  const task = {
    id: "crew-task",
    projectId: "project",
    title: "Repair standalone packaging",
    prompt: "Responsibilities\nMaintain builds and CI.",
    crewRunId: "crew-run",
    status: "todo",
    machineId: "machine",
    machineName: "this computer",
    cwd: "/project",
  } as BoardTask;
  await draw([task]);
  expect(container.textContent).toContain("Repair standalone packaging");
  expect(container.textContent).not.toContain("Responsibilities");
  expect(container.textContent).not.toContain("this computer");
});

it("shows a failure's reason on the row and names a remote machine even when it is the only one", async () => {
  const failed = {
    ...base,
    id: "failed-task",
    title: "Ship the report",
    status: "blocked",
    error: "Checks failed: 2 tests. See the log.",
    stop: buildTaskStop({ code: "run_failed", message: "Checks failed: 2 tests. See the log." }, 1),
  } as BoardTask;
  const other = {
    ...failed,
    id: "other",
    error: undefined,
    stop: undefined,
    machineId: "b",
    machineName: "Laptop",
  };
  await draw([failed]);
  expect(container.textContent).toContain("Checks failed: 2 tests.");
  expect(container.textContent).toContain("Workstation");
  await draw([failed, other]);
  expect(container.textContent).toContain("Workstation");
  expect(container.textContent).toContain("Laptop");
});

it("sections tasks by state with a count, keeps queued in To do and retries from a blocked row", async () => {
  const todo = { ...base, id: "todo", title: "Fine task", status: "todo" } as BoardTask;
  const queued = { ...base, id: "queued", title: "Waiting task", status: "queued" } as BoardTask;
  const blocked = {
    ...base,
    id: "blocked",
    title: "Broken task",
    status: "blocked",
    error: "Checks failed.",
  } as BoardTask;
  const onRetry = vi.fn();
  await draw([todo, queued, blocked], { onRetry });
  const rows = [...container.querySelectorAll(".task-management-row")];
  // Blocked leads, then To do with queued inside it, each section in its own state order.
  expect(rows.map((row) => row.textContent)).toEqual([
    expect.stringContaining("Broken task"),
    expect.stringContaining("Fine task"),
    expect.stringContaining("Waiting task"),
  ]);
  const headings = [...container.querySelectorAll("[data-task-group]")];
  expect(headings.map((heading) => heading.getAttribute("data-task-group"))).toEqual([
    "blocked",
    "todo",
  ]);
  expect(headings[0].textContent).toContain("Blocked");
  expect(headings[0].textContent).toContain("1");
  expect(headings[1].textContent).toContain("To do");
  expect(headings[1].textContent).toContain("2");
  // Queued keeps its own label inside the To do section; a plain todo row names no state.
  expect(rows[0].textContent).not.toContain("Blocked");
  expect(rows[2].textContent).toContain("Queued");
  expect(rows[1].textContent).not.toContain("To do");
  const retry = [...rows[0].querySelectorAll("button")].find((b) => b.textContent === "Retry")!;
  await act(async () => retry.click());
  expect(onRetry).toHaveBeenCalledWith(blocked);
});

it("names the status when filtering hides its heading", async () => {
  const task = { ...base, id: "run", title: "Ship", status: "running" } as BoardTask;
  await draw([task], { selectedFilter: "running" });
  expect(container.querySelector("[data-task-group]")).toBeNull();
  expect(container.querySelector(".task-management-row")?.textContent).toContain("Running");
});

it("offers one lead action per row and moves the rest into the overflow", async () => {
  const todo = { ...base, id: "todo", title: "Fine task", status: "todo" } as BoardTask;
  const onMove = vi.fn();
  const handlers = {
    busy: false,
    onStart: vi.fn(),
    onDelivery: vi.fn(),
    onPauseMerge: vi.fn(),
    onMove,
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
  } satisfies TaskActionHandlers;
  await draw([todo], { actionsFor: () => handlers });
  const row = container.querySelector(".task-management-row")!;
  const names = [...row.querySelectorAll("button")].map(
    (button) => button.getAttribute("aria-label") ?? button.textContent,
  );
  expect(names).toContain("Start");
  expect(names).toContain("More actions");
  expect(names).not.toContain("Delete");
  const start = [...row.querySelectorAll("button")].find((b) => b.textContent === "Start")!;
  await act(async () => start.click());
  expect(onMove).toHaveBeenCalledWith("queued");

  const crewReview = {
    ...todo,
    id: "crew-review",
    status: "review",
    crewRunId: "crew",
  } as BoardTask;
  await draw([crewReview], { actionsFor: () => handlers });
  expect(container.querySelector('button[aria-label="Delete"]')).toBeNull();
  const more = container.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!;
  await act(async () => more.click());
  const menuItems = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  expect(menuItems.map((item) => item.textContent)).toEqual(["Delete"]);
  expect(handlers.onDelete).not.toHaveBeenCalled();
  await act(async () => menuItems[0].click());
  expect(handlers.onDelete).toHaveBeenCalledOnce();
});

it("offers Add to sprint, Make it repeat and Plan this in a row's menu", async () => {
  const done = { ...base, id: "d", projectId: "p", title: "Shipped", status: "done" } as BoardTask;
  const onAddToSprint = vi.fn();
  const onPlan = vi.fn();
  const handlers = {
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
    onRepeat: vi.fn(),
    onAddToSprint,
    onPlan,
  } satisfies TaskActionHandlers;
  await draw([done], { actionsFor: () => handlers });
  const more = container.querySelector<HTMLButtonElement>('[aria-label="More actions"]')!;
  await act(async () => more.click());
  const items = [...document.querySelectorAll('[role="menuitem"]')];
  const labels = items.map((item) => item.textContent);
  expect(labels).toEqual(expect.arrayContaining(["Add to sprint", "Make it repeat", "Plan this"]));
  await act(async () =>
    (items.find((item) => item.textContent === "Plan this") as HTMLElement).click(),
  );
  expect(onPlan).toHaveBeenCalledOnce();
});

const epic = (id: string, status: string, taskIds: string[]) =>
  ({ id, machineId: "a", title: `Epic ${id}`, status, taskIds }) as unknown as BoardEpic;
const epicTask = (id: string, epicId: string) =>
  ({ ...base, id, projectId: "p", title: `Child ${id}`, status: "todo", epicId }) as BoardTask;
const renderEpic: ComponentProps<typeof TaskList>["renderEpic"] = (epic, { open, onToggle }) =>
  createElement(
    "button",
    { type: "button", "aria-expanded": open, "data-epic": epic.id, onClick: onToggle },
    epic.title,
  );

it("lists an epic as a parent row in its own state's section, its tasks under it when open", async () => {
  const children = [epicTask("c1", "e1"), epicTask("c2", "e1")];
  const plain = { ...base, id: "t", projectId: "p", title: "Plain", status: "todo" } as BoardTask;
  await draw([plain], {
    epics: [epic("e1", "running", ["c1", "c2"])],
    epicTasks: () => children,
    renderEpic,
  });
  const headings = [...container.querySelectorAll("[data-task-group]")].map((node) =>
    node.getAttribute("data-task-group"),
  );
  expect(headings).toEqual(["running", "todo"]);
  const toggle = container.querySelector<HTMLButtonElement>('[data-epic="e1"]')!;
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(container.textContent).not.toContain("Child c1");
  await act(async () => toggle.click());
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  const nested = [...container.querySelectorAll('[data-depth="1"]')].map((row) => row.textContent);
  expect(nested.join(" ")).toContain("Child c1");
  expect(nested.join(" ")).toContain("Child c2");
  expect(nested.every((row) => row?.includes("To do"))).toBe(true);
});

it("opens an epic that waits for the owner by itself", async () => {
  await draw([], {
    epics: [epic("e2", "awaiting-approval", [])],
    epicTasks: () => [],
    renderEpic,
  });
  expect(container.querySelector('[data-task-group="needsYou"]')).not.toBeNull();
  expect(container.querySelector('[data-epic="e2"]')?.getAttribute("aria-expanded")).toBe("true");
});

it("names a sprint the task could not join on its row, with a retry", async () => {
  const task = { ...base, id: "t", projectId: "p", title: "Late", status: "todo" } as BoardTask;
  const onRetry = vi.fn();
  await draw([task], {
    sprintNotice: () => ({ message: "Couldn't add to sprint: The sprint is closed", onRetry }),
  });
  const row = container.querySelector(".task-management-row")!.parentElement!;
  expect(row.textContent).toContain("Couldn't add to sprint: The sprint is closed");
  const retry = [...row.querySelectorAll("button")].find((b) => b.textContent === "Retry")!;
  await act(async () => retry.click());
  expect(onRetry).toHaveBeenCalledOnce();
});

it("fills its bounded flex pane instead of capping list height at 640px", async () => {
  const task = {
    ...base,
    id: "t",
    projectId: "p",
    title: "Fill height",
    status: "todo",
  } as BoardTask;
  await draw([task]);
  const scroller = container.querySelector<HTMLElement>("[data-continuous-list]")!;
  expect(scroller.hasAttribute("data-fill")).toBe(true);
});

it("hides Move to To do for a queued task that already started or has an unmerged branch", async () => {
  const handlers = {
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
  } satisfies TaskActionHandlers;
  const startedQueued = {
    ...base,
    id: "q-started",
    projectId: "p",
    title: "Already started",
    status: "queued",
    startedAt: 1000,
    workspaceControlsSupported: true,
  } as BoardTask;
  await draw([startedQueued], { actionsFor: () => handlers });
  const more = container.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!;
  await act(async () => more.click());
  const labels = [...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent);
  expect(labels).not.toContain("Move to To do");
});

it("disables mutating actions on stale offline tasks while keeping session inspection enabled", async () => {
  const onOpenSession = vi.fn();
  const handlers = {
    busy: false,
    onStart: vi.fn(),
    onDelivery: vi.fn(),
    onPauseMerge: vi.fn(),
    onMove: vi.fn(),
    onReviewWorkspace: async () => {},
    onEdit: vi.fn(),
    onDelete: vi.fn(),
    onDecline: vi.fn(),
    onOpenSession,
    openingWorkerSession: false,
    openingReviewSession: false,
    isOpeningSession: () => false,
    onReadNotes: vi.fn(),
    onResolveNote: vi.fn(),
    onOpenReview: vi.fn(),
    onRecheckReview: vi.fn(),
  } satisfies TaskActionHandlers;
  const staleTask = {
    ...base,
    id: "stale-1",
    projectId: "p",
    title: "Offline machine task",
    status: "todo",
    stale: true,
  } as BoardTask;
  await draw([staleTask], { actionsFor: () => handlers });
  const startBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === "Start",
  )!;
  expect(startBtn.disabled || startBtn.getAttribute("aria-disabled") === "true").toBe(true);
  await act(async () => startBtn.click());
  expect(handlers.onMove).not.toHaveBeenCalled();
  const more = container.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!;
  await act(async () => more.click());
  const menuItems = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  const editItem = menuItems.find((item) => item.textContent === "Edit")!;
  const deleteItem = menuItems.find((item) => item.textContent === "Delete")!;
  const sessionItem = menuItems.find((item) => item.textContent === "Open worker session")!;
  expect(editItem.disabled || editItem.getAttribute("aria-disabled") === "true").toBe(true);
  expect(deleteItem.disabled || deleteItem.getAttribute("aria-disabled") === "true").toBe(true);
  expect(sessionItem.disabled || sessionItem.getAttribute("aria-disabled") === "true").toBe(false);
  await act(async () => sessionItem.click());
  expect(onOpenSession).toHaveBeenCalledOnce();
});
