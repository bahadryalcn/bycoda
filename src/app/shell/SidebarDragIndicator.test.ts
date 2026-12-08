// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatSessionTitle } from "../../features/sessions/model/session";
import { loadSessionFolders } from "../../features/sessions/model/sessionFolders";
import { toast } from "../../shared/ui/ToastRegion";
import { Sidebar } from "./Sidebar";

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

const CWD = "/workspace/project";

let container: HTMLDivElement;
let root: Root;
let props: ComponentProps<typeof Sidebar>;

function session(id: string) {
  return {
    id,
    cwd: CWD,
    harness: "codex" as const,
    model: "",
    runtimeMode: "supervised" as const,
    title: formatSessionTitle("codex", `Conversation ${id}`),
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

const render = () => act(async () => root.render(createElement(Sidebar, props)));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
    clear: () => stored.clear(),
  });
  props = {
    cwd: CWD,
    open: true,
    sessions: [session("one"), session("two"), session("three")],
    busySessionIds: new Set(),
    approvalSessionIds: new Set(),
    activeSessionId: "one",
    status: "idle",
    pending: false,
    tab: "sessions",
    filesSearchOpen: false,
    onSelectSession: vi.fn(),
    onRenameSession: vi.fn(),
    onOpenFile: vi.fn(),
    onTabChange: vi.fn(),
    onFilesSearchOpenChange: vi.fn(),
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => window.dispatchEvent(new Event("blur")));
  act(() => root.unmount());
  toast.dismissAll();
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const tabLabels = () =>
  [...container.querySelectorAll<HTMLElement>('[role="tab"]')].map((tab) =>
    tab.getAttribute("aria-label"),
  );

