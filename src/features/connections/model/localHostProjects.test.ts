// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import type { HostProject, RemoteMachine } from "./protocol";

const request = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: vi.fn() }));
const capabilities = vi.hoisted(() => vi.fn());
vi.mock("./connections", () => ({ remoteRequest: request, loadRemoteCapabilities: capabilities }));

const machine = { id: "m", environmentId: "e", kind: "local-sync" } as unknown as RemoteMachine;
const first: HostProject = { id: "first", cwd: "G:\\work\\App", name: "App" };
const second: HostProject = { id: "second", cwd: "G:/work/App", name: "App" };
const other: HostProject = { id: "other", cwd: "G:/work/Other", name: "Other" };

async function load() {
  vi.resetModules();
  request.mockReset();
  const state = await import("./localHostState");
  const host = await import("./localHost");
  state.setLocalHostMachine(machine);
  const refresh = async (projects: HostProject[]) => {
    request.mockImplementation(async (_machine: string, method: string) =>
      method === "projects.list" ? projects : [],
    );
    await host.refreshLocalHostSessions();
  };
  return { state, host, refresh };
}

beforeEach(() => request.mockReset());

it("keeps empty draft params on older Hosts and scopes reads when advertised", async () => {
  const { host } = await load();
  capabilities.mockResolvedValueOnce([]).mockResolvedValueOnce(["composerDrafts.scoped.v1"]);
  for (const expected of [{}, { scope: "unsent" }]) {
    await host.localHostRequest("composerDrafts.list", { scope: "unsent" });
    expect(request).toHaveBeenLastCalledWith(
      "m",
      "composerDrafts.list",
      expected,
      false,
      false,
      "e",
    );
  }
});

it("checks 76 cached scopes in three batches and rereads only changed or unchecked lists", async () => {
  const { host } = await load();
  const projects = Array.from({ length: 75 }, (_, i) => ({
    id: String(i),
    cwd: "/p/" + i,
    name: "P",
  }));
  request.mockImplementation(async (_, method, params) => {
    if (method === "projects.list") return projects;
    if (method === "machine.changes")
      return {
        instanceId: "host",
        reset: !params.instanceId,
        sessions: [],
        projects: params.projects.filter((p: { projectId: string }) => p.projectId === "2"),
        checkedProjects: params.projects
          .map((p: { projectId: string }) => p.projectId)
          .filter((id: string) => id !== "3"),
      };
    return { etag: "known", sessions: [] };
  });
  await host.refreshLocalHostSessions();
  await host.refreshLocalHostSessions();
  request.mockClear();
  await host.refreshLocalHostSessions();
  const batches = request.mock.calls.filter(([, method]) => method === "machine.changes");
  expect(batches.every(([, , p]) => p.projectIndexRead && p.waitMs === 0)).toBe(true);
  expect(batches.map(([, , p]) => p.projects.length)).toEqual([32, 32, 12]);
  expect(
    request.mock.calls
      .filter(([, method]) => method === "sessions.list")
      .map(([, , p]) => p.projectId)
      .sort(),
  ).toEqual(["2", "3"]);
  request.mockClear();
  request.mockImplementation(async (_, method) => {
    if (method === "projects.list") return projects;
    return { instanceId: "host", reset: false, sessions: [], projects: [] };
  });
  await host.refreshLocalHostSessions();
  expect(request.mock.calls.map(([, method]) => method)).toEqual([
    "projects.list",
    "machine.changes",
    "machine.changes",
    "machine.changes",
  ]);
  for (const fail of [false, true]) {
    request.mockClear();
    request.mockImplementation(async (_, method) => {
      if (method === "projects.list") return projects;
      if (method === "machine.changes") {
        if (fail) throw new Error("Unsupported");
        return { instanceId: "restarted", reset: true, projects: [] };
      }
      return { unchanged: true, etag: "known" };
    });
    await host.refreshLocalHostSessions();
    expect(request.mock.calls.filter(([, method]) => method === "sessions.list")).toHaveLength(76);
  }
});

