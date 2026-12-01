// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { pathKey } from "../../../shared/lib/paths";
import {
  assignProjectsToNamedGroup,
  changeProjectGroupMembers,
  createProjectGroup,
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
  saveProjectGroupMemberOrder,
  reorderProjectGroups,
  saveProjectGroupAssignments,
  saveProjectGroups,
  setProjectGroupAssignment,
  unlinkProjectGroup,
} from "./projectGroups";

beforeEach(() => localStorage.clear());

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
    const group = assignProjectsToNamedGroup(" Acme ", ["/work/web", "/work/api"]);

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

    expect(assignProjectsToNamedGroup("ACME", ["/work/web"])?.id).toBe("acme");
    expect(loadProjectGroups()).toHaveLength(2);
    expect(loadProjectGroupAssignments()).toEqual({
      [pathKey("/work/web")]: "acme",
    });
  });

  it("does nothing without a name or projects", () => {
    expect(assignProjectsToNamedGroup("  ", ["/work/web"])).toBeNull();
    expect(assignProjectsToNamedGroup("Acme", [])).toBeNull();
    expect(loadProjectGroups()).toEqual([]);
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

  it("changes members in one step and leaves projects moved elsewhere", () => {
    saveProjectGroups([
      { id: "acme", name: "Acme", collapsed: false },
      { id: "other", name: "Other", collapsed: false },
    ]);
    saveProjectGroupAssignments({
      [pathKey("/work/web")]: "acme",
      [pathKey("/work/api")]: "other",
    });
    changeProjectGroupMembers("acme", ["/work/docs"], ["/work/web", "/work/api"]);
    expect(loadProjectGroupAssignments()).toEqual({
      [pathKey("/work/api")]: "other",
      [pathKey("/work/docs")]: "acme",
    });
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
