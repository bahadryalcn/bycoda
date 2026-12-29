import { expect, it, vi } from "vitest";
import type { StoreMutationTopic } from "../store-db";
import { HostStore } from "../store";
import { commitLayout } from "../session-folders/storage";
import { branchCache } from "../git/git-actions";
import type { HostStreamTarget } from "../transport/ws/subscriptions";
import { PullRequestRefreshRings } from "../pull-requests/refresh-ring";
import { createSubscriptionsRuntime } from "./subscriptions";

const conversationDelegation = { communication: { subscribeMessageChanges: () => () => {} } };
const subscribeMutationTopics = () => () => undefined;

it("does not refresh sibling session streams when another session of the project changes", () => {
  const versions = { project: 1, scope: 1, a: 1, b: 1 };
  let notify!: () => void;
  const store = {
    environmentId: "env",
    attachmentDir: "attachments",
    db: { subscribeMutationTopics },
    projectVersion: () => versions.project,
    versions: {
      scope: () => versions.scope,
      session: (id: string) => (id === "a" ? versions.a : versions.b),
    },
    subscribeChanges: (listener: () => void) => {
      notify = listener;
      return () => undefined;
    },
    subscribeLiveChanges: () => () => undefined,
    subscribeAuthorityChanges: () => () => undefined,
    subscribeAuthorizationChanges: () => () => undefined,
  };
  const noop = { onDelete: undefined, onChange: undefined };
  const runtime = createSubscriptionsRuntime({
    conversationDelegation,
    pullRequestWatches: {},
    pullRequests: {},
    engine: { store },
    tasks: noop,
    epics: noop,
    automations: noop,
    stewards: noop,
    hostNotes: noop,
    crews: { definitions: noop, agents: noop, runs: noop },
    desktop: { live: noop },
    signal: { notify: () => undefined },
    catalogs: noop,
  } as never);
  const invalidate = vi.spyOn(runtime.subscriptionHub, "invalidate");
  runtime.streamProjects.set("a", "p");
  runtime.streamProjects.set("b", "p");
  runtime.streamProjectVersions.set("p", 1);
  runtime.streamProjectScopes.set("p", 1);
  runtime.streamSessionVersions.set("a", 1);
  runtime.streamSessionVersions.set("b", 1);

  versions.a = 2; // "a" streams: its save moves its own version, nothing else
  notify();
  expect(invalidate).toHaveBeenCalledWith({ kind: "session", sessionId: "a" });
  expect(invalidate).not.toHaveBeenCalledWith({ kind: "session", sessionId: "b" });

  invalidate.mockClear();
  versions.project = 2; // list-visible change of "a"
  versions.a = 3;
  notify();
  expect(invalidate).toHaveBeenCalledWith({ kind: "project", projectId: "p" });
  expect(invalidate).not.toHaveBeenCalledWith({ kind: "session", sessionId: "b" });

  invalidate.mockClear();
  versions.project = 3; // unattributed change inside the project
  versions.scope = 2;
  notify();
  expect(invalidate).toHaveBeenCalledWith({ kind: "session", sessionId: "b" });
  runtime.unsubscribeChanges();
});

it("prunes stream version entries of retired targets on the aging timer, not only on the next load", () => {
  vi.useFakeTimers();
  try {
    const store = {
      environmentId: "env",
      attachmentDir: "attachments",
      db: { subscribeMutationTopics },
      projectVersion: () => 1,
      versions: { scope: () => 1, session: () => 1 },
      subscribeChanges: () => () => undefined,
      subscribeLiveChanges: () => () => undefined,
      subscribeAuthorityChanges: () => () => undefined,
      subscribeAuthorizationChanges: () => () => undefined,
    };
    const noop = { onDelete: undefined, onChange: undefined };
    const runtime = createSubscriptionsRuntime({
      conversationDelegation,
      pullRequestWatches: {},
      pullRequests: {},
      engine: { store },
      tasks: noop,
      epics: noop,
      automations: noop,
      stewards: noop,
      hostNotes: noop,
      crews: { definitions: noop, agents: noop, runs: noop },
      desktop: { live: noop },
      signal: { notify: () => undefined },
      catalogs: noop,
    } as never);
    // Entries of a session and project no open stream targets any more.
    runtime.streamProjects.set("gone", "gone-project");
    runtime.streamSessionVersions.set("gone", 1);
    runtime.streamProjectVersions.set("gone-project", 1);
    runtime.streamProjectScopes.set("gone-project", 1);

    vi.advanceTimersByTime(5_000);

    expect(runtime.streamProjects.has("gone")).toBe(false);
    expect(runtime.streamSessionVersions.has("gone")).toBe(false);
    expect(runtime.streamProjectVersions.has("gone-project")).toBe(false);
    expect(runtime.streamProjectScopes.has("gone-project")).toBe(false);
    runtime.unsubscribeChanges();
  } finally {
    vi.useRealTimers();
  }
});

