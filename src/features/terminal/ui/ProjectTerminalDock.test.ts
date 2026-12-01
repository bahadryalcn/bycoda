// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { ProjectTerminalDock as Dock } from "../../projects/model/projectTerminal";

vi.mock("../../../shared/ui/lazySurface", () => ({
  lazySurface: () => () => null,
}));
vi.mock("../../../app/shell/TitleBar", () => ({
  IconButton: ({ label, onClick }: { label: string; onClick: () => void }) =>
    createElement("button", { "aria-label": label, onClick }),
}));
vi.mock("../model/terminalProfiles", () => ({
  useTerminalProfiles: () => null,
  useTerminalProfile: () => undefined,
  effectiveProfileId: () => undefined,
}));
vi.mock("../../host-tools/SessionHostTools", () => ({
  SessionHostTools: ({ sessionId }: { sessionId: string }) =>
    createElement("div", { "data-tools-session": sessionId }),
}));
import { ProjectTerminalDock } from "./ProjectTerminalDock";

it("resizes the terminal list by drag and keyboard, resets it, and follows dock width", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let bodyWidth = 900;
  const width = vi
    .spyOn(HTMLElement.prototype, "clientWidth", "get")
    .mockImplementation(function () {
      return this.classList.contains("terminal-body") ? bodyWidth : 0;
    });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const onSizeCommit = vi.fn();
  try {
    await act(async () =>
      root.render(
        createElement(ProjectTerminalDock, {
          dock: {
            projectPath: "/project",
            side: "bottom",
            size: 220,
            open: true,
            pane: {
              id: "pane",
              activeFileId: "one",
              files: [{ id: "one", path: "Terminal 1", cwd: "/project", terminal: true }],
            },
          } as Dock,
          focused: true,
          onFocus: vi.fn(),
          onHide: vi.fn(),
          onSideChange: vi.fn(),
          onSizePaint: vi.fn(),
          onSizeCommit,
          onAddTerminal: vi.fn(),
          onSelectTerminal: vi.fn(),
          onCloseTerminal: vi.fn(),
          onCloseTerminals: vi.fn(),
          onReorderTerminals: vi.fn(),
        }),
      ),
    );
    const sash = host.querySelector<HTMLElement>(".terminal-sidebar-sash")!;
    const sidebar = host.querySelector<HTMLElement>(".terminal-sidebar")!;
    sash.setPointerCapture = vi.fn();
    sash.releasePointerCapture = vi.fn();
    sash.hasPointerCapture = () => true;
    expect(sash.getAttribute("aria-orientation")).toBe("vertical");
    expect(sash.tabIndex).toBe(0);
    expect(sidebar.style.width).toBe("200px");
    await act(async () => {
      sash.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          pointerId: 1,
          isPrimary: true,
          clientX: 200,
          button: 0,
        }),
      );
      sash.dispatchEvent(
        new PointerEvent("pointermove", { bubbles: true, pointerId: 2, clientX: 450 }),
      );
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(sidebar.style.width).toBe("200px");
    await act(async () => {
      sash.dispatchEvent(
        new PointerEvent("pointermove", { bubbles: true, pointerId: 1, clientX: 300 }),
      );
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(sidebar.style.width).toBe("300px");
    await act(async () =>
      sash.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1 })),
    );
    expect(sash.getAttribute("aria-valuenow")).toBe("300");
    expect(document.querySelector("[data-resize-shield]")).toBeNull();
    await act(async () =>
      sash.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })),
    );
    expect(sidebar.style.width).toBe("290px");
    await act(async () =>
      sash.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true })),
    );
    expect(sidebar.style.width).toBe("480px");
    await act(async () => sash.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(sidebar.style.width).toBe("200px");
    bodyWidth = 260;
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(sidebar.style.width).toBe("104px");
    expect(sash.getAttribute("aria-valuemax")).toBe("104");
    // At 320px the output keeps at least 60% of the panel.
    bodyWidth = 320;
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(sash.getAttribute("aria-valuemax")).toBe("128");
    expect(Number.parseInt(sidebar.style.width, 10)).toBeLessThanOrEqual(128);
    await act(async () =>
      sash.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })),
    );
    expect(sidebar.style.width).toBe("80px");
    expect(onSizeCommit).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    width.mockRestore();
    vi.unstubAllGlobals();
  }
});
const menuPicks = vi.hoisted(() => vi.fn());
vi.mock("../../files/ui/ExplorerMenu", () => ({
  ExplorerMenu: ({
    items,
    onPick,
  }: {
    items: { kind: string; id?: string; label?: string }[];
    onPick: (id: string) => void;
  }) => {
    menuPicks(onPick);
    return createElement(
      "div",
      { role: "menu" },
      items
        .filter((item) => item.kind === "item")
        .map((item) =>
          createElement("button", { key: item.id, onClick: () => onPick(item.id!) }, item.label),
        ),
    );
  },
}));
// The profile menu is a DropdownMenu; it reuses the recording ExplorerMenu stand-in above.
vi.mock("../../../shared/ui/DropdownMenu", async () => ({
  DropdownMenu: (await import("../../files/ui/ExplorerMenu")).ExplorerMenu,
}));

