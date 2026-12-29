// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pathKey } from "../../../shared/lib/paths";
import { computeLockSnapshot } from "../../group-lock/model/lockState";
import {
  assignProjectsToNamedGroup,
  automaticFilingKeys,
  changeProjectGroupMembers,
  createProjectGroup,
  fileAutomatically,
  importableWorkspaceFolders,
  importWorkspaceGroup,
  linkProjectGroup,
  loadProjectGroupAssignments,
  loadProjectGroups,
  moveProjectGroup,
  projectGroupWorkspaceRoot,
  projectGroupParentId,
  projectGroupChain,
  projectGroupIdsToExpand,
  projectGroupTree,
  nextProjectGroupName,
  orderProjectGroupMembers,
  ProjectGroupRefusal,
  saveProjectGroupMemberOrder,
  rebaseProjectGroupAssignment,
  reorderProjectGroups,
  saveProjectGroupAssignments,
  saveProjectGroups,
  setProjectGroupAssignment,
  unlinkProjectGroup,
} from "./projectGroups";

beforeEach(() => localStorage.clear());

const noneLocked = new Set<string>();

describe("project groups", () => {
  it("keeps a workspace slot when projects appear under remote paths", () => {
    const first = "remote://windows/G:/first";
    const second = "remote://windows/G:/second";
    const ids = new Map([
      [first, "loc:windows:g:/first"],
      [second, "loc:windows:g:/second"],
    ]);
    expect(
      orderProjectGroupMembers(
        [first, second],
        ["wallet"],
        ["loc:windows:g:/first", "group:wallet", "loc:windows:g:/second"],
        (path) => ids.get(path),
      ),
    ).toEqual([
      { kind: "project", id: first },
      { kind: "group", id: "wallet" },
      { kind: "project", id: second },
    ]);
  });

  it("uses only an ordinary group as a workspace parent and ignores stale or cyclic assignments", () => {
    const workspace = {
      id: "wallet",
      name: "Wallet",
      collapsed: false,
      workspaceFile: "G:/wallet/wallet.code-workspace",
    };
    const groups = [workspace, { id: "team", name: "Team", collapsed: false }];
    expect(projectGroupParentId(workspace, groups, { "g:/wallet": "team" })).toBe("team");
    expect(projectGroupParentId(workspace, groups, { "g:/wallet": "wallet" })).toBeUndefined();
    expect(projectGroupParentId(workspace, groups, { "g:/wallet": "missing" })).toBeUndefined();
    expect(
      projectGroupParentId(workspace, [...groups, { ...workspace, id: "other" }], {
        "g:/wallet": "other",
      }),
    ).toBeUndefined();
    expect(projectGroupParentId(groups[1], groups, { "g:/wallet": "wallet" })).toBeUndefined();
  });
  it("uses the workspace file directory as the project root across path formats", () => {
    const group = { id: "wallet", name: "Wallet", collapsed: false };
    expect(projectGroupWorkspaceRoot(group)).toBeNull();
    expect(
      projectGroupWorkspaceRoot({ ...group, workspaceFile: "G:\\wallet\\wallet.code-workspace" }),
    ).toBe("G:/wallet");
    expect(
      projectGroupWorkspaceRoot({ ...group, workspaceFile: "/work/wallet/wallet.code-workspace" }),
    ).toBe("/work/wallet");
    expect(projectGroupWorkspaceRoot({ ...group, workspaceFile: "G:/wallet.code-workspace" })).toBe(
      "G:/",
    );
  });
  it("persists ordered appearance and collapsed state", () => {
    expect(
      saveProjectGroups([
        {
          id: "clients",
          name: "Clients",
          collapsed: true,
          customColor: "#AABBCC",
          mascot: "ghost",
        },
        {
          id: "personal",
          name: "Personal",
          collapsed: false,
          colorIndex: 4,
        },
      ]),
    ).toBe(true);

    expect(loadProjectGroups()).toEqual([
      {
        id: "clients",
        name: "Clients",
        collapsed: true,
        customColor: "#aabbcc",
        mascot: "orbit",
      },
      {
        id: "personal",
        name: "Personal",
        collapsed: false,
        colorIndex: 4,
      },
    ]);
  });

  it("keeps assignments only for groups that still exist", () => {
    saveProjectGroups([{ id: "clients", name: "Clients", collapsed: false }]);
    saveProjectGroupAssignments({
      [pathKey("/work/client")]: "clients",
      [pathKey("/work/stale")]: "missing",
    });

    expect(loadProjectGroupAssignments()).toEqual({
      [pathKey("/work/client")]: "clients",
    });
    expect(setProjectGroupAssignment("/work/client", null)).toEqual({});
  });

  it("reads previously persisted extended-prefix group assignments under the canonical path key", () => {
    saveProjectGroups([
      { id: "clients", name: "Clients", collapsed: false },
      { id: "secret", name: "Secret", collapsed: false, lockable: true },
    ]);
    localStorage.setItem(
      "bycoda.projectGroupAssignments",
      JSON.stringify({
        "//?/g:/repo": "secret",
        "remote://PC//?/g:/remote-repo": "clients",
      }),
    );

    const assignments = loadProjectGroupAssignments();
    expect(assignments).toEqual({
      "g:/repo": "secret",
      "remote://PC/g:/remote-repo": "clients",
    });
    const lock = computeLockSnapshot({
      groups: loadProjectGroups(),
      assignments,
      hasPassword: true,
      unlocked: new Set(),
    });
    expect(lock.lockedProjectKeys.has(pathKey("G:/repo"))).toBe(true);
    expect(lock.lockedProjectKeys.has(pathKey("\\\\?\\G:\\repo"))).toBe(true);
  });

  it("creates stable unique default names", () => {
    const groups = [
      { id: "one", name: "New group", collapsed: false },
      { id: "two", name: "NEW GROUP 2", collapsed: false },
    ];
    expect(nextProjectGroupName(groups)).toBe("New group 3");
    expect(createProjectGroup(groups)).toMatchObject({
      name: "New group 3",
      collapsed: false,
    });
  });

  it("creates a named group and assigns projects to it", () => {
    const group = assignProjectsToNamedGroup(" Acme ", ["/work/web", "/work/api"], noneLocked);

    expect(group).toMatchObject({ name: "Acme", collapsed: false });
    expect(loadProjectGroups()).toEqual([group]);
    expect(loadProjectGroupAssignments()).toEqual({
      [pathKey("/work/web")]: group?.id,
      [pathKey("/work/api")]: group?.id,
    });
  });

  it("reuses a group with the same name and moves projects into it", () => {
    saveProjectGroups([
      { id: "acme", name: "Acme", collapsed: true },
      { id: "other", name: "Other", collapsed: false },
    ]);
    saveProjectGroupAssignments({ [pathKey("/work/web")]: "other" });

    expect(assignProjectsToNamedGroup("ACME", ["/work/web"], noneLocked)?.id).toBe("acme");
    expect(loadProjectGroups()).toHaveLength(2);
    expect(loadProjectGroupAssignments()).toEqual({
      [pathKey("/work/web")]: "acme",
    });
  });

  it("does nothing without a name or projects", () => {
    expect(assignProjectsToNamedGroup("  ", ["/work/web"], noneLocked)).toBeNull();
    expect(assignProjectsToNamedGroup("Acme", [], noneLocked)).toBeNull();
    expect(loadProjectGroups()).toEqual([]);
  });

  it("never reuses a workspace or a protected group by name", () => {
    const groups = [
      { id: "secret", name: "Shop", collapsed: false },
      {
        id: "workspace",
        name: "Shop",
        collapsed: false,
        workspaceFile: "/w/shop.code-workspace",
        workspaceFolders: [],
      },
    ];
    saveProjectGroups(groups);
    const group = assignProjectsToNamedGroup("shop", ["/work/web"], new Set(["secret"]))!;
    expect(["secret", "workspace"]).not.toContain(group.id);
    expect(loadProjectGroups().slice(0, 2)).toEqual(groups);
    expect(assignProjectsToNamedGroup("shop", ["/work/api"], new Set(["secret"]))?.id).toBe(
      group.id,
    );
  });

  it("ignores legacy group pins while preserving saved order and group data", () => {
    localStorage.setItem(
      "bycoda.projectGroups",
      JSON.stringify([
        { id: "a", name: "A", collapsed: false },
        { id: "b", name: "B", collapsed: true, pinned: true, colorIndex: 3 },
        { id: "c", name: "C", collapsed: false, pinned: "yes" },
      ]),
    );
    expect(loadProjectGroups().map((group) => group.id)).toEqual(["a", "b", "c"]);
    expect(loadProjectGroups().some((group) => "pinned" in group)).toBe(false);
    expect(loadProjectGroups()[1]).toMatchObject({ name: "B", collapsed: true, colorIndex: 3 });
  });
});

