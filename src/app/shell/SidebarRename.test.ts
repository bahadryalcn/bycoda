// @vitest-environment happy-dom
import { act, createElement, StrictMode, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatSessionTitle, type Session } from "../../features/sessions/model/session";
import { saveHostSessionBinding } from "../../features/connections/model/sessionExecutionBinding";
import { formatReminderTime } from "../../features/sessions/model/sessionReminders";
import { SESSION_REMINDERS_CAPABILITY } from "../../shared/model/host-contracts/session-reminders";
import { HOVER_CARD_CLOSE_MS, TOOLTIP_DELAY_MS } from "../../shared/ui/Tooltip";
import { passTimeouts, tooltipText } from "../../shared/ui/testing/tooltipText.test-support";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Sidebar } from "./Sidebar";
import { pullRequestLinksQuery } from "../../features/pull-requests/public/sessionBadge";
import { saveExperimentalFeature } from "../../features/settings/public/experimentalFeatures";
import { setSessionDeletionStatus } from "../../features/sessions/model/sessionDeletionStatus";
import { loadSessionFolders } from "../../features/sessions/model/sessionFolders";
import {
  useProjectDiffStats,
  useProjectsDiffStats,
} from "../../features/source-control/hooks/useProjectDiffStats";
import { copyText } from "../../platform/tauri/clipboard";
import { registerAppConfirmHost, type AppConfirmRequest } from "../../shared/model/appConfirm";
import {
  DEFAULT_SESSION_LIST_DISPLAY,
  saveSessionListDisplay,
  type SessionListDensity,
} from "../../features/sessions/model/sessionListDisplay";

import { useLocalLifecycleMachine } from "../../features/sessions/hooks/useLocalLifecycleMachine";
import * as lifecycleClient from "../../features/sessions/model/sessionLifecycleClient";
import { setSessionLifecycleList } from "../../features/sessions/model/sessionLifecycleClient";
import * as connections from "../../features/connections/model/connections";
import { rememberRemoteProject } from "../../features/connections/model/remoteProjects";
import type { HostProject } from "../../features/connections/model/protocol";
import { describeActionFailure } from "../../features/connections/public/transientFailure";
import { registerFailurePolicy } from "../../shared/ui/reportFailure";
import { toast } from "../../shared/ui/ToastRegion";
import { searchWorkItemMentions } from "../../features/inbox/model/workItemMentionSearch";

vi.mock("../../features/inbox/model/workItemMentionSearch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/inbox/model/workItemMentionSearch")>()),
  searchWorkItemMentions: vi.fn(async () => []),
}));
vi.mock("../../features/sessions/hooks/useLocalLifecycleMachine", () => ({
  useLocalLifecycleMachine: vi.fn(() => undefined),
}));

// Keep native services out of these menu/input interaction tests.
vi.mock("../../features/source-control/hooks/useProjectDiffStats", () => ({
  useProjectDiffStats: vi.fn(() => null),
  useProjectsDiffStats: vi.fn(() => []),
}));
vi.mock("../../features/source-control/hooks/useProjectWorktrees", () => ({
  useProjectWorktrees: () => ({ data: undefined, refresh: async () => false }),
}));
vi.mock("../../features/source-control/hooks/useGitFileStatuses", () => ({
  useGitFileStatuses: () => ({ files: new Map(), dirs: new Map() }),
}));
vi.mock("./SidebarUpdate", () => ({ SidebarUpdateFooter: () => null }));
vi.mock("../../features/files/ui/FileTree", () => ({ FileTree: () => null }));
vi.mock("../../platform/tauri/clipboard", () => ({
  copyText: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../features/projects/model/projectData", () => ({
  projectSessionCount: vi.fn(async () => 0),
}));

let container: HTMLDivElement;
let root: Root;
let props: ComponentProps<typeof Sidebar>;

function render() {
  root.render(createElement(Sidebar, props));
}

function card(): HTMLElement {
  return container.querySelector('[data-session-card="session-1"]')!;
}

function listRow(id: string) {
  return container.querySelector<HTMLElement>(`[data-session-card="${id}"]`)?.closest("li");
}

/** A group header by its name; the name rides in the shared tooltip, not a native title. */
function folderButton(name: string, scope: ParentNode = container): HTMLButtonElement {
  return [...scope.querySelectorAll<HTMLButtonElement>("[data-folder-row]")].find(
    (button) => button.querySelector("[data-truncate]")?.textContent === name,
  )!;
}

/** A project picker row by its path (shown as name then parent folder); the full path rides
 *  in the shared tooltip, not a native title. */
function pickerRow(path: string, name?: string): HTMLButtonElement {
  const cut = path.lastIndexOf("/");
  const shown = `${name ?? path.slice(cut + 1)}${path.slice(0, cut)}`;
  return [
    ...document.querySelectorAll<HTMLButtonElement>('[aria-label="Project picker"] button'),
  ].find((button) => button.textContent?.trim().endsWith(shown))!;
}

it("updates the session badge when a question replaces an action approval", async () => {
  props.approvalSessionIds = new Set(["session-1"]);
  const agent = {
    id: "session-1",
    cwd: props.cwd,
    title: "Waiting session",
    harness: "codex" as const,
    activity: "Choose an option",
    needsApproval: true,
    done: false,
  };
  props.liveAgents = [{ ...agent, inputKind: "approval" }];
  await act(async () => render());
  expect(card().textContent).toContain("Need approval");

  props.liveAgents = [{ ...agent, inputKind: "question" }];
  await act(async () => render());
  expect(card().textContent).toContain("Question");
  expect(card().textContent).not.toContain("Need approval");
});

function renameInput(): HTMLInputElement {
  return container.querySelector("input:not([placeholder])")!;
}

function projectSearchInput(): HTMLInputElement | null {
  return document.querySelector('input[placeholder="Search projects…"]');
}

async function openProjectsFlyout() {
  const projects = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Projects and groups"]',
  )!;
  await act(async () => projects.click());
}

async function openProjectPicker() {
  const projects = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Projects and groups"]',
  );
  if (projects) await act(async () => projects.click());
  const picker = document.querySelector<HTMLButtonElement>('button[aria-label^="Switch project"]')!;
  await act(async () => picker.click());
}

function pressKey(target: HTMLElement, key: string) {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
  });
  act(() => target.dispatchEvent(event));
  return event;
}

function typeTitle(input: HTMLInputElement, title: string) {
  // Use the native setter so React sees a user change, not its own value write.
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, title);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function startRename() {
  act(() => {
    card().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  });
  const rename = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
    (item) => item.textContent?.startsWith("Rename"),
  )!;
  expect(rename.disabled).toBe(false);
  act(() => rename.click());
  return renameInput();
}

it("keeps dozens of folder targets inside Add to and adds the session to the chosen folder", () => {
  props.sessions = [
    ...props.sessions,
    ...Array.from({ length: 50 }, (_, index) => ({
      ...props.sessions[0],
      id: `existing-${index}`,
    })),
  ];
  localStorage.setItem(
    "bycoda.sessionFolders",
    JSON.stringify({
      "/workspace/project": Array.from({ length: 50 }, (_, index) => ({
        id: `group-${index}`,
        name: `Group ${index}`,
        sessionIds: [`existing-${index}`],
        collapsed: true,
      })),
    }),
  );
  act(render);
  act(() =>
    card().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
  );
  const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
  expect(menu.textContent).not.toContain("Group 49");
  const add = Array.from(menu.querySelectorAll<HTMLButtonElement>("button")).find(
    (button) => button.textContent === "Add to",
  )!;
  expect(add.getAttribute("aria-haspopup")).toBe("menu");
  act(() => add.click());
  const submenu = document.querySelector<HTMLElement>('[role="menu"][aria-label="Add to"]')!;
  expect(submenu.querySelectorAll('[role="menuitemcheckbox"]')).toHaveLength(50);
  const target = Array.from(submenu.querySelectorAll<HTMLButtonElement>("button")).find(
    (button) => button.textContent === "Group 49",
  )!;
  act(() => target.click());
  expect(
    loadSessionFolders("/workspace/project").find((folder) => folder.id === "group-49")?.sessionIds,
  ).toEqual(["existing-49", "session-1"]);
  expect(document.querySelector('[role="menu"]')).toBeNull();
});

// Deletion confirms through the in-app host; these tests drive it with a stubbed `confirm`.
let unregisterConfirmHost: (() => void) | undefined;
const registerConfirmStub = () => {
  unregisterConfirmHost = registerAppConfirmHost(async (request) =>
    Boolean(globalThis.confirm?.(request.fallbackText ?? request.message)),
  );
};

beforeEach(() => {
  registerConfirmStub();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(copyText).mockReset().mockResolvedValue(undefined);
  vi.mocked(useProjectDiffStats).mockReturnValue(null);
  vi.mocked(useProjectsDiffStats).mockReturnValue([]);
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
    clear: () => stored.clear(),
  });
  props = {
    cwd: "/workspace/project",
    open: true,
    sessions: [
      {
        id: "session-1",
        cwd: "/workspace/project",
        harness: "codex",
        model: "",
        runtimeMode: "supervised",
        title: formatSessionTitle("codex", "Original conversation"),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ],
    busySessionIds: new Set(["session-1"]),
    approvalSessionIds: new Set(),
    activeSessionId: "session-1",
    status: "idle",
    pending: false,
    tab: "sessions",
    filesSearchOpen: false,
    onSelectSession: vi.fn(),
    onRenameSession: vi.fn((id: string, title: string) => {
      props = {
        ...props,
        sessions: props.sessions.map((session) =>
          session.id === id
            ? { ...session, title: formatSessionTitle(session.harness, title) }
            : session,
        ),
      };
      render();
    }),
    onOpenFile: vi.fn(),
    onTabChange: vi.fn(),
    onFilesSearchOpenChange: vi.fn(),
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  unregisterConfirmHost?.();
  act(() => root.unmount());
  container.remove();
  saveSessionListDisplay(DEFAULT_SESSION_LIST_DISPLAY);
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("project rail visibility", () => {
  it.each(["pointerup", "pointercancel"])(
    "handles active session dragging outside: %s",
    async (endEvent) => {
      props.onPopOutSession = vi.fn();
      await act(async () => render());
      const handle = card();
      handle.setPointerCapture = vi.fn();
      handle.releasePointerCapture = vi.fn();
      vi.spyOn(document, "elementFromPoint").mockReturnValue(null);
      const emit = (target: EventTarget, type: string, clientX: number) =>
        act(() => {
          target.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              button: 0,
              pointerId: 1,
              clientX,
              clientY: 100,
            }),
          );
        });
      emit(handle, "pointerdown", 100);
      emit(window, "pointermove", window.innerWidth + 100);
      expect(document.documentElement.classList.contains("is-grabbing")).toBe(true);
      emit(window, endEvent, window.innerWidth + 100);
      if (endEvent === "pointerup") {
        expect(props.onPopOutSession).toHaveBeenCalledExactlyOnceWith(
          "session-1",
          expect.objectContaining({ clientX: window.innerWidth + 100 }),
        );
      } else {
        expect(props.onPopOutSession).not.toHaveBeenCalled();
      }
      expect(document.documentElement.classList.contains("is-grabbing")).toBe(false);
      act(() => handle.click());
      expect(props.onSelectSession).not.toHaveBeenCalled();
    },
  );
  it("keeps the mounted rail and its scroll state when collapsed", async () => {
    props = {
      ...props,
      recents: [{ path: "/workspace/project", openedAt: Date.now() }],
      projectRailOpen: true,
      compactProjectRail: false,
      onSelectProject: vi.fn(),
      onOpenProject: vi.fn(),
    };
    await act(async () => render());
    const rail = container.querySelector<HTMLElement>('nav[aria-label="Projects"]');
    expect(rail).not.toBeNull();
    rail!.scrollTop = 37;

    props = { ...props, projectRailOpen: false };
    await act(async () => render());
    expect(rail?.classList.contains("hidden")).toBe(true);

    props = { ...props, projectRailOpen: true };
    await act(async () => render());
    expect(container.querySelector('nav[aria-label="Projects"]')).toBe(rail);
    expect(rail?.scrollTop).toBe(37);
  });
});

