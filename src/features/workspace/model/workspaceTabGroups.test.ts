import { describe, expect, it, vi } from "vitest";
import {
  leaf,
  leafIds,
  newFileTab,
  newTerminalFile,
  newTab,
  newEditorWorkspaceTab,
  placePane,
  splitPane,
  type WorkspaceTab,
} from "./layout";
import { planProjectReturn } from "../../projects/model/projectReturn";
import type { Session } from "../../sessions/model/session";
import {
  applyDetachPaneToTab,
  applyMovePaneBetweenTabs,
  applyMoveFileBetweenPanes,
  applyPlaceTabOnPane,
  applyPlaceSessionOnPane,
  filterTabsForProject,
  findOpenSessionTab,
  findTabForProject,
  openAddToChatSessionPane,
  planOpenSessionsSideBySide,
  planWorkspaceTabClose,
  replaceGroupInTabOrder,
  SIDE_BY_SIDE_LIMIT,
  switchSessionInTab,
  workspaceTabProject,
  focusedWorkspaceTabCwd,
  workspaceTabCwd,
  tabInWorktree,
  keepsWorkspaceTab,
  workspaceTabWorktree,
  isExternalFileWorkspaceTab,
} from "./workspaceTabGroups";
import { REMOTE_PROJECT_PREFIX } from "../../projects/model/recents";
import { pathKey } from "../../../shared/lib/paths";

describe("pane and file group relocation", () => {
  it("moves the last editor pane into the precise target group slot without duplicating surface metadata", () => {
    const source = newEditorWorkspaceTab(newFileTab("/repo/one.ts", "/repo"));
    const target = { ...newTab("a"), layout: placePane(leaf("a"), "b", "a", "center") };
    const pane = source.editorPanes[0];
    const result = applyMovePaneBetweenTabs({
      tabs: [source, target],
      fromId: pane.id,
      toId: "a",
      edge: "center",
      tabPosition: "before",
    });
    expect(result?.tabs).toHaveLength(1);
    expect(result?.activeTabId).toBe(target.id);
    expect(leafIds(result!.tabs[0].layout)).toEqual([pane.id, "a", "b"]);
    expect(result!.tabs[0].editorPanes).toEqual([pane]);
    expect(result!.tabs[0].editorPanes[0]).toBe(pane);
  });

  it("preserves sibling pane proportions and moves only the requested pane", () => {
    const source = { ...newTab("a"), layout: splitPane(leaf("a"), "a", "down", "b") };
    const target = newTab("c");
    const result = applyMovePaneBetweenTabs({
      tabs: [source, target],
      fromId: "a",
      toId: "c",
      edge: "right",
    });
    expect(result?.tabs).toHaveLength(2);
    expect(leafIds(result!.tabs[0].layout)).toEqual(["b"]);
    expect(result!.tabs[0].focusedId).toBe("b");
    expect(leafIds(result!.tabs[1].layout)).toEqual(["c", "a"]);
  });

  it("moves a file before its target file and removes its empty source group", () => {
    const file = newFileTab("/repo/source.ts", "/repo");
    const source = newEditorWorkspaceTab(file);
    const targetFile = newFileTab("/repo/target.ts", "/repo");
    const target = newEditorWorkspaceTab(targetFile);
    const result = applyMoveFileBetweenPanes({
      tabs: [source, target],
      fileId: file.id,
      targetPaneId: target.editorPanes[0].id,
      targetFileId: targetFile.id,
      position: "before",
    });
    expect(result?.tabs).toHaveLength(1);
    expect(result!.tabs[0].editorPanes[0].files).toEqual([file, targetFile]);
    expect(result!.tabs[0].editorPanes[0].activeFileId).toBe(file.id);
  });

  it("splits one file out beside its own group and keeps the remaining active file valid", () => {
    const file = newFileTab("/repo/source.ts", "/repo");
    const sibling = newFileTab("/repo/sibling.ts", "/repo");
    const source = newEditorWorkspaceTab(file);
    source.editorPanes[0].files.push(sibling);
    const result = applyMoveFileBetweenPanes({
      tabs: [source],
      fileId: file.id,
      targetPaneId: source.editorPanes[0].id,
      edge: "bottom",
      createPaneId: () => "new-editor",
    });
    expect(result?.tabs).toHaveLength(1);
    expect(leafIds(result!.tabs[0].layout)).toEqual([source.editorPanes[0].id, "new-editor"]);
    expect(result!.tabs[0].editorPanes[0].activeFileId).toBe(sibling.id);
    expect(result!.tabs[0].editorPanes[1].files).toEqual([file]);
    expect(result!.tabs[0].focusedId).toBe("new-editor");
  });

  it("selects an inactive editor group tab when a file is dropped onto its tab label", () => {
    const sourceFile = newFileTab("/repo/source.ts", "/repo");
    const source = newEditorWorkspaceTab(sourceFile);
    const target = newEditorWorkspaceTab(newFileTab("/repo/target.ts", "/repo"));
    const targetPaneId = target.editorPanes[0].id;
    target.layout = placePane(target.layout, "chat", targetPaneId, "center");
    const result = applyMoveFileBetweenPanes({
      tabs: [source, target],
      fileId: sourceFile.id,
      targetPaneId,
    });
    expect(result!.tabs[0].layout.id).toBe(targetPaneId);
    expect(result!.tabs[0].focusedId).toBe(targetPaneId);
  });
});