describe("projectGroupIdsToExpand", () => {
  it("returns the group of a path and its ancestors, nearest first, without cycles", () => {
    const groups = [
      { id: "team", name: "Team", collapsed: true },
      {
        id: "wallet",
        name: "Wallet",
        collapsed: true,
        workspaceFile: "G:/wallet/wallet.code-workspace",
      },
      { id: "loop", name: "Loop", collapsed: true, workspaceFile: "G:/loop/loop.code-workspace" },
    ];
    const assignments = { "g:/wallet": "team", "g:/loop": "loop", "g:/app": "wallet" };
    expect(projectGroupIdsToExpand("G:/app", groups, assignments)).toEqual(["wallet", "team"]);
    expect(projectGroupIdsToExpand("G:/loop", groups, assignments)).toEqual(["loop"]);
    expect(projectGroupIdsToExpand("G:/other", groups, assignments)).toEqual([]);
  });
  it("opens only the parents of a linked workspace root, which is its own header", () => {
    const groups = [
      { id: "team", name: "Team", collapsed: true },
      {
        id: "wallet",
        name: "Wallet",
        collapsed: true,
        workspaceFile: "G:/wallet/wallet.code-workspace",
        workspaceFolders: ["G:/wallet"],
      },
    ];
    expect(projectGroupIdsToExpand("G:/wallet", groups, { "g:/wallet": "team" })).toEqual(["team"]);
  });
});

