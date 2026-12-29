// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { computeLockSnapshot } from "../../group-lock/model/lockState";
import {
  importWorkspaceGroup,
  loadProjectGroupAssignments,
  loadProjectGroups,
  removeProjectGroupAssignment,
  saveProjectGroupAssignments,
  saveProjectGroups,
} from "./projectGroups";
import {
  effectiveProjectKinds,
  inheritedGroupKind,
  inheritedProjectKind,
  projectKind,
  readProjectKinds,
  setProjectKind,
} from "./projectKinds";

beforeEach(() => localStorage.clear());

describe("project kinds", () => {
  it("stores and clears a project's own tag", () => {
    setProjectKind("G:/Work/App", "work");
    expect(projectKind("g:/work/app")).toBe("work");
    setProjectKind("G:/Work/App", undefined);
    expect(projectKind("G:/Work/App")).toBeUndefined();
  });

  it("ignores invalid stored values", () => {
    localStorage.setItem(
      "bycoda.projectKinds",
      JSON.stringify({ "g:/a": "other", "g:/b": "work" }),
    );
    expect(projectKind("G:/a")).toBeUndefined();
    expect(projectKind("G:/b")).toBe("work");
    expect(readProjectKinds()).toEqual({ "g:/b": "work" });
    for (const unreadable of ["{ corrupt", "[]"]) {
      localStorage.setItem("bycoda.projectKinds", unreadable);
      expect(readProjectKinds()).toBeUndefined();
      // A tag written now would replace every other project's tag.
      expect(setProjectKind("G:/a", "work")).toBe(false);
      expect(localStorage.getItem("bycoda.projectKinds")).toBe(unreadable);
    }
  });

  it("combines own tags over group tags, keyed for the Host", () => {
    saveProjectGroups([
      { id: "g1", name: "Job", collapsed: false, kind: "work" },
      { id: "g2", name: "Plain", collapsed: false },
    ]);
    saveProjectGroupAssignments({ "g:/a": "g1", "g:/b": "g1", "g:/c": "g2" });
    setProjectKind("G:/B", "personal");
    expect(inheritedProjectKind("G:/a")).toBe("work");
    expect(effectiveProjectKinds()).toEqual({ "g:/a": "work", "g:/b": "personal" });
  });

  const team = { id: "team", name: "Team", collapsed: false, kind: "work" as const };
  const shop = {
    id: "shop",
    name: "Shop",
    collapsed: false,
    workspaceFile: "G:/shop/shop.code-workspace",
    workspaceFolders: ["G:/shop/api"],
  };
  const assignments = { "g:/shop": "team", "g:/shop/api": "shop", "g:/tools": "team" };

  it("applies a group's tag to its projects, its workspaces and their projects", () => {
    saveProjectGroups([team, shop]);
    saveProjectGroupAssignments(assignments);
    expect(inheritedGroupKind("shop")).toBe("work");
    expect(inheritedGroupKind("team")).toBeUndefined();
    expect(effectiveProjectKinds()).toEqual({
      "g:/shop": "work",
      "g:/shop/api": "work",
      "g:/tools": "work",
    });
  });

  it("lets a workspace's own tag win for its projects, and a project's own tag win over both", () => {
    saveProjectGroups([team, { ...shop, kind: "personal" }]);
    saveProjectGroupAssignments(assignments);
    // The root is filed in the group, so the workspace's tag must not replace its accounts.
    expect(effectiveProjectKinds()).toEqual({
      "g:/shop": "work",
      "g:/shop/api": "personal",
      "g:/tools": "work",
    });
    setProjectKind("G:/shop/api", "work");
    expect(effectiveProjectKinds()["g:/shop/api"]).toBe("work");
  });

  it.each([
    ["the same file", "shop", "G:/shop/shop.code-workspace"],
    ["another file in the same folder", "other", "G:/shop/other.code-workspace"],
  ])("keeps filing, tags and locks when %s is imported", (_case, name, file) => {
    const open = { lockedGroupIds: new Set<string>(), lockedProjectKeys: new Set<string>() };
    const locked = () =>
      computeLockSnapshot({
        groups: loadProjectGroups(),
        assignments: loadProjectGroupAssignments(),
        hasPassword: true,
        unlocked: new Set(),
      });
    saveProjectGroups([
      { ...team, lockable: true },
      { ...shop, workspaceFolders: ["G:/shop", "G:/shop/api"] },
      { id: "home", name: "Home", collapsed: false, kind: "personal" },
    ]);
    saveProjectGroupAssignments({ ...assignments, "g:/notes": "home" });
    const kinds = effectiveProjectKinds();
    const keys = locked().lockedProjectKeys;
    expect(kinds).toEqual({
      "g:/shop": "work",
      "g:/shop/api": "work",
      "g:/tools": "work",
      "g:/notes": "personal",
    });
    expect([...keys].sort()).toEqual(["g:/shop", "g:/shop/api", "g:/tools"]);

    const folders = ["G:/shop", "G:/shop/api", "G:/notes", "G:/new"];
    const group = importWorkspaceGroup(name, file, folders, open)!;

    expect(group.id === "shop").toBe(name === "shop");
    expect(loadProjectGroupAssignments()).toEqual({
      ...assignments,
      "g:/notes": "home",
      "g:/new": group.id,
    });
    expect(effectiveProjectKinds()).toEqual({ ...kinds, "g:/new": "work" });
    expect([...locked().lockedProjectKeys].sort()).toEqual([...keys, "g:/new"].sort());
    expect(locked().lockedGroupIds.has("shop")).toBe(true);
  });

  it("keeps the workspace's tag and lock when its root's data is removed", () => {
    saveProjectGroups([{ ...team, lockable: true }, shop]);
    saveProjectGroupAssignments({ "g:/shop": "team", "g:/shop/api": "shop", "g:/tools": "team" });
    removeProjectGroupAssignment("G:/shop");
    removeProjectGroupAssignment("G:/tools");
    expect(loadProjectGroupAssignments()).toEqual({ "g:/shop": "team", "g:/shop/api": "shop" });
    expect(effectiveProjectKinds()).toEqual({ "g:/shop": "work", "g:/shop/api": "work" });
    const { lockedProjectKeys } = computeLockSnapshot({
      groups: loadProjectGroups(),
      assignments: loadProjectGroupAssignments(),
      hasPassword: true,
      unlocked: new Set(),
    });
    expect(lockedProjectKeys.has("g:/shop/api")).toBe(true);
  });

  it("gives an unfiled workspace root no tag when a file in its folder is imported", () => {
    const open = { lockedGroupIds: new Set<string>(), lockedProjectKeys: new Set<string>() };
    for (const file of ["G:/shop/shop.code-workspace", "G:/shop/other.code-workspace"]) {
      saveProjectGroups([{ ...shop, kind: "work" }]);
      saveProjectGroupAssignments({});
      const group = importWorkspaceGroup("shop", file, ["G:/shop"], open)!;
      expect(loadProjectGroups().find(({ id }) => id === group.id)?.workspaceFile).toBe(file);
      expect(loadProjectGroupAssignments()).toEqual({});
      expect(effectiveProjectKinds()).toEqual({});
    }
  });

  it("gives an unfiled workspace root no tag it did not have", () => {
    saveProjectGroups([{ ...shop, kind: "work" }]);
    expect(effectiveProjectKinds()).toEqual({});
  });

  it("keeps the tag of the workspace that lists a project when it is another workspace's root", () => {
    const docs = {
      ...shop,
      id: "docs",
      name: "Docs",
      workspaceFile: "G:/docs/docs.code-workspace",
      kind: "work" as const,
    };
    for (const groups of [
      [docs, shop],
      [shop, docs],
    ]) {
      saveProjectGroups(groups);
      saveProjectGroupAssignments({ "g:/shop": "docs" });
      expect(effectiveProjectKinds()).toEqual({ "g:/shop": "work" });
    }
  });

  it("does not let the group order choose between workspaces that share a root", () => {
    const work = { ...shop, kind: "work" as const };
    const personal = {
      ...shop,
      id: "shop-2",
      workspaceFile: "G:/shop/other.code-workspace",
      kind: "personal" as const,
    };
    for (const groups of [
      [work, personal],
      [personal, work],
    ]) {
      saveProjectGroups(groups);
      saveProjectGroupAssignments({});
      expect(effectiveProjectKinds()).toEqual({});
      saveProjectGroupAssignments({ "g:/shop": "shop-2" });
      expect(effectiveProjectKinds()).toEqual({ "g:/shop": "personal" });
    }
  });

  it("normalizes legacy extended Windows drive keys on read and prefers already-normalized entries", () => {
    localStorage.setItem(
      "bycoda.projectKinds",
      JSON.stringify({
        "//?/g:/only-legacy": "work",
        "//?/g:/both": "work",
        "g:/both": "personal",
        "g:/both-reversed": "personal",
        "//?/g:/both-reversed": "work",
        "remote://PC//?/g:/remote": "work",
      }),
    );
    expect(projectKind("G:/only-legacy")).toBe("work");
    expect(projectKind("\\\\?\\G:\\only-legacy")).toBe("work");
    expect(projectKind("G:/both")).toBe("personal");
    expect(projectKind("G:/both-reversed")).toBe("personal");
    expect(projectKind("remote://PC/g:/remote")).toBe("work");
    expect(readProjectKinds()).toEqual({
      "g:/only-legacy": "work",
      "g:/both": "personal",
      "g:/both-reversed": "personal",
      "remote://PC/g:/remote": "work",
    });
  });
});
