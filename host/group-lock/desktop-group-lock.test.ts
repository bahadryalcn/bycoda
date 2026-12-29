import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectDirectorySchema } from "../../src/shared/model/host-contracts/projects";
import { DesktopLive, parseDesktopProjectDirectory } from "../desktop/desktopLive";
import { GROUP_GRANT_TTL_MS, GROUP_RELAY_TIMEOUT_MS } from "./desktop-group-lock";
import { createGroupLockService } from "./rpc";

afterEach(() => vi.useRealTimers());

const project = (cwd: string, groupId?: string) => ({
  cwd,
  name: cwd.split("/").pop()!,
  ...(groupId ? { groupId } : {}),
});
const snapshot = {
  version: 1 as const,
  groups: [{ id: "open", name: "Open" }],
  projects: [project("/open", "open"), project("/plain")],
  excludedPaths: ["/secret", "/child-secret"],
  excludedGroupIds: ["locked", "child", "hidden"],
  concealed: {
    locked: [
      {
        id: "locked",
        name: "Locked",
        projects: [project("/secret", "locked")],
      },
      {
        id: "child",
        name: "Child",
        parentId: "locked",
        projects: [project("/child-secret", "child")],
      },
    ],
    hidden: [{ id: "hidden", name: "Hidden" }],
    order: ["locked", "child", "open"],
  },
};

function liveWithSnapshot(now = () => Date.now()) {
  const live = new DesktopLive(now);
  live.beat({
    clientId: "desktop",
    sessions: [],
    projectDirectory: snapshot,
    groupLock: { version: 1, epoch: "e1", replies: [] },
  });
  return live;
}
const ids = (live: DesktopLive, principal?: string) => {
  const directory = live.projectDirectory([], "host", live.groupLock.access(principal));
  return {
    groups: directory.groups.map((group) => group.id),
    projects: directory.projects.map((entry) => entry.cwd),
    locked: directory.lockedGroups?.map((group) => group.id),
    hidden: directory.hiddenGroups?.map((group) => group.id),
  };
};
const context = (principalId: string) => ({ principalId, authorized: async () => true });

describe("a project that several folders were merged into", () => {
  const merged = {
    id: "real",
    cwd: "/real",
    name: "Real",
    explicitlyOpened: true,
    aliasIds: ["link"],
    aliasCwds: ["/link"],
  };
  const locked = (id: string, ...cwds: string[]) => ({
    id,
    name: id,
    projects: cwds.map((cwd) => project(cwd, id)),
  });
  const live = (input: {
    projects?: ReturnType<typeof project>[];
    locked?: ReturnType<typeof locked>[];
    hidden?: string[];
  }) => {
    const { projects = [], locked: rows = [], hidden = [] } = input;
    const result = new DesktopLive(() => 1_000);
    result.beat({
      clientId: "desktop",
      sessions: [],
      projectDirectory: {
        version: 1,
        groups: [],
        projects,
        excludedPaths: [...rows.flatMap((row) => row.projects.map(({ cwd }) => cwd)), ...hidden],
        excludedGroupIds: [...rows.map(({ id }) => id), "hidden"],
        concealed: {
          locked: rows,
          hidden: [{ id: "hidden", name: "Hidden" }],
          order: rows.map(({ id }) => id),
        },
      },
      groupLock: { version: 1, epoch: "e1", replies: [] },
    });
    return result;
  };
  const shown = (desktop: DesktopLive, ...groups: string[]) => {
    for (const id of groups) desktop.groupLock.grantGroup("phone", id);
    const access = desktop.groupLock.access("phone");
    const { projects } = desktop.projectDirectory([merged], "host", access);
    const icons = desktop.projectIcons([merged], "host", access);
    if (!projects.length) expect(icons).toEqual({ monograms: {}, folderIcons: {} });
    return projects.map(({ id }) => id);
  };

  it("needs every locked group its folders are in", () => {
    const groups = [locked("one", "/real"), locked("two", "/link")];
    for (const rows of [groups, groups.toReversed()]) {
      expect(shown(live({ locked: rows }))).toEqual([]);
      expect(shown(live({ locked: rows }), "one")).toEqual([]);
      expect(shown(live({ locked: rows }), "two")).toEqual([]);
      expect(shown(live({ locked: rows }), "one", "two")).toEqual(["real"]);
    }
    const open = { projects: [project("/real")], locked: [locked("two", "/link")] };
    expect(shown(live(open))).toEqual([]);
    expect(shown(live(open), "two")).toEqual(["real"]);
  });

  it("is never shown while one of its folders is hidden, or lies in a protected one", () => {
    const rows = [locked("one", "/real")];
    expect(shown(live({ locked: rows, hidden: ["/link"] }), "one", "hidden")).toEqual([]);
    expect(shown(live({ projects: [project("/real")], hidden: ["/link"] }))).toEqual([]);
    expect(shown(live({ projects: [project("/link")], hidden: ["/real"] }))).toEqual([]);
    // Only opened on this Host: no window lists the link, but its parent folder is hidden.
    const nested = { ...merged, aliasCwds: ["/vault/link"] };
    const desktop = live({ projects: [project("/real")], hidden: ["/vault"] });
    expect(desktop.projectDirectory([nested], "host").projects).toEqual([]);
    expect(shown(live({ projects: [project("/real")] }))).toEqual(["real"]);
  });

  it("tells readers of the desktop's visible list which folders that list cannot show", () => {
    const desktop = live({ projects: [project("/real")], locked: [locked("two", "/link")] });
    desktop.groupLock.grantGroup("phone", "two");
    // A phone's grant opens nothing for agents and voice.
    expect(desktop.protects(["/real", "/link"])).toBe(true);
    expect(desktop.protects(["/real"])).toBe(false);
    expect(new DesktopLive(() => 1_000).protects(["/real"])).toBe(true);
  });
});