describe("sidebar session multiselection", () => {
  it.each(["ctrlKey", "metaKey"] as const)(
    "resets the %s anchor after acting on another session's context menu",
    (modifier) => {
      props.sessions = [1, 2, 3, 4].map((n) => ({
        ...props.sessions[0],
        id: `session-${n}`,
        updatedAt: 100 - n,
      }));
      props.onPinSession = vi.fn();
      act(() => render());
      act(() =>
        container.querySelector('[data-session-card="session-3"]')!.dispatchEvent(
          new MouseEvent("click", {
            bubbles: true,
            [modifier]: true,
          }),
        ),
      );
      act(() =>
        container.querySelector('[data-session-card="session-2"]')!.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
      const pin = Array.from(
        document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ).find((item) => item.textContent === "Pin")!;
      act(() => pin.click());
      expect(props.onPinSession).toHaveBeenCalledWith("session-2", true);
      expect(container.querySelectorAll('[data-session-selected="true"]')).toHaveLength(0);

      act(() =>
        container.querySelector('[data-session-card="session-4"]')!.dispatchEvent(
          new MouseEvent("click", {
            bubbles: true,
            shiftKey: true,
          }),
        ),
      );
      expect(
        Array.from(container.querySelectorAll('[data-session-selected="true"]'), (el) =>
          el.getAttribute("data-session-card"),
        ),
      ).toEqual(["session-1", "session-2", "session-3", "session-4"]);
      expect(props.onSelectSession).not.toHaveBeenCalled();
    },
  );

  it("keeps active range anchor reachable when virtualization hides its row", () => {
    props.sessions = Array.from({ length: 80 }, (_, index) => ({
      ...props.sessions[0],
      id: `session-${index + 1}`,
      updatedAt: 100 - index,
    }));
    props.activeSessionId = "session-40";
    act(() => render());
    act(() =>
      container.querySelector('[data-session-card="session-1"]')!.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          shiftKey: true,
        }),
      ),
    );
    expect(
      container.querySelector('[data-session-card="session-1"][data-session-selected="true"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-session-card="session-40"][data-session-selected="true"]'),
    ).not.toBeNull();
    expect(container.querySelector("[data-session-bulk-bar]")?.textContent).toContain(
      "40 selected",
    );
    expect(container.querySelectorAll("[data-session-card]").length).toBeLessThan(32);
    expect(props.onSelectSession).not.toHaveBeenCalled();
  });

  it.each(["ctrlKey", "metaKey"] as const)(
    "starts the next range at the active session after %s clears the last selection",
    (modifier) => {
      props.sessions = [1, 2, 3, 4].map((n) => ({
        ...props.sessions[0],
        id: `session-${n}`,
        updatedAt: 100 - n,
      }));
      act(() => render());
      const thirdCard = container.querySelector<HTMLElement>('[data-session-card="session-3"]')!;
      for (let click = 0; click < 2; click++) {
        act(() =>
          thirdCard.dispatchEvent(
            new MouseEvent("click", {
              bubbles: true,
              [modifier]: true,
            }),
          ),
        );
        expect(container.querySelectorAll('[data-session-selected="true"]')).toHaveLength(
          click === 0 ? 1 : 0,
        );
      }
      act(() =>
        container.querySelector('[data-session-card="session-4"]')!.dispatchEvent(
          new MouseEvent("click", {
            bubbles: true,
            shiftKey: true,
          }),
        ),
      );
      expect(
        Array.from(container.querySelectorAll('[data-session-selected="true"]'), (el) =>
          el.getAttribute("data-session-card"),
        ),
      ).toEqual(["session-1", "session-2", "session-3", "session-4"]);
      expect(props.onSelectSession).not.toHaveBeenCalled();
    },
  );

  it("clears the previous session focus when Ctrl-clicking another session", () => {
    props.sessions = [1, 2].map((n) => ({
      ...props.sessions[0],
      id: `session-${n}`,
      updatedAt: 100 - n,
    }));
    props.onDeleteSession = vi.fn();
    act(() => render());
    const firstTitle = card().querySelector<HTMLElement>("[data-session-select]")!;
    const secondTitle = container.querySelector<HTMLElement>('[data-session-select="session-2"]')!;
    act(() => firstTitle.focus());
    act(() => {
      secondTitle.dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          cancelable: true,
          button: 0,
          ctrlKey: true,
        }),
      );
      secondTitle.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          ctrlKey: true,
        }),
      );
    });
    expect(card().getAttribute("data-session-selected")).toBeNull();
    expect(secondTitle.closest("[data-session-card]")!.getAttribute("data-session-selected")).toBe(
      "true",
    );
    expect(props.onSelectSession).not.toHaveBeenCalled();
    pressKey(document.activeElement as HTMLElement, "Delete");
    expect(props.onDeleteSession).not.toHaveBeenCalled();
    pressKey(document.activeElement as HTMLElement, "F2");
    expect(renameInput()).toBeNull();
    expect(document.activeElement).not.toBe(firstTitle);
    expect(document.activeElement).not.toBe(secondTitle);
  });

  it("keeps Shift-click selection free of title focus while preserving keyboard focus", () => {
    act(() => render());
    const title = card().querySelector<HTMLElement>("[data-session-select]")!;
    act(() => title.focus());
    expect(document.activeElement).toBe(title);
    const mouseDown = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
      shiftKey: true,
      button: 0,
    });
    act(() => title.dispatchEvent(mouseDown));
    expect(mouseDown.defaultPrevented).toBe(true);
    expect(document.activeElement).not.toBe(title);
    act(() =>
      title.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          shiftKey: true,
        }),
      ),
    );
    expect(card().getAttribute("data-session-selected")).toBe("true");
    expect(props.onSelectSession).not.toHaveBeenCalled();
    act(() => title.focus());
    expect(document.activeElement).toBe(title);
    pressKey(title, "Enter");
    expect(card().getAttribute("data-session-selected")).not.toBe("true");
    expect(props.onSelectSession).not.toHaveBeenCalled();
    pressKey(title, "Escape");
    pressKey(title, "Enter");
    expect(props.onSelectSession).toHaveBeenCalledWith("session-1", { keepOpen: false });
  });

  it("selects the visible range from a plain click with Shift-click", () => {
    props.sessions = [1, 2, 3, 4].map((n) => ({
      ...props.sessions[0],
      id: `session-${n}`,
      updatedAt: 100 - n,
    }));
    act(() => render());
    act(() => card().click());
    act(() =>
      container
        .querySelector('[data-session-card="session-3"]')!
        .dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })),
    );
    expect(
      Array.from(container.querySelectorAll('[data-session-selected="true"]'), (el) =>
        el.getAttribute("data-session-card"),
      ),
    ).toEqual(["session-1", "session-2", "session-3"]);
    expect(props.onSelectSession).toHaveBeenCalledTimes(1);
  });

  it("creates a folder containing the Ctrl-clicked sessions without opening them", () => {
    props.sessions = [1, 2, 3].map((n) => ({
      ...props.sessions[0],
      id: `session-${n}`,
      updatedAt: 100 - n,
    }));
    act(() => render());
    for (const id of ["session-1", "session-3"]) {
      act(() =>
        container
          .querySelector(`[data-session-card="${id}"]`)!
          .dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true })),
      );
    }
    expect(props.onSelectSession).not.toHaveBeenCalled();
    expect(container.querySelectorAll('[data-session-selected="true"]')).toHaveLength(2);
    act(() =>
      card().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    const newFolder = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "New folder")!;
    act(() => newFolder.click());
    expect(loadSessionFolders(props.cwd)[0].sessionIds).toEqual(["session-1", "session-3"]);
  });
});

describe("sidebar session bulk actions", () => {
  it("explains and enforces the side-by-side limit before dispatching an oversized selection", () => {
    props.onOpenSessionsSideBySide = vi.fn();
    props.sessions = Array.from({ length: 10 }, (_, index) => ({
      ...props.sessions[0],
      id: `session-${index + 1}`,
      updatedAt: 100 - index,
    }));
    act(() => render());
    for (const session of props.sessions) clickCard(session.id, { ctrlKey: true });
    act(() =>
      card().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    const item = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
      (entry) => entry.textContent?.includes("Open Side by Side"),
    )!;
    expect(item.disabled).toBe(true);
    expect(item.textContent).toContain("Select at most 9 sessions");
    act(() => item.click());
    expect(props.onOpenSessionsSideBySide).not.toHaveBeenCalled();
  });
  const selectedIds = () =>
    Array.from(container.querySelectorAll('[data-session-selected="true"]'), (el) =>
      el.getAttribute("data-session-card"),
    );
  const bar = () => container.querySelector<HTMLElement>("[data-session-bulk-bar]");
  const barButton = (label: string) =>
    Array.from(bar()!.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent === label || button.getAttribute("aria-label") === label,
    )!;
  const clickCard = (id: string, init: MouseEventInit = {}) =>
    act(() =>
      container
        .querySelector(`[data-session-card="${id}"]`)!
        .dispatchEvent(new MouseEvent("click", { bubbles: true, ...init })),
    );

  beforeEach(() => {
    props.sessions = [1, 2, 3].map((n) => ({
      ...props.sessions[0],
      id: `session-${n}`,
      updatedAt: 100 - n,
    }));
  });

  it("toggles rows with plain clicks in selection mode and leaves it on Escape", () => {
    act(() => render());
    expect(bar()).toBeNull();
    act(() =>
      container.querySelector<HTMLElement>('[data-session-tools] [aria-label="View"]')!.click(),
    );
    act(() => document.querySelector<HTMLElement>('[data-view-action="select"]')!.click());
    expect(container.querySelectorAll("[data-session-checkbox]")).toHaveLength(3);
    clickCard("session-2");
    clickCard("session-3");
    clickCard("session-2");
    expect(selectedIds()).toEqual(["session-3"]);
    expect(props.onSelectSession).not.toHaveBeenCalled();
    expect(bar()!.textContent).toContain("1 selected");

    act(() => barButton("Select all").click());
    expect(selectedIds()).toEqual(["session-1", "session-2", "session-3"]);

    pressKey(document.body, "Escape");
    expect(selectedIds()).toEqual([]);
    expect(bar()).toBeNull();
    expect(container.querySelector("[data-session-checkbox]")).toBeNull();
  });

  it("enters selection mode from the row menu and selects all with the shortcut", () => {
    act(() => render());
    act(() =>
      card().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    const select = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "Select")!;
    act(() => select.click());
    expect(selectedIds()).toEqual(["session-1"]);
    expect(container.querySelector("[data-session-checkbox]")).not.toBeNull();

    const event = new KeyboardEvent("keydown", {
      key: "a",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => document.body.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
    expect(selectedIds()).toEqual(["session-1", "session-2", "session-3"]);
  });

  it("settles, un-settles, and handles mixed selections from the bulk bar and context menu", async () => {
    vi.mocked(useLocalLifecycleMachine).mockReturnValue("local");
    const settledAt = Date.now();
    setSessionLifecycleList({
      records: [{ sessionId: "session-3", state: "settled", participants: [], settledAt }],
      autoSettle: { afterDays: 3 },
    });
    const client = lifecycleClient.sessionLifecycleClient("local");
    const settle = vi.spyOn(client, "settle").mockImplementation(async (sessionId) => ({
      sessionId,
      state: "settled",
      participants: [],
      settledAt,
    }));
    const unsettle = vi.spyOn(client, "unsettle").mockImplementation(async (sessionId) => ({
      sessionId,
      state: "active",
      participants: [],
    }));
    vi.spyOn(lifecycleClient, "sessionLifecycleClient").mockReturnValue(client);
    props.busySessionIds = new Set();
    try {
      await act(async () => render());
      // Select two active sessions -> bulk bar offers Settle only.
      clickCard("session-1", { ctrlKey: true });
      clickCard("session-2", { ctrlKey: true });
      expect(barButton("Settle selected")).toBeDefined();
      expect(barButton("Un-settle selected")).toBeUndefined();
      await act(async () => barButton("Settle selected").click());
      expect(settle).toHaveBeenCalledWith("session-1", false);
      expect(settle).toHaveBeenCalledWith("session-2", false);
      expect(settle).toHaveBeenCalledTimes(2);

      // Expand the Settled shelf and select two settled sessions -> bulk bar & menu offer Un-settle.
      const shelf = container.querySelector<HTMLElement>("[data-settled-sessions]")!;
      await act(async () => shelf.querySelector<HTMLButtonElement>("button")!.click());
      clickCard("session-1", { ctrlKey: true });
      clickCard("session-2", { ctrlKey: true });
      expect(barButton("Un-settle selected")).toBeDefined();
      expect(barButton("Settle selected")).toBeUndefined();
      act(() =>
        container
          .querySelector('[data-session-card="session-1"]')!
          .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
      );
      const menuLabels = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(
        (item) => item.textContent,
      );
      expect(menuLabels).toContain("Un-settle");
      expect(menuLabels).not.toContain("Settle");
      // Escape closes the menu while keeping the selection active; now un-settle via the bulk bar.
      pressKey(document.body, "Escape");
      await act(async () => barButton("Un-settle selected").click());
      expect(unsettle).toHaveBeenCalledWith("session-1");
      expect(unsettle).toHaveBeenCalledWith("session-2");
      expect(unsettle).toHaveBeenCalledTimes(2);

      // Mixed selection (active session-1 + settled session-3) offers both Settle and Un-settle.
      clickCard("session-3", { ctrlKey: true });
      expect(barButton("Settle selected")).toBeDefined();
      expect(barButton("Un-settle selected")).toBeDefined();
      unsettle.mockClear();
      await act(async () => barButton("Un-settle selected").click());
      expect(unsettle).toHaveBeenCalledExactlyOnceWith("session-3");
    } finally {
      vi.mocked(useLocalLifecycleMachine).mockReturnValue(undefined);
    }
  });

  it.each([false, true])(
    "starts Shift selection at the active tab after navigation (All sessions %s)",
    async (global) => {
      props.busySessionIds = new Set();
      props.sessions = [1, 2, 3, 4].map((n) => ({
        ...props.sessions[0],
        id: `session-${n}`,
        updatedAt: Date.now() - n * 1000,
      }));
      props.lastSessionsOpen = global;
      if (global) {
        props.lastSessionsData = {
          rows: props.sessions.map((row, i) =>
            i === 2 ? { ...row, cwd: "/workspace/other" } : row,
          ),
          loading: false,
          error: null,
          refresh: vi.fn(),
        };
      }
      await act(async () => render());
      if (!global) clickCard("session-1");
      props.activeSessionId = "session-2";
      await act(async () => render());
      clickCard("session-4", { shiftKey: true });
      expect(selectedIds()).toEqual(["session-2", "session-3", "session-4"]);
    },
  );

  it("bulk settles and un-settles selected rows in All sessions view", async () => {
    vi.mocked(useLocalLifecycleMachine).mockReturnValue("local");
    const settledAt = Date.now();
    setSessionLifecycleList({ records: [], autoSettle: { afterDays: 3 } });
    const client = lifecycleClient.sessionLifecycleClient("local");
    const settle = vi.spyOn(client, "settle").mockImplementation(async (sessionId) => ({
      sessionId,
      state: "settled",
      participants: [],
      settledAt,
    }));
    const unsettle = vi.spyOn(client, "unsettle").mockImplementation(async (sessionId) => ({
      sessionId,
      state: "active",
      participants: [],
    }));
    vi.spyOn(lifecycleClient, "sessionLifecycleClient").mockReturnValue(client);
    props.busySessionIds = new Set();
    props.lastSessionsOpen = true;
    props.lastSessionsData = {
      rows: [
        { ...props.sessions[0], id: "g-1", cwd: "/workspace/a", title: "Alpha" },
        { ...props.sessions[0], id: "g-2", cwd: "/workspace/b", title: "Beta" },
      ],
      loading: false,
      error: null,
      refresh: vi.fn(),
    };
    try {
      await act(async () => render());
      clickCard("g-1", { ctrlKey: true });
      clickCard("g-2", { ctrlKey: true });
      expect(barButton("Settle selected")).toBeDefined();
      await act(async () => barButton("Settle selected").click());
      expect(settle).toHaveBeenCalledWith("g-1", false);
      expect(settle).toHaveBeenCalledWith("g-2", false);

      const shelf = container.querySelector<HTMLElement>("[data-settled-sessions]")!;
      await act(async () => shelf.querySelector<HTMLButtonElement>("button")!.click());
      clickCard("g-1", { ctrlKey: true });
      clickCard("g-2", { ctrlKey: true });
      expect(barButton("Un-settle selected")).toBeDefined();
      await act(async () => barButton("Un-settle selected").click());
      expect(unsettle).toHaveBeenCalledWith("g-1");
      expect(unsettle).toHaveBeenCalledWith("g-2");
    } finally {
      vi.mocked(useLocalLifecycleMachine).mockReturnValue(undefined);
    }
  });

  it("deletes the selection after one confirmation, skipping running sessions and reporting failures", async () => {
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    props.onDeleteSession = vi.fn();
    props.onDeleteSessionNow = vi.fn(async (id: string) => {
      if (id === "session-2") throw new Error("disk full");
      return true;
    });
    act(() => render());
    clickCard("session-1", { ctrlKey: true });
    clickCard("session-3", { shiftKey: true });
    expect(bar()!.textContent).toContain("3 selected");

    await act(async () => barButton("Delete selected").click());
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith(
      "Delete 2 conversations?\n\n2 conversations and their history will be permanently deleted. This can’t be undone. 1 running conversation will be skipped.",
    );
    expect(vi.mocked(props.onDeleteSessionNow).mock.calls).toEqual([["session-2"], ["session-3"]]);
    expect(props.onDeleteSession).not.toHaveBeenCalled();
    expect(
      document
        .querySelector("[data-session-delete-status]")
        ?.closest("[role]")
        ?.getAttribute("role"),
    ).toBe("alert");
    expect(document.querySelector("[data-session-delete-status]")?.textContent).toContain(
      "1 conversation deleted. 1 running conversation was skipped. 1 conversation could not be deleted: disk full.",
    );
    expect(selectedIds()).toEqual(["session-1", "session-2"]);
    vi.useFakeTimers();
    act(() => vi.advanceTimersByTime(10_000));
    expect(document.querySelector("[data-session-delete-status]")).not.toBeNull();
  });

  it("shows progress for a slow deletion, prevents repeats, then confirms success and empty state", async () => {
    vi.stubGlobal(
      "confirm",
      vi.fn(() => true),
    );
    props.busySessionIds = new Set();
    props.onDeleteSession = vi.fn();
    let finish!: (value: boolean) => void;
    const delayed = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    props.onDeleteSessionNow = vi.fn(async (id: string) => {
      if (id === "session-1") {
        const status = {
          sessionId: id,
          cwd: props.cwd,
          title: "Original conversation",
          stage: "deleting" as const,
          startedAt: Date.now(),
        };
        setSessionDeletionStatus(status);
        await delayed;
        setSessionDeletionStatus({ ...status, outcome: "deleted" });
      }
      props = {
        ...props,
        sessions: props.sessions.filter((session) => session.id !== id),
      };
      render();
      return true;
    });
    act(() => render());
    clickCard("session-1", { ctrlKey: true });
    clickCard("session-3", { shiftKey: true });
    await act(async () => barButton("Delete selected").click());
    expect(container.querySelectorAll("[data-session-delete-status]")).toHaveLength(1);
    expect(container.querySelector("[data-session-deletion-detail]")).toBeNull();
    const notice = container.querySelector("[data-session-delete-status]");
    expect(notice?.textContent).toContain("Original conversation");
    expect(notice?.textContent).toContain("0/3");
    expect(barButton("Deleting… selected").getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      pressKey(document.body, "Delete");
    });
    expect(props.onDeleteSessionNow).toHaveBeenCalledTimes(1);
    vi.useFakeTimers();
    await act(async () => {
      finish(true);
    });
    expect(container.textContent).not.toContain("Deleting conversations…");
    expect(document.querySelector("[data-session-delete-status]")?.textContent).toContain(
      "3 conversations deleted.",
    );
    // An emptied list is blank; the confirmation above is the only feedback.
    expect(container.querySelectorAll("[data-session-card]")).toHaveLength(0);
    expect(selectedIds()).toEqual([]);
    act(() => vi.advanceTimersByTime(9_999));
    expect(document.querySelector("[data-session-delete-status]")).not.toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(document.querySelector("[data-session-delete-status]")).toBeNull();
  });

  it("restarts the ten-second timer for an identical result and supports manual dismissal", async () => {
    props.onDeleteSession = vi.fn();
    vi.useFakeTimers();
    vi.stubGlobal(
      "confirm",
      vi.fn(() => true),
    );
    props.busySessionIds = new Set();
    props.onDeleteSessionNow = vi.fn(async () => true);
    act(() => render());
    clickCard("session-2", { ctrlKey: true });
    await act(async () => barButton("Delete selected").click());
    act(() => vi.advanceTimersByTime(9_000));
    clickCard("session-3", { ctrlKey: true });
    await act(async () => barButton("Delete selected").click());
    act(() => vi.advanceTimersByTime(1_000));
    const notice = document.querySelector("[data-session-delete-status]");
    expect(notice?.textContent).toBe("1 conversation deleted.");
    const close = notice
      ?.closest("[role]")
      ?.querySelector<HTMLButtonElement>('button[aria-label="Dismiss notice"]');
    expect(close).not.toBeNull();
    act(() => close!.click());
    expect(document.querySelector("[data-session-delete-status]")).toBeNull();
    act(() => vi.advanceTimersByTime(10_000));
    expect(document.querySelector("[data-session-delete-status]")).toBeNull();
  });

  it("keeps skipped conversations visible after ten seconds even without failures", async () => {
    props.onDeleteSession = vi.fn();
    vi.useFakeTimers();
    vi.stubGlobal(
      "confirm",
      vi.fn(() => true),
    );
    props.onDeleteSessionNow = vi.fn(async () => true);
    act(() => render());
    clickCard("session-1", { ctrlKey: true });
    clickCard("session-2", { ctrlKey: true });
    await act(async () => barButton("Delete selected").click());
    act(() => vi.advanceTimersByTime(10_000));
    expect(document.querySelector("[data-session-delete-status]")?.textContent).toContain(
      "1 conversation deleted. 1 running conversation was skipped.",
    );
  });

  it("shows local loading and load failure before empty state", async () => {
    props = { ...props, sessions: [], pending: true };
    act(() => render());
    expect(container.textContent).toContain("Loading sessions…");
    expect(container.textContent).not.toContain("No sessions");
    const onRetryHistory = vi.fn();
    props = { ...props, pending: false, status: "error", onRetryHistory };
    act(() => render());
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn’t load sessions",
    );
    expect(container.textContent).not.toContain("No sessions");
    const retry = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Retry",
    );
    expect(retry).toBeTruthy();
    act(() => retry!.click());
    expect(onRetryHistory).toHaveBeenCalledTimes(1);
  });

  it("keeps remote no-project sessions visible in No project alongside the load failure notice", async () => {
    props = {
      ...props,
      cwd: "~",
      sessions: [],
      lastSessionsRemoteRows: [
        {
          project: "remote://office/../bycoda-projectless-sessions",
          fresh: true,
          session: {
            id: "remote-no-project",
            projectId: "bycoda-projectless-sessions",
            cwd: "~",
            harness: "codex",
            model: "gpt-5.4",
            runtimeMode: "supervised",
            title: "Remote no-project chat",
            status: "idle",
            revision: 1,
            createdAt: 100,
            updatedAt: 100,
          },
        },
      ],
      pending: false,
      status: "error",
      onRetryHistory: vi.fn(),
    };
    act(() => render());
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn’t load sessions",
    );
    expect(container.textContent).toContain("Remote no-project chat");
  });

  it("asks before deleting the selection with the Delete key", async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    props.busySessionIds = new Set();
    props.onDeleteSession = vi.fn();
    props.onDeleteSessionNow = vi.fn(async () => true);
    act(() => render());
    clickCard("session-2", { ctrlKey: true });
    clickCard("session-3", { ctrlKey: true });

    await act(async () => {
      pressKey(document.body, "Delete");
    });
    expect(confirm).toHaveBeenCalledWith(
      "Delete 2 conversations?\n\n2 conversations and their history will be permanently deleted. This can’t be undone.",
    );
    expect(props.onDeleteSessionNow).not.toHaveBeenCalled();
    expect(selectedIds()).toEqual(["session-2", "session-3"]);
  });

  it("asks once in the shared dialog with the count, the skipped running session and a danger action", async () => {
    const request = vi.fn<(request: AppConfirmRequest) => Promise<boolean>>(async () => false);
    const unregister = registerAppConfirmHost(request);
    try {
      props.onDeleteSession = vi.fn();
      props.onDeleteSessionNow = vi.fn(async () => true);
      act(() => render());
      clickCard("session-1", { ctrlKey: true });
      clickCard("session-3", { shiftKey: true });
      await act(async () => barButton("Delete selected").click());
      expect(request).toHaveBeenCalledTimes(1);
      expect(request.mock.calls[0]![0]).toMatchObject({
        title: "Delete 2 conversations?",
        confirmLabel: "Delete 2 conversations",
        tone: "danger",
      });
      expect(request.mock.calls[0]![0].message).toContain("permanently deleted");
      expect(request.mock.calls[0]![0].message).toContain(
        "1 running conversation will be skipped.",
      );
      // Declining deletes nothing and keeps the selection.
      expect(props.onDeleteSessionNow).not.toHaveBeenCalled();
      expect(selectedIds()).toEqual(["session-1", "session-2", "session-3"]);
    } finally {
      unregister();
    }
  });
});

