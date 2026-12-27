import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  archiveProject,
  forgetProject,
  loadRecents,
  rememberProject,
} from "../../projects/model/recents";
import { remoteProjectFor } from "../../connections/model/remoteProjects";
import { pathKey } from "../../../shared/lib/paths";
import { t } from "../../../shared/i18n";
import { loadCustomTabGroupLabels, loadTabGroupLabels } from "../../workspace/model/tabGroups";
import { captureLocalAppearanceChanges } from "./syncAppearance";
import { markPulled, takeOutbox } from "./syncPeerState";
import {
  applyRemoteProjectRecords,
  captureLocalProjectChanges,
  localProjectIdsByPath,
  projectIdForPath,
  remoteOnlyProjects,
  setLocalHostEnvironmentId,
  type RemoteOnlyProject,
} from "./syncProjects";
import { hostProjectId, machineProjectId } from "./syncProjectId";
import type { RemoteOpenTarget } from "./syncRemoteProjects";

const PEER = "host-1";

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

/** A folder's record: on a machine with a host, or on a desktop (`m-x`) without one. */
const idOf = (path: string, hostEnvironmentId?: string) =>
  hostEnvironmentId ? hostProjectId(hostEnvironmentId, path) : machineProjectId("m-x", path);

const pathRecord = (path: string, hostEnvironmentId?: string, archived = false) =>
  ({
    table: "projectPath",
    id: idOf(path, hostEnvironmentId),
    rev: 1,
    value: {
      projectId: idOf(path, hostEnvironmentId),
      path,
      archived,
      ...(hostEnvironmentId ? { hostEnvironmentId } : { machineId: "m-x" }),
    },
  }) as never;

function target(environmentId: string, name = "Windows PC") {
  const calls: { cwd: string; userInitiated: boolean }[] = [];
  let online = true;
  /** Folders the machine's host refuses as gone (its `PROJECT_FOLDER_MISSING` refusal). */
  const missing = new Set<string>();
  const value: RemoteOpenTarget = {
    environmentId,
    name,
    request: async (method, params, userInitiated) => {
      const { cwd } = params as { cwd: string };
      calls.push({ cwd, userInitiated });
      if (!online) throw new Error("offline");
      expect(method).toBe("projects.open");
      if (missing.has(cwd))
        throw new Error(`Host rejected request: Project folder not found on this machine: ${cwd}`);
      return { id: `id-${cwd}`, cwd, name: "x" };
    },
  };
  return { value, calls, missing, setOnline: (next: boolean) => void (online = next) };
}

/** The module keeps its targets and retry state in memory, so each test gets its own copy. */
async function load() {
  vi.resetModules();
  return import("./syncRemoteProjects");
}

describe("remoteOpenMatch and remoteOnlyProjectHint", () => {
  const project: RemoteOnlyProject = {
    projectId: idOf("C:/code/app", "env-2"),
    name: "app",
    path: "C:/code/app",
    hostEnvironmentId: "env-2",
  };

  it("matches the machine whose host holds the folder", async () => {
    const { remoteOpenMatch, remoteOnlyProjectHint } = await load();
    const pc = target("env-2").value;
    const match = remoteOpenMatch(project, [target("env-9").value, pc]);
    expect(match).toEqual({ target: pc, path: "C:/code/app" });
    expect(remoteOnlyProjectHint(project, match, t)).toBe(
      "C:/code/app on Windows PC. Click to open it there.",
    );
  });

  it("has no match without a host id or without that machine", async () => {
    const { remoteOpenMatch, remoteOnlyProjectHint } = await load();
    expect(remoteOpenMatch(project, [target("env-9").value])).toBeUndefined();
    const { hostEnvironmentId: _host, ...hostless } = project;
    expect(remoteOpenMatch(hostless, [target("env-2").value])).toBeUndefined();
    expect(remoteOnlyProjectHint(project, undefined, t)).toBe(
      "C:/code/app is on a computer that is not connected to this one. Add that computer under Settings → Devices & sharing to open it.",
    );
  });
});

describe("autoAddRetryDelayMs", () => {
  it("doubles from one minute up to half an hour", async () => {
    const { autoAddRetryDelayMs } = await load();
    expect([1, 2, 3, 6, 20].map(autoAddRetryDelayMs)).toEqual([
      60_000, 120_000, 240_000, 1_800_000, 1_800_000,
    ]);
  });
});