describe("projectGroupTree", () => {
  const shop = {
    id: "shop",
    name: "Shop",
    collapsed: false,
    workspaceFile: "G:/shop/shop.code-workspace",
  };
  const synced = {
    id: "docs",
    name: "Docs",
    collapsed: false,
    syncedWorkspace: { rootProjectId: "root", includesRoot: false, parentId: "team" },
  };
  const other = { id: "other", name: "Other", collapsed: false };
  const team = { id: "team", name: "Team", collapsed: false };
  const groups = [shop, other, team, synced];
  const assignments = { "g:/shop": "team", "g:/shop/api": "shop" };

  it("lists linked and synced workspaces under their group, not as groups", () => {
    expect(
      projectGroupTree(groups, assignments).map(({ label, workspace }) => [label, workspace]),
    ).toEqual([
      ["Other", false],
      ["Team", false],
      ["Team / Shop", true],
      ["Team / Docs", true],
    ]);
  });

  it("never names a parent the caller left out", () => {
    expect(
      projectGroupTree(
        groups.filter(({ id }) => id !== "team"),
        assignments,
      ).map(({ label }) => label),
    ).toEqual(["Shop", "Other", "Docs"]);
  });

  it("puts a workspace root in its workspace, then in the group above", () => {
    expect(projectGroupChain("G:/shop", groups, assignments)).toEqual(["shop", "team"]);
    expect(projectGroupChain("G:/shop/api", groups, assignments)).toEqual(["shop", "team"]);
  });

  it("uses where a shared root is filed, whatever the group order", () => {
    const second = { ...shop, id: "shop-2", workspaceFile: "G:/shop/other.code-workspace" };
    for (const order of [
      [shop, second, team],
      [team, second, shop],
    ]) {
      expect(projectGroupChain("G:/shop", order, {})).toEqual([]);
      expect(projectGroupChain("G:/shop", order, { "g:/shop": "team" })).toEqual(["team"]);
      expect(projectGroupChain("G:/shop", order, { "g:/shop": "shop-2" })).toEqual(["shop-2"]);
    }
  });
});

