import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionSummary } from "../data/sessionStore";
import {
  canMoveFolder,
  moveFolder,
  moveFolderOut,
  setFolderPinned,
  addSessionToFolder,
  applySessionListDrop,
  arrangeFolderSessions,
  buildSessionList,
  createEmptyFolder,
  createFolderWithSessions,
  dissolveFolder,
  folderAccent,
  folderContaining,
  folderShellFill,
  loadPinnedSessionsCollapsed,
  loadSessionFolders,
  mergeFolderSessionSummaries,
  placeSessionInFolder,
  pruneSessionFolders,
  removeSessionFromFolder,
  renameFolder,
  savePinnedSessionsCollapsed,
  saveSessionFolders,
  sessionListNavigationIds,
  setFolderCollapsed,
  setFolderBackground,
  setFolderColor,
  setFolderCustomColor,
  setFolderIcon,
  reorderSessionFolders,
  ungroupedSessions,
  uniqueFolderName,
  type SessionFolder,
} from "./sessionFolders";

describe("arrangeFolderSessions", () => {
  it("keeps a parent whose only content is the arranged subfolder", () => {
    const parent: SessionFolder = { id: "p", name: "Client", sessionIds: [], collapsed: false };
    const child: SessionFolder = {
      id: "t",
      name: "New folder",
      parentId: "p",
      sessionIds: ["s1", "s2"],
      collapsed: false,
    };
    const other: SessionFolder = { id: "o", name: "Other", sessionIds: ["s3"], collapsed: false };
    expect(arrangeFolderSessions([child, parent], "t", ["s2", "s1"])).toEqual([
      { ...child, sessionIds: ["s2", "s1"], ordered: true },
      parent,
    ]);
    expect(arrangeFolderSessions([child, parent, other], "t", ["s1", "s2", "s3"])).toEqual([
      { ...child, sessionIds: ["s1", "s2", "s3"], ordered: true },
      parent,
    ]);
  });
});

function summary(id: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id,
    cwd: "/tmp/project",
    harness: "cursor",
    model: "gpt-5",
    runtimeMode: "supervised",
    title: `cursor · ${id}`,
    createdAt: 1,
    updatedAt: 1,
    additions: 0,
    deletions: 0,
    ...overrides,
  };
}

function folder(
  id: string,
  sessionIds: string[],
  overrides: Partial<SessionFolder> = {},
): SessionFolder {
  return {
    id,
    name: id,
    sessionIds,
    collapsed: false,
    ...overrides,
  };
}

function mockLocalStorage() {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
    clear: () => {
      data.clear();
    },
    key: (index: number) => [...data.keys()][index] ?? null,
    get length() {
      return data.size;
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
  });
}

describe("uniqueFolderName", () => {
  it("uses New folder, then numbers", () => {
    expect(uniqueFolderName([])).toBe("New folder");
    expect(uniqueFolderName([folder("a", ["s"], { name: "New folder" })])).toBe("New folder 2");
    expect(
      uniqueFolderName([
        folder("a", ["s1"], { name: "New folder" }),
        folder("b", ["s2"], { name: "New folder 2" }),
      ]),
    ).toBe("New folder 3");
  });
});

