// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import {
  applyRemoteConnection,
  notifyRemoteRecovered,
  recordRemoteConnection,
  resetRemoteHealth,
} from "./remoteHealth";
import { focusMachine } from "./machineFocus";
import { saveRemoteAutoReconnect } from "../../settings/model/settings";
import { bindMachineEnvironment, invalidateConnection } from "./remoteLifecycle";
import { cachedRemoteCapabilities, remoteRequest } from "./connections";
import {
  MachineChannelStreamError,
  acquireRemoteHostRuntime,
  resetRemoteMachineChannelsForTests,
  subscribeRemoteMachineChannel,
} from "./remoteMachineChannel";
import { createTauriHostConnection } from "../../../platform/tauri/hostConnection";
import type {
  ManagedHostConnectionPort,
  ManagedHostEvent,
} from "../../../shared/lib/host-runtime/ports";

vi.mock("./connections", () => ({
  remoteRequest: vi.fn(),
  cachedRemoteCapabilities: vi.fn(() => undefined),
  mayStartTunnel: vi.fn(() => true),
}));
vi.mock("../../../platform/tauri/hostConnection", () => ({ createTauriHostConnection: vi.fn() }));

it("does not let a late short refresh replace a newer delivered response", async () => {
  vi.useFakeTimers();
  const replies: ((value: unknown) => void)[] = [];
  vi.mocked(remoteRequest).mockImplementation(
    () => new Promise((resolve) => replies.push(resolve)),
  );
  const stopFirst = subscribeRemoteMachineChannel(
    "ordered",
    { sessions: [{ sessionId: "a", revision: 1 }] },
    vi.fn(),
  );
  await vi.advanceTimersByTimeAsync(0);
  const listener = vi.fn();
  const stopNext = subscribeRemoteMachineChannel(
    "ordered",
    { sessions: [{ sessionId: "b", revision: 1 }] },
    listener,
  );
  const reply = {
    instanceId: "boot",
    sessions: [],
    projects: [],
    reset: false,
    checkedSessions: ["a", "b"],
    checkedProjects: [],
  };
  replies[0](reply);
  await vi.advanceTimersByTimeAsync(0);
  expect(replies).toHaveLength(3);
  replies[2]({ ...reply, sequenceTag: "newer" });
  await vi.advanceTimersByTimeAsync(0);
  replies[1]({ ...reply, sequenceTag: "older" });
  await vi.advanceTimersByTimeAsync(0);
  expect(listener).toHaveBeenCalledOnce();
  expect(listener.mock.lastCall?.[0]).toMatchObject({ sequenceTag: "newer" });
  stopFirst();
  stopNext();
});

it("delivers changed demand without waiting for an unrelated held poll", async () => {
  vi.useFakeTimers();
  let release!: (value: unknown) => void;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const reply = {
    instanceId: "boot",
    reset: false,
    sessions: [],
    projects: [],
    checkedSessions: ["new"],
    checkedProjects: [],
  };
  vi.mocked(remoteRequest).mockImplementation((_machine, _method, params) =>
    params?.waitMs === 0 ? (Promise.resolve(reply) as never) : (held as never),
  );
  const stopFirst = subscribeRemoteMachineChannel(
    "changed-demand",
    { sessions: [{ sessionId: "old", revision: 1 }] },
    vi.fn(),
  );
  await vi.advanceTimersByTimeAsync(0);
  const listener = vi.fn();
  const stopNext = subscribeRemoteMachineChannel(
    "changed-demand",
    { sessions: [{ sessionId: "new", revision: 2 }] },
    listener,
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.mocked(remoteRequest).mock.calls[1]?.[2]).toMatchObject({
    waitMs: 0,
    sessions: [
      { sessionId: "old", revision: 1 },
      { sessionId: "new", revision: 2 },
    ],
  });
  expect(listener).toHaveBeenCalledOnce();
  // The old response is obsolete and must not replace the immediately refreshed state.
  release({ ...reply, checkedSessions: ["old"], reset: true });
  await Promise.resolve();
  await Promise.resolve();
  expect(listener).toHaveBeenCalledOnce();
  stopFirst();
  stopNext();
});

it("only requests inline bodies for currently visible demand while keeping hidden revision subscriptions", async () => {
  vi.useFakeTimers();
  vi.mocked(remoteRequest).mockResolvedValue({
    instanceId: "boot",
    reset: false,
    sessions: [],
    projects: [],
  });
  let visible = true;
  const stopVisible = subscribeRemoteMachineChannel(
    "inline-visibility",
    () => ({ inlineSync: visible, sessions: [{ sessionId: "visible", revision: 4 }] }),
    vi.fn(),
  );
  const stopHidden = subscribeRemoteMachineChannel(
    "inline-visibility",
    { inlineSync: false, sessions: [{ sessionId: "hidden", revision: 9 }] },
    vi.fn(),
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.mocked(remoteRequest).mock.lastCall?.[2]).toMatchObject({
    inlineSync: true,
    inlineSessionIds: ["visible"],
    sessions: [
      { sessionId: "visible", revision: 4 },
      { sessionId: "hidden", revision: 9 },
    ],
  });
  visible = false;
  await vi.advanceTimersByTimeAsync(1_000);
  const last = vi.mocked(remoteRequest).mock.lastCall?.[2];
  expect(last).not.toHaveProperty("inlineSync");
  expect(last).toMatchObject({
    sessions: [
      { sessionId: "visible", revision: 4 },
      { sessionId: "hidden", revision: 9 },
    ],
  });
  stopVisible();
  stopHidden();
});

it("does not verify a subscriber omitted from the current native scheduling round", async () => {
  vi.useFakeTimers();
  vi.mocked(remoteRequest).mockResolvedValue({
    instanceId: "boot",
    reset: false,
    sessions: [],
    projects: [],
    checkedSessions: ["active"],
    checkedProjects: [],
  });
  const active = vi.fn();
  const background = vi.fn();
  const stopActive = subscribeRemoteMachineChannel(
    "scope",
    { sessions: [{ sessionId: "active", revision: 1 }] },
    active,
  );
  const stopBackground = subscribeRemoteMachineChannel(
    "scope",
    { projects: [{ projectId: "background" }] },
    background,
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(active).toHaveBeenCalledOnce();
  expect(background).not.toHaveBeenCalled();
  vi.mocked(remoteRequest).mockResolvedValue({
    instanceId: "boot",
    reset: true,
    sessions: [],
    projects: [],
    checkedSessions: ["active"],
    checkedProjects: [],
  });
  await vi.advanceTimersByTimeAsync(100);
  expect(background).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reset: true }));
  stopActive();
  stopBackground();
});