describe("workspace import", () => {
  const file = "/shop/shop.code-workspace";
  const folders = ["/shop/api", "/shop/web"];
  const open = { lockedGroupIds: new Set<string>(), lockedProjectKeys: new Set<string>() };
  const synced = {
    id: "synced",
    name: "Shop",
    collapsed: false,
    syncedWorkspace: { rootProjectId: "root", includesRoot: false, path: "/shop" },
  };

  it("reuses the workspace of the same file, even after a rename", () => {
    const first = importWorkspaceGroup("shop", file, folders, open)!;
    saveProjectGroups(loadProjectGroups().map((group) => ({ ...group, name: "Renamed" })));
    expect(importWorkspaceGroup("shop", file, [...folders, "/shop/new"], open)?.id).toBe(first.id);
    expect(loadProjectGroups()).toMatchObject([
      { name: "Renamed", workspaceFile: file, workspaceFolders: [...folders, "/shop/new"] },
    ]);
  });

  it("keeps another file or an ordinary group with the same name separate", () => {
    const other = {
      id: "other",
      name: "shop",
      collapsed: false,
      workspaceFile: "/elsewhere/shop.code-workspace",
      workspaceFolders: ["/elsewhere/api"],
    };
    const plain = { id: "plain", name: "Shop", collapsed: false };
    saveProjectGroups([other, plain]);
    const group = importWorkspaceGroup("shop", file, folders, open)!;
    expect(loadProjectGroups().slice(0, 2)).toEqual([other, plain]);
    expect(loadProjectGroups()[2]).toMatchObject({ id: group.id, workspaceFile: file });
  });

  it("keeps a protected group and its nested workspace protected", () => {
    const secret = { id: "secret", name: "shop", collapsed: false };
    const nested = {
      id: "nested",
      name: "Nested",
      collapsed: false,
      workspaceFile: "/nested/nested.code-workspace",
      workspaceFolders: [],
    };
    saveProjectGroups([secret, nested]);
    saveProjectGroupAssignments({ "/nested": "secret", "/shop/api": "secret" });
    const lock = {
      lockedGroupIds: new Set(["secret", "nested"]),
      lockedProjectKeys: new Set(["/nested", "/shop/api"]),
    };
    expect(importableWorkspaceFolders("shop", file, folders, lock)).toEqual(["/shop/web"]);
    const group = importWorkspaceGroup("shop", file, folders, lock)!;
    const groups = loadProjectGroups();
    expect(groups.slice(0, 2)).toEqual([secret, nested]);
    expect(projectGroupParentId(nested, groups, loadProjectGroupAssignments())).toBe("secret");
    expect(loadProjectGroupAssignments()).toEqual({
      "/nested": "secret",
      "/shop/api": "secret",
      "/shop/web": group.id,
    });
    // Remembered as listed, so a later sync does not pull the protected folder in.
    expect(groups[2]!.workspaceFolders).toEqual(folders);
  });

  it("changes nothing when the file's own workspace is protected", () => {
    const first = importWorkspaceGroup("shop", file, folders, open)!;
    const groups = loadProjectGroups();
    const lock = { ...open, lockedGroupIds: new Set([first.id]) };
    const more = [...folders, "/shop/new"];
    expect(importableWorkspaceFolders("shop", file, more, lock)).toEqual([]);
    expect(importWorkspaceGroup("shop", file, more, lock)).toBeNull();
    expect(loadProjectGroups()).toEqual(groups);
    expect(loadProjectGroupAssignments()).not.toHaveProperty("/shop/new");
  });

  it.each(["hidden", "locked"])("adds nothing to a %s group that holds the root", (state) => {
    const secret = {
      id: "secret",
      name: "Secret",
      collapsed: false,
      ...(state === "locked" ? { lockable: true } : {}),
    };
    saveProjectGroups([secret]);
    saveProjectGroupAssignments({ "/shop": "secret" });
    const lock = computeLockSnapshot({
      groups: [secret],
      assignments: { "/shop": "secret" },
      hasPassword: state === "locked",
      unlocked: new Set(),
      hiddenGroupIds: new Set(state === "hidden" ? ["secret"] : []),
    });
    expect(importableWorkspaceFolders("shop", file, folders, lock)).toEqual([]);
    expect(importWorkspaceGroup("shop", file, folders, lock)).toBeNull();
    expect(loadProjectGroups()).toEqual([secret]);
    expect(loadProjectGroupAssignments()).toEqual({ "/shop": "secret" });
  });

  it("links a synced workspace only when its folder and name match exactly one open one", () => {
    saveProjectGroups([synced]);
    expect(importWorkspaceGroup("other", "/shop/other.code-workspace", folders, open)?.id).not.toBe(
      "synced",
    );
    saveProjectGroups([synced]);
    expect(importWorkspaceGroup("shop", file, folders, open)?.id).toBe("synced");
    saveProjectGroups([synced, { ...synced, id: "copy" }]);
    expect(["synced", "copy"]).not.toContain(importWorkspaceGroup("shop", file, folders, open)!.id);
    saveProjectGroups([synced]);
    const lock = { ...open, lockedGroupIds: new Set(["synced"]) };
    expect(importWorkspaceGroup("shop", file, folders, lock)).toBeNull();
    expect(loadProjectGroups()).toEqual([synced]);
  });
});

