// @vitest-environment happy-dom
import { createHash } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import {
  createProjectOrganizationControl,
  type ProjectOrganizationSnapshot,
  type ProjectOrganizationStatus,
} from "./projectOrganizationControl";
import { loadProjectGroups, saveProjectGroups, setProjectGroupAssignment } from "./projectGroups";
import { rememberProject, saveProjectRailOrder, loadProjectRailOrder } from "./recents";
import { loadCustomTabGroupLabels } from "../../workspace/model/tabGroups";
import { projectKey, pathKey } from "../../../shared/lib/paths";
import { loadSessionFolders, saveSessionFolders } from "../../sessions/model/sessionFolders";
import { loadSessionOrder } from "../../sessions/model/sessionOrder";
import type { SessionSummary } from "../../sessions/data/sessionStore";
const privacy = vi.hoisted(() => ({
  lockedGroups: new Set<string>(),
  lockedProjects: new Set<string>(),
}));
vi.mock("../../group-lock/model/groupLock", () => ({
  getGroupLockView: () => ({
    groups: loadProjectGroups(),
    lock: { lockedGroupIds: privacy.lockedGroups, lockedProjectKeys: privacy.lockedProjects },
  }),
}));
const summaries = [
  { id: "s1", cwd: "/alpha", title: "First" },
  { id: "s2", cwd: "/alpha", title: "Second" },
  { id: "foreign", cwd: "/private", title: "Private title" },
] as SessionSummary[];
beforeEach(() => {
  localStorage.clear();
  privacy.lockedGroups.clear();
  privacy.lockedProjects.clear();
  rememberProject("/alpha");
  rememberProject("/beta");
});
function fixture() {
  let valid = true;
  let operation = 0;
  let refreshes = 0;
  const arrival = { after: 1, sessions: [] as SessionSummary[] };
  let sessions = summaries;
  const control = createProjectOrganizationControl({
    sessions: async () => sessions,
    // The Host lists a conversation it created before this window has read it.
    refreshSessions: async () => {
      refreshes++;
      if (refreshes >= arrival.after) sessions = [...sessions, ...arrival.sessions.splice(0)];
    },
    renameSession: async (sessionId, title) => {
      sessions = sessions.map((session) =>
        session.id === sessionId ? { ...session, title } : session,
      );
    },
    pinSession: async (sessionId, pinned) => {
      sessions = sessions.map((session) =>
        session.id === sessionId ? { ...session, pinned } : session,
      );
    },
    salt: () => "private-window-salt",
    hash: async (value) => createHash("sha256").update(value).digest("hex"),
  });
  const context = {
    environmentId: "env",
    sourceSessionId: "s1",
    projectCwd: "/alpha",
    workingCwd: "/alpha-worktree",
    valid: () => valid,
  };
  const read = async () =>
    (await control(context, "organization.read", {})) as ProjectOrganizationSnapshot;
  const patch = async (change: Record<string, unknown>) => {
    const preview = await read();
    const result = (await control(context, "organization.patch", {
      expectedRevision: preview.revision,
      operationId: `op-${++operation}`,
      change,
    })) as ProjectOrganizationStatus;
    expect(result.state).toBe("applied");
    return result.snapshot!;
  };
  return {
    control,
    context,
    read,
    patch,
    arrival,
    revoke: () => {
      valid = false;
    },
  };
}

it("edits project, group and session folder appearance through the reviewed organization route", async () => {
  const f = fixture();
  const group = (await f.patch({ kind: "groupCreate", name: "Design" })).groups.find(
    (row) => row.name === "Design",
  )!;
  await f.patch({ kind: "projectGroup", groupId: group.id });
  await f.patch({ kind: "projectTag", tag: "personal" });
  await f.patch({ kind: "projectColor", color: "#5C4EDD" });
  await f.patch({
    kind: "railBackground",
    target: "project",
    part: "header",
    value: { color: "#111111", opacity: 35 },
  });
  await f.patch({ kind: "groupColor", groupId: group.id, color: 3 });
  const { folders } = await f.patch({ kind: "folderCreate", name: "Research", sessionIds: ["s1"] });
  await f.patch({ kind: "folderColor", folderId: folders[0].id, color: "#abcdef" });
  await f.patch({ kind: "folderIcon", folderId: folders[0].id, icon: "weave" });
  await f.patch({
    kind: "folderBackground",
    folderId: folders[0].id,
    value: { color: "#111111", opacity: 27 },
  });
  const snapshot = await f.patch({ kind: "sessionName", sessionId: "s1", name: "Research notes" });
  expect(snapshot.appearance).toMatchObject({
    color: "#5c4edd",
    tag: "personal",
    railBackground: { header: { color: "#111111", opacity: 35 } },
  });
  expect(snapshot.groups).toContainEqual(expect.objectContaining({ id: group.id, color: 3 }));
  expect(snapshot.folders[0].color).toBe("#abcdef");
  expect(snapshot.folders[0]).toMatchObject({
    icon: "weave",
    background: { color: "#111111", opacity: 27 },
  });
  expect(snapshot.sessions).toContainEqual(
    expect.objectContaining({ id: "s1", title: "Research notes" }),
  );
});