function key(target: Element, init: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

describe("sidebar view tabs without dragging", () => {
  it("moves a tab with Alt+Arrow and announces the new place", async () => {
    await render();
    const [first] = tabLabels();
    expect(first).toMatch(/^Sessions/);
    const button = container.querySelector<HTMLElement>('[role="tab"]')!;
    // Plain arrows rove focus through the shared tab list without reordering.
    key(button, { key: "ArrowRight" });
    expect(document.activeElement).toBe(container.querySelectorAll('[role="tab"]')[1]);
    expect(tabLabels()[0]).toBe(first);
    const moved = key(button, { key: "ArrowRight", altKey: true });
    expect(moved.defaultPrevented).toBe(true);
    expect(tabLabels()[1]).toBe(first);
    expect(document.querySelector("[data-drag-announcer]")?.textContent).toBe(
      "Moved Sessions to position 2 of 3",
    );
  });

  it("offers Move Left / Move Right in the tab menu, disabled at the ends", async () => {
    await render();
    const openMenu = (index: number) => {
      act(() => {
        container
          .querySelectorAll('[role="tab"]')
          [index].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      });
      return document.querySelector<HTMLElement>('[role="menu"]')!;
    };
    const item = (menu: HTMLElement, label: string) =>
      [...menu.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent === label,
      )!;
    const firstMenu = openMenu(0);
    expect(item(firstMenu, "Move left").disabled).toBe(true);
    expect(item(firstMenu, "Move right").disabled).toBe(false);
    const original = tabLabels();
    act(() => item(firstMenu, "Move right").click());
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(tabLabels()).toEqual([original[1], original[0], original[2]]);
    const lastMenu = openMenu(2);
    expect(item(lastMenu, "Move left").disabled).toBe(false);
    expect(item(lastMenu, "Move right").disabled).toBe(true);
  });
});

describe("session drag chip and indicators", () => {
  function card(id: string) {
    return container.querySelector<HTMLElement>(`[data-session-card="${id}"]`)!;
  }
  function pointer(target: EventTarget, type: string, x: number, y: number) {
    const event = new Event(type, { bubbles: true });
    Object.assign(event, {
      pointerId: 1,
      button: 0,
      clientX: x,
      clientY: y,
      screenX: x,
      screenY: y,
    });
    act(() => {
      target.dispatchEvent(event);
    });
  }
  // The list is measured from layout, which happy-dom does not have: give the scroller and the
  // dragged and target cards boxes (target card at y 100-140, dragged card 44px tall).
  function startDrag(overId: string, sourceId = "one") {
    const source = card(sourceId);
    const over = card(overId);
    Object.assign(source, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() });
    vi.spyOn(source, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 200, 44));
    vi.spyOn(source.closest("li")!, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 200, 44),
    );
    vi.spyOn(over, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 200, 40));
    vi.spyOn(
      container.querySelector<HTMLElement>(".sidebar-session-scroll")!,
      "getBoundingClientRect",
    ).mockReturnValue(new DOMRect(0, 0, 300, 600));
    pointer(source, "pointerdown", 20, 10);
    pointer(window, "pointermove", 20, 120);
    return over;
  }

  it("shows a compact drag chip, draws before/after lines on reorderable rows, and clears on Escape", async () => {
    props.sessions = [
      { ...session("one"), pinned: true },
      { ...session("two"), pinned: true },
      session("three"),
    ];
    await render();
    const over = startDrag("two");
    expect(document.querySelectorAll(".pointer-drag-chip")).toHaveLength(1);
    expect(document.querySelector(".pointer-drag-chip [data-session-card]")).toBeNull();
    expect(document.querySelector(".pointer-drop-hint")).toBeNull();
    // Upper edge of a reorderable (pinned) target card draws a clean before line and opens a slot.
    pointer(window, "pointermove", 20, 104);
    expect(over.getAttribute("data-drop-indicator")).toBe("before");
    expect(over.closest("li")!.style.getPropertyValue("padding-block-start")).toBe("44px");
    expect(document.querySelector(".pointer-drag-preview-label")).toBeNull();
    // Lower edge moves the line and slot to after.
    pointer(window, "pointermove", 20, 136);
    expect(over.getAttribute("data-drop-indicator")).toBe("after");
    expect(over.closest("li")!.style.getPropertyValue("padding-block-end")).toBe("44px");
    // Over its own slot clears the indicator and slot.
    pointer(window, "pointermove", 20, 20);
    expect(document.querySelector("[data-drop-indicator]")).toBeNull();
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(document.querySelector(".pointer-drag-chip")).toBeNull();
    expect(over.closest("li")!.getAttribute("style") ?? "").not.toContain("padding-block");
    expect(document.documentElement.classList.contains("is-grabbing")).toBe(false);
  });

  it("drags all multi-selected sessions together, dims them, ignores selected targets, and groups them all", async () => {
    vi.useFakeTimers();
    await render();
    // Ctrl+Click first session, then plain-click second session (checkboxes are now visible).
    act(() => {
      card("one").dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }),
      );
    });
    act(() => {
      card("two").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    expect(container.querySelector("[data-session-bulk-bar]")?.textContent).toContain("2 selected");

    const one = card("one");
    const two = card("two");
    const three = card("three");
    Object.assign(one, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() });
    vi.spyOn(one, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 200, 44));
    vi.spyOn(two, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 50, 200, 44));
    vi.spyOn(three, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 200, 44));
    vi.spyOn(
      container.querySelector<HTMLElement>(".sidebar-session-scroll")!,
      "getBoundingClientRect",
    ).mockReturnValue(new DOMRect(0, 0, 300, 600));

    pointer(one, "pointerdown", 20, 10);
    // Moving over the other selected card ("two") treats it as self (no bogus target).
    pointer(window, "pointermove", 20, 70);
    expect(document.querySelector(".pointer-drag-chip-count")?.textContent).toBe("2");
    expect(one.className).toContain("opacity-35");
    expect(two.className).toContain("opacity-35");
    expect(two.getAttribute("data-drop-indicator")).toBeNull();

    // Moving onto unselected "three" and dwelling groups all 3 sessions together.
    pointer(window, "pointermove", 20, 120);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(three.getAttribute("data-drop-indicator")).toBe("group");
    pointer(window, "pointerup", 20, 120);
    const folders = loadSessionFolders(CWD);
    expect(folders).toHaveLength(1);
    expect(folders[0].sessionIds).toEqual(expect.arrayContaining(["one", "two", "three"]));
  });

  it("does not draw a fake reorder line on loose rows and arms grouping cleanly after dwell", async () => {
    vi.useFakeTimers();
    await render();
    const over = startDrag("two");
    // Loose rows sort by recency: no fake before/after reorder line, only the dwell countdown.
    pointer(window, "pointermove", 20, 104);
    expect(over.getAttribute("data-drop-indicator")).toBeNull();
    expect(document.querySelector('[data-session-dwell="waiting"]')).not.toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(over.getAttribute("data-drop-indicator")).toBe("group");
    expect(document.querySelector('[data-session-dwell="ready"]')).not.toBeNull();
    expect(document.querySelector("[data-session-group-cue]")).not.toBeNull();
    expect(document.querySelector(".pointer-drag-preview-label")?.textContent).toBe(
      "Release to group",
    );
    expect(container.textContent).not.toContain("Release to group");
    act(() => window.dispatchEvent(new Event("pointercancel")));
    expect(document.querySelector("[data-drop-indicator]")).toBeNull();
    expect(document.querySelector(".pointer-drag-chip")).toBeNull();
  });

  it("groups on drop and exposes an Undo toast action that restores the previous folders", async () => {
    vi.useFakeTimers();
    const toastSpy = vi.spyOn(toast, "show");
    await render();
    startDrag("two");
    pointer(window, "pointermove", 20, 120);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    pointer(window, "pointerup", 20, 120);
    expect(loadSessionFolders(CWD)).toHaveLength(1);
    const lastCall = toastSpy.mock.calls.at(-1)?.[0];
    expect(lastCall?.id).toBe("session-folder-undo");
    expect(lastCall?.action?.label).toBe("Undo");
    act(() => {
      lastCall?.action?.onClick();
    });
    expect(loadSessionFolders(CWD)).toHaveLength(0);
  });

  it("shows an explicit ungroup drop zone while dragging a foldered session and spring-opens closed folders", async () => {
    vi.useFakeTimers();
    localStorage.setItem(
      "bycoda.sessionFolders",
      JSON.stringify({
        [CWD]: [
          { id: "work", name: "Work", sessionIds: ["one"], collapsed: false },
          { id: "closed", name: "Closed", sessionIds: ["two"], collapsed: true },
        ],
      }),
    );
    await render();
    const source = card("one");
    const closedFolder = container.querySelector<HTMLElement>('[data-session-folder="closed"]')!;
    Object.assign(source, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() });
    vi.spyOn(source, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 200, 44));
    vi.spyOn(closedFolder, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 200, 32));
    vi.spyOn(
      container.querySelector<HTMLElement>(".sidebar-session-scroll")!,
      "getBoundingClientRect",
    ).mockReturnValue(new DOMRect(0, 0, 300, 600));
    pointer(source, "pointerdown", 20, 10);
    pointer(window, "pointermove", 20, 115);
    expect(container.querySelector("[data-session-ungroup-zone]")).not.toBeNull();
    expect(
      closedFolder.querySelector("[data-folder-row]")?.hasAttribute("data-folder-spring-open"),
    ).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(loadSessionFolders(CWD).find((f) => f.id === "closed")?.collapsed).toBe(false);
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(container.querySelector("[data-session-ungroup-zone]")).toBeNull();
  });

  it("removes the drag chip when the session list unmounts mid-drag", async () => {
    await render();
    startDrag("two");
    pointer(window, "pointermove", 20, 104);
    expect(document.querySelector(".pointer-drag-chip")).not.toBeNull();
    act(() => root.unmount());
    expect(document.querySelector(".pointer-drag-chip")).toBeNull();
    expect(document.querySelector("[data-drop-indicator]")).toBeNull();
    root = createRoot(container);
  });
});