describe("sidebar session IDs", () => {
  function openCopyIdMenu(sessionId: string) {
    act(() => {
      container
        .querySelector(`[data-session-card="${sessionId}"]`)!
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    const trigger = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "Copy")!;
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    act(() => trigger.click());
    return document.querySelector<HTMLElement>('[role="menu"][aria-label="Copy"]')!;
  }

  it.each(["Harness session ID", "bycoda session ID"])(
    "shows selectable ID and retries after %s clipboard failure",
    async (label) => {
      props.sessions = [{ ...props.sessions[0], providerSessionId: "provider-identity" }];
      vi.mocked(copyText).mockRejectedValueOnce(new Error("Clipboard unavailable"));
      act(() => render());
      const menu = openCopyIdMenu("session-1");
      const item = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
        (button) => button.textContent === label,
      )!;
      await act(async () => item.click());
      const dialog = document.querySelector('[role="dialog"]')!;
      // The dialog itself is the feedback for the first failure: no separate error line.
      expect(dialog.textContent).not.toContain("Could not copy the session ID");
      const field = dialog.querySelector<HTMLInputElement>('input[aria-label="Session ID"]')!;
      expect(field.value).toBe(label === "Harness session ID" ? "provider-identity" : "session-1");
      expect(field.readOnly).toBe(true);
      const retry = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent === "Copy",
      )!;
      await act(async () => retry.click());
      expect(copyText).toHaveBeenLastCalledWith(field.value);
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    },
  );

  it("copies either ID from the right-clicked session", async () => {
    props.sessions = [
      { ...props.sessions[0], providerSessionId: "harness-session-1" },
      {
        ...props.sessions[0],
        id: "session-2",
        providerSessionId: "harness-session-2",
        updatedAt: props.sessions[0].updatedAt - 1,
      },
    ];
    act(() => render());
    const harnessMenu = openCopyIdMenu("session-2");
    const copyHarnessId = Array.from(
      harnessMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "Harness session ID")!;
    expect(copyHarnessId.disabled).toBe(false);
    await act(async () => copyHarnessId.click());
    expect(copyText).toHaveBeenNthCalledWith(1, "harness-session-2");

    const bycodaMenu = openCopyIdMenu("session-2");
    const copyBycodaId = Array.from(
      bycodaMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "bycoda session ID")!;
    expect(copyBycodaId.disabled).toBe(false);
    await act(async () => copyBycodaId.click());
    expect(copyText).toHaveBeenNthCalledWith(2, "session-2");
  });

  it("keeps the Bycoda ID available before the harness supplies an ID", async () => {
    act(() => render());
    const copyMenu = openCopyIdMenu("session-1");
    const copyHarnessId = Array.from(
      copyMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "Harness session ID")!;
    const copyBycodaId = Array.from(
      copyMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "bycoda session ID")!;
    expect(copyHarnessId.disabled).toBe(true);
    expect(copyBycodaId.disabled).toBe(false);
    await act(async () => copyBycodaId.click());
    expect(copyText).toHaveBeenCalledExactlyOnceWith("session-1");
  });
});

describe("sidebar session rename", () => {
  it("edits the title inside its existing project and status row", () => {
    // The branch line belongs to the two-line row; the default row is one line.
    saveSessionListDisplay({ ...DEFAULT_SESSION_LIST_DISPLAY, density: "standard" });
    props.sessions = [{ ...props.sessions[0], branch: "fix/title" }];
    act(render);
    const row = card();
    const list = container.querySelector("[data-session-list]");
    const header = row.querySelector("[data-session-row-header]")!;
    const status = header.querySelector("[data-session-working-badge]")!;
    const branch = row.querySelector("[data-session-row-branch]")!;
    expect(list?.contains(row)).toBe(true);
    expect(status.textContent).toContain("Working");
    expect(branch.textContent).toContain("fix/title");
    const input = startRename();
    expect(card()).toBe(row);
    expect(row.closest("[data-session-list]")).toBe(list);
    expect(header.querySelector("[data-session-working-badge]")).toBe(status);
    expect(row.querySelector("[data-session-row-branch]")).toBe(branch);
    expect(header.querySelector("[data-session-rename]")?.contains(input)).toBe(true);
    act(() => input.click());
    expect(props.onSelectSession).not.toHaveBeenCalled();
    expect(renameInput()).toBe(input);
    typeTitle(input, "日本語の題名");
    act(() =>
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }),
      ),
    );
    expect(props.onRenameSession).not.toHaveBeenCalled();
    pressKey(input, "Escape");
  });

  it("regenerates below Rename, prevents duplicate requests and keeps a retry on its row", async () => {
    let reject!: (reason: Error) => void;
    const regenerate = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, fail) => {
            reject = fail;
          }),
      )
      .mockResolvedValueOnce(undefined);
    props.onRegenerateSessionTitle = regenerate;
    act(render);
    const openMenu = () => {
      act(() =>
        card().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
      );
      return [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    };
    let items = openMenu();
    const index = items.findIndex((item) => item.textContent?.startsWith("Rename"));
    expect(items[index + 1].textContent).toBe("Regenerate title");
    await act(async () => items[index + 1].click());
    expect(regenerate).toHaveBeenCalledExactlyOnceWith("session-1", "/workspace/project");
    expect(card().textContent).toContain("Regenerating title…");
    expect(card().textContent).toContain("Original conversation");
    items = openMenu();
    expect(items.find((item) => item.textContent === "Regenerate title")?.disabled).toBe(true);
    await act(async () => reject(new Error("Provider unavailable")));
    expect(card().querySelector('[role="alert"]')?.textContent).toContain(
      "Could not regenerate title",
    );
    await act(async () =>
      card()
        .querySelector<HTMLButtonElement>('[aria-label="Details: Could not regenerate title"]')!
        .click(),
    );
    expect(document.body.textContent).toContain("Provider unavailable");
    act(() =>
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    const retry = [...card().querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Retry",
    )!;
    await act(async () => retry.click());
    expect(regenerate).toHaveBeenCalledTimes(2);
    expect(card().querySelector('[role="alert"]')).toBeNull();
    expect(props.onSelectSession).not.toHaveBeenCalled();
  });

  it("lets the user dismiss a failed title regeneration error without selecting the row", async () => {
    props.onRegenerateSessionTitle = vi.fn().mockRejectedValueOnce(new Error("RPC_WS_DEADLINE"));
    act(render);
    act(() =>
      card().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    const item = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (entry) => entry.textContent === "Regenerate title",
    )!;
    await act(async () => item.click());
    expect(card().querySelector('[role="alert"]')?.textContent).toContain(
      "Could not regenerate title",
    );
    const dismiss = [...card().querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Dismiss",
    )!;
    await act(async () => dismiss.click());
    expect(card().querySelector('[role="alert"]')).toBeNull();
    expect(props.onSelectSession).not.toHaveBeenCalled();
  });

  it("keeps a rejected async rename draft visible and allows retry", async () => {
    const commit = props.onRenameSession!;
    const rename = vi
      .fn()
      .mockRejectedValueOnce(new Error("Disk unavailable"))
      .mockImplementationOnce(commit);
    props.onRenameSession = rename;
    act(() => render());
    const input = startRename();
    typeTitle(input, "Retry this name");
    await act(async () => {
      pressKey(input, "Enter");
    });
    expect(renameInput()).toBe(input);
    expect(input.value).toBe("Retry this name");
    expect(input.disabled).toBe(false);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not rename session",
    );
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Details: Could not rename session"]')!
        .click(),
    );
    expect(document.body.textContent).toContain("Disk unavailable");
    await act(async () => {
      pressKey(input, "Enter");
    });
    expect(rename).toHaveBeenCalledTimes(2);
    expect(renameInput()).toBeNull();
    expect(card().textContent).toContain("Retry this name");
  });

  it.each(["idle", "working", "needs approval"])(
    "renames from the menu and restores navigation (status=%s)",
    (status) => {
      if (status === "idle") props.busySessionIds = new Set();
      if (status === "needs approval") {
        props.approvalSessionIds = new Set(["session-1"]);
      }
      act(() => render());
      const input = startRename();

      expect(input.disabled).toBe(false);
      expect(document.activeElement === input).toBe(true);
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(input.value.length);
      typeTitle(input, "  Renamed conversation  ");
      expect(pressKey(input, "Enter").defaultPrevented).toBe(true);

      expect(props.onRenameSession).toHaveBeenCalledExactlyOnceWith(
        "session-1",
        "Renamed conversation",
      );
      expect(renameInput()).toBeNull();
      expect(card().textContent).toContain("Renamed conversation");
      act(() => card().click());
      expect(props.onSelectSession).toHaveBeenCalledWith("session-1", { keepOpen: false });
    },
  );

  it("allows F2 to rename a working conversation", () => {
    act(() => render());
    pressKey(card().querySelector("[data-session-select]")!, "F2");
    const input = renameInput();
    expect(input.disabled).toBe(false);
    expect(document.activeElement === input).toBe(true);
    typeTitle(input, "Keyboard rename");
    pressKey(input, "Enter");
    expect(props.onRenameSession).toHaveBeenCalledExactlyOnceWith("session-1", "Keyboard rename");
  });

  // The Host rejects a title change for a chat it has not created ("Send the first message
  // before changing this conversation."), so the chat must not offer Rename at all.
  describe("a chat the Host has not created yet", () => {
    function addUnsentChat(created: boolean) {
      const id = created ? "created-chat" : "unsent-chat";
      props.sessions = [
        ...props.sessions,
        { ...props.sessions[0]!, id, title: formatSessionTitle("codex", "Draft chat") },
      ];
      saveHostSessionBinding({ id } as Session, {
        kind: "local-host",
        machineId: "local",
        environmentId: "home",
        projectId: "project",
        sessionId: id,
        authorityGeneration: null,
        created,
      });
      return id;
    }
    const chatCard = (id: string) =>
      container.querySelector<HTMLElement>(`[data-session-card="${id}"]`)!;
    const menuItems = (id: string) => {
      act(() => {
        chatCard(id).dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
        );
      });
      return Array.from(document.querySelectorAll('[role="menuitem"]')).map(
        (item) => item.textContent ?? "",
      );
    };

    it("offers no Rename in its menu and ignores F2", () => {
      const id = addUnsentChat(false);
      act(() => render());
      const items = menuItems(id);
      expect(items.length).toBeGreaterThan(0);
      expect(items.some((item) => item.startsWith("Rename"))).toBe(false);
      act(() =>
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
      );
      pressKey(chatCard(id).querySelector("[data-session-select]")!, "F2");
      expect(renameInput()).toBeNull();
    });

    it("still offers Rename once the Host has created the chat", () => {
      const id = addUnsentChat(true);
      act(() => render());
      expect(menuItems(id).some((item) => item.startsWith("Rename"))).toBe(true);
    });
  });

  it("prefetches after a deliberate hover and immediately on press", () => {
    vi.useFakeTimers();
    props.onPrefetchSession = vi.fn();
    act(() => render());

    act(() => {
      card().dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
      vi.advanceTimersByTime(119);
    });
    expect(props.onPrefetchSession).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(1));
    expect(props.onPrefetchSession).toHaveBeenCalledExactlyOnceWith("session-1");

    act(() => {
      card().dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
      card().dispatchEvent(new MouseEvent("pointerout", { bubbles: true }));
      vi.advanceTimersByTime(120);
    });
    expect(props.onPrefetchSession).toHaveBeenCalledTimes(1);

    act(() => {
      card().dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    });
    expect(props.onPrefetchSession).toHaveBeenCalledTimes(2);
  });

  it("cancels with Escape while the agent is working", () => {
    act(() => render());
    const input = startRename();
    expect(document.activeElement === input).toBe(true);
    typeTitle(input, "Discard this name");
    expect(pressKey(input, "Escape").defaultPrevented).toBe(true);
    expect(props.onRenameSession).not.toHaveBeenCalled();
    expect(renameInput()).toBeNull();
    expect(card().textContent).toContain("Original conversation");
  });

  it("commits once on blur while the agent is working", () => {
    act(() => render());
    const input = startRename();
    expect(document.activeElement === input).toBe(true);
    typeTitle(input, "  Saved on blur  ");
    act(() => input.blur());
    expect(props.onRenameSession).toHaveBeenCalledExactlyOnceWith("session-1", "Saved on blur");
    expect(renameInput()).toBeNull();
  });

  it("cancels an empty name without trapping the conversation in the editor", () => {
    act(() => render());
    const input = startRename();
    expect(document.activeElement === input).toBe(true);
    typeTitle(input, "   ");
    pressKey(input, "Enter");
    expect(props.onRenameSession).not.toHaveBeenCalled();
    expect(renameInput()).toBeNull();
    expect(card().textContent).toContain("Original conversation");
  });

  it("keeps an in-progress rename editable when a turn starts", () => {
    props.busySessionIds = new Set();
    act(() => render());
    const input = startRename();
    typeTitle(input, "My draft title");

    props = { ...props, busySessionIds: new Set(["session-1"]) };
    act(() => render());
    expect(renameInput()).toBe(input);
    expect(input.disabled).toBe(false);
    expect(document.activeElement === input).toBe(true);
    expect(input.value).toBe("My draft title");
    pressKey(input, "Enter");
    expect(props.onRenameSession).toHaveBeenCalledExactlyOnceWith("session-1", "My draft title");
  });
});