it("keeps the Host's first row for a folder listed under two spellings, whatever the refresh count", async () => {
  const { state, refresh } = await load();
  for (let round = 0; round < 3; round++) await refresh([first, second, other]);
  expect(state.localHostProject("G:/work/App")?.id).toBe("first");
  expect(state.localHostProject("G:\\work\\App")?.id).toBe("first");
  expect(state.localHostProject("G:/work/Other")?.id).toBe("other");
});

it("follows the order the Host lists, and matches Windows paths that differ only in case", async () => {
  const { state, refresh } = await load();
  const lower: HostProject = { id: "lower", cwd: "g:/WORK/app", name: "App" };
  await refresh([second, first, lower]);
  expect(state.localHostProject("G:\\work\\App")?.id).toBe("second");
  expect(state.localHostProject("g:/work/APP")?.id).toBe("second");
  await refresh([lower, first, second]);
  expect(state.localHostProject("G:/work/App")?.id).toBe("lower");
});

it("replaces the entry when a project is renamed, removed or re-created", async () => {
  const { state, refresh } = await load();
  await refresh([first, second]);
  await refresh([{ ...first, name: "Renamed" }, second]);
  expect(state.localHostProject("G:/work/App")).toMatchObject({ id: "first", name: "Renamed" });
  await refresh([second]);
  expect(state.localHostProject("G:/work/App")?.id).toBe("second");
  await refresh([]);
  expect(state.localHostProject("G:/work/App")).toBeUndefined();
  const recreated: HostProject = { id: "recreated", cwd: "G:/work/App", name: "App" };
  await refresh([recreated]);
  expect(state.localHostProject("G:/work/App")?.id).toBe("recreated");
});

it("treats the answer of projects.open as the Host's own pick for that folder", async () => {
  const { state } = await load();
  state.setLocalHostProject(first);
  state.setLocalHostProject(second);
  expect(state.localHostProject("G:/work/App")?.id).toBe("second");
});

it("lists chats without a project, which the Host keeps out of its project list", async () => {
  const { state, host } = await load();
  const scope = "bycoda-projectless-sessions";
  let chats = [{ id: "chat", title: "Scratch", cwd: "/home/me/.bycoda-host/scratch/session-x" }];
  request.mockImplementation(async (_machine, method, params?: { projectId?: string }) => {
    if (method === "projects.list") return [first];
    return method === "sessions.list" && params?.projectId === scope ? chats : [];
  });
  await host.refreshLocalHostSessions();
  // The private scratch folder is not the chat's project.
  expect(state.localHostSessionRow("chat")).toMatchObject({
    projectId: scope,
    cwd: "~",
    summary: { cwd: "~" },
  });
  expect(state.localHostProject("~")).toBeUndefined();
  chats = [];
  await host.refreshLocalHostSessions();
  expect(state.localHostSessionRow("chat")).toBeUndefined();
});

