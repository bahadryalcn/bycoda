import { beforeEach, describe, expect, it } from "vitest";
import { applyRemoteGroupRecords, captureLocalGroupChanges } from "./syncGroups";
import { captureLocalProjectChanges, localProjectIdsByPath } from "./syncProjects";
import { localMachineId } from "./syncMachineId";
import { rememberProject } from "../../projects/model/recents";
import { applyPushResult, markPulled, takeOutbox } from "./syncPeerState";
import { settleRecords } from "./syncSettle";
import { computeLockSnapshot } from "../../group-lock/model/lockState";
import { effectiveProjectKinds } from "../../projects/model/projectKinds";
import {
  fileAutomatically,
  fileImportedProjects,
  importWorkspaceGroup,
  loadProjectGroupAssignments,
  loadProjectGroups,
  projectGroupParentId,
  projectGroupWorkspaceRoot,
  saveProjectGroupAssignments,
  saveProjectGroups,
  setProjectGroupAssignment,
} from "../../projects/model/projectGroups";

function mockLocalStorage() {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
      removeItem: (key: string) => void data.delete(key),
    },
    configurable: true,
  });
}

const MACHINE = "host-1";

describe("syncGroups", () => {
  beforeEach(mockLocalStorage);

  it("publishes a linked workspace by project identity without sending the file path", () => {
    saveProjectGroups([
      {
        id: "wallet",
        name: "wallet",
        collapsed: false,
        workspaceFile: "G:/wallet/wallet.code-workspace",
        workspaceFolders: ["G:/wallet", "G:/wallet/mobile"],
        memberOrder: ["g:/wallet"],
      },
    ]);
    rememberProject("G:/wallet");
    captureLocalProjectChanges(MACHINE);
    const ids = localProjectIdsByPath();
    captureLocalGroupChanges(MACHINE, ids);
    expect(takeOutbox(MACHINE)).toContainEqual(
      expect.objectContaining({
        table: "workspaceLayout",
        id: "wallet",
        value: {
          rootProjectId: ids["g:/wallet"],
          includesRoot: true,
          sourceMachineId: localMachineId(),
        },
      }),
    );
    expect(takeOutbox(MACHINE).find(({ table }) => table === "group")?.value).toMatchObject({
      memberOrder: [ids["g:/wallet"]],
    });
  });

  it("nests a synced workspace and resolves its root when the remote project joins the rail", () => {
    const remoteRoot = "remote://windows/G:/wallet";
    const remoteChild = "remote://windows/G:/wallet/mobile";
    rememberProject(remoteRoot);
    rememberProject(remoteChild);
    captureLocalProjectChanges(MACHINE);
    const ids = localProjectIdsByPath();
    const rootId = Object.entries(ids).find(([path]) => path.endsWith("/wallet"))![1];
    const childId = Object.entries(ids).find(([path]) => path.endsWith("/mobile"))![1];
    const records = [
      { table: "group", id: "team", rev: 1, value: { id: "team", name: "Firisbe" } },
      { table: "group", id: "wallet", rev: 2, value: { id: "wallet", name: "wallet" } },
      {
        table: "workspaceLayout",
        id: "wallet",
        rev: 3,
        value: { rootProjectId: rootId, includesRoot: true },
      },
      { table: "assignment", id: rootId, rev: 4, value: { projectId: rootId, groupId: "team" } },
      {
        table: "assignment",
        id: childId,
        rev: 5,
        value: { projectId: childId, groupId: "wallet" },
      },
    ] as const;
    applyRemoteGroupRecords(MACHINE, records);
    const groups = loadProjectGroups();
    const workspace = groups.find(({ id }) => id === "wallet")!;
    const assignments = loadProjectGroupAssignments();
    expect(projectGroupWorkspaceRoot(workspace)).toBe(remoteRoot);
    expect(projectGroupParentId(workspace, groups, assignments)).toBe("team");
    expect(Object.values(assignments)).toContain("wallet");
    expect(workspace).not.toHaveProperty("workspaceFile");
  });

  it("keeps a second local workspace link from replacing the published layout on each sync", () => {
    saveProjectGroups([
      {
        id: "wallet",
        name: "wallet",
        collapsed: false,
        workspaceFile: "/mac/wallet.code-workspace",
      },
    ]);
    markPulled(MACHINE, [
      {
        table: "workspaceLayout",
        id: "wallet",
        rev: 1,
        value: {
          rootProjectId: "loc:windows:g:/wallet",
          includesRoot: true,
          sourceMachineId: "windows-desktop",
        },
      },
    ]);
    captureLocalProjectChanges(MACHINE);
    captureLocalGroupChanges(MACHINE, localProjectIdsByPath());
    // Its own link goes under an id of its own, so that other computers protect that folder too.
    const layouts = takeOutbox(MACHINE).filter(({ table }) => table === "workspaceLayout");
    expect(layouts).toMatchObject([
      {
        id: `wallet@${localMachineId()}`,
        value: {
          groupId: "wallet",
          rootProjectId: localProjectIdsByPath()["/mac"],
          sourceMachineId: localMachineId(),
        },
      },
    ]);
    expect(projectGroupWorkspaceRoot(loadProjectGroups()[0])).toBe("/mac");
  });

  it("captures each local group as its own op, keyed by the group id", () => {
    saveProjectGroups([{ id: "g1", name: "Work", collapsed: false }]);
    captureLocalGroupChanges(MACHINE);
    const ops = takeOutbox(MACHINE);
    expect(ops).toContainEqual(
      expect.objectContaining({ table: "group", id: "g1", value: { id: "g1", name: "Work" } }),
    );
  });

  it("queues no group deletion while the stored groups cannot be read", () => {
    saveProjectGroups([{ id: "g1", name: "Work", collapsed: false }]);
    markPulled(MACHINE, [{ table: "group", id: "g1", rev: 1, value: { id: "g1", name: "Work" } }]);
    captureLocalGroupChanges(MACHINE);
    takeOutbox(MACHINE);
    localStorage.setItem("bycoda.projectGroups", "{ damaged");
    captureLocalGroupChanges(MACHINE);
    expect(takeOutbox(MACHINE).some((op) => op.table === "group" && op.value === null)).toBe(false);
  });

  it("never sends collapsed and keeps this machine's own collapsed state on apply", () => {
    saveProjectGroups([{ id: "g1", name: "Work", collapsed: true }]);
    captureLocalGroupChanges(MACHINE);
    expect(takeOutbox(MACHINE).find((op) => op.table === "group")?.value).not.toHaveProperty(
      "collapsed",
    );
    applyRemoteGroupRecords(MACHINE, [
      { table: "group", id: "g1", rev: 2, value: { id: "g1", name: "Renamed", collapsed: false } },
      { table: "group", id: "g2", rev: 3, value: { id: "g2", name: "New", collapsed: true } },
    ]);
    expect(loadProjectGroups()).toEqual([
      { id: "g1", name: "Renamed", collapsed: true },
      { id: "g2", name: "New", collapsed: false },
    ]);
  });

  it("carries a group's personal/work tag both ways", () => {
    saveProjectGroups([{ id: "g1", name: "Work", collapsed: false, kind: "work" }]);
    captureLocalGroupChanges(MACHINE);
    expect(takeOutbox(MACHINE).find((op) => op.table === "group")?.value).toEqual({
      id: "g1",
      name: "Work",
      kind: "work",
    });
    applyRemoteGroupRecords(MACHINE, [
      { table: "group", id: "g1", rev: 2, value: { id: "g1", name: "Work", kind: "personal" } },
      { table: "group", id: "g2", rev: 3, value: { id: "g2", name: "New", kind: "work" } },
    ]);
    expect(loadProjectGroups().map((group) => group.kind)).toEqual(["personal", "work"]);
  });

  it("flipping collapsed locally queues nothing", () => {
    saveProjectGroups([{ id: "g1", name: "Work", collapsed: false }]);
    markPulled(MACHINE, [{ table: "group", id: "g1", rev: 1, value: { name: "Work", id: "g1" } }]);
    saveProjectGroups([{ id: "g1", name: "Work", collapsed: true }]);
    captureLocalGroupChanges(MACHINE);
    expect(takeOutbox(MACHINE).some((op) => op.table === "group")).toBe(false);
  });

  it("applying a remote group record adds it locally", () => {
    applyRemoteGroupRecords(MACHINE, [
      { table: "group", id: "g2", rev: 1, value: { id: "g2", name: "Personal", collapsed: false } },
    ]);
    expect(loadProjectGroups()).toEqual([{ id: "g2", name: "Personal", collapsed: false }]);
  });

  it("a tombstoned group record removes it locally", () => {
    saveProjectGroups([{ id: "g1", name: "Work", collapsed: false }]);
    applyRemoteGroupRecords(MACHINE, [{ table: "group", id: "g1", rev: 2, value: null }]);
    expect(loadProjectGroups()).toEqual([]);
  });

  it("captures and applies assignments by project sync id", () => {
    saveProjectGroups([{ id: "g1", name: "Work", collapsed: false }]);
    saveProjectGroupAssignments({ "/home/me/app": "g1" });
    captureLocalGroupChanges(MACHINE, { "/home/me/app": "proj-1" });
    expect(takeOutbox(MACHINE)).toContainEqual(
      expect.objectContaining({
        table: "assignment",
        id: "proj-1",
        value: { projectId: "proj-1", groupId: "g1" },
      }),
    );
    applyRemoteGroupRecords(MACHINE, [
      { table: "assignment", id: "proj-2", rev: 3, value: { projectId: "proj-2", groupId: "g1" } },
    ]);
    // Applying an assignment keyed by a projectId this machine cannot map
    // to a local path yet is accepted without throwing; nothing local
    // changes until a matching path/project id arrives (Task 7).
    expect(loadProjectGroupAssignments()).toEqual({ "/home/me/app": "g1" });
  });

  it("updating a group in place keeps the local group order", () => {
    saveProjectGroups([
      { id: "g1", name: "Work", collapsed: false },
      { id: "g2", name: "Home", collapsed: false },
    ]);
    applyRemoteGroupRecords(MACHINE, [
      { table: "group", id: "g1", rev: 2, value: { id: "g1", name: "Work 2", collapsed: true } },
    ]);
    expect(loadProjectGroups().map((group) => group.id)).toEqual(["g1", "g2"]);
    expect(loadProjectGroups()[0].name).toBe("Work 2");
  });

  it("a group tombstone removes its assignments from storage", () => {
    saveProjectGroups([{ id: "g1", name: "Work", collapsed: false }]);
    saveProjectGroupAssignments({ "/home/me/app": "g1" });
    applyRemoteGroupRecords(MACHINE, [{ table: "group", id: "g1", rev: 2, value: null }]);
    expect(JSON.parse(localStorage.getItem("bycoda.projectGroupAssignments") ?? "{}")).toEqual({});
  });

  it("never tombstones an assignment this machine has not itself had", () => {
    captureLocalGroupChanges(MACHINE, { "/home/me/app": "proj-1" });
    expect(takeOutbox(MACHINE).some((op) => op.table === "assignment")).toBe(false);
    // Another machine's assignment, known from the host but for a group not present here.
    markPulled(MACHINE, [
      { table: "assignment", id: "proj-1", rev: 4, value: { projectId: "proj-1", groupId: "far" } },
    ]);
    captureLocalGroupChanges(MACHINE, { "/home/me/app": "proj-1" });
    expect(takeOutbox(MACHINE).some((op) => op.table === "assignment")).toBe(false);
  });

  it("tombstones an assignment that was assigned here, is known to the host, and was removed here", () => {
    saveProjectGroups([{ id: "g1", name: "Work", collapsed: false }]);
    saveProjectGroupAssignments({ "/home/me/app": "g1" });
    const ids = { "/home/me/app": "proj-1" };
    captureLocalGroupChanges(MACHINE, ids);
    const sent = takeOutbox(MACHINE);
    applyPushResult(
      MACHINE,
      { rev: 2, applied: sent.map((op) => ({ table: op.table, id: op.id, rev: 2 })), rejected: [] },
      sent,
    );
    saveProjectGroupAssignments({});
    captureLocalGroupChanges(MACHINE, ids);
    expect(takeOutbox(MACHINE).find((op) => op.table === "assignment")).toMatchObject({
      id: "proj-1",
      baseRev: 2,
      value: null,
    });
    // Not sent yet: the Host's old filing must not come back.
    captureLocalGroupChanges(MACHINE, ids);
    expect(loadProjectGroupAssignments()).toEqual({});
    expect(takeOutbox(MACHINE).find((op) => op.table === "assignment")?.value).toBeNull();
  });

  it("adopts a host assignment that arrived before this machine had the folder", () => {
    saveProjectGroups([{ id: "g1", name: "Work", collapsed: false }]);
    markPulled(MACHINE, [
      { table: "assignment", id: "proj-1", rev: 2, value: { projectId: "proj-1", groupId: "g1" } },
    ]);
    captureLocalGroupChanges(MACHINE, { "/home/me/app": "proj-1" });
    expect(loadProjectGroupAssignments()).toEqual({ "/home/me/app": "g1" });
    expect(takeOutbox(MACHINE).some((op) => op.table === "assignment")).toBe(false);
  });

  describe("automatic filings", () => {
    const app = "/home/me/app";
    const ids = { [app]: "proj-1" };
    const open = { lockedGroupIds: new Set<string>(), lockedProjectKeys: new Set<string>() };
    const filing = (groupId: string, rev = 2) => ({
      table: "assignment" as const,
      id: "proj-1",
      rev,
      value: { projectId: "proj-1", groupId },
    });
    const queued = () => takeOutbox(MACHINE).filter((op) => op.table === "assignment");
    const groups = [
      { id: "secret", name: "Secret", collapsed: false, lockable: true, kind: "work" as const },
      { id: "home", name: "Home", collapsed: false, kind: "personal" as const },
    ];
    beforeEach(() => void saveProjectGroups(groups));

    const automatic: [string, () => unknown][] = [
      [
        "workspace import",
        () => importWorkspaceGroup("shop", "/home/me/shop.code-workspace", [app], open),
      ],
      ["session import", () => fileImportedProjects("Home", [app], open.lockedGroupIds)],
      ["linked sync", () => fileAutomatically("home", [app])],
    ];
    it.each(automatic)(
      "%s keeps a filing read before the folder was known, and later moves still sync",
      (_case, file) => {
        applyRemoteGroupRecords(MACHINE, [filing("secret")]);
        markPulled(MACHINE, [filing("secret")]);
        file();
        expect(loadProjectGroupAssignments()[app]).not.toBe("secret");

        captureLocalGroupChanges(MACHINE, ids);
        expect(loadProjectGroupAssignments()[app]).toBe("secret");
        expect(queued()).toEqual([]);
        expect(effectiveProjectKinds()[app]).toBe("work");
        const { lockedProjectKeys } = computeLockSnapshot({
          groups: loadProjectGroups(),
          assignments: loadProjectGroupAssignments(),
          hasPassword: true,
          unlocked: new Set(),
        });
        expect(lockedProjectKeys.has(app)).toBe(true);

        setProjectGroupAssignment(app, "home");
        captureLocalGroupChanges(MACHINE, ids);
        expect(queued()).toMatchObject([{ baseRev: 2, value: { groupId: "home" } }]);
      },
    );

    it("sends the owner's filing, also when the owner picks the group an import used", () => {
      markPulled(MACHINE, [filing("secret")]);
      fileAutomatically("home", [app]);
      setProjectGroupAssignment(app, "home");
      captureLocalGroupChanges(MACHINE, ids);
      expect(loadProjectGroupAssignments()[app]).toBe("home");
      expect(queued()).toMatchObject([{ baseRev: 2, value: { groupId: "home" } }]);
    });

    it("sends an automatic filing when the Host has none, or has deleted its group", () => {
      fileAutomatically("home", [app]);
      captureLocalGroupChanges(MACHINE, ids);
      expect(queued()).toMatchObject([{ baseRev: 0, value: { groupId: "home" } }]);

      mockLocalStorage();
      saveProjectGroups(groups);
      markPulled(MACHINE, [filing("gone"), { table: "group", id: "gone", rev: 3, value: null }]);
      fileAutomatically("home", [app]);
      captureLocalGroupChanges(MACHINE, ids);
      expect(queued()).toMatchObject([{ baseRev: 2, value: { groupId: "home" } }]);
    });

    it("waits for a group that does not exist here", () => {
      markPulled(MACHINE, [filing("far")]);
      fileAutomatically("home", [app]);
      captureLocalGroupChanges(MACHINE, ids);
      captureLocalGroupChanges(MACHINE, ids);
      expect(loadProjectGroupAssignments()[app]).toBe("home");
      expect(queued()).toEqual([]);

      applyRemoteGroupRecords(MACHINE, [
        { table: "group", id: "far", rev: 3, value: { id: "far", name: "Far", collapsed: false } },
      ]);
      captureLocalGroupChanges(MACHINE, ids);
      expect(loadProjectGroupAssignments()[app]).toBe("far");
      expect(queued()).toEqual([]);
    });

    it("keeps the owner's filing here when another computer's group is missing, and sends their next move", () => {
      rememberProject(app);
      captureLocalProjectChanges(MACHINE);
      const projectIds = localProjectIdsByPath();
      const projectId = projectIds[app];
      const remote = { ...filing("far"), id: projectId, value: { projectId, groupId: "far" } };
      setProjectGroupAssignment(app, "secret");
      applyRemoteGroupRecords(MACHINE, [remote]);
      markPulled(MACHINE, [remote]);
      captureLocalGroupChanges(MACHINE, projectIds);
      expect(loadProjectGroupAssignments()[app]).toBe("secret");
      expect(queued()).toEqual([]);

      setProjectGroupAssignment(app, "home");
      captureLocalGroupChanges(MACHINE, projectIds);
      expect(queued()).toMatchObject([{ baseRev: 2, value: { groupId: "home" } }]);
    });

    it("takes the Host's filing after a conflict, even if applying it failed the first time", () => {
      fileAutomatically("home", [app]);
      captureLocalGroupChanges(MACHINE, ids);
      const current = filing("secret", 5);
      const refused = settleRecords(MACHINE, [current], queued());
      expect(refused).toMatchObject({ write: [current], lost: false });
      // Writing the record failed, so nothing was marked: the change is refused and joined again.
      expect(queued()).toMatchObject([{ baseRev: 0, value: { groupId: "home" } }]);
      const { rebased } = settleRecords(MACHINE, [current], queued());
      markPulled(MACHINE, [current], undefined, rebased);
      captureLocalGroupChanges(MACHINE, ids);
      expect(loadProjectGroupAssignments()[app]).toBe("secret");
      expect(queued()).toEqual([]);
    });

    it("drops a waiting automatic filing once the Host's is known", () => {
      fileAutomatically("home", [app]);
      captureLocalGroupChanges(MACHINE, ids);
      markPulled(MACHINE, [filing("secret", 5)]);
      captureLocalGroupChanges(MACHINE, ids);
      expect(loadProjectGroupAssignments()[app]).toBe("secret");
      expect(queued()).toMatchObject([{ baseRev: 0, value: { groupId: "secret" } }]);
    });

    it("sends the owner's waiting removal before an automatic filing", () => {
      markPulled(MACHINE, [filing("secret")]);
      captureLocalGroupChanges(MACHINE, ids);
      setProjectGroupAssignment(app, null);
      captureLocalGroupChanges(MACHINE, ids);
      fileAutomatically("home", [app]);
      captureLocalGroupChanges(MACHINE, ids);
      expect(queued()).toMatchObject([{ baseRev: 2, value: null }]);
      applyPushResult(
        MACHINE,
        { rev: 6, applied: [{ table: "assignment", id: "proj-1", rev: 6 }], rejected: [] },
        queued(),
      );
      captureLocalGroupChanges(MACHINE, ids);
      expect(queued()).toMatchObject([{ baseRev: 6, value: { groupId: "home" } }]);
    });
  });

  it("does not push a group order before the first pull", () => {
    saveProjectGroups([{ id: "g1", name: "A", collapsed: false }]);
    captureLocalGroupChanges(MACHINE);
    expect(takeOutbox(MACHINE).some((op) => op.table === "groupOrder")).toBe(false);
  });

  it("applies an assignment record when the project id resolves to a local path", () => {
    rememberProject("/home/me/code/app");
    captureLocalProjectChanges(MACHINE);
    const [pathKeyValue, projectId] = Object.entries(localProjectIdsByPath())[0];
    saveProjectGroups([{ id: "g1", name: "Work", collapsed: false }]);
    applyRemoteGroupRecords(MACHINE, [
      { table: "assignment", id: projectId, rev: 4, value: { projectId, groupId: "g1" } },
    ]);
    expect(loadProjectGroupAssignments()).toEqual({ [pathKeyValue]: "g1" });
  });

  it("tombstones a group that was seen locally, known to the host, then deleted", () => {
    saveProjectGroups([{ id: "g1", name: "Work", collapsed: false }]);
    captureLocalGroupChanges(MACHINE);
    markPulled(MACHINE, [
      { table: "group", id: "g1", rev: 1, value: { id: "g1", name: "Work", collapsed: false } },
    ]);
    takeOutbox(MACHINE);
    saveProjectGroups([]);
    captureLocalGroupChanges(MACHINE);
    expect(takeOutbox(MACHINE)).toContainEqual(
      expect.objectContaining({ table: "group", id: "g1", value: null }),
    );
  });

  it("does not tombstone a host-known group this machine never had locally", () => {
    markPulled(MACHINE, [
      { table: "group", id: "g9", rev: 1, value: { id: "g9", name: "Far", collapsed: false } },
    ]);
    captureLocalGroupChanges(MACHINE);
    expect(takeOutbox(MACHINE).some((op) => op.table === "group" && op.id === "g9")).toBe(false);
  });

  it("strips machine-local workspace fields on capture", () => {
    saveProjectGroups([
      {
        id: "g1",
        name: "Work",
        collapsed: false,
        workspaceFile: "/a/x.code-workspace",
        workspaceFolders: ["/a"],
      },
    ]);
    captureLocalGroupChanges(MACHINE);
    const op = takeOutbox(MACHINE).find((o) => o.table === "group");
    expect(op?.value).not.toHaveProperty("workspaceFile");
    expect(op?.value).not.toHaveProperty("workspaceFolders");
  });

  it("keeps local workspace fields on apply and omits them for new groups", () => {
    saveProjectGroups([
      {
        id: "g1",
        name: "Work",
        collapsed: false,
        workspaceFile: "/a/x.code-workspace",
        workspaceFolders: ["/a"],
      },
    ]);
    applyRemoteGroupRecords(MACHINE, [
      {
        table: "group",
        id: "g1",
        rev: 2,
        value: {
          id: "g1",
          name: "Work 2",
          collapsed: false,
          workspaceFile: "/b/y.code-workspace",
          workspaceFolders: ["/b"],
        },
      },
      {
        table: "group",
        id: "g2",
        rev: 1,
        value: {
          id: "g2",
          name: "New",
          collapsed: false,
          workspaceFile: "/b/z.code-workspace",
          workspaceFolders: ["/b"],
        },
      },
    ]);
    const groups = loadProjectGroups();
    expect(groups[0]).toMatchObject({
      name: "Work 2",
      workspaceFile: "/a/x.code-workspace",
      workspaceFolders: ["/a"],
    });
    expect(groups[1]).not.toHaveProperty("workspaceFile");
  });

  it("captures group order as one groupOrder op and reaches a fixed point", () => {
    saveProjectGroups([
      { id: "g1", name: "A", collapsed: false },
      { id: "g2", name: "B", collapsed: false },
    ]);
    markPulled(MACHINE, []);
    captureLocalGroupChanges(MACHINE);
    const op = takeOutbox(MACHINE).find((o) => o.table === "groupOrder");
    expect(op).toMatchObject({ id: "groups", value: { order: ["g1", "g2"] } });
    const sent = takeOutbox(MACHINE);
    applyPushResult(
      MACHINE,
      {
        rev: sent.length,
        applied: sent.map((o, i) => ({ table: o.table, id: o.id, rev: i + 1 })),
        rejected: [],
      },
      sent,
    );
    captureLocalGroupChanges(MACHINE);
    expect(takeOutbox(MACHINE)).toEqual([]);
  });

  it("two machines converge on the order without echoing", () => {
    saveProjectGroups([
      { id: "g1", name: "A", collapsed: false },
      { id: "g2", name: "B", collapsed: false },
    ]);
    const remote = {
      table: "groupOrder" as const,
      id: "groups",
      rev: 3,
      value: { order: ["g2", "g3", "g1"] },
    };
    applyRemoteGroupRecords(MACHINE, [
      { table: "group", id: "g3", rev: 3, value: { id: "g3", name: "C", collapsed: false } },
      remote,
    ]);
    expect(loadProjectGroups().map((g) => g.id)).toEqual(["g2", "g3", "g1"]);
    markPulled(MACHINE, [
      remote,
      { table: "group", id: "g3", rev: 3, value: { id: "g3", name: "C", collapsed: false } },
      { table: "group", id: "g1", rev: 1, value: { id: "g1", name: "A", collapsed: false } },
      { table: "group", id: "g2", rev: 1, value: { id: "g2", name: "B", collapsed: false } },
    ]);
    captureLocalGroupChanges(MACHINE);
    expect(takeOutbox(MACHINE).some((o) => o.table === "groupOrder")).toBe(false);
  });

  it("a local reorder keeps foreign ids at their host positions", () => {
    saveProjectGroups([
      { id: "g2", name: "B", collapsed: false },
      { id: "g1", name: "A", collapsed: false },
    ]);
    markPulled(MACHINE, [
      { table: "groupOrder", id: "groups", rev: 1, value: { order: ["g1", "gx", "g2"] } },
    ]);
    captureLocalGroupChanges(MACHINE);
    expect(takeOutbox(MACHINE).find((o) => o.table === "groupOrder")?.value).toEqual({
      order: ["g2", "gx", "g1"],
    });
  });

  it("remote order skips unknown ids and keeps local-only groups after", () => {
    saveProjectGroups([
      { id: "g1", name: "A", collapsed: false },
      { id: "g2", name: "B", collapsed: false },
      { id: "g4", name: "D", collapsed: false },
    ]);
    applyRemoteGroupRecords(MACHINE, [
      { table: "groupOrder", id: "groups", rev: 2, value: { order: ["g2", "zz", "g1"] } },
    ]);
    expect(loadProjectGroups().map((g) => g.id)).toEqual(["g2", "g1", "g4"]);
  });
});