describe("sidebar project picker", () => {
  it("focuses the project search input when opened", async () => {
    // Hold animation frames so the deferred focus retry runs on demand.
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    props.onSelectProject = vi.fn();
    await act(async () => render());

    const trigger = container.querySelector<HTMLButtonElement>('[aria-label^="Switch project"]')!;
    act(() => trigger.click());

    const input = projectSearchInput();
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);

    // Focus lost before the next frame is restored by the retry.
    act(() => input!.blur());
    expect(document.activeElement).not.toBe(input);
    // Other sidebar parts may also wait for a frame; the retry is among them.
    expect(frames.length).toBeGreaterThan(0);
    act(() => frames.forEach((frame) => frame(0)));
    expect(document.activeElement).toBe(input);
  });
});

describe("sidebar new session rows", () => {
  it("grows in only for a session that arrives after the list has rendered", () => {
    // Both rows are working so recency still puts the new row first.
    props.busySessionIds = new Set(["session-1", "session-2"]);
    const animate = vi.spyOn(HTMLElement.prototype, "animate").mockImplementation(
      () =>
        ({
          cancel: vi.fn(),
          finished: Promise.resolve(),
        }) as unknown as Animation,
    );
    const animated = (property: string) =>
      animate.mock.calls.flatMap(([keyframes], index) =>
        Array.isArray(keyframes) && keyframes[0] && property in keyframes[0]
          ? [animate.mock.contexts[index] as HTMLElement]
          : [],
      );
    // Dev builds replay mount effects; the row must still animate, once.
    const render = () =>
      root.render(createElement(StrictMode, null, createElement(Sidebar, props)));
    act(() => render());
    expect(animate).not.toHaveBeenCalled();

    props = {
      ...props,
      sessions: [
        {
          ...props.sessions[0],
          id: "session-2",
          createdAt: Date.now(),
          updatedAt: props.sessions[0].updatedAt + 1,
        },
        ...props.sessions,
      ],
    };
    act(() => render());
    expect(animated("opacity")).toHaveLength(1);
    expect(
      animated("opacity")[0].closest("li")?.querySelector('[data-session-card="session-2"]'),
    ).not.toBeNull();
    expect(animated("transform")).toHaveLength(1);
    expect(
      animated("transform")[0].querySelector('[data-session-card="session-1"]'),
    ).not.toBeNull();
    const calls = animate.mock.calls.length;

    props = {
      ...props,
      sessions: [{ ...props.sessions[0], id: "session-old", createdAt: 1 }, ...props.sessions],
    };
    act(() => render());
    expect(animate).toHaveBeenCalledTimes(calls);

    props = { ...props, sessions: [...props.sessions].reverse() };
    act(() => render());
    expect(animate).toHaveBeenCalledTimes(calls);
  });
});

describe("sidebar pinned sessions", () => {
  it("shows nested folder activity on open and collapsed group headers", () => {
    localStorage.setItem(
      "bycoda.sessionFolders",
      JSON.stringify({
        "/workspace/project": [
          { id: "parent", name: "Parent", sessionIds: [], pinned: true, collapsed: false },
          {
            id: "child",
            parentId: "parent",
            name: "Child",
            sessionIds: ["session-1"],
            collapsed: false,
          },
        ],
      }),
    );
    act(() => render());
    const header = (name: string) => folderButton(name);
    const working = (name: string) =>
      header(name).querySelector('[role="img"][aria-label="Working"]');
    for (const name of ["Pinned", "Parent", "Child"]) {
      expect(working(name)).not.toBeNull();
    }
    act(() => header("Parent").click());
    expect(working("Parent")).not.toBeNull();
    expect(working("Pinned")).not.toBeNull();
    act(() => header("Pinned").click());
    expect(working("Pinned")).not.toBeNull();
    props.busySessionIds = new Set();
    act(() => render());
    expect(working("Pinned")).toBeNull();
  });

  it("renders them as a collapsible folder-style group without a divider", () => {
    props.sessions = [
      { ...props.sessions[0], pinned: true },
      {
        ...props.sessions[0],
        id: "session-2",
        title: formatSessionTitle("codex", "Unpinned conversation"),
        updatedAt: props.sessions[0].updatedAt - 1,
      },
    ];
    act(() => render());

    const group = container.querySelector<HTMLElement>("[data-pinned-sessions]")!;
    const toggle = folderButton("Pinned", group);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(group.parentElement).toBe(container.querySelector("ul[data-session-list]"));
    expect(listRow("session-1")?.getAttribute("data-session-section")).toBe("pinned");

    act(() => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector('[data-session-card="session-1"]')).toBeNull();
    expect(JSON.parse(localStorage.getItem("bycoda.pinnedSessionsCollapsed") ?? "{}")).toEqual({
      "/workspace/project": true,
    });
  });
});

describe("sidebar orchestration card", () => {
  it.each([false, true])("keeps agents inside a distinct lead card (pinned=%s)", async (pinned) => {
    props.onArchiveSession = vi.fn();
    props.linkedSessionUpdateIds = new Set(["session-1"]);
    const lead = {
      ...props.sessions[0],
      model: "codex:gpt-5.6-sol",
      pinned,
      linkedWorkItem: {
        kind: "pr" as const,
        repo: "acme/app",
        number: 42,
        url: "https://github.com/acme/app/pull/42",
      },
      orchestration: {
        status: "active" as const,
        live: true,
        tasks: [
          {
            sessionId: "worker-a",
            title: "Build settings",
            harness: "codex" as const,
            model: "codex:worker-a",
            status: "running" as const,
          },
          {
            sessionId: "worker-b",
            title: "Review changes",
            harness: "claude" as const,
            model: "claude:worker-b",
            status: "running" as const,
            needsInput: true,
          },
          {
            sessionId: "worker-c",
            title: "Check types",
            harness: "codex" as const,
            model: "codex:worker-c",
            status: "completed" as const,
          },
        ],
      },
    };
    props.sessions = [
      lead,
      { ...props.sessions[0], id: "unrelated" },
      {
        ...props.sessions[0],
        id: "worker-a",
        orchestrationLeadId: lead.id,
      },
    ];
    act(() => render());
    expect(container.querySelectorAll("[data-session-card]")).toHaveLength(2);
    expect(card().dataset.orchestrationCard).toBe("true");
    // The lead card carries the sidebar's ordinary active treatment (the shared ActionHost selected fill).
    expect(card().hasAttribute("data-selected")).toBe(true);
    expect(
      card().querySelector('[data-session-provider="codex"][data-provider-active="true"]'),
    ).not.toBeNull();
    expect(card().textContent).not.toContain("GPT-5.6-Sol");
    expect(card().textContent).not.toContain("Orchestrator");
    const orchestrationIcon = card().querySelector<HTMLButtonElement>("[data-orchestration-icon]");
    expect(orchestrationIcon).not.toBeNull();
    expect(orchestrationIcon?.tagName).toBe("BUTTON");
    expect(orchestrationIcon?.classList.contains("opacity-0")).toBe(false);
    expect(orchestrationIcon?.querySelector("svg")?.classList.contains("icon-xs")).toBe(true);
    // An outer shared tooltip names it; the Button adds no native title of its own.
    expect(orchestrationIcon?.hasAttribute("title")).toBe(false);
    expect(card().querySelector("[data-session-select] [data-orchestration-icon]")).toBeNull();
    // The "1/3 done" progress carries the agent count; no separate "3 agents" label repeats it.
    expect(card().textContent).not.toContain("3 agents");
    expect(card().textContent).toContain("1/3 done");
    expect(card().textContent).toContain("Build settings");
    expect(card().textContent).toContain("Needs input");
    expect(card().querySelector('[aria-label="Linked work item updated"]')).not.toBeNull();
    const archive = card().querySelector<HTMLButtonElement>('[aria-label^="Archive "]')!;
    const pullRequest = card().querySelector('[aria-label="Open PR #42"]');
    expect(card().querySelectorAll('[aria-label^="Archive "]')).toHaveLength(1);
    const rowActions = card().querySelector("[data-session-row-actions]");
    expect(rowActions?.contains(orchestrationIcon)).toBe(false);
    expect(rowActions?.contains(pullRequest)).toBe(false);
    // Commands stay in the header; linked work and orchestration retain footer ownership.
    expect(card().querySelector("[data-session-row-header]")?.contains(archive)).toBe(true);
    expect(orchestrationIcon?.parentElement?.lastElementChild).toBe(orchestrationIcon);
    act(() => orchestrationIcon!.focus());
    const detail = document.querySelector('[data-hover-card][aria-label="Subagents"]');
    // The current provider shows its model as text and names the provider on its icon.
    const active = detail?.querySelector('[data-provider-active="true"]');
    expect(active?.getAttribute("aria-label")).toBe("Codex");
    expect(active?.closest("li")?.textContent).toBe("GPT-5.6-Sol");
    act(() => orchestrationIcon!.blur());
    act(() => archive.click());
    expect(props.onArchiveSession).toHaveBeenCalledExactlyOnceWith(lead.id, true);
    expect(props.onSelectSession).not.toHaveBeenCalled();
    // A collapsed row stays one line with no tooltip repeating its title; the model is in the
    // expanded detail below.
    const workerA = () =>
      card().querySelector<HTMLElement>('[data-orchestration-agent="worker-a"]')!;
    expect(await tooltipText(workerA().querySelector<HTMLElement>("button")!)).toBe("");
    expect(workerA().textContent).not.toContain("Worker A");
    expect(card().querySelectorAll("[data-orchestration-agent]")).toHaveLength(3);
    const normal = container.querySelector<HTMLElement>('[data-session-card="unrelated"]')!;
    expect(normal.hasAttribute("data-orchestration-card")).toBe(false);
    expect(normal.querySelector("[data-orchestration-agent]")).toBeNull();
    // Working the agents list is not a request to open the lead's tab: the
    // row expands in place and the card stays where it is.
    const agentRow = card().querySelector<HTMLButtonElement>(
      '[data-orchestration-agent="worker-a"] button',
    )!;
    expect(card().hasAttribute("role")).toBe(false);
    for (const action of card().querySelectorAll('button, [role="button"]')) {
      expect(action.parentElement?.closest('button, [role="button"]')).toBeNull();
    }
    const selection = card().querySelector<HTMLElement>("[data-session-select]")!;
    act(() => selection.focus());
    expect(document.activeElement).toBe(selection);
    expect(pressKey(selection, "Enter").defaultPrevented).toBe(true);
    expect(props.onSelectSession).toHaveBeenCalledWith(lead.id, { keepOpen: false });
    vi.mocked(props.onSelectSession).mockClear();
    expect(pressKey(agentRow, "Enter").defaultPrevented).toBe(false);
    expect(props.onSelectSession).not.toHaveBeenCalled();
    const wasOpen = agentRow.getAttribute("aria-expanded");
    act(() => agentRow.click());
    expect(props.onSelectSession).not.toHaveBeenCalled();
    expect(
      card()
        .querySelector('[data-orchestration-agent="worker-a"] button')
        ?.getAttribute("aria-expanded"),
    ).not.toBe(wasOpen);
    expect(workerA().textContent).toContain("Worker A");
    // A blocked agent stays expanded while it needs the lead's attention.
    expect(
      card()
        .querySelector('[data-orchestration-agent="worker-b"] button')
        ?.getAttribute("aria-expanded"),
    ).toBe("true");
    props.approvalSessionIds = new Set([lead.id]);
    act(() => render());
    expect(card().textContent).toContain("Needs input");
  });

  it("matches an ordinary card at rest and expands when opened or working", () => {
    props.sessions = [
      {
        ...props.sessions[0],
        orchestration: {
          status: "active",
          tasks: [
            {
              sessionId: "worker",
              title: "Review changes",
              harness: "codex",
              model: "codex:test",
              status: "completed",
            },
          ],
        },
      },
    ];
    props.activeSessionId = "another-session";
    props.busySessionIds = new Set();
    saveSessionListDisplay({ ...DEFAULT_SESSION_LIST_DISPLAY, density: "standard" });
    act(() => render());

    expect(card().style.paddingTop).toBe("var(--space-2)");
    expect(card().style.paddingBottom).toBe("var(--space-2)");
    expect(card().classList.contains("bg-content/5")).toBe(false);
    expect(card().querySelector("[data-orchestration-icon]")).not.toBeNull();
    expect(card().querySelector("[data-orchestration-agent]")).toBeNull();

    props.activeSessionId = "session-1";
    act(() => render());
    expect(card().style.paddingTop).toBe("var(--space-2)");
    expect(card().style.paddingBottom).toBe("var(--space-3)");
    expect(card().querySelector('[data-orchestration-agent="worker"]')).not.toBeNull();

    props.activeSessionId = "another-session";
    props.busySessionIds = new Set(["session-1"]);
    act(() => render());
    expect(card().style.paddingTop).toBe("var(--space-2)");
    expect(card().style.paddingBottom).toBe("var(--space-3)");
    expect(card().querySelector('[data-orchestration-agent="worker"]')).not.toBeNull();
  });

  it("opens the subagent hover card after the shared hover delay and closes it on leave", async () => {
    props.busySessionIds = new Set();
    props.sessions[0].orchestration = {
      status: "active",
      live: true,
      tasks: [
        {
          sessionId: "worker-a",
          title: "Review changes",
          harness: "codex",
          model: "codex:test",
          status: "running",
        },
        {
          sessionId: "worker-b",
          title: "Check types",
          harness: "claude",
          model: "claude:test",
          status: "completed",
        },
      ],
    };
    act(() => render());
    const trigger = card().querySelector<HTMLButtonElement>("[data-orchestration-icon]")!;

    // The card is the shared HoverCard: it opens after its rest delay on pointer enter.
    await passTimeouts(TOOLTIP_DELAY_MS + 100, () => {
      trigger.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    });

    const tooltip = document.querySelector<HTMLElement>("[data-hover-card]")!;
    expect(tooltip).not.toBeNull();
    expect(tooltip.classList.contains("popover-open")).toBe(true);
    expect(tooltip.textContent).toContain("1/2 done");
    expect(tooltip.textContent).toContain("Review changes");
    expect(tooltip.textContent).toContain("Working");
    expect(tooltip.textContent).toContain("Check types");
    expect(tooltip.textContent).toContain("Done");

    await passTimeouts(HOVER_CARD_CLOSE_MS + 100, () => {
      trigger.dispatchEvent(new MouseEvent("pointerout", { bubbles: true }));
    });
    expect(document.querySelector("[data-hover-card]")).toBeNull();
  });

  it("renders saved worker details without claiming the workers are running", () => {
    props.busySessionIds = new Set();
    props.sessions[0].orchestration = {
      status: "active",
      tasks: [
        {
          sessionId: "worker",
          title: "Saved task",
          harness: "codex",
          model: "codex:test",
          status: "running",
        },
      ],
    };
    act(() => render());
    expect(card().textContent).toContain("Saved task");
    expect(card().textContent).toContain("Saved");
    expect(card().textContent).not.toContain("Working");
    expect(card().querySelector(".motion-safe\\:animate-pulse")).toBeNull();
  });
});

