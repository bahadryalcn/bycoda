import { normalizeJsonWire, readNormalizedJsonWire } from "../normalized-wire";
import { afterEach, expect, it, vi } from "vitest";
import {
  HostSubscriptionHub,
  type HostStreamConsumer,
  type HostStreamTarget,
  type HostStreamLoadContext,
  type HostStreamSnapshot,
} from "./subscriptions";
import type { SubscriptionEvent, StreamCursor } from "../../../src/shared/model/host-contracts";

const hubs: HostSubscriptionHub[] = [];
afterEach(() => {
  for (const hub of hubs.splice(0)) hub.close();
});
const target: HostStreamTarget = { kind: "session", sessionId: "session" };
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
async function settle() {
  for (let i = 0; i < 6; i++) await tick();
}
function client(connectionId: string, principalId = "device") {
  const events: SubscriptionEvent[] = [];
  const access = { allowed: true, writable: true };
  const owner: HostStreamConsumer = {
    connectionId,
    principalId,
    authorized: async () => access.allowed,
    send: (event) => {
      events.push(event);
      return access.writable;
    },
  };
  return { owner, events, access };
}
function fixture(options: Partial<ConstructorParameters<typeof HostSubscriptionHub>[0]> = {}) {
  let revision = 1;
  const load = vi.fn(async () => ({ revision, data: { revision } }));
  // Short retry and coalescing timers; tests that prove the production values pass them.
  const hub = new HostSubscriptionHub({
    environmentId: "environment",
    load,
    timing: { retryBaseMs: 5, coalesceMs: 5 },
    ...options,
  });
  hubs.push(hub);
  return {
    hub,
    load,
    advance: () => {
      revision++;
      hub.invalidate();
    },
  };
}
// An empty timing option leaves the hub on its production defaults (500 ms, 250 ms). Tests that
// subscribe right after an abort also keep them: the returning consumer's second baseline read
// must stay inside the coalescing window while the test counts loads and snapshots.
const productionTiming = {};
const snapshots = (events: SubscriptionEvent[]) =>
  events.filter((event) => event.params.kind === "snapshot");
const cursor = (event: SubscriptionEvent): StreamCursor => event.params.cursor;
async function expectSnapshots(events: SubscriptionEvent[], count: number) {
  await vi.waitFor(() => expect(snapshots(events)).toHaveLength(count));
}

it("reads a fresh snapshot when the transfer of the retained one is gone", async () => {
  const held = new Set<string>();
  let reads = 0;
  const load = vi.fn(async () => {
    const transferId = `transfer-${++reads}`;
    held.add(transferId);
    return { revision: 1, data: { $bulk: { transferId } } };
  });
  const { hub } = fixture({ load, renewTransfer: (id) => held.has(id) });
  const transfer = (event: SubscriptionEvent) =>
    (event.params as { data?: { $bulk: { transferId: string } } }).data?.$bulk.transferId;
  const first = client("first");
  subscribe(hub, first.owner, "list", target);
  await expectSnapshots(first.events, 1);
  hub.detach("first");

  // The transfer still exists: the retained snapshot is sent again without a new read.
  const second = client("second");
  subscribe(hub, second.owner, "list", target);
  await expectSnapshots(second.events, 1);
  expect(transfer(snapshots(second.events)[0]!)).toBe("transfer-1");
  expect(load).toHaveBeenCalledTimes(1);
  hub.detach("second");

  // Evicted or expired: its address would fail on every reopen until the target changed.
  held.clear();
  const third = client("third");
  subscribe(hub, third.owner, "list", target);
  await expectSnapshots(third.events, 1);
  expect(transfer(snapshots(third.events)[0]!)).toBe("transfer-2");
});

it("resyncs a resuming consumer whose missed snapshot can no longer be downloaded", async () => {
  let transferId = "transfer-1";
  let live = "transfer-1";
  const load = vi.fn(async () => ({ revision: 1, data: { $bulk: { transferId } } }));
  const { hub } = fixture({ load, renewTransfer: (id) => id === live });
  const first = client("first");
  subscribe(hub, first.owner, "list", target);
  await expectSnapshots(first.events, 1);
  const seen = cursor(first.events[0]!);
  hub.detach("first");
  const other = client("other");
  subscribe(hub, other.owner, "list", target);
  await expectSnapshots(other.events, 1);
  transferId = "transfer-2";
  hub.invalidate();
  await expectSnapshots(other.events, 2);
  live = "none";
  const resumed = client("resumed");
  const opened = hub.open(resumed.owner, { subscriptionId: "list", target, cursor: seen });
  opened.activate();
  await vi.waitFor(() =>
    expect(resumed.events.map((event) => event.params.kind)).toEqual(["resync-required"]),
  );
});

it("pushes video until four unacknowledged chunks, then resumes from the last media cursor", async () => {
  const load = vi.fn(async (_target, _principal, _signal, context: HostStreamLoadContext) => ({
    revision: (context.revision ?? 0) + 10,
    data: { base64: "AA==" },
    ...(context.revision === undefined
      ? { kind: "snapshot" as const }
      : { kind: "delta" as const, baseRevision: context.revision }),
  }));
  const { hub } = fixture({ load });
  const { owner, events } = client("desktop");
  const video = { kind: "deviceVideo", deviceId: "phone", viewerId: "viewer" } as const;
  subscribe(hub, owner, "preview", video);
  await vi.waitFor(() => expect(events).toHaveLength(4));
  expect(events.map((event) => event.params.kind)).toEqual(["snapshot", "delta", "delta", "delta"]);
  await settle();
  expect(load).toHaveBeenCalledTimes(4);
  expect(hub.acknowledge(owner.connectionId, "preview", cursor(events[0]))).toBe(true);
  await vi.waitFor(() => expect(events).toHaveLength(5));
  expect(events[4].params).toMatchObject({ baseRevision: 40, revision: 50 });
  expect(load).toHaveBeenCalledTimes(5);
});