describe("autoAddRemoteProjects", () => {
  beforeEach(mockLocalStorage);

  it("does not persist a remote folder whose open completes after cancellation", async () => {
    const sync = await load();
    let current = true;
    let finish!: (value: unknown) => void;
    const request = vi.fn(
      () =>
        new Promise<unknown>((resolve) => {
          finish = resolve;
        }),
    );
    sync.setRemoteOpenTargets([{ environmentId: "env-a", name: "PC", request }]);
    applyRemoteProjectRecords(PEER, [pathRecord("C:/code/app", "env-a")]);
    const adding = sync.autoAddRemoteProjects(0, () => current);
    expect(request).toHaveBeenCalledTimes(1);
    current = false;
    finish({ id: "app", cwd: "C:/code/app" });
    await expect(adding).rejects.toThrow("SYNC_STOPPED");
    expect(loadRecents()).toEqual([]);
    expect(remoteProjectFor("remote://env-a/C:/code/app")).toBeUndefined();
  });

  it("adds projects of a connected machine once, without a path for unmatched ones", async () => {
    const sync = await load();
    const pc = target("env-a");
    sync.setRemoteOpenTargets([pc.value]);
    const added = vi.fn();
    sync.subscribeSyncedProjectsAdded(added);
    rememberProject("/home/me/code/mine");
    applyRemoteProjectRecords(PEER, [
      pathRecord("C:\\code\\app", "env-a"),
      pathRecord("C:/code/old", "env-a", true),
      pathRecord("/srv/far", "env-c"),
      pathRecord("/srv/plain"),
    ]);

    expect(await sync.autoAddRemoteProjects()).toEqual(["remote://env-a/C:/code/app"]);
    expect(added).toHaveBeenCalledTimes(1);
    expect(pc.calls).toEqual([{ cwd: "C:\\code\\app", userInitiated: false }]);
    expect(loadRecents().map((item) => item.path)).toEqual([
      "/home/me/code/mine",
      "remote://env-a/C:/code/app",
    ]);
    expect(remoteProjectFor("remote://env-a/C:/code/app")).toMatchObject({
      environmentId: "env-a",
      cwd: "C:\\code\\app",
    });
    expect(remoteOnlyProjects()).toEqual([
      {
        projectId: "loc:env-c:/srv/far",
        name: "far",
        path: "/srv/far",
        hostEnvironmentId: "env-c",
      },
      { projectId: "loc:machine:m-x:/srv/plain", name: "plain", path: "/srv/plain" },
    ]);

    expect(await sync.autoAddRemoteProjects()).toEqual([]);
    expect(pc.calls).toHaveLength(1);
    expect(added).toHaveBeenCalledTimes(1);
  });

  it("does not add again a project the user removed or archived", async () => {
    const sync = await load();
    const pc = target("env-a");
    sync.setRemoteOpenTargets([pc.value]);
    applyRemoteProjectRecords(PEER, [
      pathRecord("/code/app", "env-a"),
      pathRecord("/code/site", "env-a"),
    ]);
    await sync.autoAddRemoteProjects();
    expect(pc.calls).toHaveLength(2);

    forgetProject("remote://env-a/code/app");
    archiveProject("remote://env-a/code/site");
    // Hidden at once, before the next cycle writes the dismissal down.
    expect(remoteOnlyProjects()).toEqual([]);
    expect(await sync.autoAddRemoteProjects()).toEqual([]);
    expect(await sync.autoAddRemoteProjects()).toEqual([]);
    expect(pc.calls).toHaveLength(2);
    expect(loadRecents()).toEqual([]);
    expect(remoteOnlyProjects()).toEqual([]);

    // A fresh copy of the module (an app restart) still knows.
    const restarted = await load();
    restarted.setRemoteOpenTargets([pc.value]);
    expect(await restarted.autoAddRemoteProjects()).toEqual([]);
    expect(pc.calls).toHaveLength(2);
  });

  it("stays silent while the machine is offline and retries with backoff", async () => {
    const sync = await load();
    const pc = target("env-a");
    pc.setOnline(false);
    sync.setRemoteOpenTargets([pc.value]);
    applyRemoteProjectRecords(PEER, [
      pathRecord("/code/app", "env-a"),
      pathRecord("/code/site", "env-a"),
    ]);

    expect(await sync.autoAddRemoteProjects(0)).toEqual([]);
    // One request for the unreachable machine, not one per project.
    expect(pc.calls).toHaveLength(1);
    expect(await sync.autoAddRemoteProjects(59_999)).toEqual([]);
    expect(pc.calls).toHaveLength(1);
    expect(await sync.autoAddRemoteProjects(60_000)).toEqual([]);
    expect(pc.calls).toHaveLength(2);
    expect(await sync.autoAddRemoteProjects(60_000 + 119_999)).toEqual([]);
    expect(pc.calls).toHaveLength(2);
    expect(remoteOnlyProjects()).toHaveLength(2);

    pc.setOnline(true);
    expect((await sync.autoAddRemoteProjects(60_000 + 120_000)).sort()).toEqual([
      "remote://env-a/code/app",
      "remote://env-a/code/site",
    ]);
    expect(remoteOnlyProjects()).toEqual([]);
  });

  it("checks synced folders together before opening and lets the user retry a restored folder", async () => {
    const sync = await load();
    const pc = target("env-a");
    const statFolders = vi.fn(async (paths: string[]) =>
      paths.map((path) => ({
        path,
        mtimeMs: null,
        isDir: path === "/code/site",
        unverified: path === "/code/private",
      })),
    );
    sync.setRemoteOpenTargets([{ ...pc.value, statFolders }]);
    applyRemoteProjectRecords(PEER, [
      pathRecord("/code/gone", "env-a"),
      pathRecord("/code/site", "env-a"),
      pathRecord("/code/private", "env-a"),
    ]);
    expect((await sync.autoAddRemoteProjects(0)).sort()).toEqual([
      "remote://env-a/code/private",
      "remote://env-a/code/site",
    ]);
    expect(await sync.autoAddRemoteProjects(60_000)).toEqual([]);
    expect(statFolders).toHaveBeenCalledTimes(1);
    expect(pc.calls).toHaveLength(2);
    expect(await sync.openSyncedProjectRemotely(idOf("/code/gone", "env-a"))).toMatchObject({
      status: "opened",
    });
    expect(pc.calls.at(-1)).toEqual({ cwd: "/code/gone", userInitiated: true });
  });

  it("falls back to opening on an older Host and checks ownership after a folder probe", async () => {
    const sync = await load();
    const pc = target("env-a");
    let current = true;
    const statFolders = vi.fn(async () => {
      current = false;
      throw new Error("Unsupported workspace command");
    });
    sync.setRemoteOpenTargets([{ ...pc.value, statFolders }]);
    applyRemoteProjectRecords(PEER, [pathRecord("/code/site", "env-a")]);
    await expect(sync.autoAddRemoteProjects(0, () => current)).rejects.toThrow("SYNC_STOPPED");
    expect(pc.calls).toHaveLength(0);
    expect(await sync.autoAddRemoteProjects(0)).toEqual(["remote://env-a/code/site"]);
  });

  it("stops asking for a folder its machine reports missing, without backing the machine off", async () => {
    const sync = await load();
    const pc = target("env-a");
    pc.missing.add("/code/gone");
    sync.setRemoteOpenTargets([pc.value]);
    applyRemoteProjectRecords(PEER, [
      pathRecord("/code/gone", "env-a"),
      pathRecord("/code/site", "env-a"),
    ]);

    // The reachable machine still adds its other folder on the same pass.
    expect(await sync.autoAddRemoteProjects(0)).toEqual(["remote://env-a/code/site"]);
    expect(pc.calls.map((call) => call.cwd).sort()).toEqual(["/code/gone", "/code/site"]);
    // Neither the next pass nor one past every backoff asks for the gone folder again.
    expect(await sync.autoAddRemoteProjects(60_000)).toEqual([]);
    expect(await sync.autoAddRemoteProjects(31 * 60_000)).toEqual([]);
    expect(pc.calls).toHaveLength(2);
    expect(remoteOnlyProjects().map((project) => project.path)).toEqual(["/code/gone"]);

    // The user may still ask; a folder that came back is added and forgotten as missing.
    pc.missing.delete("/code/gone");
    expect(await sync.openSyncedProjectRemotely(idOf("/code/gone", "env-a"))).toEqual({
      status: "opened",
      key: "remote://env-a/code/gone",
    });
  });

  it("does not offer the announced folder again when the host reports it under another path", async () => {
    const sync = await load();
    let opens = 0;
    sync.setRemoteOpenTargets([
      {
        environmentId: "env-a",
        name: "Mac",
        request: async () => {
          opens += 1;
          return { id: "p1", cwd: "/private/code/real-name", name: "real-name" };
        },
      },
    ]);
    applyRemoteProjectRecords(PEER, [pathRecord("/code/app", "env-a")]);
    expect(await sync.autoAddRemoteProjects()).toEqual(["remote://env-a/private/code/real-name"]);
    expect(projectIdForPath("remote://env-a/private/code/real-name")).toBe(
      "loc:env-a:/private/code/real-name",
    );
    expect(remoteOnlyProjects()).toEqual([]);
    expect(await sync.autoAddRemoteProjects()).toEqual([]);
    expect(opens).toBe(1);
  });
});