describe("sidebar linked work item updates", () => {
  it("opens a linked item beside the session that owns it", async () => {
    props.busySessionIds = new Set();
    props.onOpenInboxItem = vi.fn();
    const linkedWorkItem = {
      kind: "pr" as const,
      repo: "acme/app",
      number: 42,
      url: "https://github.com/acme/app/pull/42",
    };
    props.sessions = [{ ...props.sessions[0], linkedWorkItem }];
    act(() => render());

    const pullRequest = card().querySelector<HTMLButtonElement>('[aria-label="Open PR #42"]')!;
    expect(pullRequest.title).toBe("");
    expect(await tooltipText(pullRequest)).toContain("beside this session");
    act(() => pullRequest.click());
    expect(props.onOpenInboxItem).toHaveBeenCalledExactlyOnceWith(linkedWorkItem, "session-1");
    expect(props.onSelectSession).not.toHaveBeenCalled();
  });

  it("shows a pull request the agent linked, with its state and checks from the links", () => {
    props.busySessionIds = new Set();
    props.onOpenInboxItem = vi.fn();
    const url = "https://github.com/acme/app/pull/7";
    // The Host stamps the newest link as the row's work item; state and checks come from the
    // project's links read, never from the row.
    props.sessions = [
      {
        ...props.sessions[0],
        linkedWorkItem: { kind: "pr", repo: "acme/app", number: 7, url },
      },
    ];
    const client = new QueryClient();
    client.setQueryData(pullRequestLinksQuery(props.sessions[0].cwd).queryKey, [
      {
        id: "link-1",
        sessionId: "session-1",
        projectId: "project-1",
        ref: { host: "github.com", repo: "acme/app", number: 7 },
        url,
        source: "agent",
        linkedAt: 1,
        snapshot: {
          state: "open",
          isDraft: false,
          checks: {
            state: "failing",
            total: 3,
            running: 0,
            passed: 1,
            failed: 2,
            awaitingApproval: 0,
            requiredTotal: 0,
            failing: ["web", "host"],
          },
        } as never,
      },
    ]);
    act(() =>
      root.render(createElement(QueryClientProvider, { client }, createElement(Sidebar, props))),
    );

    const pullRequest = card().querySelector<HTMLButtonElement>(
      '[aria-label="Open PR #7, Open, 2 checks failed"]',
    )!;
    expect(pullRequest.querySelector('[data-pr-checks="failed"]')).not.toBeNull();
    act(() => pullRequest.click());
    expect(props.onOpenInboxItem).toHaveBeenCalledExactlyOnceWith(
      { kind: "pr", repo: "acme/app", number: 7, url: "https://github.com/acme/app/pull/7" },
      "session-1",
    );
  });

  it("renders an unread dot without changing session order", () => {
    props.busySessionIds = new Set();
    props.activeSessionId = undefined;
    props.sessions = [
      {
        ...props.sessions[0],
        id: "session-2",
        title: formatSessionTitle("codex", "Newer conversation"),
        updatedAt: 200,
      },
      {
        ...props.sessions[0],
        id: "session-1",
        title: formatSessionTitle("codex", "Updated PR conversation"),
        updatedAt: 100,
        linkedWorkItem: {
          kind: "pr",
          repo: "acme/app",
          number: 42,
          url: "https://github.com/acme/app/pull/42",
        },
      },
    ];
    props.linkedSessionUpdateIds = new Set(["session-1"]);
    act(() => render());

    expect(
      Array.from(container.querySelectorAll<HTMLElement>("[data-session-card]")).map(
        (row) => row.dataset.sessionCard,
      ),
    ).toEqual(["session-2", "session-1"]);
    expect(card().querySelector('[aria-label="Linked work item updated"]')).not.toBeNull();
  });
});

describe("sidebar session GitHub links", () => {
  function openLinkDialog() {
    act(() =>
      card().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    const link = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
      (item) => item.textContent === "Link GitHub issue or PR…",
    )!;
    expect(link).toBeDefined();
    act(() => link.click());
    return document.querySelector<HTMLInputElement>('[role="dialog"] input[role="combobox"]')!;
  }

  it("manually links a session from its context menu", () => {
    props.onSetSessionLinkedWorkItem = vi.fn();
    act(() => render());
    const input = openLinkDialog();
    typeTitle(input, "https://github.com/acme/widgets/issues/27?notification=1");
    const submit = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "Link",
    )!;
    act(() => submit.click());

    expect(props.onSetSessionLinkedWorkItem).toHaveBeenCalledWith("session-1", {
      kind: "issue",
      repo: "acme/widgets",
      number: 27,
      url: "https://github.com/acme/widgets/issues/27",
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("searches the conversation project and links the selected GitHub pull request", async () => {
    props.onSetSessionLinkedWorkItem = vi.fn();
    vi.mocked(searchWorkItemMentions).mockResolvedValueOnce([
      {
        provider: "github",
        kind: "pr",
        repo: "acme/widgets",
        number: 27,
        title: "Build Docker images",
        url: "https://github.com/acme/widgets/pull/27",
        state: "open",
        updatedAt: "",
        projectPath: "/repo",
        labels: [],
        assignees: [],
        draft: false,
      },
    ]);
    act(() => render());
    const input = openLinkDialog();
    // Faked before typing, so the search debounce that typing starts is the one advanced.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    typeTitle(input, "#27");
    await act(async () => vi.advanceTimersByTimeAsync(320));
    expect(searchWorkItemMentions).toHaveBeenCalledWith(
      props.sessions[0]!.cwd,
      ["github"],
      "#27",
      expect.any(AbortSignal),
    );
    const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (row) => row.textContent?.includes("Build Docker images"),
    )!;
    act(() => option.click());
    const submit = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "Link",
    )!;
    act(() => submit.click());
    expect(props.onSetSessionLinkedWorkItem).toHaveBeenCalledWith("session-1", {
      kind: "pr",
      repo: "acme/widgets",
      number: 27,
      url: "https://github.com/acme/widgets/pull/27",
    });
  });

  it("keeps the dialog open when the URL is not a GitHub work item", () => {
    props.onSetSessionLinkedWorkItem = vi.fn();
    act(() => render());
    const input = openLinkDialog();
    typeTitle(input, "https://example.com/issues/27");
    const submit = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "Link",
    )!;
    act(() => submit.click());

    expect(props.onSetSessionLinkedWorkItem).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "valid GitHub issue or pull request URL",
    );
  });

  it("edits or removes an existing link", () => {
    props.sessions[0] = {
      ...props.sessions[0],
      linkedWorkItem: {
        kind: "pr",
        repo: "acme/widgets",
        number: 42,
        url: "https://github.com/acme/widgets/pull/42",
      },
    };
    props.onSetSessionLinkedWorkItem = vi.fn();
    act(() => render());
    act(() =>
      card().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    const edit = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
      (item) => item.textContent === "Edit GitHub link…",
    )!;
    act(() => edit.click());

    expect(
      document.querySelector<HTMLInputElement>('[role="dialog"] input[role="combobox"]')?.value,
    ).toBe("https://github.com/acme/widgets/pull/42");
    const remove = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "Remove link",
    )!;
    act(() => remove.click());
    expect(props.onSetSessionLinkedWorkItem).toHaveBeenCalledWith("session-1", undefined);
  });
});