type DirectoryProject = { id: string; cwd: string; name: string; registered: boolean };
function environmentRuntime(layoutStore?: HostStore) {
  const state = {
    projects: [{ id: "a", cwd: "/a", name: "A", registered: true }] as DirectoryProject[],
    privacyReady: true,
    sessions: [] as { id: string; title: string }[],
    settled: new Set<string>(),
    sessionProjects: new Map<string, string>(),
    /** The fresh desktop snapshots; moves only when one ages out or arrives. */
    freshClients: '["desktop"]',
    listCalls: 0,
  };
  const live: {
    onChange?: (sessionIds: string[]) => void;
    onSourceChange?: () => void;
    onDirectoryChange?: () => void;
    groupLock: { access: () => unknown };
    freshDirectoryClients: () => string;
    projectDirectory: () => unknown;
  } = {
    groupLock: { access: () => ({ groupIds: new Set<string>(), hiddenList: false }) },
    freshDirectoryClients: () => state.freshClients,
    projectDirectory: () => ({
      version: 1,
      privacyReady: state.privacyReady,
      groups: [],
      projects: state.privacyReady ? [...state.projects] : [],
    }),
  };
  const store = {
    environmentId: "env",
    attachmentDir: "attachments",
    db: {
      subscribeMutationTopics,
      outsideScope: async (run: () => unknown) => await run(),
      // The environment snapshot reads the provider defaults revision in a read scope.
      readScope: async (run: () => unknown) => await run(),
      prepare: () => ({
        get: async (id: string) => {
          const projectId = state.sessionProjects.get(id);
          return projectId === undefined ? undefined : { project_id: projectId };
        },
        // The directory overlay finds no session layout stored on this Host.
        all: async () => [],
      }),
    },
    directoryProjects: async () =>
      state.projects.map(({ registered: _registered, ...project }) => project),
    project: async (id: string) => {
      const project = state.projects.find((entry) => entry.id === id);
      if (!project) throw new Error("Project not found");
      return project;
    },
    projectVersion: () => 1,
    versions: { scope: () => 1, session: () => 1 },
    subscribeChanges: () => () => undefined,
    subscribeLiveChanges: () => () => undefined,
    subscribeAuthorityChanges: () => () => undefined,
    subscribeAuthorizationChanges: () => () => undefined,
  };
  const lifecycleStore: { onSettledChange?: () => void } = {};
  const rings = new PullRequestRefreshRings({ streamId: "stream-1", now: () => 5 });
  const pullRequests: {
    onRefresh?: (projectId: string) => void;
    refreshSnapshot: (projectId: string) => unknown;
  } = { refreshSnapshot: (projectId) => rings.snapshot(projectId) };
  rings.onRefresh = (projectId) => pullRequests.onRefresh?.(projectId);
  const noop = { onDelete: undefined, onChange: undefined };
  const runtime = createSubscriptionsRuntime({
    conversationDelegation,
    engine: { store: layoutStore ?? store },
    pullRequestWatches: {},
    pullRequests,
    tasks: noop,
    epics: noop,
    automations: noop,
    stewards: noop,
    hostNotes: noop,
    crews: { definitions: noop, agents: noop, runs: noop },
    projectsService: {
      list: async () => {
        state.listCalls++;
        return state.projects.map((p) => ({ id: p.id, cwd: p.cwd, name: p.name }));
      },
    },
    projectSessionList: async () => ({
      etag: state.sessions.map((session) => session.title).join(),
      list: state.sessions,
    }),
    projectSessionRows: async (_projectId: string, rows: string) => {
      const list = state.sessions.filter(
        (session) => state.settled.has(session.id) === (rows === "settled"),
      );
      return { etag: list.map((session) => session.id).join(), list };
    },
    accountPlatform: { lifecycleStore },
    desktop: { live },
    sessionRead: async (_id: unknown, run: () => unknown) => await run(),
    signal: { notify: () => undefined },
    catalogs: noop,
  } as never);
  const events: {
    subscriptionId: string;
    kind: string;
    data?: any;
    revision?: number;
    baseRevision?: number;
    cursor: { epoch: string; sequence: number };
  }[] = [];
  const owner = {
    connectionId: "connection",
    principalId: "principal",
    authorized: async () => true,
    send: (event: { params: (typeof events)[number] }) => {
      events.push(event.params);
      return true;
    },
  };
  const open = (
    subscriptionId = "s",
    cursor?: { epoch: string; sequence: number },
    target: HostStreamTarget = { kind: "environment" },
  ) => {
    const opened = runtime.subscriptionHub.open(owner, {
      subscriptionId,
      target,
      ...(cursor ? { cursor } : {}),
    });
    opened.activate();
  };
  return { runtime, state, live, events, open, rings, pullRequests, lifecycleStore };
}