function session(id: string, cwd: string): Session {
  return {
    id,
    cwd,
    harness: "cursor",
    title: "",
    blocks: [],
    busy: false,
    model: "",
  };
}

function tab(id: string, sessionId: string): WorkspaceTab {
  return { ...newTab(sessionId), id };
}

describe("focusedWorkspaceTabCwd", () => {
  it("never treats a standalone document's parent as a project or worktree", () => {
    const document = newEditorWorkspaceTab({
      ...newFileTab("/Downloads/report.pdf", "/Downloads"),
      external: true,
    });
    expect(workspaceTabCwd(document, [])).toBeNull();
    expect(focusedWorkspaceTabCwd(document, [])).toBeNull();
    expect(workspaceTabWorktree(document, [])).toBeNull();
    expect(workspaceTabProject(document, [])).toBeNull();
    expect(isExternalFileWorkspaceTab(document)).toBe(true);
    expect(tabInWorktree(document, [], "/repo")).toBe(true);
  });
  it.each(["editor", "terminal"] as const)(
    "keeps a worktree-only %s tab under its owning project",
    (kind) => {
      const cwd = "/repo-worktrees/feature";
      const file =
        kind === "editor"
          ? newFileTab(`${cwd}/readme.md`, cwd, false, undefined, "/repo")
          : newTerminalFile(cwd, undefined, "/repo");
      const pane = { id: "surface", files: [file], activeFileId: file.id };
      const worktreeTab = {
        ...tab("tree-tab", pane.id),
        editorPanes: kind === "editor" ? [pane] : [],
        terminalPanes: kind === "terminal" ? [pane] : [],
      };
      expect(workspaceTabCwd(worktreeTab, [])).toBe("/repo");
      expect(focusedWorkspaceTabCwd(worktreeTab, [])).toBe("/repo");
      expect(
        planProjectReturn({
          tabs: [worktreeTab],
          sessions: [],
          memory: new Map(),
          activeTabId: "elsewhere",
          projectPath: "/repo",
        }),
      ).toMatchObject({ action: "activate", tabId: "tree-tab" });
    },
  );

  it.each(["editor", "terminal"] as const)(
    "uses the restored %s pane's project instead of the first chat's project",
    (kind) => {
      const sessions = [session("chat", "/alpha")];
      const file =
        kind === "editor" ? newFileTab("/beta/readme.md", "/beta") : newTerminalFile("/beta");
      const pane = { id: "surface", files: [file], activeFileId: file.id };
      const mixed: WorkspaceTab = {
        ...tab("mixed", "chat"),
        layout: splitPane(newTab("chat").layout, "chat", "right", pane.id),
        editorPanes: kind === "editor" ? [pane] : [],
        terminalPanes: kind === "terminal" ? [pane] : [],
      };
      const decision = planProjectReturn({
        tabs: [mixed],
        sessions,
        memory: new Map([["/beta", pane.id]]),
        activeTabId: mixed.id,
        projectPath: "/beta",
      });
      expect(decision).toEqual({
        action: "activate",
        tabId: mixed.id,
        paneId: pane.id,
      });
      if (decision.action !== "activate" || !decision.paneId) {
        throw new Error("Expected pane activation");
      }
      const focusedTab = { ...mixed, focusedId: decision.paneId };
      expect(workspaceTabCwd(focusedTab, sessions)).toBe("/alpha");
      expect(focusedWorkspaceTabCwd(focusedTab, sessions)).toBe("/beta");
      expect(mixed.focusedId).toBe("chat");
    },
  );

  it("prefers the focused chat over the first chat", () => {
    const mixed = {
      ...tab("mixed", "first"),
      layout: splitPane(newTab("first").layout, "first", "right", "second"),
      focusedId: "second",
    };
    expect(
      focusedWorkspaceTabCwd(mixed, [session("first", "/alpha"), session("second", "/beta")]),
    ).toBe("/beta");
  });

  it("retains the tab fallback when the focused pane has no cwd", () => {
    const mixed = { ...tab("mixed", "chat"), focusedId: "missing" };
    expect(focusedWorkspaceTabCwd(mixed, [session("chat", "/alpha")])).toBe("/alpha");
    expect(focusedWorkspaceTabCwd(mixed, [])).toBeNull();
  });
});