it("opens a fresh video baseline after a viewer closes, even with its previous cursor", async () => {
  const starts: (number | undefined)[] = [];
  const { hub } = fixture({
    load: async (_target, _principal, _signal, context) => {
      starts.push(context.revision);
      return { revision: (context.revision ?? 0) + 1, data: { reset: context.forceSnapshot } };
    },
  });
  const { owner, events } = client("desktop");
  const video = { kind: "deviceVideo", deviceId: "phone", viewerId: "viewer" } as const;
  const first = subscribe(hub, owner, "first", video);
  await vi.waitFor(() => expect(events).toHaveLength(4));
  const staleCursor = cursor(events[2]);
  expect(hub.closeSubscription(owner.connectionId, "first")).toBe(true);
  const second = subscribe(hub, owner, "second", video, staleCursor);
  expect(second.result.streamId).not.toBe(first.result.streamId);
  await vi.waitFor(() => expect(events[5]?.params.kind).toBe("snapshot"));
  expect(events[4].params.kind).toBe("resync-required");
  expect(events[5].params).toMatchObject({
    subscriptionId: "second",
    cursor: { sequence: 1 },
    data: { reset: true },
  });
  expect(starts[4]).toBeUndefined();
});
function subscribe(
  hub: HostSubscriptionHub,
  owner: HostStreamConsumer,
  id = "subscription",
  selected = target,
  resume?: StreamCursor,
) {
  const opened = hub.open(owner, {
    subscriptionId: id,
    target: selected,
    ...(resume ? { cursor: resume } : {}),
  });
  opened.activate();
  return opened;
}

it("does not load or send subscription events before transport activates the open response", async () => {
  const { hub, load } = fixture();
  const { owner, events } = client("one");
  const opened = hub.open(owner, { subscriptionId: "sub", target });
  await settle();
  expect(opened.result).toMatchObject({ subscriptionId: "sub", streamId: expect.any(String) });
  expect(load).not.toHaveBeenCalled();
  expect(events).toEqual([]);
  opened.activate();
  await expectSnapshots(events, 1);
  opened.activate();
  await settle();
  expect(load).toHaveBeenCalledTimes(1);
});

it("shares one principal/target stream across windows while isolating another principal", async () => {
  const { hub, load } = fixture();
  const first = client("one"),
    second = client("two"),
    other = client("three", "other-device");
  const a = subscribe(hub, first.owner),
    b = subscribe(hub, second.owner),
    c = subscribe(hub, other.owner);
  await expectSnapshots(first.events, 1);
  await expectSnapshots(second.events, 1);
  await expectSnapshots(other.events, 1);
  expect(a.result.streamId).toBe(b.result.streamId);
  expect(a.result.streamId).not.toBe(c.result.streamId);
  expect(load).toHaveBeenCalledTimes(2);
  expect(load.mock.calls.map((call) => call[1])).toEqual(
    expect.arrayContaining(["device", "other-device"]),
  );
  expect(hub.acknowledge("unrelated", "subscription", cursor(first.events[0]))).toBe(false);
});

it("requires application acknowledgements and rejects ahead, wrong-epoch and regressing cursors", async () => {
  const { hub, advance } = fixture({ limits: { maxUnacknowledgedEvents: 1 } });
  const slow = client("slow"),
    fast = client("fast");
  subscribe(hub, slow.owner);
  subscribe(hub, fast.owner);
  await expectSnapshots(slow.events, 1);
  await expectSnapshots(fast.events, 1);
  const initial = cursor(fast.events[0]);
  expect(() =>
    hub.acknowledge("fast", "subscription", { ...initial, sequence: initial.sequence + 1 }),
  ).toThrow("sent stream window");
  expect(() => hub.acknowledge("fast", "subscription", { ...initial, epoch: "wrong" })).toThrow(
    "sent stream window",
  );
  expect(hub.acknowledge("fast", "subscription", initial)).toBe(true);
  advance();
  await expectSnapshots(fast.events, 2);
  await vi.waitFor(() => expect(slow.events.at(-1)?.params.kind).toBe("resync-required"));
  expect(snapshots(slow.events)).toHaveLength(1); // Merely receiving data did not acknowledge it.
  const next = cursor(snapshots(fast.events)[1]);
  hub.acknowledge("fast", "subscription", next);
  expect(() => hub.acknowledge("fast", "subscription", initial)).toThrow("sent stream window");
  advance();
  await expectSnapshots(fast.events, 3);
});

it("replays only events after the last applied cursor without reloading the source", async () => {
  const { hub, load, advance } = fixture();
  const original = client("one");
  const opened = subscribe(hub, original.owner);
  await expectSnapshots(original.events, 1);
  const applied = cursor(original.events[0]);
  hub.acknowledge("one", "subscription", applied);
  advance();
  await expectSnapshots(original.events, 2);
  const pending = snapshots(original.events)[1];
  hub.detach("one");
  const resumed = client("two");
  const next = subscribe(hub, resumed.owner, "resumed", target, applied);
  await expectSnapshots(resumed.events, 1);
  expect(next.result.streamId).toBe(opened.result.streamId);
  expect(resumed.events[0].params).toMatchObject({
    cursor: pending.params.cursor,
    data: pending.params.data,
  });
  expect(load).toHaveBeenCalledTimes(2);
});