it("reads and changes the appearance of one visible conversation without touching its siblings", async () => {
  const f = fixture();
  await f.patch({ kind: "sessionColor", sessionId: "s1", color: "#2288DD" });
  await f.patch({ kind: "sessionTag", sessionId: "s1", tag: "work" });
  const styled = await f.patch({
    kind: "sessionRowBackground",
    sessionId: "s1",
    value: {
      color: "#222255",
      opacity: 25,
    },
  });
  expect(styled.sessions[0].appearance).toMatchObject({
    color: "#2288dd",
    tag: "work",
    railBackground: { color: "#222255", opacity: 25 },
  });
  expect(styled.sessions[1].appearance).toBeUndefined();
  const denied = await f.control(f.context, "organization.patch", {
    expectedRevision: styled.revision,
    operationId: "foreign-session",
    change: { kind: "sessionColor", sessionId: "foreign", color: 2 },
  });
  expect(denied).toMatchObject({ state: "failed" });
  const reset = await f.patch({ kind: "sessionColor", sessionId: "s1", color: null });
  expect(reset.sessions[0].appearance).toMatchObject({ tag: "work" });
  expect(reset.sessions[0].appearance?.color).toBeUndefined();
});

it("refuses an asset source outside the working directory", async () => {
  const f = fixture();
  const { revision } = await f.read();
  for (const [index, path] of [
    "../logo.png",
    "C:/private/logo.png",
    "/private/logo.png",
  ].entries()) {
    const result = await f.control(f.context, "organization.patch", {
      expectedRevision: revision,
      operationId: `escape-${index}`,
      change: { kind: "projectLogo", path },
    });
    expect(result).toMatchObject({ state: "failed" });
  }
  expect((await f.read()).appearance.customLogo).toBe(false);
});
it("binds Room organization writes to the explicit project and current authority", async () => {
  const f = fixture();
  const context = {
    environmentId: "env",
    sourceThreadId: "room",
    projectId: "project-id",
    projectCwd: "/alpha",
    workingCwd: "/alpha",
    valid: () => true,
    authorize: vi.fn(async () => false),
  };
  const snapshot = (await f.control(
    context,
    "organization.read",
    {},
  )) as ProjectOrganizationSnapshot;
  expect(snapshot).toMatchObject({ sourceThreadId: "room", projectId: "project-id" });
  const result = (await f.control(context, "organization.patch", {
    operationId: "room-op",
    expectedRevision: snapshot.revision,
    change: { kind: "projectName", name: "Changed" },
  })) as ProjectOrganizationStatus;
  expect(result.state).toBe("failed");
  expect(context.authorize).toHaveBeenCalledOnce();
  expect(loadCustomTabGroupLabels()[projectKey("/alpha")]).not.toBe("Changed");
  expect(
    await f.control({ ...context, projectId: "other" }, "organization.status", {
      operationId: "room-op",
    }),
  ).toEqual({ state: "unknown" });
});
it("returns current-project canonical metadata and explicitly optimistic revisions without private membership", async () => {
  saveProjectGroups([
    { id: "public", name: "Public", collapsed: false },
    { id: "private", name: "Secret group", collapsed: false },
  ]);
  privacy.lockedGroups.add("private");
  saveSessionFolders("/alpha", [
    { id: "folder", name: "Own folder", sessionIds: ["s1", "foreign"], collapsed: true },
  ]);
  const f = fixture();
  const snapshot = await f.read();
  expect(snapshot.atomic).toBe(false);
  expect(snapshot.workingCwd).toBe("/alpha-worktree");
  expect(snapshot.groups.map((row) => row.id)).toEqual(["public"]);
  expect(snapshot.sessions.map((row) => row.id)).toEqual(["s1", "s2"]);
  expect(snapshot.folders[0].sessionIds).toEqual(["s1"]);
  expect(JSON.stringify(snapshot)).not.toContain("Secret group");
  expect(JSON.stringify(snapshot)).not.toContain("Private title");
});
it("evicts the oldest settled receipts instead of refusing patch 129", async () => {
  const f = fixture();
  for (let index = 0; index < 130; index++)
    await f.patch({ kind: "projectName", name: `P${index}` });
  expect(loadCustomTabGroupLabels()[projectKey("/alpha")]).toBe("P129");
  const recent = await f.control(f.context, "organization.status", { operationId: "op-130" });
  expect((recent as ProjectOrganizationStatus).state).toBe("applied");
  expect(await f.control(f.context, "organization.status", { operationId: "op-1" })).toEqual({
    state: "unknown",
  });
});
it("reuses display labels and group assignment/names while preserving unrelated metadata", async () => {
  saveProjectGroups([{ id: "g", name: "Before", collapsed: true, customColor: "#123456" }]);
  const f = fixture();
  expect((await f.patch({ kind: "projectName", name: "Readable project" })).name).toBe(
    "Readable project",
  );
  expect(loadCustomTabGroupLabels()[projectKey("/alpha")]).toBe("Readable project");
  expect((await f.patch({ kind: "projectGroup", groupId: "g" })).groupId).toBe("g");
  await f.patch({ kind: "groupName", name: "Renamed" });
  expect(loadProjectGroups()[0]).toMatchObject({
    name: "Renamed",
    collapsed: true,
    customColor: "#123456",
  });
  expect((await f.patch({ kind: "projectGroup", groupId: null })).groupId).toBeNull();
});
it("moves project/group order in visible slots while private entries retain their positions", async () => {
  rememberProject("/private");
  saveProjectRailOrder(["/alpha", "/private", "/beta"]);
  privacy.lockedProjects.add(pathKey("/private"));
  const f = fixture();
  await f.patch({ kind: "projectMove", step: "down" });
  expect(loadProjectRailOrder()).toEqual(["/beta", "/private", "/alpha"]);
  saveProjectGroups([
    { id: "a", name: "A", collapsed: false },
    { id: "hidden", name: "Hidden", collapsed: true },
    { id: "c", name: "C", collapsed: false },
  ]);
  privacy.lockedGroups.add("hidden");
  setProjectGroupAssignment("/alpha", "c");
  await f.patch({ kind: "groupMove", step: "up" });
  expect(loadProjectGroups().map((row) => row.id)).toEqual(["c", "hidden", "a"]);
  expect(loadProjectGroups()[1].collapsed).toBe(true);
});
it("creates/renames/moves/orders actual session folders and own conversations without changing other projects", async () => {
  saveSessionFolders("/private", [
    { id: "private-folder", name: "Private", sessionIds: ["foreign"], collapsed: true },
  ]);
  const f = fixture();
  let snapshot = await f.patch({ kind: "folderCreate", name: "Notes", sessionIds: ["s1"] });
  const first = snapshot.folders[0].id;
  snapshot = await f.patch({ kind: "folderCreate", name: "Next", sessionIds: ["s2"] });
  const second = snapshot.folders.find((row) => row.id !== first)!.id;
  await f.patch({ kind: "folderName", folderId: first, name: "Reviewed" });
  await f.patch({ kind: "folderMove", folderId: second, target: { kind: "into", id: first } });
  expect(loadSessionFolders("/alpha").find((row) => row.id === second)?.parentId).toBe(first);
  await f.patch({ kind: "folderMove", folderId: second, target: { kind: "root" } });
  await f.patch({ kind: "folderOrder", folderIds: [first, second] });
  expect(loadSessionFolders("/alpha")[0].id).toBe(first);
  await f.patch({ kind: "sessionMove", sessionId: "s2", folderId: first });
  await f.patch({ kind: "folderSessions", folderId: first, sessionIds: ["s2", "s1"] });
  expect(loadSessionFolders("/alpha")[0].sessionIds).toEqual(["s2", "s1"]);
  await f.patch({ kind: "sessionMove", sessionId: "s2", folderId: null });
  // The parser emits loose before pinned even when the phone saved pinned first.
  await f.patch({ kind: "sessionOrder", list: "pinned", sessionIds: ["s1"] });
  await f.patch({ kind: "sessionOrder", list: "loose", sessionIds: ["s2", "s1"] });
  expect(loadSessionOrder("/alpha").pinned).toEqual(["s1"]);
  expect(loadSessionOrder("/alpha").loose).toEqual(["s2", "s1"]);
  expect(loadSessionFolders("/private")).toEqual([
    { id: "private-folder", name: "Private", sessionIds: ["foreign"], collapsed: true },
  ]);
});
it("rejects stale/private/foreign/cyclic edits before persistence and exact-operation collisions", async () => {
  const f = fixture();
  const snapshot = await f.read();
  localStorage.setItem("bycoda.projectRailPinned", JSON.stringify(["/beta"]));
  expect(
    await f.control(f.context, "organization.patch", {
      expectedRevision: snapshot.revision,
      operationId: "stale",
      change: { kind: "projectName", name: "Stale" },
    }),
  ).toMatchObject({ state: "failed" });
  expect(loadCustomTabGroupLabels()[projectKey("/alpha")]).toBeUndefined();
  const fresh = await f.read();
  expect(
    await f.control(f.context, "organization.patch", {
      expectedRevision: fresh.revision,
      operationId: "foreign",
      change: { kind: "folderCreate", name: "Bad", sessionIds: ["foreign"] },
    }),
  ).toMatchObject({ state: "failed" });
  const input = {
    expectedRevision: fresh.revision,
    operationId: "exact",
    change: { kind: "projectName", name: "One" },
  };
  expect(
    ((await f.control(f.context, "organization.patch", input)) as ProjectOrganizationStatus).state,
  ).toBe("applied");
  await expect(
    f.control(f.context, "organization.patch", {
      ...input,
      change: { kind: "projectName", name: "Two" },
    }),
  ).rejects.toThrow("already used");
  privacy.lockedProjects.add(pathKey("/alpha"));
  await expect(f.read()).rejects.toThrow("private");
  f.revoke();
  expect(
    await f
      .control({ ...f.context, valid: () => true }, "organization.status", {
        operationId: "missing",
      })
      .catch(() => ({ state: "unavailable" })),
  ).toEqual({ state: "unavailable" });
});
it("does not report a swallowed canonical storage failure as success or replay the operation", async () => {
  const f = fixture();
  const snapshot = await f.read();
  const original = localStorage;
  const spy = vi.fn((key: string, value: string) => {
    if (key === "bycoda:tab-group:labels") throw new Error("quota");
    original.setItem(key, value);
  });
  vi.stubGlobal("localStorage", {
    getItem: original.getItem.bind(original),
    setItem: spy,
    removeItem: original.removeItem.bind(original),
  });
  try {
    const input = {
      expectedRevision: snapshot.revision,
      operationId: "failed",
      change: { kind: "projectName", name: "Unavailable" },
    };
    expect(await f.control(f.context, "organization.patch", input)).toMatchObject({
      state: "failed",
    });
    const calls = spy.mock.calls.length;
    expect(await f.control(f.context, "organization.patch", input)).toMatchObject({
      state: "failed",
    });
    expect(spy.mock.calls).toHaveLength(calls);
  } finally {
    vi.unstubAllGlobals();
  }
});
it("reprojects receipt snapshots after another group becomes private and refuses privacy changes during a read", async () => {
  saveProjectGroups([
    { id: "public", name: "Public", collapsed: false },
    { id: "later-private", name: "Later private", collapsed: false },
  ]);
  const f = fixture();
  const preview = await f.read();
  const input = {
    expectedRevision: preview.revision,
    operationId: "privacy-receipt",
    change: { kind: "projectName", name: "Updated" },
  };
  await f.control(f.context, "organization.patch", input);
  privacy.lockedGroups.add("later-private");
  const status = (await f.control(f.context, "organization.status", {
    operationId: "privacy-receipt",
  })) as ProjectOrganizationStatus;
  expect(status.snapshot?.groups.map((row) => row.id)).toEqual(["public"]);
  const reading = createProjectOrganizationControl({
    sessions: async () => summaries,
    salt: () => "salt",
    hash: async () => {
      privacy.lockedGroups.add("public");
      return "a".repeat(64);
    },
  });
  await expect(reading(f.context, "organization.read", {})).rejects.toThrow(
    "changed while reading",
  );
});
it("records refused cyclic moves and serializes exact operation identities before awaited reads", async () => {
  saveSessionFolders("/alpha", [
    { id: "parent", name: "Parent", sessionIds: ["s1"], collapsed: false },
    { id: "child", name: "Child", sessionIds: ["s2"], parentId: "parent", collapsed: false },
  ]);
  const f = fixture();
  const initial = await f.read();
  const cycle = {
    expectedRevision: initial.revision,
    operationId: "cycle",
    change: { kind: "folderMove", folderId: "parent", target: { kind: "into", id: "child" } },
  };
  expect(await f.control(f.context, "organization.patch", cycle)).toMatchObject({
    state: "failed",
  });
  expect(loadSessionFolders("/alpha").find((row) => row.id === "parent")?.parentId).toBeUndefined();
  const preview = await f.read();
  const base = { expectedRevision: preview.revision, operationId: "concurrent" };
  const results = await Promise.allSettled([
    f.control(f.context, "organization.patch", {
      ...base,
      change: { kind: "projectName", name: "One" },
    }),
    f.control(f.context, "organization.patch", {
      ...base,
      change: { kind: "projectName", name: "Two" },
    }),
  ]);
  expect(results.filter((row) => row.status === "fulfilled")).toHaveLength(1);
  expect(results.filter((row) => row.status === "rejected")).toHaveLength(1);
  expect(loadCustomTabGroupLabels()[projectKey("/alpha")]).toBe("One");
});