describe("buildSessionList", () => {
  it("puts reminders, then pins, then folders without duplicate cards or changing membership", () => {
    const sessions = [
      summary("pin", { pinned: true }),
      summary("folder-member"),
      summary("loose"),
      summary("other-pin", { pinned: true }),
    ];
    const folders = [folder("work", ["folder-member", "loose"])];
    const loose = ungroupedSessions(sessions, folders);
    const entries = buildSessionList(sessions, folders, loose, false, {
      sessionIds: ["folder-member", "pin"],
      collapsed: false,
    });
    expect(entries.map((entry) => entry.kind)).toEqual(["reminders", "pinned", "folder"]);
    expect(sessionListNavigationIds(entries, false)).toEqual([
      "folder-member",
      "pin",
      "other-pin",
      "loose",
    ]);
    expect(folders[0].sessionIds).toEqual(["folder-member", "loose"]);
    const restored = buildSessionList(sessions, folders, loose);
    expect(sessionListNavigationIds(restored, false)).toEqual([
      "pin",
      "other-pin",
      "folder-member",
      "loose",
    ]);
  });

  it("keeps reminder grouping ahead of paginated sessions and respects collapse/search", () => {
    const sessions = [summary("loose"), summary("reminded")];
    const entries = buildSessionList(sessions, [], [sessions[0]], false, {
      sessionIds: ["reminded", "not-visible"],
      collapsed: true,
    });
    expect(entries[0]).toEqual({
      kind: "reminders",
      sessions: [sessions[1]],
      collapsed: true,
    });
    expect(sessionListNavigationIds(entries, false)).toEqual(["loose"]);
    expect(sessionListNavigationIds(entries, true)).toEqual(["reminded", "loose"]);
  });

  it("places pinned sessions above unpinned custom folders", () => {
    const sessions = [
      summary("pin", { pinned: true, updatedAt: 1 }),
      summary("new", { updatedAt: 9 }),
      summary("in-folder", { updatedAt: 5 }),
    ];
    const folders = [folder("work", ["in-folder"], { name: "Work" })];
    const entries = buildSessionList(sessions, folders, ungroupedSessions(sessions, folders));
    expect(
      entries.map((entry) =>
        entry.kind === "folder"
          ? entry.folder.name
          : entry.kind === "pinned"
            ? `Pinned:${entry.sessions.map((session) => session.id).join(",")}`
            : entry.kind === "session"
              ? entry.session.id
              : entry.kind,
      ),
    ).toEqual(["Pinned:pin", "Work", "new"]);
  });

  it("hides folders whose members are not in the visible set", () => {
    const sessions = [summary("a")];
    const folders = [folder("hidden", ["gone"])];
    expect(buildSessionList(sessions, folders, sessions)).toEqual([
      { kind: "session", session: sessions[0] },
    ]);
  });

  it("surfaces an open folder member that is not in history yet", () => {
    const visible = [summary("a")];
    const extra = summary("blank");
    const folders = [folder("work", ["a", "blank"])];
    const merged = mergeFolderSessionSummaries(visible, [extra], folders);
    expect(merged.map((session) => session.id)).toEqual(["a", "blank"]);
    expect(mergeFolderSessionSummaries(visible, [extra], [])).toBe(visible);
  });

  it("sorts members inside a folder by pin then recency", () => {
    const sessions = [
      summary("old", { updatedAt: 1 }),
      summary("pinned", { pinned: true, updatedAt: 2 }),
      summary("new", { updatedAt: 9 }),
    ];
    const folders = [folder("g", ["old", "new", "pinned"])];
    const entries = buildSessionList(sessions, folders, []);
    expect(entries[0]?.kind).toBe("folder");
    if (entries[0]?.kind !== "folder") return;
    expect(entries[0].sessions.map((row) => row.id)).toEqual(["pinned", "new", "old"]);
  });

  it("groups pinned sessions without a divider", () => {
    const sessions = [summary("pin", { pinned: true }), summary("rest")];
    const entries = buildSessionList(sessions, [], sessions);
    expect(entries).toEqual([
      { kind: "pinned", collapsed: false, sessions: [sessions[0]], folders: [] },
      { kind: "session", session: sessions[1] },
    ]);
  });

  it("omits collapsed pinned sessions from keyboard navigation", () => {
    const sessions = [summary("pin", { pinned: true }), summary("rest")];
    const entries = buildSessionList(sessions, [], sessions, true);
    expect(sessionListNavigationIds(entries, false)).toEqual(["rest"]);
    expect(sessionListNavigationIds(entries, true)).toEqual(["pin", "rest"]);
  });

  it("exposes the full visible navigation order without pagination", () => {
    const sessions = [summary("folder-a"), summary("folder-b"), summary("loose")];
    const folders = [folder("work", ["folder-a", "folder-b"], { collapsed: true })];
    const entries = buildSessionList(sessions, folders, ungroupedSessions(sessions, folders));
    expect(sessionListNavigationIds(entries, false)).toEqual(["loose"]);
    expect(sessionListNavigationIds(entries, true)).toEqual(["folder-a", "folder-b", "loose"]);
  });
});