describe("sidebar session reminders", () => {
  it("puts an unopened remote conversation on Snoozed and cancels on its own Host", async () => {
    vi.spyOn(connections, "remoteMachineFor").mockResolvedValue(undefined);
    vi.spyOn(connections, "cachedRemoteCapabilities").mockImplementation((env) =>
      env === "office" ? [SESSION_REMINDERS_CAPABILITY] : undefined,
    );
    const project = rememberRemoteProject("office", { id: "work", cwd: "/repo" } as HostProject);
    const row = { ...props.sessions[0], id: "unopened", cwd: project.key };
    props.lastSessionsOpen = true;
    props.lastSessionsData = { rows: [row], loading: false, error: null, refresh: vi.fn() };
    props.lastSessionsRemoteRows = [
      {
        project: project.key,
        fresh: true,
        session: {
          id: row.id,
          projectId: project.projectId,
          status: "idle",
          revision: 1,
          title: row.title,
          harness: row.harness,
          updatedAt: row.updatedAt,
        },
      },
    ];
    props.onSetReminders = vi.fn();
    props.onCancelReminders = vi.fn();
    props.reminders = [
      {
        sessionId: "@office:unopened",
        dueAt: Date.now() + 3_600_000,
        firedAt: null,
        title: row.title,
        harness: row.harness,
        cwd: row.cwd,
      },
    ];
    await act(async () => render());
    expect(container.textContent).toContain("Snoozed");
    const remote = container.querySelector('[data-session-card="unopened"]')!;
    act(() =>
      remote.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    expect(items.find((item) => item.textContent === "Remind me")?.disabled).toBe(false);
    act(() => items.find((item) => item.textContent?.startsWith("Cancel reminder"))!.click());
    expect(props.onCancelReminders).toHaveBeenCalledExactlyOnceWith(
      ["@office:unopened"],
      props.reminders[0].dueAt,
    );
  });

  function openReminderMenu() {
    act(() =>
      card().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    const trigger = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "Remind me")!;
    act(() => trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    return document.querySelector<HTMLElement>('[role="menu"][aria-label="Remind me"]')!;
  }

  it("schedules the selected session from the hover submenu", () => {
    props.onSetReminders = vi.fn();
    act(() => render());
    const submenu = openReminderMenu();
    const preset = Array.from(submenu.querySelectorAll<HTMLButtonElement>("button")).find((item) =>
      item.textContent?.startsWith("In 3 hours"),
    )!;
    const before = Date.now();
    act(() => preset.click());
    const [ids, dueAt] = vi.mocked(props.onSetReminders).mock.calls[0];
    expect(ids).toEqual(["session-1"]);
    expect(dueAt).toBeGreaterThanOrEqual(before + 3 * 60 * 60 * 1000);
    expect(dueAt).toBeLessThanOrEqual(Date.now() + 3 * 60 * 60 * 1000);
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it("groups reminders first without a card clock and offers cancellation first", () => {
    props.onSetReminders = vi.fn();
    props.onCancelReminders = vi.fn();
    props.reminders = [
      {
        sessionId: "session-1",
        dueAt: Date.now() + 3600_000,
        firedAt: null,
        title: "Original conversation",
        harness: "codex",
        cwd: props.cwd,
      },
    ];
    props.sessions = [
      { ...props.sessions[0], pinned: true },
      { ...props.sessions[0], id: "session-2", pinned: true },
    ];
    act(() => render());
    const group = container.querySelector<HTMLElement>("[data-reminder-sessions]")!;
    expect(group.parentElement!.firstElementChild).toBe(group);
    expect(group.parentElement).toBe(card().closest("li")?.parentElement);
    expect(listRow("session-1")?.getAttribute("data-session-section")).toBe("reminders");
    expect(container.querySelectorAll('[data-session-card="session-1"]')).toHaveLength(1);
    expect(group.hasAttribute("data-session-folder")).toBe(false);
    expect(folderButton("Reminders", group).className).not.toContain("cursor-grab");
    expect(card().querySelector('[aria-label^="Reminder:"]')).toBeNull();
    act(() =>
      card().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    const cancel = document.querySelector<HTMLButtonElement>(
      '[aria-label="Session actions"] [role="menuitem"]',
    )!;
    expect(cancel.textContent).toBe(
      `Cancel reminder${formatReminderTime(props.reminders[0].dueAt)}`,
    );
    act(() => cancel.click());
    expect(props.onCancelReminders).toHaveBeenCalledExactlyOnceWith(
      ["session-1"],
      props.reminders[0].dueAt,
    );
    expect(props.onSetReminders).not.toHaveBeenCalled();
    props.reminders = [];
    act(() => render());
    expect(container.querySelector("[data-reminder-sessions]")).toBeNull();
    expect(card().closest("li")?.getAttribute("data-session-section")).toBe("pinned");
  });
});

describe("collapsed rail Inbox actions", () => {
  it("returns from a global view through Workspace without changing the chosen tab", async () => {
    props.projectRailOpen = false;
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    props.inboxActive = true;
    props.tab = "files";
    props.onGoBack = vi.fn();
    props.onShowWorkspace = vi.fn();
    props.onTabChange = vi.fn();
    await act(async () => render());
    const workspace = container.querySelector<HTMLButtonElement>(
      '[data-compact-project-rail] button[aria-label="Workspace"]',
    )!;
    act(() => workspace.click());
    expect(props.onShowWorkspace).toHaveBeenCalledOnce();
    expect(props.onGoBack).not.toHaveBeenCalled();
    expect(props.onTabChange).not.toHaveBeenCalled();
  });

  it("keeps Workspace on the rail, selected while it is on screen, and names every icon in a tooltip", async () => {
    saveExperimentalFeature("social", true);
    props.projectRailOpen = false;
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    props.onShowWorkspace = vi.fn();
    await act(async () => render());
    const rail = () => container.querySelector<HTMLElement>("[data-compact-project-rail]")!;
    const workspace = () =>
      rail().querySelector<HTMLButtonElement>('button[aria-label="Workspace"]')!;
    expect(workspace()).not.toBeNull();
    expect(workspace().getAttribute("aria-pressed")).toBe("true");
    act(() => workspace().click());
    expect(rail().querySelector('button[aria-label="Workspace"]')).not.toBeNull();
    expect(
      await tooltipText(rail().querySelector<HTMLElement>('button[aria-label="Social Media"]')!),
    ).toBe("Social Media");
    const projects = rail().querySelector<HTMLElement>('button[aria-label="Projects and groups"]')!;
    expect(projects.getAttribute("aria-haspopup")).toBe("dialog");
    expect(await tooltipText(projects)).toBe("Projects and groups");
    props.inboxActive = true;
    await act(async () => render());
    expect(workspace().getAttribute("aria-pressed")).toBe("false");
  });

  it("filters the session list inline and hands the query to shared search on demand", async () => {
    props.projectRailOpen = false;
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    props.onSearch = vi.fn();
    props.onSearchConversations = vi.fn();
    await act(async () => render());
    const search = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Search sessions"]',
    )!;
    expect(search.type).toBe("button");
    act(() => search.click());
    // The control is a list filter now: it opens a field instead of the shared dialog.
    expect(props.onSearchConversations).not.toHaveBeenCalled();
    const field = container.querySelector<HTMLInputElement>('input[aria-label="Search sessions"]')!;
    expect(field).not.toBeNull();
    typeTitle(field, "zzz-no-such-conversation");
    expect(container.textContent).toContain("No matching sessions");
    const searchAll = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.startsWith("Search all conversations"),
    )!;
    act(() => searchAll.click());
    expect(props.onSearchConversations).toHaveBeenLastCalledWith("zzz-no-such-conversation");
    // The title bar holds the one shared Search; neither the header nor the rail repeats it.
    expect(container.querySelector('button[aria-label="Search"]')).toBeNull();
  });

  it("opens project and group management without pinning the rail and closes with Escape", async () => {
    props.projectRailOpen = false;
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    props.onToggleProjectRail = vi.fn();
    await act(async () => render());
    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Projects and groups"]',
    )!;
    trigger.focus();
    await act(async () => trigger.click());
    const flyout = document.querySelector("[data-project-navigation-flyout]")!;
    expect(flyout).not.toBeNull();
    expect(flyout.querySelector('[aria-label="Resize project sidebar"]')).toBeNull();
    expect(props.onToggleProjectRail).not.toHaveBeenCalled();
    pressKey(document.body, "Escape");
    expect(document.querySelector("[data-project-navigation-flyout]")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("restores the hidden rail layout when compact mode is disabled", async () => {
    props.projectRailOpen = false;
    props.compactProjectRail = false;
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    props.onNew = vi.fn();
    props.onSearch = vi.fn();
    props.onOpenInbox = vi.fn();
    props.onOpenNotes = vi.fn();
    props.onOpenSettings = vi.fn();
    props.onToggleProjectRail = vi.fn();
    await act(async () => render());

    const sidebar = container.querySelector("aside")!;
    expect(container.querySelector("[data-compact-project-rail]")).toBeNull();
    // The sidebar takes over the rail's tools; the toggle and Search stay in the title bar.
    expect(sidebar.querySelector('button[aria-label^="Toggle sidebar"]')).toBeNull();
    expect(sidebar.querySelector('button[aria-label="Search"]')).toBeNull();
    expect(sidebar.querySelector('button[aria-label^="Inbox"]')).not.toBeNull();
    expect(sidebar.querySelector('button[aria-label^="Settings"]')).not.toBeNull();
  });

  it("opens the temporary workspace panel while keeping tabs horizontal and preserving dismissal", async () => {
    const animations: { keyframes: Keyframe[]; animation: Animation }[] = [];
    vi.spyOn(HTMLElement.prototype, "animate").mockImplementation((keyframes) => {
      const animation = {
        cancel: vi.fn(),
        onfinish: null,
        finished: Promise.resolve(),
      } as unknown as Animation;
      animations.push({ keyframes: keyframes as Keyframe[], animation });
      return animation;
    });
    const finish = () =>
      act(() => {
        const { animation } = animations.at(-1)!;
        animation.onfinish?.call(animation, new Event("finish") as never);
      });
    props.open = false;
    props.projectRailOpen = false;
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    props.onTabChange = vi.fn((tab) => {
      props = { ...props, tab };
      render();
    });
    await act(async () => render());

    const drawer = () => container.querySelector<HTMLElement>("[data-sidebar-drawer]");
    const workspace = () =>
      container.querySelector<HTMLButtonElement>(
        '[data-compact-project-rail] button[aria-label="Workspace"]',
      )!;
    const drawerTab = (label: string) =>
      drawer()!.querySelector<HTMLButtonElement>(`[role="tab"][aria-label^="${label}"]`)!;
    const expectDrawerDismissed = () => {
      expect(drawer()?.dataset.sidebarDrawer).toBe("closing");
      expect(drawer()?.inert).toBe(true);
      expect(animations.at(-1)!.keyframes.at(-1)).toEqual({ width: "0px" });
      finish();
      expect(drawer()).toBeNull();
    };
    expect(drawer()).toBeNull();
    expect(workspace()).not.toBeNull();
    act(() => workspace().click());
    expect(drawer()?.dataset.sidebarDrawer).toBe("open");
    // Only narrow windows overlay the drawer (`max-[596px]:absolute`); it stays in flow otherwise.
    expect(drawer()?.className).not.toMatch(/(^|\s)absolute(\s|$)/);
    expect(drawer()?.className).toContain("max-[596px]:absolute");
    expect(drawer()?.querySelector("aside")?.className).toContain("body-glass");
    expect(container.querySelector('[data-compact-project-rail] [role="tablist"]')).toBeNull();
    expect(animations).toHaveLength(1);
    expect(animations[0].keyframes[0]).toEqual({ width: "0px" });
    act(() => drawerTab("Explorer").click());
    expect(props.onTabChange).toHaveBeenLastCalledWith("files");
    expect(drawerTab("Explorer").getAttribute("aria-selected")).toBe("true");
    act(() => drawerTab("Sessions").click());
    expect(drawer()?.contains(card())).toBe(true);
    expect(animations).toHaveLength(1);
    // Tab selection keeps the workspace panel open; the Workspace action closes it.
    act(() => drawerTab("Sessions").click());
    expect(drawer()?.dataset.sidebarDrawer).toBe("open");
    act(() => workspace().click());
    expectDrawerDismissed();

    // Reopening mid-slide reverses the running animation.
    act(() => workspace().click());
    act(() => workspace().click());
    const closing = animations.at(-1)!.animation;
    act(() => workspace().click());
    expect(closing.cancel).toHaveBeenCalled();
    expect(drawer()?.dataset.sidebarDrawer).toBe("open");
    pressKey(document.body, "Escape");
    expectDrawerDismissed();

    act(() => workspace().click());
    act(() => {
      document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    expectDrawerDismissed();
    act(() => workspace().click());
    act(() => card().click());
    expect(props.onSelectSession).toHaveBeenCalledWith("session-1", { keepOpen: false });
    expectDrawerDismissed();
    act(() => workspace().click());
    props.open = true;
    act(() => render());
    expect(drawer()).toBeNull();
  });

  it("deletes a project from the compact Projects list while the rail is hidden", async () => {
    props.projectRailOpen = false;
    props.compactProjectRail = true;
    props.recents = [{ path: "/workspace/other", openedAt: 1 }];
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    props.onRemoveProject = vi.fn();
    await act(async () => render());

    await openProjectsFlyout();
    const row = document.querySelector<HTMLElement>(
      '[data-project-navigation-flyout] [data-project-path="/workspace/other"] button',
    )!;
    await act(async () => {
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    const remove = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent?.startsWith("Delete"))!;
    await act(async () => {
      remove.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      remove.click();
    });
    const dialog = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).find(
      (node) => node.textContent?.includes("Delete other"),
    )!;
    const confirm = Array.from(dialog.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent === "Delete",
    )!;
    await act(async () => confirm.click());
    expect(props.onRemoveProject).toHaveBeenCalledWith("/workspace/other", {
      purgeData: true,
    });
  });

  it("deletes a project from the sidebar header picker while the rail is hidden", async () => {
    props.projectRailOpen = false;
    props.compactProjectRail = false;
    props.recents = [{ path: "/workspace/other", openedAt: 1 }];
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    props.onRemoveProject = vi.fn();
    await act(async () => render());

    await openProjectPicker();
    const row = pickerRow("/workspace/other");
    await act(async () => {
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    expect(projectSearchInput()).not.toBeNull();
    const remove = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent?.startsWith("Delete"))!;
    await act(async () => {
      remove.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      remove.click();
    });
    expect(projectSearchInput()).not.toBeNull();
    const dialog = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).find(
      (node) => node.textContent?.includes("Delete other"),
    )!;
    const confirm = Array.from(dialog.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent === "Delete",
    )!;
    expect(confirm.disabled).toBe(false);
    await act(async () => confirm.click());
    expect(props.onRemoveProject).toHaveBeenCalledWith("/workspace/other", {
      purgeData: true,
    });
    expect(document.activeElement).toBe(projectSearchInput());
  });

  it("opens the active picker project's menu from the keyboard", async () => {
    props.projectRailOpen = false;
    props.compactProjectRail = false;
    props.recents = [{ path: "/workspace/other", openedAt: 1 }];
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    props.onRemoveProject = vi.fn();
    await act(async () => render());

    await openProjectPicker();
    pressKey(projectSearchInput()!, "ArrowDown");
    await act(async () => {
      projectSearchInput()!.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ContextMenu",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(
      document.querySelector<HTMLInputElement>('input[aria-label="Project name"]')?.value,
    ).toBe("other");
  });

  it("opens a Tab-focused picker row's menu rather than the highlighted one", async () => {
    props.projectRailOpen = false;
    props.compactProjectRail = false;
    props.recents = [{ path: "/workspace/other", openedAt: 1 }];
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    await act(async () => render());

    await openProjectPicker();
    const row = pickerRow("/workspace/other");
    row.focus();
    await act(async () => {
      row.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "F10",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(
      document.querySelector<HTMLInputElement>('input[aria-label="Project name"]')?.value,
    ).toBe("other");
  });

  it("shows a rename from the picker menu in the open picker", async () => {
    props.projectRailOpen = false;
    props.compactProjectRail = false;
    props.recents = [{ path: "/workspace/other", openedAt: 1 }];
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    await act(async () => render());

    await openProjectPicker();
    const row = () => pickerRow("/workspace/other");
    await act(async () => {
      row().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    const name = document.querySelector<HTMLInputElement>('input[aria-label="Project name"]')!;
    typeTitle(name, "Client site");
    pressKey(name, "Enter");

    expect(document.querySelector('input[aria-label="Project name"]')).toBeNull();
    expect(pickerRow("/workspace/other", "Client site").textContent).toContain("Client site");
  });

  it("uses an active compact shortcut to return to the workspace", async () => {
    props.projectRailOpen = false;
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    props.onOpenInbox = vi.fn();
    props.onGoBack = vi.fn();
    props.inboxActive = true;
    await act(async () => render());

    const inbox = container.querySelector<HTMLButtonElement>(
      '[data-compact-project-rail] button[aria-label="Inbox"]',
    )!;
    expect(inbox.getAttribute("aria-pressed")).toBe("true");
    act(() => inbox.click());
    expect(props.onGoBack).toHaveBeenCalledOnce();
    expect(props.onOpenInbox).not.toHaveBeenCalled();

    props.inboxActive = false;
    act(() => render());
    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-compact-project-rail] button[aria-label="Inbox"]')!
        .click(),
    );
    expect(props.onOpenInbox).toHaveBeenCalledOnce();
  });

  it.each(["mouse", "ContextMenu", "Shift+F10"])(
    "opens the shared Inbox menu via %s",
    async (input) => {
      props.projectRailOpen = false;
      props.onSelectProject = vi.fn();
      props.onOpenProject = vi.fn();
      props.onOpenInbox = vi.fn();
      props.onOpenNotificationSettings = vi.fn();
      props.recents = [{ path: "/workspace/other", openedAt: 1 }];
      await act(async () => render());
      const inbox = container.querySelector<HTMLButtonElement>(
        '[data-compact-project-rail] button[aria-label="Inbox"]',
      )!;
      expect(inbox).not.toBeNull();
      await act(async () => {
        inbox.dispatchEvent(
          input === "mouse"
            ? new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                clientX: 150,
                clientY: 60,
              })
            : new KeyboardEvent("keydown", {
                bubbles: true,
                cancelable: true,
                key: input === "Shift+F10" ? "F10" : input,
                shiftKey: input === "Shift+F10",
              }),
        );
      });
      const menu = document.querySelector('[role="menu"][aria-label="Inbox actions"]');
      expect(menu).not.toBeNull();
      expect(menu!.textContent).toContain("Mark all as read");
      expect(menu!.textContent).toContain("Mute all projects");
      expect(menu!.textContent).toContain("Resume muted projects");
      // The menu rows carry no project-count caption.
      expect(menu!.textContent).not.toContain("2 projects");
      const settings = [...menu!.querySelectorAll("button")].find((button) =>
        button.textContent?.startsWith("Notification settings"),
      )!;
      act(() => settings.click());
      expect(props.onOpenNotificationSettings).toHaveBeenCalledExactlyOnceWith();
      expect(props.onOpenInbox).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(inbox);
      expect(document.querySelector('[role="menu"][aria-label="Inbox actions"]')).toBeNull();
    },
  );
});

describe("sidebar working agents", () => {
  it("shows finished Activity rows with input requests", () => {
    props.projectRailOpen = false;
    const running = {
      id: "running-agent",
      cwd: "/workspace/alpha",
      title: "Build settings",
      harness: "codex" as const,
      activity: "Working",
      needsApproval: false,
      done: false,
    };
    const approval = { ...running, id: "approval-agent", needsApproval: true };
    const failed = { ...running, id: "failed-agent", issue: "failed" as const, done: true };
    props.liveAgents = [running, approval, failed];
    act(render);

    const preview = container.querySelector('[data-live-agents-preview="full"]')!;
    act(() => preview.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click());
    const row = (id: string) => preview.querySelector(`[data-live-agent-card="${id}"]`);
    expect(row(running.id)).not.toBeNull();
    expect(row(approval.id)).not.toBeNull();
    expect(row(failed.id)?.textContent).toContain("Failed");

    props.liveAgents = [{ ...running, done: true, activity: "Done" }, approval];
    act(render);
    expect(row(running.id)?.textContent).toContain("Done");
    expect(row(approval.id)).not.toBeNull();

    props.liveAgents = [];
    act(render);
    expect(container.querySelector("[data-live-agents-preview]")).toBeNull();
  });

  it("shows the original working widget when the project rail is collapsed", () => {
    props.projectRailOpen = false;
    props.onSelectAgent = vi.fn();
    props.liveAgents = [
      {
        id: "agent-a",
        cwd: "/workspace/alpha",
        title: "Build settings",
        harness: "codex",
        activity: "Editing Settings.tsx",
        startedAt: Date.now() - 10_000,
        needsApproval: false,
        done: false,
      },
      {
        id: "agent-b",
        cwd: "/workspace/beta",
        title: "Review tests",
        harness: "claude",
        activity: "Running tests",
        startedAt: Date.now() - 5_000,
        needsApproval: false,
        done: false,
      },
    ];
    act(() => render());

    const preview = container.querySelector<HTMLElement>('[data-live-agents-preview="full"]')!;
    act(() => preview.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click());
    expect(preview.querySelectorAll("[data-live-agent-card]")).toHaveLength(2);
    expect(preview.querySelector('[data-live-agent-card="agent-a"]')!.textContent).toContain(
      "alpha",
    );
    expect(preview.querySelector('[data-live-agent-card="agent-b"]')!.textContent).toContain(
      "beta",
    );
    expect(preview.querySelector(".bycoda-sigil-active")).not.toBeNull();

    act(() =>
      preview.querySelector<HTMLButtonElement>('[data-live-agent-card="agent-b"]')!.click(),
    );
    expect(props.onSelectAgent).toHaveBeenCalledExactlyOnceWith("agent-b");

    props.projectRailOpen = true;
    act(() => render());
    expect(container.querySelector("[data-live-agents-preview]")).toBeNull();
  });

  it("keeps an unfocused working agent after the other turn finishes", () => {
    props.projectRailOpen = false;
    props.activeSessionId = "session-1";
    props.liveAgents = [
      {
        id: "agent-b",
        cwd: "/workspace/beta",
        title: "Review tests",
        harness: "claude",
        activity: "Running tests",
        startedAt: Date.now() - 5_000,
        needsApproval: false,
        done: false,
      },
    ];
    act(() => render());

    const preview = container.querySelector<HTMLElement>('[data-live-agents-preview="full"]')!;
    act(() => preview.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click());
    expect(preview.querySelectorAll("[data-live-agent-card]")).toHaveLength(1);
    expect(preview.querySelector('[data-live-agent-card="agent-b"]')!.textContent).toContain(
      "beta",
    );
  });
});

it.each<SessionListDensity>(["compact", "standard", "detailed"])(
  "keeps row actions outside the row's button in %s density",
  (density) => {
    saveSessionListDisplay({ ...DEFAULT_SESSION_LIST_DISPLAY, density });
    try {
      props.onArchiveSession = vi.fn();
      props.sessions = [
        {
          ...props.sessions[0],
          linkedWorkItem: {
            kind: "pr",
            repo: "acme/app",
            number: 42,
            url: "https://github.com/acme/app/pull/42",
          },
        },
      ];
      act(render);
      expect(card().dataset.sessionDensity).toBe(density);
      expect(card().querySelector('[aria-label="Open PR #42"]')).not.toBeNull();
      for (const action of card().querySelectorAll('button, [role="button"]')) {
        expect(action.parentElement?.closest('button, [role="button"]')).toBeNull();
      }
    } finally {
      saveSessionListDisplay(DEFAULT_SESSION_LIST_DISPLAY);
    }
  },
);

it.each([
  ["archives a remote row through its own project", undefined, false],
  [
    "delays a transient archive failure without replaying it",
    "RPC_WS_DETACHED: Member detached",
    false,
  ],
  [
    "reports an uncertain archive immediately without replaying it",
    "RPC_WS_INTERRUPTED: Link interrupted",
    true,
  ],
] as const)("%s even when the open project is local", async (_label, failure, uncertain) => {
  vi.useFakeTimers();
  registerFailurePolicy(describeActionFailure);
  const show = vi.spyOn(toast, "show").mockReturnValue("sidebar-test-toast");
  const local = props.sessions[0];
  const remote = rememberRemoteProject("recent-remote", {
    id: "host-project",
    cwd: "/remote",
  } as HostProject);
  const remoteRow = { ...local, id: "remote-session", cwd: remote.key };
  const update = vi.fn().mockResolvedValue(undefined);
  if (failure) update.mockRejectedValue(new Error(failure));
  vi.spyOn(connections, "knownRemoteMachine").mockReturnValue({
    id: "remote-machine",
    environmentId: remote.environmentId,
    endpoint: "ssh://fixture",
    name: "Fixture",
  });
  const lifecycle = lifecycleClient.sessionLifecycleClient("remote-machine");
  vi.spyOn(lifecycle, "list").mockResolvedValue({ records: [], autoSettle: { afterDays: 3 } });
  vi.spyOn(lifecycleClient, "sessionLifecycleClient").mockReturnValue(lifecycle);
  const client = connections.sessionAccessForMachine("remote-machine", false, true);
  const access = vi.spyOn(connections, "sessionAccessForMachine").mockReturnValue({
    ...client,
    update,
  });
  props.lastSessionsOpen = true;
  props.lastSessionsData = { rows: [remoteRow], loading: false, error: null, refresh: vi.fn() };
  props.lastSessionsRemoteRows = [
    {
      project: remote.key,
      fresh: true,
      session: {
        id: remoteRow.id,
        projectId: remote.projectId,
        status: "idle",
        revision: 1,
        title: remoteRow.title,
        harness: remoteRow.harness,
        updatedAt: remoteRow.updatedAt,
        authorityGeneration: 3,
      },
    },
  ];
  props.onArchiveSession = vi.fn();
  await act(async () => render());
  const row = container.querySelector('[data-session-card="remote-session"]')!;
  act(() => row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
  const archive = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => item.textContent === "Archive",
  );
  await act(async () => archive!.click());
  expect(access).toHaveBeenCalledWith("remote-machine", false, true);
  expect(update).toHaveBeenCalledExactlyOnceWith("remote-session", {
    projectId: "host-project",
    authorityGeneration: 3,
    archived: true,
  });
  expect(props.onArchiveSession).not.toHaveBeenCalled();
  if (uncertain) {
    expect(show).toHaveBeenCalledWith(
      expect.objectContaining({
        tone: "danger",
        message: expect.stringContaining("outcome is unknown"),
      }),
    );
  } else {
    expect(show).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(2_999));
    expect(show).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(show).toHaveBeenCalledTimes(failure ? 1 : 0);
  }
  expect(update).toHaveBeenCalledTimes(1);
  if (!failure) {
    act(() =>
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    const rename = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent === "RenameF2",
    );
    await act(async () => rename!.click());
    const input = row.querySelector<HTMLInputElement>("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "Renamed on the owning Host",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    expect(update).toHaveBeenLastCalledWith("remote-session", {
      projectId: "host-project",
      authorityGeneration: 3,
      title: "Renamed on the owning Host",
    });
    expect(props.onRenameSession).not.toHaveBeenCalled();
  }
});

it("settles a Last sessions row on its remote Host and removes it from the active list", async () => {
  const project = rememberRemoteProject("settle-office", {
    id: "remote-project",
    cwd: "/repo",
  } as HostProject);
  const row = { ...props.sessions[0], id: "remote-settle", cwd: project.key };
  vi.spyOn(connections, "knownRemoteMachine").mockReturnValue({
    id: "office-machine",
    environmentId: project.environmentId,
    endpoint: "ssh://office",
    name: "Office",
  });
  const client = lifecycleClient.sessionLifecycleClient("office-machine");
  vi.spyOn(client, "list").mockResolvedValue({ records: [], autoSettle: { afterDays: 3 } });
  const settle = vi.spyOn(client, "settle").mockResolvedValue({
    sessionId: row.id,
    state: "settled",
    settledAt: Date.now(),
    participants: [],
  });
  const lifecycle = vi.spyOn(lifecycleClient, "sessionLifecycleClient").mockReturnValue(client);
  props.lastSessionsOpen = true;
  props.lastSessionsData = { rows: [row], loading: false, error: null, refresh: vi.fn() };
  props.lastSessionsRemoteRows = [
    {
      project: project.key,
      fresh: true,
      session: {
        id: row.id,
        projectId: project.projectId,
        status: "idle",
        revision: 1,
        title: row.title,
        harness: row.harness,
        updatedAt: row.updatedAt,
      },
    },
  ];
  await act(async () => render());
  act(() =>
    container
      .querySelector('[data-session-card="remote-settle"]')!
      .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
  );
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (entry) => entry.textContent === "Settle",
  );
  expect(item).toBeDefined();
  await act(async () => item!.click());
  expect(lifecycle).toHaveBeenCalledWith("office-machine", false);
  expect(settle).toHaveBeenCalledExactlyOnceWith(row.id);
  expect(container.querySelector('[data-session-card="remote-settle"]')).toBeNull();
});

it("settles and un-settles a remote project row through its Host", async () => {
  const project = rememberRemoteProject("project-settle-office", {
    id: "remote-project",
    cwd: "/repo",
  } as HostProject);
  const machine = {
    id: "project-settle-machine",
    environmentId: project.environmentId,
    endpoint: "ssh://office",
    name: "Office",
  };
  vi.spyOn(connections, "knownRemoteMachine").mockReturnValue(machine);
  const session = {
    id: "remote-project-session",
    projectId: project.projectId,
    status: "idle" as const,
    revision: 1,
    title: "Remote project session",
    harness: "codex" as const,
    updatedAt: Date.now(),
  };
  props.cwd = project.key;
  vi.spyOn(connections, "useRemoteProjectSessions").mockReturnValue({
    machine,
    sessions: [session],
    loaded: true,
    machinesLoaded: true,
    failed: false,
    dataState: { phase: "ready" },
    confirmPin: vi.fn(),
    refresh: vi.fn(),
  });
  const client = lifecycleClient.sessionLifecycleClient(machine.id);
  vi.spyOn(client, "list").mockResolvedValue({ records: [], autoSettle: { afterDays: 3 } });
  const settle = vi.spyOn(client, "settle").mockResolvedValue({
    sessionId: session.id,
    state: "settled",
    settledAt: Date.now(),
    participants: [],
  });
  const unsettle = vi.spyOn(client, "unsettle").mockResolvedValue({
    sessionId: session.id,
    state: "active",
    participants: [],
  });
  const lifecycle = vi.spyOn(lifecycleClient, "sessionLifecycleClient").mockReturnValue(client);

  await act(async () => render());
  const row = container.querySelector(`[data-session-card="${session.id}"] [data-session-select]`)!;
  act(() => row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (entry) => entry.textContent === "Settle",
  );
  expect(item).toBeDefined();
  await act(async () => item!.click());
  expect(lifecycle).toHaveBeenCalledWith(machine.id, false);
  expect(settle).toHaveBeenCalledExactlyOnceWith(session.id);
  expect(container.querySelector(`[data-session-card="${session.id}"]`)).toBeNull();
  const shelf = container.querySelector("[data-settled-sessions]")!;
  await act(async () => shelf.querySelector("button")!.click());
  const undo = container.querySelector<HTMLButtonElement>(
    `[data-session-card="${session.id}"] [aria-label="Un-settle ${session.title}"]`,
  )!;
  await act(async () => undo.click());
  expect(unsettle).toHaveBeenCalledExactlyOnceWith(session.id);
  expect(container.querySelector("[data-settled-sessions]")).toBeNull();
  expect(container.querySelector(`[data-session-card="${session.id}"]`)).not.toBeNull();
});

describe("long-press selection", () => {
  function press(clientX = 100) {
    const handle = card();
    handle.setPointerCapture = vi.fn();
    handle.releasePointerCapture = vi.fn();
    const emit = (target: EventTarget, type: string, x: number) =>
      act(() => {
        target.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            button: 0,
            pointerId: 1,
            clientX: x,
            clientY: 100,
          }),
        );
      });
    emit(handle, "pointerdown", clientX);
    return {
      move: (x: number) => emit(window, "pointermove", x),
      release: (x = clientX) => {
        emit(window, "pointerup", x);
        act(() => handle.click());
      },
    };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(document, "elementFromPoint").mockReturnValue(null);
    props.busySessionIds = new Set();
  });

  it("starts selecting from a card held still", () => {
    act(render);
    expect(card().querySelector("[data-session-checkbox]")).toBeNull();
    const gesture = press();
    act(() => vi.advanceTimersByTime(1500));
    gesture.release();
    expect(
      card().querySelector("[data-session-checkbox]")?.getAttribute("data-session-checkbox"),
    ).toBe("checked");
    expect(card().dataset.sessionSelected).toBe("true");
    expect(props.onSelectSession).not.toHaveBeenCalled();
  });

  it("ends a long-press selection with its last item, but not a right-click", () => {
    act(render);
    const gesture = press();
    act(() => vi.advanceTimersByTime(500));
    gesture.release();
    act(() => card().click());
    expect(card().querySelector("[data-session-checkbox]")).toBeNull();
    expect(props.onSelectSession).not.toHaveBeenCalled();

    act(() => {
      card().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    expect(card().querySelector("[data-session-checkbox]")).toBeNull();
  });

  it("treats a short press as a click and a moved press as a drag", () => {
    act(render);
    let gesture = press();
    act(() => vi.advanceTimersByTime(200));
    gesture.release();
    expect(props.onSelectSession).toHaveBeenCalledWith("session-1", { keepOpen: false });
    expect(card().querySelector("[data-session-checkbox]")).toBeNull();

    gesture = press();
    gesture.move(140);
    act(() => vi.advanceTimersByTime(600));
    gesture.release(140);
    expect(card().querySelector("[data-session-checkbox]")).toBeNull();
  });
});

describe("dragging sessions within the list", () => {
  function setup({ pinned = false } = {}) {
    const base = { ...props.sessions[0], pinned };
    props.busySessionIds = new Set();
    props.activeSessionId = "other";
    props.sessions = [
      { ...base, id: "first", updatedAt: 3000 },
      { ...base, id: "second", updatedAt: 2000 },
      { ...base, id: "third", updatedAt: 1000 },
    ];
    act(render);
  }
  const cardOf = (id: string) =>
    container.querySelector<HTMLElement>(`[data-session-card="${id}"]`)!;
  function drag(fromId: string, overId: string, { clientY = 120, holdMs = 0 } = {}) {
    const from = cardOf(fromId);
    from.setPointerCapture = vi.fn();
    from.releasePointerCapture = vi.fn();
    const over = cardOf(overId);
    over.getBoundingClientRect = () => new DOMRect(0, 100, 200, 40);
    const scroller = container.querySelector<HTMLElement>(".sidebar-session-scroll")!;
    scroller.getBoundingClientRect = () => new DOMRect(0, 0, 300, 600);
    const emit = (target: EventTarget, type: string, y: number) =>
      act(() => {
        target.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            button: 0,
            pointerId: 1,
            clientX: 50,
            clientY: y,
          }),
        );
      });
    emit(from, "pointerdown", 300);
    emit(window, "pointermove", clientY);
    act(() => vi.advanceTimersByTime(holdMs));
    emit(window, "pointerup", clientY);
  }
  const order = () =>
    container.querySelectorAll<HTMLElement>("[data-session-card]").length &&
    [...container.querySelectorAll<HTMLElement>("[data-session-card]")].map(
      (card) => card.dataset.sessionCard,
    );

  beforeEach(() => vi.useFakeTimers());

  it("moves a pinned session released over another pinned card without grouping them", () => {
    setup({ pinned: true });
    drag("third", "first", { holdMs: 300 });
    expect(order()).toEqual(["first", "third", "second"]);
    expect(loadSessionFolders("/workspace/project")).toEqual([]);
  });

  it("places a pinned session above a pinned card dropped on its top edge", () => {
    setup({ pinned: true });
    drag("third", "first", { clientY: 104 });
    expect(order()).toEqual(["third", "first", "second"]);
  });

  it("groups inside a folder as a subfolder", () => {
    localStorage.setItem(
      "bycoda.sessionFolders",
      JSON.stringify({
        "/workspace/project": [
          { id: "work", name: "Work", sessionIds: ["first", "second"], collapsed: false },
        ],
      }),
    );
    setup();
    drag("third", "first", { holdMs: 750 });
    const folders = loadSessionFolders("/workspace/project");
    const sub = folders.find((folder) => folder.parentId === "work");
    expect(sub?.sessionIds).toEqual(["first", "third"]);
    expect(folders.find((folder) => folder.id === "work")?.sessionIds).toEqual(["second"]);
    expect(listRow("third")?.getAttribute("data-session-folder-owner")).toBe(sub!.id);
  });

  it("drags a folder into another folder, then back to the top level", () => {
    localStorage.setItem(
      "bycoda.sessionFolders",
      JSON.stringify({
        "/workspace/project": [
          { id: "work", name: "Work", sessionIds: ["first"], collapsed: false },
          { id: "later", name: "Later", sessionIds: ["second"], collapsed: false },
        ],
      }),
    );
    setup();
    const header = (id: string) =>
      container.querySelector<HTMLButtonElement>(
        `[data-session-folder="${id}"] [data-folder-row]`,
      )!;
    const dragFolder = (id: string, over: Element) => {
      const handle = header(id);
      handle.setPointerCapture = vi.fn();
      handle.releasePointerCapture = vi.fn();
      vi.spyOn(document, "elementFromPoint").mockReturnValue(over);
      const emit = (target: EventTarget, type: string, y: number) =>
        act(() => {
          target.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              button: 0,
              pointerId: 2,
              clientX: 40,
              clientY: y,
            }),
          );
        });
      emit(handle, "pointerdown", 300);
      emit(window, "pointermove", 120);
      emit(window, "pointerup", 120);
    };
    dragFolder("later", cardOf("first"));
    expect(loadSessionFolders("/workspace/project").find((f) => f.id === "later")?.parentId).toBe(
      "work",
    );
    // The list itself shows the move; no confirmation notice is added.
    expect(document.body.textContent).not.toContain("Moved to Work");
    dragFolder("work", cardOf("second"));
    expect(loadSessionFolders("/workspace/project").find((f) => f.id === "work")?.parentId).toBe(
      undefined,
    );
    dragFolder("later", cardOf("third"));
    expect(loadSessionFolders("/workspace/project").find((f) => f.id === "later")?.parentId).toBe(
      undefined,
    );
  });

  it("groups only after the session rests on the card for the group delay", () => {
    setup();
    drag("third", "first", { holdMs: 750 });
    const folders = loadSessionFolders("/workspace/project");
    expect(folders).toHaveLength(1);
    expect(folders[0].sessionIds).toEqual(["first", "third"]);
    expect(document.body.textContent).not.toContain("Group created");
    expect(
      [...document.querySelectorAll("button")].some((button) => button.textContent === "Undo"),
    ).toBe(false);
  });
});

