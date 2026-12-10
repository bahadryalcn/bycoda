// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TitleBar, type Tab } from "./TitleBar";

vi.mock("./WindowControls", () => ({
  WindowControls: () => createElement("div", { "data-window-controls": "" }),
}));

let container: HTMLDivElement;
let root: Root;

function tab(id: string, overrides: Partial<Tab> = {}): Tab {
  return {
    id,
    project: "project",
    title: id,
    more: [],
    sessionCount: 1,
    harnesses: ["codex"],
    busyHarnesses: [],
    doneHarnesses: [],
    files: [],
    ...overrides,
  };
}

function render(tabs: Tab[]) {
  act(() =>
    root.render(
      createElement(TitleBar, {
        tabs,
        activeId: "active",
        cwd: "/project",
        onToggleSidebar: vi.fn(),
        onNew: vi.fn(),
        onSelect: vi.fn(),
        onClose: vi.fn(),
        onCloseMany: vi.fn(),
        onReorder: vi.fn(),
      }),
    ),
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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

describe("title tab response status", () => {
  it("shows a teal completion check until the response is seen", () => {
    render([tab("done", { doneHarnesses: ["codex"] }), tab("active")]);

    const doneTab = container.querySelector('[data-title-tab-id="done"]')!;
    expect(doneTab.querySelector('[data-harness-status="done"]')).not.toBeNull();
    expect(doneTab.querySelector("svg")?.getAttribute("data-tone")).toBe("success");
    expect(doneTab.querySelector("button")?.getAttribute("aria-label")).toContain(
      "Response complete",
    );

    render([tab("done"), tab("active")]);
    expect(
      container.querySelector('[data-title-tab-id="done"] [data-harness-status="idle"]'),
    ).not.toBeNull();
  });

  it("keeps the loading indicator ahead of completion for the same provider", () => {
    render([
      tab("working", {
        busyHarnesses: ["codex"],
        doneHarnesses: ["codex"],
      }),
      tab("active"),
    ]);

    expect(
      container.querySelector('[data-title-tab-id="working"] [data-harness-status="busy"]'),
    ).not.toBeNull();
  });
});

it.each(["/project", ""])(
  "offers no rail or session sidebar toggle in a detached window (cwd: %j)",
  (cwd) => {
    act(() =>
      root.render(
        createElement(TitleBar, {
          detached: true,
          tabs: [tab("active")],
          activeId: "active",
          cwd,
          projectRailOpen: false,
          sessionSidebarOpen: false,
          onToggleSidebar: vi.fn(),
          onNew: vi.fn(),
          onSelect: vi.fn(),
          onClose: vi.fn(),
          onCloseMany: vi.fn(),
          onReorder: vi.fn(),
        }),
      ),
    );

    expect(container.querySelector('button[aria-label^="Toggle Session Sidebar"]')).toBeNull();
    expect(
      container.querySelector(
        'button[aria-label^="Collapse to rail"], button[aria-label^="Hide panel"], button[aria-label^="Show sidebar"], button[aria-label^="Hide sidebar"], button[aria-label^="Show panel"]',
      ),
    ).toBeNull();
  },
);

it.each([
  [false, false, true, "Show sidebar", "SidebarRail"],
  [true, false, true, "Show panel", "SidebarFull"],
  [false, true, true, "Hide panel", "SidebarRailPanel"],
  [true, true, true, "Collapse to rail", "SidebarFull"],
  [true, true, false, "Hide sidebar", "SidebarFull"],
] as const)(
  "names the sidebar action for rail=%s, panel=%s, compact=%s",
  (projectRailOpen, sessionSidebarOpen, compactProjectRail, label, icon) => {
    act(() =>
      root.render(
        createElement(TitleBar, {
          tabs: [tab("active")],
          activeId: "active",
          cwd: "/project",
          spansWindow: true,
          projectRailOpen,
          sessionSidebarOpen,
          compactProjectRail,
          onToggleSidebar: vi.fn(),
          onNew: vi.fn(),
          onSelect: vi.fn(),
          onClose: vi.fn(),
          onCloseMany: vi.fn(),
          onReorder: vi.fn(),
        }),
      ),
    );

    expect(container.querySelector('button[aria-label^="Toggle Session Sidebar"]')).toBeNull();
    const toggle = container.querySelector(`[data-title-lead] button[aria-label^="${label}"]`);
    expect(toggle).not.toBeNull();
    expect(toggle?.hasAttribute("aria-pressed")).toBe(false);
    expect(toggle?.querySelector("svg")?.getAttribute("data-icon")).toBe(icon);
  },
);

it.each([true, false])(
  "keeps search/new fallback only while session sidebar is closed (open: %s)",
  (sessionSidebarOpen) => {
    const onNew = vi.fn();
    const onGoToFile = vi.fn();
    act(() =>
      root.render(
        createElement(TitleBar, {
          tabs: [tab("active")],
          activeId: "active",
          cwd: "/project",
          projectRailOpen: false,
          sessionSidebarOpen,
          onToggleSidebar: vi.fn(),
          onNew,
          onGoToFile,
          onSelect: vi.fn(),
          onClose: vi.fn(),
          onCloseMany: vi.fn(),
          onReorder: vi.fn(),
        }),
      ),
    );
    const search = container.querySelector<HTMLButtonElement>('button[aria-label^="Go to File"]');
    const create = container.querySelector<HTMLButtonElement>('button[aria-label^="New session"]');
    if (sessionSidebarOpen) {
      expect(search).toBeNull();
      expect(create).toBeNull();
    } else {
      expect(search).not.toBeNull();
      expect(create).not.toBeNull();
      act(() => {
        search!.click();
        create!.click();
      });
      expect(onGoToFile).toHaveBeenCalledOnce();
      expect(onNew).toHaveBeenCalledOnce();
    }
  },
);

it("mounts controls slot, window controls, and inline working trigger in a detached title bar", () => {
  const onSelectDetachedAgent = vi.fn();
  act(() =>
    root.render(
      createElement(TitleBar, {
        detached: true,
        detachedAgents: [
          {
            id: "live-1",
            title: "Build fix",
            cwd: "/project",
            harness: "codex",
            activity: "Working",
            done: false,
            needsApproval: false,
          },
        ],
        onSelectDetachedAgent,
        onReturnToMain: vi.fn(),
        tabs: [tab("active")],
        activeId: "active",
        cwd: "/project",
        projectRailOpen: false,
        sessionSidebarOpen: false,
        spansWindow: false,
        onToggleSidebar: vi.fn(),
        onNew: vi.fn(),
        onSelect: vi.fn(),
        onClose: vi.fn(),
        onCloseMany: vi.fn(),
        onReorder: vi.fn(),
        layout: { current: null, canArrange: true, onArrange: vi.fn(), onSplit: vi.fn() },
      }),
    ),
  );

  expect(container.querySelector("[data-titlebar-controls] [data-layout-control]")).not.toBeNull();
  expect(container.querySelector("[data-detached-working-trigger]")).not.toBeNull();
  expect(container.querySelector("[data-window-controls]")).not.toBeNull();
  expect(container.querySelector('button[aria-label="Return to main window"]')).not.toBeNull();
});