it("publishes the whole project directory on the environment stream and keeps the legacy projects field", async () => {
  vi.useFakeTimers();
  try {
    const { runtime, events, open } = environmentRuntime();
    open();
    await vi.advanceTimersByTimeAsync(500);
    expect(events).toHaveLength(1);
    expect(events[0]!.kind).toBe("snapshot");
    expect(events[0]!.data.projects).toEqual([{ id: "a", cwd: "/a", name: "A" }]);
    expect(events[0]!.data.providerDefaultsVersion).toBe(0);
    expect(events[0]!.data.directory).toEqual({
      version: 1,
      privacyReady: true,
      groups: [],
      projects: [{ id: "a", cwd: "/a", name: "A", registered: true }],
    });
    runtime.subscriptionHub.close();
    runtime.unsubscribeChanges();
  } finally {
    vi.useRealTimers();
  }
});

it("pushes a committed layout to an open environment stream without a desktop heartbeat", async () => {
  const store = new HostStore(":memory:");
  const project = await store.addProject(process.cwd(), "A");
  const { runtime, state, events, open } = environmentRuntime(store);
  try {
    state.projects = [{ id: project.id, name: "A", cwd: project.cwd, registered: true }];
    open();
    await vi.waitFor(() => expect(events).toHaveLength(1));
    const invalidate = vi.spyOn(runtime.subscriptionHub, "invalidate");
    const folder = { id: "f", name: "Folder", sessionIds: [] };
    const create = () =>
      commitLayout(
        store,
        project.id,
        "create",
        {
          kind: "edit",
          edits: [{ kind: "create", folder }],
        },
        true,
        async () => {},
      );
    await store.transaction(async () => {
      await create();
      expect(invalidate).not.toHaveBeenCalled();
    });
    await vi.waitFor(() =>
      expect(events.at(-1)?.data.directory.projects[0].sessionLayout).toMatchObject({
        folders: [folder],
      }),
    );
    await create();
    expect(invalidate.mock.calls).toEqual([[{ kind: "environment" }]]);
  } finally {
    runtime.subscriptionHub.close();
    runtime.unsubscribeChanges();
    await store.close();
  }
});

it("pushes desktop directory changes, removals and privacy loss without a session change", async () => {
  vi.useFakeTimers();
  try {
    const { runtime, state, live, events, open } = environmentRuntime();
    open();
    await vi.advanceTimersByTimeAsync(500);
    state.projects = [];
    live.onDirectoryChange!();
    await vi.advanceTimersByTimeAsync(500);
    expect(events.at(-1)!.data.directory.projects).toEqual([]);
    state.projects = [{ id: "b", cwd: "/b", name: "B", registered: true }];
    state.privacyReady = false;
    live.onDirectoryChange!();
    await vi.advanceTimersByTimeAsync(500);
    expect(events.at(-1)!.data.directory).toMatchObject({ privacyReady: false, projects: [] });
    expect(events.map((event) => event.cursor.sequence)).toEqual([1, 2, 3]);
    runtime.subscriptionHub.close();
    runtime.unsubscribeChanges();
  } finally {
    vi.useRealTimers();
  }
});

it("re-reads an open environment stream when a desktop snapshot ages out", async () => {
  vi.useFakeTimers();
  try {
    const { runtime, state, events, open } = environmentRuntime();
    open();
    await vi.advanceTimersByTimeAsync(500);
    state.privacyReady = false; // the desktop heartbeat went stale; no commit announces it
    state.freshClients = "[]";
    await vi.advanceTimersByTimeAsync(30_000);
    expect(events.at(-1)!.data.directory.privacyReady).toBe(false);
    runtime.subscriptionHub.close();
    runtime.unsubscribeChanges();
  } finally {
    vi.useRealTimers();
  }
});