describe("adoptLocalProjects", () => {
  beforeEach(mockLocalStorage);

  const SHOP = "/Users/me/projects/shop";

  async function loadWithOwnHost() {
    const sync = await load();
    setLocalHostEnvironmentId("env-own");
    return sync;
  }

  it("does not adopt a folder whose existence check completes after cancellation", async () => {
    const sync = await loadWithOwnHost();
    applyRemoteProjectRecords(PEER, [pathRecord(SHOP, "env-own")]);
    let current = true;
    let finish!: (value: boolean) => void;
    const exists = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    const adopting = sync.adoptLocalProjects(exists, () => current);
    expect(exists).toHaveBeenCalledTimes(1);
    current = false;
    finish(true);
    await expect(adopting).rejects.toThrow("SYNC_STOPPED");
    expect(loadRecents()).toEqual([]);
  });

  it("rechecks cancellation inside a queued privacy mutation", async () => {
    const sync = await loadWithOwnHost();
    applyRemoteProjectRecords(PEER, [pathRecord(SHOP, "env-own")]);
    const privacy = await import("../../group-lock/model/roomPrivacyProjection");
    let release!: () => void;
    let entered!: () => void;
    const queued = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const mutation = vi
      .spyOn(privacy, "withRoomPrivacyMutation")
      .mockImplementation(
        async <T>(
          write: (
            token: import("../../group-lock/model/roomPrivacyProjection").PrivacyMutationToken,
          ) => T | Promise<T>,
        ): Promise<T> => {
          entered();
          await waiting;
          return write({} as never);
        },
      );
    let current = true;
    try {
      const adopting = sync.adoptLocalProjects(
        async () => true,
        () => current,
      );
      await queued;
      current = false;
      release();
      await expect(adopting).rejects.toThrow("SYNC_STOPPED");
      expect(loadRecents()).toEqual([]);
    } finally {
      release();
      mutation.mockRestore();
    }
  });

  it("adds a folder on this machine that another desktop opened remotely, once", async () => {
    const sync = await loadWithOwnHost();
    const pc = target("env-own");
    sync.setRemoteOpenTargets([pc.value]);
    let added = 0;
    sync.subscribeSyncedProjectsAdded(() => (added += 1));
    rememberProject("/home/me/mine");
    applyRemoteProjectRecords(PEER, [
      pathRecord(SHOP, "env-own"),
      pathRecord("G:/Projects/tool", "env-own"),
    ]);

    expect(await sync.adoptLocalProjects(async () => true)).toEqual([SHOP, "G:/Projects/tool"]);
    expect(loadRecents().map((item) => item.path)).toEqual([
      "/home/me/mine",
      SHOP,
      "G:/Projects/tool",
    ]);
    expect(projectIdForPath("G:\\Projects\\Tool")).toBe(idOf("G:/Projects/tool", "env-own"));
    expect(added).toBe(1);
    expect(await sync.adoptLocalProjects(async () => true)).toEqual([]);
    // Never as a remote project through its own host.
    expect(await sync.autoAddRemoteProjects()).toEqual([]);
    expect(pc.calls).toEqual([]);

    forgetProject(SHOP);
    expect(await sync.adoptLocalProjects(async () => true)).toEqual([]);
    expect(loadRecents().map((item) => item.path)).toEqual(["/home/me/mine", "G:/Projects/tool"]);
  });

  it("skips a folder that does not exist, an archived one, and one already here", async () => {
    const sync = await loadWithOwnHost();
    applyRemoteProjectRecords(PEER, [
      pathRecord(SHOP, "env-own"),
      pathRecord("/Users/me/projects/gone", "env-own"),
      pathRecord("/Users/me/projects/old", "env-own"),
      pathRecord("/code/far", "env-a"),
    ]);
    rememberProject("/Users/me/projects/old");
    archiveProject("/Users/me/projects/old");
    const asked: string[] = [];
    const exists = async (path: string) => {
      asked.push(path);
      return !path.endsWith("/gone");
    };
    expect(await sync.adoptLocalProjects(exists)).toEqual([SHOP]);
    expect(asked).toEqual([SHOP, "/Users/me/projects/gone"]);
    expect(loadRecents().map((item) => item.path)).toEqual([SHOP]);
  });

  it("does nothing until this machine knows its own host", async () => {
    const sync = await load();
    applyRemoteProjectRecords(PEER, [pathRecord(SHOP, "env-own")]);
    expect(await sync.adoptLocalProjects(async () => true)).toEqual([]);
  });
});

