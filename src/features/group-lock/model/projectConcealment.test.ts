// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { pathKey } from "../../../shared/lib/paths";

const GROUPS = "bycoda.projectGroups";
const ASSIGNMENTS = "bycoda.projectGroupAssignments";

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("crypto", webcrypto);
  localStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

/** The two readers of one computer's privacy state, on the storage as it is now. */
async function read() {
  const lock = await import("./groupLock");
  const { projectsConcealed } = await import("./projectConcealment");
  const { buildMobileProjectDirectory } =
    await import("../../projects/model/mobileProjectDirectory");
  const recents = await import("../../projects/model/recents");
  return { lock, projectsConcealed, report: () => buildMobileProjectDirectory(), recents };
}
const group = (extra = {}) =>
  localStorage.setItem(
    GROUPS,
    JSON.stringify([{ id: "g", name: "Client", collapsed: false, ...extra }]),
  );
const file = (path: string) =>
  localStorage.setItem(ASSIGNMENTS, JSON.stringify({ [pathKey(path)]: "g" }));

it("does not count an archived project as concealed, and tells the Host it is only archived", async () => {
  const { projectsConcealed, report, recents } = await read();
  recents.rememberProject("/open");
  recents.rememberProject("/old");
  recents.archiveProject("/old");
  expect(projectsConcealed()).toBe(false);
  expect(report()).toMatchObject({
    excludedPaths: [pathKey("/old")],
    archivedPaths: [pathKey("/old")],
  });
});

it("counts a hidden project, also after it was archived, and never reports it as only archived", async () => {
  group();
  file("/secret");
  const { lock, projectsConcealed, report, recents } = await read();
  recents.rememberProject("/secret");
  expect(projectsConcealed()).toBe(false);
  await lock.hideGroup("g");
  expect(projectsConcealed()).toBe(true);
  expect(report().archivedPaths).toEqual([]);
  recents.archiveProject("/secret");
  expect(projectsConcealed()).toBe(true);
  expect(report()).toMatchObject({ excludedPaths: [pathKey("/secret")], archivedPaths: [] });
});

it("counts a project in a password-locked group until the group is opened", async () => {
  group({ lockable: true });
  file("/secret");
  const { lock, projectsConcealed } = await read();
  await lock.setLockPassword("correct-password");
  lock.lockAllGroups();
  expect(projectsConcealed()).toBe(true);
  await lock.unlockGroup("g", "correct-password");
  expect(projectsConcealed()).toBe(false);
});

it.each([
  ["the lock settings", "bycoda.groupLock", "{"],
  ["the hidden groups", "bycoda.groupLock.hiddenGroups.v1", "{}"],
  ["the groups", GROUPS, "{"],
  ["one group", GROUPS, JSON.stringify([{ id: "g" }])],
  ["the group members", ASSIGNMENTS, "[]"],
])("counts projects as concealed when %s cannot be read", async (_what, key, value) => {
  group();
  file("/secret");
  localStorage.setItem(key, value);
  const { projectsConcealed, report } = await read();
  expect(projectsConcealed()).toBe(true);
  // The Host reads a missing field as hidden.
  expect(report().archivedPaths).toBeUndefined();
});