describe("linked workspace groups", () => {
  it("round-trips the link and keeps older groups unlinked", () => {
    saveProjectGroups([
      { id: "old", name: "Old", collapsed: false },
      { id: "acme", name: "Acme", collapsed: false },
    ]);
    linkProjectGroup("acme", "G:\\work\\acme.code-workspace", [
      "G:/work/web",
      "g:/WORK/web",
      "G:/work/api",
    ]);
    const [old, acme] = loadProjectGroups();
    expect(old).toEqual({ id: "old", name: "Old", collapsed: false });
    expect(acme).toMatchObject({
      workspaceFile: "G:/work/acme.code-workspace",
      workspaceFolders: ["G:/work/web", "G:/work/api"],
    });
  });

  it("drops folders without a file and invalid link fields", () => {
    localStorage.setItem(
      "bycoda.projectGroups",
      JSON.stringify([
        { id: "a", name: "A", collapsed: false, workspaceFolders: ["/x"] },
        { id: "b", name: "B", collapsed: false, workspaceFile: 4, workspaceFolders: 5 },
        {
          id: "c",
          name: "C",
          collapsed: false,
          workspaceFile: " /w.code-workspace ",
          workspaceFolders: [1, "", "/x"],
        },
      ]),
    );
    const [a, b, c] = loadProjectGroups();
    expect(a).not.toHaveProperty("workspaceFolders");
    expect(b).not.toHaveProperty("workspaceFile");
    expect(c).toMatchObject({ workspaceFile: "/w.code-workspace", workspaceFolders: ["/x"] });
  });

  it("unlinks without touching members", () => {
    saveProjectGroups([{ id: "acme", name: "Acme", collapsed: false }]);
    setProjectGroupAssignment("/work/web", "acme");
    linkProjectGroup("acme", "/w.code-workspace", ["/work/web"]);
    unlinkProjectGroup("acme");
    expect(loadProjectGroups()).toEqual([
      { id: "acme", name: "Acme", collapsed: false, syncedWorkspace: null },
    ]);
    expect(loadProjectGroupAssignments()).toEqual({
      [pathKey("/work/web")]: "acme",
    });
  });

  it("moves only the picked projects, and none when the group or a project is protected", () => {
    saveProjectGroups([
      { id: "acme", name: "Acme", collapsed: false },
      { id: "other", name: "Other", collapsed: false },
    ]);
    const before = { "/work/web": "other", "/work/api": "other" };
    saveProjectGroupAssignments(before);
    const open = { lockedGroupIds: noneLocked, lockedProjectKeys: noneLocked };
    const picked = ["/work/web", "/work/docs"];
    for (const [id, lock] of [
      ["gone", open],
      ["acme", { ...open, lockedGroupIds: new Set(["acme"]) }],
      ["acme", { ...open, lockedProjectKeys: new Set(["/work/web"]) }],
    ] as const) {
      expect(() => changeProjectGroupMembers(id, picked, lock)).toThrow();
      expect(loadProjectGroupAssignments()).toEqual(before);
    }
    changeProjectGroupMembers("acme", picked, open);
    expect(loadProjectGroupAssignments()).toEqual({
      "/work/web": "acme",
      "/work/api": "other",
      "/work/docs": "acme",
    });
  });

  it("treats a filing as automatic only until the owner files the project", () => {
    saveProjectGroups([
      { id: "acme", name: "Acme", collapsed: false },
      { id: "other", name: "Other", collapsed: false },
    ]);
    const keys = () => [...automaticFilingKeys(loadProjectGroupAssignments())];
    const open = { lockedGroupIds: noneLocked, lockedProjectKeys: noneLocked };
    const file = () => {
      saveProjectGroupAssignments({ "/filed": "other" });
      expect(fileAutomatically("acme", ["/filed", "/new"])).toBe(true);
      expect(loadProjectGroupAssignments()).toEqual({ "/filed": "other", "/new": "acme" });
      expect(keys()).toEqual(["/new"]);
    };
    for (const choose of [
      () => setProjectGroupAssignment("/new", "acme"),
      () => changeProjectGroupMembers("acme", ["/new"], open),
      () => assignProjectsToNamedGroup("Acme", ["/new"], noneLocked),
    ]) {
      file();
      choose();
      expect(loadProjectGroupAssignments()["/new"]).toBe("acme");
      expect(keys()).toEqual([]);
    }
    // Moving it away and back is also the owner's choice.
    file();
    saveProjectGroupAssignments({ "/new": "other" });
    saveProjectGroupAssignments({ "/new": "acme" });
    expect(keys()).toEqual([]);
    // A renamed folder stays automatic.
    file();
    rebaseProjectGroupAssignment("/new", "/renamed");
    expect(keys()).toEqual(["/renamed"]);
  });

  describe("a renamed workspace root", () => {
    const shop = {
      id: "shop",
      name: "Shop",
      collapsed: false,
      workspaceFile: "/shop/shop.code-workspace",
      workspaceFolders: ["/shop", "/shop/api", "/lib"],
    };
    const team = { id: "team", name: "Team", collapsed: false, lockable: true };
    const lockedKeys = () =>
      computeLockSnapshot({
        groups: loadProjectGroups(),
        assignments: loadProjectGroupAssignments(),
        hasPassword: true,
        unlocked: new Set(),
      }).lockedProjectKeys;

    it("stays in its group, with its other members", () => {
      saveProjectGroups([team, shop]);
      saveProjectGroupAssignments({ "/shop": "team", "/shop/api": "shop", "/lib": "shop" });
      rebaseProjectGroupAssignment("/shop", "/store");
      const groups = loadProjectGroups();
      expect(groups[1]).toMatchObject({
        workspaceFile: "/store/shop.code-workspace",
        workspaceFolders: ["/store", "/store/api", "/lib"],
      });
      const assignments = loadProjectGroupAssignments();
      expect(assignments).toMatchObject({ "/store": "team", "/store/api": "shop", "/lib": "shop" });
      expect(projectGroupParentId(groups[1]!, groups, assignments)).toBe("team");
      for (const key of ["/store", "/store/api", "/lib"]) expect(lockedKeys()).toContain(key);
    });

    it("protects the new path when only the workspace protects the root", () => {
      saveProjectGroups([{ ...shop, lockable: true }]);
      rebaseProjectGroupAssignment("/shop", "/store");
      expect(lockedKeys()).toContain("/store");
    });

    it.each(["bycoda.projectGroups", "bycoda.projectGroupAssignments"])(
      "changes nothing when %s cannot be saved",
      (failing) => {
        saveProjectGroups([team, shop]);
        saveProjectGroupAssignments({ "/shop": "team" });
        const write = localStorage.setItem;
        const setItem = vi.spyOn(localStorage, "setItem").mockImplementation(function (
          this: Storage,
          key: string,
          value: string,
        ) {
          if (key === failing) throw new Error("full");
          write.call(this, key, value);
        });
        expect(() => rebaseProjectGroupAssignment("/shop", "/store")).toThrow();
        setItem.mockRestore();
        expect(loadProjectGroups()[1]).toMatchObject({ workspaceFile: shop.workspaceFile });
        expect(loadProjectGroupAssignments()).toEqual({ "/shop": "team" });
      },
    );
  });

  it("refuses a workspace's own folder as a member of a workspace", () => {
    saveProjectGroups([
      { id: "team", name: "Team", collapsed: false },
      { id: "shop", name: "Shop", collapsed: false, workspaceFile: "/shop/shop.code-workspace" },
      { id: "docs", name: "Docs", collapsed: false, workspaceFile: "/docs/docs.code-workspace" },
    ]);
    saveProjectGroupAssignments({ "/shop": "team" });
    const open = { lockedGroupIds: noneLocked, lockedProjectKeys: noneLocked };
    for (const picked of [["/shop"], ["/docs"], ["/new", "/shop"]])
      expect(() => changeProjectGroupMembers("shop", picked, open)).toThrow(ProjectGroupRefusal);
    expect(loadProjectGroupAssignments()).toEqual({ "/shop": "team" });
    changeProjectGroupMembers("team", ["/docs"], open);
    expect(loadProjectGroupAssignments()).toEqual({ "/shop": "team", "/docs": "team" });
  });

  it("files nothing when the automatic filing cannot be remembered", () => {
    saveProjectGroups([{ id: "acme", name: "Acme", collapsed: false }]);
    const setItem = vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => {
      throw new Error("full");
    });
    expect(fileAutomatically("acme", ["/new"])).toBe(false);
    setItem.mockRestore();
    expect(loadProjectGroupAssignments()).toEqual({});
  });

  it("keeps the lockable flag only when it is set", () => {
    saveProjectGroups([
      { id: "a", name: "A", collapsed: false, lockable: true },
      { id: "b", name: "B", collapsed: false, lockable: false },
    ]);
    expect(loadProjectGroups().map((group) => group.lockable)).toEqual([true, undefined]);
  });
});

