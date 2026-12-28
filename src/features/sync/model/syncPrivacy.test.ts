import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pathKey } from "../../../shared/lib/paths";
import {
  fakeHost,
  HOST,
  makeDesktop,
  openTarget,
  refusing,
  settles,
} from "./fixtures/syncDesktops";

type Desktop = Awaited<ReturnType<typeof makeDesktop>>;
type Host = ReturnType<typeof fakeHost>;

/** Nothing goes to a Host, or shows here, while something that protects it is not confirmed. */
describe("sync privacy", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("crypto", {
      getRandomValues: (array: Uint8Array) => array.fill(7),
      subtle: {
        importKey: async () => "key",
        deriveBits: async () => new Uint8Array(32).fill(1),
      },
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const WALLET = "/home/w/wallet";
  const PUBLIC = ["g-public"];

  /** A computer whose hidden, locked and nested groups hold one project each. */
  async function owner(data?: Map<string, string>): Promise<Desktop> {
    const w = await makeDesktop("machine-w", data);
    w.projects.setLocalHostEnvironmentId("W");
    if (data) return w;
    const projects = {
      "/home/w/public": "g-public",
      "/home/w/secret": "g-hidden",
      "/home/w/bank": "g-locked",
      [WALLET]: "g-team",
      [`${WALLET}/mobile`]: "g-wallet",
    };
    for (const path of Object.keys(projects)) {
      await w.recents.rememberProject(path);
      w.appearance.saveTabGroupLabel(pathKey(path), `Label of ${path}`);
      w.projectKinds.setProjectKind(path, "work");
    }
    w.groups.saveProjectGroups([
      {
        id: "g-wallet",
        name: "wallet",
        collapsed: false,
        workspaceFile: `${WALLET}/wallet.code-workspace`,
        workspaceFolders: [WALLET, `${WALLET}/mobile`],
      },
      { id: "g-hidden", name: "Hidden", collapsed: false },
      { id: "g-locked", name: "Locked", collapsed: false },
      { id: "g-team", name: "Team", collapsed: false, memberOrder: ["group:g-wallet"] },
      { id: "g-public", name: "Public", collapsed: false },
    ]);
    w.groups.saveProjectGroupAssignments(projects);
    w.recents.savePinnedProjects(Object.keys(projects));
    await w.lock.setLockPassword("a long test password");
    await w.lock.makeGroupLockable("g-locked");
    await w.lock.hideGroup("g-hidden");
    await w.lock.hideGroup("g-team");
    return w;
  }

  /** What a computer that reads the Host for the first time now shows openly. */
  async function shownElsewhere(host: Host) {
    const m = await makeDesktop("machine-m");
    m.projects.setLocalHostEnvironmentId("M");
    m.remoteProjects.setRemoteOpenTargets([openTarget("W")]);
    await m.cycle(host);
    await m.remoteProjects.autoAddRemoteProjects();
    const { lock } = m.lock.getGroupLockView();
    return {
      groups: m.groups
        .loadProjectGroups()
        .map((group) => group.id)
        .filter((id) => !lock.lockedGroupIds.has(id)),
      projects: [
        ...m.recents
          .loadRecents()
          .filter((item) => !lock.lockedProjectKeys.has(pathKey(item.path)))
          .map((item) => item.path),
        ...m.projects
          .remoteOnlyProjects()
          .filter((item) => !item.groupId || !lock.lockedGroupIds.has(item.groupId))
          .map((item) => item.path),
      ],
    };
  }

  const expectOnlyPublic = async (host: Host, refused: string) => {
    const { groups, projects } = await shownElsewhere(host);
    expect({ refused, groups: groups.filter((id) => !PUBLIC.includes(id)) }).toEqual({
      refused,
      groups: [],
    });
    expect({
      refused,
      projects: projects.filter((path) => path !== "remote://W/home/w/public"),
    }).toEqual({ refused, projects: [] });
  };

  it("shows nothing protected elsewhere, whichever record the Host refuses", async () => {
    const complete = fakeHost();
    const first = await owner();
    await settles(complete, [first]);
    expect(await shownElsewhere(complete)).toEqual({
      groups: PUBLIC,
      projects: ["remote://W/home/w/public"],
    });
    const records = [...new Set(complete.pushedOps.map((op) => `${op.table}:${op.id}`))];
    expect(records.length).toBeGreaterThan(30);
    for (const refused of records) {
      const host = fakeHost();
      const strict = refusing(host, (op) => `${op.table}:${op.id}` === refused);
      const w = await owner();
      await w.cycle(strict);
      await w.cycle(strict);
      await expectOnlyPublic(host, refused);
    }
  }, 60_000);

  it("sends no project before the Host has accepted its group, for computers that show it anyway", async () => {
    const host = fakeHost();
    const w = await owner();
    await w.cycle(refusing(host, (op) => op.table === "group" && op.id === "g-hidden"));
    expect(host.value("hiddenGroup", "g-hidden")).toMatchObject({ hidden: true });
    for (const table of ["assignment", "project", "projectPath", "appearance", "projectKind"])
      expect(host.ids(table).filter((id) => id.includes("secret"))).toEqual([]);
    expect(host.ids("projectPath")).toHaveLength(4);
    expect(w.client.getSyncStatus(HOST)).toMatchObject({ state: "ok", refused: "not now" });
  });

  it("shows nothing protected elsewhere, whichever request the connection fails after", async () => {
    for (let allowed = 0; ; allowed += 1) {
      const host = fakeHost();
      const w = await owner();
      let pushes = 0;
      const failed = await w
        .cycle({
          request: async (method, params) => {
            if (method === "sync.push" && (pushes += 1) > allowed) throw new Error("network");
            return host.request(method, params);
          },
        })
        .then(
          () => false,
          () => true,
        );
      await expectOnlyPublic(host, `push ${allowed + 1}`);
      if (!failed) break;
    }
  }, 60_000);

  it("names no held group or project in any record", async () => {
    const host = fakeHost();
    const strict = refusing(host, (op) => op.table === "hiddenGroup" || op.table === "lock");
    const w = await owner();
    await w.cycle(strict);
    await w.cycle(strict);
    const sent = JSON.stringify(host.pushedOps);
    for (const name of ["secret", "bank", "wallet", "g-hidden", "g-locked", "g-team"])
      expect({ name, sent: sent.includes(name) }).toEqual({ name, sent: false });
    expect(host.ids("projectPath")).toEqual(["loc:W:/home/w/public"]);
    expect(host.value("railLayout", "rail")).toMatchObject({ pinned: ["loc:W:/home/w/public"] });
    // Nothing changed on either side, so nothing is sent again.
    const ops = host.pushedOps.length;
    await w.cycle(strict);
    expect(host.pushedOps).toHaveLength(ops);

    const restarted = await owner(w.data);
    await settles(host, [restarted]);
    expect(host.ids("projectPath")).toHaveLength(5);
    expect(restarted.client.getSyncStatus(HOST).pendingOps).toBe(0);
  });

  it.each([
    ["the project's new filing", "assignment"],
    ["the hiding of its new group", "hiddenGroup"],
  ])("does not unhide a project's old group while the Host refuses %s", async (_case, table) => {
    const host = fakeHost();
    const w = await owner();
    await settles(host, [w]);
    w.groups.saveProjectGroups([
      ...w.groups.loadProjectGroups(),
      { id: "g-new", name: "New", collapsed: false },
    ]);
    await w.lock.hideGroup("g-new");
    w.groups.setProjectGroupAssignment("/home/w/secret", "g-new");
    await w.lock.authorizeHiddenGroups("a long test password");
    expect(await w.lock.restoreHiddenGroup("g-hidden")).toBe(true);
    let refuse = true;
    const strict = refusing(host, (op) => refuse && op.table === table && op.value !== null);
    await w.cycle(strict);
    await w.cycle(strict);
    expect(host.value("hiddenGroup", "g-hidden")).toMatchObject({ hidden: true });
    await expectOnlyPublic(host, table);
    refuse = false;
    const restarted = await owner(w.data);
    await settles(host, [restarted]);
    expect(host.value("hiddenGroup", "g-hidden")).toBeNull();
    expect((await shownElsewhere(host)).projects).toEqual(["remote://W/home/w/public"]);
  });

  it("sends nothing while the ids that find a project's protection cannot be saved", async () => {
    const host = fakeHost();
    const w = await owner();
    const write = w.storage.setItem;
    w.storage.setItem = (key, value) => {
      if (key === "bycoda.sync.localProjectIds.v3") throw new Error("write unavailable");
      write(key, value);
    };
    await expect(w.cycle(host)).rejects.toThrow("could not be saved");
    await expectOnlyPublic(host, "ids");
    expect(host.ids("projectPath")).toEqual([]);
    w.storage.setItem = write;
    await settles(host, [w]);
    expect(host.ids("projectPath")).toHaveLength(5);
  });

  it("sends no group that was deleted before the Host answered, and no filing in it", async () => {
    const host = fakeHost();
    const w = await owner();
    let pushes = 0;
    const offline = w.cycle({
      request: async (method, params) => {
        if (method === "sync.push" && (pushes += 1) > 1) throw new Error("network");
        return host.request(method, params);
      },
    });
    await expect(offline).rejects.toThrow("network");
    expect(w.groups.deleteProjectGroup("g-team")).toBe(true);
    const ops = host.pushedOps.length;
    await settles(host, [w]);
    expect(
      host.pushedOps.slice(ops).filter((op) => JSON.stringify(op.value).includes("Team")),
    ).toEqual([]);
    expect(host.value("assignment", `loc:W:${WALLET}`)).toBeNull();
  });

  const hiddenHere = (d: Desktop) =>
    d.recents
      .loadRecents()
      .map((item) => item.path)
      .filter((path) => d.lock.getGroupLockView().lock.lockedProjectKeys.has(pathKey(path)));

  const linked = (id: string, root: string) => ({
    id,
    name: id,
    collapsed: false,
    workspaceFile: `${root}/${id}.code-workspace`,
    workspaceFolders: [`${root}/mobile`],
  });

  /** A computer with the workspace `wallet` at `root`, nested in `team` if `nested`. */
  async function workspaceOwner(name: string, root: string, nested: boolean): Promise<Desktop> {
    const d = await makeDesktop(`machine-${name.toLowerCase()}`);
    d.projects.setLocalHostEnvironmentId(name);
    await d.recents.rememberProject(`${root}/mobile`);
    d.groups.saveProjectGroups([
      { id: "team", name: "Team", collapsed: false },
      linked("wallet", root),
    ]);
    d.groups.saveProjectGroupAssignments({
      ...(nested && { [pathKey(root)]: "team" }),
      [pathKey(`${root}/mobile`)]: "wallet",
    });
    return d;
  }

  it.each([
    ["under the announced path", undefined],
    ["under another name of the folder", "/private/wallet"],
  ])("hides the root of a hidden workspace from its first moment, %s", async (_case, named) => {
    const host = fakeHost();
    const w = await workspaceOwner("W", WALLET, false);
    await w.lock.hideGroup("wallet");
    await settles(host, [w]);
    for (const link of [false, true]) {
      const m = await makeDesktop("machine-m");
      m.projects.setLocalHostEnvironmentId("M");
      if (link) m.groups.saveProjectGroups([linked("wallet", "/mac/wallet")]);
      const target = openTarget("W");
      m.remoteProjects.setRemoteOpenTargets([
        {
          ...target,
          request: async (method, params) => {
            const opened = await target.request(method, params);
            return named && opened.cwd === WALLET ? { ...opened, cwd: named } : opened;
          },
        },
      ]);
      const paths = [`remote://W${named ?? WALLET}`, `remote://W${WALLET}/mobile`].sort();
      for (let round = 0; round < 3; round += 1) {
        await m.cycle(host);
        expect(hiddenHere(m).sort()).toEqual(paths);
        expect(m.recents.loadRecents()).toHaveLength(2);
        expect(m.projects.remoteOnlyProjects()).toEqual([]);
      }
    }
  });

  describe("a workspace that two computers keep in different folders", () => {
    const MAC = "/mac/wallet";
    const rootId = `loc:M:${MAC}`;
    const memberId = `${rootId}/mobile`;

    it.each([
      ["hidden itself", false, "wallet"],
      ["in a group hidden only here", true, "team"],
    ])(
      "sends the second one's projects under a link of their own: %s",
      async (_c, nested, hide) => {
        const host = fakeHost();
        const w = await workspaceOwner("W", WALLET, false);
        await settles(host, [w]);
        const m = await workspaceOwner("M", MAC, nested);
        await m.lock.hideGroup(hide);
        let refuse = true;
        const strict = refusing(
          host,
          (op) =>
            refuse &&
            (op.table === "assignment" ? op.id.startsWith(rootId) : op.id === "wallet@machine-m"),
        );
        await m.cycle(strict);
        await m.cycle(strict);
        // Without its link the root stays here, and so does whatever else is not covered there.
        expect(host.ids("projectPath")).not.toContain(rootId);
        expect(host.ids("projectPath")).not.toContain(memberId);
        m.activate();
        expect(m.client.getSyncStatus(HOST)).toMatchObject({ state: "ok", held: true });

        refuse = false;
        const again = await makeDesktop("machine-m", m.data);
        await settles(host, [again]);
        expect(host.ids("projectPath")).toEqual(expect.arrayContaining([rootId, memberId]));
        // Its link protects the root; the filing says where it is here.
        const rootFiling = nested ? { projectId: rootId, groupId: "team" } : undefined;
        expect(host.value("assignment", rootId)).toEqual(rootFiling);
        expect(host.value("assignment", memberId)).toEqual({
          projectId: memberId,
          groupId: "wallet",
        });
        expect(again.client.getSyncStatus(HOST)).toMatchObject({ pendingOps: 0, held: undefined });

        // Nothing moves on this computer, and nobody else sees the folders.
        expect(again.groups.loadProjectGroupAssignments()).toEqual({
          ...(nested && { [pathKey(MAC)]: "team" }),
          [pathKey(`${MAC}/mobile`)]: "wallet",
        });
        const x = await makeDesktop("machine-x");
        x.projects.setLocalHostEnvironmentId("X");
        x.remoteProjects.setRemoteOpenTargets([openTarget("M")]);
        await x.cycle(host);
        expect(hiddenHere(x).sort()).toEqual(
          [`remote://M${MAC}`, `remote://M${MAC}/mobile`].sort(),
        );

        // Shown again, they are filed as they are here.
        again.activate();
        await again.lock.setLockPassword("a long test password");
        await again.lock.authorizeHiddenGroups("a long test password");
        expect(await again.lock.restoreHiddenGroup(hide)).toBe(true);
        await settles(host, [again]);
        expect(host.value("assignment", memberId)).toEqual({
          projectId: memberId,
          groupId: "wallet",
        });
        expect(host.value("assignment", rootId)).toEqual(rootFiling);
        expect(again.groups.loadProjectGroupAssignments()[pathKey(`${MAC}/mobile`)]).toBe("wallet");
      },
    );
  });

  it("offers a project only once the group it is filed in is here, or was deleted", async () => {
    const host = fakeHost();
    const id = "loc:W:/home/w/secret";
    host.seed("projectPath", id, {
      projectId: id,
      path: "/home/w/secret",
      archived: false,
      hostEnvironmentId: "W",
    });
    host.seed("assignment", id, { projectId: id, groupId: "g-late" });
    const m = await makeDesktop("machine-m");
    m.projects.setLocalHostEnvironmentId("M");
    m.remoteProjects.setRemoteOpenTargets([openTarget("W")]);
    await m.cycle(host);
    expect(m.recents.loadRecents()).toEqual([]);
    expect(m.projects.remoteOnlyProjects()).toEqual([]);

    host.seed("group", "g-late", null);
    await m.cycle(host);
    expect(m.recents.loadRecents().map((item) => item.path)).toEqual(["remote://W/home/w/secret"]);
  });
});