it("paces a replay longer than the unacknowledged window by acknowledgements", async () => {
  const { hub, load, advance } = fixture({ limits: { maxUnacknowledgedEvents: 2 } });
  const original = client("one");
  subscribe(hub, original.owner);
  await expectSnapshots(original.events, 1);
  const applied = cursor(original.events[0]);
  hub.detach("one");
  const keeper = client("keeper");
  subscribe(hub, keeper.owner, "keeper");
  await expectSnapshots(keeper.events, 1);
  for (let index = 2; index <= 6; index++) {
    hub.acknowledge("keeper", "keeper", cursor(keeper.events.at(-1)!));
    advance();
    await expectSnapshots(keeper.events, index);
  }
  const resumed = client("two");
  subscribe(hub, resumed.owner, "resumed", target, applied);
  await expectSnapshots(resumed.events, 2);
  await settle();
  expect(resumed.events).toHaveLength(2); // The window is full; wait for acknowledgement.
  hub.acknowledge("two", "resumed", cursor(resumed.events[1]));
  await expectSnapshots(resumed.events, 4);
  // A live event during the replay queues behind the retained backlog.
  hub.acknowledge("keeper", "keeper", cursor(keeper.events.at(-1)!));
  advance();
  await expectSnapshots(keeper.events, 7);
  expect(resumed.events).toHaveLength(4);
  hub.acknowledge("two", "resumed", cursor(resumed.events[3]));
  await expectSnapshots(resumed.events, 6);
  hub.acknowledge("two", "resumed", cursor(resumed.events[5]));
  expect(resumed.events.map((event) => event.params.kind)).not.toContain("resync-required");
  expect(resumed.events.map((event) => event.params.cursor.sequence)).toEqual([2, 3, 4, 5, 6, 7]);
  expect(load).toHaveBeenCalledTimes(7);
});

it("requires resync after a replay gap or expired disconnected stream", async () => {
  let now = 0;
  const { hub, advance } = fixture({
    now: () => now,
    limits: { maxReplayEvents: 1, maxReplayAgeMs: 100 },
  });
  const original = client("one");
  const opened = subscribe(hub, original.owner);
  await expectSnapshots(original.events, 1);
  const old = cursor(original.events[0]);
  hub.acknowledge("one", "subscription", old);
  advance();
  await expectSnapshots(original.events, 2);
  advance();
  await expectSnapshots(original.events, 3);
  hub.detach("one");
  const gap = client("gap");
  subscribe(hub, gap.owner, "gap", target, old);
  await expectSnapshots(gap.events, 1);
  expect(gap.events[0].params.kind).toBe("resync-required");
  const last = cursor(snapshots(gap.events)[0]);
  hub.detach("gap");
  now = 101;
  const expired = client("expired");
  const replacement = subscribe(hub, expired.owner, "expired", target, last);
  await expectSnapshots(expired.events, 1);
  expect(replacement.result.streamId).not.toBe(opened.result.streamId);
  expect(expired.events[0].params.kind).toBe("resync-required");
});

it("evicts retained data at host byte capacity and bounds disconnected stream identities", async () => {
  const { hub, load } = fixture({ limits: { maxHostReplayBytes: 1, maxSubscriptionsPerHost: 2 } });
  const a = client("a");
  subscribe(hub, a.owner);
  await expectSnapshots(a.events, 1);
  const last = cursor(a.events[0]);
  hub.detach("a");
  const b = client("b");
  subscribe(hub, b.owner, "resumed", target, { ...last, sequence: 0 });
  await expectSnapshots(b.events, 1);
  expect(b.events[0].params.kind).toBe("resync-required");
  expect(load).toHaveBeenCalledTimes(2);
  const c = client("c");
  subscribe(hub, c.owner, "other", { kind: "session", sessionId: "other" });
  await expectSnapshots(c.events, 1);
  expect(() =>
    subscribe(hub, client("d").owner, "third", { kind: "session", sessionId: "third" }),
  ).toThrow("capacity");
  hub.detach("b");
  hub.detach("c");
  const d = client("d");
  subscribe(hub, d.owner, "third", { kind: "session", sessionId: "third" });
  await expectSnapshots(d.events, 1); // An unused retained stream is evictable.
});

it("isolates send backpressure from other consumers of the same stream", async () => {
  const { hub, advance } = fixture();
  const slow = client("slow"),
    fast = client("fast");
  slow.access.writable = false;
  subscribe(hub, slow.owner);
  subscribe(hub, fast.owner);
  await expectSnapshots(fast.events, 1);
  expect(snapshots(slow.events)).toHaveLength(1);
  hub.acknowledge("fast", "subscription", cursor(fast.events[0]));
  advance();
  await expectSnapshots(fast.events, 2);
  expect(snapshots(slow.events)).toHaveLength(1);
});

it("committed deletion aborts in-flight hydration and an old result cannot revive data", async () => {
  const loading = deferred<{ revision: number; data: { secret: string } }>();
  let signal!: AbortSignal;
  const load = vi.fn(async (_target, _principal, selected: AbortSignal) => {
    signal = selected;
    return loading.promise;
  });
  const { hub } = fixture({ load });
  const watching = client("one");
  subscribe(hub, watching.owner);
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  hub.forget(target);
  expect(signal.aborted).toBe(true);
  expect(watching.events.at(-1)?.params.kind).toBe("closed");
  loading.resolve({ revision: 1, data: { secret: "deleted" } });
  await settle();
  expect(snapshots(watching.events)).toHaveLength(0);
  const reopened = client("two");
  subscribe(hub, reopened.owner);
  await vi.waitFor(() => expect(reopened.events.at(-1)?.params.kind).toBe("closed"));
  expect(load).toHaveBeenCalledTimes(1);
});