it("does not reload an open environment stream on the aging timer while no snapshot ages out", async () => {
  vi.useFakeTimers();
  try {
    const { runtime, state, events, open } = environmentRuntime();
    open();
    await vi.advanceTimersByTimeAsync(500);
    expect(state.listCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state.listCalls).toBe(1);
    expect(events).toHaveLength(1);
    // A snapshot crossing the stale threshold still reloads once, then settles again.
    state.freshClients = "[]";
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state.listCalls).toBe(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state.listCalls).toBe(2);
    runtime.subscriptionHub.close();
    runtime.unsubscribeChanges();
  } finally {
    vi.useRealTimers();
  }
});

it("routes registry, crew, watch and session storage changes", async ({ onTestFinished }) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  let notify!: () => void;
  let notifyTopics!: (topics: ReadonlySet<StoreMutationTopic>) => void;
  const store = {
    environmentId: "env",
    attachmentDir: "attachments",
    db: {
      subscribeMutationTopics: (listener: typeof notifyTopics) => {
        notifyTopics = listener;
        return () => undefined;
      },
    },
    projectRegistryVersion: 1,
    projectVersion: () => 1,
    versions: { scope: () => 1, session: () => 1 },
    subscribeChanges: (listener: () => void) => {
      notify = listener;
      return () => undefined;
    },
    subscribeLiveChanges: () => () => undefined,
    subscribeAuthorityChanges: () => () => undefined,
    subscribeAuthorizationChanges: () => () => undefined,
  };
  const noop = { onDelete: undefined, onChange: undefined };
  const notifyWatch = vi.fn();
  const pullRequestWatches = { onChange: notifyWatch };
  const runtime = createSubscriptionsRuntime({
    conversationDelegation,
    engine: { store },
    tasks: noop,
    epics: noop,
    automations: noop,
    stewards: noop,
    hostNotes: noop,
    crews: { definitions: noop, agents: noop, runs: noop },
    desktop: { live: noop },
    signal: { notify: () => undefined },
    catalogs: noop,
    pullRequestWatches,
    pullRequests: {},
  } as never);
  onTestFinished(() => runtime.unsubscribeChanges());
  const invalidate = vi.spyOn(runtime.subscriptionHub, "invalidate");
  const project = { kind: "project", projectId: "p" } as const;
  const session = { kind: "session", sessionId: "a" } as const;
  const models = { kind: "models", projectId: "p" } as const;
  vi.spyOn(runtime.subscriptionHub, "targets").mockReturnValue([
    project,
    session,
    models,
    { kind: "environment" },
  ]);
  runtime.streamProjects.set("a", "p");
  runtime.streamProjectVersions.set("p", 1);
  runtime.streamProjectScopes.set("p", 1);
  runtime.streamSessionVersions.set("a", 1);

  notify(); // A checkpoint or a write to an unrelated table.
  expect(invalidate).not.toHaveBeenCalled();

  store.projectRegistryVersion++;
  notify();
  expect(invalidate.mock.calls).toEqual([[{ kind: "environment" }]]);
  invalidate.mockClear();

  notifyTopics(new Set(["providerDefaults"]));
  expect(invalidate.mock.calls).toEqual([[{ kind: "environment" }]]);
  invalidate.mockClear();

  notifyTopics(new Set(["projects"]));
  await vi.advanceTimersByTimeAsync(250);
  expect(invalidate.mock.calls).toEqual([[{ kind: "environment" }], [project], [models]]);
  invalidate.mockClear();

  notifyTopics(new Set(["crewRuns"]));
  expect(invalidate.mock.calls).toEqual([[project]]);
  invalidate.mockClear();

  pullRequestWatches.onChange();
  expect(notifyWatch).toHaveBeenCalledOnce();
  expect(invalidate.mock.calls).toEqual([[project]]);
  invalidate.mockClear();

  branchCache.clear();
  expect(invalidate.mock.calls).toEqual([[project]]);
  invalidate.mockClear();

  notifyTopics(new Set(["sessionStorage"]));
  expect(invalidate.mock.calls).toEqual([[project], [session]]);
});