describe("group order", () => {
  const seed = () =>
    saveProjectGroups(
      ["a", "b", "c"].map((id) => ({
        id,
        name: id.toUpperCase(),
        collapsed: id === "b",
        lockable: id === "c" || undefined,
      })),
    );
  const ids = () => loadProjectGroups().map((group) => group.id);

  it("rewrites the saved array and keeps every group's own state", () => {
    seed();
    expect(reorderProjectGroups(["c", "a", "b"])).toBe(true);
    expect(ids()).toEqual(["c", "a", "b"]);
    const groups = loadProjectGroups();
    expect(groups.find((group) => group.id === "b")?.collapsed).toBe(true);
    expect(groups.find((group) => group.id === "c")?.lockable).toBe(true);
  });

  it("keeps groups a stale order leaves out, after the others", () => {
    seed();
    reorderProjectGroups(["b", "ghost"]);
    expect(ids()).toEqual(["b", "a", "c"]);
  });

  it("moves a group up, down or to the top", () => {
    seed();
    expect(moveProjectGroup("b", "up")).toBe(true);
    expect(ids()).toEqual(["b", "a", "c"]);
    moveProjectGroup("b", "down");
    moveProjectGroup("b", "down");
    expect(ids()).toEqual(["a", "c", "b"]);
    moveProjectGroup("b", "top");
    expect(ids()).toEqual(["b", "a", "c"]);
  });

  it("does nothing at the ends or for an unknown group", () => {
    seed();
    expect(moveProjectGroup("a", "up")).toBe(false);
    expect(moveProjectGroup("c", "down")).toBe(false);
    expect(moveProjectGroup("zzz", "top")).toBe(false);
    expect(ids()).toEqual(["a", "b", "c"]);
  });
});

