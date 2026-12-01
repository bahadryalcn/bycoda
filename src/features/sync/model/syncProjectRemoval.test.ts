// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  automaticFilingKeys,
  loadProjectGroupAssignments,
  loadProjectGroups,
  rebaseProjectGroupAssignment,
  saveProjectGroups,
  setProjectGroupAssignment,
} from "../../projects/model/projectGroups";
import { loadRecents, rememberProject, replaceProjectPath } from "../../projects/model/recents";
import { applyRemoteGroupRecords, captureLocalGroupChanges, forgetSeenProject } from "./syncGroups";
import { applyPushResult, markPullCompleted, takeOutbox } from "./syncPeerState";
import {
  captureLocalProjectChanges,
  localProjectIdsByPath,
  projectIdForPath,
} from "./syncProjects";
import { purgeProject } from "./syncProjectRemoval";

const HOSTS = ["host-1", "host-2"];
const APP = "/code/app";
const team = { id: "team", name: "Team", collapsed: false, lockable: true, kind: "work" as const };
let rev = 0;

function capture(host: string) {
  captureLocalProjectChanges(host);
  captureLocalGroupChanges(host, localProjectIdsByPath());
}

function sync(host: string) {
  capture(host);
  const sent = takeOutbox(host);
  const applied = sent.map(({ table, id }) => ({ table, id, rev: ++rev }));
  applyPushResult(host, { rev, applied, rejected: [] }, sent);
}

const filings = (host: string) =>
  takeOutbox(host)
    .filter(({ table }) => table === "assignment")
    .map(({ id, value }) => [id, value && (value as { groupId: string }).groupId]);

/** Fails every save of keys that start with `prefix` until the returned function runs. */
function failSaves(prefix: string) {
  const write = Storage.prototype.setItem;
  const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key: string,
    value: string,
  ) {
    if (key.startsWith(prefix)) throw new Error("full");
    write.call(this, key, value);
  });
  return () => setItem.mockRestore();
}

beforeEach(async () => {
  localStorage.clear();
  rev = 0;
  saveProjectGroups([team]);
  await rememberProject(APP);
  setProjectGroupAssignment(APP, "team");
  for (const host of HOSTS) {
    markPullCompleted(host);
    sync(host);
  }
});

describe("purgeProject", () => {
  it.each([
    ["online", true],
    ["offline", false],
  ])(
    "sends no removal, also after the project is opened again with an %s Host",
    async (_case, online) => {
      expect(purgeProject(APP)).toEqual([]);
      expect(loadProjectGroupAssignments()).toEqual({});
      for (const host of online ? HOSTS : []) {
        capture(host);
        expect(filings(host)).toEqual([]);
      }
      await rememberProject(APP);
      for (const host of HOSTS) {
        capture(host);
        expect(filings(host)).toEqual([]);
      }
      // It comes back into its group, so into its lock and tag.
      expect(loadProjectGroupAssignments()).toEqual({ [APP]: "team" });
    },
  );

  it("still sends a move out of the group that the owner makes", () => {
    setProjectGroupAssignment(APP, null);
    for (const host of HOSTS) {
      capture(host);
      expect(filings(host)).toEqual([[projectIdForPath(APP), null]]);
    }
  });

  it("removes nothing when a Host's ids cannot be saved", () => {
    const restore = failSaves("bycoda.sync.seenAssignments");
    expect(() => purgeProject(APP)).toThrow();
    restore();
    expect(loadRecents().map(({ path }) => path)).toEqual([APP]);
    expect(loadProjectGroupAssignments()).toEqual({ [APP]: "team" });
    expect([...automaticFilingKeys(loadProjectGroupAssignments())]).toEqual([]);
  });

  it("makes the kept filing of a synced workspace's root automatic", () => {
    const rootProjectId = projectIdForPath(APP)!;
    const syncedWorkspace = { rootProjectId, includesRoot: true, path: APP };
    saveProjectGroups([team, { id: "shop", name: "Shop", collapsed: false, syncedWorkspace }]);
    purgeProject(APP);
    const assignments = loadProjectGroupAssignments();
    expect(assignments).toEqual({ [APP]: "team" });
    expect([...automaticFilingKeys(assignments)]).toEqual([APP]);
  });
});

it("sends no removal for the old path of a renamed workspace root", () => {
  const shop = { id: "shop", name: "Shop", collapsed: false };
  saveProjectGroups([
    team,
    {
      ...shop,
      workspaceFile: `${APP}/shop.code-workspace`,
      workspaceFolders: [APP, "/code/lib"],
    },
  ]);
  HOSTS.forEach(sync);

  const moved = "/code/store";
  forgetSeenProject(APP);
  rebaseProjectGroupAssignment(APP, moved, projectIdForPath(moved));
  replaceProjectPath(APP, moved);
  for (const host of HOSTS) {
    capture(host);
    expect(filings(host)).toEqual([[projectIdForPath(moved), "team"]]);
  }
  expect(loadProjectGroups()[1]).toMatchObject({
    workspaceFile: `${moved}/shop.code-workspace`,
    workspaceFolders: [moved, "/code/lib"],
  });
});

it("keeps a move the owner makes while an older filing is being read", () => {
  saveProjectGroups([team, { id: "home", name: "Home", collapsed: false }]);
  setProjectGroupAssignment(APP, "home");
  capture("host-1");
  setProjectGroupAssignment(APP, "team");
  const projectId = projectIdForPath(APP)!;
  applyRemoteGroupRecords("host-1", [
    { table: "assignment", id: projectId, rev: 90, value: { projectId, groupId: "home" } },
  ]);
  expect(loadProjectGroupAssignments()).toEqual({ [APP]: "team" });
});