it("collection deletion invalidation retires old replay and in-flight reads without closing the project", async () => {
  const held = deferred<{ revision: number; data: { sessions: string[] } }>();
  let reads = 0;
  const { hub } = fixture({
    timing: productionTiming,
    maxConcurrentReads: 1,
    load: async () => {
      reads++;
      if (reads === 1) return { revision: 1, data: { sessions: ["deleted"] } };
      if (reads === 2) return held.promise;
      return { revision: 2, data: { sessions: [] } };
    },
  });
  const watcher = client("one");
  const project = { kind: "project", projectId: "p" } as const;
  subscribe(hub, watcher.owner, "first", project);
  await expectSnapshots(watcher.events, 1);
  const previous = cursor(watcher.events[0]);
  const count = watcher.events.length;
  hub.invalidate(project);
  await vi.waitFor(() => expect(reads).toBe(2));
  hub.resnapshot(project);
  expect(watcher.events.at(-1)?.params.kind).toBe("resync-required");
  expect(watcher.events.at(-1)?.params.cursor.epoch).not.toBe(previous.epoch);
  hub.closeSubscription(watcher.owner.connectionId, "first");
  subscribe(hub, watcher.owner, "fresh", project, previous);
  await expectSnapshots(watcher.events, 2);
  expect(watcher.events.at(-1)?.params.data).toEqual({ sessions: [] });
  const freshCount = watcher.events.length;
  held.resolve({ revision: 1, data: { sessions: ["deleted"] } });
  await settle();
  expect(watcher.events).toHaveLength(freshCount);
  expect(JSON.stringify(watcher.events.slice(count))).not.toContain("deleted");
  expect(watcher.events.some((event) => event.params.kind === "closed")).toBe(false);
});
it("revocation while loading prevents delivery of the late protected snapshot", async () => {
  const loading = deferred<{ data: { secret: string } }>();
  const load = vi.fn(async () => loading.promise);
  const { hub } = fixture({ load });
  const watching = client("one");
  subscribe(hub, watching.owner);
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  watching.access.allowed = false;
  loading.resolve({ data: { secret: "protected" } });
  await settle();
  expect(watching.events).toEqual([]);
  expect(hub.acknowledge("one", "subscription", { epoch: "old", sequence: 0 })).toBe(false);
});

it("keeps the other subscriptions of a connection when one is closed during its activation check", async () => {
  const { hub } = fixture();
  const watching = client("one");
  const gate = deferred<boolean>();
  watching.owner.authorized = () => gate.promise;
  const other: HostStreamTarget = { kind: "session", sessionId: "other" };
  const opened = hub.open(watching.owner, { subscriptionId: "closing", target });
  const sibling = hub.open(watching.owner, { subscriptionId: "sibling", target: other });
  opened.activate();
  sibling.activate();
  expect(hub.closeSubscription("one", "closing")).toBe(true);
  gate.resolve(true);
  await expectSnapshots(watching.events, 1);
  expect(watching.events[0].params.subscriptionId).toBe("sibling");
  const first = watching.events[0];
  expect(hub.acknowledge("one", "sibling", cursor(first))).toBe(true);
});

it("tells the client to resync when the activation authorization check cannot run", async () => {
  const { hub, load } = fixture();
  const watching = client("one");
  watching.owner.authorized = async () => {
    throw new Error("authorization store busy");
  };
  subscribe(hub, watching.owner);
  await vi.waitFor(() =>
    expect(watching.events.map((event) => event.params.kind)).toEqual(["resync-required"]),
  );
  expect(load).not.toHaveBeenCalled();
});

it("reads again for a consumer that returns after its stream's read was aborted", async () => {
  let calls = 0;
  const load = vi.fn(async () => {
    calls++;
    if (calls === 2) return new Promise<never>(() => {});
    return { revision: calls, data: { revision: calls } };
  });
  const { hub } = fixture({ load, timing: productionTiming });
  const first = client("one");
  subscribe(hub, first.owner, "sub");
  await expectSnapshots(first.events, 1);
  hub.invalidate();
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  expect(hub.closeSubscription("one", "sub")).toBe(true);
  const second = client("two");
  subscribe(hub, second.owner, "sub");
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(3));
  await expectSnapshots(second.events, 1);
  expect(snapshots(second.events)[0].params.data).toMatchObject({ revision: 3 });
});

it("frees a detached read's slot at abort so another stream loads while the abandoned call runs", async () => {
  const first = deferred<{ data: { revision: number } }>();
  const load = vi.fn(async (selected: HostStreamTarget) =>
    selected.kind === "session" && selected.sessionId === "session"
      ? first.promise
      : { data: { revision: 2 } },
  );
  const { hub } = fixture({ load, maxConcurrentReads: 1, timing: productionTiming });
  const detached = client("one");
  subscribe(hub, detached.owner);
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  hub.detach("one");
  const next = client("two");
  subscribe(hub, next.owner, "other", { kind: "session", sessionId: "other" });
  await expectSnapshots(next.events, 1);
  expect(load).toHaveBeenCalledTimes(2);
  first.resolve({ data: { revision: 1 } });
  await settle();
  expect(detached.events).toEqual([]);
  expect(snapshots(next.events)).toHaveLength(1);
});

it("close aborts reads, prevents late delivery and refuses new subscriptions", async () => {
  const loading = deferred<{ data: { revision: number } }>();
  let signal!: AbortSignal;
  const load = vi.fn(async (_target, _principal, selected: AbortSignal) => {
    signal = selected;
    return loading.promise;
  });
  const { hub } = fixture({ load });
  const watching = client("one");
  subscribe(hub, watching.owner);
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  hub.close();
  hub.close();
  expect(signal.aborted).toBe(true);
  loading.resolve({ data: { revision: 1 } });
  await settle();
  expect(watching.events).toEqual([]);
  expect(hub.closeSubscription("one", "subscription")).toBe(false);
  expect(() => subscribe(hub, client("two").owner)).toThrow("unavailable");
});

