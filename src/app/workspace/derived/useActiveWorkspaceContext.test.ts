// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import {
  newEditorWorkspaceTab,
  newFileTab,
  newTab,
} from "../../../features/workspace/model/layout";
import { useActiveWorkspaceContext } from "./useActiveWorkspaceContext";
import { useWorktreeDeckTabs } from "../layout/useWorktreeDeckTabs";
import { toTitleTab } from "../helpers/tabHelpers";
import { newDefaultSession } from "../../../features/sessions/model/session";

it("derives Explorer and Git from the selected session's own checkout across projects", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const first = { ...newDefaultSession("/project-a"), id: "a", worktreeCwd: "/worktrees/a" };
  const second = { ...newDefaultSession("/project-b"), id: "b", worktreeCwd: "/worktrees/b" };
  const tabs = [newTab(first.id), newTab(second.id)];
  function Harness({ index }: { index: number }) {
    const context = useActiveWorkspaceContext({
      tabs,
      activeTabId: tabs[index].id,
      sessions: [first, second],
      projectCwd: "/project-a",
      historyErrorCwd: null,
      loadedProjects: new Set(),
    });
    const selected = index === 0 ? first : second;
    expect(context.sidebarCwd).toBe(selected.cwd);
    expect(context.gitCwd).toBe(selected.worktreeCwd);
    expect(context.filesCwd).toBe(selected.worktreeCwd);
    return null;
  }
  try {
    await act(async () => root.render(createElement(Harness, { index: 0 })));
    await act(async () => root.render(createElement(Harness, { index: 1 })));
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

describe("standalone document workspace context", () => {
  it.each(["/repo", "remote://mac/Users/owner/repo"])(
    "keeps the selected project %s and its tabs while inspecting an external file",
    async (projectCwd) => {
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      const documentTab = newEditorWorkspaceTab({
        ...newFileTab("/Downloads/report.pdf", "/Downloads"),
        external: true,
      });
      const projectTab = newEditorWorkspaceTab(newFileTab(`${projectCwd}/readme.md`, projectCwd));
      const otherProject = newEditorWorkspaceTab(newFileTab("/other/readme.md", "/other"));
      const blank = newTab("empty-chat");
      const tabs = [projectTab, documentTab, otherProject, blank];
      const title = toTitleTab(documentTab, [], new Set(), new Set());
      expect(title.project).toBe("~");
      expect(title.files).toEqual(["report.pdf"]);
      function Harness({ activeTabId }: { activeTabId: string }) {
        const context = useActiveWorkspaceContext({
          tabs,
          activeTabId,
          sessions: [],
          projectCwd,
          historyErrorCwd: null,
          loadedProjects: new Set([projectCwd]),
        });
        expect(context.sidebarCwd).toBe(projectCwd);
        expect(context.gitCwd).toBe(projectCwd);
        expect(context.filesCwd).toBe(projectCwd);
        expect(context.terminalCwd).toBe(projectCwd);
        const deck = useWorktreeDeckTabs({
          tabs,
          sessions: [],
          sidebarCwd: context.sidebarCwd,
          projectCwd,
          inboxViewOpen: false,
          activeTabId,
          projectWorktree: undefined,
          tabWorkspace: (tab) => (tab === documentTab ? null : projectCwd),
          workspaceNavigation: { revision: 0 },
        });
        expect(deck.deckProjectTabs.map((tab) => tab.id)).toEqual([projectTab.id, documentTab.id]);
        return null;
      }
      try {
        await act(async () => root.render(createElement(Harness, { activeTabId: documentTab.id })));
        await act(async () => root.render(createElement(Harness, { activeTabId: projectTab.id })));
      } finally {
        await act(async () => root.unmount());
        container.remove();
        vi.unstubAllGlobals();
      }
    },
  );
});

it("keeps Inbox tabs scoped to the selected project while a projectless chat remains active", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const sessions = [
    newDefaultSession("/previous"),
    newDefaultSession("/current"),
    newDefaultSession("~"),
  ];
  const tabs = sessions.map((session) => newTab(session.id));
  function Harness() {
    const input = {
      tabs,
      sessions,
      sidebarCwd: "~",
      projectCwd: "/current",
      activeTabId: tabs[2].id,
      projectWorktree: undefined,
      tabWorkspace: () => null,
      workspaceNavigation: { revision: 0 },
      inboxViewOpen: true,
    };
    const deck = useWorktreeDeckTabs(input);
    expect(deck.deckProjectTabs.map((tab) => tab.id)).toEqual([tabs[1].id]);
    return null;
  }
  try {
    await act(async () => root.render(createElement(Harness)));
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("shows the tabs of the project's copy on another machine in one strip", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const copy = "remote://mac/Users/owner/repo";
  const sessions = [
    newDefaultSession("/repo"),
    newDefaultSession(copy),
    { ...newDefaultSession(copy), worktreeCwd: `${copy}-feature` },
    newDefaultSession("/other"),
  ];
  const tabs = sessions.map((session) => newTab(session.id));
  function Harness({ projectCopies }: { projectCopies: string[] }) {
    const deck = useWorktreeDeckTabs({
      tabs,
      sessions,
      sidebarCwd: "/repo",
      projectCwd: "/repo",
      projectCopies,
      activeTabId: tabs[0].id,
      projectWorktree: undefined,
      tabWorkspace: (tab, list) =>
        list.find((session) => session.id === tab.focusedId)?.worktreeCwd ?? null,
      workspaceNavigation: { revision: 0 },
      inboxViewOpen: false,
    });
    // The copy's other worktree stays hidden like one of this copy's own would.
    expect(deck.deckProjectTabs.map((tab) => tab.id)).toEqual(
      projectCopies.length ? [tabs[0].id, tabs[1].id] : [tabs[0].id],
    );
    return null;
  }
  try {
    await act(async () => root.render(createElement(Harness, { projectCopies: [] })));
    await act(async () => root.render(createElement(Harness, { projectCopies: [copy] })));
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
