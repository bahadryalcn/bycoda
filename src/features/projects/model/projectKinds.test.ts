// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { saveProjectGroupAssignments, saveProjectGroups } from "./projectGroups";
import {
  effectiveProjectKinds,
  inheritedGroupKind,
  inheritedProjectKind,
  projectKind,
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
});