it("retries a failed read while consumers stay live and resyncs only after repeated failures", async () => {
  let failures = 2;
  const load = vi.fn(async () => {
    if (failures-- > 0) throw new Error("store stalled");
    return { revision: 1, data: { revision: 1 } };
  });
  const { hub } = fixture({ load });
  const first = client("first"),
    second = client("second");
  subscribe(hub, first.owner);
  subscribe(hub, second.owner);
  await vi.waitFor(() => expect(snapshots(first.events)).toHaveLength(1), { timeout: 5_000 });
  await expectSnapshots(second.events, 1);
  expect(load).toHaveBeenCalledTimes(3);
  for (const events of [first.events, second.events])
    expect(events.map((event) => event.params.kind)).toEqual(["snapshot"]);

  failures = 3;
  hub.acknowledge("first", "subscription", cursor(first.events[0]));
  hub.acknowledge("second", "subscription", cursor(second.events[0]));
  hub.invalidate(target);
  await vi.waitFor(() => expect(first.events.at(-1)?.params.kind).toBe("resync-required"), {
    timeout: 5_000,
  });
  expect(load).toHaveBeenCalledTimes(6);
  expect(second.events.at(-1)?.params.kind).toBe("resync-required");
});

it("resyncs only the consumer whose authorization cannot be verified and keeps the snapshot for the rest", async () => {
  const loading = deferred<{ revision: number; data: { revision: number } }>();
  const load = vi.fn(async () => loading.promise);
  const { hub } = fixture({ load });
  const healthy = client("healthy"),
    flaky = client("flaky");
  subscribe(hub, healthy.owner);
  subscribe(hub, flaky.owner);
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  await settle();
  flaky.owner.authorized = async () => {
    throw new Error("authorization store busy");
  };
  loading.resolve({ revision: 1, data: { revision: 1 } });
  await expectSnapshots(healthy.events, 1);
  expect(load).toHaveBeenCalledTimes(1);
  expect(healthy.events.map((event) => event.params.kind)).toEqual(["snapshot"]);
  expect(flaky.events.map((event) => event.params.kind)).toEqual(["resync-required"]);
});

it("retries through another consumer when the reading owner's authorization is unavailable", async () => {
  const load = vi.fn(
    async (
      _target: HostStreamTarget,
      _principal: string,
      _signal: AbortSignal,
      context: HostStreamLoadContext,
    ) => {
      if (!(await context.authorized())) throw new Error("unauthorized");
      return { revision: 1, data: { revision: 1 } };
    },
  );
  const { hub } = fixture({ load });
  const reader = client("reader"),
    other = client("other");
  reader.owner.executionAuthorized = async () => {
    throw new Error("authorization store busy");
  };
  subscribe(hub, reader.owner);
  subscribe(hub, other.owner);
  await vi.waitFor(() => expect(snapshots(other.events)).toHaveLength(1), { timeout: 5_000 });
  await expectSnapshots(reader.events, 1);
  expect(load).toHaveBeenCalledTimes(2);
  for (const events of [reader.events, other.events])
    expect(events.map((event) => event.params.kind)).toEqual(["snapshot"]);
});

it("drops a reader whose authorization was revoked without charging the other consumers", async () => {
  const load = vi.fn(
    async (
      _target: HostStreamTarget,
      _principal: string,
      _signal: AbortSignal,
      context: HostStreamLoadContext,
    ) => {
      if (!(await context.authorized())) throw new Error("unauthorized");
      return { revision: 1, data: { revision: 1 } };
    },
  );
  const { hub } = fixture({ load });
  const revoked = client("revoked"),
    other = client("other");
  revoked.owner.executionAuthorized = async () => false;
  subscribe(hub, revoked.owner);
  subscribe(hub, other.owner);
  await expectSnapshots(other.events, 1);
  expect(revoked.events).toEqual([]);
  expect(hub.closeSubscription("revoked", "subscription")).toBe(false);
  expect(other.events.map((event) => event.params.kind)).toEqual(["snapshot"]);
});

it("gives consumers that subscribe after a resync a fresh failure allowance", async () => {
  let failures = 3;
  const load = vi.fn(async () => {
    if (failures-- > 0) throw new Error("store stalled");
    return { revision: 1, data: { revision: 1 } };
  });
  const { hub } = fixture({ load });
  const first = client("first");
  subscribe(hub, first.owner);
  await vi.waitFor(() => expect(first.events.at(-1)?.params.kind).toBe("resync-required"), {
    timeout: 8_000,
  });
  hub.closeSubscription("first", "subscription");
  failures = 1;
  const late = client("late");
  subscribe(hub, late.owner);
  await vi.waitFor(() => expect(snapshots(late.events)).toHaveLength(1), { timeout: 8_000 });
  expect(late.events.map((event) => event.params.kind)).toEqual(["snapshot"]);
}, 20_000);

it("sends explicit resync instead of unbounded oversize snapshot data", async () => {
  const load = vi.fn(async () => ({ data: { text: "x".repeat(65_536) } }));
  const { hub } = fixture({ load });
  const watching = client("one");
  subscribe(hub, watching.owner);
  await vi.waitFor(() => expect(watching.events.at(-1)?.params.kind).toBe("resync-required"));
  expect(snapshots(watching.events)).toHaveLength(0);
  expect(Buffer.byteLength(JSON.stringify(watching.events[0]))).toBeLessThan(65_536);
});