it("supports projectPin, groupMove by groupId, groupDelete, folderDelete, sessionPin and preserves validation errors", async () => {
  const f = fixture();
  let snapshot = await f.patch({ kind: "projectPin", pinned: true });
  expect(snapshot.pinned).toBe(true);

  const g1 = (await f.patch({ kind: "groupCreate", name: "Backend" })).groups.find(
    (row) => row.name === "Backend",
  )!;
  const g2 = (await f.patch({ kind: "groupCreate", name: "Frontend" })).groups.find(
    (row) => row.name === "Frontend",
  )!;

  // Move a group by explicit groupId even while the current project is ungrouped.
  snapshot = await f.patch({ kind: "groupMove", groupId: g2.id, step: "up" });
  expect(snapshot.groups.map((row) => row.id)).toEqual([g2.id, g1.id]);

  // Assigning a pinned project to a group prunes its pin, and pinning a grouped project is refused with a clear message.
  snapshot = await f.patch({ kind: "projectGroup", groupId: g1.id });
  expect(snapshot.groupId).toBe(g1.id);
  expect(snapshot.pinned).toBe(false);
  const pinGrouped = (await f.control(f.context, "organization.patch", {
    expectedRevision: snapshot.revision,
    operationId: "pin-grouped",
    change: { kind: "projectPin", pinned: true },
  })) as ProjectOrganizationStatus;
  expect(pinGrouped).toEqual({
    state: "failed",
    message: "Only ungrouped projects can be pinned",
  });

  // Delete a visible group; its project becomes ungrouped. Private groups cannot be deleted.
  saveProjectGroups([
    ...loadProjectGroups(),
    { id: "locked-group", name: "Secret", collapsed: false },
  ]);
  privacy.lockedGroups.add("locked-group");
  const beforeDelete = await f.read();
  const deleteLocked = (await f.control(f.context, "organization.patch", {
    expectedRevision: beforeDelete.revision,
    operationId: "delete-locked-group",
    change: { kind: "groupDelete", groupId: "locked-group" },
  })) as ProjectOrganizationStatus;
  expect(deleteLocked).toEqual({
    state: "failed",
    message: "Group is unavailable or private",
  });
  snapshot = await f.patch({ kind: "groupDelete", groupId: g1.id });
  expect(snapshot.groupId).toBeNull();
  expect(snapshot.groups.map((row) => row.id)).toEqual([g2.id]);

  // Create and delete a session folder, and pin/unpin a session.
  snapshot = await f.patch({ kind: "folderCreate", name: "Bugs", sessionIds: ["s1"] });
  const folderId = snapshot.folders[0].id;
  snapshot = await f.patch({ kind: "folderDelete", folderId });
  expect(snapshot.folders).toEqual([]);

  snapshot = await f.patch({ kind: "sessionPin", sessionId: "s1", pinned: true });
  expect(snapshot.sessions.find((row) => row.id === "s1")?.pinned).toBe(true);
  snapshot = await f.patch({ kind: "sessionPin", sessionId: "s1", pinned: false });
  expect(snapshot.sessions.find((row) => row.id === "s1")?.pinned).toBeUndefined();

  // Invalid tag returns a clear validation error without echoing caller input.
  const badTag = (await f.control(f.context, "organization.patch", {
    expectedRevision: snapshot.revision,
    operationId: "bad-tag",
    change: { kind: "sessionTag", sessionId: "s1", tag: "secret-tag" },
  })) as ProjectOrganizationStatus;
  expect(badTag).toEqual({
    state: "failed",
    message: "Use personal, work, or null for tag",
  });
});