it("remembers recently active projects after their visible session unsubscribes", async () => {
  vi.useFakeTimers();
  vi.mocked(remoteRequest).mockResolvedValue({
    instanceId: "boot",
    reset: false,
    sessions: [],
    projects: [],
  });
  const rail = subscribeRemoteMachineChannel("recent", { projects: [{ projectId: "p" }] }, vi.fn());
  const tab = subscribeRemoteMachineChannel(
    "recent",
    {
      sessions: [{ sessionId: "s", revision: 1 }],
      active: { projectId: "p", sessionId: "s", lastActiveAt: 20 },
    },
    vi.fn(),
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(remoteRequest).toHaveBeenLastCalledWith(
    "recent",
    "machine.changes",
    expect.objectContaining({
      activeSessions: [{ sessionId: "s", lastActiveAt: 20 }],
      activeProjects: [{ projectId: "p", lastActiveAt: 20 }],
    }),
  );
  tab();
  await vi.advanceTimersByTimeAsync(100);
  expect(remoteRequest).toHaveBeenLastCalledWith(
    "recent",
    "machine.changes",
    expect.objectContaining({
      sessions: [],
      activeProjects: [{ projectId: "p", lastActiveAt: 20 }],
    }),
  );
  const last = vi.mocked(remoteRequest).mock.calls.at(-1)?.[2];
  expect(last).not.toHaveProperty("activeSessions");
  rail();
});

it("supersedes a held pre-recovery poll at once and discards its late result without moving the cursor", async () => {
  vi.useFakeTimers();
  bindMachineEnvironment("snapshot", "snapshot-env");
  const finishes: ((value: unknown) => void)[] = [];
  vi.mocked(remoteRequest).mockImplementation(
    () => new Promise((resolve) => finishes.push(resolve)),
  );
  const listener = vi.fn();
  const stop = subscribeRemoteMachineChannel(
    "snapshot",
    {
      sessions: [{ sessionId: "s", revision: 10 }],
      projects: [{ projectId: "p", known: "old" }],
    },
    listener,
  );
  await vi.advanceTimersByTimeAsync(0);
  notifyRemoteRecovered("unrelated-env");
  notifyRemoteRecovered("snapshot-env");
  await vi.advanceTimersByTimeAsync(0);
  // The snapshot poll starts while the old one is still held.
  expect(remoteRequest).toHaveBeenCalledTimes(2);
  expect(remoteRequest).toHaveBeenLastCalledWith(
    "snapshot",
    "machine.changes",
    expect.objectContaining({
      sessions: [{ sessionId: "s", revision: 0 }],
      projects: [{ projectId: "p" }],
    }),
  );
  expect(vi.mocked(remoteRequest).mock.calls[1][2]).not.toHaveProperty("instanceId");
  // The abandoned poll settles late: nothing is delivered, no third poll starts and
  // it neither adopts its host instance nor ends the new poll's ownership.
  finishes[0]({ instanceId: "stale", sessions: [], projects: [], reset: false });
  await vi.advanceTimersByTimeAsync(0);
  expect(listener).not.toHaveBeenCalled();
  expect(remoteRequest).toHaveBeenCalledTimes(2);
  finishes[1]({ instanceId: "new", sessions: [], projects: [], reset: false });
  await vi.advanceTimersByTimeAsync(0);
  expect(listener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reset: true }));
  await vi.advanceTimersByTimeAsync(100);
  expect(remoteRequest).toHaveBeenCalledTimes(3);
  expect(vi.mocked(remoteRequest).mock.calls[2][2]).toMatchObject({ instanceId: "new" });
  stop();
});

it("ignores a late failure of a superseded poll", async () => {
  vi.useFakeTimers();
  bindMachineEnvironment("superseded", "superseded-env");
  const settles: { resolve(value: unknown): void; reject(error: unknown): void }[] = [];
  vi.mocked(remoteRequest).mockReset();
  vi.mocked(remoteRequest).mockImplementation(
    () => new Promise((resolve, reject) => settles.push({ resolve, reject })),
  );
  const listener = vi.fn();
  const onError = vi.fn();
  const stop = subscribeRemoteMachineChannel(
    "superseded",
    { sessions: [{ sessionId: "s", revision: 10 }] },
    listener,
    onError,
  );
  await vi.advanceTimersByTimeAsync(0);
  notifyRemoteRecovered("superseded-env");
  await vi.advanceTimersByTimeAsync(0);
  expect(remoteRequest).toHaveBeenCalledTimes(2);
  settles[0].reject(new Error("held poll dropped"));
  await vi.advanceTimersByTimeAsync(60_000);
  // No error surfaced, no failure back-off and no extra poll while the new one is held.
  expect(onError).not.toHaveBeenCalled();
  expect(remoteRequest).toHaveBeenCalledTimes(2);
  settles[1].resolve({ instanceId: "new", sessions: [], projects: [], reset: false });
  await vi.advanceTimersByTimeAsync(0);
  expect(listener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reset: true }));
  stop();
});

it.each(["recovered", "focus", "online", "visibilitychange"])(
  "wakes a failed control channel on %s without waiting for backoff",
  async (event) => {
    vi.useFakeTimers();
    vi.mocked(remoteRequest).mockReset();
    vi.mocked(remoteRequest)
      .mockRejectedValueOnce(new Error("host offline"))
      .mockImplementation(() => new Promise(() => {}));
    const listener = vi.fn();
    const stop = subscribeRemoteMachineChannel("wake", {}, listener);
    await vi.advanceTimersByTimeAsync(0);
    expect(remoteRequest).toHaveBeenCalledTimes(1);
    if (event === "recovered") notifyRemoteRecovered("env");
    else if (event === "visibilitychange") document.dispatchEvent(new Event(event));
    else window.dispatchEvent(new Event(event));
    // A focus wake runs over the next frames.
    await vi.advanceTimersByTimeAsync(100);
    expect(remoteRequest).toHaveBeenCalledTimes(2);
    // A wake while polling must not start another long-poll.
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(remoteRequest).toHaveBeenCalledTimes(2);
    stop();
    vi.mocked(remoteRequest).mockClear();
    notifyRemoteRecovered("env");
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(remoteRequest).not.toHaveBeenCalled();
  },
);

it("reports a shared poll failure to remaining consumers even if one error handler throws", async () => {
  vi.useFakeTimers();
  let reject!: (error: unknown) => void;
  vi.mocked(remoteRequest).mockImplementation(
    () =>
      new Promise((_resolve, fail) => {
        reject = fail;
      }),
  );
  const firstError = vi.fn(() => {
    throw new Error("consumer error");
  });
  const secondError = vi.fn();
  const removedError = vi.fn();
  const firstStop = subscribeRemoteMachineChannel(
    "m",
    { projects: [{ projectId: "p" }] },
    vi.fn(),
    firstError,
  );
  const secondStop = subscribeRemoteMachineChannel(
    "m",
    { sessions: [{ sessionId: "s", revision: 1 }] },
    vi.fn(),
    secondError,
  );
  const removedStop = subscribeRemoteMachineChannel("m", {}, vi.fn(), removedError);
  await vi.advanceTimersByTimeAsync(0);
  removedStop();
  const failure = new Error("host timeout");
  reject(failure);
  await Promise.resolve();
  await Promise.resolve();
  expect(firstError).toHaveBeenCalledWith(failure);
  expect(secondError).toHaveBeenCalledWith(failure);
  expect(removedError).not.toHaveBeenCalled();
  expect(remoteRequest).toHaveBeenCalledTimes(1);
  firstStop();
  secondStop();
});

afterEach(() => {
  resetRemoteMachineChannelsForTests();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.mocked(cachedRemoteCapabilities).mockReturnValue(undefined);
});

