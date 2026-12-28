import { describe, expect, it } from "vitest";
import {
  computer,
  group,
  link,
  linkHere,
  lockOf,
  PASSWORD,
  protect,
  REAL,
  release,
  RENAMED,
  ROOT,
  shown,
  useWorkspaceDesktops,
} from "./fixtures/workspaceProtection";
import { fakeHost, settles } from "./fixtures/syncDesktops";

describe("protection that comes from another computer", () => {
  useWorkspaceDesktops();

  it("follows a workspace that only another computer nests in the hidden group", async () => {
    const host = fakeHost();
    const w = await computer("W");
    w.groups.saveProjectGroups([group("team"), link(ROOT)]);
    await linkHere(w, ROOT);
    await w.cycle(host);
    const m = await computer("M");
    m.groups.saveProjectGroups([group("team"), link("/mac/wallet")]);
    await linkHere(m, "/mac/wallet");
    m.groups.setProjectGroupAssignment("/mac/wallet", "team");
    await protect(m, "hidden", "team");
    await settles(host, [m, w]);
    for (const d of [m, w]) {
      expect(shown(d)).toEqual([]);
      // The header goes too: it would name the workspace and could not be opened.
      expect(d.lock.getGroupLockView().concealedGroupIds).toEqual(new Set(["team", "wallet"]));
    }
    await release(m, "hidden", "team");
    await settles(host, [m, w]);
    for (const d of [m, w]) expect(shown(d)).toContain("#");
  });

  it("opens with its own header what another computer's locked group keeps closed", async () => {
    const host = fakeHost();
    const w = await computer("W");
    w.groups.saveProjectGroups([group("team"), link(ROOT)]);
    await linkHere(w, ROOT);
    w.groups.setProjectGroupAssignment(ROOT, "team");
    await w.lock.setLockPassword(PASSWORD);
    await protect(w, "locked", "team");
    await w.cycle(host);
    const m = await computer("M");
    m.groups.saveProjectGroups([group("team"), link("/mac/wallet")]);
    await linkHere(m, "/mac/wallet");
    await settles(host, [m]);
    // In this rail the workspace stands beside the group that locks it.
    expect(lockOf(m).lockedGroupIds).toEqual(new Set(["team", "wallet"]));
    expect(await m.lock.unlockGroup("wallet", PASSWORD)).toMatchObject({ ok: true });
    expect(m.lock.getGroupLockView().lock.lockedGroupIds.size).toBe(0);
  });

  it("keeps a lock that a Host has not heard of when the two first meet", async () => {
    const host = fakeHost();
    const w = await computer("W");
    w.groups.saveProjectGroups([link(ROOT)]);
    await linkHere(w, ROOT);
    await settles(host, [w]);
    const m = await computer("M");
    m.groups.saveProjectGroups([link("/mac/wallet")]);
    await linkHere(m, "/mac/wallet");
    await m.lock.setLockPassword(PASSWORD);
    await protect(m, "locked", "wallet");
    await settles(host, [m, w]);
    for (const d of [m, w]) expect(shown(d)).toEqual([]);
    await release(m, "locked", "wallet");
    await settles(host, [m, w]);
    for (const d of [m, w]) expect(shown(d)).toContain("#");
  });

  it("keeps a moved project out of its old group's protection, whatever a copy of it says", async () => {
    const host = fakeHost();
    const w = await computer("W");
    await w.recents.rememberProject(ROOT);
    w.groups.saveProjectGroups([group("team")]);
    w.groups.setProjectGroupAssignment(ROOT, "team");
    await protect(w, "hidden", "team");
    await settles(host, [w]);
    // M opens it under another path and files that row like the announced project.
    const m = await computer("M", REAL);
    await settles(host, [m, w]);
    expect([...shown(w), ...shown(m)]).toEqual([]);
    w.activate();
    w.groups.setProjectGroupAssignment(ROOT, null);
    await settles(host, [w]);

    expect(shown(w)).toEqual([ROOT]);

    // Filed by the owner there, that row protects the folder under both names again.
    m.activate();
    m.groups.setProjectGroupAssignment(`remote://W${REAL}`, "team");
    await settles(host, [m, w]);
    expect([...shown(w), ...shown(m)]).toEqual([]);
  });

  it("lets a path that a project left go to another project", async () => {
    const host = fakeHost();
    const w = await computer("W");
    await w.recents.rememberProject(ROOT);
    w.groups.saveProjectGroups([group("team")]);
    w.groups.setProjectGroupAssignment(ROOT, "team");
    await protect(w, "hidden", "team");
    await settles(host, [w]);
    const { forgetSeenProject } = await import("./syncGroups");
    forgetSeenProject(ROOT);
    w.groups.rebaseProjectGroupAssignment(ROOT, RENAMED, w.projects.projectIdForPath(RENAMED));
    w.recents.replaceProjectPath(ROOT, RENAMED);
    await settles(host, [w]);
    expect(host.value("projectPath", `loc:W:${ROOT}`)).toMatchObject({ archived: true });

    // The Host's last filing of the path meets the new project, until the owner takes it out.
    await w.recents.rememberProject(ROOT);
    await settles(host, [w]);
    w.groups.setProjectGroupAssignment(ROOT, null);
    await settles(host, [w]);
    expect(shown(w)).toEqual([ROOT]);
    expect(host.value("projectPath", `loc:W:${ROOT}`)).toMatchObject({ archived: false });
  });

  it.each(["hidden", "locked"] as const)(
    "leaves the filing of a second root alone while its workspace is %s",
    async (kind) => {
      const host = fakeHost();
      const w = await computer("W");
      w.groups.saveProjectGroups([group("public"), link(ROOT)]);
      await linkHere(w, ROOT);
      await settles(host, [w]);
      const m = await computer("M");
      m.groups.saveProjectGroups([group("public"), link("/mac/wallet")]);
      await linkHere(m, "/mac/wallet");
      m.groups.setProjectGroupAssignment("/mac/wallet", "public");
      await m.lock.setLockPassword(PASSWORD);
      await protect(m, kind, "wallet");
      await settles(host, [m, w]);
      for (const d of [m, w]) expect(shown(d)).toEqual([]);
      expect(host.value("assignment", "loc:M:/mac/wallet")).toMatchObject({ groupId: "public" });

      m.activate();
      m.groups.unlinkProjectGroup("wallet");
      await settles(host, [m, w]);
      await release(m, kind, "wallet");
      await settles(host, [m, w]);
      expect(host.value("assignment", "loc:M:/mac/wallet")).toMatchObject({ groupId: "public" });
      expect(w.assignmentFor("remote://M/mac/wallet")).toBe("public");
    },
  );

  describe("another path to a project that its computer files elsewhere", () => {
    const COPY = `remote://W${REAL}`;

    /** W has the project in the hidden `team`; M opened it under its other path. */
    async function opened() {
      const hosts = [fakeHost(), fakeHost()];
      const w = await computer("W");
      await w.recents.rememberProject(ROOT);
      w.groups.saveProjectGroups([group("team"), group("public"), group("own")]);
      w.groups.setProjectGroupAssignment(ROOT, "team");
      await protect(w, "hidden", "team");
      const m = await computer("M", REAL);
      const x = await computer("X", REAL);
      const all = [w, m, x];
      const round = async () => {
        for (let turn = 0; turn < 4; turn += 1)
          for (const d of all)
            for (const [index, host] of hosts.entries()) {
              d.activate();
              await d.client.runSyncCycle(`host-${index + 1}`, host.request);
            }
      };
      await round();
      for (const d of all) expect(shown(d)).toEqual([]);
      expect(m.assignmentFor(COPY)).toBe("team");
      const move = async (groupId: string | null) => {
        w.activate();
        w.groups.setProjectGroupAssignment(ROOT, groupId);
        await round();
        const pushed = hosts.map((host) => host.pushedOps.length);
        await round();
        expect(hosts.map((host) => host.pushedOps.length)).toEqual(pushed);
      };
      return { hosts, w, m, x, round, move };
    }

    it("moves along with it on every computer and Host", async () => {
      const { hosts, m, x, move } = await opened();
      for (const groupId of ["public", "own", "team", "public", null]) {
        await move(groupId);
        for (const d of [m, x]) {
          expect(d.assignmentFor(COPY)).toBe(groupId ?? undefined);
          expect(shown(d)).toEqual(groupId === "team" ? [] : [COPY]);
        }
        for (const host of hosts)
          expect(host.value("assignment", `loc:W:${REAL}`)).toEqual(
            groupId && { projectId: `loc:W:${REAL}`, groupId },
          );
      }
    });

    it("stays where its owner filed it", async () => {
      const { m, x, round, move } = await opened();
      m.activate();
      m.groups.setProjectGroupAssignment(COPY, "own");
      await round();
      await move("public");
      for (const d of [m, x]) expect(d.assignmentFor(COPY)).toBe("own");
    });

    it("stays where its owner filed it at the same time", async () => {
      const { m, x, move } = await opened();
      x.activate();
      x.groups.setProjectGroupAssignment(COPY, "own");
      await move("public");
      for (const d of [m, x]) expect(d.assignmentFor(COPY)).toBe("own");
    });
  });
});
