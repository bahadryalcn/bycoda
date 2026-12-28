import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pathKey } from "../../../shared/lib/paths";
import {
  asOlderBuild,
  fakeHost,
  HOST,
  makeDesktop,
  openTarget,
  paged,
  settles,
  type Row,
} from "./fixtures/syncDesktops";

describe("sync over a key-sorting transport", () => {
  beforeEach(() => {
    vi.stubGlobal("crypto", {
      getRandomValues: (array: Uint8Array) => array.fill(7),
      subtle: {
        importKey: async () => "key",
        deriveBits: async () => new Uint8Array(32).fill(1),
      },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("carries a Windows workspace tree through an upgrade, remote opening and unlink", async () => {
    const owner = await makeDesktop("windows");
    owner.projects.setLocalHostEnvironmentId("windows-host");
    owner.recents.rememberProject("G:/wallet/mobile");
    owner.groups.saveProjectGroups([
      { id: "team", name: "Firisbe", collapsed: false },
      {
        id: "wallet",
        name: "wallet",
        collapsed: false,
        workspaceFile: "G:/wallet/wallet.code-workspace",
        workspaceFolders: ["G:/wallet", "G:/wallet/mobile"],
      },
    ]);
    owner.groups.saveProjectGroupAssignments({ "g:/wallet": "team", "g:/wallet/mobile": "wallet" });
    const host = fakeHost(["workspaceLayout"]);
    await owner.cycle(host);
    expect(host.pushedOps.some((op) => op.table === "workspaceLayout")).toBe(false);
    const guest = await makeDesktop("mac");
    await guest.cycle(host);
    host.enableWorkspaceLayout();
    await owner.cycle(host);
    await owner.cycle(host);
    await guest.cycle(host);
    let groups = guest.groups.loadProjectGroups();
    let wallet = groups.find((group) => group.id === "wallet")!;
    expect(guest.groups.projectGroupParentId(wallet, groups, {})).toBe("team");
    expect(guest.projects.remoteOnlyProjects()).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "mobile", groupId: "wallet" })]),
    );

    guest.remoteProjects.setRemoteOpenTargets([
      {
        environmentId: "windows-host",
        name: "Windows PC",
        request: async (_method, params) => {
          const { cwd } = params as { cwd: string };
          return { id: cwd, cwd, name: cwd.split("/").pop() };
        },
      },
    ]);
    await guest.cycle(host);
    await guest.cycle(host);
    const root = "remote://windows-host/G:/wallet";
    groups = guest.groups.loadProjectGroups();
    wallet = groups.find((group) => group.id === "wallet")!;
    expect(guest.groups.projectGroupWorkspaceRoot(wallet)).toBe(root);
    expect(
      guest.groups.projectGroupParentId(wallet, groups, guest.groups.loadProjectGroupAssignments()),
    ).toBe("team");
    expect(guest.assignmentFor(`${root}/mobile`)).toBe("wallet");

    owner.activate();
    owner.groups.unlinkProjectGroup("wallet");
    await owner.cycle(host);
    await guest.cycle(host);
    groups = guest.groups.loadProjectGroups();
    wallet = groups.find((group) => group.id === "wallet")!;
    expect(guest.groups.projectGroupWorkspaceRoot(wallet)).toBeNull();
    expect(guest.assignmentFor(`${root}/mobile`)).toBe("wallet");
  });

  it("one desktop pushes once and then stays silent", async () => {
    const host = fakeHost();
    const a = await makeDesktop("machine-a");
    a.recents.rememberProject("/home/a/code/app");
    a.recents.rememberProject("/home/a/code/site");
    a.recents.saveProjectRailOrder(["/home/a/code/site", "/home/a/code/app"]);
    a.recents.savePinnedProjects(["/home/a/code/app"]);
    a.groups.saveProjectGroups([
      { id: "g1", name: "Work", collapsed: true, colorIndex: 2, lockable: true },
      { id: "g2", name: "Home", collapsed: false },
    ]);
    a.groups.saveProjectGroupAssignments({ [pathKey("/home/a/code/app")]: "g1" });
    await a.lock.setLockPassword("correct horse battery staple");

    await a.cycle(host);
    const revAfterFirst = host.rev();
    const opsAfterFirst = host.pushedOps.length;
    expect(host.tables()).toEqual(
      new Set([
        "project",
        "projectPath",
        "group",
        "assignment",
        "railLayout",
        "groupOrder",
        "lock",
      ]),
    );

    await a.cycle(host);
    await a.cycle(host);
    await a.cycle(host);
    expect(host.pushedOps.length).toBe(opsAfterFirst);
    expect(host.rev()).toBe(revAfterFirst);
  });

  it("two desktops converge and then stop writing (no ping-pong)", async () => {
    const host = fakeHost();
    const a = await makeDesktop("machine-a");
    a.recents.rememberProject("/home/a/code/app");
    a.recents.rememberProject("/home/a/code/site");
    a.recents.saveProjectRailOrder(["/home/a/code/site", "/home/a/code/app"]);
    a.recents.savePinnedProjects(["/home/a/code/app"]);
    a.groups.saveProjectGroups([{ id: "g1", name: "Work", collapsed: true, colorIndex: 2 }]);
    a.groups.saveProjectGroupAssignments({ [pathKey("/home/a/code/app")]: "g1" });
    await a.lock.setLockPassword("correct horse battery staple");

    const b = await makeDesktop("machine-b");
    b.recents.rememberProject("C:/work/app");
    b.recents.rememberProject("C:/work/tool");
    b.recents.saveProjectRailOrder(["C:/work/tool", "C:/work/app"]);
    b.groups.saveProjectGroups([{ id: "g2", name: "Home", collapsed: false, mascot: undefined }]);
    b.groups.saveProjectGroupAssignments({ [pathKey("C:/work/tool")]: "g2" });

    for (let round = 0; round < 3; round += 1) {
      await a.cycle(host);
      await b.cycle(host);
    }
    const settledRev = host.rev();
    const settledOps = host.pushedOps.length;
    const layout = host.value("railLayout", "rail");
    const order = host.value("groupOrder", "groups");

    for (let round = 0; round < 3; round += 1) {
      await a.cycle(host);
      await b.cycle(host);
    }
    expect(host.pushedOps.slice(settledOps)).toEqual([]);
    expect(host.rev()).toBe(settledRev);
    expect(host.value("railLayout", "rail")).toEqual(layout);
    expect(host.value("groupOrder", "groups")).toEqual(order);

    // Both libraries hold the union, and neither machine's data was dropped.
    a.activate();
    expect(
      a.groups
        .loadProjectGroups()
        .map((group) => group.id)
        .sort(),
    ).toEqual(["g1", "g2"]);
    expect(a.groups.loadProjectGroups().find((group) => group.id === "g1")?.collapsed).toBe(true);
    expect(a.lock.getGroupLockView().hasPassword).toBe(true);
    b.activate();
    expect(
      b.groups
        .loadProjectGroups()
        .map((group) => group.id)
        .sort(),
    ).toEqual(["g1", "g2"]);
    expect(b.groups.loadProjectGroups().find((group) => group.id === "g1")?.collapsed).toBe(false);
    expect(b.lock.getGroupLockView().hasPassword).toBe(true);
    expect(a.assignmentFor("/home/a/code/app")).toBe("g1");
    // Same folder name, another machine: another project.
    expect(b.assignmentFor("C:/work/app")).toBeUndefined();
    expect(b.assignmentFor("C:/work/tool")).toBe("g2");
    expect(host.value("group", "g1")).not.toHaveProperty("collapsed");
    expect((host.value("railLayout", "rail") as { order: string[] }).order.sort()).toEqual([
      "loc:machine:machine-a:/home/a/code/app",
      "loc:machine:machine-a:/home/a/code/site",
      "loc:machine:machine-b:c:/work/app",
      "loc:machine:machine-b:c:/work/tool",
    ]);
    expect(host.ids("projectPath")).toHaveLength(4);
    expect((host.value("groupOrder", "groups") as { order: string[] }).order.sort()).toEqual([
      "g1",
      "g2",
    ]);
  });

  it("a machine without an assignment syncing first does not delete the other machine's membership", async () => {
    const host = fakeHost();
    const id = "loc:env-a:/home/a/code/app";
    const remote = "remote://env-a/home/a/code/app";
    const a = await makeDesktop("machine-a");
    a.projects.setLocalHostEnvironmentId("env-a");
    a.recents.rememberProject("/home/a/code/app");
    a.groups.saveProjectGroups([{ id: "g1", name: "Work", collapsed: false }]);
    a.groups.saveProjectGroupAssignments({ [pathKey("/home/a/code/app")]: "g1" });
    const b = await makeDesktop("machine-b");
    b.recents.rememberProject(remote);

    await b.cycle(host);
    expect(host.pushedOps.some((op) => op.table === "assignment")).toBe(false);
    for (let round = 0; round < 3; round += 1) {
      await a.cycle(host);
      await b.cycle(host);
    }
    expect(host.value("assignment", id)).toEqual({ groupId: "g1", projectId: id });
    expect(a.assignmentFor("/home/a/code/app")).toBe("g1");
    expect(b.assignmentFor(remote)).toBe("g1");
    expect(host.ids("projectPath")).toEqual([id]);
  });

  it("a first sync keeps another computer's filing over an automatic one, and sends the owner's", async () => {
    const host = fakeHost();
    const app = "remote://env-a/home/a/code/app";
    const site = "remote://env-a/home/a/code/site";
    const tool = "remote://env-a/home/a/code/tool";
    const a = await makeDesktop("machine-a");
    a.projects.setLocalHostEnvironmentId("env-a");
    for (const name of ["app", "site", "tool"]) a.recents.rememberProject(`/home/a/code/${name}`);
    a.groups.saveProjectGroups([{ id: "g1", name: "Work", collapsed: false, lockable: true }]);
    a.groups.saveProjectGroupAssignments({
      [pathKey("/home/a/code/app")]: "g1",
      [pathKey("/home/a/code/tool")]: "g1",
    });
    await a.cycle(host);

    const b = await makeDesktop("machine-b");
    b.recents.rememberProject(app);
    b.recents.rememberProject(site);
    b.recents.rememberProject(tool);
    b.groups.saveProjectGroups([{ id: "g2", name: "Home", collapsed: false }]);
    b.groups.fileAutomatically("g2", [app]);
    b.groups.setProjectGroupAssignment(site, "g2");
    b.groups.setProjectGroupAssignment(tool, "g2");
    for (let round = 0; round < 3; round += 1) {
      await b.cycle(host);
      await a.cycle(host);
    }
    expect(a.assignmentFor("/home/a/code/app")).toBe("g1");
    expect(b.assignmentFor(app)).toBe("g1");
    expect(a.assignmentFor("/home/a/code/site")).toBe("g2");
    expect(b.assignmentFor(site)).toBe("g2");
    expect(a.assignmentFor("/home/a/code/tool")).toBe("g2");
    expect(b.assignmentFor(tool)).toBe("g2");
  });

  it("an empty desktop joining later keeps the host's layout and group order", async () => {
    const host = fakeHost();
    const a = await makeDesktop("machine-a");
    a.recents.rememberProject("/home/a/code/app");
    a.recents.saveProjectRailOrder(["/home/a/code/app"]);
    a.recents.savePinnedProjects(["/home/a/code/app"]);
    a.groups.saveProjectGroups([{ id: "g1", name: "Work", collapsed: false }]);
    await a.cycle(host);
    await a.cycle(host);
    const layout = host.value("railLayout", "rail");
    const order = host.value("groupOrder", "groups");
    const id = "loc:machine:machine-a:/home/a/code/app";
    expect(layout).toEqual({ order: [id], pinned: [id] });

    const b = await makeDesktop("machine-b");
    await b.cycle(host);
    await b.cycle(host);
    expect(host.value("railLayout", "rail")).toEqual(layout);
    expect(host.value("groupOrder", "groups")).toEqual(order);
  });

  it("a project on a connected machine arrives as a remote project in its group and rail slot", async () => {
    const host = fakeHost();
    const a = await makeDesktop("machine-a");
    a.projects.setLocalHostEnvironmentId("env-a");
    a.recents.rememberProject("/home/a/code/app");
    a.recents.rememberProject("/home/a/code/site");
    a.recents.saveProjectRailOrder(["/home/a/code/site", "/home/a/code/app"]);
    a.recents.savePinnedProjects(["/home/a/code/app"]);
    a.groups.saveProjectGroups([{ id: "g1", name: "Work", collapsed: false }]);
    a.groups.saveProjectGroupAssignments({ [pathKey("/home/a/code/app")]: "g1" });

    const b = await makeDesktop("machine-b");
    b.recents.rememberProject("C:/work/tool");
    b.recents.saveProjectRailOrder(["C:/work/tool"]);
    const opened: string[] = [];
    b.remoteProjects.setRemoteOpenTargets([
      {
        environmentId: "env-a",
        name: "Windows PC",
        request: async (method, params) => {
          const { cwd } = params as { cwd: string };
          opened.push(`${method} ${cwd}`);
          return { id: `host-${cwd}`, cwd, name: cwd.split("/").pop() };
        },
      },
    ]);

    for (let round = 0; round < 3; round += 1) {
      await a.cycle(host);
      await b.cycle(host);
    }
    const settledRev = host.rev();
    const settledOps = host.pushedOps.length;
    for (let round = 0; round < 3; round += 1) {
      await a.cycle(host);
      await b.cycle(host);
    }
    expect(host.pushedOps.slice(settledOps)).toEqual([]);
    expect(host.rev()).toBe(settledRev);

    const app = "remote://env-a/home/a/code/app";
    const site = "remote://env-a/home/a/code/site";
    b.activate();
    expect(
      b.recents
        .loadRecents()
        .map((item) => item.path)
        .sort(),
    ).toEqual(["C:/work/tool", app, site]);
    expect(opened.sort()).toEqual([
      "projects.open /home/a/code/app",
      "projects.open /home/a/code/site",
    ]);
    expect(b.assignmentFor(app)).toBe("g1");
    expect(b.assignmentFor(site)).toBeUndefined();
    expect(b.recents.loadPinnedProjects()).toEqual([app]);
    const order = b.recents.loadProjectRailOrder();
    expect(order.indexOf(site)).toBeGreaterThanOrEqual(0);
    expect(order.indexOf(site)).toBeLessThan(order.indexOf(app));
    expect(b.projects.remoteOnlyProjects()).toEqual([]);

    // The folder is only on A: one record describes it, and A's data is intact.
    const APP = "loc:env-a:/home/a/code/app";
    const SITE = "loc:env-a:/home/a/code/site";
    const TOOL = "loc:machine:machine-b:c:/work/tool";
    expect(host.value("projectPath", APP)).toEqual({
      archived: false,
      hostEnvironmentId: "env-a",
      path: "/home/a/code/app",
      projectId: APP,
    });
    expect(host.ids("projectPath")).toEqual([APP, SITE, TOOL].sort());
    expect(host.value("assignment", APP)).toEqual({ groupId: "g1", projectId: APP });
    expect(host.value("railLayout", "rail")).toEqual({ order: [SITE, APP, TOOL], pinned: [APP] });
    expect(a.assignmentFor("/home/a/code/app")).toBe("g1");

    // An edit made on B's remote project reaches the machine where it is local.
    b.activate();
    b.groups.saveProjectGroups([
      ...b.groups.loadProjectGroups(),
      { id: "g2", name: "Side", collapsed: false },
    ]);
    b.groups.setProjectGroupAssignment(app, "g2");
    for (let round = 0; round < 2; round += 1) {
      await b.cycle(host);
      await a.cycle(host);
    }
    expect(a.assignmentFor("/home/a/code/app")).toBe("g2");

    // Removing it on B is remembered: it is not added again, and A keeps its group.
    b.activate();
    b.recents.forgetProject(app);
    const revBeforeRemoval = host.rev();
    for (let round = 0; round < 3; round += 1) {
      await b.cycle(host);
      await a.cycle(host);
    }
    b.activate();
    expect(b.recents.loadRecents().map((item) => item.path)).not.toContain(app);
    expect(b.projects.remoteOnlyProjects()).toEqual([]);
    expect(opened).toHaveLength(2);
    expect(a.assignmentFor("/home/a/code/app")).toBe("g2");
    expect(host.value("assignment", APP)).toEqual({ groupId: "g2", projectId: APP });
    const revAfterRemoval = host.rev();
    await b.cycle(host);
    await a.cycle(host);
    expect(host.rev()).toBe(revAfterRemoval);
    expect(revAfterRemoval - revBeforeRemoval).toBeLessThanOrEqual(1);
  });

  it("a folder one desktop opened remotely becomes a local project on the machine that holds it", async () => {
    const host = fakeHost();
    const remote = "remote://env-m/Users/me/projects/shop";
    const local = "/Users/me/projects/shop";
    const opened: string[] = [];
    const target = (environmentId: string) => ({
      environmentId,
      name: environmentId,
      request: async (method: string, params: unknown) => {
        const { cwd } = params as { cwd: string };
        opened.push(`${environmentId} ${method} ${cwd}`);
        return { id: `host-${cwd}`, cwd, name: "shop" };
      },
    });

    const w = await makeDesktop("machine-w");
    w.projects.setLocalHostEnvironmentId("env-w");
    w.remoteProjects.setRemoteOpenTargets([target("env-m")]);
    w.recents.rememberProject(remote);
    w.recents.rememberProject("C:/work/tool");
    w.recents.saveProjectRailOrder([remote, "C:/work/tool"]);
    w.groups.saveProjectGroups([{ id: "g", name: "Clients", collapsed: false }]);
    w.groups.saveProjectGroupAssignments({ [pathKey(remote)]: "g" });

    const m = await makeDesktop("machine-m");
    m.projects.setLocalHostEnvironmentId("env-m");
    m.remoteProjects.setRemoteOpenTargets([target("env-w")]);

    for (let round = 0; round < 4; round += 1) {
      await w.cycle(host);
      await m.cycle(host);
    }
    const settledRev = host.rev();
    const settledOps = host.pushedOps.length;
    for (let round = 0; round < 3; round += 1) {
      await w.cycle(host);
      await m.cycle(host);
    }
    expect(host.pushedOps.slice(settledOps)).toEqual([]);
    expect(host.rev()).toBe(settledRev);

    // W announced the folder; M, which holds it, describes it with the same record.
    const SHOP = "loc:env-m:/Users/me/projects/shop";
    expect(host.value("projectPath", SHOP)).toEqual({
      archived: false,
      hostEnvironmentId: "env-m",
      path: local,
      projectId: SHOP,
    });
    expect(host.ids("projectPath")).toEqual([SHOP, "loc:env-w:c:/work/tool"]);

    // M holds the folder, so it gets a local project in W's group; W's tool is opened remotely.
    m.activate();
    expect(
      m.recents
        .loadRecents()
        .map((item) => item.path)
        .sort(),
    ).toEqual([local, "remote://env-w/C:/work/tool"]);
    expect(m.assignmentFor(local)).toBe("g");
    expect(m.projects.remoteOnlyProjects()).toEqual([]);
    const order = m.recents.loadProjectRailOrder();
    expect(order.indexOf(local)).toBeGreaterThanOrEqual(0);
    expect(order.indexOf(local)).toBeLessThan(order.indexOf("remote://env-w/C:/work/tool"));
    expect(opened).toEqual(["env-w projects.open C:/work/tool"]);

    w.activate();
    expect(
      w.recents
        .loadRecents()
        .map((item) => item.path)
        .sort(),
    ).toEqual(["C:/work/tool", remote]);
    expect(w.projects.remoteOnlyProjects()).toEqual([]);
    expect(w.assignmentFor(remote)).toBe("g");

    // Removing it on M is remembered: it is not adopted again, and W keeps its project.
    m.activate();
    m.recents.forgetProject(local);
    for (let round = 0; round < 3; round += 1) {
      await m.cycle(host);
      await w.cycle(host);
    }
    m.activate();
    expect(m.recents.loadRecents().map((item) => item.path)).toEqual([
      "remote://env-w/C:/work/tool",
    ]);
    expect(m.projects.remoteOnlyProjects()).toEqual([]);
    expect(m.projects.locallyAdoptableProjects()).toEqual([]);
    w.activate();
    expect(
      w.recents
        .loadRecents()
        .map((item) => item.path)
        .sort(),
    ).toEqual(["C:/work/tool", remote]);
    expect(w.assignmentFor(remote)).toBe("g");
    expect(opened).toHaveLength(1);
    const revAfterRemoval = host.rev();
    await m.cycle(host);
    await w.cycle(host);
    expect(host.rev()).toBe(revAfterRemoval);
  });

  it("a project renamed on one desktop shows that name on the other, both ways", async () => {
    const host = fakeHost();
    const local = "C:/work/web-portal";
    const remote = "remote://env-w/C:/work/web-portal";
    const id = "loc:env-w:c:/work/web-portal";

    const w = await makeDesktop("machine-w");
    w.projects.setLocalHostEnvironmentId("env-w");
    w.recents.rememberProject(local);
    w.appearance.saveTabGroupLabel(pathKey(local), "ai ui-portal");
    w.appearance.saveTabGroupColor(pathKey(local), 4);
    w.appearance.saveTabGroupMascot(pathKey(local), "cat");
    w.appearance.saveTabGroupLogo(pathKey(local), "C:/logos/portal.png");

    const m = await makeDesktop("machine-m");
    m.remoteProjects.setRemoteOpenTargets([
      {
        environmentId: "env-w",
        name: "Windows PC",
        request: async (_method, params) => {
          const { cwd } = params as { cwd: string };
          return { id: `host-${cwd}`, cwd, name: cwd.split("/").pop() };
        },
      },
    ]);

    // M syncs first with nothing to show: it must not wipe what W is about to push.
    await m.cycle(host);
    expect(host.pushedOps.some((op) => op.table === "appearance")).toBe(false);
    for (let round = 0; round < 3; round += 1) {
      await w.cycle(host);
      await m.cycle(host);
    }
    m.activate();
    expect(m.recents.loadRecents().map((item) => item.path)).toEqual([remote]);
    expect(m.look(remote)).toEqual({ label: "ai ui-portal", colorIndex: 4, mascot: "cat" });
    expect(m.appearance.loadTabGroupLogos()).toEqual({});
    expect(host.value("appearance", id)).toEqual({
      colorIndex: 4,
      label: "ai ui-portal",
      mascot: "cat",
      projectId: id,
    });

    const settledRev = host.rev();
    const settledOps = host.pushedOps.length;
    for (let round = 0; round < 3; round += 1) {
      await w.cycle(host);
      await m.cycle(host);
    }
    expect(host.pushedOps.slice(settledOps)).toEqual([]);
    expect(host.rev()).toBe(settledRev);

    m.activate();
    m.appearance.saveTabGroupLabel(pathKey(remote), "portal");
    m.appearance.saveTabGroupCustomColor(pathKey(remote), "#AABBCC");
    await m.cycle(host);
    await w.cycle(host);
    expect(w.look(local)).toEqual({ label: "portal", colorIndex: null, mascot: "cat" });
    w.activate();
    expect(w.appearance.loadTabGroupCustomColors()[pathKey(local)]).toBe("#aabbcc");
    expect(w.appearance.loadTabGroupLogos()[pathKey(local)]).toBe("C:/logos/portal.png");

    w.activate();
    w.appearance.saveTabGroupLabel(pathKey(local), "");
    await w.cycle(host);
    await m.cycle(host);
    expect(m.look(remote).label).toBe("folder name");
    m.activate();
    expect(m.appearance.loadTabGroupCustomColors()[pathKey(remote)]).toBe("#aabbcc");

    // Resetting everything is a tombstone, and it clears the other side too.
    w.activate();
    w.appearance.saveTabGroupColor(pathKey(local), null);
    w.appearance.saveTabGroupMascot(pathKey(local), null);
    await w.cycle(host);
    await m.cycle(host);
    expect(host.value("appearance", id)).toBeNull();
    expect(m.look(remote)).toEqual({ label: "folder name", colorIndex: null, mascot: null });
    m.activate();
    expect(m.appearance.loadTabGroupCustomColors()).toEqual({});

    const finalRev = host.rev();
    for (let round = 0; round < 2; round += 1) {
      await w.cycle(host);
      await m.cycle(host);
    }
    expect(host.rev()).toBe(finalRev);
  });

  it("a host that does not know the appearance table leaves the rename pending", async () => {
    const host = fakeHost(["appearance"]);
    const a = await makeDesktop("machine-a");
    a.recents.rememberProject("/home/a/code/app");
    a.appearance.saveTabGroupLabel(pathKey("/home/a/code/app"), "My app");
    const id = "loc:machine:machine-a:/home/a/code/app";

    await a.cycle(host);
    await a.cycle(host);
    a.activate();
    expect(a.client.getSyncStatus(HOST)).toMatchObject({ state: "ok", pendingOps: 1 });
    expect(a.peerState.takeOutbox(HOST)).toEqual([
      { table: "appearance", id, baseRev: 0, value: { projectId: id, label: "My app" } },
    ]);
    expect(a.peerState.knownRecordValue(HOST, "appearance", id)).toBeUndefined();
    // One attempt per cycle, and the rest of the library still syncs.
    expect(host.pushedOps.filter((op) => op.table === "appearance")).toHaveLength(2);
    expect(host.tables().has("project")).toBe(true);
    expect(a.look("/home/a/code/app").label).toBe("My app");
  });

  /** A machine saved on a desktop, whose host opens any folder asked for. */
  it("same-named folders on two machines are two projects, each with its own group and name", async () => {
    const host = fakeHost();
    const onW = "G:/Projects/x/bycoda";
    const onM = "/Users/me/projects/bycoda";
    const wOnM = "remote://E_W/G:/Projects/x/bycoda";
    const mOnW = "remote://E_M/Users/me/projects/bycoda";

    const w = await makeDesktop("machine-w");
    w.projects.setLocalHostEnvironmentId("E_W");
    w.remoteProjects.setRemoteOpenTargets([openTarget("E_M")]);
    w.recents.rememberProject(onW);
    w.groups.saveProjectGroups([{ id: "g-win", name: "Windows work", collapsed: false }]);
    w.groups.saveProjectGroupAssignments({ [pathKey(onW)]: "g-win" });
    w.appearance.saveTabGroupLabel(pathKey(onW), "mono (pc)");

    const m = await makeDesktop("machine-m");
    m.projects.setLocalHostEnvironmentId("E_M");
    m.remoteProjects.setRemoteOpenTargets([openTarget("E_W")]);
    m.recents.rememberProject(onM);
    m.groups.saveProjectGroups([{ id: "g-mac", name: "Mac work", collapsed: false }]);
    m.groups.saveProjectGroupAssignments({ [pathKey(onM)]: "g-mac" });
    m.appearance.saveTabGroupLabel(pathKey(onM), "mono (mac)");

    await settles(host, [w, m]);

    expect(host.ids("projectPath")).toEqual([
      "loc:E_M:/Users/me/projects/bycoda",
      "loc:E_W:g:/projects/x/bycoda",
    ]);
    m.activate();
    expect(
      m.recents
        .loadRecents()
        .map((item) => item.path)
        .sort(),
    ).toEqual([onM, wOnM].sort());
    expect(m.assignmentFor(onM)).toBe("g-mac");
    expect(m.assignmentFor(wOnM)).toBe("g-win");
    expect(m.look(onM).label).toBe("mono (mac)");
    expect(m.look(wOnM).label).toBe("mono (pc)");
    expect(m.projects.remoteOnlyProjects()).toEqual([]);
    w.activate();
    expect(
      w.recents
        .loadRecents()
        .map((item) => item.path)
        .sort(),
    ).toEqual([onW, mOnW].sort());
    expect(w.assignmentFor(onW)).toBe("g-win");
    expect(w.assignmentFor(mOnW)).toBe("g-mac");
    expect(w.look(onW).label).toBe("mono (pc)");
    expect(w.look(mOnW).label).toBe("mono (mac)");
  });

  it("a Windows folder and its remote:// entry on another desktop are one project, whoever syncs first", async () => {
    for (const windowsFirst of [true, false]) {
      const host = fakeHost();
      const onW = "G:\\Projects\\Acme\\WEB APPS\\web-portal";
      const onM = "remote://E_W/G:/Projects/Acme/WEB APPS/web-portal";
      const id = "loc:E_W:g:/projects/acme/web apps/web-portal";

      const w = await makeDesktop("machine-w");
      w.projects.setLocalHostEnvironmentId("E_W");
      w.recents.rememberProject(onW);
      w.groups.saveProjectGroups([{ id: "g-ui", name: "UI", collapsed: false }]);
      w.groups.saveProjectGroupAssignments({ [pathKey(onW)]: "g-ui" });
      w.appearance.saveTabGroupLabel(pathKey(onW), "ai ui-portal");

      const m = await makeDesktop("machine-m");
      m.projects.setLocalHostEnvironmentId("E_M");
      m.remoteProjects.setRemoteOpenTargets([openTarget("E_W")]);
      m.recents.rememberProject(onM);

      await settles(host, windowsFirst ? [w, m] : [m, w]);

      expect(host.ids("projectPath")).toEqual([id]);
      expect(host.value("projectPath", id)).toEqual({
        archived: false,
        hostEnvironmentId: "E_W",
        path: "G:/Projects/Acme/WEB APPS/web-portal",
        projectId: id,
      });
      expect(host.value("assignment", id)).toEqual({ groupId: "g-ui", projectId: id });
      expect(host.value("appearance", id)).toEqual({ label: "ai ui-portal", projectId: id });
      m.activate();
      expect(m.recents.loadRecents().map((item) => item.path)).toEqual([onM]);
      expect(m.assignmentFor(onM)).toBe("g-ui");
      expect(m.look(onM).label).toBe("ai ui-portal");
      expect(m.projects.remoteOnlyProjects()).toEqual([]);
      w.activate();
      expect(w.recents.loadRecents().map((item) => item.path)).toEqual([
        "G:/Projects/Acme/WEB APPS/web-portal",
      ]);
      expect(w.assignmentFor(onW)).toBe("g-ui");
      expect(w.look(onW).label).toBe("ai ui-portal");
      expect(w.projects.locallyAdoptableProjects()).toEqual([]);
    }
  });

  it("a desktop and a host left by the name-based build move to location ids without losing the local library", async () => {
    const host = fakeHost();
    const app = "C:/work/app";
    const site = "C:/work/site";
    host.seed("project", "name:app", { id: "name:app", createdAt: 0 });
    host.seed("projectPath", "name:app:machine-w", {
      projectId: "name:app",
      machineId: "machine-w",
      path: app,
      archived: false,
      hostEnvironmentId: "env-w",
    });
    host.seed("projectPath", "name:far:m2", {
      projectId: "name:far",
      machineId: "m2",
      path: "/srv/far",
      archived: false,
      hostEnvironmentId: "env-far",
    });
    const groupRev = host.seed("group", "g1", { id: "g1", name: "Work" });
    const assignmentRev = host.seed("assignment", "name:app", {
      projectId: "name:app",
      groupId: "g1",
    });
    host.seed("appearance", "name:app", { projectId: "name:app", label: "Old label" });
    host.seed("railLayout", "rail", {
      order: ["name:far", "name:app", "name:site"],
      pinned: ["name:far"],
    });
    host.seed("groupOrder", "groups", { order: ["g1"] });
    const seeded = host.rev();

    const w = await makeDesktop("machine-w");
    w.projects.setLocalHostEnvironmentId("env-w");
    w.remoteProjects.setRemoteOpenTargets([openTarget("env-far")]);
    w.recents.rememberProject(app);
    w.recents.rememberProject(site);
    w.recents.saveProjectRailOrder([site, app]);
    w.recents.savePinnedProjects([app]);
    w.groups.saveProjectGroups([{ id: "g1", name: "Work", collapsed: true }]);
    w.groups.saveProjectGroupAssignments({ [pathKey(app)]: "g1" });
    w.appearance.saveTabGroupLabel(pathKey(app), "My app");
    // What the older build left behind, including ops that would now do harm.
    w.storage.setItem(
      "bycoda.sync.localProjectIds.v2",
      JSON.stringify({ [pathKey(app)]: "name:app", [pathKey(site)]: "name:site" }),
    );
    w.storage.setItem(
      "bycoda.sync.peer:host-1",
      JSON.stringify({
        rev: seeded,
        pulled: true,
        recordRevs: { "group:g1": groupRev, "assignment:name:app": assignmentRev },
        recordValues: {
          "group:g1": '{"id":"g1","name":"Work"}',
          "assignment:name:app": '{"groupId":"g1","projectId":"name:app"}',
        },
        outbox: [
          { table: "group", id: "g1", baseRev: groupRev, value: null },
          { table: "assignment", id: "name:app", baseRev: assignmentRev, value: null },
        ],
      }),
    );
    w.storage.setItem("bycoda.sync.seenGroups:host-1", JSON.stringify(["g1"]));
    w.storage.setItem(
      "bycoda.sync.seenAssignments:host-1",
      JSON.stringify(["name:app", "name:site"]),
    );
    w.storage.setItem("bycoda.sync.railOwned:host-1", JSON.stringify(["name:app", "name:site"]));
    w.storage.setItem("bycoda.sync.manualLinks", JSON.stringify({ [pathKey(site)]: "name:far" }));
    w.storage.setItem(
      "bycoda.sync.remoteProjectPaths",
      JSON.stringify({
        "name:far": { m2: { path: "/srv/far", archived: false, hostEnvironmentId: "env-far" } },
      }),
    );
    w.storage.setItem(
      "bycoda.sync.autoAddedRemoteProjects",
      JSON.stringify({ "name:far": "remote://env-far/srv/far" }),
    );

    await settles(host, [w]);

    const APP = "loc:env-w:c:/work/app";
    const SITE = "loc:env-w:c:/work/site";
    expect(
      host.pushedOps.filter((op) => !op.id.startsWith("loc:")).map((op) => `${op.table}:${op.id}`),
    ).toEqual(["railLayout:rail"]);
    expect(host.value("projectPath", APP)).toEqual({
      archived: false,
      hostEnvironmentId: "env-w",
      path: app,
      projectId: APP,
    });
    expect(host.ids("projectPath")).toEqual([APP, SITE, "name:app:machine-w", "name:far:m2"]);
    expect(host.value("assignment", APP)).toEqual({ groupId: "g1", projectId: APP });
    expect(host.value("appearance", APP)).toEqual({ label: "My app", projectId: APP });
    expect(host.value("railLayout", "rail")).toEqual({ order: [SITE, APP], pinned: [APP] });
    // The older records are left alone, and nothing here resolves them.
    expect(host.value("group", "g1")).toEqual({ id: "g1", name: "Work" });
    expect(host.value("assignment", "name:app")).toEqual({ groupId: "g1", projectId: "name:app" });
    expect(host.value("appearance", "name:app")).toEqual({
      label: "Old label",
      projectId: "name:app",
    });

    w.activate();
    expect(
      w.recents
        .loadRecents()
        .map((item) => item.path)
        .sort(),
    ).toEqual([app, site]);
    expect(w.recents.loadProjectRailOrder()).toEqual([site, app]);
    expect(w.recents.loadPinnedProjects()).toEqual([app]);
    expect(w.groups.loadProjectGroups()).toEqual([{ id: "g1", name: "Work", collapsed: true }]);
    expect(w.groups.loadProjectGroupAssignments()).toEqual({ [pathKey(app)]: "g1" });
    expect(w.look(app).label).toBe("My app");
    expect(w.look(site).label).toBe("folder name");
    expect(w.projects.remoteOnlyProjects()).toEqual([]);
    expect(w.projects.projectIdForPath(site)).toBe(SITE);
  });

  it("a desktop that gets a host later re-identifies its folders once and deletes its earlier records", async () => {
    const host = fakeHost();
    const a = await makeDesktop("machine-a");
    a.recents.rememberProject("/home/a/code/app");
    a.recents.saveProjectRailOrder(["/home/a/code/app"]);
    a.groups.saveProjectGroups([{ id: "g1", name: "Work", collapsed: false }]);
    a.groups.saveProjectGroupAssignments({ [pathKey("/home/a/code/app")]: "g1" });
    await settles(host, [a]);
    const before = "loc:machine:machine-a:/home/a/code/app";
    expect(host.value("railLayout", "rail")).toEqual({ order: [before], pinned: [] });

    a.activate();
    a.projects.setLocalHostEnvironmentId("env-a");
    await settles(host, [a]);
    const after = "loc:env-a:/home/a/code/app";
    expect(host.value("projectPath", before)).toBeNull();
    expect(host.value("projectPath", after)).toMatchObject({ hostEnvironmentId: "env-a" });
    expect(host.value("assignment", after)).toEqual({ groupId: "g1", projectId: after });
    expect(host.value("railLayout", "rail")).toEqual({ order: [after], pinned: [] });
    a.activate();
    expect(a.recents.loadRecents().map((item) => item.path)).toEqual(["/home/a/code/app"]);
    expect(a.assignmentFor("/home/a/code/app")).toBe("g1");
  });

  it("archiving a pinned project on one desktop keeps its pin and place on the other and restores on unarchive", async () => {
    const host = fakeHost();
    const onW = "G:/Projects/pinned-app";
    const otherW = "G:/Projects/other-app";
    const onM = "remote://E_W/G:/Projects/pinned-app";
    const otherM = "remote://E_W/G:/Projects/other-app";

    const w = await makeDesktop("machine-w");
    w.projects.setLocalHostEnvironmentId("E_W");
    await w.recents.rememberProject(onW);
    await w.recents.rememberProject(otherW);
    w.recents.saveProjectRailOrder([onW, otherW]);
    w.recents.savePinnedProjects([onW]);

    const m = await makeDesktop("machine-m");
    m.projects.setLocalHostEnvironmentId("E_M");
    m.remoteProjects.setRemoteOpenTargets([openTarget("E_W")]);

    await settles(host, [w, m]);
    m.activate();
    expect(m.recents.loadPinnedProjects()).toEqual([onM]);
    expect(m.recents.loadProjectRailOrder()).toEqual([onM, otherM]);

    // Windows archives the pinned project.
    w.activate();
    w.recents.archiveProject(onW);
    expect(w.recents.loadPinnedProjects()).toEqual([]);
    await settles(host, [w, m]);

    // Mac keeps its pin and rail slot unchanged.
    m.activate();
    expect(m.recents.loadPinnedProjects()).toEqual([onM]);
    expect(m.recents.loadProjectRailOrder()).toEqual([onM, otherM]);

    // Windows unarchives it: its local pin and slot are restored.
    w.activate();
    await w.recents.rememberProject(onW);
    expect(w.recents.loadPinnedProjects()).toEqual([onW]);
    await settles(host, [w, m]);
    w.activate();
    expect(w.recents.loadPinnedProjects()).toEqual([onW]);
    expect(w.recents.loadProjectRailOrder()).toEqual([onW, otherW]);
  });

  it("syncs hidden groups, project Work/Personal tags, and session appearance presets (excluding logos)", async () => {
    const host = fakeHost();
    const onW = "G:/Projects/app";
    const onM = "remote://E_W/G:/Projects/app";

    const w = await makeDesktop("machine-w");
    w.projects.setLocalHostEnvironmentId("E_W");
    await w.recents.rememberProject(onW);
    w.groups.saveProjectGroups([{ id: "g-secret", name: "Secret", collapsed: false }]);
    await w.lock.hideGroup("g-secret");
    w.projectKinds.setProjectKind(onW, "work");
    w.sessionAppearance.saveSessionAppearance("sess-1", {
      color: "#112233",
      tag: "work",
      icon: "fox",
      background: { color: "#223344", opacity: 45 },
      logo: "G:/logos/local.png",
    });

    const m = await makeDesktop("machine-m");
    m.projects.setLocalHostEnvironmentId("E_M");
    m.remoteProjects.setRemoteOpenTargets([openTarget("E_W")]);

    await settles(host, [w, m]);

    m.activate();
    expect(m.lock.getGroupLockView().savedHiddenGroupIds.has("g-secret")).toBe(true);
    expect(m.projectKinds.projectKind(onM)).toBe("work");
    expect(m.sessionAppearance.loadSessionAppearance("sess-1", "E_W")).toEqual({
      color: "#112233",
      tag: "work",
      icon: "fox",
      background: { color: "#223344", opacity: 45 },
    });

    // Mac edits tag, unhides group permanently, and updates session preset.
    await m.lock.restoreHiddenGroup("g-secret", false);
    m.projectKinds.setProjectKind(onM, "personal");
    m.sessionAppearance.saveSessionAppearance(
      "sess-1",
      { color: 3, tag: "personal", icon: "cat" },
      "E_W",
    );
    await settles(host, [m, w]);

    w.activate();
    expect(w.lock.getGroupLockView().savedHiddenGroupIds.has("g-secret")).toBe(false);
    expect(w.projectKinds.projectKind(onW)).toBe("personal");
    // Windows's local logo survives the remote preset update.
    expect(w.sessionAppearance.loadSessionAppearance("sess-1")).toEqual({
      color: 3,
      tag: "personal",
      icon: "cat",
      logo: "G:/logos/local.png",
    });
  });

  it("stays compatible with an older Host (no new tables, 200-char id cap) and syncs once upgraded", async () => {
    const legacyHost = fakeHost(["hiddenGroup", "projectKind", "sessionAppearance"], {
      legacyNoTables: true,
      maxIdLength: 200,
    });
    const deepPath = `G:/Projects/${"very-long-segment/".repeat(14)}app`;
    const remoteDeep = `remote://E_W/${deepPath}`;

    const w = await makeDesktop("machine-w");
    w.projects.setLocalHostEnvironmentId("E_W");
    await w.recents.rememberProject(deepPath);
    w.groups.saveProjectGroups([{ id: "g-secret", name: "Secret", collapsed: false }]);
    await w.lock.hideGroup("g-secret");
    w.projectKinds.setProjectKind(deepPath, "work");
    w.sessionAppearance.saveSessionAppearance("s1", { color: 2, tag: "work" });

    const m = await makeDesktop("machine-m");
    m.projects.setLocalHostEnvironmentId("E_M");
    m.remoteProjects.setRemoteOpenTargets([openTarget("E_W")]);

    await w.cycle(legacyHost);
    await w.cycle(legacyHost);
    w.activate();
    // Never sends unsupported tables to the older Host, and the >200-char path still syncs cleanly.
    expect(
      legacyHost.pushedOps.some((op) =>
        ["hiddenGroup", "projectKind", "sessionAppearance"].includes(op.table),
      ),
    ).toBe(false);
    // It cannot hold the hiding, so the hidden group and its place in the order wait here.
    expect(legacyHost.ids("group")).toEqual([]);
    expect(w.client.getSyncStatus(HOST)).toMatchObject({ state: "ok", pendingOps: 2 });
    expect(legacyHost.ids("projectPath")).toHaveLength(1);
    expect(legacyHost.ids("projectPath")[0]!.length).toBeLessThanOrEqual(200);

    // Upgrade the Host: hidden groups, project kinds, and session appearance now sync to Mac.
    legacyHost.upgradeHost();
    await settles(legacyHost, [w, m]);

    m.activate();
    expect(m.recents.loadRecents().map((item) => item.path)).toEqual([remoteDeep]);
    expect(m.lock.getGroupLockView().savedHiddenGroupIds.has("g-secret")).toBe(true);
    expect(m.projectKinds.projectKind(remoteDeep)).toBe("work");
    expect(m.sessionAppearance.loadSessionAppearance("s1", "E_W")).toEqual({
      color: 2,
      tag: "work",
    });
  });

  it("first contact: a computer with a stale local name and color adopts the Host's newer appearance", async () => {
    const host = fakeHost();
    const onW = "G:/Projects/web-portal";
    const onM = "remote://E_W/G:/Projects/web-portal";

    const w = await makeDesktop("machine-w");
    w.projects.setLocalHostEnvironmentId("E_W");
    await w.recents.rememberProject(onW);
    w.appearance.saveTabGroupLabel(pathKey(onW), "Host Portal");
    w.appearance.saveTabGroupColor(pathKey(onW), 4);
    w.projectKinds.setProjectKind(onW, "work");
    await w.cycle(host);

    // Mac already has the remote project on its rail with an older local label, color, and tag.
    const m = await makeDesktop("machine-m");
    m.projects.setLocalHostEnvironmentId("E_M");
    await m.recents.rememberProject(onM);
    m.appearance.saveTabGroupLabel(pathKey(onM), "Old Mac Name");
    m.appearance.saveTabGroupColor(pathKey(onM), 1);
    m.projectKinds.setProjectKind(onM, "personal");

    await settles(host, [m, w]);

    m.activate();
    expect(m.look(onM)).toEqual({ label: "Host Portal", colorIndex: 4, mascot: null });
    expect(m.projectKinds.projectKind(onM)).toBe("work");
    w.activate();
    expect(w.look(onW)).toEqual({ label: "Host Portal", colorIndex: 4, mascot: null });
    expect(w.projectKinds.projectKind(onW)).toBe("work");
  });

  it("shows no group before the hiding that a later page of the same pull carries", async () => {
    const host = fakeHost([], { environmentId: "E_W" });
    const m = await makeDesktop("machine-m");
    await m.cycle(host);
    const synced = host.rev();
    host.seed("group", "g-secret", { id: "g-secret", name: "Secret" });
    host.seed("hiddenGroup", "g-secret", { groupId: "g-secret", hidden: true });
    host.seed("group", "g-open", { id: "g-open", name: "Open" });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let pulls = 0;
    const breaking = paged(host, () => {
      pulls += 1;
      if (pulls === 2) throw new Error("page disconnected");
    });
    await expect(m.cycle(breaking)).rejects.toThrow("page disconnected");
    warn.mockRestore();
    expect(m.groups.loadProjectGroups()).toEqual([]);

    // The pull goes on with the second page, and the group is written after its hiding.
    const since: number[] = [];
    const write = m.storage.setItem;
    const order: string[] = [];
    m.storage.setItem = (key, value) => {
      if (value.includes("g-secret") && /hiddenGroups\.v1$|projectGroups$/.test(key))
        order.push(key);
      write(key, value);
    };
    await m.cycle(paged(host, (rev) => since.push(rev)));
    expect(since[0]).toBe(synced + 1);
    expect(order[0]).toMatch(/hiddenGroups/);
    expect(m.groups.loadProjectGroups().map((group) => group.id)).toEqual(["g-secret", "g-open"]);
    expect([...m.lock.getGroupLockView().hiddenGroupIds]).toEqual(["g-secret"]);
  });

  it("a computer without the group never unhides it elsewhere", async () => {
    const host = fakeHost();
    host.seed("hiddenGroup", "g-far", { groupId: "g-far", hidden: true });
    const m = await makeDesktop("machine-m");
    await settles(host, [m]);
    expect(host.value("hiddenGroup", "g-far")).toEqual({ groupId: "g-far", hidden: true });
  });

  it("reads the history again after an upgrade that adds tables, and keeps a pending edit", async () => {
    const host = fakeHost();
    const onW = "G:/Projects/app";
    const onM = "remote://E_W/G:/Projects/app";
    const w = await makeDesktop("machine-w");
    w.projects.setLocalHostEnvironmentId("E_W");
    await w.recents.rememberProject(onW);
    w.groups.saveProjectGroups([{ id: "g-secret", name: "Secret", collapsed: false }]);
    await w.lock.hideGroup("g-secret");
    w.projectKinds.setProjectKind(onW, "work");
    w.sessionAppearance.saveSessionAppearance("s1", { color: 2 });
    await w.cycle(host);
    await w.cycle(host);

    // The build before the new tables: it skips their records and moves past their revisions.
    const m = await makeDesktop("machine-m");
    m.projects.setLocalHostEnvironmentId("E_M");
    await m.recents.rememberProject(onM);
    const olderBuild = asOlderBuild(host);
    await m.cycle(olderBuild);
    await m.cycle(olderBuild);
    expect(m.projectKinds.projectKind(onM)).toBeUndefined();
    m.appearance.saveTabGroupLabel(pathKey(onM), "Edited before the upgrade");

    const pulls: number[] = [];
    await m.cycle(paged(host, (rev) => pulls.push(rev)));
    expect(pulls).toContain(0);
    expect(m.lock.getGroupLockView().hiddenGroupIds.has("g-secret")).toBe(true);
    expect(m.projectKinds.projectKind(onM)).toBe("work");
    expect(m.sessionAppearance.loadSessionAppearance("s1", "E_W")).toEqual({ color: 2 });
    expect(m.look(onM).label).toBe("Edited before the upgrade");
    pulls.length = 0;
    await m.cycle(paged(host, (rev) => pulls.push(rev)));
    expect(pulls).not.toContain(0);
    await w.cycle(host);
    expect(w.look(onW).label).toBe("Edited before the upgrade");
    expect(w.lock.getGroupLockView().savedHiddenGroupIds.has("g-secret")).toBe(true);
  });

  it("keeps edits made while a push is in flight, in every table", async () => {
    const host = fakeHost();
    const app = "G:/Projects/app";
    const site = "G:/Projects/site";
    const APP = "loc:E_W:g:/projects/app";
    const SITE = "loc:E_W:g:/projects/site";
    const w = await makeDesktop("machine-w");
    w.projects.setLocalHostEnvironmentId("E_W");
    await w.recents.rememberProject(app);
    await w.recents.rememberProject(site);
    const groups = (name: string) => [
      { id: "g1", name, collapsed: false },
      { id: "g2", name: "Other", collapsed: false },
    ];
    w.groups.saveProjectGroups(groups("Start"));
    await w.cycle(host);

    const edit = async (step: "sent" | "later") => {
      const later = step === "later";
      w.groups.saveProjectGroups(groups(step));
      w.groups.setProjectGroupAssignment(app, later ? "g2" : "g1");
      if (later) await w.lock.restoreHiddenGroup("g2");
      else await w.lock.hideGroup("g2");
      w.appearance.saveTabGroupLabel(pathKey(app), step);
      w.projectKinds.setProjectKind(app, later ? "personal" : "work");
      w.sessionAppearance.saveSessionAppearance("s1", { icon: step });
      w.recents.savePinnedProjects([later ? site : app]);
    };
    await edit("sent");
    await w.cycle({
      request: async (method, params) => {
        const result = await host.request(method, params);
        if (method === "sync.push") await edit("later");
        return result;
      },
    });
    await settles(host, [w]);

    expect(w.groups.loadProjectGroups()[0].name).toBe("later");
    expect(host.value("group", "g1")).toMatchObject({ name: "later" });
    expect(w.assignmentFor(app)).toBe("g2");
    expect(host.value("assignment", APP)).toMatchObject({ groupId: "g2" });
    expect(w.lock.getGroupLockView().savedHiddenGroupIds.has("g2")).toBe(false);
    expect(host.value("hiddenGroup", "g2")).toBeNull();
    expect(w.look(app).label).toBe("later");
    expect(host.value("appearance", APP)).toMatchObject({ label: "later" });
    expect(host.value("projectKind", APP)).toMatchObject({ kind: "personal" });
    expect(host.value("sessionAppearance", "sess:E_W:s1")).toMatchObject({ icon: "later" });
    expect(w.recents.loadPinnedProjects()).toEqual([site]);
    expect(host.value("railLayout", "rail")).toMatchObject({ pinned: [SITE] });
  });

  it("reads a project tag again when this computer's tags could not be read", async () => {
    const host = fakeHost();
    const app = "/home/m/app";
    const m = await makeDesktop("machine-m");
    m.projects.setLocalHostEnvironmentId("E_M");
    await m.recents.rememberProject(app);
    m.projectKinds.setProjectKind("/home/m/other", "personal");
    await m.cycle(host);
    host.seed("group", "g-new", { id: "g-new", name: "New" });
    host.seed("projectKind", "loc:E_M:/home/m/app", {
      projectId: "loc:E_M:/home/m/app",
      kind: "work",
    });
    const read = m.storage.getItem;
    m.storage.getItem = (key) => {
      if (key === "bycoda.projectKinds") throw new Error("storage busy");
      return read(key);
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(m.cycle(host)).rejects.toThrow("could not be saved");
    warn.mockRestore();
    m.storage.getItem = read;
    // Nothing of that pull is half applied.
    expect(m.groups.loadProjectGroups()).toEqual([]);
    await m.cycle(host);
    expect(m.groups.loadProjectGroups().map((group) => group.id)).toEqual(["g-new"]);
    expect(m.projectKinds.projectKind(app)).toBe("work");
    expect(m.projectKinds.projectKind("/home/m/other")).toBe("personal");
  });

  it("first contact joins looks field by field and keeps an edit made during that pull", async () => {
    const host = fakeHost();
    const onW = "G:/Projects/web";
    const onM = "remote://E_W/G:/Projects/web";
    const w = await makeDesktop("machine-w");
    w.projects.setLocalHostEnvironmentId("E_W");
    await w.recents.rememberProject(onW);
    w.appearance.saveTabGroupLabel(pathKey(onW), "Host name");
    w.appearance.saveTabGroupMascot(pathKey(onW), "cat");
    w.projectKinds.setProjectKind(onW, "work");
    w.sessionAppearance.saveSessionAppearance("s1", { tag: "work", icon: "cat" });
    await w.cycle(host);

    const m = await makeDesktop("machine-m");
    m.projects.setLocalHostEnvironmentId("E_M");
    await m.recents.rememberProject(onM);
    m.appearance.saveTabGroupLabel(pathKey(onM), "Old name");
    m.appearance.saveTabGroupColor(pathKey(onM), 3);
    m.projectKinds.setProjectKind(onM, "personal");
    m.sessionAppearance.saveSessionAppearance("s1", { color: 5, icon: "old" }, "E_W");
    let edited = false;
    await m.cycle({
      request: async (method, params) => {
        const result = await host.request(method, params);
        if (!edited) {
          edited = true;
          m.appearance.saveTabGroupMascot(pathKey(onM), "fox");
          m.sessionAppearance.saveSessionAppearance("s1", { color: 5, icon: "fox" }, "E_W");
        }
        return result;
      },
    });
    await settles(host, [m, w]);

    for (const [desktop, path] of [
      [m, onM],
      [w, onW],
    ] as const) {
      expect(desktop.look(path)).toEqual({ label: "Host name", colorIndex: 3, mascot: "fox" });
      expect(desktop.projectKinds.projectKind(path)).toBe("work");
    }
    const session = { color: 5, tag: "work", icon: "fox" };
    expect(w.sessionAppearance.loadSessionAppearance("s1")).toEqual(session);
    m.activate();
    expect(m.sessionAppearance.loadSessionAppearance("s1", "E_W")).toEqual(session);
  });

  it("unarchiving follows an unpin made on another computer meanwhile", async () => {
    const host = fakeHost();
    const onW = "G:/Projects/app";
    const w = await makeDesktop("machine-w");
    w.projects.setLocalHostEnvironmentId("E_W");
    await w.recents.rememberProject(onW);
    await w.recents.rememberProject("G:/Projects/other");
    w.recents.savePinnedProjects([onW]);
    const m = await makeDesktop("machine-m");
    m.projects.setLocalHostEnvironmentId("E_M");
    m.remoteProjects.setRemoteOpenTargets([openTarget("E_W")]);
    await settles(host, [w, m]);

    w.activate();
    w.recents.archiveProject(onW);
    await settles(host, [w, m]);
    m.activate();
    m.recents.savePinnedProjects([]);
    // Windows has an unsent rail change of its own, so its first push is refused.
    await m.cycle(host);
    w.activate();
    await w.recents.rememberProject("G:/Projects/new");
    w.recents.saveProjectRailOrder(["G:/Projects/new", "G:/Projects/other"]);
    await settles(host, [w, m]);
    w.activate();
    await w.recents.rememberProject(onW);
    expect(w.recents.loadPinnedProjects()).toEqual([]);
    await settles(host, [w, m]);
    expect(host.value("railLayout", "rail")).toMatchObject({ pinned: [] });
    m.activate();
    expect(m.recents.loadPinnedProjects()).toEqual([]);
  });

  it("sends a refused change again after the app restarts, not on every cycle", async () => {
    const host = fakeHost();
    let refuse = true;
    let sent = 0;
    const updating = {
      request: async (method: string, params: any) => {
        if (method !== "sync.push") return host.request(method, params);
        const refused = params.ops.filter((op: Row) => refuse && op.id === "g1");
        sent += params.ops.filter((op: Row) => op.id === "g1").length;
        const result = (await host.request(method, {
          ops: params.ops.filter((op: Row) => !refused.includes(op)),
        })) as object;
        return {
          ...result,
          invalid: refused.map((op: Row) => ({ table: op.table, id: op.id, error: "too large" })),
        };
      },
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const a = await makeDesktop("machine-a");
    a.groups.saveProjectGroups([{ id: "g1", name: "Work", collapsed: false }]);
    await a.cycle(updating);
    await a.cycle(updating);
    expect(sent).toBe(1);
    expect(a.client.getSyncStatus(HOST).pendingOps).toBe(1);
    expect(warn.mock.calls.flat().join()).toContain("group: too large");
    warn.mockRestore();

    refuse = false;
    const restarted = await makeDesktop("machine-a", a.data);
    await restarted.cycle(updating);
    expect(host.value("group", "g1")).toEqual({ id: "g1", name: "Work" });
    expect(restarted.client.getSyncStatus(HOST).pendingOps).toBe(0);
  });
});