it("deletes only its own card by key", () => {
  props.onDeleteSession = vi.fn();
  props.sessions = [props.sessions[0], { ...props.sessions[0], id: "other" }];
  act(render);
  act(() =>
    container
      .querySelector<HTMLElement>('[data-session-card="other"]')!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true })),
  );
  act(() =>
    card()
      .querySelector<HTMLElement>("[data-session-select]")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })),
  );
  expect(props.onDeleteSession).toHaveBeenCalledExactlyOnceWith("session-1");
});

describe("sessions hidden by a filter", () => {
  it("offers to clear the filters that hide every session", () => {
    localStorage.setItem(
      "bycoda.sessionSidebarFilters",
      JSON.stringify({
        status: { working: false, needsApproval: true, done: false },
      }),
    );
    props.busySessionIds = new Set();
    act(() => render());
    expect(card()).toBeNull();
    const clear = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.startsWith("Clear filters"),
    );
    expect(clear?.textContent).toBe("Clear filters (1 session hidden)");
    act(() => clear!.click());
    expect(card()).not.toBeNull();
    expect(
      JSON.parse(localStorage.getItem("bycoda.sessionSidebarFilters")!).status.needsApproval,
    ).toBe(false);
  });
});

describe("opening a session", () => {
  it("only shows opening for a slow selection and clears it when the selection settles", async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    props.onSelectSession = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    props.sessions = [1, 2].map((n) => ({
      ...props.sessions[0],
      id: `session-${n}`,
      updatedAt: 100 - n,
    }));
    props.busySessionIds = new Set();
    act(() => render());
    const second = () => container.querySelector<HTMLElement>('[data-session-card="session-2"]')!;
    act(() => second().click());
    expect(props.onSelectSession).toHaveBeenCalledWith("session-2", { keepOpen: false });
    expect(second().textContent).not.toContain("Opening…");
    await act(async () => finish());
    act(() => vi.advanceTimersByTime(600));
    expect(second().textContent).not.toContain("Opening…");
    act(() => second().click());
    act(() => vi.advanceTimersByTime(600));
    expect(second().textContent).toContain("Opening…");
    await act(async () => finish());
    expect(second().textContent).not.toContain("Opening…");
    vi.useRealTimers();
  });
});