describe("session folder drag indicator", () => {
  const folderRow = (id: string) =>
    container.querySelector<HTMLElement>(`[data-session-folder="${id}"] [data-folder-row]`)!;
  const folder = (id: string) =>
    container.querySelector<HTMLElement>(`[data-session-folder="${id}"]`)!;
  async function renderWithFolders() {
    localStorage.setItem(
      "bycoda.sessionFolders",
      JSON.stringify({
        [CWD]: [
          { id: "work", name: "Work", sessionIds: ["one"], collapsed: false },
          { id: "later", name: "Later", sessionIds: ["two"], collapsed: false },
        ],
      }),
    );
    await render();
  }
  function emit(target: EventTarget, type: string, y: number) {
    act(() => {
      target.dispatchEvent(
        new PointerEvent(type, { bubbles: true, button: 0, pointerId: 2, clientX: 40, clientY: y }),
      );
    });
  }
  function dragFolder(id: string, over: Element, y: number) {
    const handle = folderRow(id);
    Object.assign(handle, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() });
    vi.spyOn(over, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 200, 40));
    vi.spyOn(document, "elementFromPoint").mockReturnValue(over);
    emit(handle, "pointerdown", 300);
    emit(window, "pointermove", y);
    return handle;
  }

  it("draws the landing mark through the shared indicator, uses the compact drag chip, and clears on Escape", async () => {
    await renderWithFolders();
    const over = folderRow("work");
    dragFolder("later", over, 120);
    expect(folder("later").getAttribute("data-dragging")).toBe("true");
    expect(over.getAttribute("data-drop-indicator")).toBe("inside");
    expect(document.querySelectorAll("[data-drop-indicator]")).toHaveLength(1);
    expect(document.querySelectorAll(".pointer-drag-chip")).toHaveLength(1);
    const chip = document.querySelector(".pointer-drag-chip");
    expect(chip?.querySelector(".pointer-drag-chip-title")?.textContent).toBe("Later");
    expect(chip?.querySelector(".pointer-drag-preview-label")?.textContent).toBe(
      "Release to add to the folder",
    );
    expect(document.querySelector("[data-folder-drop]")).toBeNull();
    // The top edge of a folder header places the dragged folder before it, and the bottom edge
    // places it after even when the target folder is expanded.
    emit(window, "pointermove", 102);
    expect(folder("work").getAttribute("data-drop-indicator")).toBe("before");
    expect(over.getAttribute("data-drop-indicator")).toBeNull();
    expect(document.querySelectorAll("[data-drop-indicator]")).toHaveLength(1);
    emit(window, "pointermove", 136);
    expect(folder("work").getAttribute("data-drop-indicator")).toBe("after");
    expect(over.getAttribute("data-drop-indicator")).toBeNull();
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(document.querySelector("[data-drop-indicator]")).toBeNull();
    expect(document.querySelector(".pointer-drag-chip")).toBeNull();
    expect(document.querySelector("[data-folder-dragging]")).toBeNull();
    expect(document.querySelector("[data-session-folder][data-dragging]")).toBeNull();
    expect(document.documentElement.classList.contains("is-grabbing")).toBe(false);
  });

  it("marks a folder it cannot move into itself as blocked", async () => {
    await renderWithFolders();
    const over = folderRow("work");
    dragFolder("work", over, 120);
    expect(over.getAttribute("data-drop-indicator")).toBe("blocked");
    const chip = document.querySelector<HTMLElement>(".pointer-drag-chip");
    expect(chip?.dataset.action).toBe("blocked");
    expect(chip?.querySelector(".pointer-drag-chip-title")?.textContent).toBe("Work");
    expect(chip?.querySelector(".pointer-drag-preview-label")?.textContent).toBe(
      "Cannot drop here",
    );
    act(() => window.dispatchEvent(new Event("blur")));
    expect(document.querySelector("[data-drop-indicator]")).toBeNull();
    expect(document.querySelector(".pointer-drag-chip")).toBeNull();
  });

  it("clears the folder mark when the sidebar unmounts mid-drag", async () => {
    await renderWithFolders();
    const source = folder("later");
    dragFolder("later", folderRow("work"), 120);
    expect(source.getAttribute("data-dragging")).toBe("true");
    expect(document.querySelector("[data-drop-indicator]")).not.toBeNull();
    act(() => root.unmount());
    expect(source.hasAttribute("data-dragging")).toBe(false);
    expect(source.hasAttribute("data-folder-dragging")).toBe(false);
    expect(document.querySelector("[data-drop-indicator]")).toBeNull();
    expect(document.querySelector(".pointer-drag-chip")).toBeNull();
    root = createRoot(container);
  });

  it("keeps a folder in rename mode a drop target with the same row marker", async () => {
    await renderWithFolders();
    act(() => {
      folderRow("work").dispatchEvent(
        new KeyboardEvent("keydown", { key: "F2", bubbles: true, cancelable: true }),
      );
    });
    const renaming = folderRow("work");
    expect(renaming.querySelector("input")).not.toBeNull();
    dragFolder("later", renaming, 120);
    expect(renaming.getAttribute("data-drop-indicator")).toBe("inside");
  });
});