describe("the group of a project that sync adds", () => {
  beforeEach(mockLocalStorage);

  const APP = "/code/app";
  const cases = [
    { name: "adopted", key: APP, environment: "env-own" },
    { name: "auto-added", key: `remote://env-a${APP}`, environment: "env-a" },
    { name: "clicked", key: `remote://env-a${APP}`, environment: "env-a" },
  ] as const;

  async function offer(environment: string) {
    const sync = await load();
    const groups = await import("../../projects/model/projectGroups");
    const projects = await import("./syncProjects");
    const recents = await import("../../projects/model/recents");
    groups.saveProjectGroups([{ id: "secret", name: "Secret", collapsed: false, lockable: true }]);
    projects.setLocalHostEnvironmentId("env-own");
    sync.setRemoteOpenTargets([target("env-a").value]);
    const projectId = idOf(APP, environment);
    projects.applyRemoteProjectRecords(PEER, [
      pathRecord(APP, environment),
      {
        table: "assignment",
        id: projectId,
        rev: 2,
        value: { projectId, groupId: "secret" },
      } as never,
    ]);
    const add = {
      adopted: () => sync.adoptLocalProjects(async () => true),
      "auto-added": () => sync.autoAddRemoteProjects(),
      clicked: () => sync.openSyncedProjectRemotely(projectId),
    };
    return { groups, recents, add };
  }

  it.each(cases)("is already set when it is $name", async ({ name, key, environment }) => {
    const { groups, recents, add } = await offer(environment);
    await add[name]();
    expect(recents.loadRecents().map((item) => item.path)).toEqual([key]);
    const assignments = groups.loadProjectGroupAssignments();
    expect(assignments).toEqual({ [pathKey(key)]: "secret" });
    expect([...groups.automaticFilingKeys(assignments)]).toEqual([pathKey(key)]);
  });

  it.each(cases)(
    "keeps it off the rail when it is $name and the filing cannot be saved",
    async ({ name, environment }) => {
      const { groups, recents, add } = await offer(environment);
      const write = localStorage.setItem;
      localStorage.setItem = (key, value) => {
        if (key === "bycoda.projectGroupAssignments") throw new Error("full");
        write(key, value);
      };
      await add[name]().catch(() => undefined);
      localStorage.setItem = write;
      expect(recents.loadRecents()).toEqual([]);
      expect(groups.loadProjectGroupAssignments()).toEqual({});
    },
  );
});