/** Polls like the desktop heartbeat until the Host hands over a job, then answers it. */
async function answer(live: DesktopLive, reply: (job: any) => object) {
  let jobs: { id: string }[] = [];
  await vi.waitFor(() => {
    jobs = live.beat({ clientId: "desktop", sessions: [], groupLock: { version: 1, epoch: "e1" } })
      .groupLock.jobs;
    expect(jobs.length).toBeGreaterThan(0);
  });
  live.beat({
    clientId: "desktop",
    sessions: [],
    groupLock: {
      version: 1,
      epoch: "e1",
      replies: jobs.map((job) => ({ id: job.id, ...reply(job) })),
    },
  });
  return jobs;
}

describe("per-device directory", () => {
  it("shows locked groups by name only and hides hidden groups and nested ones", () => {
    const live = liveWithSnapshot();
    expect(ids(live, "phone")).toEqual({
      groups: ["open"],
      projects: ["/open", "/plain"],
      locked: ["locked"],
      hidden: undefined,
    });
    expect(JSON.stringify(live.projectDirectory([], "host"))).not.toContain("secret");
  });

  it("opens a group and its projects for the device that holds the grant only", () => {
    const live = liveWithSnapshot();
    live.groupLock.grantGroup("phone", "locked");
    expect(ids(live, "phone")).toMatchObject({
      // The unlocked group returns to its own place on the rail.
      groups: ["locked", "open"],
      projects: ["/open", "/plain", "/secret"],
      locked: ["child"],
    });
    expect(ids(live, "other").projects).not.toContain("/secret");
    live.groupLock.grantGroup("phone", "child");
    expect(ids(live, "phone").projects).toContain("/child-secret");
  });

  it("lists hidden group names only after the hidden-list grant, without their projects", () => {
    const live = liveWithSnapshot();
    live.groupLock.grantHidden("phone");
    expect(ids(live, "phone").hidden).toEqual(["hidden"]);
    expect(ids(live, "phone").groups).not.toContain("hidden");
    expect(ids(live, "other").hidden).toBeUndefined();
  });

  it("ignores concealed data for a group the desktop no longer excludes", () => {
    const live = new DesktopLive();
    live.beat({
      clientId: "desktop",
      sessions: [],
      projectDirectory: { ...snapshot, excludedGroupIds: [] },
    });
    live.groupLock.grantGroup("phone", "locked");
    expect(ids(live, "phone").projects).not.toContain("/secret");
  });
});

