// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
  newEditorPane,
  newTerminalFile,
  type WorkspaceTab,
} from "../../../features/workspace/model/layout";
import type { ProjectTerminalDock } from "../../../features/projects/model/projectTerminal";
import { useEditorFileEvents } from "./useEditorFileEvents";

vi.mock("../../../features/files/model/fileIndex", () => ({ invalidateProjectFiles: vi.fn() }));

it("rebases project dock terminals inside a renamed subfolder", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const inside = newTerminalFile("/repo/packages/web/src", undefined, "/repo");
  const outside = newTerminalFile("/repo/docs", undefined, "/repo");
  const other: ProjectTerminalDock = {
    projectPath: "/elsewhere",
    pane: newEditorPane(newTerminalFile("/elsewhere")),
    side: "bottom",
    size: 240,
    open: true,
  };
  let docks: ProjectTerminalDock[] = [
    { projectPath: "/repo", pane: newEditorPane(inside), side: "bottom", size: 240, open: true },
    other,
  ];
  docks[0]!.pane.files.push(outside);
  let tabs: WorkspaceTab[] = [];
  let move!: (from: string, to: string) => void;
  function Harness() {
    move = useEditorFileEvents({
      tabsRef: { current: tabs },
      setTabs: (update) => {
        tabs = typeof update === "function" ? update(tabs) : update;
      },
      setProjectTerminals: (update) => {
        docks = typeof update === "function" ? update(docks) : update;
      },
      setDirtyFiles: vi.fn(),
      setComposerFocused: vi.fn(),
    }).onFileMoved;
    return null;
  }
  try {
    await act(async () => root.render(createElement(Harness)));
    const before = docks;
    act(() => move("/repo/packages/web", "/repo/packages/site"));
    const [moved] = docks;
    expect(moved!.projectPath).toBe("/repo");
    expect(moved!.pane.files[0]).toMatchObject({ cwd: "/repo/packages/site/src" });
    expect(moved!.pane.files[1]).toBe(outside);
    expect(docks[1]).toBe(other);

    // A move that touches no terminal keeps the docks as they are.
    const settled = docks;
    act(() => move("/repo/notes.md", "/repo/notes-old.md"));
    expect(docks).toBe(settled);
    expect(before).not.toBe(settled);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