it("shares one machine long poll and unregisters the final consumer", async () => {
  vi.useFakeTimers();
  let finish!: (value: unknown) => void;
  vi.mocked(remoteRequest).mockImplementation((_machine, _method, params) => {
    if ((params as { sessions?: unknown[] }).sessions?.length === 0)
      return Promise.resolve(undefined);
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const first = vi.fn();
  const second = vi.fn();
  const stopFirst = subscribeRemoteMachineChannel(
    "m",
    { sessions: [{ sessionId: "a", revision: 4 }] },
    first,
  );
  const stopSecond = subscribeRemoteMachineChannel(
    "m",
    { projects: [{ projectId: "p", known: "e" }] },
    second,
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(remoteRequest).toHaveBeenCalledTimes(1);
  expect(remoteRequest).toHaveBeenCalledWith(
    "m",
    "machine.changes",
    expect.objectContaining({
      sessions: [{ sessionId: "a", revision: 4 }],
      projects: [{ projectId: "p", known: "e" }],
    }),
  );
  finish({
    instanceId: "boot",
    reset: false,
    sessions: [{ sessionId: "a", revision: 5 }],
    projects: [],
  });
  await Promise.resolve();
  expect(first).toHaveBeenCalledOnce();
  expect(second).toHaveBeenCalledOnce();
  stopFirst();
  stopSecond();
  await Promise.resolve();
  expect(remoteRequest).toHaveBeenCalledWith(
    "m",
    "machine.changes",
    expect.objectContaining({
      sessions: [],
      projects: [],
      waitMs: 0,
      subscriptionId: expect.any(String),
    }),
  );
});

it("marks a host restart as reset even when the server omitted the reset hint", async () => {
  vi.useFakeTimers();
  let finishes: ((value: unknown) => void)[] = [];
  vi.mocked(remoteRequest).mockImplementation(
    () => new Promise((resolve) => finishes.push(resolve)),
  );
  const listener = vi.fn();
  const stop = subscribeRemoteMachineChannel("m", { projects: [{ projectId: "p" }] }, listener);
  await vi.advanceTimersByTimeAsync(0);
  finishes.shift()!({
    instanceId: "one",
    reset: false,
    sessions: [],
    projects: [],
  });
  await Promise.resolve();
  await vi.advanceTimersByTimeAsync(100);
  finishes.shift()!({
    instanceId: "two",
    reset: false,
    sessions: [],
    projects: [],
  });
  await Promise.resolve();
  expect(listener.mock.calls[1]?.[0].reset).toBe(true);
  stop();
});

it("carries inline opt-in and delivers the same delta to independent subscribers", async () => {
  vi.useFakeTimers();
  let finish!: (value: unknown) => void;
  vi.mocked(remoteRequest).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const first = vi.fn();
  const second = vi.fn();
  const stopA = subscribeRemoteMachineChannel(
    "m",
    { inlineSync: true, sessions: [{ sessionId: "s", revision: 1 }] },
    first,
  );
  const stopB = subscribeRemoteMachineChannel(
    "m",
    { sessions: [{ sessionId: "s", revision: 2 }] },
    second,
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(remoteRequest).toHaveBeenCalledWith(
    "m",
    "machine.changes",
    expect.objectContaining({ inlineSync: true, sessions: [{ sessionId: "s", revision: 1 }] }),
  );
  const changes = {
    instanceId: "boot",
    reset: false,
    sessions: [{ sessionId: "s", revision: 2, sync: { kind: "delta", base: 1 } }],
    projects: [],
  };
  finish(changes);
  await Promise.resolve();
  expect(first).toHaveBeenCalledWith(changes);
  expect(second).toHaveBeenCalledWith(changes);
  stopA();
  stopB();
});

it("backs off while the host keeps answering nothing at once", async () => {
  vi.useFakeTimers();
  vi.mocked(remoteRequest).mockReset();
  vi.mocked(remoteRequest).mockResolvedValue({
    instanceId: "boot",
    reset: false,
    sessions: [],
    projects: [],
  });
  const stop = subscribeRemoteMachineChannel(
    "spin",
    { sessions: [{ sessionId: "s", revision: 1 }] },
    vi.fn(),
  );
  await vi.advanceTimersByTimeAsync(3_000);
  // 100 ms re-arms would poll ~30 times; the back-off caps it near one a second.
  expect(vi.mocked(remoteRequest).mock.calls.length).toBeLessThan(10);
  stop();
});

async function flushNative() {
  for (let index = 0; index < 25; index++) await Promise.resolve();
}
function nativeFixture(machineId: string) {
  const environmentId = `env-${machineId}`;
  bindMachineEnvironment(machineId, environmentId);
  vi.mocked(cachedRemoteCapabilities).mockReturnValue([
    "transport.ws.sessions.v2",
    "transport.ws.bulk.v2",
  ]);
  let listener: ((event: ManagedHostEvent) => void) | undefined;
  const stopListening = vi.fn();
  const port: ManagedHostConnectionPort = {
    listen: vi.fn(async (callback) => {
      listener = callback;
      return stopListening;
    }),
    attach: vi.fn(async () => {
      listener?.({ kind: "state", environmentId, generation: 1, phase: "ready" });
      return true;
    }),
    detach: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    bulk: vi.fn(async () => null),
    request: vi.fn(async (method, params) => ({
      generation: 1,
      result:
        method === "subscriptions.open"
          ? {
              subscriptionId: (params as { subscriptionId: string }).subscriptionId,
              streamId: `stream-${(params as { subscriptionId: string }).subscriptionId}`,
            }
          : { accepted: true },
    })),
  };
  vi.mocked(createTauriHostConnection).mockReturnValue(port);
  const calls = (method: string) =>
    vi.mocked(port.request).mock.calls.filter(([name]) => name === method);
  const emit = (
    kind: "session" | "project",
    id: string,
    data: unknown,
    sequence = 1,
    eventKind: "snapshot" | "delta" = "snapshot",
    /** Event revisions, when the data is not a session delta. */
    revisions?: { revision?: number; baseRevision?: number },
  ) => {
    const open = calls("subscriptions.open").findLast(([, params]) => {
      const target = (
        params as { target: { kind: string; sessionId?: string; projectId?: string } }
      ).target;
      return target.kind === kind && (target.sessionId ?? target.projectId) === id;
    });
    const subscriptionId = (open?.[1] as { subscriptionId: string })?.subscriptionId ?? "missing";
    const delta =
      eventKind === "delta" && !revisions
        ? (data as { base: number; value: { revision: number } })
        : undefined;
    listener?.({
      kind: "subscription",
      environmentId,
      generation: 1,
      event: {
        jsonrpc: "2.0",
        method: "subscription.event",
        params: {
          subscriptionId,
          streamId: `stream-${subscriptionId}`,
          cursor: { epoch: "epoch", sequence },
          kind: eventKind,
          ...(delta ? { baseRevision: delta.base, revision: delta.value.revision } : revisions),
          data,
        },
      },
    } as ManagedHostEvent);
  };
  const block = () =>
    listener?.({
      kind: "state",
      environmentId,
      generation: 2,
      phase: "blocked",
      category: "schema",
    } as ManagedHostEvent);
  return { port, emit, calls, stopListening, block };
}

it("keeps a ready WebSocket route open when a recovery event arrives", async () => {
  const { port, calls } = nativeFixture("ws-ready");
  const stop = subscribeRemoteMachineChannel(
    "ws-ready",
    { projects: [{ projectId: "p" }] },
    vi.fn(),
  );
  await flushNative();
  expect(createTauriHostConnection).toHaveBeenCalledTimes(1);
  expect(calls("subscriptions.open")).toHaveLength(1);
  notifyRemoteRecovered("env-ws-ready");
  await flushNative();
  expect(port.detach).not.toHaveBeenCalled();
  expect(createTauriHostConnection).toHaveBeenCalledTimes(1);
  expect(calls("subscriptions.open")).toHaveLength(1);
  stop();
});

it("closes and reopens a blocked WebSocket route when the machine recovers", async () => {
  const { port, block } = nativeFixture("ws-stale");
  const stop = subscribeRemoteMachineChannel(
    "ws-stale",
    { projects: [{ projectId: "p" }] },
    vi.fn(),
  );
  await flushNative();
  block();
  await flushNative();
  notifyRemoteRecovered("env-ws-stale");
  await flushNative();
  expect(port.detach).toHaveBeenCalled();
  expect(createTauriHostConnection).toHaveBeenCalledTimes(2);
  stop();
});

it("closes a route when its access changed, even while it is ready", async () => {
  const { port } = nativeFixture("ws-access");
  const stop = subscribeRemoteMachineChannel(
    "ws-access",
    { projects: [{ projectId: "p" }] },
    vi.fn(),
  );
  await flushNative();
  invalidateConnection("env-ws-access");
  await flushNative();
  expect(port.detach).toHaveBeenCalled();
  expect(createTauriHostConnection).toHaveBeenCalledTimes(2);
  stop();
});

it("shares a capability-gated project stream and ACKs only after every listener commits", async () => {
  const { port, emit, calls, stopListening } = nativeFixture("ws-project");
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = vi.fn();
  const second = vi.fn(() => held);
  const stopFirst = subscribeRemoteMachineChannel(
    "ws-project",
    { projects: [{ projectId: "p" }] },
    first,
  );
  const stopSecond = subscribeRemoteMachineChannel(
    "ws-project",
    { projects: [{ projectId: "p" }] },
    second,
  );
  await flushNative();
  expect(calls("subscriptions.open")).toHaveLength(1);
  expect(remoteRequest).not.toHaveBeenCalled();
  emit("project", "p", { etag: "etag", sessions: [] });
  await flushNative();
  expect(first).toHaveBeenCalledWith(
    expect.objectContaining({ projects: [{ projectId: "p", etag: "etag", sessions: [] }] }),
  );
  expect(second).toHaveBeenCalledOnce();
  expect(calls("subscriptions.ack")).toHaveLength(0);
  release();
  await flushNative();
  expect(calls("subscriptions.ack")).toHaveLength(1);
  stopFirst();
  await flushNative();
  expect(port.detach).not.toHaveBeenCalled();
  stopSecond();
  await flushNative();
  expect(port.detach).toHaveBeenCalledOnce();
  expect(stopListening).toHaveBeenCalledOnce();
  expect(remoteRequest).not.toHaveBeenCalled();
  emit("project", "p", { etag: "late", sessions: [] }, 2);
  await flushNative();
  expect(first).toHaveBeenCalledOnce();
});

it("adapts a full session snapshot to a replacement delta while preserving hidden revision hints", async () => {
  const { emit, calls } = nativeFixture("ws-session");
  const visible = vi.fn(() => ({ appliedRevision: 5 }));
  const hidden = vi.fn();
  const stopVisible = subscribeRemoteMachineChannel(
    "ws-session",
    { inlineSync: true, sessions: [{ sessionId: "s", revision: 4 }] },
    visible,
  );
  const stopHidden = subscribeRemoteMachineChannel(
    "ws-session",
    { inlineSync: false, sessions: [{ sessionId: "s", revision: 3 }] },
    hidden,
  );
  await flushNative();
  emit("session", "s", {
    projectId: "p",
    revision: 5,
    status: "running",
    updatedAt: 100,
    session: {
      id: "s",
      cwd: "/fixture",
      title: "Session",
      harness: "codex",
      model: "codex:test",
      modelSettings: {},
      runtimeMode: "supervised",
      blocks: [{ id: "b", role: "assistant", text: "new" }],
    },
  });
  await flushNative();
  expect(visible.mock.calls[0]?.[0]).toMatchObject({
    sessions: [
      {
        sessionId: "s",
        revision: 5,
        sync: expect.objectContaining({
          kind: "delta",
          base: 0,
          blockIds: ["b"],
          blocks: [{ id: "b", role: "assistant", text: "new" }],
        }),
      },
    ],
  });
  expect(hidden.mock.calls[0]?.[0]).toMatchObject({ sessions: [{ sessionId: "s", revision: 5 }] });
  expect(calls("subscriptions.ack")).toHaveLength(1);
  stopVisible();
  stopHidden();
});

it("keeps partial-history session hints and bounded tasks/git demand on HTTP compatibility", async () => {
  vi.useFakeTimers();
  const { calls } = nativeFixture("ws-mixed");
  vi.mocked(remoteRequest).mockImplementation(() => new Promise(() => {}));
  const stop = subscribeRemoteMachineChannel(
    "ws-mixed",
    {
      projects: [{ projectId: "p" }],
      sessions: [{ sessionId: "partial", revision: 7 }],
      inlineSync: false,
      tasksKnown: "tasks",
      git: Array.from({ length: 40 }, (_, index) => ({ cwd: `/fixture-${index}` })),
    },
    vi.fn(),
  );
  await vi.advanceTimersByTimeAsync(0);
  await flushNative();
  expect(calls("subscriptions.open")).toHaveLength(1);
  expect(vi.mocked(remoteRequest).mock.calls[0]?.[2]).toMatchObject({
    projects: [],
    sessions: [{ sessionId: "partial", revision: 7 }],
    tasksKnown: "tasks",
  });
  const compatibility = vi.mocked(remoteRequest).mock.calls[0]?.[2];
  if (!compatibility || typeof compatibility !== "object" || !("git" in compatibility))
    throw new Error("Missing compatibility Git demand");
  expect(compatibility.git).toHaveLength(32);
  stop();
});

it("bounds logical resnapshot recovery before HTTP fallback without a physical retry loop", async () => {
  vi.useFakeTimers();
  const { emit, calls } = nativeFixture("ws-failure");
  vi.mocked(remoteRequest).mockImplementation(() => new Promise(() => {}));
  const errors = vi.fn();
  const stop = subscribeRemoteMachineChannel(
    "ws-failure",
    { projects: [{ projectId: "p" }] },
    () => {
      throw new Error("Application rejected");
    },
    errors,
  );
  await flushNative();
  emit("project", "p", { etag: "e", sessions: [] });
  await flushNative();
  expect(errors).not.toHaveBeenCalled();
  emit("project", "p", { etag: "e", sessions: [] }, 2);
  await flushNative();
  emit("project", "p", { etag: "e", sessions: [] }, 3);
  await flushNative();
  expect(calls("subscriptions.open")).toHaveLength(3);
  expect(calls("subscriptions.ack")).toHaveLength(0);
  expect(errors).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(0);
  expect(remoteRequest).toHaveBeenCalledWith(
    "ws-failure",
    "machine.changes",
    expect.objectContaining({ projects: [{ projectId: "p" }] }),
  );
  await vi.advanceTimersByTimeAsync(5000);
  expect(createTauriHostConnection).toHaveBeenCalledOnce();
  stop();
});

it("keeps a transient WebSocket refusal quiet when HTTP can serve the same read", async () => {
  vi.useFakeTimers();
  const { port } = nativeFixture("ws-overload");
  vi.mocked(port.request).mockRejectedValue(
    Object.assign(new Error("RPC_WS_OVERLOAD: busy"), { code: "RPC_WS_OVERLOAD" }),
  );
  vi.mocked(remoteRequest)
    .mockResolvedValueOnce({ instanceId: "http", sessions: [], projects: [], reset: false })
    .mockImplementation(() => new Promise(() => {}));
  const errors = vi.fn();
  const listener = vi.fn();
  const stop = subscribeRemoteMachineChannel(
    "ws-overload",
    { projects: [{ projectId: "p" }] },
    listener,
    errors,
  );
  await flushNative();
  await vi.advanceTimersByTimeAsync(0);
  await flushNative();
  expect(remoteRequest).toHaveBeenCalled();
  expect(listener).toHaveBeenCalled();
  expect(errors).not.toHaveBeenCalled();
  stop();
});

it.each([false, true])(
  "falls back from a stuck WebSocket and reports only HTTP failure (%s)",
  async (httpFails) => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { port } = nativeFixture("ws-stuck");
    vi.mocked(port.attach).mockImplementation(async () => true); // connecting forever
    const failure = new Error("RPC_CONNECTION_INTERRUPTED: HTTP connection interrupted");
    const response = {
      instanceId: "http-fallback",
      reset: false,
      sessions: [],
      projects: [{ projectId: "p", etag: "http", sessions: [] }],
      checkedProjects: ["p"],
      checkedSessions: [],
    };
    vi.mocked(remoteRequest)
      .mockImplementationOnce(() =>
        httpFails ? Promise.reject(failure) : Promise.resolve(response),
      )
      .mockImplementation(() => new Promise(() => {}));
    const errors = vi.fn();
    const listener = vi.fn();
    const stop = subscribeRemoteMachineChannel(
      "ws-stuck",
      { projects: [{ projectId: "p" }] },
      listener,
      errors,
    );
    await flushNative();
    await vi.advanceTimersByTimeAsync(4000);
    expect(errors).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000);
    await flushNative();
    if (httpFails) {
      expect(errors).toHaveBeenCalledOnce();
      expect(errors).toHaveBeenCalledWith(failure);
      expect(listener).not.toHaveBeenCalled();
    } else {
      expect(errors).not.toHaveBeenCalled();
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({ projects: response.projects }),
      );
    }
    expect(port.detach).toHaveBeenCalled();
    expect(remoteRequest).toHaveBeenCalledWith(
      "ws-stuck",
      "machine.changes",
      expect.objectContaining({ projects: [{ projectId: "p" }] }),
    );
    stop();
    (console.warn as unknown as { mockRestore(): void }).mockRestore();
  },
);

it("re-arms WebSocket after a fallback on a bounded doubling timer and keeps HTTP until then", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(Math, "random").mockReturnValue(0.5); // no back-off jitter
  const { port } = nativeFixture("ws-rearm");
  vi.mocked(port.attach).mockImplementation(async () => true); // connecting forever
  vi.mocked(remoteRequest).mockImplementation(() => new Promise(() => {}));
  const errors = vi.fn();
  const stop = subscribeRemoteMachineChannel(
    "ws-rearm",
    { projects: [{ projectId: "p" }] },
    vi.fn(),
    errors,
  );
  await flushNative();
  await vi.advanceTimersByTimeAsync(33_000); // fell back after about 6 s; first retry due at about 36 s
  expect(createTauriHostConnection).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(5_000);
  await flushNative();
  expect(createTauriHostConnection).toHaveBeenCalledTimes(2);
  // The retry fell back again: the next wait doubled to 60 s rather than repeating 30 s.
  await vi.advanceTimersByTimeAsync(57_000);
  expect(createTauriHostConnection).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(13_000);
  await flushNative();
  expect(createTauriHostConnection).toHaveBeenCalledTimes(3);
  expect(errors).not.toHaveBeenCalled();
  stop();
  (console.warn as unknown as { mockRestore(): void }).mockRestore();
  vi.mocked(Math.random).mockRestore();
});