describe("folder mutations", () => {
  it("creates a folder at the top and pulls members out of other folders", () => {
    const existing = [folder("old", ["a", "c"], { name: "Old" })];
    const { folders, id } = createFolderWithSessions(existing, ["a", "b"]);
    expect(id).toBeTruthy();
    expect(folders[0]).toMatchObject({
      id,
      name: "New folder",
      sessionIds: ["a", "b"],
      collapsed: false,
    });
    expect(folders[1]).toMatchObject({ id: "old", sessionIds: ["c"] });
  });

  it("adds a session to a folder and drops an emptied source folder", () => {
    const folders = [folder("src", ["a"]), folder("dst", ["b"])];
    const next = addSessionToFolder(folders, "dst", "a");
    expect(next.map((entry) => entry.id)).toEqual(["dst"]);
    expect(next[0]?.sessionIds).toEqual(["b", "a"]);
  });

  it("places the current session in an existing expanded folder", () => {
    const folders = [folder("work", ["a"], { collapsed: true })];
    expect(
      placeSessionInFolder(folders, "b", {
        kind: "existing",
        folderId: "work",
      }),
    ).toEqual([folder("work", ["a", "b"], { collapsed: false })]);
  });

  it("creates a named folder for the current session", () => {
    const folders = placeSessionInFolder([], "a", {
      kind: "new",
      name: "  Launch work  ",
    });
    expect(folders).toHaveLength(1);
    expect(folders[0]).toMatchObject({
      name: "Launch work",
      sessionIds: ["a"],
      collapsed: false,
    });
  });

  it("is a no-op when adding a session already in that folder", () => {
    const folders = [folder("g", ["a"])];
    expect(addSessionToFolder(folders, "g", "a")).toBe(folders);
  });

  it("removes a session and deletes the folder when it would be empty", () => {
    const folders = [folder("g", ["a", "b"])];
    const next = removeSessionFromFolder(folders, "a");
    expect(next[0]?.sessionIds).toEqual(["b"]);
    expect(removeSessionFromFolder(next, "b")).toEqual([]);
  });

  it("dissolves a folder without touching the others", () => {
    const folders = [folder("a", ["s1"]), folder("b", ["s2"])];
    expect(dissolveFolder(folders, "a").map((entry) => entry.id)).toEqual(["b"]);
  });

  it("renames and ignores a blank name", () => {
    const folders = [folder("g", ["a"], { name: "Work" })];
    expect(renameFolder(folders, "g", "  Sprint  ")[0]?.name).toBe("Sprint");
    expect(renameFolder(folders, "g", "   ")).toBe(folders);
  });

  it("toggles collapsed without rewriting unchanged folders", () => {
    const folders = [folder("g", ["a"], { collapsed: false })];
    expect(setFolderCollapsed(folders, "g", false)).toBe(folders);
    expect(setFolderCollapsed(folders, "g", true)[0]?.collapsed).toBe(true);
  });

  it("stores a palette color and clears it back to the default wash", () => {
    const folders = [folder("g", ["a"])];
    const tinted = setFolderColor(folders, "g", 2);
    expect(tinted[0]?.colorIndex).toBe(2);
    expect(setFolderColor(tinted, "g", 2)).toBe(tinted);
    expect(setFolderColor(tinted, "g", 0)[0]?.colorIndex).toBeUndefined();
    expect(setFolderColor(tinted, "g", null)[0]?.colorIndex).toBeUndefined();
    expect(folderAccent(2)).toBeTruthy();
    expect(folderAccent(0)).toBeUndefined();
    expect(folderShellFill(2)).toMatch(/^color-mix\(/);
    expect(folderShellFill(undefined)).toBeUndefined();
  });

  it("stores a custom hex and prefers it over a palette index", () => {
    const folders = [folder("g", ["a"], { colorIndex: 2 })];
    const custom = setFolderCustomColor(folders, "g", "#3B82F6");
    expect(custom[0]?.customColor).toBe("#3b82f6");
    expect(custom[0]?.colorIndex).toBeUndefined();
    expect(setFolderCustomColor(custom, "g", "#3b82f6")).toBe(custom);
    expect(setFolderCustomColor(custom, "g", "not-a-color")).toBe(custom);
    expect(setFolderCustomColor(custom, "g", null)[0]?.customColor).toBeUndefined();
    expect(folderAccent(2, "#3b82f6")).toBe("#3b82f6");
    expect(folderShellFill(undefined, "#3b82f6")).toMatch(/color-mix\(in srgb, #3b82f6 18%/);
    const preset = setFolderColor(custom, "g", 3);
    expect(preset[0]?.colorIndex).toBe(3);
    expect(preset[0]?.customColor).toBeUndefined();
    expect(setFolderColor(custom, "g", null)[0]?.customColor).toBeUndefined();
  });

  it("reorders named folders and leaves others in place", () => {
    const folders = [
      folder("a", ["s1"]),
      folder("hidden", ["gone"]),
      folder("b", ["s2"]),
      folder("c", ["s3"]),
    ];
    const next = reorderSessionFolders(folders, ["c", "a", "b"]);
    expect(next.map((entry) => entry.id)).toEqual(["c", "hidden", "a", "b"]);
    expect(reorderSessionFolders(folders, ["a", "b", "c"])).toBe(folders);
  });
});

describe("applySessionListDrop", () => {
  it("makes a folder when one ungrouped session is dropped on another", () => {
    const { folders, createdId } = applySessionListDrop([], "a", {
      kind: "session",
      id: "b",
    });
    expect(createdId).toBeTruthy();
    expect(folders[0]?.sessionIds).toEqual(["a", "b"]);
  });

  it("joins the target folder when dropping on a session already in one", () => {
    const folders = [folder("work", ["b"])];
    const next = applySessionListDrop(folders, "a", {
      kind: "session",
      id: "b",
    });
    expect(next.createdId).toBeUndefined();
    expect(next.folders[0]?.sessionIds).toEqual(["b", "a"]);
  });

  it("expands a collapsed folder you drop onto", () => {
    const folders = [folder("work", ["b"], { collapsed: true })];
    const next = applySessionListDrop(folders, "a", {
      kind: "folder",
      id: "work",
    });
    expect(next.folders[0]?.collapsed).toBe(false);
    expect(next.folders[0]?.sessionIds).toEqual(["b", "a"]);
  });

  it("ignores a drop onto itself or a sibling in the same folder", () => {
    const folders = [folder("work", ["a", "b"])];
    expect(applySessionListDrop(folders, "a", { kind: "session", id: "a" }).folders).toBe(folders);
    expect(applySessionListDrop(folders, "a", { kind: "session", id: "b" }).folders).toBe(folders);
  });

  it("moves a session from one folder into another", () => {
    const folders = [folder("src", ["a"]), folder("dst", ["b"])];
    const next = applySessionListDrop(folders, "a", {
      kind: "folder",
      id: "dst",
    });
    expect(next.folders.map((entry) => entry.id)).toEqual(["dst"]);
    expect(next.folders[0]?.sessionIds).toEqual(["b", "a"]);
  });

  it("removes a session from its folder when dropped on the ungroup zone", () => {
    const folders = [folder("src", ["a", "b"])];
    const next = applySessionListDrop(folders, "a", { kind: "ungroup" });
    expect(next.folders[0]?.sessionIds).toEqual(["b"]);
  });

  it("keeps explicitly created empty folders visible until dissolved", () => {
    const { folders, id } = createEmptyFolder([], "Planning");
    expect(folders).toHaveLength(1);
    expect(folders[0]?.keepEmpty).toBe(true);
    const list = buildSessionList([], folders, []);
    expect(list.some((entry) => entry.kind === "folder" && entry.folder.id === id)).toBe(true);
    const afterRemove = removeSessionFromFolder(addSessionToFolder(folders, id, "s1"), "s1");
    expect(afterRemove.map((entry) => entry.id)).toEqual([id]);
    expect(dissolveFolder(afterRemove, id)).toEqual([]);
  });
});

describe("pruneSessionFolders", () => {
  it("drops unknown members and empty folders, keeping the same array when nothing changed", () => {
    const folders = [folder("keep", ["a", "gone"]), folder("empty", ["missing"])];
    const next = pruneSessionFolders(folders, new Set(["a"]));
    expect(next).toEqual([folder("keep", ["a"])]);
    expect(pruneSessionFolders(next, new Set(["a"]))).toBe(next);
  });
});

describe("folderContaining", () => {
  it("finds the folder a session belongs to", () => {
    const folders = [folder("g", ["a"])];
    expect(folderContaining(folders, "a")?.id).toBe("g");
    expect(folderContaining(folders, "b")).toBeUndefined();
  });
});

describe("session folder persistence", () => {
  beforeEach(() => {
    mockLocalStorage();
  });

  afterEach(() => {
    mockLocalStorage();
  });

  it("persists the folder icon and independent background while preserving its accent", () => {
    const cwd = "/tmp/appearance";
    const initial = [folder("group", ["one"], { name: "Work", collapsed: true, colorIndex: 2 })];
    const picked = setFolderIcon(initial, "group", "weave");
    const styled = setFolderBackground(picked, "group", { color: "#AABBCC", opacity: 24 });
    expect(setFolderIcon(styled, "group", "unknown-icon")).toBe(styled);
    expect(setFolderBackground(styled, "group", { color: "#abcdef", opacity: 101 })).toBe(styled);
    saveSessionFolders(cwd, styled);
    expect(loadSessionFolders(cwd)[0]).toMatchObject({
      id: "group",
      collapsed: true,
      colorIndex: 2,
      icon: "weave",
      background: { color: "#aabbcc", opacity: 24 },
    });
    saveSessionFolders(
      cwd,
      setFolderBackground(setFolderIcon(styled, "group", null), "group", undefined),
    );
    expect(loadSessionFolders(cwd)).toEqual(initial);
  });

  it("round-trips folders for a project and ignores another cwd", () => {
    const folders = [folder("g", ["a"], { name: "Work", collapsed: true })];
    saveSessionFolders("/tmp/project/", folders);
    expect(loadSessionFolders("/tmp/project")).toEqual(folders);
    expect(loadSessionFolders("/tmp/other")).toEqual([]);
  });

  it("does not persist the home cwd", () => {
    saveSessionFolders("~", [folder("g", ["a"])]);
    expect(loadSessionFolders("~")).toEqual([]);
  });

  it("round-trips a folder color", () => {
    const folders = [folder("g", ["a"], { name: "Work", colorIndex: 4 })];
    saveSessionFolders("/tmp/project", folders);
    expect(loadSessionFolders("/tmp/project")[0]?.colorIndex).toBe(4);
  });

  it("round-trips a custom folder color and prefers it over a palette index", () => {
    const folders = [folder("g", ["a"], { name: "Work", customColor: "#AABBCC" })];
    saveSessionFolders("/tmp/project", folders);
    expect(loadSessionFolders("/tmp/project")[0]).toMatchObject({
      customColor: "#aabbcc",
    });
    expect(loadSessionFolders("/tmp/project")[0]?.colorIndex).toBeUndefined();

    saveSessionFolders("/tmp/project", [
      folder("g", ["a"], {
        name: "Work",
        colorIndex: 4,
        customColor: "#ff00aa",
      }),
    ]);
    expect(loadSessionFolders("/tmp/project")[0]).toMatchObject({
      customColor: "#ff00aa",
    });
    expect(loadSessionFolders("/tmp/project")[0]?.colorIndex).toBeUndefined();
  });

  it("drops an invalid custom folder color on load", () => {
    saveSessionFolders("/tmp/project", [folder("g", ["a"], { name: "Work", customColor: "red" })]);
    expect(loadSessionFolders("/tmp/project")[0]?.customColor).toBeUndefined();
  });

  it("drops a project key when the last folder is gone", () => {
    saveSessionFolders("/tmp/project", [folder("g", ["a"])]);
    saveSessionFolders("/tmp/project", []);
    expect(localStorage.getItem("bycoda.sessionFolders")).toBe("{}");
  });

  it("round-trips the pinned group collapsed state per project", () => {
    savePinnedSessionsCollapsed("/tmp/project/", true);
    expect(loadPinnedSessionsCollapsed("/tmp/project")).toBe(true);
    expect(loadPinnedSessionsCollapsed("/tmp/other")).toBe(false);

    savePinnedSessionsCollapsed("/tmp/project", false);
    expect(loadPinnedSessionsCollapsed("/tmp/project")).toBe(false);
    expect(localStorage.getItem("bycoda.pinnedSessionsCollapsed")).toBe("{}");
  });
});

describe("nested folders", () => {
  it("builds a tree with subfolders first and pinned folders inside the pinned group", () => {
    const sessions = [summary("a"), summary("b"), summary("c"), summary("p")];
    const folders = [
      folder("outer", ["a"]),
      folder("inner", ["b"], { parentId: "outer" }),
      folder("starred", ["c"], { pinned: true }),
    ];
    const entries = buildSessionList(sessions, folders, ungroupedSessions(sessions, folders));
    const outer = entries.find((entry) => entry.kind === "folder");
    expect(outer?.kind === "folder" && outer.folders.map((child) => child.folder.id)).toEqual([
      "inner",
    ]);
    expect(outer?.kind === "folder" && outer.allSessions.map((session) => session.id)).toEqual([
      "b",
      "a",
    ]);
    const pinned = entries.find((entry) => entry.kind === "pinned");
    expect(pinned?.kind === "pinned" && pinned.folders.map((child) => child.folder.id)).toEqual([
      "starred",
    ]);
    expect(sessionListNavigationIds(entries, false)).toEqual(["c", "b", "a", "p"]);
  });

  it("keeps a parent whose only sessions live in a subfolder", () => {
    const folders = [folder("outer", ["a"]), folder("inner", ["b"], { parentId: "outer" })];
    const pruned = pruneSessionFolders(folders, new Set(["b"]));
    expect(pruned.map((entry) => entry.id)).toEqual(["outer", "inner"]);
    expect(pruneSessionFolders(folders, new Set()).length).toBe(0);
  });

  it("groups inside a folder as a subfolder and survives emptying the parent", () => {
    const { folders, id } = createFolderWithSessions(
      [folder("outer", ["a", "b"])],
      ["a", "b"],
      "Sub",
      { parentId: "outer" },
    );
    expect(folders.find((entry) => entry.id === id)?.parentId).toBe("outer");
    expect(folders.find((entry) => entry.id === "outer")?.sessionIds).toEqual([]);
  });

  it("hands sessions and subfolders to the parent when ungrouping", () => {
    const folders = [
      folder("outer", ["a"]),
      folder("mid", ["b"], { parentId: "outer" }),
      folder("leaf", ["c"], { parentId: "mid" }),
    ];
    const next = dissolveFolder(folders, "mid");
    expect(next.find((entry) => entry.id === "outer")?.sessionIds).toEqual(["a", "b"]);
    expect(next.find((entry) => entry.id === "leaf")?.parentId).toBe("outer");
  });

  it("pins top-level folders and lifts nested ones out a level", () => {
    const folders = [
      folder("outer", ["a"], { pinned: true }),
      folder("inner", ["b"], { parentId: "outer" }),
    ];
    const lifted = moveFolderOut(folders, "inner");
    expect(lifted.find((entry) => entry.id === "inner")).toMatchObject({ pinned: true });
    expect(lifted.find((entry) => entry.id === "inner")?.parentId).toBeUndefined();
    expect(
      setFolderPinned(lifted, "inner", false).find((e) => e.id === "inner")?.pinned,
    ).toBeUndefined();
  });

  it("drops parent links that point nowhere or loop when reading storage", () => {
    localStorage.setItem(
      "bycoda.sessionFolders",
      JSON.stringify({
        "/tmp/nest": [
          { id: "x", name: "X", sessionIds: ["a"], collapsed: false, parentId: "y" },
          { id: "y", name: "Y", sessionIds: ["b"], collapsed: false, parentId: "x" },
          { id: "z", name: "Z", sessionIds: ["c"], collapsed: false, parentId: "missing" },
        ],
      }),
    );
    const loaded = loadSessionFolders("/tmp/nest");
    expect(loaded.map((entry) => entry.parentId)).toEqual([undefined, undefined, undefined]);
  });
});

describe("moving folders", () => {
  const tree = () => [
    folder("a", ["s1"]),
    folder("b", ["s2"]),
    folder("b1", ["s3"], { parentId: "b" }),
    folder("p", ["s4"], { pinned: true }),
  ];

  it("nests a folder with its subtree, and refuses itself or its descendants", () => {
    const nested = moveFolder(tree(), "b", { kind: "into", id: "a" });
    expect(nested.find((entry) => entry.id === "b")?.parentId).toBe("a");
    expect(nested.find((entry) => entry.id === "b1")?.parentId).toBe("b");
    expect(moveFolder(tree(), "b", { kind: "into", id: "b1" })).toEqual(tree());
    expect(canMoveFolder(tree(), "b", { kind: "into", id: "b" })).toBe(false);
  });

  it("places a folder beside another at that folder's level", () => {
    const moved = moveFolder(tree(), "b1", { kind: "beside", id: "a", place: "before" });
    expect(moved.map((entry) => entry.id)).toEqual(["b1", "a", "b", "p"]);
    expect(moved[0].parentId).toBeUndefined();
    const pinned = moveFolder(tree(), "a", { kind: "beside", id: "p", place: "after" });
    expect(pinned.find((entry) => entry.id === "a")?.pinned).toBe(true);
  });

  it("pins, unpins and lifts folders to the top level", () => {
    expect(moveFolder(tree(), "b1", { kind: "pinned" }).find((e) => e.id === "b1")).toMatchObject({
      pinned: true,
    });
    const lifted = moveFolder(tree(), "p", { kind: "root" }).find((e) => e.id === "p");
    expect(lifted?.pinned).toBeUndefined();
    expect(lifted?.parentId).toBeUndefined();
  });

  it("keeps nesting within the depth limit", () => {
    const chain = [
      folder("l1", ["a"]),
      folder("l2", ["b"], { parentId: "l1" }),
      folder("l3", ["c"], { parentId: "l2" }),
      folder("x", ["d"]),
      folder("x1", ["e"], { parentId: "x" }),
    ];
    expect(canMoveFolder(chain, "x", { kind: "into", id: "l3" })).toBe(false);
    expect(canMoveFolder(chain, "x1", { kind: "into", id: "l3" })).toBe(true);
  });
});

it("leaves folders untouched when a folder is dropped where it already is", () => {
  const folders = [folder("a", ["s1"]), folder("b", ["s2"])];
  expect(moveFolder(folders, "a", { kind: "beside", id: "b", place: "before" })).toBe(folders);
  expect(moveFolder(folders, "a", { kind: "root" })).not.toBe(folders);
});
