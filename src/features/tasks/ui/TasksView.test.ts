// @vitest-environment happy-dom
import { act, createElement } from "react";
import { focusManager } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { LOCAL_SYNC_MACHINE_NAME } from "../../connections/model/localSync";
import type { HostEpic } from "../model/hostEpics";
import type { HostSettingsState } from "../model/hostSettings";
import type { HostSteward } from "../model/hostStewards";
import type { HostTask } from "../model/hostTasks";
import { buildTaskStop, type TaskStopInput } from "../../../shared/model/host-contracts/task-stop";
import { WORK_COMPOSE_CAPABILITY } from "../../../shared/model/host-contracts/work-draft";
import { readTaskInstructions } from "../model/taskInstructions";
import { invalidateMachineSnapshot } from "../../automations/model/machineSnapshot";
import { notifyRemoteRecovered } from "../../connections/model/remoteHealth";
import { requestSummaryPanel } from "../model/dailySummaryClient";
import { openWorkBoardAt } from "../model/workBoardRequest";
import { TasksView as RawTasksView } from "./TasksView";
import { withQueryClient } from "../../../../tests/browser/support/queryTest";
import {
  button,
  buttonName,
  isDisabled,
  openAgentSettings,
  openTaskProblem,
} from "./tasksViewTestKit";
import { resetRetainedState } from "../../../shared/hooks/useRetainedState";
import { saveTabGroupLabel } from "../../workspace/model/tabGroups";
const TasksView = withQueryClient(RawTasksView);

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke,
}));
// The independent Automations query also reads remote_machines. Isolate board read counts.
const attention = vi.hoisted(() => vi.fn(() => 0));
vi.mock("../../automations/public/automationOverview", () => ({
  useAutomationAttentionCount: attention,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
// Passes through to the real board; records the props each board render received.
const boardProps = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock("./TaskBoardColumns", async (original) => {
  const actual = await original<typeof import("./TaskBoardColumns")>();
  return {
    ...actual,
    TaskBoardColumns: (props: Parameters<typeof actual.TaskBoardColumns>[0]) => {
      boardProps.push(props);
      return createElement(actual.TaskBoardColumns, props);
    },
  };
});
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: async () => false,
    onResized: async () => () => {},
    isFullscreen: async () => false,
    onFocusChanged: async () => () => {},
  }),
}));

let container: HTMLDivElement;
let root: Root;

// Happy DOM rejects canceled WAAPI promises differently from Chromium. Use
// Motion's JS fallback here; the browser fixture covers real animations.
const animateDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, "animate");
beforeAll(() => {
  Reflect.deleteProperty(Element.prototype, "animate");
});
afterAll(() => {
  if (animateDescriptor) Object.defineProperty(Element.prototype, "animate", animateDescriptor);
});

const stopOf = (input: TaskStopInput) => buildTaskStop(input, 1);