it("returns to WebSocket once a retry finds the Host ready", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  const { port, calls } = nativeFixture("ws-recover");
  const ready = vi.mocked(port.attach).getMockImplementation()!;
  vi.mocked(port.attach).mockImplementation(async () => true); // first route never becomes ready
  vi.mocked(remoteRequest).mockImplementation(() => new Promise(() => {}));
  const stop = subscribeRemoteMachineChannel(
    "ws-recover",
    { projects: [{ projectId: "p" }] },
    vi.fn(),
  );
  await flushNative();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(calls("subscriptions.open")).toHaveLength(0);
  vi.mocked(port.attach).mockImplementation(ready);
  await vi.advanceTimersByTimeAsync(30_000);
  await flushNative();
  expect(calls("subscriptions.open").length).toBeGreaterThan(0);
  stop();
  (console.warn as unknown as { mockRestore(): void }).mockRestore();
  vi.mocked(Math.random).mockRestore();
});

it("re-arms WebSocket at once when the network returns but not on a window focus", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const { port } = nativeFixture("ws-online");
  vi.mocked(port.attach).mockImplementation(async () => true);
  vi.mocked(remoteRequest).mockImplementation(() => new Promise(() => {}));
  const stop = subscribeRemoteMachineChannel(
    "ws-online",
    { projects: [{ projectId: "p" }] },
    vi.fn(),
  );
  await flushNative();
  await vi.advanceTimersByTimeAsync(10_000); // fallback to HTTP
  expect(createTauriHostConnection).toHaveBeenCalledTimes(1);
  window.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(0);
  await flushNative();
  expect(createTauriHostConnection).toHaveBeenCalledTimes(1);
  window.dispatchEvent(new Event("online"));
  await vi.advanceTimersByTimeAsync(0);
  await flushNative();
  expect(createTauriHostConnection).toHaveBeenCalledTimes(2);
  stop();
  (console.warn as unknown as { mockRestore(): void }).mockRestore();
});