describe("findOpenSessionTab", () => {
  it("does not focus a ghost tab whose session has been parked", () => {
    const ghost = tab("ghost-tab", "parked-session");
    expect(findOpenSessionTab([ghost], [], "parked-session")).toBeUndefined();
    expect(
      findOpenSessionTab([ghost], [session("parked-session", "/workspace")], "parked-session"),
    ).toBe(ghost);
  });
});

describe("switchSessionInTab", () => {
  it("replaces the focused session while keeping the tab and its other panes", () => {
    const split = {
      ...tab("current-tab", "current"),
      layout: splitPane(newTab("current").layout, "current", "right", "other"),
    };
    const [next] = switchSessionInTab([split], split.id, "current", "target")!;
    expect(next.id).toBe(split.id);
    expect(leafIds(next.layout)).toEqual(["target", "other"]);
    expect(next.focusedId).toBe("target");
  });

  it("focuses a session already in the current tab", () => {
    const split = {
      ...tab("current-tab", "current"),
      layout: splitPane(newTab("current").layout, "current", "right", "target"),
    };
    const [next] = switchSessionInTab([split], split.id, "current", "target")!;
    expect(leafIds(next.layout)).toEqual(["current", "target"]);
    expect(next.focusedId).toBe("target");
  });

  it("swaps sessions across tabs instead of mounting one twice", () => {
    const current = tab("current-tab", "current");
    const other = tab("other-tab", "target");
    const next = switchSessionInTab([current, other], current.id, "current", "target")!;
    expect(next.map((entry) => entry.id)).toEqual(["current-tab", "other-tab"]);
    expect(next.map((entry) => leafIds(entry.layout))).toEqual([["target"], ["current"]]);
    expect(next.map((entry) => entry.focusedId)).toEqual(["target", "current"]);
  });

  it("ignores a switch after the focused session has changed", () => {
    const current = tab("current-tab", "new-focus");
    expect(switchSessionInTab([current], current.id, "old-focus", "target")).toBeNull();
  });
});

describe("openAddToChatSessionPane", () => {
  it("opens and focuses a chat beside the focused file pane", () => {
    const file = newFileTab("/workspace/readme.md", "/workspace");
    const pane = { id: "editor", files: [file], activeFileId: file.id };
    const fileOnly: WorkspaceTab = {
      ...newTab(pane.id),
      id: "file-tab",
      editorPanes: [pane],
      diffFocused: true,
    };

    const opened = openAddToChatSessionPane({
      tab: fileOnly,
      sessions: [],
      sessionId: "new-chat",
    });

    expect(leafIds(opened!.layout)).toEqual([pane.id, "new-chat"]);
    expect(opened?.focusedId).toBe("new-chat");
    expect(opened?.diffFocused).toBe(false);
    expect(opened?.editorPanes).toEqual([pane]);
  });

  it("leaves add-to-chat routing to an existing session pane", () => {
    const chatTab = tab("chat-tab", "existing-chat");
    expect(
      openAddToChatSessionPane({
        tab: chatTab,
        sessions: [session("existing-chat", "/workspace")],
        sessionId: "unused-chat",
      }),
    ).toBeNull();
  });

  it("splits beside unmapped leaves whose sessions are not mounted", () => {
    const ghostTab = tab("ghost-tab", "ghost-leaf");
    const opened = openAddToChatSessionPane({
      tab: ghostTab,
      sessions: [],
      sessionId: "new-chat",
    });

    expect(leafIds(opened!.layout)).toEqual(["ghost-leaf", "new-chat"]);
    expect(opened?.focusedId).toBe("new-chat");
    expect(opened?.diffFocused).toBe(false);
  });
});