describe("nameAutoAddedProjects", () => {
  beforeEach(mockLocalStorage);

  const REMOTE_KEY = "remote://env-a/C:/code/app";

  async function addAppFromPc() {
    const sync = await load();
    sync.setRemoteOpenTargets([target("env-a").value]);
    rememberProject("/home/me/code/app");
    applyRemoteProjectRecords(PEER, [pathRecord("C:\\code\\app", "env-a")]);
    return { sync, added: await sync.autoAddRemoteProjects() };
  }

  it("allows matching folder names on distinct machines without renaming", async () => {
    const { sync, added } = await addAppFromPc();
    expect(added).toEqual([REMOTE_KEY]);
    sync.nameAutoAddedProjects(PEER, added);
    expect(loadTabGroupLabels()).toEqual({});
    expect(loadCustomTabGroupLabels()).toEqual({});

    captureLocalAppearanceChanges(PEER, localProjectIdsByPath());
    expect(takeOutbox(PEER).filter((op) => op.table === "appearance")).toEqual([]);
  });

  it("leaves the name to a label the host already holds for the project", async () => {
    const { sync, added } = await addAppFromPc();
    const id = projectIdForPath(REMOTE_KEY)!;
    markPulled(PEER, [
      { table: "appearance", id, rev: 2, value: { projectId: id, label: "PC app" } },
    ]);
    sync.nameAutoAddedProjects(PEER, added);
    expect(loadTabGroupLabels()).toEqual({});

    captureLocalProjectChanges(PEER);
    captureLocalAppearanceChanges(PEER, localProjectIdsByPath());
    expect(loadTabGroupLabels()).toEqual({ [pathKey(REMOTE_KEY)]: "PC app" });
  });

  it("does nothing when the name is free", async () => {
    const sync = await load();
    sync.setRemoteOpenTargets([target("env-a").value]);
    applyRemoteProjectRecords(PEER, [pathRecord("C:\\code\\app", "env-a")]);
    sync.nameAutoAddedProjects(PEER, await sync.autoAddRemoteProjects());
    expect(loadTabGroupLabels()).toEqual({});
  });
});