it("stops the WebSocket retry timer with the last subscriber", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const { port } = nativeFixture("ws-rearm-stop");
  vi.mocked(port.attach).mockImplementation(async () => true);
  vi.mocked(remoteRequest).mockImplementation(() => new Promise(() => {}));
  const stop = subscribeRemoteMachineChannel(
    "ws-rearm-stop",
    { projects: [{ projectId: "p" }] },
    vi.fn(),
  );
  await flushNative();
  await vi.advanceTimersByTimeAsync(10_000);
  stop();
  await vi.advanceTimersByTimeAsync(600_000);
  expect(createTauriHostConnection).toHaveBeenCalledTimes(1);
  (console.warn as unknown as { mockRestore(): void }).mockRestore();
});

it("shares route acquisition with unary callers and releases only the final native owner", async () => {
  const { port } = nativeFixture("ws-unary");
  const first = acquireRemoteHostRuntime("ws-unary")!;
  const second = acquireRemoteHostRuntime("ws-unary")!;
  expect(first.runtime).toBe(second.runtime);
  await first.runtime.start();
  first.release();
  await flushNative();
  expect(port.detach).not.toHaveBeenCalled();
  second.release();
  second.release();
  await flushNative();
  expect(port.detach).toHaveBeenCalledOnce();
});