it("publishes ordered deltas after a baseline and gives a fresh late consumer a full snapshot", async () => {
  let revision = 1;
  const load = vi.fn(
    async (
      _target: HostStreamTarget,
      _principal: string,
      _signal: AbortSignal,
      context: HostStreamLoadContext,
    ): Promise<HostStreamSnapshot> => {
      if (context.forceSnapshot) return { revision, data: { revision, baseline: true } };
      if (context.revision === revision) return { kind: "unchanged", revision };
      return {
        kind: "delta",
        revision,
        baseRevision: context.revision!,
        data: { changed: revision },
      };
    },
  );
  const { hub } = fixture({ load });
  const a = client("first");
  subscribe(hub, a.owner);
  await expectSnapshots(a.events, 1);
  const applied = cursor(a.events[0]);
  hub.acknowledge("first", "subscription", applied);
  revision = 2;
  hub.invalidate(target);
  await vi.waitFor(() => expect(a.events.at(-1)?.params.kind).toBe("delta"));
  expect(a.events.at(-1)?.params.baseRevision).toBe(1);
  hub.invalidate(target);
  await settle();
  expect(a.events).toHaveLength(2);
  const b = client("late");
  subscribe(hub, b.owner);
  await expectSnapshots(b.events, 1);
  expect(b.events[0].params.revision).toBe(2);
  expect(b.events.some((event) => event.params.kind === "delta")).toBe(false);
  const resumed = client("resumed");
  subscribe(hub, resumed.owner, "resume", target, applied);
  await vi.waitFor(() => expect(resumed.events).toHaveLength(2));
  expect(resumed.events.map((event) => event.params.kind)).toEqual(["delta", "snapshot"]);
});

it("does not send an in-flight delta to a consumer that has not received its baseline", async () => {
  const delta = deferred<HostStreamSnapshot>();
  let revision = 1;
  const load = vi.fn(
    async (
      _target: HostStreamTarget,
      _principal: string,
      _signal: AbortSignal,
      context: HostStreamLoadContext,
    ): Promise<HostStreamSnapshot> => {
      if (context.forceSnapshot) return { revision, data: { revision } };
      return await delta.promise;
    },
  );
  const { hub } = fixture({ load });
  const a = client("existing");
  subscribe(hub, a.owner);
  await expectSnapshots(a.events, 1);
  revision = 2;
  hub.invalidate(target);
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  const b = client("joining");
  subscribe(hub, b.owner);
  await settle();
  expect(b.events).toHaveLength(0);
  delta.resolve({ kind: "delta", revision: 2, baseRevision: 1, data: { changed: 2 } });
  await expectSnapshots(b.events, 1);
  expect(b.events.map((event) => event.params.kind)).toEqual(["snapshot"]);
  expect(b.events[0].params.revision).toBe(2);
});

it("makes progress during unrelated commits instead of repeatedly discarding pending reads", async () => {
  const first = deferred<HostStreamSnapshot>();
  let calls = 0;
  const load = vi.fn(async (): Promise<HostStreamSnapshot> =>
    ++calls === 1 ? await first.promise : { revision: 2, data: { revision: 2 } },
  );
  const { hub } = fixture({ load });
  const a = client("progress");
  subscribe(hub, a.owner);
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  for (let index = 0; index < 500; index++) hub.invalidate();
  first.resolve({ revision: 1, data: { revision: 1 } });
  await expectSnapshots(a.events, 2);
  expect(a.events.map((event) => event.params.revision)).toEqual([1, 2]);
  expect(load).toHaveBeenCalledTimes(2);
});

it("coalesces targeted invalidations for at least 250ms without loading another stream", async () => {
  const { hub, load } = fixture({ timing: productionTiming });
  const a = client("coalesced"),
    b = client("unrelated");
  subscribe(hub, a.owner);
  subscribe(hub, b.owner, "other", { kind: "session", sessionId: "other" });
  await expectSnapshots(a.events, 1);
  await expectSnapshots(b.events, 1);
  load.mockClear();
  const authorize = vi.spyOn(a.owner, "authorized");
  for (let i = 0; i < 100; i++) hub.invalidate(target);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(load).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  expect(load.mock.calls[0][0]).toEqual(target);
  expect(authorize).toHaveBeenCalledTimes(1);
});

it("refreshes a healthy stream before another stream's backoff expires", async () => {
  vi.useFakeTimers();
  try {
    const load = vi.fn(async (selected: HostStreamTarget) => {
      if (selected.kind === "session" && selected.sessionId === target.sessionId)
        throw new Error("failed stream");
      return { revision: 1, data: { revision: 1 } };
    });
    const healthy = { kind: "session", sessionId: "healthy" } as const;
    const { hub } = fixture({ load, timing: productionTiming });
    subscribe(hub, client("failing").owner);
    await vi.advanceTimersByTimeAsync(0); // The failing stream schedules its retry first.
    subscribe(hub, client("healthy").owner, "healthy", healthy);
    await vi.advanceTimersByTimeAsync(0);
    hub.invalidate(healthy);
    await vi.advanceTimersByTimeAsync(249);
    expect(load.mock.calls.map(([selected]) => selected)).toEqual([target, healthy]);
    await vi.advanceTimersByTimeAsync(1);
    expect(load.mock.calls.map(([selected]) => selected)).toEqual([target, healthy, healthy]);
    await vi.advanceTimersByTimeAsync(250);
    expect(load.mock.calls.map(([selected]) => selected)).toEqual([
      target,
      healthy,
      healthy,
      target,
    ]);
    hub.close();
  } finally {
    vi.useRealTimers();
  }
});