it("lists visible unlocked projects in allProjects and excludes locked projects", async () => {
  rememberProject("/private");
  privacy.lockedProjects.add(pathKey("/private"));
  const f = fixture();
  await f.patch({ kind: "projectName", name: "Alpha Label" });
  const snapshot = await f.patch({ kind: "projectPin", pinned: true });
  expect(snapshot.allProjects.map((row) => row.cwd)).toEqual(["/alpha", "/beta"]);
  expect(snapshot.allProjects[0]).toMatchObject({
    cwd: "/alpha",
    name: "Alpha Label",
    customName: "Alpha Label",
    groupId: null,
    pinned: true,
    appearance: expect.objectContaining({ customLogo: false }),
  });
  expect(snapshot.allProjects[1]).toMatchObject({
    cwd: "/beta",
    customName: "",
    groupId: null,
    pinned: false,
  });
  expect(snapshot.allProjects.some((row) => row.cwd === "/private")).toBe(false);
});

it("applies a batch with inline folder styling, session renames, and $ref resolution", async () => {
  const f = fixture();
  const snapshot = await f.patch({
    kind: "batch",
    changes: [
      {
        kind: "folderCreate",
        ref: "parent-f",
        name: "Triage",
        sessionIds: ["s1"],
        color: "#4455AA",
        icon: "weave",
        background: { color: "#112233", opacity: 25 },
      },
      {
        kind: "folderCreate",
        ref: "child-f",
        name: "Sub",
        sessionIds: ["s2"],
        parentId: "$ref:parent-f",
        color: 4,
      },
      { kind: "folderName", folderId: "$ref:parent-f", name: "Triage Ready" },
      {
        kind: "folderMove",
        folderId: "$ref:child-f",
        target: { kind: "beside", id: "$ref:parent-f", place: "before" },
      },
      {
        kind: "folderMove",
        folderId: "$ref:child-f",
        target: { kind: "into", id: "$ref:parent-f" },
      },
      { kind: "folderOrder", folderIds: ["$ref:parent-f", "child-f"] },
      { kind: "sessionName", sessionId: "s1", name: "Auth crash" },
      { kind: "sessionPin", sessionId: "s2", pinned: true },
    ],
  });
  const parent = snapshot.folders.find((row) => row.name === "Triage Ready")!;
  const child = snapshot.folders.find((row) => row.name === "Sub")!;
  expect(parent).toMatchObject({
    sessionIds: ["s1"],
    color: "#4455aa",
    icon: "weave",
    background: { color: "#112233", opacity: 25 },
  });
  expect(child).toMatchObject({
    parentId: parent.id,
    sessionIds: ["s2"],
    color: 4,
  });
  expect(snapshot.folders.map((row) => row.id)).toEqual([parent.id, child.id]);
  expect(snapshot.sessions.find((row) => row.id === "s1")?.title).toBe("Auth crash");
  expect(snapshot.sessions.find((row) => row.id === "s2")?.pinned).toBe(true);
});