it("replays a missed directory change to a reconnecting cursor", async () => {
  vi.useFakeTimers();
  try {
    const { runtime, state, live, events, open } = environmentRuntime();
    open("first");
    await vi.advanceTimersByTimeAsync(500);
    const cursor = events[0]!.cursor;
    runtime.subscriptionHub.closeSubscription("connection", "first");
    state.projects = [];
    live.onDirectoryChange!();
    events.length = 0;
    open("second", cursor);
    await vi.advanceTimersByTimeAsync(500);
    expect(events.at(-1)!.data.directory.projects).toEqual([]);
    runtime.subscriptionHub.close();
    runtime.unsubscribeChanges();
  } finally {
    vi.useRealTimers();
  }
});

it("streams a delta project target as changed rows and keeps the plain target a full snapshot", async () => {
  vi.useFakeTimers();
  try {
    const { runtime, state, events, open } = environmentRuntime();
    state.sessions = [
      { id: "a", title: "a" },
      { id: "b", title: "b" },
      { id: "c", title: "c" },
    ];
    open("delta", undefined, { kind: "project", projectId: "p", delta: true });
    open("plain", undefined, { kind: "project", projectId: "p" });
    await vi.advanceTimersByTimeAsync(500);
    const delta = () => events.filter((event) => event.subscriptionId === "delta");
    const plain = () => events.filter((event) => event.subscriptionId === "plain");
    expect(delta()).toHaveLength(1);
    expect(delta()[0]).toMatchObject({ kind: "snapshot", data: { sessions: state.sessions } });
    expect(plain()[0]).toMatchObject({ kind: "snapshot", data: { sessions: state.sessions } });
    for (const [id, event] of [
      ["delta", delta()[0]!],
      ["plain", plain()[0]!],
    ] as const)
      runtime.subscriptionHub.acknowledge("connection", id, event.cursor);

    // "c" streams: it changes and moves to the front.
    state.sessions = [{ id: "c", title: "c streaming" }, state.sessions[0]!, state.sessions[1]!];
    runtime.subscriptionHub.invalidate({ kind: "project", projectId: "p" });
    await vi.advanceTimersByTimeAsync(500);
    expect(delta()).toHaveLength(2);
    expect(delta()[1]).toMatchObject({
      kind: "delta",
      baseRevision: delta()[0]!.revision,
      data: { etag: "c streaming,a,b", sessions: [{ id: "c", title: "c streaming" }], head: ["c"] },
    });
    expect(plain().at(-1)).toMatchObject({ kind: "snapshot", data: { sessions: state.sessions } });

    // A commit that leaves the list as it was sends nothing.
    runtime.subscriptionHub.acknowledge("connection", "delta", delta()[1]!.cursor);
    runtime.subscriptionHub.invalidate({ kind: "project", projectId: "p" });
    await vi.advanceTimersByTimeAsync(500);
    expect(delta()).toHaveLength(2);
    runtime.subscriptionHub.close();
    runtime.unsubscribeChanges();
  } finally {
    vi.useRealTimers();
  }
});

it("wakes only session streams for a live save, without the environment or global refresh", () => {
  let live!: () => void;
  const versions = { a: 1, b: 1 };
  const store = {
    environmentId: "env",
    attachmentDir: "attachments",
    db: { subscribeMutationTopics },
    projectVersion: () => 1,
    versions: { scope: () => 1, session: (id: string) => (id === "a" ? versions.a : versions.b) },
    subscribeChanges: () => () => undefined,
    subscribeLiveChanges: (listener: () => void) => {
      live = listener;
      return () => undefined;
    },
    subscribeAuthorityChanges: () => () => undefined,
    subscribeAuthorizationChanges: () => () => undefined,
  };
  const noop = { onDelete: undefined, onChange: undefined };
  const runtime = createSubscriptionsRuntime({
    conversationDelegation,
    pullRequestWatches: {},
    pullRequests: {},
    engine: { store },
    tasks: noop,
    epics: noop,
    automations: noop,
    stewards: noop,
    hostNotes: noop,
    crews: { definitions: noop, agents: noop, runs: noop },
    desktop: { live: noop },
    signal: { notify: () => undefined },
    catalogs: noop,
  } as never);
  const invalidate = vi.spyOn(runtime.subscriptionHub, "invalidate");
  runtime.streamProjects.set("a", "p");
  runtime.streamProjectScopes.set("p", 1);
  runtime.streamSessionVersions.set("a", 1);
  runtime.streamSessionVersions.set("b", 1);

  live(); // nothing moved: no wake
  expect(invalidate).not.toHaveBeenCalled();

  versions.a = 2;
  live();
  expect(invalidate.mock.calls).toEqual([[{ kind: "session", sessionId: "a" }]]);
  runtime.unsubscribeChanges();
});