function streamView(revision: number) {
  return {
    projectId: "p",
    revision,
    status: "running",
    updatedAt: 100,
    session: {
      id: "s",
      cwd: "/fixture",
      title: "Session",
      harness: "codex",
      model: "codex:test",
      modelSettings: {},
      runtimeMode: "supervised",
      blocks: [{ id: "a", role: "assistant", text: `revision-${revision}` }],
    },
  };
}
function streamDelta(base: number, revision: number) {
  const {
    session: { blocks, ...session },
    ...metadata
  } = streamView(revision);
  return {
    kind: "delta",
    base,
    value: { ...metadata, session },
    blockIds: blocks.map((block) => block.id),
    blocks,
  };
}

it("uses committed revision receipts for ordered canonical deltas while rendered demand catches up", async () => {
  const { emit, calls } = nativeFixture("ws-deltas");
  let observedRevision = 4;
  const listener = vi.fn((changes: import("./protocol").MachineChanges) => ({
    appliedRevision: changes.sessions[0].revision,
  }));
  const stop = subscribeRemoteMachineChannel(
    "ws-deltas",
    () => ({ inlineSync: true, sessions: [{ sessionId: "s", revision: observedRevision }] }),
    listener,
  );
  await flushNative();
  emit("session", "s", streamView(5));
  await flushNative();
  emit("session", "s", streamDelta(5, 6), 2, "delta");
  await flushNative();
  emit("session", "s", streamDelta(6, 7), 3, "delta");
  await flushNative();
  expect(listener).toHaveBeenCalledTimes(3);
  expect(listener.mock.calls[2]![0].sessions[0].sync).toEqual(streamDelta(6, 7));
  expect(calls("subscriptions.ack")).toHaveLength(3);
  // An independent read advanced beyond the stream's committed baseline.
  observedRevision = 9;
  emit("session", "s", streamDelta(7, 8), 4, "delta");
  await flushNative();
  expect(listener).toHaveBeenCalledTimes(3);
  expect(calls("subscriptions.ack")).toHaveLength(3);
  expect(calls("subscriptions.open")).toHaveLength(2);
  emit("session", "s", streamView(10), 5);
  await flushNative();
  expect(listener.mock.calls[3]![0].sessions[0].sync).toMatchObject({
    kind: "delta",
    base: 9,
    value: { revision: 10 },
  });
  expect(calls("subscriptions.ack")).toHaveLength(4);
  stop();
});

it("does not ACK a void transcript callback that only queued hydration", async () => {
  const { emit, calls } = nativeFixture("ws-uncommitted");
  const stop = subscribeRemoteMachineChannel(
    "ws-uncommitted",
    { inlineSync: true, sessions: [{ sessionId: "s", revision: 4 }] },
    vi.fn(),
  );
  await flushNative();
  emit("session", "s", streamView(5));
  await flushNative();
  expect(calls("subscriptions.ack")).toHaveLength(0);
  expect(calls("subscriptions.open")).toHaveLength(2);
  stop();
});

it("awaits a guarded hydration receipt before committing its stream cursor", async () => {
  const { emit, calls } = nativeFixture("ws-hydration");
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const stop = subscribeRemoteMachineChannel(
    "ws-hydration",
    { inlineSync: true, sessions: [{ sessionId: "s", revision: 4 }] },
    async (_changes, application) => {
      await held;
      return application?.isCurrent() ? { appliedRevision: 5 } : undefined;
    },
  );
  await flushNative();
  emit("session", "s", streamView(5));
  await flushNative();
  expect(calls("subscriptions.ack")).toHaveLength(0);
  release();
  await flushNative();
  expect(calls("subscriptions.ack")).toHaveLength(1);
  stop();
});

it("acknowledges a delta whose transcript read is still in flight as deferred without a resync", async () => {
  const { emit, calls } = nativeFixture("ws-deferred");
  const stop = subscribeRemoteMachineChannel(
    "ws-deferred",
    { inlineSync: true, sessions: [{ sessionId: "s", revision: 4 }] },
    () => ({ deferred: true }),
  );
  await flushNative();
  emit("session", "s", streamView(5));
  await flushNative();
  expect(calls("subscriptions.ack")).toHaveLength(1);
  expect(calls("subscriptions.open")).toHaveLength(1);
  stop();
});

it("accepts the consumer baseline advanced by the follow-up read after a deferred receipt", async () => {
  const { emit, calls } = nativeFixture("ws-deferred-rebase");
  let observedRevision = 4;
  const onError = vi.fn();
  const listener = vi.fn((changes: import("./protocol").MachineChanges) =>
    changes.sessions[0].revision === 6
      ? { deferred: true as const }
      : { appliedRevision: changes.sessions[0].revision },
  );
  const stop = subscribeRemoteMachineChannel(
    "ws-deferred-rebase",
    () => ({ inlineSync: true, sessions: [{ sessionId: "s", revision: observedRevision }] }),
    listener,
    onError,
  );
  await flushNative();
  emit("session", "s", streamView(5));
  await flushNative();
  emit("session", "s", streamDelta(5, 6), 2, "delta");
  await flushNative();
  // The consumer's follow-up read applied revision 6 on its own.
  observedRevision = 6;
  emit("session", "s", streamDelta(6, 7), 3, "delta");
  await flushNative();
  expect(listener).toHaveBeenCalledTimes(3);
  expect(onError).not.toHaveBeenCalled();
  expect(calls("subscriptions.open")).toHaveLength(1);
  stop();
});

