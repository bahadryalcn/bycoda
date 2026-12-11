// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { projectKey } from "../../../shared/lib/paths";
import {
  saveTabGroupLabel,
  saveAutoTabGroupLabel,
  saveTabGroupCustomColor,
  saveTabGroupColor,
  TAB_GROUP_COLORS,
} from "../../workspace/model/tabGroups";
import { projectMascot } from "./projectMascots";
import { cycleProjectMonogramVariant, resolveProjectMonogram } from "./projectMonogram";
import { buildMobileProjectDirectory, projectMobileDirectory } from "./mobileProjectDirectory";
import { archiveProject, rememberProject, saveProjectRailOrder } from "./recents";
import { saveSessionFolders } from "../../sessions/model/sessionFolders";
import { saveSessionOrder } from "../../sessions/model/sessionOrder";
beforeEach(() => localStorage.clear());

describe("mobile desktop projection", () => {
  it("exports saved colors and solid monograms and follows Change variants without changing identity", () => {
    const cwd = "G:/Projects/bycoda";
    const key = projectKey(cwd);
    const input = {
      paths: [cwd],
      groups: [],
      assignments: {},
      lock: { lockedGroupIds: new Set<string>(), lockedProjectKeys: new Set<string>() },
    };
    saveTabGroupCustomColor(key, "#aabbcc");
    const initial = projectMobileDirectory(input).projects[0];
    expect(initial).toMatchObject({
      cwd,
      appearance: {
        color: "#aabbcc",
        monogram: { code: "BY" },
      },
    });
    expect(initial.appearance?.icon).toBeUndefined();
    saveTabGroupCustomColor(key, null);
    const autoFill = projectMobileDirectory(input).projects[0].appearance?.monogram?.fill;
    cycleProjectMonogramVariant("bycoda");
    const cycled = projectMobileDirectory(input).projects[0].appearance?.monogram;
    expect(cycled?.shapePath).toBe(initial.appearance?.monogram?.shapePath);
    expect(cycled?.fill).not.toBe(autoFill);
    saveTabGroupCustomColor(key, null);
    saveTabGroupColor(key, 2);
    expect(projectMobileDirectory(input).projects[0].appearance?.color).toBe(TAB_GROUP_COLORS[2]);
    saveTabGroupColor(key, null);
    expect(projectMobileDirectory(input).projects[0].appearance?.color).toBe(
      resolveProjectMonogram("bycoda").fill,
    );
  });
  it("does not resurrect forgotten projects from stale group assignments", () => {
    const result = projectMobileDirectory({
      paths: ["/visible"],
      groups: [{ id: "work", name: "Work", collapsed: false }],
      assignments: { "/visible": "work", "/forgotten": "work" },
      lock: { lockedGroupIds: new Set(), lockedProjectKeys: new Set() },
    });
    expect(result.projects.map((project) => project.cwd)).toEqual(["/visible"]);
    expect(result.projects[0]?.groupId).toBe("work");
  });
  it("marks rail pins on ungrouped projects only, as the desktop rail shows them", () => {
    const result = projectMobileDirectory({
      paths: ["/pinned", "/grouped", "/plain"],
      groups: [{ id: "work", name: "Work", collapsed: false }],
      assignments: { "/grouped": "work" },
      lock: { lockedGroupIds: new Set(), lockedProjectKeys: new Set() },
      pinned: ["/pinned", "/grouped"],
    });
    expect(result.projects.map((project) => [project.cwd, project.pinned])).toEqual([
      ["/pinned", true],
      ["/grouped", undefined],
      ["/plain", undefined],
    ]);
  });
  it("exports nested session folders and manual order only for visible projects", () => {
    const folders = [
      { id: "f", name: "Work", sessionIds: ["one"], collapsed: false },
      {
        id: "child",
        name: "Details",
        parentId: "f",
        sessionIds: ["two"],
        collapsed: true,
        ordered: true,
      },
    ];
    saveSessionFolders("/work", folders);
    saveSessionOrder("/work", { loose: ["three", "four"] });
    saveSessionFolders("/private", [
      { id: "secret", name: "Secret", sessionIds: ["private-session"], collapsed: false },
    ]);
    const result = projectMobileDirectory({
      paths: ["/work", "/private"],
      groups: [],
      assignments: {},
      lock: { lockedGroupIds: new Set(), lockedProjectKeys: new Set(["/private"]) },
    });
    expect(result.projects[0]?.sessionLayout).toMatchObject({
      folders,
      order: { loose: ["three", "four"] },
    });
    expect(JSON.stringify(result.projects)).not.toContain("Secret");
    expect(JSON.stringify(result.projects)).not.toContain("private-session");
  });
  it("matches saved desktop rail order and omits archives even when a session remains open", () => {
    rememberProject("/one");
    rememberProject("/two");
    rememberProject("/archived");
    archiveProject("/archived");
    saveProjectRailOrder(["/two", "/one"]);
    const directory = buildMobileProjectDirectory(["/archived"]);
    expect(directory.projects.map((project) => project.cwd)).toEqual(["/two", "/one"]);
    expect(directory.excludedPaths).toContain("/archived");
  });
  describe("nested workspaces", () => {
    const open = { lockedGroupIds: new Set<string>(), lockedProjectKeys: new Set<string>() };
    const workspace = (id: string, extra = {}) => ({
      id,
      name: id,
      collapsed: false,
      workspaceFile: `/${id}/${id}.code-workspace`,
      ...extra,
    });
    const input = {
      paths: ["/a", "/first", "/b", "/second", "/second/pkg"],
      groups: [
        workspace("first"),
        { id: "last", name: "Last", collapsed: false },
        {
          id: "client",
          name: "Client",
          collapsed: false,
          memberOrder: ["group:second", "/a", "group:first", "/b"],
        },
        workspace("second"),
      ],
      assignments: {
        "/a": "client",
        "/b": "client",
        "/first": "client",
        "/second": "client",
        "/second/pkg": "second",
      },
      lock: open,
    };
    const places = (directory: ReturnType<typeof projectMobileDirectory>) =>
      directory.groups.map(({ id, parentId, memberIndex }) => [id, parentId, memberIndex]);

    it("publishes the rail order, the parent and the slot among the parent's projects", () => {
      const result = projectMobileDirectory(input);
      expect(places(result)).toEqual([
        ["last", undefined, undefined],
        ["client", undefined, undefined],
        ["second", "client", 0],
        ["first", "client", 1],
      ]);
      // A workspace's root is its header, so it belongs to the workspace and not to the parent.
      expect(result.projects.map((project) => [project.cwd, project.groupId])).toEqual([
        ["/a", "client"],
        ["/first", "first"],
        ["/b", "client"],
        ["/second", "second"],
        ["/second/pkg", "second"],
      ]);
    });

    it("does not name a hidden or locked parent, not even by a slot", () => {
      const result = projectMobileDirectory({
        ...input,
        lock: { lockedGroupIds: new Set(["client"]), lockedProjectKeys: new Set(["/a", "/b"]) },
        hiddenGroupIds: new Set(["client"]),
      });
      expect(places(result)).toEqual([
        ["first", undefined, undefined],
        ["last", undefined, undefined],
        ["second", undefined, undefined],
      ]);
      expect(JSON.stringify(result.groups)).not.toContain("client");
      // Everything under a hidden group stays out of the concealed order too.
      expect(result.concealed?.order).toEqual(["last"]);
    });

    it("gives the Host one order of open and locked groups, with a locked group's place", () => {
      const result = projectMobileDirectory({
        ...input,
        lock: {
          lockedGroupIds: new Set(["last", "second"]),
          lockedProjectKeys: new Set(["/second", "/second/pkg"]),
        },
        hiddenGroupIds: new Set(["last"]),
      });
      expect(result.groups.map((group) => group.id)).toEqual(["client", "first"]);
      expect(result.concealed?.order).toEqual(["client", "second", "first"]);
      expect(result.concealed?.locked).toMatchObject([
        { id: "second", parentId: "client", memberIndex: 0 },
      ]);
    });

    // A phone with a grant for one group gets exactly that group's `projects`.
    const grantedProjects = (
      groups: ReturnType<typeof workspace>[],
      assignments: Record<string, string>,
      hidden: string[] = [],
    ) => {
      const result = projectMobileDirectory({
        paths: ["/w", "/w/pkg"],
        groups,
        assignments,
        lock: {
          lockedGroupIds: new Set(groups.map(({ id }) => id)),
          lockedProjectKeys: new Set(["/w", "/w/pkg"]),
        },
        hiddenGroupIds: new Set(hidden),
      });
      return Object.fromEntries(
        result.concealed!.locked.map(({ id, projects }) => [id, projects.map(({ cwd }) => cwd)]),
      );
    };

    it("keeps a root another hidden or locked workspace lists out of its own workspace's grant", () => {
      const assignments = { "/w": "p", "/w/pkg": "w" };
      for (const groups of [
        [workspace("p"), workspace("w")],
        [workspace("w"), workspace("p")],
      ]) {
        expect(grantedProjects(groups, assignments, ["p"])).toEqual({ w: ["/w/pkg"] });
        expect(grantedProjects(groups, assignments).w).toEqual(["/w/pkg"]);
      }
    });

    it("keeps a root that a second protected workspace shares out of either grant", () => {
      const shared = workspace("shared", { workspaceFile: "/w/shared.code-workspace" });
      for (const groups of [
        [shared, workspace("w")],
        [workspace("w"), shared],
      ]) {
        expect(grantedProjects(groups, { "/w/pkg": "w" }, ["shared"])).toEqual({ w: ["/w/pkg"] });
        expect(grantedProjects(groups, { "/w/pkg": "w" })).toEqual({ w: ["/w/pkg"], shared: [] });
      }
    });

    it("still grants a nested workspace's root, which is filed in the parent group", () => {
      const parent = { ...workspace("p"), workspaceFile: undefined };
      const result = projectMobileDirectory({
        paths: ["/w"],
        groups: [parent, workspace("w")],
        assignments: { "/w": "p" },
        lock: {
          lockedGroupIds: new Set(["p", "w"]),
          lockedProjectKeys: new Set(["/w"]),
        },
      });
      expect(
        result.concealed!.locked.find(({ id }) => id === "w")!.projects.map(({ cwd }) => cwd),
      ).toEqual(["/w"]);
    });
  });
  it("publishes the monogram the rail draws for open and locked groups", () => {
    const result = projectMobileDirectory({
      paths: [],
      groups: [
        { id: "plain", name: "Plain", collapsed: false },
        { id: "picked", name: "Picked Group", collapsed: false },
      ],
      assignments: {},
      lock: { lockedGroupIds: new Set(["picked"]), lockedProjectKeys: new Set() },
    });
    expect(result.groups[0].appearance?.monogram?.code).toBe("PL");
    expect(result.groups[0].appearance?.icon).toBeUndefined();
    expect(result.concealed?.locked[0].appearance?.monogram?.code).toBe("PG");
  });
  it("exports the chosen session folder color and icon glyph", () => {
    const folder = { sessionIds: ["s"], collapsed: false };
    saveSessionFolders("/work", [
      { ...folder, id: "custom", name: "Custom", customColor: "#aabbcc", icon: "bug" },
      { ...folder, id: "palette", name: "Palette", colorIndex: 2, icon: "bell" },
      { ...folder, id: "plain", name: "Plain" },
    ]);
    const result = projectMobileDirectory({
      paths: ["/work"],
      groups: [],
      assignments: {},
      lock: { lockedGroupIds: new Set(), lockedProjectKeys: new Set() },
    });
    expect(result.projects[0].sessionLayout?.folders.map(({ color }) => color)).toEqual([
      "#aabbcc",
      TAB_GROUP_COLORS[2],
      undefined,
    ]);
    expect(result.projects[0].sessionLayout?.folders.map(({ icon }) => icon?.path)).toEqual([
      projectMascot("custom", "bug").restPath,
      projectMascot("palette", "bell").restPath,
      undefined,
    ]);
  });
  it("exports current rail names and updates them without changing project identity", () => {
    const path = "G:/Projects/upstream";
    const input = {
      paths: [path],
      groups: [],
      assignments: {},
      lock: { lockedGroupIds: new Set<string>(), lockedProjectKeys: new Set<string>() },
    };
    saveAutoTabGroupLabel(projectKey(path), "upstream 2");
    expect(projectMobileDirectory(input).projects[0].name).toBe("upstream 2");
    saveTabGroupLabel(projectKey(path), "bycoda");
    expect(projectMobileDirectory(input).projects[0]).toMatchObject({ cwd: path, name: "bycoda" });
    saveTabGroupLabel(projectKey(path), "");
    expect(projectMobileDirectory(input).projects[0]).toMatchObject({
      cwd: path,
      name: "upstream",
    });
  });
  const groups = [
    { id: "work", name: "Work", collapsed: true },
    { id: "hidden", name: "Hidden client", collapsed: false },
    { id: "locked", name: "Locked client", collapsed: false, lockable: true },
  ];
  const assignments = { "/work": "work", "/hidden": "hidden", "/locked": "locked" };
  it("omits protected names, members and remote paths using the existing lock snapshot", () => {
    const result = projectMobileDirectory({
      groups,
      assignments,
      paths: ["/work", "/hidden", "/locked", "remote://other/private"],
      lock: {
        lockedGroupIds: new Set(["hidden", "locked"]),
        lockedProjectKeys: new Set(["/hidden", "/locked"]),
      },
    });
    expect(result.groups.map((group) => group.id)).toEqual(["work"]);
    expect(result.projects.map((project) => project.cwd)).toEqual(["/work"]);
    expect(result.excludedPaths).toEqual(["/hidden", "/locked"]);
    expect(result.excludedGroupIds).toEqual(["hidden", "locked"]);
  });
  it("honors a temporarily unlocked group without applying another lock policy", () => {
    const result = projectMobileDirectory({
      groups,
      assignments,
      paths: ["/work", "/locked"],
      lock: { lockedGroupIds: new Set(["hidden"]), lockedProjectKeys: new Set(["/hidden"]) },
    });
    expect(result.groups.map((group) => group.id)).toEqual(["work", "locked"]);
    expect(result.projects.find((project) => project.cwd === "/locked")?.groupId).toBe("locked");
  });
  it("publishes locked groups with their projects and hidden groups by name for the local Host only", () => {
    const result = projectMobileDirectory({
      groups,
      assignments,
      paths: ["/work", "/hidden", "/locked"],
      lock: {
        lockedGroupIds: new Set(["hidden", "locked"]),
        lockedProjectKeys: new Set(["/hidden", "/locked"]),
      },
      hiddenGroupIds: new Set(["hidden"]),
    });
    // The visible directory is unchanged: nothing concealed leaks into it.
    expect(result.groups.map((group) => group.id)).toEqual(["work"]);
    expect(result.projects.map((project) => project.cwd)).toEqual(["/work"]);
    expect(result.concealed?.locked.map((group) => group.id)).toEqual(["locked"]);
    expect(result.concealed?.locked[0].projects.map((project) => project.cwd)).toEqual(["/locked"]);
    // Hidden groups are names only: their projects are never published.
    expect(result.concealed?.hidden).toMatchObject([{ id: "hidden", name: "Hidden client" }]);
    expect(JSON.stringify(result.concealed)).not.toContain("/hidden");
  });
  it("publishes nothing concealed when no group is locked", () => {
    const result = projectMobileDirectory({
      groups,
      assignments,
      paths: ["/work"],
      lock: { lockedGroupIds: new Set(), lockedProjectKeys: new Set() },
    });
    expect(result.concealed).toBeUndefined();
  });
});