it.each(["terminal", "move", "profile"])(
  "dismisses the old project's %s menu when its retained dock becomes hidden",
  async (menu) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const action = vi.fn();
    const props = {
      dock: {
        projectPath: "/a",
        side: "bottom",
        size: 220,
        open: true,
        pane: {
          id: "pane",
          activeFileId: "one",
          files: [{ id: "one", path: "Terminal 1", cwd: "/a", terminal: true }],
        },
      } as Dock,
      focused: true,
      onFocus: vi.fn(),
      onHide: action,
      onSideChange: action,
      onSizePaint: vi.fn(),
      onSizeCommit: vi.fn(),
      onAddTerminal: action,
      onAddTerminalWithProfile: action,
      onSplitTerminal: action,
      onSelectDefaultProfile: action,
      onSelectTerminal: vi.fn(),
      onCloseTerminal: action,
      onCloseTerminals: action,
      onReorderTerminals: action,
    };
    try {
      await act(async () => root.render(createElement(ProjectTerminalDock, props)));
      await act(async () => {
        if (menu === "terminal") {
          host.querySelector('[role="tab"]')!.dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              clientX: 8,
              clientY: 8,
            }),
          );
        } else {
          host
            .querySelector<HTMLButtonElement>(
              menu === "move" ? '[aria-label="Move terminal"]' : '[aria-label="Launch profile…"]',
            )!
            .click();
        }
      });
      expect(host.querySelector('[role="menu"]')).not.toBeNull();
      const stalePick = menuPicks.mock.calls.at(-1)![0] as (id: string) => void;
      await act(async () =>
        root.render(
          createElement(ProjectTerminalDock, { ...props, focused: false, visible: false }),
        ),
      );
      expect(host.querySelector('[role="menu"]')).toBeNull();
      expect(host.querySelector('[role="tabpanel"]')).not.toBeNull();
      const staleActions =
        menu === "profile"
          ? ["profile:shell", "split", "default"]
          : menu === "move"
            ? ["top", "bottom", "left", "right"]
            : ["split", "move-up", "close", "close-others", "close-all"];
      await act(async () => {
        for (const id of staleActions) stalePick(id);
      });
      expect(action).not.toHaveBeenCalled();
      await act(async () =>
        root.render(createElement(ProjectTerminalDock, { ...props, visible: true })),
      );
      expect(host.querySelector('[role="menu"]')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  },
);