it("supports inline groupCreate styling and cross-project targetProjectCwd in a batch while rejecting locked or invalid targets", async () => {
  rememberProject("/gamma");
  rememberProject("/locked");
  privacy.lockedProjects.add(pathKey("/locked"));
  saveProjectRailOrder(["/alpha", "/beta", "/gamma"]);
  const f = fixture();

  const snapshot = await f.patch({
    kind: "batch",
    changes: [
      {
        kind: "groupCreate",
        ref: "work-g",
        name: "Client Work",
        color: "#336699",
        icon: "weave",
        tag: "work",
      },
      { kind: "projectName", targetProjectCwd: "/beta", name: "Beta Renamed" },
      { kind: "projectGroup", targetProjectCwd: "/beta", groupId: "$ref:work-g" },
      { kind: "projectColor", targetProjectCwd: "/beta", color: "#12AB34" },
      { kind: "projectIcon", targetProjectCwd: "/beta", icon: "weave" },
      { kind: "projectTag", targetProjectCwd: "/beta", tag: "personal" },
      {
        kind: "railBackground",
        target: "project",
        targetProjectCwd: "/beta",
        part: "header",
        value: { color: "#223344", opacity: 40 },
      },
      { kind: "projectPin", targetProjectCwd: "/gamma", pinned: true },
      { kind: "projectPin", targetProjectCwd: "/gamma", pinned: false },
      { kind: "projectMove", targetProjectCwd: "/gamma", step: "up" },
    ],
  });

  const createdGroup = snapshot.groups.find((row) => row.name === "Client Work")!;
  expect(createdGroup).toMatchObject({
    color: "#336699",
    icon: "weave",
    tag: "work",
  });
  const beta = snapshot.allProjects.find((row) => row.cwd === "/beta")!;
  expect(beta).toMatchObject({
    name: "Beta Renamed",
    customName: "Beta Renamed",
    groupId: createdGroup.id,
    pinned: false,
    appearance: {
      color: "#12ab34",
      icon: "weave",
      tag: "personal",
      railBackground: { header: { color: "#223344", opacity: 40 } },
    },
  });
  // /gamma moved above /alpha among ungrouped peers (/beta is in work-g).
  expect(loadProjectRailOrder()).toEqual(["/gamma", "/beta", "/alpha"]);
  // Current project (/alpha) remained untouched by /beta edits.
  expect(snapshot.groupId).toBeNull();
  expect(snapshot.customName).toBe("");

  // Reject locked, unknown, and remote targetProjectCwd.
  for (const [index, targetProjectCwd] of [
    "/locked",
    "/unknown",
    "remote://host/project",
  ].entries()) {
    const refused = (await f.control(f.context, "organization.patch", {
      expectedRevision: snapshot.revision,
      operationId: `bad-target-${index}`,
      change: { kind: "projectName", targetProjectCwd, name: "Nope" },
    })) as ProjectOrganizationStatus;
    expect(refused).toEqual({
      state: "failed",
      message: "Project is unavailable or private",
    });
  }

  // Reject empty batch, nested batch, over-limit batch, and unknown $ref.
  for (const [index, change] of [
    { kind: "batch", changes: [] },
    {
      kind: "batch",
      changes: [{ kind: "batch", changes: [{ kind: "projectPin", pinned: true }] }],
    },
    {
      kind: "batch",
      changes: Array.from({ length: 201 }, () => ({ kind: "projectPin", pinned: false })),
    },
    { kind: "batch", changes: [{ kind: "folderName", folderId: "$ref:missing", name: "X" }] },
  ].entries()) {
    const refused = (await f.control(f.context, "organization.patch", {
      expectedRevision: snapshot.revision,
      operationId: `bad-batch-${index}`,
      change,
    })) as ProjectOrganizationStatus;
    expect(refused.state).toBe("failed");
  }
});

it("reads the Host's list again before it refuses a conversation it does not know", async () => {
  const f = fixture();
  const file = async (operationId: string, sessionId: string) =>
    (await f.control(f.context, "organization.patch", {
      expectedRevision: (await f.read()).revision,
      operationId,
      change: { kind: "folderCreate", name: "Audit", sessionIds: [sessionId] },
    })) as ProjectOrganizationStatus;
  // The first refresh joins one that began before the conversation existed.
  f.arrival.after = 2;
  f.arrival.sessions = [{ id: "new", cwd: "/alpha", title: "New" } as SessionSummary];
  // The list changed under the review, so the change is refused as stale and nothing is saved.
  expect(await file("stale", "new")).toMatchObject({
    state: "failed",
    message: "Desktop organization changed; review it again",
  });
  expect(loadSessionFolders("/alpha")).toEqual([]);
  expect((await file("listed", "new")).snapshot?.folders).toEqual([
    expect.objectContaining({ name: "Audit", sessionIds: ["new"] }),
  ]);
  expect(await file("gone", "deleted")).toMatchObject({
    state: "failed",
    message: "Conversation is not in this project",
  });
});