const task = (overrides: Partial<HostTask>): HostTask => ({
  id: "main",
  title: "Ship the report",
  prompt: "Write the weekly report",
  projectId: "project-1",
  harness: "claude",
  model: "claude:test",
  modelSettings: {},
  runtimeMode: "auto",
  maxRunMinutes: 0,
  status: "queued",
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

const epic = (overrides: Partial<HostEpic>): HostEpic => ({
  id: "launch",
  title: "Launch the beta",
  prompt: "Ship the beta",
  projectIds: ["project-1"],
  leadProjectId: "project-1",
  harness: "claude",
  model: "claude:test",
  modelSettings: {},
  runtimeMode: "auto",
  maxRunMinutes: 0,
  verifyDefaults: { review: true },
  approvePlan: true,
  status: "planning",
  taskIds: [],
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

/** A host on this computer holding `tasks`; records what the board asks of it. */
function host(
  tasks: HostTask[],
  capabilities = ["tasks", "tasks.todo"],
  epics: HostEpic[] = [],
  stewards: HostSteward[] = [],
  limits?: HostSettingsState,
) {
  const requests: Array<{ method: string; params: unknown }> = [];
  const fixtureTrees = [
    { path: "/work/project", branch: "main" },
    { path: "/work/integration", branch: "epic/settings" },
  ];
  invoke.mockImplementation(async (command: string, args?: any) => {
    if (command === "remote_machines")
      return [
        {
          id: "machine-local",
          name: LOCAL_SYNC_MACHINE_NAME,
          endpoint: "http://127.0.0.1:3774",
          environmentId: "env-local",
        },
      ];
    if (command !== "remote_request") return null;
    requests.push({ method: args.method, params: args.params });
    if (args.method === "environment.describe")
      return {
        capabilities: [
          ...capabilities,
          "tasks.continue-until-done",
          "epics.direct-checkout",
          "epics.final-review",
        ],
      };
    if (args.method === "projects.list")
      return [{ id: "project-1", cwd: "/work/project", name: "project" }];
    if (args.method === "tasks.list") return tasks;
    if (args.method === "git.branches")
      return { current: "main", branches: fixtureTrees.map((tree) => tree.branch), remotes: [] };
    if (args.method === "git.worktrees") return { worktrees: fixtureTrees };
    if (args.method === "git.worktreeCreate") {
      const tree = { path: "/work/new-integration", branch: args.params.branch };
      fixtureTrees.push(tree);
      return { ...tree, head: "abc" };
    }
    if (args.method === "sessions.get")
      return {
        status: "idle",
        session: {
          title: "Host transcript",
          blocks: [{ id: "reply", role: "assistant", text: "Session preview reply" }],
        },
      };
    if (args.method === "tasks.start") {
      const target = tasks.find((task) => task.id === args.params.taskId)!;
      target.status = "running";
      return target;
    }
    if (args.method === "tasks.retarget") {
      const target = tasks.find((task) => task.id === args.params.taskId)!;
      Object.assign(target, {
        ...(args.params.workspace !== undefined
          ? {
              workspace: args.params.workspace,
              deliveryCwd: args.params.workspace?.checkoutCwd,
              baseBranch: args.params.workspace?.baseBranch ?? target.baseBranch,
            }
          : {}),
        ...(args.params.autoMerge !== undefined
          ? {
              autoMerge: args.params.autoMerge,
              ...(args.params.autoMerge ? {} : { deliveryRequested: undefined }),
            }
          : {}),
        mergeError: undefined,
      });
      return target;
    }
    if (args.method === "tasks.reorder")
      return args.params.taskIds.map((id: string, position: number) => {
        const target = tasks.find((task) => task.id === id)!;
        target.position = position;
        return target;
      });
    if (args.method === "epics.list") return epics;
    if (args.method === "epics.update") {
      const target = epics.find((epic) => epic.id === args.params.epicId)!;
      Object.assign(target, args.params.settings, { updatedAt: 2 });
      return target;
    }
    if (args.method === "epics.create") {
      const created = {
        ...args.params.epic,
        status: "planning",
        taskIds: [],
        createdAt: 1,
        updatedAt: 1,
      };
      epics.push(created);
      return created;
    }
    if (args.method === "work.compose") {
      const draft = args.params.draft;
      const kind =
        draft.when.kind === "repeat" ? "automation" : draft.shape === "plan" ? "goal" : "task";
      const id = `work-${draft.requestId}`;
      if (kind === "goal")
        epics.push(
          epic({
            id,
            title: draft.title ?? draft.request,
            projectIds: draft.projectIds,
            leadProjectId: draft.projectIds[0],
          }),
        );
      return { kind, id };
    }
    if (args.method === "stewards.list") return stewards;
    if (args.method === "host.settings.get" && limits) return limits;
    if (args.method === "host.settings.save" && limits)
      return { ...limits, ...args.params.settings };
    if (args.method === "tasks.move") return { ...tasks[0], status: args.params.to };
    if (args.method === "tasks.review.recheck") return { ...tasks[0], status: "verifying" };
    if (args.method === "tasks.finishWithFindings")
      return { ...tasks[0], status: "review", completedWithFindings: true, error: undefined };
    if (args.method === "tasks.notes.read" || args.method === "tasks.notes.resolve") {
      const target = tasks.find((task) => task.id === args.params.taskId)!;
      target.reviewNotes = target.reviewNotes?.map((note) => {
        if (args.method === "tasks.notes.read" && args.params.noteIds.includes(note.id))
          return { ...note, readAt: 3 };
        if (args.method === "tasks.notes.resolve" && args.params.noteId === note.id)
          return { ...note, resolvedAt: args.params.resolved ? 3 : undefined };
        return note;
      });
      return target;
    }
    if (args.method === "tasks.delete") {
      tasks.splice(0);
      return { deleted: true };
    }
    if (args.method === "epics.approve") {
      const target = epics.find((epic) => epic.id === args.params.epicId)!;
      target.status = "running";
      return target;
    }
    if (args.method === "stewards.runNow")
      return stewards.find((steward) => steward.id === args.params.stewardId);
    if (args.method === "stewards.save") {
      const target = stewards.find((steward) => steward.id === args.params.steward.id);
      const saved = {
        nextRunAt: steward().nextRunAt,
        ...target,
        ...args.params.steward,
        createdAt: target?.createdAt ?? Date.now(),
        updatedAt: Date.now(),
      };
      if (target) Object.assign(target, saved);
      else stewards.push(saved);
      return saved;
    }
    return {};
  });
  return requests;
}

async function render(
  onOpenBackgroundSession = vi.fn(),
  section: "backlog" | "board" | "sprints" = "board",
) {
  await act(async () =>
    root.render(
      createElement(TasksView, {
        cwd: "/work/project",
        recents: [],
        onClose: vi.fn(),
        onOpenBackgroundSession,
      }),
    ),
  );
  await act(async () => {});
  if (section === "sprints") await act(async () => button(container, "Sprints")?.click());
  if (section === "board") await act(async () => button(container, "Board view")?.click());
}

const column = (status: string) =>
  container.querySelector<HTMLElement>(`[data-task-column="${status}"]`)!;
/** The card's one-line status, which opens the full task details. */
const statusLine = (scope: ParentNode) =>
  scope.querySelector<HTMLButtonElement>("button[data-task-status-line]")!;
async function allProjects() {
  await act(async () => button(container, "Filter")!.click());
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[aria-label^="Project:"]')!.click(),
  );
  await act(async () => button(document.body, "All projects")!.click());
  await act(async () =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
}
async function pickAction(scope: ParentNode, label: string) {
  const direct = button(scope, label);
  if (direct) {
    await act(async () => direct.click());
    return;
  }
  await act(async () =>
    button(scope, label === "New epic" ? "More creation options" : "More actions")!.click(),
  );
  const action = button(document.body.querySelector('[role="menu"]')!, label)!;
  expect(action, label).toBeTruthy();
  await act(async () => action.click());
}

const openProblem = (label?: string) => openTaskProblem(container, label);
/** The work composer has one primary action; choosing When names it. */
const chooseWhen = (label: "Now" | "Later") => {
  const radio = Array.from(
    document.querySelectorAll<HTMLElement>('[role="dialog"] [role="radio"]'),
  ).find((node) => node.textContent?.trim() === label);
  // Flushed at once, so a lookup inside an outer act sees the new primary action.
  if (radio && radio.getAttribute("aria-checked") !== "true") flushSync(() => radio.click());
};
const startNewTask = () => {
  chooseWhen("Now");
  const dialog = document.querySelector('form[aria-label="New task"]')!.closest('[role="dialog"]')!;
  return button(dialog, "Start")!;
};
const toDoButton = () => {
  chooseWhen("Later");
  return button(document.body, "Add to To do")!;
};

const openWorkspace = async (scope: ParentNode) => {
  const trigger = scope.querySelector<HTMLButtonElement>('button[aria-label^="Workspace "]')!;
  await act(async () => trigger.click());
  return document.querySelector('[role="dialog"][aria-label="Workspace"]')!;
};

/** Picks `option` in the select whose accessible name starts with `label`. */
async function chooseOption(scope: ParentNode, label: string, option: string) {
  await act(async () =>
    scope.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`)!.click(),
  );
  // Project rows carry a monogram and the folder path next to the name, so match on the name.
  const entries = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
  const chosen =
    entries.find((entry) => entry.textContent?.trim() === option) ??
    entries.find((entry) => entry.textContent?.includes(option));
  await act(async () => chosen!.click());
}

function taskSwitch(scope: ParentNode, label: string) {
  const control = button(scope, label)!;
  expect(control?.getAttribute("role"), label).toBe("switch");
  return control;
}

function textbox(scope: ParentNode, name: string) {
  return Array.from(scope.querySelectorAll("textarea")).find(
    (control) =>
      control.getAttribute("aria-label") === name ||
      Array.from(control.labels ?? []).some((label) => label.textContent?.trim() === name),
  )!;
}

async function reloadBoardInventory() {
  invalidateMachineSnapshot("machine-local");
  await act(async () => {
    window.dispatchEvent(new Event("bycoda:remote-machines"));
  });
}

async function promoteSession() {
  const open = button(document.body, "Open in Sessions");
  expect(open).toBeTruthy();
  await act(async () => open!.click());
}

/** Types into a controlled React field. */
function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}
const card = (title: string) =>
  container.querySelector<HTMLElement>(`article[aria-label="${title}"]`)!;
const panel = () => container.querySelector<HTMLElement>('[role="complementary"][aria-labelledby]');

beforeEach(() => {
  resetRetainedState();
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  invoke.mockReset();
  // Each test describes the same machine differently.
  invalidateMachineSnapshot();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("defers hidden board reads, resumes on focus and pauses interval requests while hidden", async () => {
  host([task({ title: "Visible board task", status: "todo" })]);
  await act(async () => focusManager.setFocused(false));
  await render();
  expect(invoke.mock.calls.filter(([command]) => command === "remote_machines")).toHaveLength(0);
  await act(async () => focusManager.setFocused(true));
  await act(async () => {});
  expect(card("Visible board task")).toBeTruthy();
  await act(async () => focusManager.setFocused(false));
  const calls = invoke.mock.calls.length;
  vi.useFakeTimers();
  try {
    await act(async () => vi.advanceTimersByTime(45_000));
    expect(invoke.mock.calls).toHaveLength(calls);
  } finally {
    vi.useRealTimers();
  }
});

it("clears stale board filters before applying a source link from another tool", async () => {
  host([
    task({ id: "mine", title: "My own task", status: "todo" }),
    task({
      id: "asked",
      title: "Asked by the assistant",
      status: "todo",
      origin: { kind: "room" },
    }),
  ]);
  await render();
  expect(card("My own task")).toBeTruthy();
  const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => type(search, "My own task"));
  await act(async () => openWorkBoardAt({ source: "assistant" }));
  await act(async () => {});
  expect(search.value).toBe("");
  expect(card("Asked by the assistant")).toBeTruthy();
  expect(card("My own task")).toBeFalsy();
  expect(button(container, "Filter")?.textContent).toContain("1");
});

it("opens exactly the epic another tool asks for, whatever the filters were", async () => {
  host(
    [
      task({ id: "epic-task", title: "Epic task", epicId: "launch", status: "todo" }),
      task({ id: "independent", title: "Independent task", status: "todo" }),
    ],
    ["tasks", "tasks.todo", "epics"],
    [epic({ status: "running" })],
  );
  await render();
  const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => type(search, "independent"));
  await act(async () =>
    openWorkBoardAt({ epic: { machineId: "machine-local", epicId: "launch" } }),
  );
  await act(async () => {});
  expect(search.value).toBe("");
  expect(card("Epic task")).toBeTruthy();
  expect(card("Independent task")).toBeFalsy();
});

it("clears the filters for a task another tool opens", async () => {
  host([task({ id: "made", title: "Made from chat", status: "todo" })], ["tasks", "tasks.todo"]);
  await render();
  const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => type(search, "something else"));
  await act(async () => openWorkBoardAt({ task: { machineId: "machine-local", taskId: "made" } }));
  await act(async () => {});
  expect(search.value).toBe("");
  expect(card("Made from chat")).toBeTruthy();
});

it("opens New epic in the work composer on Plan first, with its plan options", async () => {
  host([], ["tasks", "tasks.todo", "epics", "tasks.workspaces", WORK_COMPOSE_CAPABILITY]);
  await render();
  await pickAction(container, "New epic");
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain("New epic");
  const form = document.querySelector('[role="dialog"] form[aria-label="New plan"]')!;
  expect(form).toBeTruthy();
  expect(taskSwitch(form, "Review the plan before starting").getAttribute("aria-checked")).toBe(
    "false",
  );
  expect(form.querySelector('input[aria-label="Concurrent tasks in this epic"]')).toBeTruthy();
  // Only one project is available on this Host.
  expect(form.textContent).not.toContain("Other projects");
  expect(button(form.closest('[role="dialog"]')!, "Plan")).toBeTruthy();
  await act(async () => button(form.closest('[role="dialog"]')!, "Cancel")!.click());
  await act(async () => button(container, "New work")!.click());
  const task = document.querySelector('[role="dialog"] form[aria-label="New task"]')!;
  expect(task).toBeTruthy();
  expect(task.textContent).not.toContain("Other projects");
});

it("starts across all projects and creates in the explicitly selected project", async () => {
  host([
    task({ id: "a", title: "Project A work", status: "todo" }),
    task({ id: "b", projectId: "project-2", title: "Project B work", status: "todo" }),
  ]);
  const original = invoke.getMockImplementation()!;
  const saved: any[] = [];
  invoke.mockImplementation(async (command: string, args?: any) => {
    if (command === "remote_request" && args.method === "projects.list")
      return [
        { id: "project-1", cwd: "/work/project", name: "project" },
        { id: "project-2", cwd: "/work/other", name: "other" },
      ];
    if (command === "remote_request" && args.method === "tasks.save") {
      saved.push(args.params.task);
      return task(args.params.task);
    }
    return original(command, args);
  });
  await render(undefined, "backlog");
  const list = () => container.querySelector('[role="list"][aria-label="Tasks"]');
  expect(list()?.textContent).toContain("Project A work");
  expect(list()?.textContent).toContain("Project B work");
  await allProjects();
  expect(list()?.textContent).toContain("Project B work");
  await act(async () => button(container, "Filter")!.click());
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[aria-label^="Project:"]')!.click(),
  );
  const choice = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]')).find(
    (option) => option.textContent?.includes("other,"),
  )!;
  await act(async () => choice.click());
  expect(list()?.textContent).not.toContain("Project A work");
  expect(list()?.textContent).toContain("Project B work");
  await act(async () => button(container, "New work")!.click());
  const form = document.querySelector('form[aria-label="New task"]')!;
  await act(async () => type(form.querySelector('input[aria-label="Task title"]')!, "New B work"));
  await act(async () => toDoButton().click());
  expect(saved).toHaveLength(1);
  expect(saved[0].projectId).toBe("project-2");
});

it("opens the automation linked by a chat on its own host and project", async () => {
  host([], ["tasks", "tasks.todo", WORK_COMPOSE_CAPABILITY]);
  const onOpenAutomation = vi.fn();
  const automation = {
    id: "daily",
    machineId: "machine-local",
    environmentId: "env-local",
    projectId: "project-1",
    resetFilters: true as const,
  };
  await act(async () =>
    root.render(
      createElement(TasksView, {
        cwd: "/work/project",
        recents: [],
        onClose: vi.fn(),
        onOpenBackgroundSession: vi.fn(),
        onOpenAutomation,
      }),
    ),
  );
  await act(async () => openWorkBoardAt({ automation }));
  expect(onOpenAutomation).toHaveBeenCalledExactlyOnceWith(automation);
});

it("opens a repeat from the empty board and reveals the exact automation after scheduling", async () => {
  host([], ["tasks", "tasks.todo", WORK_COMPOSE_CAPABILITY]);
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation((command: string, args?: unknown) =>
    command.endsWith("_status") ? Promise.resolve({ connected: false }) : original(command, args),
  );
  const onOpenAutomation = vi.fn();
  await act(async () =>
    root.render(
      createElement(TasksView, {
        cwd: "/work/project",
        recents: [],
        onClose: vi.fn(),
        onOpenBackgroundSession: vi.fn(),
        onOpenAutomation,
      }),
    ),
  );
  await act(async () => button(container, "New automation")!.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(
    dialog.querySelector("[data-work-destination]")?.getAttribute("data-work-destination"),
  ).toBe("automation");
  await act(async () =>
    type(dialog.querySelector("textarea")!, "Check this project every morning"),
  );
  await act(async () => button(dialog, "Now")!.click());
  expect(
    dialog.querySelector("[data-work-destination]")?.getAttribute("data-work-destination"),
  ).toBe("task");
  await act(async () => button(dialog, "Repeat")!.click());
  await act(async () => button(dialog, "Schedule")!.click());
  expect(onOpenAutomation).toHaveBeenCalledExactlyOnceWith({
    id: expect.stringMatching(/^work-/),
    machineId: "machine-local",
    environmentId: "env-local",
    projectId: "project-1",
    resetFilters: true,
  });
});

it("starts a queued task explicitly on its own host", async () => {
  const requests = host([task({ status: "queued" })], ["tasks", "tasks.todo", "tasks.workspaces"]);
  await render();
  await act(async () => button(card("Ship the report"), "Start now")!.click());
  expect(requests).toContainEqual({ method: "tasks.start", params: { taskId: "main" } });
});

it("reorders queued cards with drag and drop and supports equivalent buttons", async () => {
  const requests = host(
    [
      task({ id: "one", title: "First shown", updatedAt: 11 }),
      task({ id: "hidden", title: "Hidden", updatedAt: 22 }),
      task({ id: "two", title: "Second shown", updatedAt: 33 }),
    ],
    ["tasks", "tasks.todo", "tasks.workspaces", "tasks.reorder-guard"],
  );
  await render();
  const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => type(search, "shown"));
  expect(card("Hidden")).toBeNull();
  await act(async () => button(card("Second shown"), "More actions")!.click());
  expect(button(document.body.querySelector('[role="menu"]')!, "Move earlier")).toBeTruthy();
  await act(async () =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  const transfer = { setData: vi.fn(), effectAllowed: "", dropEffect: "" };
  const dispatch = (target: HTMLElement, type: string) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: transfer });
    target.dispatchEvent(event);
  };
  await act(async () => dispatch(card("Second shown").parentElement!, "dragstart"));
  await act(async () => dispatch(column("queued"), "dragover"));
  await act(async () => dispatch(card("First shown").parentElement!, "drop"));
  expect(requests).toContainEqual({
    method: "tasks.reorder",
    params: { taskIds: ["two", "one"], expectedUpdatedAt: { two: 33, one: 11 } },
  });
  expect(transfer.setData).toHaveBeenCalledWith("application/x-bycoda-task", "machine-local:two");
});

it("creates and selects a delivery worktree without restarting the completed worker", async () => {
  const requests = host(
    [
      task({
        status: "review",
        branch: "mc/result",
        baseBranch: "main",
        mergeError: "uncommitted changes",
      }),
    ],
    ["tasks", "tasks.todo", "tasks.workspaces"],
  );
  await render();
  await pickAction(card("Ship the report"), "Choose delivery target");
  const dialog = document.querySelector('[role="dialog"]')!;
  await act(async () =>
    type(
      dialog.querySelector<HTMLInputElement>('input[placeholder="epic/settings"]')!,
      "epic/owner",
    ),
  );
  await act(async () => button(dialog, "Create a separate worktree")!.click());
  await act(async () => button(dialog, "Save delivery target")!.click());
  expect(requests).toContainEqual({
    method: "tasks.retarget",
    params: {
      taskId: "main",
      workspace: { checkoutCwd: "/work/new-integration", baseBranch: "epic/owner" },
      autoMerge: undefined,
    },
  });
  expect(requests.some((request) => request.method === "tasks.start")).toBe(false);
});

it("lists the epic's worker sessions and preserves their host bindings", async () => {
  const open = vi.fn();
  host(
    [task({ epicId: "launch", status: "running", sessionId: "worker" })],
    ["tasks", "tasks.todo", "epics"],
    [epic({ status: "running", taskIds: ["main"] })],
  );
  await render(open);
  await pickAction(card("Launch the beta"), "Task sessions");
  const dialog = document.querySelector('[role="dialog"]')!;
  await act(async () => button(dialog, "Open worker session")!.click());
  await promoteSession();
  expect(open).toHaveBeenCalledWith({
    machineId: "machine-local",
    cwd: "/work/project",
    projectId: "project-1",
    sessionId: "worker",
  });
});

it("follows project renames and restores the folder name in task context", async () => {
  host([task({ title: "Review report" })]);
  await render();
  const footer = () => card("Review report").querySelector(".task-card-footer")!.textContent;
  expect(footer()).toContain("project");
  act(() => saveTabGroupLabel("/work/project", "Weekly work"));
  expect(footer()).toContain("Weekly work");
  act(() => saveTabGroupLabel("/work/project", ""));
  expect(footer()).toContain("project");
  expect(footer()).not.toContain("Weekly work");
});

it("lays tasks out in six columns with the actions each status allows", async () => {
  host([
    task({ id: "t", status: "todo" }),
    task({ id: "a" }),
    task({
      id: "b",
      status: "running",
      startedAt: 1,
      stop: stopOf({ code: "input_required", message: "Answer needed." }),
    }),
    task({ id: "c", status: "review", completedAt: 2 }),
    task({ id: "d", status: "done", completedAt: 2 }),
    task({
      id: "e",
      status: "blocked",
      completedAt: 2,
      error: "Not signed in",
      stop: stopOf({ code: "run_failed", phase: "worker", message: "Not signed in" }),
    }),
  ]);
  await render();
  expect(
    Array.from(container.querySelectorAll("[data-task-column]"), (section) =>
      section.getAttribute("aria-label"),
    ),
  ).toEqual(["To do", "Queued", "Running", "Review", "Done", "Blocked"]);
  const actions = (status: string) =>
    Array.from(column(status).querySelectorAll("button"), buttonName);
  // A card offers its lead action; everything else, Delete last, is in the menu.
  expect(actions("todo")).toEqual(["Start", "More actions"]);
  expect(actions("queued")).toEqual(["More actions"]);
  expect(actions("running")).toEqual(["Needs input", "Stop"]);
  expect(actions("review")).toEqual(["Approve", "More actions"]);
  expect(actions("done")).toEqual(["Run again", "More actions"]);
  expect(actions("blocked")).toEqual(["Failed, Not signed in", "Retry", "More actions"]);
  await act(async () => button(column("blocked"), "More actions")!.click());
  expect(
    Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="menu"] button'),
      buttonName,
    ),
  ).toEqual(["Edit", "Move to To do", "Delete"]);
  await act(async () =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  expect(column("running").textContent).toContain("Needs input");
  // The reason is one clamped line on the card; the full text stays in the dialog.
  expect(column("blocked").textContent).toContain("Not signed in");
  await act(async () => statusLine(column("blocked")).click());
  expect(document.body.textContent).toContain("Not signed in");
  await act(async () => button(document.body.querySelector('[role="dialog"]')!, "Close")!.click());
  expect(column("queued").textContent).not.toContain("on this computer");
});

it("keeps the board's per-card lookups stable across a render that changes no task data", async () => {
  host([
    task({
      id: "e",
      status: "blocked",
      completedAt: 2,
      error: "Not signed in",
      stop: stopOf({ code: "run_failed", phase: "worker", message: "Not signed in" }),
    }),
  ]);
  await render();
  for (let settle = 0; settle < 5; settle++) await act(async () => {});
  const before = boardProps.at(-1)!;
  const renders = boardProps.length;
  // A parent render with new callbacks re-renders the view without changing any task data.
  await act(async () =>
    root.render(
      createElement(TasksView, {
        cwd: "/work/project",
        recents: [],
        onClose: vi.fn(),
        onOpenBackgroundSession: vi.fn(),
      }),
    ),
  );
  expect(boardProps.length).toBeGreaterThan(renders);
  const after = boardProps.at(-1)!;
  expect(after.tasks).toBe(before.tasks);
  expect(after.taskContext).toBe(before.taskContext);
  expect(after.planningLabel).toBe(before.planningLabel);
});

it("searches epic filters in the compact popover, marks active scope and resets without writes", async () => {
  const requests = host(
    [
      task({ id: "epic-task", title: "Epic task", epicId: "launch", status: "todo" }),
      task({ id: "independent", title: "Independent task", status: "todo" }),
    ],
    ["tasks", "tasks.todo", "epics"],
    [epic({ status: "running" })],
  );
  await render();
  const trigger = button(container, "Filter")!;
  const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => type(search, "task"));
  await act(async () => trigger.click());
  await act(async () =>
    document.querySelector<HTMLButtonElement>('button[aria-label^="Show epic:"]')!.click(),
  );
  const choice = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]')).find(
    (option) => option.dataset.value !== "all",
  )!;
  await act(async () => choice.click());
  expect(card("Epic task")).toBeTruthy();
  expect(card("Independent task")).toBeNull();
  expect(trigger.closest("[data-filter-active]")).toBeTruthy();
  await act(async () => button(container, "Reset filters")!.click());
  expect(card("Independent task")).toBeTruthy();
  expect(search.value).toBe("task");
  expect(trigger.closest("[data-filter-active]")).toBeNull();
  expect(requests.some(({ method }) => /\.(create|update|move|delete|approve)$/.test(method))).toBe(
    false,
  );
});

it("keeps an epic filter when the task tool is reopened without retaining its open menu", async () => {
  host(
    [
      task({ id: "epic-task", title: "Epic task", epicId: "launch", status: "todo" }),
      task({ id: "independent", title: "Independent task", status: "todo" }),
    ],
    ["tasks", "tasks.todo", "epics"],
    [epic({ status: "running" })],
  );
  await render();
  await act(async () => button(container, "Filter")!.click());
  await act(async () =>
    document.querySelector<HTMLButtonElement>('button[aria-label^="Show epic:"]')!.click(),
  );
  const choice = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]')).find(
    (option) => option.dataset.value !== "all",
  )!;
  await act(async () => choice.click());
  const scroller = column("todo").parentElement!.parentElement!;
  scroller.scrollLeft = 615;
  scroller.scrollTop = 120;
  scroller.dispatchEvent(new Event("scroll"));
  await act(async () => root.unmount());
  root = createRoot(container);
  await render();
  expect(card("Epic task")).toBeTruthy();
  expect(card("Independent task")).toBeNull();
  expect(button(container, "Filter")!.closest("[data-filter-active]")).toBeTruthy();
  expect(document.querySelector('[role="dialog"][aria-label="Filter"]')).toBeNull();
  const restoredScroller = column("todo").parentElement!.parentElement!;
  expect(restoredScroller.scrollLeft).toBe(615);
  expect(restoredScroller.scrollTop).toBe(120);
});

it("shows pending and unreachable task board states", async () => {
  host([]);
  const original = invoke.getMockImplementation()!;
  let resolveMachines!: (machines: unknown[]) => void;
  const pendingMachines = new Promise<unknown[]>((resolve) => {
    resolveMachines = resolve;
  });
  invoke.mockImplementation((command: string, args?: any) =>
    command === "remote_machines" ? pendingMachines : original(command, args),
  );
  await render();
  expect(container.querySelector('[data-remote-data-state="loading"]')).toBeTruthy();
  await act(async () => {
    resolveMachines([]);
    await Promise.resolve();
    await Promise.resolve();
  });
  await act(async () => {});
  expect(container.querySelector('[data-remote-data-state="empty"]')).toBeTruthy();
  expect(container.querySelectorAll("[data-task-column]")).toHaveLength(0);
  expect(container.querySelectorAll(".task-column-empty")).toHaveLength(0);
  // No machine can answer: that is unavailable, not an empty board waiting for a first task.
  const unavailable = container.querySelector('[data-kind="unavailable"]');
  expect(unavailable?.textContent).toContain("Tasks unavailable");
  expect(unavailable && button(unavailable, "Try again")).toBeTruthy();
  expect(container.textContent).not.toContain("No tasks yet");
  expect(button(container, "Select tasks")).toBeUndefined();
});

it("explains a genuinely empty board once, with the one New task action inside it and no admin controls", async () => {
  host([]);
  await render(vi.fn(), "backlog");
  const empty = container.querySelector('[data-kind="empty"]');
  expect(empty?.textContent).toContain("What should get done?");
  // The empty state carries the only New task action; the toolbar leaves it out.
  expect(empty && button(empty, "New work")).toBeTruthy();
  expect(button(container, "New automation")).toBeUndefined();
  expect(
    Array.from(container.querySelectorAll("button")).filter(
      (entry) => buttonName(entry) === "New work",
    ),
  ).toHaveLength(1);
  expect(empty?.querySelectorAll("button")).toHaveLength(2);
  expect(
    empty?.querySelectorAll('button[data-work-start] svg[aria-hidden="true"] use[href$="#guide"]'),
  ).toHaveLength(2);
  expect(empty?.textContent).not.toContain("Sprints");
  expect(empty?.textContent).not.toContain("Crews");
  expect(container.querySelector('ol[aria-label="How it works"]')).toBeNull();
  expect(button(container, "Select tasks")).toBeUndefined();
  expect(button(container, "Filter")).toBeUndefined();
  expect(container.querySelector('input[type="search"]')).toBeNull();
  expect(container.querySelector(".task-scope-summary")).toBeNull();
  expect(container.querySelector('[data-kind="unavailable"]')).toBeNull();
});

it("resets a search that hides every task instead of asking for a new one", async () => {
  host([task({ id: "a", title: "Ship the report", status: "todo" })]);
  await render(vi.fn(), "backlog");
  const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => type(search, "zzz-no-match"));
  const filtered = container.querySelector('[data-kind="filtered"]');
  expect(filtered?.textContent).toContain("No tasks match your search or filters.");
  expect(filtered && button(filtered, "New work")).toBeUndefined();
  await act(async () => button(filtered!, "Reset filters")!.click());
  expect(container.textContent).toContain("Ship the report");
  expect(container.querySelector('[data-kind="filtered"]')).toBeNull();
});

it("keeps last-known cards visible on a failed refresh and retries the network read", async () => {
  const requests = host([task({ id: "kept", status: "todo" })]);
  await render();
  expect(container.querySelector('[data-remote-data-state="ready"]')).toBeTruthy();
  expect(card("Ship the report")).toBeTruthy();

  const original = invoke.getMockImplementation()!;
  let offline = true;
  invoke.mockImplementation(async (command: string, args?: any) => {
    if (offline && command === "remote_request" && args?.method === "environment.describe")
      throw new Error("Host connection refused");
    return original(command, args);
  });
  await reloadBoardInventory();
  await act(async () => {});
  const problem = await openProblem();
  const technical = problem.querySelector("details")!;
  expect(technical.open).toBe(false);
  expect(technical.textContent).toContain("Host connection refused");
  expect(button(technical, "Copy")).toBeTruthy();
  expect(card("Ship the report")).toBeTruthy();

  const reads = requests.filter((entry) => entry.method === "tasks.list").length;
  offline = false;
  await act(async () => button(problem, "Retry")!.click());
  await act(async () => {});
  expect(requests.filter((entry) => entry.method === "tasks.list")).toHaveLength(reads + 1);
  expect(container.querySelector('[data-remote-data-state="ready"]')).toBeTruthy();
  expect(card("Ship the report")).toBeTruthy();
});

it.each(["environment.describe", "epics.list"])(
  "shows local tasks before a slow remote %s finishes",
  async (delayedMethod) => {
    host([task({ title: "Fast local task", status: "todo" })], ["tasks", "tasks.todo", "epics"]);
    const normal = invoke.getMockImplementation()!;
    let releaseRemote!: (value: unknown) => void;
    const delayed = new Promise<unknown>((resolve) => {
      releaseRemote = resolve;
    });
    const remote = {
      id: "machine-mac",
      name: "MacBook",
      endpoint: "http://mac:3774",
      environmentId: "env-mac",
    };
    const local = {
      id: "machine-local",
      name: LOCAL_SYNC_MACHINE_NAME,
      endpoint: "http://127.0.0.1:3774",
      environmentId: "env-local",
    };
    invoke.mockImplementation(async (command: string, args?: any) => {
      if (command === "remote_machines") return [remote, local];
      if (command === "remote_request" && args.machineId === remote.id) {
        if (args.method === delayedMethod) return delayed;
        if (args.method === "projects.list")
          return [{ id: "project-1", cwd: "/work/mac-project", name: "mac-project" }];
        if (args.method === "tasks.list") return [task({ title: "Remote task", status: "todo" })];
      }
      return normal(command, args);
    });
    await render();
    expect(card("Fast local task")).toBeTruthy();
    expect(
      invoke.mock.calls.some(
        ([command, args]) =>
          command === "remote_request" &&
          (args as any)?.machineId === remote.id &&
          ["tasks.list", "epics.list", "stewards.list", "settings.get"].includes(
            (args as any)?.method,
          ),
      ),
    ).toBe(delayedMethod === "epics.list");
    await allProjects();
    expect(container.querySelector('[data-remote-data-state="refreshing"]')).toBeTruthy();
    expect(container.querySelector('[data-remote-data-state="empty"]')).toBeNull();
    expect(invoke.mock.calls.filter(([command]) => command === "remote_machines")).toHaveLength(1);
    await act(async () => {
      releaseRemote(
        delayedMethod === "environment.describe"
          ? { capabilities: ["tasks", "tasks.todo", "epics"] }
          : [],
      );
    });
    await act(async () => {});
    expect(card("Remote task")).toBeTruthy();
    expect(container.querySelector('[data-remote-data-state="ready"]')).toBeTruthy();
  },
);

it("reuses a fresh reopened board and retains last-known cards when its connection drops", async () => {
  host([task({ title: "Previously read task", status: "todo" })]);
  await render();
  expect(container.querySelector('[data-remote-data-state="ready"]')).toBeTruthy();
  await act(async () => root.unmount());
  root = createRoot(container);
  const normal = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command: string, args?: any) => {
    if (command === "remote_request" && args.method === "environment.describe")
      throw new Error("Host connection refused");
    return normal(command, args);
  });
  const readsBefore = invoke.mock.calls.filter(
    ([command, args]) => command === "remote_request" && args.method === "tasks.list",
  ).length;
  await render();
  expect(
    invoke.mock.calls.filter(
      ([command, args]) => command === "remote_request" && args.method === "tasks.list",
    ),
  ).toHaveLength(readsBefore);
  expect(card("Previously read task")).toBeTruthy();
  await reloadBoardInventory();
  const problem = await openProblem();
  expect(problem.querySelector("details")?.textContent).toContain("Host connection refused");
  expect(container.querySelector('[data-remote-data-state="ready"]')).toBeNull();
  expect(container.querySelector('[data-remote-data-state="empty"]')).toBeNull();
});

it("removes the old host's cards and write targets while a reused machine identity probes", async () => {
  host([task({ title: "Old host task", status: "todo" })]);
  await render();
  expect(card("Old host task")).toBeTruthy();
  const normal = invoke.getMockImplementation()!;
  let releaseProbe!: (value: unknown) => void;
  const probe = new Promise<unknown>((resolve) => {
    releaseProbe = resolve;
  });
  invoke.mockImplementation(async (command: string, args?: any) => {
    if (command === "remote_machines")
      return [
        {
          id: "machine-local",
          name: "Replacement remote host",
          endpoint: "http://new-host:3774",
          environmentId: "env-new",
        },
      ];
    if (command === "remote_request" && args.method === "environment.describe") return probe;
    if (command === "remote_request" && args.method === "tasks.list") return [];
    return normal(command, args);
  });
  await reloadBoardInventory();
  await act(async () => {});
  expect(card("Old host task")).toBeNull();
  await act(async () => button(container, "New work")!.click());
  const form = document.querySelector('form[aria-label="New task"]')!;
  await act(async () =>
    type(form.querySelector<HTMLInputElement>('input[aria-label="Task title"]')!, "A new task"),
  );
  try {
    expect(isDisabled(toDoButton())).toBe(true);
    expect(isDisabled(startNewTask())).toBe(true);
  } finally {
    await act(async () => releaseProbe({ capabilities: ["tasks", "tasks.todo"] }));
  }
  await act(async () => {});
  expect(
    invoke.mock.calls.some(
      ([command, args]) =>
        command === "remote_request" &&
        args.method === "tasks.list" &&
        args.machineId === "machine-local",
    ),
  ).toBe(true);
  expect(card("Old host task")).toBeNull();
});

it("asks the task's machine to move it", async () => {
  const requests = host([task({ status: "review", completedAt: 2 })]);
  await render();
  await act(async () => button(column("review"), "Approve")!.click());
  expect(requests).toContainEqual({
    method: "tasks.move",
    params: { taskId: "main", to: "done" },
  });
});

it("shows a task being verified under Running", async () => {
  host([task({ status: "verifying", startedAt: 1, branch: "mc/abcd1234" })]);
  await render();
  expect(container.querySelectorAll("[data-task-column]")).toHaveLength(6);
  expect(column("running").textContent).toContain("Verifying");
  expect(column("running").textContent).not.toContain("mc/abcd1234");
  expect(Array.from(column("running").querySelectorAll("button"), buttonName)).toEqual([
    "Stop",
    "Review changes",
  ]);
  expect(button(column("running"), "Review changes")!.hasAttribute("data-action-inline")).toBe(
    true,
  );
  expect(document.querySelector('[role="menu"]')).toBeNull();
});

it("offers to merge a reviewed branch and shows what was checked", async () => {
  const requests = host([
    task({
      status: "review",
      completedAt: 2,
      branch: "mc/abcd1234",
      baseBranch: "main",
      diffStat: " report.md | 1 +\n 1 file changed, 1 insertion(+)",
      mergeError: "The project has uncommitted changes.",
      verification: {
        command: { exitCode: 0, output: "12 tests passed", timedOut: false },
        review: { verdict: "pass", note: "Covers the week.", sessionId: "s" },
      },
    }),
  ]);
  await render();
  const card = column("review");
  expect(button(card, "Approve")).toBeUndefined();
  expect(card.textContent).not.toContain("mc/abcd1234");
  expect(card.textContent).not.toContain("1 file changed");
  expect(card.textContent).toContain("Delivery is blocked");
  expect(statusLine(card).textContent).toContain("The project has uncommitted changes.");
  await act(async () => statusLine(card).click());
  const details = document.body.querySelector('[role="dialog"]')!;
  expect(details.textContent).toContain("Check command passed");
  expect(details.textContent).toContain("Reviewer passed, Covers the week.");
  expect(details.querySelector("details")!.open).toBe(false);
  expect(details.querySelector("details pre")!.textContent).toBe("12 tests passed");
  expect(details.textContent).toContain("The project has uncommitted changes.");
  await act(async () => button(details, "Close")!.click());
  expect(card.textContent).not.toContain("Implementation finished");
  expect(card.textContent).toContain("Delivery is blocked");
  await act(async () => button(card, "Review changes")!.click());
  expect(card.textContent).toContain("Update bycoda to review and approve this task's delivery.");
  expect(requests.some((request) => request.method === "tasks.move")).toBe(false);
});

it("keeps a failed delete open with the Host error and retries the same task", async () => {
  const requests = host([task({ status: "blocked" })]);
  const handle = invoke.getMockImplementation()!;
  let fail = true;
  invoke.mockImplementation(async (...args: unknown[]) => {
    if (args[0] === "remote_request" && (args[1] as any)?.method === "tasks.delete" && fail) {
      throw new Error("Other unfinished tasks depend on this task. Remove those tasks first.");
    }
    return handle(...args);
  });
  await render();
  await pickAction(column("blocked"), "Delete");
  const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]')!;
  await act(async () => button(dialog(), "Delete")!.click());
  expect(dialog()?.textContent).toContain("Other unfinished tasks depend on this task.");
  expect(column("blocked").textContent).toContain("Ship the report");
  fail = false;
  await act(async () => button(dialog(), "Delete")!.click());
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  expect(requests.some((request) => request.method === "tasks.delete")).toBe(true);
});

it("confirms before discarding the branch of an unmerged task", async () => {
  const requests = host([
    task({
      status: "blocked",
      completedAt: 2,
      error: "The check command failed (exit code 1).",
      stop: stopOf({
        code: "run_failed",
        phase: "check",
        message: "The check command failed (exit code 1).",
      }),
      branch: "mc/abcd1234",
      baseBranch: "main",
      verification: {
        command: { exitCode: 1, output: "1 failed", timedOut: false },
      },
    }),
  ]);
  await render();
  expect(statusLine(column("blocked")).textContent).toContain("Checks failed");
  await act(async () => statusLine(column("blocked")).click());
  expect(document.body.textContent).toContain("Check command failed (exit code 1)");
  await act(async () => button(document.body.querySelector('[role="dialog"]')!, "Close")!.click());
  await pickAction(column("blocked"), "Delete");
  const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(dialog().textContent).toContain(
    "Its work on mc/abcd1234 was never merged, and the branch will be discarded.",
  );
  await act(async () => button(dialog(), "Cancel")!.click());
  expect(requests.some((request) => request.method === "tasks.delete")).toBe(false);
  await pickAction(column("blocked"), "Delete");
  await act(async () => button(dialog(), "Delete")!.click());
  expect(requests).toContainEqual({
    method: "tasks.delete",
    params: { taskId: "main", expectedUpdatedAt: 1, discard: true },
  });
});

it("offers the branch, check and review options on a new task", async () => {
  host([]);
  await render();
  await act(async () => button(container, "New work")!.click());
  const form = document.querySelector('form[aria-label="New task"]')!;
  const workspace = await openWorkspace(form);
  expect(workspace.querySelector('button[aria-label="Execution mode: Automatic"]')).toBeTruthy();
  await escape();
  expect(form.querySelector("details")?.open).toBe(false);
  await openAgentSettings(form);
  const review = taskSwitch(form, "Review with a second agent");
  expect(review.getAttribute("aria-checked")).toBe("false");
  expect(taskSwitch(form, "Keep fixing until done").getAttribute("aria-checked")).toBe("true");
  expect(
    form
      .querySelector(
        '[role="radiogroup"][aria-label="Helpers"] [role="radio"][aria-label="Use settings"]',
      )
      ?.getAttribute("aria-checked"),
  ).toBe("true");
  expect(form.querySelector<HTMLInputElement>('input[aria-label="Check command"]')!.value).toBe("");
  await act(async () => review.click());
  const instructions = textbox(form, "Reviewer instructions");
  expect(instructions.closest("[data-workflow-prompt]")).toBeTruthy();
  expect(instructions.disabled).toBe(true);
  expect(button(form, "Same as worker")).toBeTruthy();
});

it("keeps the helper choice when saving and reopening a task", async () => {
  const tasks = [task({ status: "todo" })];
  host(tasks);
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command: string, args?: any) => {
    if (command === "remote_request" && args.method === "tasks.save") {
      // A save replaces the saved choice: an omitted helper choice means Use settings.
      delete tasks[0].helpers;
      Object.assign(tasks[0], args.params.task);
      return tasks[0];
    }
    return original(command, args);
  });
  await render();
  for (const enabled of [false, true]) {
    await pickAction(card("Ship the report"), "Edit");
    const form = document.querySelector('form[aria-label="Edit task"]')!;
    await openAgentSettings(form);
    const helpersGroup = form.querySelector('[role="radiogroup"][aria-label="Helpers"]')!;
    const current = helpersGroup.querySelector<HTMLButtonElement>(
      `[role="radio"][aria-label="${enabled ? "Off" : "Use settings"}"]`,
    )!;
    const next = helpersGroup.querySelector<HTMLButtonElement>(
      `[role="radio"][aria-label="${enabled ? "Use settings" : "Off"}"]`,
    )!;
    expect(current.getAttribute("aria-checked")).toBe("true");
    await act(async () => next.click());
    await act(async () => button(document.body, "Save")!.click());
    expect(tasks[0].helpers).toEqual(enabled ? undefined : { mode: "off" });
  }
  await pickAction(card("Ship the report"), "Edit");
  const reopened = document.querySelector('form[aria-label="Edit task"]')!;
  await openAgentSettings(reopened);
  expect(
    reopened
      .querySelector(
        '[role="radiogroup"][aria-label="Helpers"] [role="radio"][aria-label="Use settings"]',
      )
      ?.getAttribute("aria-checked"),
  ).toBe("true");
});

it("shows one Working branch and worktree heading and keeps the machine limit out of the task", async () => {
  host([], LIMIT_CAPABILITIES, [], [], LIMITS);
  await render();
  await act(async () => button(container, "New work")!.click());
  const form = document.querySelector('form[aria-label="New task"]')!;
  const workspace = await openWorkspace(form);
  const visible = Array.from(workspace.querySelectorAll("legend")).filter(
    (node) =>
      node.textContent?.trim() === "Working branch and worktree" &&
      !node.classList.contains("sr-only"),
  );
  // The popover supplies the visible title; the field group keeps its accessible name.
  expect(visible).toHaveLength(0);
  expect(workspace.querySelector("legend")?.textContent).toBe("Working branch and worktree");
  await escape();
  // Daily agent time belongs to the board notice and Models settings.
  expect(form.querySelector(".task-form-limit")).toBeNull();
  expect(form.textContent).not.toContain("Computer task limit");
  // The advanced options stay closed until asked for.
  expect(form.querySelector("details")?.open).toBe(false);
  expect(isDisabled(startNewTask())).toBe(true);
});

it.each(["local", "remote"])(
  "defaults a task in global scope to this computer and routes an explicit %s choice",
  async (destination) => {
    host([]);
    const original = invoke.getMockImplementation()!;
    const remoteCwd = "remote://env-mac/work/mac-project";
    const saves: Array<{ machineId: string; task: any }> = [];
    invoke.mockImplementation(async (command: string, args?: any) => {
      if (command === "remote_machines")
        return [
          {
            id: "machine-mac",
            name: "MacBook",
            endpoint: "http://mac:3774",
            environmentId: "env-mac",
          },
          {
            id: "machine-local",
            name: LOCAL_SYNC_MACHINE_NAME,
            endpoint: "http://127.0.0.1:3774",
            environmentId: "env-local",
          },
        ];
      if (command === "remote_request" && args.method === "projects.list")
        return [
          {
            id: args.machineId === "machine-mac" ? "mac-project" : "project-1",
            cwd: args.machineId === "machine-mac" ? "/work/mac-project" : "/work/project",
            name: "project",
          },
        ];
      if (command === "remote_request" && args.method === "tasks.save") {
        saves.push({ machineId: args.machineId, task: args.params.task });
        return task(args.params.task);
      }
      return original(command, args);
    });
    await act(async () =>
      root.render(
        createElement(TasksView, {
          cwd: remoteCwd,
          recents:
            destination === "remote"
              ? [{ path: "/work/project", openedAt: 1 }]
              : [
                  { path: remoteCwd, openedAt: 2 },
                  { path: "/work/project", openedAt: 1 },
                ],
          onClose: vi.fn(),
          onOpenBackgroundSession: vi.fn(),
        }),
      ),
    );
    await act(async () => {});
    await allProjects();
    await act(async () => button(container, "New work")!.click());
    const form = document.querySelector('form[aria-label="New task"]')!;
    expect(form.querySelector('[aria-label="Computer: This computer"]')).toBeTruthy();
    expect(form.textContent).not.toContain("Runs on this computer");
    if (destination === "remote") {
      await act(async () =>
        form.querySelector<HTMLButtonElement>('[aria-label="Computer: This computer"]')!.click(),
      );
      await act(async () =>
        Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]'))
          .find((entry) => entry.textContent?.trim() === "MacBook")!
          .click(),
      );
      expect(isDisabled(startNewTask())).toBe(true);
      await act(async () =>
        form.querySelector<HTMLButtonElement>('[aria-label="Project: Choose project"]')!.click(),
      );
      const projectOptions = Array.from(document.querySelectorAll('[role="option"]'));
      expect(projectOptions).toHaveLength(1);
      expect(projectOptions[0]!.textContent).toContain("mac-project");
      await act(async () => document.querySelector<HTMLButtonElement>('[role="option"]')!.click());
      expect(form.textContent).not.toContain("Runs on MacBook");
    }
    await act(async () => {
      type(form.querySelector('input[aria-label="Task title"]')!, "Run here");
      type(form.querySelector("textarea")!, "Do this on the selected computer");
    });
    await act(async () => startNewTask().click());
    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({
      machineId: destination === "remote" ? "machine-mac" : "machine-local",
      task: { projectId: destination === "remote" ? "mac-project" : "project-1", status: "queued" },
    });
  },
);

it("does not silently use a remote host in global scope when this computer is unavailable", async () => {
  const requests = host([task({ title: "Remote task", status: "todo" })]);
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command: string, args?: any) => {
    if (command === "remote_machines")
      return [
        {
          id: "machine-mac",
          name: "MacBook",
          endpoint: "http://mac:3774",
          environmentId: "env-mac",
        },
      ];
    return original(command, args);
  });
  await act(async () =>
    root.render(
      createElement(TasksView, {
        cwd: "remote://env-mac/work/project",
        recents: [{ path: "remote://env-mac/work/project", openedAt: 1 }],
        onClose: vi.fn(),
        onOpenBackgroundSession: vi.fn(),
      }),
    ),
  );
  await act(async () => {});
  await allProjects();
  await act(async () => button(container, "New work")!.click());
  const form = document.querySelector('form[aria-label="New task"]')!;
  await act(async () => type(textbox(form, "Description"), "Keep this work local"));
  expect(form.textContent).not.toContain("Runs on MacBook");
  expect(isDisabled(startNewTask())).toBe(true);
  expect(isDisabled(toDoButton())).toBe(true);
  await act(async () => startNewTask().click());
  expect(requests.some(({ method }) => method === "tasks.save" || method === "tasks.start")).toBe(
    false,
  );
});

it.each(["local", "remote"])(
  "pins an epic to an explicit %s machine from a remote workspace",
  async (destination) => {
    host([], ["tasks", "tasks.todo", "epics", WORK_COMPOSE_CAPABILITY]);
    const original = invoke.getMockImplementation()!;
    const creates: Array<{ machineId: string; draft: any }> = [];
    invoke.mockImplementation(async (command: string, args?: any) => {
      if (command === "remote_machines")
        return [
          {
            id: "machine-mac",
            name: "MacBook",
            endpoint: "http://mac:3774",
            environmentId: "env-mac",
          },
          {
            id: "machine-local",
            name: LOCAL_SYNC_MACHINE_NAME,
            endpoint: "http://127.0.0.1:3774",
            environmentId: "env-local",
          },
        ];
      if (command === "remote_request" && args.method === "projects.list")
        return [
          {
            id: args.machineId === "machine-mac" ? "mac-project" : "project-1",
            cwd: args.machineId === "machine-mac" ? "/work/mac-project" : "/work/project",
            name: "project",
          },
        ];
      if (command === "remote_request" && args.method === "work.compose") {
        creates.push({ machineId: args.machineId, draft: args.params.draft });
        return { kind: "goal", id: "created-epic" };
      }
      return original(command, args);
    });
    await act(async () =>
      root.render(
        createElement(TasksView, {
          cwd: "remote://env-mac/work/mac-project",
          recents: [{ path: "/work/project", openedAt: 1 }],
          onClose: vi.fn(),
          onOpenBackgroundSession: vi.fn(),
        }),
      ),
    );
    await act(async () => {});
    await allProjects();
    await pickAction(container, "New epic");
    const form = document.querySelector('form[aria-label="New plan"]')!;
    expect(form.querySelector('[aria-label="Computer: This computer"]')).toBeTruthy();
    if (destination === "remote") {
      await chooseOption(form, "Computer: This computer", "MacBook");
      const project = form.querySelector<HTMLButtonElement>('button[aria-label^="Project:"]')!;
      if (!project.getAttribute("aria-label")!.includes("mac-project"))
        await chooseOption(form, "Project:", "mac-project");
    }
    await act(async () => {
      type(form.querySelector('input[aria-label="Title"]')!, "Complete here");
      type(textbox(form, "Description"), "Work on the selected machine until finished");
    });
    await act(async () => button(document.body, "Plan")!.click());
    expect(creates).toEqual([
      {
        machineId: destination === "remote" ? "machine-mac" : "machine-local",
        draft: expect.objectContaining({
          shape: "plan",
          projectIds: [destination === "remote" ? "mac-project" : "project-1"],
          continueUntilDone: true,
          plan: expect.objectContaining({ finalReview: true }),
        }),
      },
    ]);
  },
);

it("refuses to silently ignore continuous execution on an older host", async () => {
  const requests = host([]);
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command: string, args?: any) => {
    if (command === "remote_request" && args.method === "environment.describe")
      return { capabilities: ["tasks", "tasks.todo"] };
    return original(command, args);
  });
  await render();
  await act(async () => button(container, "New work")!.click());
  const form = document.querySelector('form[aria-label="New task"]')!;
  await act(async () => {
    type(form.querySelector('input[aria-label="Task title"]')!, "Keep going");
    type(form.querySelector("textarea")!, "Finish the work");
  });
  await act(async () => startNewTask().click());
  expect(document.body.textContent).toContain(
    "Update bycoda on this computer to continue tasks until complete.",
  );
  expect(requests.some((entry) => entry.method === "tasks.save")).toBe(false);
  expect(requests.some((entry) => entry.method === "projects.open")).toBe(false);
});

it("does not label a continuous runtime failure as an exhausted correction budget", async () => {
  host([
    task({
      status: "blocked",
      continueUntilDone: true,
      repairAttempts: 5,
      error: "Provider disconnected",
      stop: stopOf({
        code: "run_failed",
        phase: "worker",
        message: "Provider disconnected",
        nextAction: "provide_input",
      }),
    }),
  ]);
  await render();
  expect(statusLine(column("blocked")).textContent).toContain(
    "Waiting for your instructions, Provider disconnected",
  );
  await act(async () => statusLine(column("blocked")).click());
  expect(document.body.textContent).toContain("Provider disconnected");
  expect(column("blocked").textContent).not.toContain("attempt limit reached");
  expect(button(column("blocked"), "Retry")).toBeUndefined();
  expect(button(column("blocked"), "Update instructions")).toBeTruthy();
});

it("says so when the project's machine cannot take a task", async () => {
  const requests = host([], []);
  await render();
  const problem = await openProblem();
  expect(problem.textContent).toContain("bycoda Host on This computer needs an update.");
  expect(button(problem, "Manage connections")).toBeTruthy();
  expect(button(container, "New work")).toBeUndefined();
  expect(requests.some(({ method }) => method === "tasks.save" || method === "tasks.start")).toBe(
    false,
  );
});

it("suspends retained automatic delivery until the owner reviews changes again", async () => {
  const requests = host(
    [task({ status: "review", branch: "mc/pending", baseBranch: "main", deliveryRequested: true })],
    ["tasks", "tasks.todo", "tasks.workspaces"],
  );
  await render();
  expect(column("review").textContent).toContain(
    "Automatic merge is suspended. Review changes to renew approval.",
  );
  expect(column("review").textContent).not.toContain("Waiting for your merge approval");

  await act(async () => button(column("review"), "More actions")!.click());
  const pause = button(document.body.querySelector('[role="menu"]')!, "Pause automatic merge");
  expect(pause).toBeTruthy();
  await act(async () => pause!.click());
  expect(requests).toContainEqual({
    method: "tasks.retarget",
    params: { taskId: "main", workspace: undefined, autoMerge: false },
  });
  await act(async () => button(column("review"), "More actions")!.click());
  expect(
    button(document.body.querySelector('[role="menu"]')!, "Pause automatic merge"),
  ).toBeUndefined();
});

it("edits an existing epic on its own host without replanning", async () => {
  const requests = host(
    [],
    ["tasks", "epics", "epics.settings"],
    [epic({ status: "running", isolate: true, autoMerge: true })],
  );
  await render();
  await pickAction(card("Launch the beta"), "Edit");
  const form = document.querySelector<HTMLFormElement>('form[aria-label="Edit epic settings"]')!;
  // The delivery caveat sits behind the epic-settings info popover, not in the form body.
  expect(form.textContent).not.toContain("Delivery requires approval");
  await act(async () =>
    form.querySelector<HTMLElement>('button[aria-label="About epic settings"]')!.click(),
  );
  expect(document.body.textContent).toContain(
    "Delivery requires approval of the reviewed source and target.",
  );
  await escape();
  // Only what epics.update changes is offered; the plan's own words stay as they were.
  expect(form.querySelector("textarea")).toBeNull();
  expect(form.textContent).not.toContain("Review each task with a second agent");
  await openAgentSettings(form);
  expect(form.querySelector('input[aria-label="Concurrent tasks in this epic"]')).toBeTruthy();
  expect(form.textContent).not.toContain("Check command");
  await chooseOption(form, "Time limit", "30 minutes");
  await act(async () => button(document.body, "Save")!.click());
  expect(requests).toContainEqual({
    method: "epics.update",
    params: {
      epicId: "launch",
      expectedUpdatedAt: 1,
      settings: {
        autoMerge: true,
        continueUntilDone: false,
        maxRunningTasks: 0,
        maxRunMinutes: 30,
      },
    },
  });
  expect(
    requests.some(
      (request) => request.method === "epics.create" || request.method === "epics.replan",
    ),
  ).toBe(false);
  expect(document.querySelector('form[aria-label="Edit epic settings"]')).toBeNull();
});

it("keeps epic settings and reports a failed save inline", async () => {
  host(
    [],
    ["tasks", "epics", "epics.settings"],
    [epic({ status: "running", isolate: true, autoMerge: true })],
  );
  const originalInvoke = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command, args: any) => {
    if (command === "remote_request" && args?.method === "epics.update")
      throw new Error("This epic changed. Close and reopen settings before saving.");
    return originalInvoke(command, args);
  });
  await render();
  await pickAction(card("Launch the beta"), "Edit");
  const form = document.querySelector<HTMLFormElement>('form[aria-label="Edit epic settings"]')!;
  await openAgentSettings(form);
  await chooseOption(form, "Time limit", "30 minutes");
  await act(async () => button(document.body, "Save")!.click());
  const dialog = form.closest('[role="dialog"]')!;
  expect(dialog.querySelector('[role="alert"]')?.textContent).toContain(
    "Close and reopen settings",
  );
  expect(form.querySelector('button[aria-label^="Time limit"]')?.textContent).toContain(
    "30 minutes",
  );
  expect(isDisabled(button(document.body, "Save")!)).toBe(false);
});

it("disables epic settings on hosts without the update capability", async () => {
  host([], ["tasks", "epics"], [epic({ status: "running" })]);
  await render();
  await act(async () => button(card("Launch the beta"), "More actions")!.click());
  const menu = document.body.querySelector('[role="menu"]')!;
  expect(isDisabled(button(menu, "Edit")!)).toBe(true);
  expect(menu.textContent).toContain(
    "Update bycoda on the selected computer to edit epic settings.",
  );
});

it("reveals an explicitly requested epic without issuing an approval", async () => {
  const requests = host(
    [],
    ["tasks", "epics"],
    [
      epic({ status: "awaiting-approval", plan: { tasks: [] } }),
      epic({ id: "other", title: "Other epic" }),
    ],
  );
  await act(async () =>
    root.render(
      createElement(TasksView, {
        cwd: "/work/project",
        recents: [],
        onClose: vi.fn(),
        onOpenBackgroundSession: vi.fn(),
        epicReveal: { machineId: "machine-local", epicId: "launch", token: 1 },
      }),
    ),
  );
  await vi.waitFor(() => {
    const epics = [...container.querySelectorAll(".epic-row")].map((row) => row.textContent);
    expect(epics.join(" ")).toContain("Launch the beta");
    expect(epics.join(" ")).not.toContain("Other epic");
  });
  expect(requests.some((value) => value.method === "epics.approve")).toBe(false);
});

it("clears prior search and board filters when epicReveal opens an epic", async () => {
  host(
    [task({ id: "t-blocked", title: "Blocked task", status: "blocked" })],
    ["tasks", "epics"],
    [
      epic({ id: "launch", title: "Launch the beta", status: "running" }),
      epic({ id: "other", title: "Other epic", status: "running" }),
    ],
  );
  await act(async () =>
    root.render(
      createElement(TasksView, {
        cwd: "/work/project",
        recents: [],
        onClose: vi.fn(),
        onOpenBackgroundSession: vi.fn(),
      }),
    ),
  );
  await vi.waitFor(() => expect(container.querySelector('input[type="search"]')).not.toBeNull());
  await chooseOption(container, "Status:", "Blocked (1)");
  const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => type(search, "zzz-hides-epic"));
  expect(container.querySelector(".epic-row")).toBeNull();

  await act(async () =>
    root.render(
      createElement(TasksView, {
        cwd: "/work/project",
        recents: [],
        onClose: vi.fn(),
        onOpenBackgroundSession: vi.fn(),
        epicReveal: { machineId: "machine-local", epicId: "launch", token: 1 },
      }),
    ),
  );
  await vi.waitFor(() => {
    const epics = [...container.querySelectorAll(".epic-row")].map((row) => row.textContent);
    expect(epics.join(" ")).toContain("Launch the beta");
    expect(epics.join(" ")).not.toContain("Other epic");
  });
  expect(container.querySelector<HTMLInputElement>('input[type="search"]')?.value).toBe("");
});

it("shows a plan waiting for approval and asks the epic's machine to approve it", async () => {
  const requests = host(
    [],
    ["tasks", "epics"],
    [
      epic({
        status: "awaiting-approval",
        plan: {
          tasks: [
            {
              key: "api",
              project: "/work/project",
              projectId: "project-1",
              title: "Add the endpoint",
              prompt: "Add it",
              dependsOn: [],
            },
            {
              key: "ui",
              project: "/work/project",
              projectId: "project-1",
              title: "Call the endpoint",
              prompt: "Call it",
              dependsOn: ["api"],
            },
          ],
        },
      }),
    ],
  );
  await render();
  await chooseOption(container, "Status:", "Needs you (1)");
  expect(button(container, "Status: Needs you (1)")).toBeTruthy();
  await chooseOption(container, "Status:", "All statuses");
  // On the board the epic is a card in the column of its state: a plan to approve needs you.
  const card = column("review").querySelector<HTMLElement>(
    'article[aria-label="Launch the beta"]',
  )!;
  expect(card.textContent).toContain("Awaiting plan approval");
  expect(card.querySelector('[aria-label="Plan"]')!.textContent).toContain(
    "Call the endpointin projectAfterAdd the endpoint",
  );
  // The project list keeps an inert measuring copy of its "+N" button.
  expect(
    Array.from(card.querySelectorAll("button"))
      .filter((control) => !control.closest("[inert]"))
      .map(buttonName),
  ).toEqual(expect.arrayContaining(["More actions", "Approve", "Replan"]));
  await act(async () => button(card, "More actions")!.click());
  expect(button(document.body.querySelector('[role="menu"]')!, "Cancel")).toBeTruthy();
  expect(button(document.body.querySelector('[role="menu"]')!, "Delete")).toBeTruthy();
  await act(async () =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  await act(async () => button(card, "Replan")!.click());
  const feedback = card.querySelector<HTMLTextAreaElement>('textarea[aria-label="Plan feedback"]')!;
  expect(feedback).toBeTruthy();
  await act(async () => button(card, "Approve")!.click());
  expect(requests).toContainEqual({
    method: "epics.approve",
    params: { epicId: "launch" },
  });
  // An approved epic moves to the column of its new state.
  expect(
    column("running")
      .querySelector('article[aria-label="Launch the beta"]')
      ?.getAttribute("data-epic-status"),
  ).toBe("running");
});

it("keeps epic and dependency details reachable from a compact task card", async () => {
  host(
    [
      task({
        id: "a",
        title: "Add the endpoint",
        status: "review",
        epicId: "launch",
        completedAt: 2,
      }),
      task({ id: "b", title: "Call the endpoint", epicId: "launch", dependsOn: ["a"] }),
      task({ id: "c", title: "Unrelated" }),
    ],
    ["tasks", "epics"],
    [epic({ status: "running", taskIds: ["a", "b"] })],
  );
  await render();
  const card = container.querySelector<HTMLElement>('article[aria-label="Launch the beta"]')!;
  expect(card.textContent).toContain("0/2 done");
  // The epic's tasks are not rows of the board; they open from the epic card.
  expect(column("queued").querySelector('article[aria-label="Call the endpoint"]')).toBeNull();
  expect(column("queued").querySelector('article[aria-label="Unrelated"]')).not.toBeNull();
  await act(async () =>
    card.querySelector<HTMLElement>('button[aria-label="Call the endpoint"]')!.click(),
  );
  expect(panel()!.textContent).toContain("Launch the beta");
  expect(panel()!.textContent).toContain("Add the endpoint");
});

it("defaults a new epic to direct work with final acceptance on and plan/task review off", async () => {
  host([], ["tasks", "epics", WORK_COMPOSE_CAPABILITY]);
  await render();
  await pickAction(container, "New epic");
  const form = document.querySelector('form[aria-label="New plan"]')!;
  await openAgentSettings(form);
  for (const [label, checked] of [
    ["Keep fixing until done", "true"],
    ["Review the plan before starting", "false"],
    ["Review each task with a second agent", "false"],
    ["Verify the integrated result before completing this epic", "true"],
  ] as const) {
    expect(taskSwitch(form, label).getAttribute("aria-checked"), label).toBe(checked);
  }
  expect(form.querySelector('button[aria-label^="Project:"]')?.textContent).toContain("project");
  // A plan needs the request before it can be planned.
  expect(isDisabled(button(document.body, "Plan")!)).toBe(true);
});

it("applies a workflow to the typed task objective and submits its total budget", async () => {
  const requests = host([], ["tasks", "tasks.todo", "tasks.run-budget"]);
  await render();
  await act(async () => button(container, "New work")!.click());
  const form = document.querySelector('form[aria-label="New task"]')!;
  await act(async () => {
    type(form.querySelector('input[aria-label="Task title"]')!, "Repair card checkout");
    type(
      form.querySelector('textarea[aria-label="Description"]')!,
      "Fix card checkout while preserving the entered card draft",
    );
  });
  const dialog = form.closest('[role="dialog"]')!;
  await act(async () => button(dialog, "Template")!.click());
  await act(async () => button(document.querySelector('[role="menu"]')!, "Bug fix")!.click());
  await openAgentSettings(form);
  const agentMinutes = form.querySelector<HTMLInputElement>('input[aria-label="Agent minutes"]')!;
  // Happy DOM checks fractional steps with raw remainder. 12.8 is exactly 128 steps.
  await act(async () => type(agentMinutes, "12.8"));
  expect(requests.some((request) => request.method === "tasks.save")).toBe(false);
  await act(async () => startNewTask().click());
  const save = requests.find((request) => request.method === "tasks.save");
  expect(save).toBeDefined();
  const saved = (save!.params as any).task;
  expect(readTaskInstructions(saved.prompt)?.objective).toBe(
    "Fix card checkout while preserving the entered card draft",
  );
  expect(readTaskInstructions(saved.prompt)?.acceptance).toContain(
    "The reported behavior is corrected without breaking existing behavior",
  );
  expect(saved).toMatchObject({
    workflowId: "preset-bug-fix",
    workflowVersion: 1,
    review: true,
    budget: { maxAgentMinutes: 12.8 },
    status: "queued",
  });
  expect(saved).not.toHaveProperty("autoMerge");
});

it("discards a preparation display when its resource requirements change", async () => {
  const requests = host([], ["tasks", "tasks.todo", "tasks.preflight"]);
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command: string, args?: any) => {
    if (command === "remote_request" && args.method === "tasks.preflight")
      return {
        checkedAt: Date.now(),
        state: "ready",
        items: [{ key: "host", label: "Host", state: "ready", required: true }],
      };
    return original(command, args);
  });
  await render();
  await act(async () => button(container, "New work")!.click());
  const form = document.querySelector('form[aria-label="New task"]')!;
  await act(async () =>
    type(form.querySelector('textarea[aria-label="Description"]')!, "Inspect the source material"),
  );
  // No workflow is picked and nothing is required yet: no preparation state.
  expect(form.textContent).not.toContain("Preparation not verified");
  await openAgentSettings(form);
  const visibleText = () => {
    const copy = form.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('[aria-hidden="true"]').forEach((node) => node.remove());
    return copy.textContent;
  };
  await act(async () => button(form, "Add resource")!.click());
  const reference = form.querySelector<HTMLInputElement>('input[aria-label="Resource reference"]')!;
  await act(async () => type(reference, "README.md"));
  const preparationReads = () =>
    invoke.mock.calls.filter(
      ([command, args]) => command === "remote_request" && args?.method === "tasks.preflight",
    );
  await act(async () => {
    await vi.waitFor(() => expect(preparationReads()).toHaveLength(1));
  });
  expect(preparationReads()[0][1]).toMatchObject({
    machineId: "machine-local",
    params: {
      task: { preflightRequirements: [{ kind: "source", id: "README.md", required: true }] },
    },
  });
  expect(visibleText()).toContain("Ready");
  expect(visibleText()).not.toContain("Preparation not verified");
  await act(async () => button(form, "Add resource")!.click());
  expect(visibleText()).not.toContain("Ready");
  expect(visibleText()).toContain("Check the resource references.");
  expect(isDisabled(startNewTask())).toBe(true);
  expect(requests.some((request) => request.method === "tasks.save")).toBe(false);
});

it("disables New epic on an older Host without work.compose.v1, and creates nothing there", async () => {
  const requests = host([], ["tasks", "epics"]);
  await render();
  const newEpic = button(container, "New epic")!;
  expect(isDisabled(newEpic)).toBe(true);
  await act(async () => newEpic.click());
  expect(document.querySelector('form[aria-label="New plan"]')).toBeNull();
  expect(
    requests.some((request) =>
      ["epics.create", "work.compose", "tasks.save", "projects.open"].includes(request.method),
    ),
  ).toBe(false);
});

const edit = (scope: ParentNode) =>
  scope.querySelector<HTMLButtonElement>('button[aria-label="Edit title and description"]')!;
const escape = () =>
  act(async () =>
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    ),
  );

it("adds a to-do item with a title and description, or adds and starts it", async () => {
  const requests = host([]);
  await render();
  const open = async (title?: string) => {
    await act(async () => button(container, "New work")!.click());
    const form = document.querySelector('form[aria-label="New task"]')!;
    if (title)
      await act(async () =>
        type(form.querySelector<HTMLInputElement>('input[aria-label="Task title"]')!, title),
      );
    return form;
  };
  const describe = (form: Element, text: string) =>
    act(async () =>
      type(form.querySelector<HTMLTextAreaElement>('textarea[aria-label="Description"]')!, text),
    );
  const saves = () => requests.filter((request) => request.method === "tasks.save");

  let form = await open("Call the bank");
  // Without a description it can be a to-do item but not start.
  expect(isDisabled(toDoButton())).toBe(false);
  expect(isDisabled(startNewTask())).toBe(true);
  await describe(form, "About the card");
  await act(async () => toDoButton().click());
  expect((saves()[0].params as any).task).toMatchObject({
    title: "Call the bank",
    prompt: "About the card",
    status: "todo",
  });

  form = await open();
  await describe(form, "# Call the bank\nConfirm the daily limit");
  expect(form.querySelector<HTMLInputElement>('input[aria-label="Task title"]')!.value).toBe("");
  await act(async () => startNewTask().click());
  expect((saves()[1].params as any).task).toMatchObject({
    title: "Call the bank",
    prompt: "# Call the bank\nConfirm the daily limit",
    status: "queued",
  });
});

it("asks for instructions only after the independent takeover failed", async () => {
  const requests = host(
    [
      task({
        status: "blocked",
        sessionId: "worker-session",
        blockedTakeover: {
          at: 1,
          blocker: "Acceptance missing",
          previousSessionId: "original-worker",
        },
        stop: stopOf({
          code: "repair_exhausted",
          phase: "repair",
          repair: "external",
          message: "Provide an Android device and test TalkBack reset.",
        }),
        verification: {
          review: {
            verdict: "fail",
            note: "Acceptance missing",
            sessionId: "review-session",
          },
        },
        attemptHistory: [
          {
            attempt: 1,
            at: 2,
            workerSessionId: "worker-session",
            reviewerSessionId: "review-session",
            workerSummary: "Fixed reset and ran unit checks.",
            verdict: "fail",
            note: "Acceptance missing",
            findings: ["Acceptance missing"],
          },
        ],
      }),
    ],
    ["tasks", "tasks.todo", "tasks.review-recheck"],
  );
  await render();
  expect(card("Ship the report").textContent).toContain("Needs an external check");
  await act(async () => card("Ship the report").click());
  const history = panel()!.querySelector('[aria-label="Attempt history"]')!;
  await act(async () =>
    history.querySelector<HTMLButtonElement>("[data-timeline-trigger]")!.click(),
  );
  expect(history.textContent).toContain("Fixed reset and ran unit checks.");
  expect(history.textContent).toContain("Review: Acceptance missing");
  expect(panel()!.querySelector("[data-task-status]")?.textContent).toContain(
    "Needs an external check",
  );
  // The stop reason and next step live in the panel's status alert.
  const reason = panel()!.querySelector("[data-task-status-reason]")!;
  expect(reason.textContent).toContain("Provide an Android device");
  const errorDetails = reason.querySelector("details")!;
  await act(async () => errorDetails.querySelector("summary")!.click());
  expect(errorDetails.open).toBe(true);
  expect(errorDetails.textContent).not.toContain("Provide an Android device");
  expect(errorDetails.textContent).toContain("Acceptance missing");
  expect(button(panel()!, "Recheck review")).toBeUndefined();
  expect(button(panel()!, "Retry")).toBeUndefined();
  expect(button(panel()!, "Update instructions")).toBeDefined();
  await act(async () => button(panel()!, "More actions")!.click());
  const actions = document.querySelector('[role="menu"]')!;
  expect(button(actions, "Recheck review")).toBeUndefined();
  expect(button(actions, "Retry")).toBeUndefined();
  expect(reason.textContent).toContain("Update the task description");
  expect(requests.filter((request) => request.method === "tasks.review.recheck")).toEqual([]);
  expect(requests.some((request) => request.method === "tasks.move")).toBe(false);
});

it("shows automatic takeover for a blocked task without asking the owner to retry", async () => {
  host(
    [
      task({
        status: "blocked",
        sessionId: "worker",
        error: "Review failed: Missing evidence.",
        stop: stopOf({
          code: "run_failed",
          phase: "review",
          message: "Review failed: Missing evidence.",
          nextAction: "takeover",
        }),
        verification: {
          review: { verdict: "fail", note: "Missing evidence.", sessionId: "review" },
        },
      }),
    ],
    ["tasks", "tasks.blocked-takeover"],
  );
  await render();
  expect(card("Ship the report").textContent).toContain("AI takeover pending");
  expect(button(card("Ship the report"), "Retry")).toBeUndefined();
  expect(card("Ship the report").textContent).not.toContain("Needs input");
});

it("keeps the structured brief in task details", async () => {
  host([
    task({
      prompt: JSON.stringify({
        schema: "bycoda.task.v1",
        objective: "Fix playback",
        deliverables: ["Retain seek position"],
        acceptance: ["Resume at 4 seconds"],
        constraints: [],
        verification: ["Run audio tests"],
      }),
    }),
  ]);
  await render();
  expect(card("Ship the report").querySelector("[data-task-description]")).toBeNull();
  await act(async () => card("Ship the report").click());
  const description = panel()!.querySelector("[data-task-detail-description]")!;
  expect(description.textContent).toContain("Acceptance criteria");
  expect(description.textContent).toContain("Resume at 4 seconds");
  expect(description.textContent).not.toContain("bycoda.task.v1");
});

it("offers to update an older host instead of adding a to-do item", async () => {
  const requests = host([], ["tasks"]);
  await render();
  await act(async () => button(container, "New work")!.click());
  const form = document.querySelector('form[aria-label="New task"]')!;
  await act(async () =>
    type(form.querySelector<HTMLInputElement>('input[aria-label="Task title"]')!, "Idea"),
  );
  // The reason shows once Later is chosen, beside the one action it blocks.
  expect(isDisabled(toDoButton())).toBe(true);
  expect(form.closest('[role="dialog"]')!.textContent).toContain(
    "Update bycoda on this computer to add to-do items",
  );
  expect(requests.some((request) => request.method === "tasks.save")).toBe(false);
});

it("shows live automation attention and jumps to a matching board task", async () => {
  host([task({ status: "todo" })]);
  attention.mockReturnValue(2);
  try {
    await render();
    const tabs = Array.from(container.querySelectorAll('[role="tab"]'));
    expect(tabs.find((tab) => tab.textContent?.startsWith("Automations"))?.textContent).toContain(
      "2",
    );
    const search = container.querySelector<HTMLButtonElement>(
      'header.task-board-toolbar button[aria-haspopup="dialog"]',
    )!;
    expect(search.textContent).toContain("Quick jump");
    expect(container.querySelectorAll('input[type="search"]')).toHaveLength(1);
    await act(async () => search.click());
    const input = document.querySelector<HTMLInputElement>("[data-board-jump]")!;
    await act(async () => type(input, "Ship the report"));
    await act(async () =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    expect(panel()?.textContent).toContain("Ship the report");
    expect(document.querySelector("[data-board-jump]")).toBeNull();
  } finally {
    attention.mockReturnValue(0);
  }
});

it("opens a task's details from its card, and closes them with Escape", async () => {
  host([
    task({
      status: "review",
      prompt: "Write the weekly report\nInclude the totals",
      completedAt: 2,
      branch: "mc/abcd1234",
      baseBranch: "main",
      diffStat: " report.md | 1 +",
      verification: {
        command: { exitCode: 0, output: "12 tests passed", timedOut: false },
        review: { verdict: "pass", note: "Covers the week.", sessionId: "s" },
      },
    }),
  ]);
  await render();
  expect(panel()).toBeNull();
  expect(card("Ship the report").textContent).not.toContain("Write the weekly report");
  await act(async () => card("Ship the report").click());
  await act(async () => {});
  const details = panel()!;
  expect(details).toBeTruthy();
  expect(document.getElementById(details.getAttribute("aria-labelledby")!)?.textContent).toContain(
    "Task details",
  );
  expect(details.textContent).toContain("Ship the report");
  expect(details.textContent).toContain("Include the totals");
  expect(details.textContent).toContain("Review");
  expect(details.textContent).toContain("mc/abcd1234");
  expect(details.textContent).toContain("12 tests passed");
  expect(details.textContent).toContain("Reviewer passed, Covers the week.");
  expect(details.textContent).toContain("report.md | 1 +");
  // The board stays visible beside it.
  expect(column("review")).toBeTruthy();

  await escape();
  expect(panel()).toBeNull();
  await act(async () => card("Ship the report").click());
  await act(async () =>
    panel()!.querySelector<HTMLButtonElement>('button[aria-label="Close details"]')!.click(),
  );
  expect(panel()).toBeNull();
});

it("shows new review notes and saves read/fixed states while opening the source reviewer", async () => {
  const openReview = vi.fn();
  const requests = host([
    task({
      status: "blocked",
      reviewNotes: [
        {
          id: "note-1",
          finding: "Friday is missing.",
          suggestion: "Include Friday totals.",
          kind: "finding",
          sessionId: "review-session",
          createdAt: 1,
          updatedAt: 1,
          occurrences: 1,
        },
      ],
    }),
  ]);
  await render(openReview);
  // Unread notes need the owner, so the count keeps the accent tone (counts are neutral by default).
  expect(
    card("Ship the report")
      .querySelector('[aria-label="1 new review note"]')
      ?.closest("[data-tone]")
      ?.getAttribute("data-tone"),
  ).toBe("accent");
  expect(container.querySelector('[role="tab"][data-tab-value="backlog"]')?.textContent).toContain(
    "1",
  );
  await act(async () => card("Ship the report").click());
  const notes = panel()!.querySelector('[aria-label="Review notes"]')!;
  expect(notes.textContent).toContain("Friday is missing.");
  expect(notes.textContent).toContain("Include Friday totals.");
  await act(async () => button(notes, "Open review")!.click());
  await promoteSession();
  expect(openReview).toHaveBeenCalledWith({
    machineId: "machine-local",
    cwd: "/work/project",
    projectId: "project-1",
    sessionId: "review-session",
  });
  await act(async () => button(notes, "Mark 1 as read")!.click());
  expect(requests.find((request) => request.method === "tasks.notes.read")!.params).toEqual({
    taskId: "main",
    noteIds: ["note-1"],
  });
  expect(card("Ship the report").querySelector('[aria-label="1 new review note"]')).toBeNull();
  await act(async () => button(notes, "Mark fixed")!.click());
  expect(notes.querySelector('[aria-label="0 open"]')).not.toBeNull();
  expect(
    card("Ship the report").closest("[data-task-column]")!.getAttribute("data-task-column"),
  ).toBe("blocked");
  await act(async () => button(notes, "Reopen note")!.click());
  expect(notes.querySelector('[aria-label="1 open"]')).not.toBeNull();
  expect(
    requests
      .filter((request) => request.method === "tasks.notes.resolve")
      .map((request) => request.params),
  ).toEqual([
    { taskId: "main", noteId: "note-1", resolved: true },
    { taskId: "main", noteId: "note-1", resolved: false },
  ]);
});

it("opens the current worker and active reviewer from the task card and details", async () => {
  const openSession = vi.fn();
  host([
    task({
      status: "verifying",
      sessionId: "worker-current",
      worktreeCwd: "/work/isolated-task",
      reviewer: { sessionId: "review-current", startedAt: 1 },
      verification: {
        review: { sessionId: "review-previous", verdict: "fail", note: "Earlier review" },
      },
    }),
  ]);
  await render(openSession);
  const taskCard = card("Ship the report");
  await pickAction(taskCard, "Open worker session");
  await promoteSession();
  await pickAction(taskCard, "Open review session");
  await promoteSession();
  expect(panel()).toBeNull();
  expect(openSession.mock.calls.map(([target]) => target)).toEqual([
    {
      machineId: "machine-local",
      cwd: "/work/project",
      projectId: "project-1",
      sessionId: "worker-current",
    },
    {
      machineId: "machine-local",
      cwd: "/work/project",
      projectId: "project-1",
      sessionId: "review-current",
    },
  ]);
  await act(async () => taskCard.click());
  await pickAction(panel()!, "Open review session");
  await promoteSession();
  expect(openSession).toHaveBeenLastCalledWith({
    machineId: "machine-local",
    cwd: "/work/project",
    projectId: "project-1",
    sessionId: "review-current",
  });
});

it("retained worker and reviewer links are usable while attempt summaries stay collapsed", async () => {
  const openSession = vi.fn();
  host([
    task({
      status: "done",
      attemptHistory: [
        {
          attempt: 1,
          at: 1,
          workerSessionId: "worker-retained",
          reviewerSessionId: "review-retained",
          workerSummary: "Completed work",
          verdict: "pass",
          note: "Verified",
          findings: [],
        },
      ],
    }),
  ]);
  await render(openSession);
  await act(async () => button(card("Ship the report"), "More actions")!.click());
  const sessionMenu = document.body.querySelector('[role="menu"]')!;
  expect(button(sessionMenu, "Open worker session")).toBeTruthy();
  expect(button(sessionMenu, "Open review session")).toBeTruthy();
  await act(async () =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  await act(async () => card("Ship the report").click());
  const history = panel()!.querySelector('[aria-label="Attempt history"]')!;
  expect(history.querySelector("[data-timeline-trigger]")!.getAttribute("aria-expanded")).toBe(
    "false",
  );
  const workerLink = button(history, "Open worker session")!;
  const reviewLink = button(history, "Open review session")!;
  expect(workerLink.closest("[data-timeline-trigger]")).toBeNull();
  expect(reviewLink.closest("[data-timeline-trigger]")).toBeNull();
  await act(async () => workerLink.click());
  await promoteSession();
  await act(async () => reviewLink.click());
  await promoteSession();
  expect(openSession.mock.calls.map(([target]) => target.sessionId)).toEqual([
    "worker-retained",
    "review-retained",
  ]);
});

it("shows a navigation failure without mutating the task", async () => {
  const requests = host([task({ status: "running", sessionId: "worker-unavailable" })]);
  await render(vi.fn().mockRejectedValue(new Error("This session is no longer available.")));
  await pickAction(card("Ship the report"), "Open worker session");
  await promoteSession();
  expect(document.body.textContent).toContain("This session is no longer available.");
  expect(
    requests.some((request) => request.method === "tasks.move" || request.method === "tasks.save"),
  ).toBe(false);
});

it("previews sessions without navigating and prevents duplicate promotion", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const open = vi.fn(() => pending);
  const requests = host([task({ status: "running", sessionId: "worker-loading" })]);
  await render(open);
  await pickAction(card("Ship the report"), "Open worker session");
  expect(open).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("Session preview reply");
  expect(requests.filter((request) => request.method === "sessions.get")).toHaveLength(1);
  const promote = button(document.body, "Open in Sessions")!;
  await act(async () => {
    promote.click();
    promote.click();
  });
  expect(open).toHaveBeenCalledTimes(1);
  expect(promote.getAttribute("aria-busy")).toBe("true");
  await act(async () => finish());
  expect(button(document.body, "Open in Sessions")).toBeUndefined();
});

it("does not open the panel from a card's action buttons", async () => {
  const requests = host([task({ status: "review", completedAt: 2 })]);
  await render();
  await act(async () => button(card("Ship the report"), "Approve")!.click());
  expect(panel()).toBeNull();
  expect(requests.some((request) => request.method === "tasks.move")).toBe(true);
});

it("edits a task's title and description in the panel", async () => {
  const requests = host([task({ status: "todo" })]);
  await render();
  await act(async () => card("Ship the report").click());
  await act(async () => edit(panel()!).click());
  const form = panel()!.querySelector('form[aria-label="Edit details"]')!;
  await act(async () =>
    type(form.querySelector<HTMLInputElement>('input[aria-label="Title"]')!, "Renamed"),
  );
  await act(async () =>
    type(
      form.querySelector<HTMLTextAreaElement>('textarea[aria-label="Description"]')!,
      "New details",
    ),
  );
  await act(async () => button(document.body, "Save")!.click());
  const save = requests.find((request) => request.method === "tasks.save")!;
  expect((save.params as any).task).toMatchObject({
    id: "main",
    title: "Renamed",
    prompt: "New details",
    model: "claude:test",
  });
  // An edit keeps the task's status.
  expect((save.params as any).task.status).toBeUndefined();
  expect(panel()!.querySelector('form[aria-label="Edit details"]')).toBeNull();
});

it("cancels an edit with Escape before closing the panel", async () => {
  host([task({ status: "todo" })]);
  await render();
  await act(async () => card("Ship the report").click());
  await act(async () => edit(panel()!).click());
  await escape();
  expect(panel()).toBeTruthy();
  expect(panel()!.querySelector('form[aria-label="Edit details"]')).toBeNull();
  await escape();
  expect(panel()).toBeNull();
});

it("gives the panel the card's actions, and closes it when the task is gone", async () => {
  const requests = host([task({ status: "todo" })]);
  await render();
  await act(async () => card("Ship the report").click());
  expect(button(panel()!, "Start")).toBeTruthy();
  await act(async () => button(panel()!, "More actions")!.click());
  const actions = document.querySelector('[role="menu"]')!;
  for (const label of ["Mark done", "Edit", "Delete"]) expect(button(actions, label)).toBeTruthy();
  await escape();
  await act(async () => button(panel()!, "Start")!.click());
  expect(requests).toContainEqual({
    method: "tasks.move",
    params: { taskId: "main", to: "queued" },
  });
  await pickAction(panel()!, "Mark done");
  expect(requests).toContainEqual({
    method: "tasks.move",
    params: { taskId: "main", to: "done" },
  });
  await pickAction(panel()!, "Delete");
  await act(async () => button(document.body.querySelector('[role="dialog"]')!, "Delete")!.click());
  await act(async () => {});
  expect(panel()).toBeNull();
});

it("will not start a to-do item without a description", async () => {
  const requests = host([task({ status: "todo", prompt: "" })]);
  await render();
  await act(async () => card("Ship the report").click());
  await act(async () => button(panel()!, "Start")!.click());
  await act(async () => button(container, "Task action failed")!.click());
  expect(document.body.textContent).toContain(
    "Add a description before starting this task with an agent.",
  );
  expect(requests.some((request) => request.method === "tasks.move")).toBe(false);
});

const steward = (overrides: Partial<HostSteward> = {}): HostSteward => ({
  id: "steward-1",
  projectId: "project-1",
  enabled: true,
  harness: "claude",
  model: "claude:test",
  modelSettings: {},
  runtimeMode: "auto",
  scheduleKind: "daily",
  minute: 0,
  time: "09:00",
  dayOfWeek: 1,
  focus: "find bugs",
  maxProposals: 5,
  maxOpen: 10,
  autoStart: false,
  nextRunAt: new Date("2030-01-02T09:00:00").getTime(),
  declined: [],
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

const CAPABILITIES = ["tasks", "tasks.todo", "stewards"];
const stewardCard = () =>
  container.querySelector<HTMLElement>('article[aria-label="Steward for project"]')!;

it("lists stewards in a panel with their schedule and last run", async () => {
  const requests = host(
    [],
    CAPABILITIES,
    [],
    [
      steward({
        lastRunAt: Date.now() - 5 * 60_000,
        lastRunStatus: "failed",
        lastRunError: "The steward’s reply has no json block.",
      }),
    ],
  );
  await render();
  // Hidden until asked for.
  expect(stewardCard()).toBeNull();
  await pickAction(container, "Automations");
  const stewards = container.querySelector('section[aria-label="Stewards"]')!;
  await chooseOption(stewards, "Status:", "Skipped");
  expect(stewardCard()).toBeNull();
  await chooseOption(stewards, "Status:", "Failed (1)");
  const card = stewardCard();
  expect(card.textContent).not.toContain("on this computer");
  expect(card.textContent).toContain("Daily at");
  expect(card.textContent).toMatch(/Failed\s*5m ago/);
  expect(card.textContent).toContain("The steward’s reply has no json block.");
  expect(card.textContent).toContain("Next run");
  expect(Array.from(card.querySelectorAll("button"), buttonName)).toEqual([
    "Suggestions",
    "Pause project",
    "Run now",
    "More actions",
  ]);
  await act(async () => button(card, "More actions")!.click());
  expect(button(document.body.querySelector('[role="menu"]')!, "Edit")).toBeTruthy();
  expect(button(document.body.querySelector('[role="menu"]')!, "Delete")).toBeTruthy();
  await act(async () =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );

  await act(async () => button(card, "Run now")!.click());
  expect(requests).toContainEqual({
    method: "stewards.runNow",
    params: { stewardId: "steward-1" },
  });
  await act(async () => card.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
  const saved = requests.find((request) => request.method === "stewards.save")!;
  expect(saved.params).toMatchObject({
    steward: { id: "steward-1", projectId: "project-1", enabled: false },
  });
});

it("shows no steward panel on a machine without stewards", async () => {
  host([], ["tasks", "tasks.todo"]);
  await render();
  await act(async () => button(container, "Compare accepted results")!.click());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "Compare accepted results",
  );
  expect(button(document.body, "Stewards")).toBeUndefined();
  await pickAction(container, "Automations");
  expect(container.querySelector('section[aria-label="Stewards"]')).toBeNull();
});

it("disables a second scan and opens the steward's suggestions in Work items", async () => {
  host(
    [
      task({
        id: "proposal",
        title: "Suggested by the steward",
        status: "todo",
        source: "steward",
      }),
      task({ id: "manual", title: "Created by me", status: "todo" }),
    ],
    CAPABILITIES,
    [],
    [steward({ lastRunStatus: "running" })],
  );
  await render();
  await pickAction(container, "Automations");
  const card = stewardCard();
  expect(card.dataset.stewardStatus).toBe("running");
  expect(card.textContent).toContain("In progress");
  expect(isDisabled(button(card, "Run now")!)).toBe(true);
  await act(async () => button(card, "Suggestions")!.click());
  expect(container.querySelector('[data-tab-value="backlog"]')?.getAttribute("aria-selected")).toBe(
    "true",
  );
  expect(container.textContent).toContain("Suggested by the steward");
  expect(container.textContent).not.toContain("Created by me");
});

it("switches between Work items, Sprints, Automations and Crews", async () => {
  host([], CAPABILITIES, [], [steward()]);
  const repeatChanges: boolean[] = [];
  const crewChanges: boolean[] = [];
  const view = (repeatsOpen: boolean, crewsOpen = false) =>
    act(async () =>
      root.render(
        createElement(TasksView, {
          cwd: "/work/project",
          recents: [],
          onClose: vi.fn(),
          onOpenBackgroundSession: vi.fn(),
          repeatsOpen,
          onRepeatsChange: (open: boolean) => repeatChanges.push(open),
          repeats: createElement("p", { "data-repeats-slot": "" }, "Automation list"),
          crewsOpen,
          onCrewsChange: (open: boolean) => crewChanges.push(open),
          crews: createElement("p", { "data-crews-slot": "" }, "Crews directory"),
        }),
      ),
    );
  await view(false, false);
  const tabs = () =>
    Array.from(container.querySelectorAll('[role="tab"]'), (tab) => tab.textContent?.trim());
  expect(tabs()).toEqual(["Work items", "Sprints", "Automations", "Crews"]);
  expect(container.querySelector("[data-repeats-slot]")).toBeNull();
  expect(container.querySelector("[data-crews-slot]")).toBeNull();
  await pickAction(container, "Automations");
  // The workspace owns the route; the view asks for it and waits.
  expect(repeatChanges).toEqual([true]);
  await view(true, false);
  expect(container.querySelector("[data-repeats-slot]")?.textContent).toBe("Automation list");
  expect(stewardCard()).toBeTruthy();
  // The toolbar's task actions belong to the other tabs.
  expect(button(container.querySelector("header.task-board-toolbar")!, "More actions")).toBe(
    undefined,
  );
  await pickAction(container, "Crews");
  expect(repeatChanges).toEqual([true, false]);
  expect(crewChanges).toEqual([true]);
  await view(false, true);
  expect(container.querySelector("[data-crews-slot]")?.textContent).toBe("Crews directory");
  expect(button(container.querySelector("header.task-board-toolbar")!, "More actions")).toBe(
    undefined,
  );
  await pickAction(container, "Sprints");
  expect(crewChanges).toEqual([true, false]);
});

it("opens a steward form with auto-start off and warns when it is turned on", async () => {
  host([], CAPABILITIES);
  await render();
  await pickAction(container, "Automations");
  expect(container.querySelector('section[aria-label="Stewards"]')).toBeNull();
  expect(container.textContent).not.toContain("No stewards yet.");
  const toolbar = container.querySelector("header.task-board-toolbar")!;
  await act(async () => button(toolbar, "Add steward")!.click());
  const form = document.querySelector('form[aria-label="New steward"]')!;
  const prompt = form.querySelector("[data-workflow-prompt]")!;
  expect(prompt.querySelector("[data-prompt-toolbar] button")).not.toBeNull();
  await act(async () => type(textbox(prompt, "Focus"), "Find missing tests"));
  await chooseOption(form, "Frequency", "Weekly");
  expect(form.querySelector('button[aria-label^="Day of week:"]')).not.toBeNull();
  await chooseOption(form, "Frequency", "Hourly");
  expect(form.querySelector('button[aria-label^="Day of week:"]')).toBeNull();
  expect(form.textContent).toContain("Minute");
  expect(textbox(prompt, "Focus").value).toBe("Find missing tests");
  const auto = taskSwitch(form, "Start suggestions automatically");
  expect(auto.getAttribute("aria-checked")).toBe("false");
  expect(form.textContent).not.toContain("without you reviewing the idea");
  await act(async () => auto.click());
  expect(auto.getAttribute("aria-checked")).toBe("true");
  expect(form.textContent).toContain("without you reviewing the idea");
});

it("marks a steward's suggestion and declines it instead of deleting it", async () => {
  const requests = host(
    [
      task({
        id: "idea",
        title: "Add retry tests",
        status: "todo",
        source: "steward",
        stewardId: "steward-1",
      }),
      task({ id: "mine", title: "Mine", status: "todo" }),
    ],
    CAPABILITIES,
  );
  await render();
  const suggested = card("Add retry tests");
  expect(suggested.querySelector("[data-task-suggested]")!.textContent).toBe("Suggested");
  expect(card("Mine").querySelector("[data-task-suggested]")).toBeNull();
  expect(Array.from(suggested.querySelectorAll("button"), buttonName)).toEqual([
    "Start",
    "More actions",
  ]);

  // The detail panel carries the badge and the same action.
  await act(async () => suggested.click());
  expect(panel()!.querySelector("[data-task-suggested]")).toBeTruthy();
  await act(async () => button(panel()!, "More actions")!.click());
  const menu = document.querySelector('[role="menu"]')!;
  expect(button(menu, "Delete")).toBeUndefined();
  await act(async () => button(menu, "Decline")!.click());
  expect(requests).toContainEqual({
    method: "stewards.decline",
    params: { taskId: "idea" },
  });
  expect(requests.some((request) => request.method === "tasks.delete")).toBe(false);
});

const LIMITS: HostSettingsState = {
  maxRunningTasks: 2,
  dailyAgentMinutes: 120,
  usedMinutes: 75,
  limitReached: false,
};
const LIMIT_CAPABILITIES = ["tasks", "tasks.todo", "host.settings"];

it("does not enable automatic delivery from a new task preference", async () => {
  const requests = host([]);
  await render();
  await act(async () => button(container, "New work")!.click());
  const form = document.querySelector('form[aria-label="New task"]')!;
  await act(async () =>
    type(form.querySelector<HTMLInputElement>('input[aria-label="Task title"]')!, "Ship it"),
  );
  await act(async () =>
    type(form.querySelector<HTMLTextAreaElement>('textarea[aria-label="Description"]')!, "Do it"),
  );
  await openAgentSettings(form);
  expect(form.textContent).not.toContain("Merge automatically");
  const workspace = await openWorkspace(form);
  await chooseExecutionMode(workspace, "Shared checkout");
  expect(workspace.textContent).not.toContain("Merge automatically");
  await chooseExecutionMode(workspace, "Separate worktree");
  expect(workspace.textContent).not.toContain("Merge automatically");
  await escape();
  await act(async () => startNewTask().click());
  const saved = requests.find((request) => request.method === "tasks.save")!;
  expect((saved.params as any).task).toMatchObject({
    isolate: true,
  });
  expect((saved.params as any).task.autoMerge).not.toBe(true);
});

it("sends direct epic execution without automatic merge for the selected checkout", async () => {
  const requests = host([], ["tasks", "epics", "epics.direct-checkout", WORK_COMPOSE_CAPABILITY]);
  await render();
  await pickAction(container, "New epic");
  const form = document.querySelector('form[aria-label="New plan"]')!;
  const workspace = await openWorkspace(form);
  await chooseExecutionMode(workspace, "Shared checkout");
  expect(workspace.textContent).not.toContain("Merge automatically");
  await escape();
  await act(async () =>
    type(form.querySelector<HTMLInputElement>('input[aria-label="Title"]')!, "Direct"),
  );
  await act(async () => type(textbox(form, "Description"), "Work here"));
  await act(async () => button(document.body, "Plan")!.click());
  const created = requests.find((request) => request.method === "work.compose")!;
  expect((created.params as any).draft.workspace.isolate).toBe(false);
  expect((created.params as any).draft.autoMerge).toBeUndefined();
});

it("does not enable automatic delivery from epic or steward preferences", async () => {
  const requests = host([], ["tasks", "epics", "stewards", WORK_COMPOSE_CAPABILITY]);
  await render();
  await pickAction(container, "New epic");
  const epicForm = document.querySelector('form[aria-label="New plan"]')!;
  const workspace = await openWorkspace(epicForm);
  await chooseExecutionMode(workspace, "Separate worktree");
  expect(workspace.textContent).not.toContain("Merge automatically");
  await escape();
  await act(async () =>
    type(epicForm.querySelector<HTMLInputElement>('input[aria-label="Title"]')!, "Launch"),
  );
  await act(async () => type(textbox(epicForm, "Description"), "Ship it"));
  await act(async () => button(document.body, "Plan")!.click());
  const created = requests.find((request) => request.method === "work.compose")!;
  expect((created.params as any).draft.autoMerge).not.toBe(true);

  await pickAction(container, "Automations");
  await act(async () => button(container, "Add steward")!.click());
  const stewardForm = document.querySelector('form[aria-label="New steward"]')!;
  await openAgentSettings(stewardForm);
  expect(stewardForm.textContent).not.toContain("Merge automatically");
  await act(async () => taskSwitch(stewardForm, "Start suggestions automatically").click());
  await act(async () => button(stewardForm.closest('[role="dialog"]')!, "Save")!.click());
  const saved = requests.find((request) => request.method === "stewards.save")!;
  expect((saved.params as any).steward).toMatchObject({ autoStart: true });
  expect((saved.params as any).steward).not.toHaveProperty("autoMerge");
});

it("marks a task the host merged on its own, on its card and in its details", async () => {
  host([
    task({
      status: "done",
      completedAt: 2,
      branch: "mc/abcd1234",
      baseBranch: "main",
      merged: true,
      autoMerged: true,
      mergedAt: Date.now(),
    }),
    task({ id: "manual", title: "By hand", status: "done", completedAt: 2 }),
  ]);
  await render();
  expect(card("Ship the report").querySelector("[data-task-auto-merged]")!.textContent).toBe(
    "Merged automatically",
  );
  expect(card("By hand").querySelector("[data-task-auto-merged]")).toBeNull();
  await act(async () => card("Ship the report").click());
  expect(panel()!.textContent).toContain("Merged automatically");
});

it("routes the daily-limit notice to the Models order page", async () => {
  const requests = host([], LIMIT_CAPABILITIES, [], [], { ...LIMITS, limitReached: true });
  await render();
  expect(container.textContent).toContain("queued work resumes tomorrow.");
  expect(document.querySelector('[aria-label="Work limits"]')).toBeNull();
  const open = vi.fn();
  window.addEventListener("bycoda:open-models-settings", open);
  try {
    await act(async () => button(container, "Manage models")!.click());
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ detail: "order" }));
    expect(requests.some((request) => request.method === "host.settings.save")).toBe(false);
  } finally {
    window.removeEventListener("bycoda:open-models-settings", open);
  }
});

it("keeps limit settings out of overflow while time remains", async () => {
  const requests = host([task({ status: "todo" })], LIMIT_CAPABILITIES, [], [], LIMITS);
  await render(undefined, "backlog");
  await act(async () => button(container, "More actions")!.click());
  expect(button(document.querySelector('[role="menu"]')!, "Limits")).toBeUndefined();
  expect(button(container, "Manage models")).toBeUndefined();
  expect(container.textContent).toContain("Ship the report");
  expect(requests.some((request) => request.method === "host.settings.save")).toBe(false);
});

it.each([
  {
    action: "New work",
    form: "New task",
    title: "Task title",
    body: "Description",
    submit: "Start",
    method: "tasks.save",
  },
  {
    action: "New epic",
    form: "New plan",
    title: "Title",
    body: "Description",
    submit: "Plan",
    method: "work.compose",
  },
  {
    action: "Automations",
    form: "New steward",
    title: undefined,
    body: "Focus",
    submit: "Save",
    method: "stewards.save",
  },
])(
  "locks $form drafts and cancel while the submitted snapshot is pending",
  async ({ action, form: label, title, body, submit, method }) => {
    // A Host with work.compose also takes task creates through it; the task row keeps tasks.save.
    host(
      [],
      ["tasks", "tasks.todo", "epics", "stewards"].concat(
        method === "work.compose" ? [WORK_COMPOSE_CAPABILITY] : [],
      ),
    );
    const original = invoke.getMockImplementation()!;
    let rejectSave!: (error: Error) => void;
    const pending = new Promise((_, reject) => {
      rejectSave = reject;
    });
    invoke.mockImplementation(async (command: string, args?: any) => {
      if (command === "remote_request" && args.method === method) return pending;
      return original(command, args);
    });
    await render();
    await pickAction(container, action);
    if (action === "Automations") await act(async () => button(container, "Add steward")!.click());
    const form = document.querySelector<HTMLFormElement>(`form[aria-label="${label}"]`)!;
    if (title)
      await act(async () =>
        type(
          form.querySelector<HTMLInputElement>(`input[aria-label="${title}"]`)!,
          "Submitted title",
        ),
      );
    const description = textbox(form, body);
    await act(async () => type(description, "Submitted instructions"));
    const submitting = button(document.body, submit)!;
    submitting.focus();
    await act(async () => submitting.click());
    expect(form.getAttribute("aria-busy")).toBe("true");
    expect(submitting.getAttribute("aria-busy")).toBe("true");
    expect(submitting.getAttribute("aria-disabled")).toBe("true");
    expect(submitting.closest("fieldset[inert]")).toBeNull();
    expect(document.activeElement).toBe(submitting);

    await act(async () => submitting.click());
    expect(
      invoke.mock.calls.filter(
        ([command, args]) => command === "remote_request" && (args as any)?.method === method,
      ),
    ).toHaveLength(1);
    const lock = form.querySelector<HTMLFieldSetElement>("fieldset")!;
    expect(lock.disabled).toBe(true);
    expect(lock.hasAttribute("inert")).toBe(true);
    // Synthetic events also cover callbacks from already-open portaled controls.
    await act(async () => type(description, "Later edit"));
    await act(async () => button(document.body, "Cancel")!.click());
    expect(form.isConnected).toBe(true);
    await act(async () => rejectSave(new Error("Save failed")));
    expect(form.isConnected).toBe(true);
    expect(description.value).toBe("Submitted instructions");
    // The draft opens again; a changed retry is reconciled against the lost attempt first.
    expect(lock.disabled).toBe(false);
    await act(async () => type(description, "Retry instructions"));
    expect(description.value).toBe("Retry instructions");
  },
);

it("keeps the Models limits link usable when Host limit reads fail", async () => {
  host([], LIMIT_CAPABILITIES, [], [], LIMITS);
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command: string, args?: any) => {
    if (command === "remote_request" && args.method === "host.settings.get")
      throw new Error("Limits temporarily unavailable");
    return original(command, args);
  });
  await render();
  expect(container.textContent).toContain("Daily agent time is unavailable.");
  expect(isDisabled(button(container, "Manage models")!)).toBe(false);
  expect(
    document.querySelector('form[aria-label="Custom daily agent time on this computer"]'),
  ).toBeNull();
});

it("locks task detail edits and cancellation while saving", async () => {
  host([task({ status: "todo" })]);
  const original = invoke.getMockImplementation()!;
  let rejectSave!: (error: Error) => void;
  const pending = new Promise((_, reject) => {
    rejectSave = reject;
  });
  invoke.mockImplementation(async (command: string, args?: any) => {
    if (command === "remote_request" && args.method === "tasks.save") return pending;
    return original(command, args);
  });
  await render();
  await act(async () => card("Ship the report").click());
  await act(async () => edit(panel()!).click());
  const form = panel()!.querySelector('form[aria-label="Edit details"]')!;
  const title = form.querySelector<HTMLInputElement>('input[aria-label="Title"]')!;
  await act(async () => type(title, "Submitted title"));
  await act(async () => button(document.body, "Save")!.click());
  expect(title.disabled).toBe(true);
  expect(form.querySelector<HTMLTextAreaElement>("textarea")!.disabled).toBe(true);
  expect(isDisabled(button(document.body, "Cancel")!)).toBe(true);
  await act(async () => type(title, "Later title"));
  await escape();
  expect(form.isConnected).toBe(true);
  await act(async () => rejectSave(new Error("Save failed")));
  expect(title.value).toBe("Submitted title");
  expect(title.disabled).toBe(false);
});

it("keeps a successfully saved task's identity when its separate start fails", async () => {
  const savedTasks: HostTask[] = [];
  host(savedTasks, ["tasks", "tasks.todo", "tasks.workspaces"]);
  const original = invoke.getMockImplementation()!;
  const savedIds: string[] = [];
  const startedIds: string[] = [];
  invoke.mockImplementation(async (command: string, args?: any) => {
    if (command === "remote_request" && args.method === "tasks.save") {
      const saved = { ...args.params.task, createdAt: 1, updatedAt: 1 } as HostTask;
      savedTasks.push(saved);
      savedIds.push(saved.id);
      return saved;
    }
    if (command === "remote_request" && args.method === "tasks.start") {
      startedIds.push(args.params.taskId);
      if (startedIds.length === 1) throw new Error("Start transport failed");
    }
    return original(command, args);
  });
  await render();
  await act(async () => button(container, "New work")!.click());
  const form = document.querySelector<HTMLFormElement>('form[aria-label="New task"]')!;
  await act(async () =>
    type(form.querySelector<HTMLInputElement>('input[aria-label="Task title"]')!, "One saved task"),
  );
  await act(async () =>
    type(
      form.querySelector<HTMLTextAreaElement>('textarea[aria-label="Description"]')!,
      "Run this once",
    ),
  );
  await act(async () => startNewTask().click());
  expect(startedIds).toEqual(savedIds);
  expect(form.isConnected).toBe(false);
  expect(container.textContent).toContain("Task action failed");
  await act(async () => button(container, "One saved task")!.click());
  const existing = panel()!;
  expect(existing).toBeTruthy();
  await act(async () => button(existing, "Start now")!.click());
  expect(savedIds).toHaveLength(1);
  expect(startedIds).toEqual([savedIds[0], savedIds[0]]);
  expect(savedTasks).toHaveLength(1);
  expect(savedTasks[0].status).toBe("running");
});

it("disables unrelated task, epic, steward and note mutations while a board action is pending", async () => {
  host(
    [
      task({ id: "a", title: "Running A", status: "running" }),
      task({
        id: "b",
        title: "Running B",
        status: "running",
        reviewNotes: [
          {
            id: "note",
            finding: "Review this",
            kind: "finding",
            sessionId: "review",
            createdAt: 1,
            updatedAt: 1,
            occurrences: 1,
          },
        ],
      }),
    ],
    ["tasks", "tasks.todo", "epics", "stewards"],
    [epic({ status: "awaiting-approval" })],
    [steward()],
  );
  const original = invoke.getMockImplementation()!;
  let release!: (value: HostTask) => void;
  const pending = new Promise<HostTask>((resolve) => {
    release = resolve;
  });
  const stops: string[] = [];
  invoke.mockImplementation(async (command: string, args?: any) => {
    if (command === "remote_request" && args.method === "tasks.move") {
      stops.push(args.params.taskId);
      if (args.params.taskId === "a") return pending;
    }
    return original(command, args);
  });
  await render();
  await act(async () => button(card("Running A"), "Stop")!.click());
  expect(stops).toEqual(["a"]);
  await act(async () => card("Running B").click());
  expect(button(panel()!, "Stop")!.getAttribute("aria-disabled")).toBe("true");
  expect(button(card("Running B"), "Stop")!.getAttribute("aria-disabled")).toBe("true");
  const notes = panel()!.querySelector('[aria-label="Review notes"]')!;
  expect(button(notes, "Mark 1 as read")!.getAttribute("aria-disabled")).toBe("true");
  expect(button(notes, "Mark fixed")!.getAttribute("aria-disabled")).toBe("true");
  const epicCard = container.querySelector('article[aria-label="Launch the beta"]')!;
  expect(button(epicCard, "Approve")!.disabled).toBe(true);
  await pickAction(container, "Automations");
  const stewardRow = stewardCard()!;
  expect(button(stewardRow, "Run now")!.disabled).toBe(true);
  expect(stewardRow.querySelector<HTMLButtonElement>('[role="switch"]')!.disabled).toBe(true);
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[role="tab"][data-tab-value="backlog"]')!.click(),
  );
  await act(async () => button(panel()!, "Stop")!.click());
  expect(stops).toEqual(["a"]);
  await act(async () => release(task({ id: "a", title: "Running A", status: "blocked" })));
  expect(button(panel()!, "Stop")!.getAttribute("aria-disabled")).not.toBe("true");
  await act(async () => button(panel()!, "Stop")!.click());
  expect(stops).toEqual(["a", "b"]);
});

it("has no Limits button on a host without work limits", async () => {
  host([], ["tasks", "tasks.todo"]);
  await render();
  await act(async () => button(container, "Compare accepted results")!.click());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "Compare accepted results",
  );
  expect(button(document.body, "Limits")).toBeUndefined();
});

it("says when a machine's daily agent time is used up", async () => {
  host([], LIMIT_CAPABILITIES, [], [], { ...LIMITS, limitReached: true });
  await render();
  expect(container.textContent).toContain(
    "Daily agent time on this computer is used up; queued work resumes tomorrow.",
  );
});

it("shows no daily notice while time is left", async () => {
  host([], LIMIT_CAPABILITIES, [], [], LIMITS);
  await render();
  expect(container.textContent).not.toContain("is used up");
});

it("surfaces decisions inside a running plan and a crew without duplicating their ordinary rows", async () => {
  host(
    [
      task({ id: "r", title: "Review the endpoint", status: "review", epicId: "launch" }),
      task({
        id: "parent",
        title: "Build the site",
        status: "running",
        crewExecutionId: "crew-run",
      }),
      task({
        id: "reply",
        title: "Choose a layout",
        status: "running",
        crewRunId: "crew-run",
        stop: stopOf({ code: "input_required", message: "Choose layout." }),
      }),
    ],
    ["tasks", "epics"],
    [epic({ status: "running", taskIds: ["r"] })],
  );
  await render();
  const counts = container.querySelector<HTMLElement>('[aria-label="Task counts"]')!;
  expect(card("Review the endpoint")).toBeNull();
  expect(card("Choose a layout")).toBeNull();
  expect(counts.textContent).toContain("Needs you 2");
  await chooseOption(counts, "Status:", "Needs you (2)");
  expect(counts.textContent).not.toContain("Needs you 2");
  expect(card("Review the endpoint")).toBeTruthy();
  expect(card("Choose a layout")).toBeTruthy();
  expect(card("Build the site")).toBeNull();
  await chooseOption(counts, "Status:", "All statuses");
  expect(card("Build the site")).toBeTruthy();
  expect(card("Choose a layout")).toBeNull();
});

it("counts searched work by group before applying the selected status", async () => {
  const today = new Date().setHours(0, 0, 0, 0);
  host(
    [
      task({ id: "review", title: "Review report", status: "review" }),
      task({
        id: "ask",
        title: "Report question",
        status: "verifying",
        stop: stopOf({ code: "input_required", message: "Answer needed." }),
      }),
      task({ id: "run", title: "Build report", status: "running" }),
      task({ id: "next", title: "Next report", status: "queued" }),
      task({ id: "done", title: "Final report", status: "done", updatedAt: today }),
      task({
        id: "old",
        title: "Old report",
        status: "done",
        completedAt: today - 1,
        updatedAt: today,
      }),
      task({
        id: "idea",
        title: "Report idea",
        status: "todo",
        source: "steward",
        createdAt: today,
      }),
      task({ id: "outside", title: "Other work", status: "blocked", prompt: "Unrelated" }),
    ],
    LIMIT_CAPABILITIES,
    [],
    [],
    LIMITS,
  );
  await render();
  const counts = container.querySelector<HTMLElement>('[aria-label="Task counts"]')!;
  await chooseOption(counts, "Status:", "Blocked (1)");
  await chooseOption(counts, "Status:", "All statuses");
  await act(async () =>
    type(container.querySelector<HTMLInputElement>('input[type="search"]')!, "report"),
  );
  await act(async () => button(counts, "Status: All statuses")!.click());
  const labels = Array.from(
    document.querySelectorAll('[role="option"]'),
    (item) => item.textContent,
  );
  expect(labels).toEqual(
    expect.arrayContaining(["Blocked", "Needs you (2)", "To do (2)", "New suggestions (1)"]),
  );
  const running = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
    (item) => item.textContent === "Running (1)",
  )!;
  await act(async () => running.click());
  expect(button(counts, "Status: Running (1)")).toBeTruthy();
  expect(card("Build report")).toBeTruthy();
  expect(card("Report question")).toBeNull();
  await chooseOption(counts, "Status:", "All statuses");
  expect(card("Report question")).toBeTruthy();
  await chooseOption(counts, "Status:", "Done today (1)");
  expect(card("Final report")).toBeTruthy();
  expect(card("Old report")).toBeNull();
  const time = [...counts.querySelectorAll("button")].find((entry) =>
    buttonName(entry)?.startsWith("Agent time today"),
  )!;
  await act(async () => time.click());
  expect(
    document.querySelector('[role="dialog"][aria-label="Agent time today"]')?.textContent,
  ).toContain("this computer");
  expect(card("Final report")).toBeTruthy();
});

it("opens and focuses the task counts for a pending summary notification", async () => {
  host([]);
  requestSummaryPanel();
  await render(vi.fn(), "backlog");
  expect(document.activeElement).toBe(container.querySelector('[aria-label="Task counts"]'));
  await act(async () => button(container, "Sprints")!.click());
  expect(container.querySelector('[aria-label="Task counts"]')).toBeNull();
  await act(async () => requestSummaryPanel());
  expect(document.activeElement).toBe(container.querySelector('[aria-label="Task counts"]'));
});

it("reconnects discovery on Retry and shows a probe failure only once", async () => {
  host([task({ title: "Recovered task" })]);
  const normal = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command: string, args?: any) => {
    if (command === "remote_request" && args.method === "environment.describe" && !args.fresh)
      throw new Error("Host connection refused");
    return normal(command, args);
  });
  await render();
  const problem = await openProblem();
  expect(
    problem.querySelector("details")?.textContent?.match(/Host connection refused/g),
  ).toHaveLength(1);
  expect(container.textContent).not.toContain("Recovered task");
  await act(async () => button(problem, "Retry")!.click());
  await act(async () => {});
  expect(container.textContent).toContain("Recovered task");
  expect(container.textContent).not.toContain("Host connection refused");
});

async function chooseExecutionMode(scope: ParentNode, label: string) {
  await act(async () =>
    scope.querySelector<HTMLButtonElement>('button[aria-label^="Execution mode:"]')!.click(),
  );
  const option = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
    (node) => node.textContent?.trim() === label,
  )!;
  await act(async () => option.click());
}

it("keeps a successfully empty local board available when optional epics fail", async () => {
  host([], ["tasks", "tasks.todo", "epics"]);
  const normal = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command: string, args?: any) => {
    if (command === "remote_request" && args.method === "epics.list")
      throw new Error("Epics unavailable");
    return normal(command, args);
  });
  await render();
  expect(container.textContent).not.toContain("Tasks unavailable");
  await act(async () => button(container, "Connection issue")!.click());
  expect(document.body.textContent).toContain("Epics unavailable");
});

it("keeps the sprint collection separate from an unscoped backlog", async () => {
  host([task({ title: "Backlog task", status: "todo" })]);
  await render(undefined, "sprints");
  expect(container.querySelector(".task-board-area")).toBeNull();
  expect(button(container, "New work")).toBeUndefined();
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[role="tab"][data-tab-value="backlog"]')!.click(),
  );
  expect(container.querySelector('[role="list"][aria-label="Tasks"]')?.textContent).toContain(
    "Backlog task",
  );
});

it("retains task rows and prevents duplicate reads when Retry is pressed twice", async () => {
  const requests = host([task({ title: "Retained task", status: "todo", prompt: "" })]);
  await render();
  await act(async () => card("Retained task").click());
  await act(async () => button(panel()!, "Start")!.click());
  const problem = await openProblem("Task action failed");
  const normal = invoke.getMockImplementation()!;
  let release!: (value: unknown) => void;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  let attempts = 0;
  invoke.mockImplementation(async (command: string, args?: any) => {
    if (command === "remote_request" && args.method === "tasks.list") {
      attempts++;
      return held;
    }
    return normal(command, args);
  });
  const retry = button(problem, "Retry")!;
  await act(async () => {
    retry.click();
    retry.click();
  });
  expect(card("Retained task")).toBeTruthy();
  expect(isDisabled(retry)).toBe(true);
  expect(attempts).toBe(1);
  expect(requests.some(({ method }) => method === "tasks.move")).toBe(false);
  await act(async () => release([task({ title: "Retained task", status: "todo" })]));
  expect(isDisabled(retry)).toBe(false);
});

it("finishes the owner's exact failed result through the findings action", async () => {
  const requests = host(
    [
      task({
        status: "blocked",
        sessionId: "worker",
        repairAttempts: 1,
        error: "Review failed: Defect remains",
        stop: stopOf({
          code: "run_failed",
          phase: "review",
          message: "Review failed: Defect remains",
        }),
        verification: {
          review: { verdict: "fail", note: "Defect remains", sessionId: "reviewer" },
        },
      }),
    ],
    ["tasks", "tasks.todo", "tasks.finish-with-findings"],
  );
  await render();
  await pickAction(card("Ship the report"), "Finish with findings");
  expect(requests.find((request) => request.method === "tasks.finishWithFindings")?.params).toEqual(
    { taskId: "main", expectedUpdatedAt: 1 },
  );
  expect(requests.some((request) => request.method === "tasks.move")).toBe(false);
});

it("says nothing about a switched-off machine on an empty board, and recovers on notifyRemoteRecovered", async () => {
  let remoteOnline = false;
  const macMachine = {
    id: "machine-mac",
    name: "MacBook Pro",
    endpoint: "ssh://mac",
    environmentId: "env-mac",
    localHost: false,
  };
  host([], LIMIT_CAPABILITIES, [], [], { ...LIMITS, dailyAgentMinutes: 0, usedMinutes: 0 });
  const normal = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command: string, args?: any) => {
    if (command === "remote_machines") {
      const base = (await normal(command, args)) as any[];
      return [...base, macMachine];
    }
    if (command === "remote_request" && args.machineId === "machine-mac") {
      if (!remoteOnline) throw new Error("RPC_WS_DISABLED: Machine connection is disabled.");
      if (args.method === "environment.describe")
        return { capabilities: LIMIT_CAPABILITIES, projects: [] };
      if (args.method === "tasks.list") return [task({ id: "mac-1", title: "Mac task" })];
      if (args.method === "epics.list" || args.method === "stewards.list") return [];
      if (args.method === "host.settings.get")
        return { ...LIMITS, dailyAgentMinutes: 0, usedMinutes: 0 };
    }
    return normal(command, args);
  });
  await render();
  // The owner switched the MacBook off, so this computer's empty board stays clean.
  expect(container.textContent).toContain("What should get done?");
  expect(container.textContent).not.toContain("MacBook Pro");
  expect(button(container, "Connection issue")).toBeUndefined();
  expect(container.textContent).not.toContain("Agent time today");
  expect(container.textContent).not.toContain("Daily agent time is unavailable.");

  // Filtering Server to the unreachable MacBook shows unavailable panel, never "No tasks match".
  await act(async () => button(container, "Filter")!.click());
  const popover = document.querySelector('[role="dialog"][aria-label="Filter"]')!;
  await chooseOption(popover, "Server", "MacBook Pro");
  expect(container.textContent).not.toContain("No tasks match your search or filters.");
  expect(container.querySelector('[data-work-connection-notice="panel"]')?.textContent).toContain(
    "MacBook Pro",
  );
  // Active scope badge names the filtered server.
  expect(container.querySelector("[data-scope-badge]")?.textContent).toBe("MacBook Pro");

  // Automatic recovery refreshes immediately without manual Retry.
  remoteOnline = true;
  await act(async () => {
    notifyRemoteRecovered("env-mac");
  });
  await act(async () => {});
  expect(container.textContent).toContain("Mac task");
});

it("keeps epic tasks selectable during bulk selection and hides the view toggle", async () => {
  host(
    [task({ id: "e1", title: "Epic child task", epicId: "epic-1", status: "todo" })],
    ["tasks", "tasks.todo", "epics"],
    [epic({ id: "epic-1", title: "Settings epic", status: "running", taskIds: ["e1"] })],
  );
  await render();
  await act(async () => button(container, "Select tasks")!.click());
  expect(container.textContent).not.toContain("Every task is planned in a sprint.");
  expect(container.textContent).toContain("Epic child task");
  expect(container.querySelector('[role="radiogroup"][aria-label="Task view"]')).toBeNull();
});

it("lists unlocked epics in Quick jump even when a status filter hides them", async () => {
  host(
    [task({ id: "e1", title: "Epic child", epicId: "epic-1", status: "todo" })],
    ["tasks", "tasks.todo", "epics"],
    [epic({ id: "epic-1", title: "Hidden by Done filter", status: "running", taskIds: ["e1"] })],
  );
  await render();
  const counts = container.querySelector('[aria-label="Task counts"]')!;
  await chooseOption(counts, "Status:", "Done today");
  await act(async () => button(container, "Quick jump")!.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("Hidden by Done filter");
});

it("keeps standalone Status out of the Filter popover badge and hides task filters on Sprint catalog", async () => {
  host([task({ id: "t1", title: "Running task", status: "running" })]);
  await render();
  const counts = container.querySelector('[aria-label="Task counts"]')!;
  await chooseOption(counts, "Status:", "Running (1)");
  const filterHost = container.querySelector("[data-filter-trigger]")!;
  expect(filterHost.hasAttribute("data-filter-active")).toBe(false);

  // Switching to Sprints catalog shows only Server/Project inside Filter popover.
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[role="tab"][data-tab-value="sprints"]')!.click(),
  );
  const sprintFilterBtn = button(container, "Filter");
  if (sprintFilterBtn) {
    await act(async () => sprintFilterBtn.click());
    const popover = document.querySelector('[role="dialog"][aria-label="Filter"]')!;
    expect(popover.textContent).not.toContain("Status");
    expect(popover.textContent).not.toContain("Source");
    expect(popover.textContent).not.toContain("Show epic");
  }
});

it("retains a New work draft across Escape dismiss and clears it on explicit Cancel", async () => {
  host([]);
  await render();
  await act(async () => button(container, "New work")!.click());
  const form = document.querySelector('form[aria-label="New task"]')!;
  await act(async () => {
    type(form.querySelector<HTMLInputElement>('input[aria-label="Task title"]')!, "Keep my draft");
    type(textbox(form, "Description"), "Do not lose these details");
  });
  await escape();
  expect(document.querySelector('form[aria-label="New task"]')).toBeNull();
  await act(async () => button(container, "New work")!.click());
  const reopened = document.querySelector('form[aria-label="New task"]')!;
  expect(reopened.querySelector<HTMLInputElement>('input[aria-label="Task title"]')!.value).toBe(
    "Keep my draft",
  );
  expect(textbox(reopened, "Description").value).toBe("Do not lose these details");
  await act(async () => button(document.body, "Cancel")!.click());
  await act(async () => button(container, "New work")!.click());
  const fresh = document.querySelector('form[aria-label="New task"]')!;
  expect(fresh.querySelector<HTMLInputElement>('input[aria-label="Task title"]')!.value).toBe("");
});

it("keeps an open New work draft when the view unmounts without closing the form", async () => {
  host([]);
  await render();
  await act(async () => button(container, "New work")!.click());
  const form = document.querySelector('form[aria-label="New task"]')!;
  await act(async () =>
    type(form.querySelector<HTMLInputElement>('input[aria-label="Task title"]')!, "Left open"),
  );
  await act(async () => root.unmount());
  root = createRoot(container);
  await render();
  await act(async () => button(container, "New work")!.click());
  const reopened = document.querySelector('form[aria-label="New task"]')!;
  expect(reopened.querySelector<HTMLInputElement>('input[aria-label="Task title"]')!.value).toBe(
    "Left open",
  );
});

it("renders inline TaskDetail save errors inside the detail panel instead of the toolbar chip", async () => {
  host([task({ id: "t1", title: "Original title", status: "todo" })]);
  const normal = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command: string, args?: any) => {
    if (command === "remote_request" && args.method === "tasks.save") {
      throw new Error("Title cannot exceed 200 characters");
    }
    return normal(command, args);
  });
  await render();
  await act(async () => card("Original title").click());
  await act(async () => edit(panel()!).click());
  const detailForm = panel()!.querySelector("form")!;
  await act(async () => {
    type(detailForm.querySelector<HTMLInputElement>('input[aria-label="Title"]')!, "Updated title");
  });
  await act(async () => button(detailForm, "Save")!.click());
  expect(panel()!.textContent).toContain("Title cannot exceed 200 characters");
  expect(button(container, "Task action failed")).toBeUndefined();
});