it("asks each list for its etag, so a quiet re-read transfers no list and changes nothing", async () => {
  const { state, host } = await load();
  const scope = "bycoda-projectless-sessions";
  const asked: [string | undefined, string | undefined][] = [];
  let etag = "v1";
  // Like the Host: the bare list without `known`, else the list with its etag or "unchanged".
  request.mockImplementation(
    async (_machine, method, params?: { projectId?: string; known?: string }) => {
      if (method === "projects.list") return [first, other];
      asked.push([params?.projectId, params?.known]);
      const current = params?.projectId === first.id ? etag : "empty";
      const sessions = params?.projectId === first.id ? [{ id: "chat", projectId: first.id }] : [];
      if (params?.known === undefined) return sessions;
      return params.known === current
        ? { unchanged: true, etag: current }
        : { etag: current, sessions };
    },
  );
  await host.refreshLocalHostSessions();
  expect(asked).toHaveLength(3);
  expect(asked).toEqual(
    expect.arrayContaining([
      [first.id, ""],
      [other.id, ""],
      [scope, ""],
    ]),
  );
  const revision = state.localHostRevision();
  await host.refreshLocalHostSessions();
  expect(asked.slice(3)).toEqual(
    expect.arrayContaining([
      [first.id, "v1"],
      [other.id, "empty"],
      [scope, "empty"],
    ]),
  );
  expect(state.localHostRevision()).toBe(revision);
  etag = "v2";
  await host.refreshLocalHostSessions();
  expect(state.localHostRevision()).toBeGreaterThan(revision);
  // A project the Host stopped listing loses its rows, so listing it again reads it in full.
  request.mockImplementation(async (_machine, method, params?: { known?: string }) => {
    if (method === "projects.list") return [other];
    return params?.known === "empty" ? { unchanged: true, etag: "empty" } : [];
  });
  await host.refreshLocalHostSessions();
  expect(state.localHostSessionRow("chat")).toBeUndefined();
  asked.length = 0;
  request.mockImplementation(
    async (_machine, method, params?: { projectId?: string; known?: string }) => {
      if (method === "projects.list") return [first, other];
      asked.push([params?.projectId, params?.known]);
      if (params?.projectId !== first.id) return { unchanged: true, etag: "empty" };
      return params.known === "v2"
        ? { unchanged: true, etag: "v2" }
        : { etag: "v2", sessions: [{ id: "chat", projectId: first.id }] };
    },
  );
  await host.refreshLocalHostSessions();
  expect(asked).toContainEqual([first.id, ""]);
  expect(state.localHostSessionRow("chat")?.projectId).toBe(first.id);
});

it("knows every listed row by id, so a session's own row still names its folder", async () => {
  const { state, refresh } = await load();
  await refresh([first, second, other]);
  expect(state.sameLocalHostFolder("first", "second")).toBe(true);
  expect(state.sameLocalHostFolder("second", "second")).toBe(true);
  expect(state.sameLocalHostFolder("second", "other")).toBe(false);
  expect(state.sameLocalHostFolder("second", "missing")).toBe(false);
});

it.each([
  [first, second],
  [second, first],
])(
  "keeps the owning project when both aliases list the same conversation (%j, %j)",
  async (owner, alias) => {
    const { state, host } = await load();
    const chat = { id: "chat", projectId: owner.id };
    request.mockImplementation(async (_machine, method, params?: { projectId: string }) => {
      if (method === "projects.list") return [owner, alias, other];
      if (params?.projectId === owner.id) return [chat];
      if (params?.projectId === alias.id) {
        await Promise.resolve();
        return [chat];
      }
      return [];
    });
    await host.refreshLocalHostSessions();
    expect(state.localHostSessionRow(chat.id)).toMatchObject({
      projectId: owner.id,
      cwd: owner.cwd,
    });
  },
);