it("opens a tail stream only on a capable host and rebuilds its compact deltas", async () => {
  const { emit, calls } = nativeFixture("ws-tail");
  vi.mocked(cachedRemoteCapabilities).mockReturnValue([
    "transport.ws.sessions.v2",
    "transport.ws.bulk.v2",
    "transport.ws.sessions.tail.v1",
  ]);
  const listener = vi.fn((changes: import("./protocol").MachineChanges) => ({
    appliedRevision: changes.sessions[0].revision,
  }));
  const stop = subscribeRemoteMachineChannel(
    "ws-tail",
    { inlineSync: true, sessions: [{ sessionId: "s", revision: 4 }] },
    listener,
  );
  await flushNative();
  expect(calls("subscriptions.open")[0]?.[1]).toMatchObject({
    target: { kind: "session", sessionId: "s", tail: true },
  });
  const long = "x".repeat(2000);
  const windowed = streamView(5);
  windowed.session.blocks = [{ id: "a", role: "assistant", text: long }];
  emit("session", "s", { ...windowed, history: { before: 3, revision: 5, totalBlocks: 9 } });
  await flushNative();
  // A tail snapshot reaches the consumer as a window, not as the whole transcript.
  expect(listener.mock.calls[0]![0].sessions[0].sync).toMatchObject({
    kind: "delta",
    partial: true,
  });
  const {
    session: { blocks: _blocks, ...session },
    ...metadata
  } = streamView(6);
  emit(
    "session",
    "s",
    {
      kind: "delta",
      partial: true,
      base: 5,
      value: { ...metadata, session, history: { before: 3, revision: 6, totalBlocks: 9 } },
      blocks: [{ id: "a", role: "assistant", text: "" }],
      textAppends: [{ id: "a", baseLength: 2000, text: " more" }],
    },
    2,
    "delta",
  );
  await flushNative();
  expect(calls("subscriptions.ack")).toHaveLength(2);
  expect(listener.mock.calls[1]![0].sessions[0].sync).toMatchObject({
    kind: "delta",
    blockIds: ["a"],
    blocks: [{ id: "a", text: `${long} more` }],
  });
  stop();
});

it("asks for a kept rewind archive only on a capable host and puts it back into each delta", async () => {
  const { emit, calls } = nativeFixture("ws-rewind");
  vi.mocked(cachedRemoteCapabilities).mockReturnValue([
    "transport.ws.sessions.v2",
    "transport.ws.bulk.v2",
    "transport.ws.sessions.tail.v1",
    "transport.ws.sessions.tail.rewindKept.v1",
  ]);
  const listener = vi.fn((changes: import("./protocol").MachineChanges) => ({
    appliedRevision: changes.sessions[0].revision,
  }));
  const stop = subscribeRemoteMachineChannel(
    "ws-rewind",
    { inlineSync: true, sessions: [{ sessionId: "s", revision: 4 }] },
    listener,
  );
  await flushNative();
  expect(calls("subscriptions.open")[0]?.[1]).toMatchObject({
    target: { kind: "session", sessionId: "s", tail: true, rewindKept: true },
  });
  const rewindHistory = [{ id: "r1", createdAt: 1, fromBlockId: "a", blocks: [] }];
  const first = streamView(5);
  first.session = { ...first.session, rewindHistory } as typeof first.session;
  emit("session", "s", first);
  await flushNative();
  const {
    session: { blocks: _blocks, ...session },
    ...metadata
  } = streamView(6);
  emit(
    "session",
    "s",
    {
      kind: "delta",
      base: 5,
      value: { ...metadata, session },
      blockIds: [],
      blocks: [],
      rewindHistoryKept: true,
    },
    2,
    "delta",
  );
  await flushNative();
  expect(listener.mock.calls[1]![0].sessions[0].sync).toMatchObject({
    kind: "delta",
    value: { session: { rewindHistory } },
  });
  stop();
});

it("keeps the other WebSocket streams when one consumer fails with a non-transport error", async () => {
  const { port, emit, calls } = nativeFixture("ws-isolated");
  const errors = vi.fn();
  const stop = subscribeRemoteMachineChannel(
    "ws-isolated",
    {
      inlineSync: true,
      projects: [{ projectId: "p" }],
      sessions: [{ sessionId: "s", revision: 4 }],
    },
    (changes) => {
      if (changes.sessions.length) throw new Error("Application rejected");
    },
    errors,
  );
  await flushNative();
  emit("session", "s", streamView(5));
  await flushNative();
  emit("session", "s", streamView(5), 2);
  await flushNative();
  emit("session", "s", streamView(5), 3);
  await flushNative();
  expect(errors).toHaveBeenCalledOnce();
  expect(errors.mock.calls[0]![0]).toBeInstanceOf(MachineChannelStreamError);
  const projectOpens = calls("subscriptions.open").filter(
    ([, params]) => (params as { target: { kind: string } }).target.kind === "project",
  );
  expect(projectOpens).toHaveLength(1);
  const projectId = (projectOpens[0]![1] as { subscriptionId: string }).subscriptionId;
  expect(
    calls("subscriptions.close").some(
      ([, params]) => (params as { subscriptionId: string }).subscriptionId === projectId,
    ),
  ).toBe(false);
  emit("project", "p", { etag: "e", sessions: [] });
  await flushNative();
  expect(calls("subscriptions.ack").length).toBeGreaterThan(0);
  expect(port.detach).not.toHaveBeenCalled();
  stop();
});

it("opens a project delta stream only on a capable host and rebuilds the full list", async () => {
  const { emit, calls } = nativeFixture("ws-project-delta");
  vi.mocked(cachedRemoteCapabilities).mockReturnValue([
    "transport.ws.sessions.v2",
    "transport.ws.bulk.v2",
    "transport.ws.projects.delta.v1",
  ]);
  const row = (id: string, updatedAt: number, title = id) => ({
    id,
    projectId: "p",
    revision: 1,
    status: "idle" as const,
    updatedAt,
    title,
    harness: "codex" as const,
  });
  const listener = vi.fn();
  const errors = vi.fn();
  const stop = subscribeRemoteMachineChannel(
    "ws-project-delta",
    { projects: [{ projectId: "p" }] },
    listener,
    errors,
  );
  await flushNative();
  expect(calls("subscriptions.open")[0]?.[1]).toMatchObject({
    target: { kind: "project", projectId: "p", delta: true },
  });
  emit(
    "project",
    "p",
    { etag: "e1", sessions: [row("a", 3), row("b", 2), row("c", 1)] },
    1,
    "snapshot",
    {
      revision: 7,
    },
  );
  await flushNative();
  // "c" streams to the front, "b" is deleted.
  emit(
    "project",
    "p",
    { etag: "e2", sessions: [row("c", 9, "streaming")], removed: ["b"], head: ["c"] },
    2,
    "delta",
    { baseRevision: 7, revision: 8 },
  );
  await flushNative();
  expect(errors).not.toHaveBeenCalled();
  expect(calls("subscriptions.ack")).toHaveLength(2);
  expect(listener.mock.calls[1]![0].projects).toEqual([
    { projectId: "p", etag: "e2", sessions: [row("c", 9, "streaming"), row("a", 3)] },
  ]);
  // A delta against a list this receiver does not hold asks for a fresh snapshot instead of guessing.
  emit("project", "p", { etag: "e3", sessions: [] }, 3, "delta", { baseRevision: 5, revision: 9 });
  await flushNative();
  expect(listener).toHaveBeenCalledTimes(2);
  expect(calls("subscriptions.ack")).toHaveLength(2);
  expect(calls("subscriptions.open").length).toBeGreaterThan(1);
  stop();
});

it("keeps the plain project snapshot stream on a host without project deltas", async () => {
  const { calls } = nativeFixture("ws-project-plain");
  const stop = subscribeRemoteMachineChannel(
    "ws-project-plain",
    { projects: [{ projectId: "p" }] },
    vi.fn(),
  );
  await flushNative();
  const open = calls("subscriptions.open")[0]?.[1];
  expect(open).toMatchObject({ target: { kind: "project", projectId: "p" } });
  expect(open).not.toMatchObject({ target: { delta: true } });
  stop();
});