describe("workspaceTabProject", () => {
  it("reads project from the tab session cwd", () => {
    const workspace = tab("t1", "s1");
    const sessions = [session("s1", "/Users/me/agent-terminal")];
    expect(workspaceTabProject(workspace, sessions)).toBe("agent-terminal");
  });
});

describe("findTabForProject", () => {
  it("matches a tab by project path, ignoring trailing slashes", () => {
    const tabs = [tab("t1", "s1"), tab("t2", "s2")];
    const sessions = [session("s1", "/tmp/alpha"), session("s2", "/tmp/beta")];
    expect(findTabForProject(tabs, sessions, "/tmp/beta/")?.id).toBe("t2");
  });

  it("returns undefined when no open tab belongs to the project", () => {
    const tabs = [tab("t1", "s1")];
    const sessions = [session("s1", "/tmp/alpha")];
    expect(findTabForProject(tabs, sessions, "/tmp/beta")).toBeUndefined();
  });
});

describe("filterTabsForProject", () => {
  it("keeps only tabs that belong to the project", () => {
    const tabs = [tab("t1", "s1"), tab("t2", "s2"), tab("t3", "s3")];
    const sessions = [
      session("s1", "/tmp/alpha"),
      session("s2", "/tmp/beta"),
      session("s3", "/tmp/beta"),
    ];
    expect(filterTabsForProject(tabs, sessions, "/tmp/beta").map((tab) => tab.id)).toEqual([
      "t2",
      "t3",
    ]);
  });
});