it("keeps full keyboard navigation order while mounting a bounded row window", () => {
  props.sessions = Array.from({ length: 100 }, (_, index) => ({
    ...props.sessions[0],
    id: `paged-${index}`,
    updatedAt: 100 - index,
  }));
  props.activeSessionId = "paged-0";
  props.onSessionNavigationOrder = vi.fn();
  act(render);
  const mounted = Array.from(
    container.querySelectorAll<HTMLElement>("[data-session-card]"),
    (row) => row.dataset.sessionCard,
  );
  expect(mounted.length).toBeLessThan(32);
  // Every row with its owner, so keyboard stepping can cross computers.
  expect(props.onSessionNavigationOrder).toHaveBeenLastCalledWith(
    Array.from({ length: 100 }, (_, index) => ({ id: `paged-${index}`, cwd: props.cwd })),
  );
  props.activeSessionId = "paged-99";
  act(render);
  expect(container.querySelector('[data-session-card="paged-99"]')).not.toBeNull();
});

it.each(["arrow", "right-click", "projectless overflow"] as const)(
  "opens the shared project selector from the workspace New session %s",
  async (trigger) => {
    props.onNew = vi.fn();
    props.onNewListedSession = vi.fn();
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    props.compactProjectRail = trigger === "arrow";
    if (trigger === "projectless overflow") props.cwd = "~";
    props.recents = [{ path: "/workspace/other", openedAt: Date.now() }];
    await act(async () => render());
    const primary = container.querySelector<HTMLButtonElement>(
      'button[data-usage-guide="new-session"]',
    )!;
    expect(primary.querySelector('svg[stroke="currentColor"]')).not.toBeNull();
    const disclosure = container.querySelector<HTMLButtonElement>(
      'button[data-split-part="menu"]',
    )!;
    const direct = disclosure.getAttribute("aria-haspopup") === "dialog";
    expect(disclosure.getAttribute("aria-haspopup")).toBe(direct ? "dialog" : "menu");
    expect(disclosure.getAttribute("aria-label")).toBe(
      direct ? "Choose project" : "Session actions",
    );
    await act(async () => primary.click());
    expect(props.onNew).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    const rightClick = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    await act(async () => {
      if (trigger === "right-click") primary.dispatchEvent(rightClick);
      else disclosure.click();
    });
    if (trigger !== "right-click" && !direct) {
      await act(async () =>
        [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
          .find((item) => item.textContent === "Choose project")!
          .click(),
      );
    }
    expect(document.querySelector('[role="menu"]')).toBeNull();
    if (trigger === "right-click") expect(rightClick.defaultPrevented).toBe(true);
    expect(props.onNew).toHaveBeenCalledOnce();
    expect(props.onNewListedSession).not.toHaveBeenCalled();
    const target = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] [role="option"]'),
    ].find((option) => option.textContent?.endsWith("other"))!;
    await act(async () => target.click());
    expect(props.onNewListedSession).toHaveBeenCalledExactlyOnceWith("/workspace/other");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  },
);

it("opens a project selector for an explicit global New request without creating a session", async () => {
  props.lastSessionsOpen = true;
  props.onNewListedSession = vi.fn();
  props.onNew = vi.fn();
  props.recents = [{ path: "/workspace/project", openedAt: Date.now() }];
  props.newListedSessionRequest = 0;
  await act(async () => render());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  props.newListedSessionRequest = 1;
  await act(async () => render());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("New session in");
  expect(props.onNew).not.toHaveBeenCalled();
  expect(props.onNewListedSession).not.toHaveBeenCalled();
  await act(async () =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => render());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => render());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it.each(["standard", "compact", "detailed"] as const)(
  "opens the action menu on %s Last sessions rows and settles the target",
  async (density) => {
    saveSessionListDisplay({ ...DEFAULT_SESSION_LIST_DISPLAY, density });
    vi.mocked(useLocalLifecycleMachine).mockReturnValue("local");
    setSessionLifecycleList({ records: [], autoSettle: { afterDays: 3 } });
    const client = lifecycleClient.sessionLifecycleClient("local");
    const settle = vi.spyOn(client, "settle").mockResolvedValue({
      sessionId: "foreign-session",
      state: "settled",
      participants: [],
      settledAt: Date.now(),
    });
    vi.spyOn(lifecycleClient, "sessionLifecycleClient").mockReturnValue(client);
    const foreign = {
      ...props.sessions[0],
      id: "foreign-session",
      pinned: true,
      cwd: "/workspace/other",
      title: "Other conversation",
    };
    props.lastSessionsOpen = true;
    props.lastSessionsData = { rows: [foreign], loading: false, error: null, refresh: vi.fn() };
    props.onArchiveSession = vi.fn(async () => {});
    props.onDeleteSession = vi.fn(async () => {});
    props.onPinSession = vi.fn();
    try {
      await act(async () => render());
      const row = container.querySelector('[data-session-card="foreign-session"]')!;
      expect(row.querySelector('button[aria-label="Pin"]')).toBeNull();
      expect(row.querySelector('[data-session-project-slot][data-pinned="true"]')).toBeNull();
      act(() =>
        row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
      );
      const menu = document.querySelector('[aria-label="Session actions"]');
      const items = [...(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
      expect(items.map((item) => item.textContent)).toEqual(
        expect.arrayContaining(["Settle", "Archive", "Delete"]),
      );
      await act(async () => items.find((item) => item.textContent === "Settle")!.click());
      expect(settle).toHaveBeenCalledWith("foreign-session", false);
      // A settled pinned conversation keeps its place in the Pinned block, like a project list.
      expect(container.querySelector('[data-session-card="foreign-session"]')).not.toBeNull();
      expect(container.querySelector("[data-pinned-sessions]")).not.toBeNull();
      expect(props.onArchiveSession).not.toHaveBeenCalled();
      expect(props.onDeleteSession).not.toHaveBeenCalled();
      expect(props.lastSessionsData.refresh).not.toHaveBeenCalled();
      expect(props.onPinSession).not.toHaveBeenCalled();
    } finally {
      vi.mocked(useLocalLifecycleMachine).mockReturnValue(undefined);
    }
  },
);

it("moves a settled Last sessions row to the Settled shelf instead of dropping it", async () => {
  vi.mocked(useLocalLifecycleMachine).mockReturnValue("local");
  setSessionLifecycleList({ records: [], autoSettle: { afterDays: 3 } });
  const client = lifecycleClient.sessionLifecycleClient("local");
  vi.spyOn(client, "settle").mockResolvedValue({
    sessionId: "foreign-loose",
    state: "settled",
    participants: [],
    settledAt: Date.now(),
  });
  vi.spyOn(lifecycleClient, "sessionLifecycleClient").mockReturnValue(client);
  const foreign = {
    ...props.sessions[0],
    id: "foreign-loose",
    pinned: false,
    cwd: "/workspace/other",
    title: "Loose conversation",
  };
  props.lastSessionsOpen = true;
  props.lastSessionsData = { rows: [foreign], loading: false, error: null, refresh: vi.fn() };
  try {
    await act(async () => render());
    const row = container.querySelector('[data-session-card="foreign-loose"]')!;
    expect(container.querySelector("[data-global-project-group]")).toBeNull();
    act(() =>
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    const menu = document.querySelector('[aria-label="Session actions"]');
    const settleItem = [...(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])].find(
      (item) => item.textContent === "Settle",
    )!;
    await act(async () => settleItem.click());
    const shelf = container.querySelector<HTMLElement>("[data-settled-sessions]");
    expect(shelf).not.toBeNull();
    // The shelf starts collapsed; opening it shows the settled row again.
    expect(container.querySelector('[data-session-card="foreign-loose"]')).toBeNull();
    await act(async () => shelf!.querySelector<HTMLButtonElement>("button")!.click());
    expect(container.querySelector('[data-session-card="foreign-loose"]')).not.toBeNull();
  } finally {
    vi.mocked(useLocalLifecycleMachine).mockReturnValue(undefined);
  }
});

it("confirms deletion of the exact Last sessions row before invoking local removal", async () => {
  const listed = { ...props.sessions[0], id: "foreign-delete", cwd: "/workspace/other" };
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  vi.stubGlobal("confirm", confirm);
  props.busySessionIds = new Set();
  props.lastSessionsOpen = true;
  props.lastSessionsData = { rows: [listed], loading: false, error: null, refresh: vi.fn() };
  const remove = vi.fn(async () => true);
  props.onDeleteSession = remove;
  await act(async () => render());
  const row = container.querySelector('[data-session-card="foreign-delete"]')!;
  const clickDelete = async () => {
    act(() =>
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (entry) => entry.textContent === "Delete",
    );
    await act(async () => item!.click());
  };
  await clickDelete();
  expect(remove).not.toHaveBeenCalled();
  await clickDelete();
  expect(remove).toHaveBeenCalledExactlyOnceWith("foreign-delete", listed);
  expect(props.lastSessionsData.refresh).toHaveBeenCalledOnce();
});

it("shows activity age without total work in detailed rows", async () => {
  saveSessionListDisplay({ ...DEFAULT_SESSION_LIST_DISPLAY, density: "detailed" });
  const plain = {
    ...props.sessions[0],
    id: "global-plain",
    cwd: "/workspace/plain",
    branch: undefined,
    repo: undefined,
    workedMs: 5_000,
    lastActivityAt: Date.now() - 25 * 3_600_000,
  };
  const branched = {
    ...props.sessions[0],
    id: "global-branched",
    cwd: "/workspace/git",
    branch: "main",
    workedMs: 12_000,
    lastActivityAt: Date.now(),
  };
  props.lastSessionsOpen = true;
  props.lastSessionsData = {
    rows: [plain, branched],
    loading: false,
    error: null,
    refresh: vi.fn(),
  };
  await act(async () => render());
  expect(container.querySelector('[data-session-card="global-plain"]')?.textContent).toContain(
    "1d",
  );
  const current = container.querySelector('[data-session-card="global-branched"]')!;
  expect(current.textContent).toContain("now");
  expect(current.textContent).not.toContain("12s");
});

it("hides sub-second 0s worked durations in All sessions detailed rows", async () => {
  saveSessionListDisplay({ ...DEFAULT_SESSION_LIST_DISPLAY, density: "detailed" });
  const zeroWorked = {
    ...props.sessions[0],
    id: "global-zero",
    cwd: "/workspace/zero",
    branch: "main",
    workedMs: 0,
  };
  props.lastSessionsOpen = true;
  props.lastSessionsData = {
    rows: [zeroWorked],
    loading: false,
    error: null,
    refresh: vi.fn(),
  };
  await act(async () => render());
  const row = container.querySelector('[data-session-card="global-zero"]')!;
  expect(row.textContent).not.toContain("0s");
});