it("limits one connection without blocking another connection's physical read", async () => {
  const pending = deferred<HostStreamSnapshot | null>();
  const load = vi.fn((_target: HostStreamTarget) => pending.promise);
  const { hub } = fixture({ load, maxConcurrentReads: 2, maxConcurrentReadsPerConnection: 1 });
  const noisy = client("noisy");
  const other = client("other");
  for (let index = 0; index < 4; index++)
    subscribe(hub, noisy.owner, `noisy-${index}`, { kind: "session", sessionId: `noisy-${index}` });
  subscribe(hub, other.owner, "other", { kind: "session", sessionId: "other" });
  await settle();
  expect(load).toHaveBeenCalledTimes(2);
  expect(load.mock.calls.map((args) => args[0])).toContainEqual({
    kind: "session",
    sessionId: "other",
  });
  pending.resolve({ data: { settled: true } });
});

it("aborts a detached reader and lets the next stream read before the original work settles", async () => {
  const pending = deferred<HostStreamSnapshot | null>();
  let originalSignal!: AbortSignal;
  const load = vi.fn(
    (
      _target: HostStreamTarget,
      _principal: string,
      signal: AbortSignal,
    ): Promise<HostStreamSnapshot | null> => {
      originalSignal ??= signal;
      return load.mock.calls.length === 1
        ? pending.promise
        : Promise.resolve({ data: { fresh: true } });
    },
  );
  const { hub } = fixture({ load, maxConcurrentReads: 1, timing: productionTiming });
  const first = client("first");
  const next = client("next");
  subscribe(hub, first.owner, "first", { kind: "session", sessionId: "first" });
  await settle();
  hub.detach("first");
  subscribe(hub, next.owner, "next", { kind: "session", sessionId: "next" });
  await settle();
  expect(originalSignal.aborted).toBe(true);
  expect(load).toHaveBeenCalledTimes(2);
  pending.resolve({ data: { stale: true } });
  await settle();
  expect(load).toHaveBeenCalledTimes(2);
  expect(snapshots(first.events)).toHaveLength(0);
  expect(snapshots(next.events)).toHaveLength(1);
});

it("caps abandoned physical loads at the hard limit until they settle", async () => {
  const pending: Array<ReturnType<typeof deferred<{ data: { revision: number } }>>> = [];
  const load = vi.fn(() => {
    const read = deferred<{ data: { revision: number } }>();
    pending.push(read);
    return read.promise;
  });
  // One logical slot plus the four-load abandoned allowance.
  const { hub } = fixture({ load, maxConcurrentReads: 1 });
  for (let index = 1; index <= 5; index++) {
    const detached = client(`detached-${index}`);
    subscribe(hub, detached.owner, `detached-${index}`, {
      kind: "session",
      sessionId: `detached-${index}`,
    });
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(index));
    hub.detach(`detached-${index}`);
  }
  const waiting = client("waiting");
  subscribe(hub, waiting.owner, "waiting", { kind: "session", sessionId: "waiting" });
  await settle();
  expect(load).toHaveBeenCalledTimes(5);
  // The first abandoned load settling frees one physical slot for the waiter.
  pending[0].resolve({ data: { revision: 1 } });
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(6));
  pending[5].resolve({ data: { revision: 2 } });
  await expectSnapshots(waiting.events, 1);
});

it("rotates queued streams before rereading an earlier invalidated stream", async () => {
  const reads = [
    deferred<HostStreamSnapshot | null>(),
    deferred<HostStreamSnapshot | null>(),
    deferred<HostStreamSnapshot | null>(),
  ];
  const selected: HostStreamTarget[] = [];
  const load = vi.fn((target: HostStreamTarget) => {
    selected.push(target);
    return reads[selected.length - 1]?.promise ?? Promise.resolve({ data: {} });
  });
  const { hub } = fixture({ load, maxConcurrentReads: 1 });
  const owner = client("owner");
  const targets: HostStreamTarget[] = ["first", "second", "third"].map((sessionId) => ({
    kind: "session",
    sessionId,
  }));
  targets.forEach((target, index) => subscribe(hub, owner.owner, `sub-${index}`, target));
  await settle();
  hub.invalidate(targets[0]);
  reads[0].resolve({ data: { first: true } });
  await settle();
  reads[1].resolve({ data: { second: true } });
  await settle();
  expect(selected).toEqual(targets);
  reads[2].resolve({ data: { third: true } });
});

it("does not cache a canceled snapshot while its final authorization check is pending", async () => {
  const authorization = deferred<boolean>();
  const first = client("first");
  let checks = 0;
  first.owner.authorized = () => (++checks === 2 ? authorization.promise : Promise.resolve(true));
  const load = vi.fn(async (): Promise<HostStreamSnapshot> => ({
    data: { read: load.mock.calls.length },
  }));
  const { hub } = fixture({ load });
  subscribe(hub, first.owner);
  await settle();
  expect(checks).toBe(2);
  hub.detach("first");
  const next = client("next");
  subscribe(hub, next.owner);
  authorization.resolve(true);
  // When the coalescing window has already passed, a second fresh read may follow the first.
  // The canceled read is the one that must never arrive.
  await vi.waitFor(() => expect(snapshots(next.events)).not.toHaveLength(0));
  await settle();
  expect(snapshots(next.events)[0].params.data).toEqual({ read: 2 });
  expect(snapshots(next.events).map((event) => event.params.data)).not.toContainEqual({ read: 1 });
  expect(snapshots(first.events)).toHaveLength(0);
});

