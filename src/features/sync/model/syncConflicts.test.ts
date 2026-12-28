import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  asOlderBuild,
  duringPull,
  fakeHost,
  HOST,
  makeDesktop,
  paged,
  refusing,
  settles,
} from "./fixtures/syncDesktops";

const PASSWORD = {
  v: 1,
  alg: "PBKDF2-SHA256",
  salt: "A".repeat(12),
  hash: "A".repeat(24),
  iterations: 600_000,
};
const SESSION = "sess:M:s";
const look = (fields: object) => ({ hostEnvironmentId: "M", sessionId: "s", ...fields });

/** Two edits race: another computer's, or this one's while a request is under way. */
describe("sync conflicts", () => {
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

  async function desktopM() {
    const m = await makeDesktop("machine-m");
    m.projects.setLocalHostEnvironmentId("M");
    return m;
  }

  describe("privacy", () => {
    it("sends hiding and passwords before the groups and projects they cover", async () => {
      const host = fakeHost();
      const w = await makeDesktop("machine-w");
      w.projects.setLocalHostEnvironmentId("W");
      await w.recents.rememberProject("/home/w/secret");
      w.groups.saveProjectGroups(
        Array.from({ length: 101 }, (_, index) => ({
          id: `g${index}`,
          name: `Group ${index}`,
          collapsed: false,
          ...(index === 1 ? { lockable: true } : {}),
        })),
      );
      w.groups.setProjectGroupAssignment("/home/w/secret", "g0");
      await w.lock.hideGroup("g0");
      await w.lock.setLockPassword("a long test password");

      // Whichever push the connection fails after, another computer never sees the group open.
      for (let allowed = 1; ; allowed += 1) {
        let pushes = 0;
        const failed = await w
          .cycle({
            request: async (method, params) => {
              if (method === "sync.push" && ++pushes > allowed) throw new Error("network");
              return host.request(method, params);
            },
          })
          .then(
            () => false,
            () => true,
          );
        const m = await makeDesktop("machine-m");
        await m.cycle(host);
        const view = m.lock.getGroupLockView();
        const ids = m.groups.loadProjectGroups().map((group) => group.id);
        if (ids.includes("g0")) expect(view.hiddenGroupIds.has("g0")).toBe(true);
        if (ids.includes("g1")) expect(view.hasPassword).toBe(true);
        for (const project of m.projects.remoteOnlyProjects()) expect(project.groupId).toBe("g0");
        w.activate();
        if (!failed) break;
      }
      expect(host.ids("group")).toHaveLength(101);
    });

    it("keeps a group and its projects here while the Host refuses its hiding", async () => {
      const host = fakeHost();
      let refuse = true;
      const strict = refusing(host, (op) => refuse && op.table === "hiddenGroup");
      const w = await makeDesktop("machine-w");
      w.projects.setLocalHostEnvironmentId("W");
      await w.recents.rememberProject("/home/w/secret");
      w.groups.saveProjectGroups([
        { id: "g-secret", name: "Secret", collapsed: false },
        { id: "g-open", name: "Open", collapsed: false },
      ]);
      w.groups.setProjectGroupAssignment("/home/w/secret", "g-secret");
      await w.lock.hideGroup("g-secret");
      await w.cycle(strict);
      await w.cycle(strict);
      expect(host.ids("group")).toEqual(["g-open"]);
      expect(host.ids("assignment")).toEqual([]);
      expect(host.ids("projectPath")).toEqual([]);
      expect(w.client.getSyncStatus(HOST)).toMatchObject({ state: "ok", refused: "not now" });

      refuse = false;
      const restarted = await makeDesktop("machine-w", w.data);
      await settles(host, [restarted]);
      expect(host.ids("group")).toEqual(["g-open", "g-secret"]);
      expect(host.ids("projectPath")).toHaveLength(1);
      expect(restarted.client.getSyncStatus(HOST).refused).toBeUndefined();
    });

    it("shows no locked group without the password that changed between two pages", async () => {
      const host = fakeHost();
      host.seed("group", "g1", { id: "g1", name: "Secret", lockable: true });
      host.seed("lock", "lock", { record: PASSWORD });
      const m = await makeDesktop("machine-m");
      let pulls = 0;
      let shown = false;
      const reading = paged(host, () => {
        pulls += 1;
        shown ||= m.groups.loadProjectGroups().length > 0 && !m.lock.getGroupLockView().hasPassword;
        // The first page stopped at revision 2; the new password gets revision 3.
        if (pulls === 2)
          host.seed("lock", "lock", { record: { ...PASSWORD, iterations: 600_001 } });
      });
      await m.cycle(reading);
      expect(pulls).toBeGreaterThan(2);
      expect(shown).toBe(false);
      expect(m.lock.getGroupLockView().lock.lockedGroupIds.has("g1")).toBe(true);
    });

    it("keeps a password, a hiding and a group name set here during the first pull", async () => {
      const host = fakeHost();
      host.seed("lock", "lock", { record: null });
      host.seed("group", "g1", { id: "g1", name: "Host name" });
      host.seed("hiddenGroup", "g1", null);
      const m = await makeDesktop("machine-m");
      m.groups.saveProjectGroups([{ id: "g1", name: "Old name", collapsed: false }]);
      await m.cycle(
        duringPull(host, async () => {
          await m.lock.setLockPassword("a long test password");
          await m.lock.hideGroup("g1");
          m.groups.saveProjectGroups([{ id: "g1", name: "New name", collapsed: false }]);
        }),
      );
      expect(m.lock.getGroupLockView().hasPassword).toBe(true);
      await settles(host, [m]);
      expect(host.value("lock", "lock")).toMatchObject({ record: { alg: "PBKDF2-SHA256" } });
      expect(host.value("hiddenGroup", "g1")).toMatchObject({ hidden: true });
      expect(host.value("group", "g1")).toMatchObject({ name: "New name" });
    });

    it("keeps the Host's password when it could not be saved here", async () => {
      const host = fakeHost();
      host.seed("group", "g", { id: "g", name: "Secret", lockable: true });
      host.seed("lock", "lock", { record: PASSWORD });
      const m = await desktopM();
      const write = m.storage.setItem;
      m.storage.setItem = (key, value) => {
        if (key === "bycoda.groupLock") throw new Error("quota");
        write(key, value);
      };
      await expect(m.cycle(host)).rejects.toThrow("could not be saved");
      expect(m.peerState.peerRev(HOST)).toBe(0);
      expect(m.groups.loadProjectGroups()).toEqual([]);
      m.storage.setItem = write;
      const restarted = await makeDesktop("machine-m", m.data);
      await settles(host, [restarted]);
      expect(host.value("lock", "lock")).toEqual({ record: PASSWORD });
      expect(restarted.lock.getGroupLockView().lock.lockedGroupIds.has("g")).toBe(true);
    });

    it("puts back a password that went missing here, and removes one that was removed", async () => {
      const host = fakeHost();
      const m = await desktopM();
      await m.lock.setLockPassword("a long test password");
      await settles(host, [m]);
      const password = host.value("lock", "lock");
      m.data.delete("bycoda.groupLock");
      const restarted = await makeDesktop("machine-m", m.data);
      await settles(host, [restarted]);
      expect(host.value("lock", "lock")).toEqual(password);
      expect(restarted.lock.getGroupLockView().hasPassword).toBe(true);

      expect(await restarted.lock.removeLockPassword("a long test password")).toEqual({ ok: true });
      await settles(host, [restarted]);
      expect(host.value("lock", "lock")).toEqual({ record: null });
    });

    it("shows no locked group whose password a newer build wrote", async () => {
      const host = fakeHost();
      host.seed("group", "g", { id: "g", name: "Secret", lockable: true });
      const newer = { record: { v: 2, alg: "Argon2", salt: "x" } };
      host.seed("lock", "lock", newer);
      const m = await desktopM();
      await expect(m.cycle(host)).rejects.toThrow("cannot read the password");
      expect(m.groups.loadProjectGroups()).toEqual([]);
      expect(host.value("lock", "lock")).toEqual(newer);
    });
  });

  describe("fields", () => {
    it("sends a cleared name, tag and session look again after a connection failure", async () => {
      const host = fakeHost();
      const app = "/home/m/app";
      const APP = "loc:M:/home/m/app";
      const m = await desktopM();
      await m.recents.rememberProject(app);
      m.projectKinds.setProjectKind(app, "work");
      m.appearance.saveTabGroupLabel(app, "Mine");
      m.sessionAppearance.saveSessionAppearance("s", { color: 1, logo: "mine.png" });
      await settles(host, [m]);
      m.projectKinds.setProjectKind(app, undefined);
      m.appearance.saveTabGroupLabel(app, "");
      m.sessionAppearance.saveSessionAppearance("s", { logo: "mine.png" });
      for (let attempt = 0; attempt < 2; attempt += 1)
        await m.cycle({ request: () => Promise.reject(new Error("network")) }).catch(() => {});
      await settles(host, [m]);
      expect(m.projectKinds.projectKind(app)).toBeUndefined();
      expect(m.look(app).label).toBe("folder name");
      expect(m.sessionAppearance.loadSessionAppearance("s")).toEqual({ logo: "mine.png" });
      expect(host.value("projectKind", APP)).toBeNull();
      expect(host.value("appearance", APP)).toBeNull();
      expect(host.value("sessionAppearance", SESSION)).toBeNull();
    });

    it("joins two computers' edits to different fields made around an upgrade", async () => {
      const host = fakeHost();
      const m = await desktopM();
      const w = await makeDesktop("machine-w");
      w.projects.setLocalHostEnvironmentId("W");
      const old = asOlderBuild(host);
      for (const desktop of [m, w, m, w]) await desktop.cycle(old);
      m.activate();
      m.sessionAppearance.saveSessionAppearance("s", { color: 1 });
      w.activate();
      w.sessionAppearance.saveSessionAppearance("s", { tag: "work" }, "M");
      await settles(host, [m, w]);
      expect(host.value("sessionAppearance", SESSION)).toEqual(look({ color: 1, tag: "work" }));
      m.activate();
      expect(m.sessionAppearance.loadSessionAppearance("s")).toEqual({ color: 1, tag: "work" });
      w.activate();
      expect(w.sessionAppearance.loadSessionAppearance("s", "M")).toEqual({
        color: 1,
        tag: "work",
      });
    });

    it.each([
      ["the same field", { color: 2 }, { color: 4 }],
      ["another field", { color: 1, tag: "work" }, { color: 4, tag: "work" }],
    ])(
      "keeps a second window's edit during a pull that changes %s",
      async (_case, theirs, both) => {
        const host = fakeHost();
        const m = await desktopM();
        m.sessionAppearance.saveSessionAppearance("s", { color: 1 });
        await settles(host, [m]);
        const second = await makeDesktop("machine-m", m.data);
        host.seed("sessionAppearance", SESSION, look(theirs));
        await m.cycle(
          duringPull(host, () => second.sessionAppearance.saveSessionAppearance("s", { color: 4 })),
        );
        expect(m.sessionAppearance.loadSessionAppearance("s")).toEqual(both);
        await settles(host, [m]);
        expect(host.value("sessionAppearance", SESSION)).toEqual(look(both));
      },
    );

    it("keeps a color picked while the first answer after an upgrade was awaited", async () => {
      const host = fakeHost();
      const m = await desktopM();
      host.seed("sessionAppearance", SESSION, look({ color: 2 }));
      await m.cycle(asOlderBuild(host));
      await m.cycle(
        duringPull(host, () => m.sessionAppearance.saveSessionAppearance("s", { color: 4 })),
      );
      expect(m.sessionAppearance.loadSessionAppearance("s")).toEqual({ color: 4 });
      await settles(host, [m]);
      expect(host.value("sessionAppearance", SESSION)).toEqual(look({ color: 4 }));
    });

    it("joins a session's fields once this computer's own Host is known", async () => {
      const host = fakeHost();
      const m = await makeDesktop("machine-m");
      m.sessionAppearance.saveSessionAppearance("s", { color: 2 });
      host.seed("sessionAppearance", SESSION, look({ tag: "work" }));
      await m.cycle(host);
      m.projects.setLocalHostEnvironmentId("M");
      await settles(host, [m]);
      expect(m.sessionAppearance.loadSessionAppearance("s")).toEqual({ color: 2, tag: "work" });
      expect(host.value("sessionAppearance", SESSION)).toEqual(look({ color: 2, tag: "work" }));
    });

    it("keeps the logo that a second window has just saved", async () => {
      const host = fakeHost();
      const m = await desktopM();
      m.sessionAppearance.saveSessionAppearance("s", { color: 1, logo: "old.png" });
      await settles(host, [m]);
      const second = await makeDesktop("machine-m", m.data);
      m.activate();
      // A mounted view keeps its own copy, and no storage event reaches it here.
      const unsubscribe = m.sessionAppearance.subscribeSessionAppearance(() => {});
      host.seed("sessionAppearance", SESSION, look({ color: 3 }));
      await m.cycle(
        duringPull(host, () =>
          second.sessionAppearance.saveSessionAppearance("s", { color: 1, logo: "new.png" }),
        ),
      );
      unsubscribe();
      expect(m.sessionAppearance.loadAllSessionAppearances()?.["session:s"]).toEqual({
        color: 3,
        logo: "new.png",
      });
    });
  });

  describe("fields of a newer build", () => {
    const APP = "loc:M:/home/m/app";
    // One record per table that this build writes back, with a field it does not know. Values it
    // cannot show, such as a color outside its palette, count the same.
    const newer: [string, string, object][] = [
      ["project", APP, { id: APP, createdAt: 0 }],
      [
        "projectPath",
        APP,
        { projectId: APP, path: "/home/m/app", archived: false, hostEnvironmentId: "M" },
      ],
      ["group", "g", { id: "g", name: "Group", colorIndex: 99, kind: "family", mascot: "yeti" }],
      ["hiddenGroup", "g", { groupId: "g", hidden: true }],
      ["assignment", APP, { projectId: APP, groupId: "g" }],
      ["railLayout", "rail", { order: [APP], pinned: [APP] }],
      ["groupOrder", "groups", { order: ["g"] }],
      ["lock", "lock", { record: { ...PASSWORD, hint: "newer" } }],
      ["appearance", APP, { projectId: APP, label: "App", colorIndex: 99 }],
      ["projectKind", APP, { projectId: APP, kind: "family" }],
      ["sessionAppearance", SESSION, look({ color: 1, tag: "family" })],
    ];

    it("stay in every record that nobody edits here", async () => {
      const host = fakeHost();
      const m = await desktopM();
      await m.recents.rememberProject("/home/m/app");
      for (const [table, id, value] of newer) host.seed(table, id, { ...value, future: "keep" });
      await settles(host, [m]);
      expect(host.pushedOps).toEqual([]);
      // The same after a restart, which captures everything again.
      await settles(host, [await makeDesktop("machine-m", m.data)]);
      expect(host.pushedOps).toEqual([]);
    });

    it("stay when another field of the record is edited or cleared here", async () => {
      const host = fakeHost();
      const m = await desktopM();
      await m.recents.rememberProject("/home/m/app");
      for (const [table, id, value] of newer) host.seed(table, id, { ...value, future: "keep" });
      await settles(host, [m]);
      m.sessionAppearance.saveSessionAppearance("s", { color: 2 });
      m.appearance.saveTabGroupLabel("/home/m/app", "Renamed");
      m.projectKinds.setProjectKind("/home/m/app", "work");
      m.groups.saveProjectGroups([{ ...m.groups.loadProjectGroups()[0]!, name: "New" }]);
      m.recents.savePinnedProjects([]);
      await settles(host, [m]);
      expect(host.value("sessionAppearance", SESSION)).toEqual(
        look({ color: 2, tag: "family", future: "keep" }),
      );
      expect(host.value("appearance", APP)).toMatchObject({
        label: "Renamed",
        colorIndex: 99,
        future: "keep",
      });
      expect(host.value("projectKind", APP)).toMatchObject({ kind: "work", future: "keep" });
      expect(host.value("group", "g")).toMatchObject({
        name: "New",
        colorIndex: 99,
        kind: "family",
        mascot: "yeti",
        future: "keep",
      });
      expect(host.value("railLayout", "rail")).toEqual({
        order: [APP],
        pinned: [],
        future: "keep",
      });

      m.sessionAppearance.saveSessionAppearance("s", {});
      await settles(host, [m]);
      expect(host.value("sessionAppearance", SESSION)).toEqual(
        look({ tag: "family", future: "keep" }),
      );
    });
  });

  describe("a deletion that arrives while this computer's own Host is unknown", () => {
    it.each([
      ["clears the session's look once it is known", { color: 1 }, null],
      ["leaves what was edited since", { color: 1, tag: "work" as const }, look({ tag: "work" })],
    ])("%s", async (_case, edited, expected) => {
      const host = fakeHost();
      const m = await desktopM();
      m.sessionAppearance.saveSessionAppearance("s", { color: 1 });
      await settles(host, [m]);
      const read = m.storage.getItem;
      m.storage.getItem = (key) =>
        key === "bycoda.sync.localHostEnvironmentId" ? null : read(key);
      host.seed("sessionAppearance", SESSION, null);
      await m.cycle(host);
      m.sessionAppearance.saveSessionAppearance("s", edited);
      m.storage.getItem = read;
      await settles(host, [m]);
      expect(host.value("sessionAppearance", SESSION)).toEqual(expected);
      expect(m.sessionAppearance.loadSessionAppearance("s")).toEqual(
        expected ? { tag: "work" } : undefined,
      );
    });

    it.each([
      ["a new look after the deletion", true, { color: 1 }, { tag: "work" }],
      ["a new look without a deletion", false, { color: 1 }, { tag: "work" }],
      ["a new look and an edit made here", true, { color: 4 }, { color: 4, tag: "work" }],
    ])("%s is joined without the cleared color", async (_case, deleted, edited, expected) => {
      const host = fakeHost();
      const m = await desktopM();
      m.sessionAppearance.saveSessionAppearance("s", { color: 1 });
      await settles(host, [m]);
      const read = m.storage.getItem;
      m.storage.getItem = (key) =>
        key === "bycoda.sync.localHostEnvironmentId" ? null : read(key);
      if (deleted) {
        host.seed("sessionAppearance", SESSION, null);
        await m.cycle(host);
      }
      host.seed("sessionAppearance", SESSION, look({ tag: "work" }));
      await m.cycle(host);
      m.sessionAppearance.saveSessionAppearance("s", edited);
      m.storage.getItem = read;
      await settles(host, [m]);
      expect(host.value("sessionAppearance", SESSION)).toEqual(look(expected));
      expect(m.sessionAppearance.loadSessionAppearance("s")).toEqual(expected);
    });
  });

  describe("pins", () => {
    const onW = "/home/w/app";
    const onM = "remote://W/home/w/app";

    async function pinnedOnBoth(host: ReturnType<typeof fakeHost>) {
      const w = await makeDesktop("machine-w");
      w.projects.setLocalHostEnvironmentId("W");
      await w.recents.rememberProject(onW);
      w.recents.savePinnedProjects([onW]);
      await w.cycle(host);
      const m = await desktopM();
      await m.recents.rememberProject(onM);
      await settles(host, [m, w]);
      m.activate();
      expect(m.recents.loadPinnedProjects()).toEqual([onM]);
      return { w, m };
    }

    it("removes a pin on the other computer although nobody ordered the rail", async () => {
      const host = fakeHost();
      const { w, m } = await pinnedOnBoth(host);
      m.activate();
      m.recents.savePinnedProjects([]);
      await settles(host, [m, w]);
      expect(host.value("railLayout", "rail")).toEqual({ order: [], pinned: [] });
      w.activate();
      expect(w.recents.loadPinnedProjects()).toEqual([]);
    });

    it("restoring a project offline brings no pin back that was removed meanwhile", async () => {
      const host = fakeHost();
      const { w, m } = await pinnedOnBoth(host);
      w.activate();
      w.recents.archiveProject(onW);
      await w.cycle(host);
      m.activate();
      m.recents.savePinnedProjects([]);
      await m.cycle(host);
      // Windows has not read the unpin yet, and pins another project before it does.
      w.activate();
      await w.recents.rememberProject(onW);
      await w.recents.rememberProject("/home/w/other");
      w.recents.savePinnedProjects([...w.recents.loadPinnedProjects(), "/home/w/other"]);
      await settles(host, [w, m]);
      expect(host.value("railLayout", "rail")).toMatchObject({
        pinned: ["loc:W:/home/w/other"],
      });
      w.activate();
      expect(w.recents.loadPinnedProjects()).toEqual(["/home/w/other"]);
    });

    it("reads a long folder path in an older rail layout under its short id", async () => {
      const host = fakeHost();
      const path = `/home/m/app${"/long".repeat(50)}`;
      const m = await desktopM();
      await m.recents.rememberProject(path);
      const layout = { order: [`loc:M:${path}`], pinned: [`loc:M:${path}`] };
      host.seed("railLayout", "rail", layout);
      await settles(host, [m]);
      expect(m.recents.loadPinnedProjects()).toEqual([path]);
      // Only another spelling: sending it would trade writes with an older computer forever.
      expect(host.value("railLayout", "rail")).toEqual(layout);
    });

    it("removes the pin of a long folder path although an older layout spells it out", async () => {
      const host = fakeHost();
      const path = `/home/m/app${"/long".repeat(50)}`;
      const id = `loc:M:${path}`;
      const m = await desktopM();
      await m.recents.rememberProject(path);
      host.seed("railLayout", "rail", { order: [id], pinned: [id] });
      await settles(host, [m]);
      await m.recents.rememberProject("/home/m/other");
      m.recents.savePinnedProjects([path, "/home/m/other"]);
      host.seed("railLayout", "rail", { order: [id], pinned: [] });
      await settles(host, [m]);
      expect(host.value("railLayout", "rail")).toMatchObject({
        pinned: ["loc:M:/home/m/other"],
      });
      expect(m.recents.loadPinnedProjects()).toEqual(["/home/m/other"]);
    });
  });

  describe("interrupted pulls", () => {
    const failOnPage = (page: number) => {
      let pulls = 0;
      return () => {
        pulls += 1;
        if (pulls === page) throw new Error("page disconnected");
      };
    };

    it.each([
      ["another history", "db-old", "db-new"],
      ["a Host that names no history", undefined, undefined],
    ])("never mixes pages of a recreated Host: %s", async (_case, before, after) => {
      const old = fakeHost([], { environmentId: before });
      for (const id of ["old-1", "old-2", "old-3"]) old.seed("group", id, { id, name: id });
      const m = await makeDesktop("machine-m");
      await expect(m.cycle(paged(old, failOnPage(2)))).rejects.toThrow("page disconnected");

      // The new database has reached the revision where the old pull stopped.
      const recreated = fakeHost([], { environmentId: after });
      recreated.seed("group", "new-1", { id: "new-1", name: "New" });
      recreated.seed("group", "new-2", { id: "new-2", name: "New" });
      await m.cycle(paged(recreated));
      expect(m.groups.loadProjectGroups().map((group) => group.id)).toEqual(["new-1", "new-2"]);
    });

    it("finishes although another computer writes more than a page during every read", async () => {
      const host = fakeHost([], { environmentId: "db" });
      for (const id of ["a", "b", "c"]) host.seed("group", id, { id, name: id });
      const m = await makeDesktop("machine-m");
      let reads = 0;
      await m.cycle(
        paged(host, () => {
          if ((reads += 1) > 20) throw new Error("the pull never ends");
          if (reads > 1)
            for (const id of ["u", "v"]) host.seed("group", id, { id, name: `${id}${reads}` });
        }),
      );
      const names = m.groups.loadProjectGroups().map((group) => group.name);
      expect(names).toEqual(expect.arrayContaining(["a", "b", "c", `u${reads}`, `v${reads}`]));
      expect(m.peerState.peerRev(HOST)).toBe(host.rev());
    });

    it("keeps unfinished pages out of localStorage, so its limit cannot stop a pull", async () => {
      const host = fakeHost();
      for (let index = 0; index < 20; index += 1)
        host.seed("project", `p${index}`, { id: "x".repeat(50_000) });
      const m = await makeDesktop("machine-m");
      // Reading the history again: the known records and the unfinished pages do not fit together.
      await m.cycle(asOlderBuild(host));
      const write = m.storage.setItem;
      m.storage.setItem = (key, value) => {
        if (key.startsWith("bycoda.sync.peer") && value.length > 1_500_000)
          throw new Error("quota");
        write(key, value);
      };
      host.seed("group", "g1", { id: "g1", name: "Visible" });
      await m.cycle(paged(host, undefined, 5));
      expect(m.groups.loadProjectGroups().map((group) => group.id)).toEqual(["g1"]);
      expect(m.client.getSyncStatus(HOST).state).toBe("ok");
    });
  });
});