describe("orderProjectGroupMembers", () => {
  it("lists projects before nested workspaces until an order is saved", () => {
    expect(orderProjectGroupMembers(["C:/a", "C:/b"], ["ws"])).toEqual([
      { kind: "project", id: "C:/a" },
      { kind: "project", id: "C:/b" },
      { kind: "group", id: "ws" },
    ]);
  });

  it("keeps a saved workspace slot while projects follow their own order", () => {
    const order = ["group:ws", pathKey("C:/a"), pathKey("C:/b")];
    // The rail order swapped the projects since the workspace was moved to the top.
    expect(orderProjectGroupMembers(["C:/b", "C:/a", "C:/c"], ["ws", "new"], order)).toEqual([
      { kind: "group", id: "ws" },
      { kind: "project", id: "C:/b" },
      { kind: "project", id: "C:/a" },
      { kind: "project", id: "C:/c" },
      { kind: "group", id: "new" },
    ]);
  });

  it("saves and reloads the interleaved order on the group", async () => {
    saveProjectGroups([{ id: "parent", name: "Parent", collapsed: false }]);
    await saveProjectGroupMemberOrder("parent", [
      { kind: "project", id: "C:/a" },
      { kind: "group", id: "ws" },
    ]);
    const group = loadProjectGroups()[0];
    expect(group.memberOrder).toEqual([pathKey("C:/a"), "group:ws"]);
    expect(orderProjectGroupMembers(["C:/a", "C:/b"], ["ws"], group.memberOrder)).toEqual([
      { kind: "project", id: "C:/a" },
      { kind: "group", id: "ws" },
      { kind: "project", id: "C:/b" },
    ]);
  });
});