describe("group placement", () => {
  const read = (projectDirectory: object, grants: string[] = []) => {
    const live = new DesktopLive();
    live.beat({
      clientId: "desktop",
      projectDirectory,
      groupLock: { version: 1, epoch: "e1", replies: [] },
    });
    for (const id of grants) live.groupLock.grantGroup("phone", id);
    const directory = live.projectDirectory([], "host", live.groupLock.access("phone"));
    expect(ProjectDirectorySchema.parse(directory)).toEqual(directory);
    return directory;
  };
  const base = {
    version: 1,
    projects: [project("/a", "parent"), project("/b", "parent")],
    excludedPaths: [],
    excludedGroupIds: [],
  };

  it("orders open and locked groups together without a trace of what stays concealed", () => {
    const directory = read({
      ...snapshot,
      excludedGroupIds: [...snapshot.excludedGroupIds, "unlisted"],
      concealed: {
        ...snapshot.concealed,
        order: ["unlisted", "hidden", "locked", "child", "open"],
      },
    });
    expect(directory.groupOrder).toEqual(["locked", "open"]);
    expect(JSON.stringify(directory)).not.toMatch(/child|hidden|unlisted|secret/);
    const unlocked = read(snapshot, ["locked"]);
    expect(unlocked.groupOrder).toEqual(["locked", "child", "open"]);
    expect(unlocked.lockedGroups).toEqual([{ id: "child", name: "Child", parentId: "locked" }]);
  });

  it("nests open and locked groups in a visible parent and clamps the slot to listed projects", () => {
    const directory = read({
      ...base,
      groups: [
        { id: "parent", name: "Parent" },
        { id: "ws", name: "Workspace", parentId: "parent", memberIndex: 1 },
      ],
      excludedGroupIds: ["vault"],
      concealed: {
        locked: [{ id: "vault", name: "Vault", parentId: "parent", memberIndex: 9, projects: [] }],
        hidden: [],
        order: ["parent", "ws", "vault"],
      },
    });
    expect(directory.groups[1]).toMatchObject({ parentId: "parent", memberIndex: 1 });
    expect(directory.lockedGroups).toEqual([
      { id: "vault", name: "Vault", parentId: "parent", memberIndex: 2 },
    ]);
  });

  it("never names a missing parent or one another window excludes", () => {
    const groups = [
      { id: "parent", name: "Parent" },
      { id: "ws", name: "Workspace", parentId: "parent", memberIndex: 2 },
      { id: "orphan", name: "Orphan", parentId: "nobody", memberIndex: 3 },
    ];
    const live = new DesktopLive();
    live.beat({ clientId: "a", projectDirectory: { ...base, groups } });
    live.beat({
      clientId: "b",
      projectDirectory: { ...base, groups: [], projects: [], excludedGroupIds: ["parent"] },
    });
    expect(live.projectDirectory([], "host").groups).toEqual([
      { id: "ws", name: "Workspace" },
      { id: "orphan", name: "Orphan" },
    ]);
  });

  it("flattens cycles and over-deep chains and ignores malformed placement", () => {
    const chain = Array.from({ length: 12 }, (_, index) => ({
      id: `g${index}`,
      name: `G${index}`,
      ...(index ? { parentId: `g${index - 1}` } : {}),
    }));
    const { groups } = read({
      ...base,
      projects: [],
      groups: [
        { id: "self", name: "Self", parentId: "self" },
        { id: "x", name: "X", parentId: "y" },
        { id: "y", name: "Y", parentId: "x" },
        { id: "under", name: "Under", parentId: "x" },
        { id: "bad", name: "Bad", parentId: 4, memberIndex: -1 },
        { id: "long", name: "Long", parentId: "p".repeat(201), memberIndex: 1.5 },
        ...chain,
      ],
    });
    const parents = Object.fromEntries(groups.map((group) => [group.id, group.parentId]));
    for (const id of ["self", "x", "y", "under", "bad", "long", "g0", "g11"])
      expect(parents[id]).toBeUndefined();
    expect(parents.g1).toBe("g0");
    expect(groups.some((group) => group.memberIndex !== undefined)).toBe(false);
  });

  it("drops concealed data whose order is malformed or oversized", () => {
    for (const order of [undefined, [1], ["p".repeat(201)], Array(20_001).fill("x")])
      expect(
        parseDesktopProjectDirectory({ ...snapshot, concealed: { ...snapshot.concealed, order } })
          ?.concealed,
      ).toBeUndefined();
  });
});