it("isolates RPC_WS_SUBSCRIPTION to the refused stream without detaching the route", async () => {
  const { port, emit, calls } = nativeFixture("ws-subscription-refused");
  const requestMock = vi.mocked(port.request);
  const baseRequest = requestMock.getMockImplementation()!;
  requestMock.mockImplementation(async (method, params, options) => {
    if (
      method === "subscriptions.open" &&
      (params as { target?: { kind?: string } })?.target?.kind === "session"
    ) {
      throw Object.assign(
        new Error(
          "RPC_WS_SUBSCRIPTION: Subscription identity, ownership or capacity is unavailable",
        ),
        { code: "RPC_WS_SUBSCRIPTION" },
      );
    }
    return baseRequest(method, params, options);
  });
  const errors = vi.fn();
  const stop = subscribeRemoteMachineChannel(
    "ws-subscription-refused",
    {
      inlineSync: true,
      projects: [{ projectId: "p" }],
      sessions: [{ sessionId: "s", revision: 4 }],
    },
    vi.fn(),
    errors,
  );
  await flushNative();
  expect(errors).toHaveBeenCalledOnce();
  expect(errors.mock.calls[0]![0]).toBeInstanceOf(MachineChannelStreamError);
  expect(port.detach).not.toHaveBeenCalled();
  emit("project", "p", { etag: "e", sessions: [] });
  await flushNative();
  expect(calls("subscriptions.ack").length).toBeGreaterThan(0);
  stop();
});

it("prioritizes active inline sessions and leaves headroom under the 64-subscription ceiling when many projects exist", async () => {
  const { calls } = nativeFixture("ws-many-projects");
  const errors = vi.fn();
  const projects = Array.from({ length: 70 }, (_, index) => ({ projectId: `p-${index}` }));
  const stop = subscribeRemoteMachineChannel(
    "ws-many-projects",
    {
      active: { projectId: "p-69", sessionId: "s-active", lastActiveAt: 100 },
      inlineSync: true,
      projects,
      sessions: [{ sessionId: "s-active", revision: 1 }],
    },
    vi.fn(),
    errors,
  );
  await flushNative();
  const openedTargets = calls("subscriptions.open").map(
    ([, params]) =>
      (params as { target: { kind: string; projectId?: string; sessionId?: string } }).target,
  );
  expect(errors).not.toHaveBeenCalled();
  // Active inline session and active project are prioritized first and headroom remains below 64.
  expect(openedTargets).toContainEqual(
    expect.objectContaining({ kind: "session", sessionId: "s-active" }),
  );
  expect(openedTargets).toContainEqual(
    expect.objectContaining({ kind: "project", projectId: "p-69" }),
  );
  expect(openedTargets.length).toBeLessThan(64);
  // Overflow projects stay on the batched HTTP machine.changes demand without hammering native.
  const route = acquireRemoteHostRuntime("ws-many-projects")!;
  expect(() =>
    route.runtime.retain(
      { kind: "models", projectId: "p-69" },
      { parse: (v) => v, commit: vi.fn() },
    ),
  ).not.toThrow();
  route.release();
  stop();
});

it("evicts a lower-priority project stream to HTTP when an active session needs a WS slot at capacity", async () => {
  const { calls } = nativeFixture("ws-evict-project");
  const errors = vi.fn();
  const projects = Array.from({ length: 60 }, (_, index) => ({ projectId: `p-${index}` }));
  let activeSession: string | undefined;
  const stop = subscribeRemoteMachineChannel(
    "ws-evict-project",
    () => ({
      inlineSync: !!activeSession,
      projects,
      sessions: activeSession ? [{ sessionId: activeSession, revision: 1 }] : [],
    }),
    vi.fn(),
    errors,
  );
  await flushNative();
  // Fill remaining headroom with sibling non-channel subscriptions up to the 64 ceiling.
  const route = acquireRemoteHostRuntime("ws-evict-project")!;
  const extraReleases: Array<() => void> = [];
  while (route.runtime.reservedSubscriptionCount < 64) {
    extraReleases.push(
      route.runtime.retain(
        { kind: "models", projectId: `extra-${extraReleases.length}` },
        { parse: (v) => v, commit: vi.fn() },
      ),
    );
  }
  expect(route.runtime.reservedSubscriptionCount).toBe(64);
  await flushNative();
  activeSession = "s-urgent";
  const stopSecond = subscribeRemoteMachineChannel(
    "ws-evict-project",
    {
      inlineSync: true,
      sessions: [{ sessionId: "s-urgent", revision: 1 }],
    },
    vi.fn(),
    errors,
  );
  await flushNative();
  const openedTargets = calls("subscriptions.open").map(
    ([, params]) => (params as { target: { kind: string; sessionId?: string } }).target,
  );
  expect(openedTargets).toContainEqual(
    expect.objectContaining({ kind: "session", sessionId: "s-urgent" }),
  );
  expect(errors).not.toHaveBeenCalled();
  for (const release of extraReleases) release();
  route.release();
  stopSecond();
  stop();
});

it("stops repeating machine.changes after AUTO_RECONNECT_OFF or disabled automatic reconnect and resumes on manual reconnect", async () => {
  vi.useFakeTimers();
  resetRemoteHealth();
  saveRemoteAutoReconnect(false);
  const autoOff = "Machine is unreachable. Automatic reconnect is off; reconnect it yourself.";
  const machineId = "win-channel-auto-off";
  const environmentId = "env-win-channel-auto-off";
  bindMachineEnvironment(machineId, environmentId);
  const releaseFocus = focusMachine(environmentId);
  const request = vi.mocked(remoteRequest);
  request.mockReset();
  request.mockImplementation(async () => {
    recordRemoteConnection(environmentId, autoOff);
    throw new Error(autoOff);
  });
  const errors = vi.fn();
  const received = vi.fn();
  const stop = subscribeRemoteMachineChannel(
    machineId,
    { projects: [{ projectId: "p1" }] },
    received,
    errors,
  );
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(1);
    expect(errors).toHaveBeenCalledTimes(1);

    // Timers, focus, visibility, online and machine focus must not repeat machine.changes for an hour.
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("online"));
    const refocus = focusMachine(environmentId);
    refocus();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(request).toHaveBeenCalledTimes(1);

    // Explicit manual reconnect resumes the channel with a fresh reset poll.
    request.mockResolvedValue({
      instanceId: "win-restarted",
      reset: false,
      sessions: [],
      projects: [{ projectId: "p1", etag: "e2", sessions: [] }],
    });
    notifyRemoteRecovered(environmentId);
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(2);
    expect(received).toHaveBeenCalledWith(
      expect.objectContaining({
        instanceId: "win-restarted",
        reset: true,
      }),
    );

    // A tunnel exit also suspends background channel polls until a user-initiated request succeeds.
    applyRemoteConnection(environmentId, {
      type: "tunnel-exit",
      exitCode: 255,
      stderr: "",
      at: Date.now(),
    });
    const afterExit = request.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(request).toHaveBeenCalledTimes(afterExit);

    recordRemoteConnection(environmentId);
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(afterExit + 1);
  } finally {
    releaseFocus();
    stop();
    saveRemoteAutoReconnect(true);
    resetRemoteHealth();
    vi.useRealTimers();
  }
});