it.each(["projects.list", "sessions.list"])(
  "recovers a busy Host during %s without re-reading successful scopes",
  async (blockedMethod) => {
    const { state, host } = await load();
    vi.useFakeTimers();
    try {
      let busy = true;
      request.mockImplementation(async (_machine, method, params?: { projectId: string }) => {
        if (
          busy &&
          method === blockedMethod &&
          (method === "projects.list" || params?.projectId === first.id)
        ) {
          busy = false;
          throw new Error("RPC_WS_OVERLOAD: Host read capacity is busy; retry later.");
        }
        if (method === "projects.list") return [first, other];
        return params?.projectId === first.id ? [{ id: "chat", projectId: first.id }] : [];
      });
      const refresh = host.refreshLocalHostSessions().then(
        () => undefined,
        (error: unknown) => error,
      );
      await vi.runAllTimersAsync();
      expect(await refresh).toBeUndefined();
      expect(state.localHostSessionRow("chat")?.projectId).toBe(first.id);
      expect(request).toHaveBeenCalledTimes(5);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("keeps existing chats when startup reads keep failing after their retry budget", async () => {
  const { state, host } = await load();
  vi.useFakeTimers();
  try {
    state.setLocalHostProjectSessions(other, [{ id: "kept", projectId: other.id } as never]);
    const failure = new Error("RPC_WS_OVERLOAD: Host read capacity is busy; retry later.");
    request.mockImplementation(async (_machine, method, params?: { projectId: string }) => {
      if (method === "projects.list") return [first];
      if (params?.projectId === first.id) throw failure;
      return [];
    });
    const refresh = host.refreshLocalHostSessions().catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    expect(await refresh).toBe(failure);
    expect(request).toHaveBeenCalledTimes(6);
    expect(state.localHostSessionRow("kept")?.projectId).toBe(other.id);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps a large local index refresh from flooding the Host with list reads", async () => {
  const { host } = await load();
  const projects = Array.from({ length: 40 }, (_, index) => ({
    id: `project-${index}`,
    cwd: `G:/work/${index}`,
    name: `Project ${index}`,
  }));
  let active = 0;
  let peak = 0;
  request.mockImplementation(async (_machine, method) => {
    if (method === "projects.list") return projects;
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    return [];
  });
  await host.refreshLocalHostSessions();
  expect(request).toHaveBeenCalledTimes(projects.length + 2);
  expect(peak).toBeLessThanOrEqual(8);
});

it("finishes every list when one project fails and another hangs, then keeps rows and reports the first error", async () => {
  const { state, host } = await load();
  const projects = Array.from({ length: 20 }, (_, index) => ({
    id: `project-${index}`,
    cwd: `G:/work/${index}`,
    name: `Project ${index}`,
  }));
  state.setLocalHostProjectSessions({ id: "removed", cwd: "G:/work/removed", name: "Removed" }, [
    { id: "kept", title: "Kept", cwd: "G:/work/removed" } as never,
  ]);
  let release: (() => void) | undefined;
  const hung = new Promise<void>((resolve) => {
    release = resolve;
  });
  const read: unknown[] = [];
  request.mockImplementation(async (_machine, method, params?: { projectId?: string }) => {
    if (method === "projects.list") return projects;
    read.push(params?.projectId);
    if (params?.projectId === "project-0") throw new Error("Project list failed");
    if (params?.projectId === "project-1") await hung;
    return [];
  });
  const failure = expect(host.refreshLocalHostSessions()).rejects.toThrow("Project list failed");
  try {
    await vi.waitFor(() => expect(read).toHaveLength(21));
    expect(read).toContain("bycoda-projectless-sessions");
  } finally {
    release?.();
    await failure;
  }
  expect(state.localHostSessionRow("kept")).toBeDefined();
});

it("drains an unsuccessful refresh before allowing another read of the same projects", async () => {
  const { host } = await load();
  let release: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  request.mockImplementation(async (_machine, method, params?: { projectId?: string }) => {
    if (method === "projects.list") return [first, other];
    if (params?.projectId === other.id) await pending;
    if (params?.projectId === first.id) throw new Error("Host connection interrupted");
    return [];
  });
  const refresh = host.refreshLocalHostSessions();
  const failure = expect(refresh).rejects.toThrow("Host connection interrupted");
  try {
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(4));
    expect(host.refreshLocalHostSessions()).toBe(refresh);
  } finally {
    release?.();
    await failure;
  }
  request.mockResolvedValue([]);
  await expect(host.refreshLocalHostSessions()).resolves.toBeUndefined();
});

it("shows the projects that loaded when the Host cannot list one, and keeps asking for that one", async () => {
  const { state, host } = await load();
  vi.useFakeTimers();
  let broken = true;
  request.mockImplementation(async (_machine, method, params?: { projectId?: string }) => {
    if (method === "projects.list") return [first, other];
    if (params?.projectId === first.id && broken) throw new Error("Project list failed");
    if (params?.projectId === first.id) return [{ id: "late", projectId: first.id }];
    return params?.projectId === other.id ? [{ id: "chat", projectId: other.id }] : [];
  });
  const stop = host.startLocalHostIndex(
    () => [],
    () => () => {},
  );
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(host.localHostIndexed()).toBe(true);
    expect(state.localHostSessionRow("chat")?.projectId).toBe(other.id);
    await expect(host.whenLocalHostIndexed()).resolves.toBeUndefined();
    await expect(host.whenLocalHostIndexed(other.cwd)).resolves.toBeUndefined();
    // Nobody may take the unread project for an empty one.
    await expect(host.whenLocalHostIndexed(first.cwd)).rejects.toThrow("Project list failed");

    broken = false;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(state.localHostSessionRow("late")?.projectId).toBe(first.id);
    expect(host.localHostIncomplete()).toBe(false);
    await expect(host.whenLocalHostIndexed(first.cwd)).resolves.toBeUndefined();

    // A project that was read once is unknown again while the Host cannot list it.
    broken = true;
    const revision = state.localHostRevision();
    await expect(host.refreshLocalHostSessions()).rejects.toThrow("Project list failed");
    expect(host.localHostIncomplete()).toBe(true);
    expect(state.localHostRevision()).toBeGreaterThan(revision);
    await expect(host.whenLocalHostIndexed(first.cwd)).rejects.toThrow("Project list failed");
  } finally {
    stop();
    vi.useRealTimers();
  }
});

it("stays unindexed while the Host lists none of its projects", async () => {
  const { host } = await load();
  request.mockImplementation(async (_machine, method, params?: { projectId?: string }) => {
    if (method === "projects.list") return [first, other];
    if (params?.projectId === first.id || params?.projectId === other.id)
      throw new Error("Project list failed");
    return [];
  });
  await expect(host.whenLocalHostIndexed()).rejects.toThrow("Project list failed");
  expect(host.localHostIndexed()).toBe(false);
});

it("notifies localHost subscribers when whenLocalHostIndexed completes on an empty Host", async () => {
  const { state, host } = await load();
  request.mockResolvedValue([]);
  const listener = vi.fn();
  const stop = state.subscribeLocalHost(listener);
  try {
    expect(host.localHostIndexed()).toBe(false);
    await host.whenLocalHostIndexed();
    expect(host.localHostIndexed()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  } finally {
    stop();
  }
});

it("stops repeating projects.open after a non-transient refusal while still retrying transient errors", async () => {
  const { host } = await load();
  let folders = ["/work/refused", "/work/transient"];
  const listeners = new Set<() => void>();
  let transientCalls = 0;
  request.mockImplementation(async (_machine, method, params?: { cwd?: string }) => {
    if (method === "projects.list" || method === "sessions.list") return [];
    if (method === "projects.open" && params?.cwd === "/work/refused")
      throw new Error(
        "Host rejected request: [COMMAND_INVALID] Choose an absolute directory path on the host",
      );
    if (method === "projects.open" && params?.cwd === "/work/transient") {
      transientCalls += 1;
      if (transientCalls === 1) throw new Error("RPC_WS_DEADLINE: Host did not answer in time");
      return { id: "transient-id", cwd: "/work/transient", name: "transient" };
    }
    return [];
  });
  const stop = host.startLocalHostIndex(
    () => folders,
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  );
  try {
    await vi.waitFor(() =>
      expect(request.mock.calls.filter(([, method]) => method === "projects.open")).toHaveLength(2),
    );
    // Subsequent shell updates do not re-open the refused folder, while retrying the transient one.
    listeners.forEach((listener) => listener());
    await vi.waitFor(() => expect(transientCalls).toBe(2));
    listeners.forEach((listener) => listener());
    await Promise.resolve();
    const openCwds = request.mock.calls
      .filter(([, method]) => method === "projects.open")
      .map(([, , params]) => (params as { cwd: string }).cwd);
    expect(openCwds.filter((cwd) => cwd === "/work/refused")).toHaveLength(1);

    // Closing and reopening the folder forgets the refusal so it can be tried once again.
    folders = ["/work/transient"];
    listeners.forEach((listener) => listener());
    folders = ["/work/refused", "/work/transient"];
    listeners.forEach((listener) => listener());
    await vi.waitFor(() =>
      expect(
        request.mock.calls.filter(
          ([, method, params]) =>
            method === "projects.open" && (params as { cwd?: string })?.cwd === "/work/refused",
        ),
      ).toHaveLength(2),
    );
  } finally {
    stop();
  }
});