it("selects terminals with vertical keyboard navigation and closes the active terminal", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const onSelectTerminal = vi.fn();
  const onCloseTerminal = vi.fn();
  const dock = {
    projectPath: "/project",
    side: "bottom",
    size: 220,
    open: true,
    pane: {
      id: "pane",
      activeFileId: "one",
      files: [
        { id: "one", path: "Terminal 1", cwd: "/project", terminal: true },
        { id: "two", path: "Terminal 2", cwd: "/project", terminal: true },
      ],
    },
  } as Dock;
  try {
    await act(async () => {
      root.render(
        createElement(ProjectTerminalDock, {
          dock,
          focused: false,
          onFocus: vi.fn(),
          onHide: vi.fn(),
          onSideChange: vi.fn(),
          onSizePaint: vi.fn(),
          onSizeCommit: vi.fn(),
          onAddTerminal: vi.fn(),
          onSelectTerminal,
          onCloseTerminal,
          onCloseTerminals: vi.fn(),
          onReorderTerminals: vi.fn(),
        }),
      );
    });
    const tabs = host.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    expect(tabs).toHaveLength(2);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(host.querySelector('[role="tablist"]')?.getAttribute("aria-orientation")).toBe(
      "vertical",
    );
    await act(async () => {
      tabs[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    });
    expect(onSelectTerminal).toHaveBeenCalledWith("two");
    expect(document.activeElement).toBe(tabs[1]);
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[aria-label="Close — Terminal 1"]')?.click();
    });
    expect(onCloseTerminal).toHaveBeenCalledWith("one");
    expect(host.querySelector('[role="tabpanel"]')?.getAttribute("aria-labelledby")).toBe(
      tabs[0].id,
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("splits the targeted row and keeps both canvases visible while changing focus", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const onSplitTerminal = vi.fn();
  const onSelectTerminal = vi.fn();
  const onAddTerminalWithProfile = vi.fn();
  const dock = {
    projectPath: "/project",
    side: "bottom",
    size: 220,
    open: true,
    splitGroups: [["one", "two"]],
    pane: {
      id: "pane",
      activeFileId: "two",
      files: [
        { id: "one", path: "Terminal 1", cwd: "/project", terminal: true },
        { id: "two", path: "Terminal 2", cwd: "/project", terminal: true },
        { id: "three", path: "Terminal 3", cwd: "/other", terminal: true },
      ],
    },
  } as Dock;
  try {
    await act(async () =>
      root.render(
        createElement(ProjectTerminalDock, {
          dock,
          focused: true,
          onFocus: vi.fn(),
          onHide: vi.fn(),
          onSideChange: vi.fn(),
          onSizePaint: vi.fn(),
          onSizeCommit: vi.fn(),
          onAddTerminal: vi.fn(),
          onSplitTerminal,
          onSelectTerminal,
          onAddTerminalWithProfile,
          onCloseTerminal: vi.fn(),
          onCloseTerminals: vi.fn(),
          onReorderTerminals: vi.fn(),
        }),
      ),
    );
    expect(host.querySelectorAll('[role="tabpanel"][aria-hidden="false"]')).toHaveLength(2);
    expect(host.querySelectorAll("button button")).toHaveLength(0);
    const panels = host.querySelectorAll<HTMLElement>(".terminal-split-pane");
    expect(
      host
        .querySelector<HTMLElement>(".terminal-canvas")!
        .style.getPropertyValue("--layout-terminal-columns"),
    ).toBe("2");
    expect(panels[0]!.style.getPropertyValue("--layout-terminal-column")).toBe("1");
    expect(panels[0]!.hasAttribute("data-surface-frame")).toBe(false);
    expect(panels[1]!.style.getPropertyValue("--layout-terminal-column")).toBe("2");
    expect(panels[1]!.getAttribute("data-surface-frame")).toBe("pane");
    expect(panels[1]!.getAttribute("data-surface-edge")).toBe("inline-start");
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="Split — Terminal 1"]')!.click(),
    );
    expect(onSplitTerminal).toHaveBeenCalledWith("one");
    expect(onSelectTerminal).not.toHaveBeenCalled();
    await act(async () =>
      host
        .querySelector("#terminal-panel-one")!
        .dispatchEvent(new MouseEvent("mousedown", { bubbles: true })),
    );
    expect(onSelectTerminal).toHaveBeenCalledWith("one");
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="Launch profile…"]')!.click(),
    );
    expect(host.querySelector('[role="menu"]')).not.toBeNull();
    // Split lives on the tab rows and their menu, not in the profile list.
    expect(
      Array.from(host.querySelectorAll<HTMLButtonElement>('[role="menu"] button')).some(
        (button) => button.textContent === "Split",
      ),
    ).toBe(false);
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="Split — Terminal 2"]')!.click(),
    );
    expect(onSplitTerminal).toHaveBeenLastCalledWith("two");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("keeps the dock focused on terminals without duplicate footer navigation", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const onSelectTerminal = vi.fn();
  const dock = {
    projectPath: "/project",
    side: "bottom",
    size: 260,
    open: true,
    pane: {
      id: "pane",
      activeFileId: "one",
      files: [{ id: "one", path: "Terminal 1", cwd: "/project", terminal: true }],
    },
  } as Dock;
  const props = {
    dock,
    focused: true,
    onFocus: vi.fn(),
    onHide: vi.fn(),
    onSideChange: vi.fn(),
    onSizePaint: vi.fn(),
    onSizeCommit: vi.fn(),
    onAddTerminal: vi.fn(),
    onSelectTerminal,
    onCloseTerminal: vi.fn(),
    onCloseTerminals: vi.fn(),
    onReorderTerminals: vi.fn(),
  };
  try {
    await act(async () => root.render(createElement(ProjectTerminalDock, props)));
    expect(host.querySelector("[data-tools-session]")).toBeNull();
    expect(host.querySelector('[aria-label="Conversation tools"]')).toBeNull();
    expect(host.querySelector('[aria-label="Terminal"]')).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('[role="tab"]')!.click());
    expect(onSelectTerminal).toHaveBeenCalledWith("one");
    expect(host.querySelector("[data-tools-session]")).toBeNull();
    expect(host.querySelector('[role="tabpanel"]')?.getAttribute("aria-hidden")).toBe("false");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("reorders terminals without dragging: Alt+Arrow and the Move up / Move down menu", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const onReorderTerminals = vi.fn();
  const onSelectTerminal = vi.fn();
  const dock = {
    projectPath: "/project",
    side: "bottom",
    size: 220,
    open: true,
    pane: {
      id: "pane",
      activeFileId: "one",
      files: ["one", "two", "three"].map((id, index) => ({
        id,
        path: `Terminal ${index + 1}`,
        cwd: "/project",
        terminal: true,
      })),
    },
  } as Dock;
  try {
    await act(async () => {
      root.render(
        createElement(ProjectTerminalDock, {
          dock,
          focused: false,
          onFocus: vi.fn(),
          onHide: vi.fn(),
          onSideChange: vi.fn(),
          onSizePaint: vi.fn(),
          onSizeCommit: vi.fn(),
          onAddTerminal: vi.fn(),
          onSelectTerminal,
          onCloseTerminal: vi.fn(),
          onCloseTerminals: vi.fn(),
          onReorderTerminals,
        }),
      );
    });
    const tabs = host.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    // The tab is a button now driven by the shared pointer engine, not native HTML drag.
    expect(tabs[0].hasAttribute("draggable")).toBe(false);
    const alt = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      tabs[0].dispatchEvent(alt);
    });
    expect(alt.defaultPrevented).toBe(true);
    expect(onReorderTerminals).toHaveBeenLastCalledWith(["two", "one", "three"], "one");
    expect(onSelectTerminal).not.toHaveBeenCalled();
    expect(document.querySelector("[data-drag-announcer]")?.textContent).toBe(
      "Moved Terminal 1 to position 2 of 3",
    );

    await act(async () => {
      tabs[2].dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 4, clientY: 4 }),
      );
    });
    const labels = Array.from(host.querySelectorAll('[role="menu"] button')).map(
      (button) => button.textContent,
    );
    expect(labels).toEqual(expect.arrayContaining(["Move up", "Move down"]));
    await act(async () => {
      Array.from(host.querySelectorAll<HTMLButtonElement>('[role="menu"] button'))
        .find((button) => button.textContent === "Move up")
        ?.click();
    });
    expect(onReorderTerminals).toHaveBeenLastCalledWith(["one", "three", "two"], "three");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("ends the owner's live resize when a dock drag is cancelled", async () => {
  // A cancelled drag (Escape, window blur) that only repainted left the owner's grid
  // in drag mode, so closing the terminal kept an empty dock row under the chat.
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const onSizePaint = vi.fn();
  const onSizeCommit = vi.fn();
  try {
    await act(async () =>
      root.render(
        createElement(ProjectTerminalDock, {
          dock: {
            projectPath: "/project",
            side: "bottom",
            size: 220,
            open: true,
            pane: {
              id: "pane",
              activeFileId: "one",
              files: [{ id: "one", path: "Terminal 1", cwd: "/project", terminal: true }],
            },
          } as Dock,
          focused: true,
          onFocus: vi.fn(),
          onHide: vi.fn(),
          onSideChange: vi.fn(),
          onSizePaint,
          onSizeCommit,
          onAddTerminal: vi.fn(),
          onSelectTerminal: vi.fn(),
          onCloseTerminal: vi.fn(),
          onCloseTerminals: vi.fn(),
          onReorderTerminals: vi.fn(),
        }),
      ),
    );
    const sash = host.querySelector<HTMLElement>(".terminal-dock-sash")!;
    sash.setPointerCapture = vi.fn();
    sash.releasePointerCapture = vi.fn();
    sash.hasPointerCapture = () => true;
    await act(async () => {
      sash.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          pointerId: 1,
          isPrimary: true,
          clientY: 500,
          button: 0,
        }),
      );
      sash.dispatchEvent(
        new PointerEvent("pointermove", { bubbles: true, pointerId: 1, clientY: 400 }),
      );
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(onSizePaint).toHaveBeenCalled();
    await act(async () =>
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    expect(onSizeCommit).toHaveBeenCalledWith(220);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