it("loads a stream at most about four times a second however fast it is woken", async () => {
  vi.useFakeTimers();
  try {
    const { runtime, state, events, open } = environmentRuntime();
    state.sessions = [{ id: "a", title: "a 0" }];
    open("plain", undefined, { kind: "project", projectId: "p" });
    await vi.advanceTimersByTimeAsync(300);
    expect(events).toHaveLength(1);
    const before = events.length;
    for (let step = 1; step <= 20; step++) {
      state.sessions = [{ id: "a", title: `a ${step}` }];
      runtime.subscriptionHub.invalidate({ kind: "project", projectId: "p" });
      runtime.subscriptionHub.acknowledge("connection", "plain", events.at(-1)!.cursor);
      await vi.advanceTimersByTimeAsync(50);
    }
    expect(events.length - before).toBeLessThanOrEqual(5); // 20 wakes in 1 s
    expect(events.length - before).toBeGreaterThanOrEqual(3);
    await vi.advanceTimersByTimeAsync(500);
    expect(events.at(-1)).toMatchObject({ data: { sessions: [{ title: "a 20" }] } });
    runtime.subscriptionHub.close();
    runtime.unsubscribeChanges();
  } finally {
    vi.useRealTimers();
  }
});

it("streams a project's pull request refresh ring and reloads it when that project changes", async () => {
  vi.useFakeTimers();
  try {
    const { runtime, events, open, rings, pullRequests } = environmentRuntime();
    const ref = { host: "github.com" as const, repo: "acme/app", number: 1 };
    open("prs", undefined, { kind: "pullRequests", projectId: "a" });
    await vi.advanceTimersByTimeAsync(300);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: "snapshot",
      data: { streamId: "stream-1", revision: 0, changes: [], notices: [] },
    });
    rings.change("a", ref, "poll", ["snapshot", "checks"]);
    runtime.subscriptionHub.acknowledge("connection", "prs", events.at(-1)!.cursor);
    await vi.advanceTimersByTimeAsync(500);
    expect(events.at(-1)).toMatchObject({
      data: {
        revision: 1,
        changes: [
          { seq: 1, key: "github.com/acme/app#1", reason: "poll", parts: ["snapshot", "checks"] },
        ],
      },
    });
    // Another project's change does not reload this stream.
    const count = events.length;
    rings.change("b", ref, "mutation", ["detail"]);
    runtime.subscriptionHub.acknowledge("connection", "prs", events.at(-1)!.cursor);
    await vi.advanceTimersByTimeAsync(500);
    expect(events).toHaveLength(count);
    // A project this Host does not have streams nothing.
    open("gone", undefined, { kind: "pullRequests", projectId: "missing" });
    await vi.advanceTimersByTimeAsync(500);
    expect(
      events.some((event) => event.subscriptionId === "gone" && event.kind === "snapshot"),
    ).toBe(false);
    runtime.subscriptionHub.close();
    runtime.unsubscribeChanges();
    expect(pullRequests.onRefresh).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

it("streams the active rows and drops one when only its lifecycle changes", async () => {
  vi.useFakeTimers();
  try {
    const { runtime, state, events, open, lifecycleStore } = environmentRuntime();
    state.sessions = [
      { id: "s1", title: "One" },
      { id: "s2", title: "Two" },
    ];
    const target = { kind: "project", projectId: "a", delta: true } as const;
    open("active", undefined, { ...target, rows: "active" });
    open("all", undefined, target);
    await vi.advanceTimersByTimeAsync(500);
    const of = (id: string) => events.filter((event) => event.subscriptionId === id);
    expect(of("active")[0]!.data.sessions).toHaveLength(2);

    state.settled.add("s1");
    lifecycleStore.onSettledChange!();
    await vi.advanceTimersByTimeAsync(500);
    expect(of("active").at(-1)).toMatchObject({ kind: "delta", data: { removed: ["s1"] } });
    expect(of("all")).toHaveLength(1);

    // Privacy changes name only the project and must reach both streams.
    runtime.subscriptionHub.resnapshot({ kind: "project", projectId: "a" });
    expect(of("active").at(-1)!.kind).toBe("resync-required");
    expect(of("all").at(-1)!.kind).toBe("resync-required");
    runtime.subscriptionHub.close();
    runtime.unsubscribeChanges();
    expect(lifecycleStore.onSettledChange).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});