describe("openSyncedProjectRemotely", () => {
  beforeEach(mockLocalStorage);

  it("opens a workspace root again after its row was removed here", async () => {
    const sync = await load();
    sync.setRemoteOpenTargets([target("env-a").value]);
    applyRemoteProjectRecords(PEER, [pathRecord("G:/wallet", "env-a")]);
    const id = idOf("G:/wallet", "env-a");
    const [root] = await sync.autoAddRemoteProjects(0);
    captureLocalProjectChanges(PEER);
    forgetProject(root!);
    captureLocalProjectChanges(PEER);
    expect(await sync.autoAddRemoteProjects(0)).toEqual([]);

    expect(await sync.openSyncedProjectRemotely(id)).toEqual({ status: "opened", key: root });
    expect(loadRecents().map((item) => item.path)).toEqual([root]);
    // Back on the rail its id resolves again, which gives the workspace header its folder.
    captureLocalProjectChanges(PEER);
    expect(Object.values(localProjectIdsByPath())).toContain(id);
  });

  it("is unavailable when no connected machine has the project", async () => {
    const sync = await load();
    sync.setRemoteOpenTargets([target("env-a").value]);
    applyRemoteProjectRecords(PEER, [pathRecord("/srv/far", "env-c"), pathRecord("/srv/plain")]);
    expect(await sync.openSyncedProjectRemotely(idOf("/srv/far", "env-c"))).toEqual({
      status: "unavailable",
    });
    expect(await sync.openSyncedProjectRemotely(idOf("/srv/plain"))).toEqual({
      status: "unavailable",
    });
    expect(await sync.openSyncedProjectRemotely("loc:env-a:/nope")).toEqual({
      status: "unavailable",
    });
    expect(loadRecents()).toEqual([]);
  });

  it("retries a failed machine at once, as a user request, and reports a failure", async () => {
    const sync = await load();
    const pc = target("env-a");
    pc.setOnline(false);
    sync.setRemoteOpenTargets([pc.value]);
    applyRemoteProjectRecords(PEER, [pathRecord("/code/app", "env-a")]);
    await sync.autoAddRemoteProjects(0);

    const id = idOf("/code/app", "env-a");
    expect(await sync.openSyncedProjectRemotely(id)).toMatchObject({ status: "failed" });
    pc.setOnline(true);
    expect(await sync.openSyncedProjectRemotely(id)).toEqual({
      status: "opened",
      key: "remote://env-a/code/app",
    });
    expect(pc.calls.map((call) => call.userInitiated)).toEqual([false, true, true]);
    expect(loadRecents().map((item) => item.path)).toEqual(["remote://env-a/code/app"]);
  });
});