describe("grants", () => {
  it("expire after the idle window and announce it", () => {
    vi.useFakeTimers();
    const live = liveWithSnapshot();
    const changed = vi.fn();
    live.groupLock.onChange = changed;
    live.groupLock.grantGroup("phone", "locked");
    expect(live.groupLock.access("phone").groupIds.has("locked")).toBe(true);
    vi.advanceTimersByTime(GROUP_GRANT_TTL_MS + 1_000);
    expect(live.groupLock.access("phone").groupIds.size).toBe(0);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("end for every device when the desktop's lock epoch changes", () => {
    const live = liveWithSnapshot();
    live.groupLock.grantGroup("phone", "locked");
    live.groupLock.grantHidden("phone");
    live.beat({ clientId: "desktop", sessions: [], groupLock: { version: 1, epoch: "e1" } });
    expect(live.groupLock.access("phone").groupIds.size).toBe(1);
    live.beat({ clientId: "desktop", sessions: [], groupLock: { version: 1, epoch: "e2" } });
    expect(live.groupLock.access("phone")).toEqual({ groupIds: new Set(), hiddenList: false });
  });

  it("end when a desktop window is seen for the first time (a restart)", () => {
    const live = liveWithSnapshot();
    live.groupLock.grantGroup("phone", "locked");
    live.beat({ clientId: "restarted", sessions: [], groupLock: { version: 1, epoch: "z" } });
    expect(live.groupLock.access("phone").groupIds.size).toBe(0);
  });

  it("keeps both grant kinds for multiple principals across concurrent same-lifetime windows, a lone 21s gap, and peer-pruned rejoin, but revokes on restart, legacy peer, or lock change", () => {
    let clock = 100_000;
    const live = new DesktopLive(() => clock);
    const LIFE_1 = "11111111-1111-4111-8111-111111111111";
    const LIFE_2 = "22222222-2222-4222-8222-222222222222";
    const grantBothPrincipals = () => {
      live.groupLock.grantGroup("phone-a", "locked");
      live.groupLock.grantHidden("phone-a");
      live.groupLock.grantGroup("phone-b", "locked");
      live.groupLock.grantHidden("phone-b");
    };
    const expectBothActive = () => {
      for (const principal of ["phone-a", "phone-b"]) {
        const access = live.groupLock.access(principal);
        expect(access.groupIds.has("locked")).toBe(true);
        expect(access.hiddenList).toBe(true);
      }
    };
    const expectBothRevoked = () => {
      for (const principal of ["phone-a", "phone-b"]) {
        expect(live.groupLock.access(principal)).toEqual({
          groupIds: new Set(),
          hiddenList: false,
        });
      }
    };

    // First beat establishes app lifetime LIFE_1.
    live.beat({
      clientId: "win-1",
      sessions: [],
      groupLock: { version: 1, lifetimeId: LIFE_1, epoch: `${LIFE_1}:0` },
    });
    grantBothPrincipals();
    expectBothActive();

    // 1. Concurrent same-lifetime window opens with its own clientId: grants remain intact.
    clock += 5_000;
    live.beat({
      clientId: "win-2",
      sessions: [],
      groupLock: { version: 1, lifetimeId: LIFE_1, epoch: `${LIFE_1}:0` },
    });
    expectBothActive();

    // 2. Peer-pruned rejoin: win-2 beats after 21s, pruning win-1; win-1 rejoins with same lifetime+epoch.
    clock += 21_000;
    live.beat({
      clientId: "win-2",
      sessions: [],
      groupLock: { version: 1, lifetimeId: LIFE_1, epoch: `${LIFE_1}:0` },
    });
    expectBothActive();
    clock += 1_000;
    live.beat({
      clientId: "win-1",
      sessions: [],
      groupLock: { version: 1, lifetimeId: LIFE_1, epoch: `${LIFE_1}:0` },
    });
    expectBothActive();

    // 3. Lone window 21-second gap: win-1 returns after >20s alone with unchanged lifetime+epoch.
    clock += 21_000;
    live.beat({
      clientId: "win-1",
      sessions: [],
      groupLock: { version: 1, lifetimeId: LIFE_1, epoch: `${LIFE_1}:0` },
    });
    expectBothActive();

    // 4. Ambiguous legacy client (no lifetimeId) still revokes even alongside a fresh peer.
    clock += 2_000;
    live.beat({
      clientId: "legacy-win",
      sessions: [],
      groupLock: { version: 1, epoch: `${LIFE_1}:0` },
    });
    expectBothRevoked();

    // 5. Real restart (new lifetimeId, even with a fresh peer and same epoch string) revokes all.
    live.beat({
      clientId: "win-1",
      sessions: [],
      groupLock: { version: 1, lifetimeId: LIFE_1, epoch: `${LIFE_1}:0` },
    });
    grantBothPrincipals();
    expectBothActive();
    clock += 2_000;
    live.beat({
      clientId: "win-3",
      sessions: [],
      groupLock: { version: 1, lifetimeId: LIFE_2, epoch: `${LIFE_1}:0` },
    });
    expectBothRevoked();

    // 6. Lock / password change (epoch increment on same lifetime) revokes all.
    live.beat({
      clientId: "win-3",
      sessions: [],
      groupLock: { version: 1, lifetimeId: LIFE_2, epoch: `${LIFE_2}:0` },
    });
    grantBothPrincipals();
    expectBothActive();
    clock += 2_000;
    live.beat({
      clientId: "win-3",
      sessions: [],
      groupLock: { version: 1, lifetimeId: LIFE_2, epoch: `${LIFE_2}:1` },
    });
    expectBothRevoked();
  });

  it("lock drops one group or every group of the calling device only", () => {
    const live = liveWithSnapshot();
    live.groupLock.grantGroup("phone", "locked");
    live.groupLock.grantGroup("phone", "child");
    live.groupLock.grantGroup("other", "locked");
    live.groupLock.revoke("phone", "child");
    expect([...live.groupLock.access("phone").groupIds]).toEqual(["locked"]);
    live.groupLock.revoke("phone");
    expect(live.groupLock.access("phone").groupIds.size).toBe(0);
    expect(live.groupLock.access("other").groupIds.size).toBe(1);
  });
});

describe("remote unlock relay", () => {
  it("is unavailable without a live desktop window", async () => {
    const live = new DesktopLive();
    const service = createGroupLockService({ groupLock: () => live.groupLock });
    expect(live.groupLock.ready()).toBe(false);
    await expect(
      service.unlock({ groupId: "locked", password: "pw" }, context("phone")),
    ).rejects.toMatchObject({ code: "GROUP_LOCK_DESKTOP_UNAVAILABLE" });
  });

  it("grants only on an ok verdict and answers wrong and throttled without a grant", async () => {
    const live = liveWithSnapshot();
    const service = createGroupLockService({ groupLock: () => live.groupLock });
    const verdicts: object[] = [
      { result: "wrong", retryAfterMs: 0 },
      { result: "throttled", retryAfterMs: 30_000 },
      { result: "ok" },
    ];
    const results = [];
    for (const verdict of verdicts) {
      const pending = service.unlock({ groupId: "locked", password: "pw" }, context("phone"));
      await answer(live, () => verdict);
      results.push(await pending);
      if (results.length < 3) expect(live.groupLock.access("phone").groupIds.size).toBe(0);
    }
    expect(results).toEqual([
      { result: "wrong" },
      { result: "throttled", retryAfterMs: 30_000 },
      { result: "ok" },
    ]);
    expect(live.groupLock.access("phone").groupIds.has("locked")).toBe(true);
  });

  it("answers an unknown group exactly like a wrong password", async () => {
    const live = liveWithSnapshot();
    const service = createGroupLockService({ groupLock: () => live.groupLock });
    // The desktop says "wrong" for both; the Host adds nothing that tells them apart.
    const answers = [];
    for (const groupId of ["locked", "no-such-group"]) {
      const pending = service.unlock({ groupId, password: "pw" }, context("phone"));
      await answer(live, () => ({ result: "wrong" }));
      answers.push(await pending);
    }
    expect(answers[0]).toEqual(answers[1]);
  });

  it("hands a password to the desktop once and never keeps it", async () => {
    const live = liveWithSnapshot();
    const service = createGroupLockService({ groupLock: () => live.groupLock });
    const pending = service.authorizeHidden({ password: "s3cret" }, context("phone"));
    const jobs = await answer(live, () => ({ result: "ok" }));
    expect(jobs).toMatchObject([{ kind: "authorizeHidden", password: "s3cret" }]);
    // A later heartbeat is not handed the same password again.
    expect(
      live.beat({ clientId: "desktop", sessions: [], groupLock: { version: 1, epoch: "e1" } })
        .groupLock.jobs,
    ).toEqual([]);
    await expect(pending).resolves.toEqual({ result: "ok" });
    expect(live.groupLock.access("phone").hiddenList).toBe(true);
    // The password lived only in the pending job, which is gone once answered.
    expect((live.groupLock as unknown as { pending: Map<string, unknown> }).pending.size).toBe(0);
  });

  it("fails as unavailable when the desktop never answers", async () => {
    vi.useFakeTimers();
    const live = liveWithSnapshot(() => Date.now());
    const service = createGroupLockService({ groupLock: () => live.groupLock });
    const pending = service.unlock({ groupId: "locked", password: "pw" }, context("phone"));
    const expectation = expect(pending).rejects.toMatchObject({
      code: "GROUP_LOCK_DESKTOP_UNAVAILABLE",
    });
    await vi.advanceTimersByTimeAsync(GROUP_RELAY_TIMEOUT_MS + 1);
    await expectation;
    expect(live.groupLock.access("phone").groupIds.size).toBe(0);
  });

  it("lets only a hidden-list grant hide or show groups, and ends an unlock on hide", async () => {
    const live = liveWithSnapshot();
    const service = createGroupLockService({ groupLock: () => live.groupLock });
    await expect(
      service.setHidden({ groupId: "open", hidden: true }, context("phone")),
    ).rejects.toThrow("hidden groups password");
    live.groupLock.grantHidden("phone");
    live.groupLock.grantGroup("phone", "locked");
    const pending = service.setHidden({ groupId: "locked", hidden: true }, context("phone"));
    await answer(live, (job) => {
      expect(job).toMatchObject({ kind: "setHidden", groupId: "locked", hidden: true });
      return { result: "ok" };
    });
    await expect(pending).resolves.toEqual({ updated: true });
    expect(live.groupLock.access("phone").groupIds.has("locked")).toBe(false);
  });

  it("reports a failed hide as an error, not as success", async () => {
    const live = liveWithSnapshot();
    const service = createGroupLockService({ groupLock: () => live.groupLock });
    live.groupLock.grantHidden("phone");
    const pending = service.setHidden({ groupId: "gone", hidden: false }, context("phone"));
    await answer(live, () => ({ error: "failed" }));
    await expect(pending).rejects.toThrow("could not be updated");
  });

  it("rejects malformed parameters before anything is relayed", async () => {
    const live = liveWithSnapshot();
    const service = createGroupLockService({ groupLock: () => live.groupLock });
    await expect(service.unlock({ groupId: "locked" }, context("phone"))).rejects.toThrow();
    await expect(
      service.unlock({ groupId: "locked", password: "pw", extra: 1 }, context("phone")),
    ).rejects.toThrow();
  });
});

describe("parseDesktopProjectDirectory concealed data", () => {
  it("drops malformed concealed data instead of trusting it", async () => {
    const { parseDesktopProjectDirectory } = await import("../desktop/desktopLive");
    expect(parseDesktopProjectDirectory(snapshot)?.concealed?.locked).toHaveLength(2);
    expect(
      parseDesktopProjectDirectory({ ...snapshot, concealed: { locked: [{ id: 1 }], hidden: [] } })
        ?.concealed,
    ).toBeUndefined();
  });
});