describe("planWorkspaceTabClose", () => {
  const sessions = [
    session("m1", "/projects/bycoda"),
    session("r1", "/projects/ruler"),
    session("m2", "/projects/bycoda"),
  ];
  const tabs = [tab("tm1", "m1"), tab("tr1", "r1"), tab("tm2", "m2")];

  it("uses the global neighbor in workspace scope", () => {
    expect(
      planWorkspaceTabClose({
        tabs,
        sessions,
        closingTabId: "tm2",
        scope: "workspace",
      }),
    ).toEqual({ action: "close", nextActiveTabId: "tr1" });
  });

  it("prefers the previous same-project tab in project scope", () => {
    expect(
      planWorkspaceTabClose({
        tabs,
        sessions,
        closingTabId: "tm2",
        scope: "project",
      }),
    ).toEqual({ action: "close", nextActiveTabId: "tm1" });
  });

  it("uses the next same-project tab when none exists to the left", () => {
    expect(
      planWorkspaceTabClose({
        tabs,
        sessions,
        closingTabId: "tm1",
        scope: "project",
      }),
    ).toEqual({ action: "close", nextActiveTabId: "tm2" });
  });

  it("keeps the last tab of a project instead of jumping to another", () => {
    expect(
      planWorkspaceTabClose({
        tabs: tabs.slice(0, 2),
        sessions,
        closingTabId: "tm1",
        scope: "project",
      }),
    ).toEqual({ action: "keep" });
  });

  it("still jumps across projects in workspace scope when a project is emptied", () => {
    expect(
      planWorkspaceTabClose({
        tabs: tabs.slice(0, 2),
        sessions,
        closingTabId: "tm1",
        scope: "workspace",
      }),
    ).toEqual({ action: "close", nextActiveTabId: "tr1" });
  });

  it("uses the global neighbor for a projectless tab", () => {
    const projectlessSessions = [...sessions, session("blank1", "~"), session("blank2", "~")];
    expect(
      planWorkspaceTabClose({
        tabs: [tab("projectless", "blank1"), tabs[1]],
        sessions: projectlessSessions,
        closingTabId: "projectless",
        scope: "project",
      }),
    ).toEqual({ action: "close", nextActiveTabId: "tr1" });
    expect(
      planWorkspaceTabClose({
        tabs: [tab("blank1", "blank1"), tabs[1], tab("blank2", "blank2")],
        sessions: projectlessSessions,
        closingTabId: "blank2",
        scope: "project",
      }),
    ).toEqual({ action: "close", nextActiveTabId: "tr1" });
  });

  it("keeps the sole tab or an unknown tab", () => {
    expect(
      planWorkspaceTabClose({
        tabs: [tabs[0]],
        sessions,
        closingTabId: "tm1",
        scope: "workspace",
      }),
    ).toEqual({ action: "keep" });
    expect(
      planWorkspaceTabClose({
        tabs,
        sessions,
        closingTabId: "missing",
        scope: "project",
      }),
    ).toEqual({ action: "keep" });
  });

  it("scopes a projectless closing tab to the project on screen", () => {
    const blankSessions = [...sessions, session("blank", "~")];
    const scoped = [tab("tm1", "m1"), tab("tr1", "r1"), tab("blank", "blank")];
    expect(
      planWorkspaceTabClose({
        tabs: scoped,
        sessions: blankSessions,
        closingTabId: "blank",
        scope: "project",
        activeCwd: "/projects/bycoda",
      }),
    ).toEqual({ action: "close", nextActiveTabId: "tm1" });
  });

  it("keeps a projectless tab when the project on screen has no other tab", () => {
    const blankSessions = [...sessions, session("blank", "~")];
    expect(
      planWorkspaceTabClose({
        tabs: [tab("tr1", "r1"), tab("blank", "blank")],
        sessions: blankSessions,
        closingTabId: "blank",
        scope: "project",
        activeCwd: "/projects/bycoda",
      }),
    ).toEqual({ action: "keep" });
  });

  it("keeps the global neighbor for a projectless tab without an active project", () => {
    const blankSessions = [...sessions, session("blank", "~")];
    expect(
      planWorkspaceTabClose({
        tabs: [tab("tm1", "m1"), tab("tr1", "r1"), tab("blank", "blank")],
        sessions: blankSessions,
        closingTabId: "blank",
        scope: "project",
      }),
    ).toEqual({ action: "close", nextActiveTabId: "tr1" });
  });

  it("moves to a tab of the project's copy on another machine, never to another project", () => {
    const copy = `${REMOTE_PROJECT_PREFIX}mac-env/Users/me/bycoda`;
    const linked = [
      session("m1", "/projects/bycoda"),
      session("r1", "/projects/ruler"),
      session("c1", copy),
    ];
    const linkedTabs = [tab("tm1", "m1"), tab("tr1", "r1"), tab("tc1", "c1")];
    const close = () =>
      planWorkspaceTabClose({
        tabs: linkedTabs,
        sessions: linked,
        closingTabId: "tm1",
        scope: "project",
        worktreeOf: (entry) => workspaceTabWorktree(entry, linked),
      });
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
    });
    try {
      expect(close()).toEqual({ action: "keep" });
      const repository = "github.com/owner/bycoda";
      stored.set(
        "bycoda.projectRepositories",
        JSON.stringify({ [pathKey("/projects/bycoda")]: repository, [pathKey(copy)]: repository }),
      );
      expect(close()).toEqual({ action: "close", nextActiveTabId: "tc1" });
      // A copy the owner shows as its own row is a separate project again.
      stored.set("bycoda.projectLinkSeparate", JSON.stringify([pathKey(copy)]));
      expect(close()).toEqual({ action: "keep" });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("applyPlaceSessionOnPane", () => {
  const sessions = [
    session("m1", "/projects/bycoda"),
    session("m2", "/projects/bycoda"),
    session("r1", "/projects/ruler"),
  ];

  function replacementFrom(seed: Session | undefined): Session {
    return session("replacement", seed?.cwd ?? "/tmp/fallback");
  }

  it("splits the target pane toward the drop edge", () => {
    const next = applyPlaceSessionOnPane({
      tabs: [tab("tm1", "m1")],
      sessions,
      sessionId: "m2",
      targetId: "m1",
      edge: "right",
      replaceTarget: false,
      scope: "workspace",
      createReplacement: replacementFrom,
    });
    expect(next?.activeTabId).toBe("tm1");
    expect(next?.tabs[0]?.focusedId).toBe("m2");
    expect(leafIds(next!.tabs[0]!.layout)).toEqual(["m1", "m2"]);
  });

  it("replaces a blank target instead of splitting it", () => {
    const blank = session("blank", "/projects/bycoda");
    const next = applyPlaceSessionOnPane({
      tabs: [tab("tm1", "blank")],
      sessions: [...sessions, blank],
      sessionId: "m2",
      targetId: "blank",
      edge: "right",
      replaceTarget: true,
      scope: "workspace",
      createReplacement: replacementFrom,
    });
    expect(leafIds(next!.tabs[0]!.layout)).toEqual(["m2"]);
    expect(next?.sessions.map((entry) => entry.id)).toEqual(["m1", "m2", "r1"]);
  });

  it("relocates a session from another tab and closes that tab", () => {
    const next = applyPlaceSessionOnPane({
      tabs: [tab("tm1", "m1"), tab("tm2", "m2")],
      sessions,
      sessionId: "m2",
      targetId: "m1",
      edge: "left",
      replaceTarget: false,
      scope: "workspace",
      createReplacement: replacementFrom,
    });
    expect(next?.tabs.map((entry) => entry.id)).toEqual(["tm1"]);
    expect(leafIds(next!.tabs[0]!.layout)).toEqual(["m2", "m1"]);
  });

  it("keeps the last tab of a project and fills it with a replacement", () => {
    const next = applyPlaceSessionOnPane({
      tabs: [tab("tr1", "r1"), tab("tm1", "m1")],
      sessions,
      sessionId: "m1",
      targetId: "r1",
      edge: "right",
      replaceTarget: false,
      scope: "project",
      createReplacement: replacementFrom,
    });
    expect(next?.tabs.map((entry) => entry.id)).toEqual(["tr1", "tm1"]);
    expect(leafIds(next!.tabs[0]!.layout)).toEqual(["r1", "m1"]);
    expect(next?.tabs[1]?.focusedId).toBe("replacement");
  });
});

describe("applyPlaceTabOnPane", () => {
  const sessions = [
    session("target", "/projects/bycoda"),
    session("source", "/projects/bycoda"),
    session("other", "/projects/bycoda"),
  ];

  it("turns a separate tab into a split beside the target pane", () => {
    const next = applyPlaceTabOnPane({
      tabs: [tab("target-tab", "target"), tab("source-tab", "source")],
      sessions,
      sourceTabId: "source-tab",
      targetId: "target",
      edge: "left",
      replaceTarget: false,
    });

    expect(next?.activeTabId).toBe("target-tab");
    expect(next?.tabs.map((entry) => entry.id)).toEqual(["target-tab"]);
    expect(leafIds(next!.tabs[0]!.layout)).toEqual(["source", "target"]);
    expect(next?.tabs[0]?.focusedId).toBe("source");
  });

  it("keeps every pane and the nested layout of the dragged tab", () => {
    const file = newFileTab("/projects/bycoda/readme.md", "/projects/bycoda");
    const pane = { id: "editor", files: [file], activeFileId: file.id };
    const source: WorkspaceTab = {
      ...tab("source-tab", "source"),
      layout: splitPane(newTab("source").layout, "source", "down", pane.id),
      focusedId: pane.id,
      editorPanes: [pane],
    };
    const next = applyPlaceTabOnPane({
      tabs: [tab("target-tab", "target"), source],
      sessions,
      sourceTabId: source.id,
      targetId: "target",
      edge: "right",
      replaceTarget: false,
    });

    expect(leafIds(next!.tabs[0]!.layout)).toEqual(["target", "source", "editor"]);
    expect(next?.tabs[0]?.layout).toMatchObject({
      type: "split",
      dir: "right",
      children: [
        { type: "leaf", id: "target" },
        { type: "split", dir: "down" },
      ],
    });
    expect(next?.tabs[0]?.editorPanes).toEqual([pane]);
    expect(next?.focusedId).toBe("editor");
  });

  it("replaces a blank target without leaving its session mounted", () => {
    const blank = session("blank", "/projects/bycoda");
    const next = applyPlaceTabOnPane({
      tabs: [tab("target-tab", "blank"), tab("source-tab", "source")],
      sessions: [...sessions, blank],
      sourceTabId: "source-tab",
      targetId: blank.id,
      edge: "bottom",
      replaceTarget: true,
    });

    expect(leafIds(next!.tabs[0]!.layout)).toEqual(["source"]);
    expect(next?.sessions.some((entry) => entry.id === blank.id)).toBe(false);
  });
});

describe("applyDetachPaneToTab", () => {
  it("turns one chat pane into a separate tab at the drop position", () => {
    const source: WorkspaceTab = {
      ...tab("source-tab", "first"),
      layout: splitPane(newTab("first").layout, "first", "right", "second"),
      focusedId: "second",
    };
    const target = tab("target-tab", "third");
    const next = applyDetachPaneToTab({
      tabs: [source, target],
      paneId: "second",
      targetTabId: target.id,
      position: "before",
      createTabId: () => "detached-tab",
    });

    expect(next?.activeTabId).toBe("detached-tab");
    expect(next?.focusedId).toBe("second");
    expect(next?.tabs.map((entry) => entry.id)).toEqual([
      "source-tab",
      "detached-tab",
      "target-tab",
    ]);
    expect(leafIds(next!.tabs[0]!.layout)).toEqual(["first"]);
    expect(leafIds(next!.tabs[1]!.layout)).toEqual(["second"]);
  });

  it.each(["editor", "terminal"] as const)(
    "moves the complete %s pane metadata into the new tab",
    (kind) => {
      const file =
        kind === "editor"
          ? newFileTab("/projects/bycoda/readme.md", "/projects/bycoda")
          : newTerminalFile("/projects/bycoda");
      const pane = { id: `${kind}-pane`, files: [file], activeFileId: file.id };
      const source: WorkspaceTab = {
        ...tab("source-tab", "chat"),
        layout: splitPane(newTab("chat").layout, "chat", "down", pane.id),
        editorPanes: kind === "editor" ? [pane] : [],
        terminalPanes: kind === "terminal" ? [pane] : [],
      };
      const next = applyDetachPaneToTab({
        tabs: [source, tab("target-tab", "other")],
        paneId: pane.id,
        targetTabId: "target-tab",
        position: "after",
        createTabId: () => "detached-tab",
      });

      expect(next?.tabs.map((entry) => entry.id)).toEqual([
        "source-tab",
        "target-tab",
        "detached-tab",
      ]);
      expect(next?.tabs[0]?.editorPanes).toEqual([]);
      expect(next?.tabs[0]?.terminalPanes).toEqual([]);
      expect(next?.tabs[2]?.editorPanes).toEqual(kind === "editor" ? [pane] : []);
      expect(next?.tabs[2]?.terminalPanes).toEqual(kind === "terminal" ? [pane] : []);
    },
  );

  it("does not detach the only pane in a tab", () => {
    expect(
      applyDetachPaneToTab({
        tabs: [tab("source-tab", "only")],
        paneId: "only",
        targetTabId: "source-tab",
        position: "after",
      }),
    ).toBeNull();
  });
});

describe("replaceGroupInTabOrder", () => {
  it("swaps a contiguous slice of ids", () => {
    expect(replaceGroupInTabOrder(["a", "b", "c", "d"], 1, 2, ["d", "c"])).toEqual([
      "a",
      "d",
      "c",
      "d",
    ]);
  });
});

describe("worktree tab scope", () => {
  const main = session("main", "/repo");
  const feature = { ...session("feature", "/repo"), worktreeCwd: "/trees/a" };
  const sessions = [main, feature];

  it("places a session tab in its working copy", () => {
    expect(workspaceTabWorktree(tab("t1", "main"), sessions)).toBe("/repo");
    expect(workspaceTabWorktree(tab("t2", "feature"), sessions)).toBe("/trees/a");
  });

  it("shows a tab only in its own worktree", () => {
    expect(tabInWorktree(tab("t1", "main"), sessions, "/repo")).toBe(true);
    expect(tabInWorktree(tab("t1", "main"), sessions, "/trees/a")).toBe(false);
    expect(tabInWorktree(tab("t2", "feature"), sessions, "/trees/a")).toBe(true);
  });

  it("shows tabs without a working copy everywhere", () => {
    expect(tabInWorktree(tab("t3", "unknown"), sessions, "/trees/a")).toBe(true);
  });
});

describe("workspaceTabWorktree", () => {
  const main = session("main", "/repo");
  const feature = { ...session("feature", "/repo"), worktreeCwd: "/trees/a" };
  const sessions = [main, feature];

  it("uses the session's working copy", () => {
    expect(workspaceTabWorktree(tab("t1", "main"), sessions)).toBe("/repo");
    expect(workspaceTabWorktree(tab("t2", "feature"), sessions)).toBe("/trees/a");
  });

  it("scopes tabs to one worktree and keeps unowned tabs everywhere", () => {
    expect(tabInWorktree(tab("t1", "main"), sessions, "/repo")).toBe(true);
    expect(tabInWorktree(tab("t2", "feature"), sessions, "/repo")).toBe(false);
    expect(tabInWorktree(tab("t2", "feature"), sessions, "/trees/a")).toBe(true);
    expect(tabInWorktree(tab("t3", "unknown"), sessions, "/trees/a")).toBe(true);
  });

  it("closes to a tab in the same worktree, or keeps the last one", () => {
    const other = { ...session("other", "/repo"), worktreeCwd: "/trees/a" };
    const all = [main, feature, other];
    const tabs = [tab("t1", "main"), tab("t2", "feature"), tab("t3", "other")];
    const worktreeOf = (entry: WorkspaceTab) => workspaceTabWorktree(entry, all);
    expect(
      planWorkspaceTabClose({
        tabs,
        sessions: all,
        closingTabId: "t2",
        scope: "project",
        worktreeOf,
      }),
    ).toEqual({ action: "close", nextActiveTabId: "t3" });
    expect(
      planWorkspaceTabClose({
        tabs,
        sessions: all,
        closingTabId: "t1",
        scope: "project",
        worktreeOf,
      }),
    ).toEqual({ action: "keep" });
  });
});

describe("keepsWorkspaceTab", () => {
  const main = session("main", "/repo");
  const feature = { ...session("feature", "/repo"), worktreeCwd: "/trees/a" };
  const remote = session("remote", `${REMOTE_PROJECT_PREFIX}host/repo`);
  const sessions = [main, feature, remote];
  const none = () => false;

  it("keeps tabs of the project's default workspace", () => {
    expect(keepsWorkspaceTab(tab("t1", "main"), sessions, "/repo", none)).toBe(true);
  });

  it("keeps tabs with no workspace and tabs of remote projects", () => {
    expect(keepsWorkspaceTab(tab("t1", "main"), sessions, null, none)).toBe(true);
    expect(keepsWorkspaceTab(tab("t3", "remote"), sessions, "/elsewhere", none)).toBe(true);
  });

  it("drops a tab that belongs to another worktree's workspace", () => {
    expect(keepsWorkspaceTab(tab("t2", "feature"), sessions, "/trees/a", none)).toBe(false);
  });

  it("keeps another worktree's tab while it holds an unsent draft or queue", () => {
    expect(
      keepsWorkspaceTab(tab("t2", "feature"), sessions, "/trees/a", (id) => id === "feature"),
    ).toBe(true);
  });
});

describe("planOpenSessionsSideBySide", () => {
  it("builds one grid tab and moves chats out of their old tabs", () => {
    const a = newTab("a");
    const split = splitPane(newTab("b").layout, "b", "right", "c");
    const bc: WorkspaceTab = { ...newTab("b"), layout: split };
    const result = planOpenSessionsSideBySide({
      tabs: [a, bc],
      sessionIds: ["a", "b", "d", "a"],
      createTabId: () => "grid-tab",
    });
    expect(result).not.toBeNull();
    expect(result!.tab.id).toBe("grid-tab");
    expect(leafIds(result!.tab.layout)).toEqual(["a", "b", "d"]);
    expect(result!.tab.focusedId).toBe("a");
    // Tab "a" lost its last leaf and is gone; the other keeps only "c".
    expect(result!.tabs).toHaveLength(1);
    expect(leafIds(result!.tabs[0].layout)).toEqual(["c"]);
  });

  it("needs two distinct sessions", () => {
    expect(planOpenSessionsSideBySide({ tabs: [], sessionIds: ["a", "a"] })).toBeNull();
  });

  it("caps the number of sessions", () => {
    const ids = Array.from({ length: 20 }, (_, i) => `s${i}`);
    const result = planOpenSessionsSideBySide({ tabs: [], sessionIds: ids });
    expect(leafIds(result!.tab.layout)).toHaveLength(SIDE_BY_SIDE_LIMIT);
  });
});