it("encodes one data snapshot across consumers and keeps legacy consumer mutations isolated", async () => {
  const payload = "雪".repeat(1000);
  const f = fixture({ load: async () => ({ revision: 1, data: { payload } }) });
  const first = client("first");
  const second = client("second");
  first.owner.send = (event) => {
    first.events.push(event);
    if (event.params.data && typeof event.params.data === "object")
      (event.params.data as Record<string, unknown>).payload = "mutated consumer";
    return true;
  };
  const encoded: string[] = [];
  second.owner.sendNormalized = (capture) => {
    const wire = readNormalizedJsonWire(capture);
    expect(JSON.parse(wire.serialized)).toEqual(wire.wire);
    expect(wire.byteLength).toBe(Buffer.byteLength(wire.serialized));
    encoded.push(wire.serialized);
    return true;
  };
  const stringify = vi.spyOn(JSON, "stringify");
  try {
    subscribe(f.hub, first.owner, "first-sub");
    subscribe(f.hub, second.owner, "second-sub");
    await settle();
    expect(encoded).toHaveLength(1);
    expect(JSON.parse(encoded[0]).params.data).toEqual({ payload });
    expect(
      stringify.mock.calls.filter(
        ([value]) =>
          value &&
          typeof value === "object" &&
          (value as Record<string, unknown>).payload === payload,
      ),
    ).toHaveLength(1);
  } finally {
    stringify.mockRestore();
  }
});

it("reaches compact-form streams (tail, delta) from an invalidation of the plain target", async () => {
  let revision = 1;
  const load = vi.fn(async () => ({ revision, data: { revision } }));
  const { hub } = fixture({ load });
  const watcher = client("one");
  const tail = { kind: "session", sessionId: "session", tail: true } as const;
  const delta = { kind: "project", projectId: "p", delta: true } as const;
  subscribe(hub, watcher.owner, "tail", tail);
  subscribe(hub, watcher.owner, "delta", delta);
  await expectSnapshots(watcher.events, 2);
  for (const event of snapshots(watcher.events))
    hub.acknowledge("one", event.params.subscriptionId, cursor(event));
  revision = 2;
  hub.invalidate({ kind: "session", sessionId: "session" });
  hub.invalidate({ kind: "project", projectId: "p" });
  await expectSnapshots(watcher.events, 4);
  hub.resnapshot({ kind: "project", projectId: "p" });
  expect(
    watcher.events.some(
      (event) => event.params.subscriptionId === "delta" && event.params.kind === "resync-required",
    ),
  ).toBe(true);
});

it("sheds only the subscription the socket refused and keeps its siblings streaming", async () => {
  const { hub, advance } = fixture();
  const lagging = client("lagging"),
    healthy = client("healthy");
  const sent: Array<{ kind: string; essential?: boolean }> = [];
  let refuse = false;
  const laggingSend = lagging.owner.send;
  lagging.owner.send = (event, essential) => {
    sent.push({ kind: event.params.kind, essential });
    if (refuse && !essential) return "slow";
    return laggingSend(event, essential);
  };
  subscribe(hub, lagging.owner);
  subscribe(hub, healthy.owner);
  await expectSnapshots(lagging.events, 1);
  await expectSnapshots(healthy.events, 1);
  hub.acknowledge("lagging", "subscription", cursor(lagging.events[0]));
  hub.acknowledge("healthy", "subscription", cursor(healthy.events[0]));
  refuse = true;
  advance();
  await expectSnapshots(healthy.events, 2);
  // The refused snapshot is replaced by one essential resync frame; nothing else is sent.
  expect(sent.at(-1)).toEqual({ kind: "resync-required", essential: true });
  expect(snapshots(lagging.events)).toHaveLength(1);
  expect(lagging.events.at(-1)?.params.kind).toBe("resync-required");
  // A later change no longer reaches the shed subscription; the healthy one keeps receiving.
  hub.acknowledge("healthy", "subscription", cursor(snapshots(healthy.events)[1]));
  advance();
  await expectSnapshots(healthy.events, 3);
  expect(sent.filter((entry) => entry.kind === "snapshot")).toHaveLength(2);
});

it("treats a closed connection (false) as a lost consumer without a resync frame", async () => {
  const { hub, advance } = fixture();
  const gone = client("gone");
  subscribe(hub, gone.owner);
  await expectSnapshots(gone.events, 1);
  gone.access.writable = false;
  hub.acknowledge("gone", "subscription", cursor(gone.events[0]));
  advance();
  await expectSnapshots(gone.events, 2);
  advance();
  await settle();
  expect(snapshots(gone.events)).toHaveLength(2); // pushed once, refused as closed, then inactive
  expect(gone.events.filter((event) => event.params.kind === "resync-required")).toHaveLength(0);
});

it("reuses the loader's captured snapshot bytes instead of serializing the data again", async () => {
  const data = { revision: 1, rows: ["a", "b"] };
  const capture = normalizeJsonWire(data);
  const wire = readNormalizedJsonWire(capture).wire as typeof data;
  const stringify = vi.spyOn(JSON, "stringify");
  try {
    const { hub } = fixture({ load: async () => ({ revision: 1, data: wire, capture }) });
    const { owner, events } = client("captured");
    subscribe(hub, owner);
    await expectSnapshots(events, 1);
    expect(events[0].params.data).toEqual(data);
    expect(stringify.mock.calls.some(([value]) => value === wire)).toBe(false);
  } finally {
    stringify.mockRestore();
  }
});

it("still validates and captures data whose capture does not describe it", async () => {
  const capture = normalizeJsonWire({ revision: 1 });
  const stringify = vi.spyOn(JSON, "stringify");
  try {
    // A foreign capture grants no trust: the unserializable payload must still be rejected.
    const { hub } = fixture({
      load: async () => ({ revision: 1, data: { bad: () => 1 } as never, capture }),
    });
    const { owner, events } = client("foreign");
    subscribe(hub, owner);
    await settle();
    expect(snapshots(events)).toHaveLength(0);
  } finally {
    stringify.mockRestore();
  }
  const data = { revision: 2 };
  const { hub } = fixture({ load: async () => ({ revision: 2, data, capture }) });
  const { owner, events } = client("mismatch");
  subscribe(hub, owner);
  await expectSnapshots(events, 1);
  expect(events[0].params.data).toEqual(data);
});
