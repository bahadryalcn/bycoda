import { afterEach, describe, expect, it, vi } from "vitest";
import { WS_LIMITS } from "../../model/host-contracts";
import {
  EnvironmentRuntime,
  HostCommandUncertainError,
  HostRpcUncertainError,
  streamBulkTimeoutMs,
} from "./environmentRuntime";
import type { ManagedHostConnectionPort, ManagedHostEvent, RuntimeClock } from "./ports";

const runtimes: EnvironmentRuntime[] = [];
afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.close();
});
async function flush() {
  for (let index = 0; index < 40; index++) await Promise.resolve();
}
class TestClock implements RuntimeClock {
  time = 0;
  timers = new Map<object, { at: number; callback: () => void }>();
  now = () => this.time;
  schedule(delay: number, callback: () => void) {
    const key = {};
    this.timers.set(key, { at: this.time + delay, callback });
    return () => {
      this.timers.delete(key);
    };
  }
  advance(ms: number) {
    this.time += ms;
    for (const [key, timer] of this.timers)
      if (timer.at <= this.time) {
        this.timers.delete(key);
        timer.callback();
      }
  }
}
function fixture(clock?: RuntimeClock) {
  let listener: ((event: ManagedHostEvent) => void) | undefined;
  let generation = 1;
  const stopListening = vi.fn();
  const port: ManagedHostConnectionPort = {
    listen: vi.fn(async (callback) => {
      listener = callback;
      return stopListening;
    }),
    attach: vi.fn(async () => {
      listener?.({ kind: "state", phase: "ready", environmentId: "env", generation });
      return true;
    }),
    detach: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    bulk: vi.fn(async () => ({ count: 1 })),
    request: vi.fn(async (method, params) => ({
      generation,
      result:
        method === "subscriptions.open"
          ? {
              subscriptionId: (params as { subscriptionId: string }).subscriptionId,
              streamId: "stream",
            }
          : method === "commands.status"
            ? null
            : { accepted: true },
    })),
  };
  const runtime = new EnvironmentRuntime(
    { environmentId: "env", principalId: "device", accessEpoch: "unlocked" },
    port,
    clock,
  );
  runtimes.push(runtime);
  const ready = (next: number) => {
    generation = next;
    listener?.({ kind: "state", phase: "ready", generation, environmentId: "env" });
  };
  const emit = (
    data: unknown,
    sequence = 1,
    override: Partial<ManagedHostEvent> = {},
    kind: "snapshot" | "resync-required" | "closed" = "snapshot",
    originalId?: string,
  ) => {
    const open = vi
      .mocked(port.request)
      .mock.calls.findLast(([method]) => method === "subscriptions.open");
    listener?.({
      kind: "subscription",
      environmentId: "env",
      generation,
      event: {
        jsonrpc: "2.0",
        method: "subscription.event",
        params: {
          subscriptionId:
            originalId ?? (open?.[1] as { subscriptionId: string })?.subscriptionId ?? "missing",
          streamId: "stream",
          cursor: { epoch: "epoch", sequence },
          kind,
          data,
        },
      },
      ...override,
    } as ManagedHostEvent);
  };
  const calls = (method: string) =>
    vi.mocked(port.request).mock.calls.filter(([name]) => name === method);
  return {
    runtime,
    port,
    ready,
    emit,
    calls,
    stopListening,
    receive: (event: ManagedHostEvent) => listener?.(event),
  };
}

describe("stream payload deadline", () => {
  it("grows with the number of chunks between the default and the transfer lifetime", () => {
    expect(streamBulkTimeoutMs({ totalBytes: 11, chunkBytes: 65_536 })).toBe(12_000);
    expect(streamBulkTimeoutMs({ totalBytes: 1024 * 1024, chunkBytes: 65_536 })).toBe(48_000);
    expect(streamBulkTimeoutMs({ totalBytes: 64 * 1024 * 1024, chunkBytes: 65_536 })).toBe(110_000);
  });
});

describe("environment logical runtime", () => {
  it("normalizes the explicit epic alias once before dispatch and does not retry its admitted failure", async () => {
    const f = fixture();
    vi.mocked(f.port.request).mockRejectedValue(new Error("fixture rejection"));
    await expect(
      f.runtime.request("epics.final-review.recheck", { epicId: "goal", expectedUpdatedAt: 1 }),
    ).rejects.toMatchObject({
      name: "HostRpcUncertainError",
      method: "epics.finalReview.recheck",
      uncertain: true,
      unsupported: false,
    });
    expect(f.calls("epics.finalReview.recheck")).toHaveLength(1);
    expect(f.calls("epics.final-review.recheck")).toHaveLength(0);
  });
  it.each([
    ["epics.list", {}],
    [
      "tasks.save",
      {
        task: {
          id: "task",
          title: "Captured owner payload",
          prompt: "Work",
          projectId: "p",
          harness: "codex",
          model: "fixture",
          runtimeMode: "auto",
        },
      },
    ],
    ["files.write", { projectId: "p", path: "file", expected: "before", content: "after" }],
  ] as const)(
    "keeps submitted %s delivery unknown after local cancellation without stopping or replaying it",
    async (method, params) => {
      const f = fixture();
      let cancel!: () => void, finish!: (reply: { generation: number; result: unknown }) => void;
      vi.mocked(f.port.request).mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const result = f.runtime
        .request(method, params, {
          signal: {
            aborted: false,
            subscribe: (callback) => {
              cancel = callback;
              return () => {};
            },
          },
        })
        .catch((error) => error);
      await flush();
      expect(f.port.request).toHaveBeenCalledOnce();
      const requestId = vi.mocked(f.port.request).mock.calls[0][2].requestId;
      cancel();
      const error = await result;
      expect(error).toBeInstanceOf(HostRpcUncertainError);
      expect(error).toMatchObject({
        method,
        requestId,
        code: "RPC_WS_CANCELLED",
        uncertain: true,
        delivery: "unknown",
        unsupported: false,
      });
      expect(error).not.toHaveProperty("commandId");
      expect(error.message).toBe(
        "The Host operation may have completed. Refresh its state before retrying.",
      );
      expect(f.port.cancel).not.toHaveBeenCalled();
      expect(f.runtime.pendingCount).toBe(0);
      finish({ generation: 1, result: [] });
      await flush();
      expect(f.port.request).toHaveBeenCalledOnce();
    },
  );
  it.each([
    ["projects.list", {}],
    ["subscriptions.open", { subscriptionId: "logical", target: { kind: "environment" } }],
    ["connection.probe", {}],
    ["requests.cancel", { requestId: "other-request" }],
  ] as const)(
    "does not invent provider-work uncertainty for cancelled %s",
    async (method, params) => {
      const f = fixture();
      let cancel!: () => void;
      vi.mocked(f.port.request).mockImplementation(() => new Promise(() => {}));
      const result = f.runtime
        .request(method, params, {
          signal: {
            aborted: false,
            subscribe: (callback) => {
              cancel = callback;
              return () => {};
            },
          },
        })
        .catch((error) => error);
      await flush();
      cancel();
      const error = await result;
      expect(error).not.toBeInstanceOf(HostRpcUncertainError);
      expect(error.uncertain).not.toBe(true);
      expect(f.port.request).toHaveBeenCalledOnce();
    },
  );
  it.each([null, "matching"])(
    "preserves explicit native not-sent evidence before the stateful reply (%s request identity)",
    async (identity) => {
      const f = fixture();
      const failure = Object.assign(new Error("Native validation denied admission"), {
        code: "RPC_WS_VALIDATION",
        uncertain: false,
        unsupported: false,
        requestId: null as string | null,
        commandId: null,
        generation: null,
      });
      vi.mocked(f.port.request).mockImplementation(async (_method, _params, options) => {
        failure.requestId = identity === "matching" ? options.requestId : null;
        throw failure;
      });
      await expect(f.runtime.request("epics.list", {})).rejects.toBe(failure);
      expect(f.port.request).toHaveBeenCalledOnce();
      expect(f.port.cancel).not.toHaveBeenCalled();
    },
  );
  it("does not trust not-sent evidence belonging to another request", async () => {
    const f = fixture();
    vi.mocked(f.port.request).mockRejectedValue(
      Object.assign(new Error("Foreign denial"), {
        code: "RPC_WS_BLOCKED",
        uncertain: false,
        requestId: "another-request",
      }),
    );
    const error = await f.runtime.request("epics.list", {}).catch((error) => error);
    expect(error).toBeInstanceOf(HostRpcUncertainError);
    expect(error.requestId).toBe(vi.mocked(f.port.request).mock.calls[0][2].requestId);
    expect(error.unsupported).toBe(false);
  });
  it("preserves pre-send validation, signal registration and cancellation failures without uncertainty", async () => {
    const f = fixture();
    await expect(f.runtime.request("tasks.save", { unknown: true })).rejects.not.toBeInstanceOf(
      HostRpcUncertainError,
    );
    expect(f.port.attach).not.toHaveBeenCalled();
    const failure = new Error("Signal registration failed");
    await expect(
      f.runtime.request(
        "epics.list",
        {},
        {
          signal: {
            aborted: false,
            subscribe: () => {
              throw failure;
            },
          },
        },
      ),
    ).rejects.toBe(failure);
    await expect(
      f.runtime.request(
        "epics.list",
        {},
        {
          signal: {
            aborted: false,
            subscribe: (callback) => {
              callback();
              return () => {};
            },
          },
        },
      ),
    ).rejects.toMatchObject({ uncertain: false, code: "RPC_WS_CANCELLED" });
    expect(f.port.request).not.toHaveBeenCalled();
    expect(f.port.cancel).not.toHaveBeenCalled();
    expect(f.runtime.pendingCount).toBe(0);
  });
  it("keeps a submitted stateful result unknown after its generation is retired", async () => {
    const f = fixture();
    let finish!: (reply: { generation: number; result: unknown }) => void;
    vi.mocked(f.port.request).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const result = f.runtime.request("epics.list", {}).catch((error) => error);
    await flush();
    f.ready(2);
    finish({ generation: 1, result: [] });
    const error = await result;
    expect(error).toMatchObject({
      name: "HostRpcUncertainError",
      method: "epics.list",
      code: "RPC_WS_INTERRUPTED",
      uncertain: true,
      unsupported: false,
    });
    expect(error).not.toHaveProperty("commandId");
    expect(f.port.request).toHaveBeenCalledOnce();
  });
  it("does not let a secondary bulk not-sent failure erase the original stateful admission", async () => {
    const f = fixture();
    vi.mocked(f.port.request).mockResolvedValue({
      generation: 1,
      result: {
        $bulk: {
          kind: "bulk",
          transferId: "bulk",
          environmentId: "env",
          totalBytes: 2,
          chunkBytes: 2,
          sha256: "a".repeat(64),
          expiresAt: 100,
        },
      },
    });
    const failure = Object.assign(new Error("Bulk negotiation not sent"), {
      code: "RPC_WS_UNSUPPORTED",
      uncertain: false,
      unsupported: true,
      requestId: null,
      commandId: null,
    });
    vi.mocked(f.port.bulk).mockRejectedValue(failure);
    const error = await f.runtime.request("epics.list", {}).catch((error) => error);
    expect(error).toMatchObject({
      name: "HostRpcUncertainError",
      method: "epics.list",
      uncertain: true,
      unsupported: false,
      cause: failure,
    });
    expect(error).not.toHaveProperty("commandId");
    expect(f.port.request).toHaveBeenCalledOnce();
    expect(f.port.bulk).toHaveBeenCalledOnce();
  });
  it("cancels only local waiting during stateful bulk resolution and ignores the later result", async () => {
    const f = fixture();
    let cancel!: () => void, finish!: (value: unknown) => void;
    vi.mocked(f.port.request).mockResolvedValue({
      generation: 1,
      result: {
        $bulk: {
          kind: "bulk",
          transferId: "bulk",
          environmentId: "env",
          totalBytes: 2,
          chunkBytes: 2,
          sha256: "a".repeat(64),
          expiresAt: 100,
        },
      },
    });
    let ioActive = true;
    vi.mocked(f.port.bulk).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = (value) => {
            ioActive = false;
            resolve(value);
          };
        }),
    );
    const result = f.runtime
      .request(
        "epics.list",
        {},
        {
          signal: {
            aborted: false,
            subscribe: (callback) => {
              cancel = callback;
              return () => {};
            },
          },
        },
      )
      .catch((error) => error);
    await flush();
    expect(f.port.bulk).toHaveBeenCalledOnce();
    cancel();
    expect(await result).toMatchObject({
      name: "HostRpcUncertainError",
      method: "epics.list",
      uncertain: true,
      unsupported: false,
    });
    expect(ioActive).toBe(true);
    expect(f.port.cancel).not.toHaveBeenCalled();
    finish([]);
    await flush();
    expect(f.port.request).toHaveBeenCalledOnce();
    expect(f.runtime.pendingCount).toBe(0);
  });
  it.each(["epics.final--review.recheck", "epics.finalReview.unknown", "constructor"])(
    "rejects unknown alias %s before attaching",
    async (method) => {
      const f = fixture();
      await expect(f.runtime.request(method, {})).rejects.toThrow("Unsupported Host RPC method");
      expect(f.port.attach).not.toHaveBeenCalled();
      expect(f.port.request).not.toHaveBeenCalled();
    },
  );
  it("shares target subscriptions, counts consumers, and releases the final demand once", async () => {
    const { runtime, port, calls, stopListening } = fixture();
    const first = runtime.retain(
      { kind: "session", sessionId: "s" },
      { parse: (value) => value, commit: vi.fn() },
    );
    const second = runtime.retain(
      { kind: "session", sessionId: "s" },
      { parse: (value) => value, commit: vi.fn() },
    );
    await flush();
    expect(calls("subscriptions.open")).toHaveLength(1);
    expect(port.attach).toHaveBeenCalledOnce();
    first();
    first();
    await flush();
    expect(calls("subscriptions.close")).toHaveLength(0);
    second();
    second();
    await flush();
    expect(calls("subscriptions.close")).toHaveLength(1);
    expect(runtime.subscriptionCount).toBe(0);
    await runtime.close();
    await runtime.close();
    expect(port.detach).toHaveBeenCalledOnce();
    expect(stopListening).toHaveBeenCalledOnce();
  });
  it.each([false, true])(
    "applies video while an ACK is pending and fences old cursors on reconnect (%s)",
    async (reconnect) => {
      const { runtime, port, emit, calls, ready } = fixture();
      const commit = vi.fn();
      const onError = vi.fn();
      runtime.retain(
        { kind: "deviceVideo", deviceId: "phone", viewerId: "viewer" },
        { parse: (value) => value, commit, onError },
      );
      await flush();
      let release!: () => void;
      vi.mocked(port.request).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = () => resolve({ generation: 1, result: { accepted: true } });
          }),
      );
      for (let sequence = 1; sequence <= 4; sequence++) {
        emit({ sequence }, sequence);
        await flush();
      }
      expect(commit).toHaveBeenCalledTimes(4);
      expect(calls("subscriptions.ack")).toHaveLength(1);
      if (reconnect) ready(2);
      release();
      await flush();
      expect(onError).not.toHaveBeenCalled();
      expect(calls("subscriptions.ack")).toHaveLength(reconnect ? 1 : 2);
      if (!reconnect)
        expect(calls("subscriptions.ack")[1]?.[1]).toMatchObject({ cursor: { sequence: 4 } });
    },
  );
  it("reports an unaccepted video ACK only to the current subscription", async () => {
    const { runtime, port, emit } = fixture();
    const onError = vi.fn();
    runtime.retain(
      { kind: "deviceVideo", deviceId: "phone", viewerId: "viewer" },
      { parse: (value) => value, commit: vi.fn(), onError },
    );
    await flush();
    vi.mocked(port.request).mockResolvedValueOnce({ generation: 1, result: { accepted: false } });
    emit({ sequence: 1 });
    await flush();
    expect(onError).toHaveBeenCalledOnce();
    expect(onError.mock.calls[0]![0].message).toContain("did not acknowledge");
  });
  it("waits for application commit before ACK and resumes from the applied cursor", async () => {
    const { runtime, emit, calls, ready } = fixture();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    runtime.retain(
      { kind: "session", sessionId: "s" },
      { parse: (value) => value, commit: () => held },
    );
    await flush();
    emit({ count: 1 }, 5);
    await flush();
    expect(calls("subscriptions.ack")).toHaveLength(0);
    release();
    await flush();
    expect(calls("subscriptions.ack")[0]?.[1]).toMatchObject({
      cursor: { epoch: "epoch", sequence: 5 },
    });
    ready(2);
    await flush();
    expect(calls("subscriptions.open")[1]?.[1]).toMatchObject({
      cursor: { epoch: "epoch", sequence: 5 },
    });
  });
  it("fetches bulk natively, validates domain data, then commits and ACKs", async () => {
    const { runtime, port, emit, calls } = fixture();
    const seen: number[] = [];
    runtime.retain(
      { kind: "project", projectId: "p" },
      {
        parse: (value) => {
          if (
            typeof value !== "object" ||
            value === null ||
            !("count" in value) ||
            typeof value.count !== "number"
          )
            throw new Error("Invalid projection");
          return value.count;
        },
        commit: (count) => {
          seen.push(count);
        },
      },
    );
    await flush();
    emit({
      $bulk: {
        kind: "bulk",
        transferId: "t",
        environmentId: "env",
        totalBytes: 11,
        chunkBytes: 11,
        sha256: "a".repeat(64),
        expiresAt: 100,
      },
    });
    await flush();
    expect(port.bulk).toHaveBeenCalledOnce();
    expect(port.bulk).toHaveBeenCalledWith(expect.anything(), { responseTimeoutMs: 12_000 });
    expect(seen).toEqual([1]);
    expect(calls("subscriptions.ack")).toHaveLength(1);
  });
  it("takes a fresh snapshot when a stream payload reference is no longer fetchable", async () => {
    const { runtime, port, emit, calls } = fixture();
    const seen: unknown[] = [];
    const errors = vi.fn();
    runtime.retain(
      { kind: "project", projectId: "p" },
      { parse: (value) => value, commit: (value) => void seen.push(value), onError: errors },
    );
    await flush();
    // A late or reused reference once surfaced as "Data has not been verified" for good.
    vi.mocked(port.bulk).mockRejectedValueOnce(
      Object.assign(new Error("Host bulk reference is no longer owned by this window"), {
        code: "RPC_WS_BULK_GRANT",
      }),
    );
    emit({
      $bulk: {
        kind: "bulk",
        transferId: "t",
        environmentId: "env",
        totalBytes: 11,
        chunkBytes: 11,
        sha256: "a".repeat(64),
        expiresAt: 100,
      },
    });
    await flush();
    expect(calls("subscriptions.close")).toHaveLength(1);
    expect(calls("subscriptions.open")).toHaveLength(2);
    expect(calls("subscriptions.open")[1]?.[1]).not.toHaveProperty("cursor");
    emit({ count: 2 }, 1);
    await flush();
    expect(seen).toEqual([{ count: 2 }]);
    expect(calls("subscriptions.ack")).toHaveLength(1);
    expect(errors).not.toHaveBeenCalled();
  });
  it("does not ACK malformed bulk descriptors, wrong environments, or failed domain application", async () => {
    const { runtime, port, emit, calls } = fixture();
    const commit = vi.fn();
    const errors = vi.fn();
    runtime.retain(
      { kind: "project", projectId: "p" },
      {
        parse: () => {
          throw new Error("Invalid projection");
        },
        commit,
        onError: errors,
      },
    );
    await flush();
    emit({ $bulk: { kind: "bulk" } });
    await flush();
    emit(
      {
        $bulk: {
          kind: "bulk",
          transferId: "t",
          environmentId: "other",
          totalBytes: 1,
          chunkBytes: 1,
          sha256: "a".repeat(64),
          expiresAt: 100,
        },
      },
      2,
    );
    await flush();
    emit({ count: "invalid" }, 3);
    await flush();
    expect(port.bulk).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
    expect(calls("subscriptions.ack")).toHaveLength(0);
    expect(errors).toHaveBeenCalled();
  });
  it("rejects stale generation/access callbacks while a consumer is awaiting its commit", async () => {
    const { runtime, emit, calls, ready } = fixture();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const applied = vi.fn();
    runtime.retain(
      { kind: "session", sessionId: "s" },
      {
        parse: (value) => value,
        commit: async (_value, input) => {
          await held;
          if (input.isCurrent()) applied();
        },
      },
    );
    await flush();
    emit({ data: 1 });
    await flush();
    ready(2);
    release();
    await flush();
    expect(applied).not.toHaveBeenCalled();
    expect(calls("subscriptions.ack")).toHaveLength(0);
    emit({ data: 2 }, 2, { environmentId: "wrong" });
    await flush();
    expect(applied).not.toHaveBeenCalled();
  });
  it("applies deletion before a stalled commit settles and never ACKs the old content", async () => {
    const { runtime, emit, calls } = fixture();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const applied = vi.fn();
    const closed = vi.fn();
    runtime.retain(
      { kind: "session", sessionId: "s" },
      {
        parse: (value) => value,
        commit: async (_value, input) => {
          await held;
          if (input.isCurrent()) applied();
        },
        closed,
      },
    );
    await flush();
    emit({ data: 1 });
    await flush();
    emit(undefined, 2, {}, "closed");
    await flush();
    expect(closed).toHaveBeenCalledOnce();
    expect(runtime.subscriptionCount).toBe(0);
    release();
    await flush();
    expect(applied).not.toHaveBeenCalled();
    expect(calls("subscriptions.ack")).toHaveLength(0);
  });
  it.each(["closed", "resync-required"] as const)(
    "fences an early %s before releasing the opening baseline",
    async (kind) => {
      const { runtime, port, emit, calls } = fixture();
      const original = vi.mocked(port.request).getMockImplementation()!;
      let release!: (reply: { generation: number; result: unknown }) => void;
      const held = new Promise<{ generation: number; result: unknown }>((done) => {
        release = done;
      });
      let first = true;
      vi.mocked(port.request).mockImplementation(async (...args) => {
        if (args[0] === "subscriptions.open" && first) {
          first = false;
          return held;
        }
        return original(...args);
      });
      const commit = vi.fn(),
        closed = vi.fn();
      runtime.retain(
        { kind: "session", sessionId: "s" },
        { parse: (value) => value, commit, closed },
      );
      await flush();
      const id = (calls("subscriptions.open")[0][1] as { subscriptionId: string }).subscriptionId;
      emit({ private: "old baseline" });
      emit(undefined, 2, {}, kind);
      release({ generation: 1, result: { subscriptionId: id, streamId: "stream" } });
      await flush();
      expect(commit).not.toHaveBeenCalled();
      expect(calls("subscriptions.ack")).toHaveLength(0);
      if (kind === "closed") expect(closed).toHaveBeenCalledOnce();
      else {
        expect(calls("subscriptions.open")).toHaveLength(2);
        emit({ fresh: true }, 3);
        await flush();
        expect(commit).toHaveBeenCalledOnce();
      }
    },
  );
  it("resynchronizes a project immediately while its old bulk download is stalled", async () => {
    const { runtime, port, emit, calls } = fixture();
    let release!: (value: unknown) => void;
    vi.mocked(port.bulk).mockImplementation(
      () =>
        new Promise((done) => {
          release = done;
        }),
    );
    const commit = vi.fn();
    runtime.retain({ kind: "project", projectId: "p" }, { parse: (value) => value, commit });
    await flush();
    emit({
      $bulk: {
        kind: "bulk",
        transferId: "t",
        environmentId: "env",
        totalBytes: 1,
        chunkBytes: 1,
        sha256: "a".repeat(64),
        expiresAt: 100,
      },
    });
    await flush();
    emit(undefined, 2, {}, "resync-required");
    await flush();
    expect(calls("subscriptions.open")).toHaveLength(2);
    emit({ sessions: [] }, 3);
    await flush();
    expect(commit).toHaveBeenCalledOnce();
    expect(calls("subscriptions.ack")).toHaveLength(1);
    release({ sessions: ["deleted"] });
    await flush();
    expect(commit).toHaveBeenCalledOnce();
    expect(calls("subscriptions.ack")).toHaveLength(1);
  });
  it("never ACKs an old cursor using a new logical demand created during commit", async () => {
    const { runtime, emit, calls } = fixture();
    let joined = false;
    runtime.retain(
      { kind: "session", sessionId: "s" },
      {
        parse: (value) => value,
        commit: () => {
          if (joined) return;
          joined = true;
          queueMicrotask(() =>
            runtime.retain(
              { kind: "session", sessionId: "s" },
              {
                parse: (value) => value,
                commit: vi.fn(),
              },
            ),
          );
        },
      },
    );
    await flush();
    emit({ data: "old baseline" }, 1);
    await flush();
    expect(calls("subscriptions.open")).toHaveLength(2);
    expect(calls("subscriptions.ack")).toHaveLength(0);
    emit({ data: "fresh baseline" }, 2);
    await flush();
    expect(calls("subscriptions.ack")).toHaveLength(1);
    expect(calls("subscriptions.ack")[0][1]).toMatchObject({ cursor: { sequence: 2 } });
  });
  it("drops a pending bulk snapshot immediately when its stream is deleted", async () => {
    const { runtime, port, emit, calls } = fixture();
    let release!: (value: unknown) => void;
    vi.mocked(port.bulk).mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const commit = vi.fn();
    const closed = vi.fn();
    runtime.retain(
      { kind: "session", sessionId: "s" },
      { parse: (value) => value, commit, closed },
    );
    await flush();
    emit({
      $bulk: {
        kind: "bulk",
        transferId: "t",
        environmentId: "env",
        totalBytes: 1,
        chunkBytes: 1,
        sha256: "a".repeat(64),
        expiresAt: 100,
      },
    });
    await flush();
    emit(undefined, 2, {}, "closed");
    await flush();
    expect(closed).toHaveBeenCalledOnce();
    release({ data: 1 });
    await flush();
    expect(commit).not.toHaveBeenCalled();
    expect(calls("subscriptions.ack")).toHaveLength(0);
  });
  it("rejects data when native bulk finishes in a different generation", async () => {
    const { runtime, port, emit, calls, ready } = fixture();
    let release!: (value: unknown) => void;
    vi.mocked(port.bulk).mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const commit = vi.fn();
    runtime.retain({ kind: "session", sessionId: "s" }, { parse: (value) => value, commit });
    await flush();
    emit({
      $bulk: {
        kind: "bulk",
        transferId: "t",
        environmentId: "env",
        totalBytes: 1,
        chunkBytes: 1,
        sha256: "a".repeat(64),
        expiresAt: 100,
      },
    });
    await flush();
    ready(2);
    release({ data: 1 });
    await flush();
    expect(commit).not.toHaveBeenCalled();
    expect(calls("subscriptions.ack")).toHaveLength(0);
  });
  it("never replays an uncertain command and retains its original reconciliation ID", async () => {
    const { runtime, port, ready, calls } = fixture();
    vi.mocked(port.request).mockImplementation(async (method) => {
      if (method === "commands.dispatch") throw new Error("lost acknowledgement");
      return { generation: 2, result: null };
    });
    const command = { type: "send", commandId: "original", sessionId: "s", text: "once" };
    await expect(
      runtime.request("commands.dispatch", command, { commandId: "original" }),
    ).rejects.toMatchObject({
      name: "HostCommandUncertainError",
      commandId: "original",
      delivery: "unknown",
    });
    ready(2);
    await flush();
    expect(calls("commands.dispatch")).toHaveLength(1);
    expect(await runtime.request("commands.status", { commandId: "original" })).toBeNull();
    expect(calls("commands.dispatch")).toHaveLength(1);
  });
  it("preserves a matching accepted receipt across a native generation change", async () => {
    const { runtime, port, ready } = fixture();
    vi.mocked(port.request).mockImplementation(async () => {
      ready(2);
      return { generation: 1, result: { commandId: "c", sessionId: "s", revision: 3 } };
    });
    expect(
      await runtime.request("commands.dispatch", {
        type: "send",
        commandId: "c",
        sessionId: "s",
        text: "once",
      }),
    ).toEqual({ commandId: "c", sessionId: "s", revision: 3 });
  });
  it("retries an interrupted query once after the connection is ready again", async () => {
    const f = fixture();
    const interrupted = Object.assign(new Error("Connection changed"), {
      code: "RPC_WS_INTERRUPTED",
      uncertain: false,
    });
    vi.mocked(f.port.request).mockRejectedValueOnce(interrupted);
    const result = await f.runtime.request("commands.status", { commandId: "c" });
    expect(result).toBeNull();
    expect(f.calls("commands.status")).toHaveLength(2);
  });
  it("waits for the connection before replaying an interrupted query and then gives up", async () => {
    const clock = new TestClock();
    const f = fixture(clock);
    await f.runtime.start();
    f.receive({ kind: "state", phase: "connecting", environmentId: "env", generation: 2 } as never);
    vi.mocked(f.port.request).mockRejectedValue(
      Object.assign(new Error("Connection changed"), { code: "RPC_WS_INTERRUPTED" }),
    );
    const pending = f.runtime.request("commands.status", { commandId: "c" }).catch((e) => e);
    await flush();
    clock.advance(10_000);
    expect(await pending).toMatchObject({ code: "RPC_WS_INTERRUPTED" });
    expect(f.calls("commands.status")).toHaveLength(1);
  });
  it("never replays an interrupted command or effectful request", async () => {
    const f = fixture();
    vi.mocked(f.port.request).mockRejectedValue(
      Object.assign(new Error("Connection changed"), { code: "RPC_WS_INTERRUPTED" }),
    );
    await expect(f.runtime.request("epics.list", {})).rejects.toMatchObject({
      name: "HostRpcUncertainError",
    });
    expect(f.calls("epics.list")).toHaveLength(1);
  });
  it("cancels outstanding queries and ignores late replies on scope release", async () => {
    const { runtime, port } = fixture();
    let release!: (value: { generation: number; result: unknown }) => void;
    vi.mocked(port.request).mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const pending = runtime.request("commands.status", { commandId: "c" }).catch((error) => error);
    await flush();
    await runtime.close();
    expect(await pending).toBeInstanceOf(Error);
    expect(port.cancel).toHaveBeenCalledOnce();
    release({ generation: 1, result: null });
    await flush();
    expect(runtime.pendingCount).toBe(0);
  });
  it("does not keep a native listener when a scope closes before listen resolves", async () => {
    const { runtime, port, stopListening } = fixture();
    let release!: (value: () => void) => void;
    vi.mocked(port.listen).mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const starting = runtime.start();
    await runtime.close();
    release(stopListening);
    await starting;
    expect(stopListening).toHaveBeenCalledOnce();
    expect(port.attach).not.toHaveBeenCalled();
  });
  it("rejects malformed command metadata without a native request", async () => {
    const { runtime, port } = fixture();
    await expect(
      runtime.request("commands.dispatch", {
        type: "send",
        commandId: "c",
        sessionId: "s",
        text: "hi",
        extra: true,
      }),
    ).rejects.not.toBeInstanceOf(HostCommandUncertainError);
    expect(port.request).not.toHaveBeenCalled();
  });
  it("reserves canonical control capacity when all 64 normal read slots are occupied", async () => {
    const { runtime, port, calls } = fixture();
    vi.mocked(port.request).mockImplementation(() => new Promise(() => {}));
    const normal = Array.from({ length: 64 }, (_, index) =>
      runtime.request("sessions.get", { sessionId: `s-${index}` }).catch((error) => error),
    );
    await flush();
    expect(calls("sessions.get")).toHaveLength(64);
    await expect(runtime.request("sessions.get", { sessionId: "overflow" })).rejects.toThrow(
      "pending read",
    );
    const status = runtime
      .request("commands.status", { commandId: "original" })
      .catch((error) => error);
    const stop = runtime
      .request("commands.dispatch", {
        type: "cancel",
        commandId: "stop",
        sessionId: "s",
        runId: "run",
      })
      .catch((error) => error);
    const cancellation = runtime
      .request("requests.cancel", { requestId: "query" })
      .catch((error) => error);
    await flush();
    expect(calls("commands.status")).toHaveLength(1);
    expect(calls("commands.dispatch")).toHaveLength(1);
    expect(calls("requests.cancel")).toHaveLength(1);
    expect(runtime.pendingCount).toBe(67);
    await runtime.close();
    await Promise.all([...normal, status, stop, cancellation]);
    expect(runtime.pendingCount).toBe(0);
  });
  it("preserves a validated definite native failure instead of changing it into uncertainty", async () => {
    const { runtime, port, calls } = fixture();
    const failure = Object.assign(new Error("RPC_WS_BLOCKED: Device authorization was revoked."), {
      code: "RPC_WS_BLOCKED",
      commandId: "original",
      uncertain: false,
      unsupported: false,
    });
    vi.mocked(port.request).mockRejectedValue(failure);
    await expect(
      runtime.request("commands.dispatch", {
        type: "send",
        commandId: "original",
        sessionId: "s",
        text: "once",
      }),
    ).rejects.toBe(failure);
    expect(calls("commands.dispatch")).toHaveLength(1);
  });
  it("recovers resync-required on a healthy socket with a fresh ID and ignores old replay-gap packets", async () => {
    const { runtime, port, emit, calls } = fixture();
    const commit = vi.fn();
    runtime.retain({ kind: "session", sessionId: "s" }, { parse: (value) => value, commit });
    await flush();
    emit({ value: "old" }, 1);
    await flush();
    const original = calls("subscriptions.open")[0];
    if (!original) throw new Error("Expected an opened subscription");
    const originalId = (original[1] as { subscriptionId: string }).subscriptionId;
    emit(undefined, 2, {}, "resync-required", originalId);
    emit({ value: "late-gap-snapshot" }, 3, {}, "snapshot", originalId);
    await flush();
    expect(port.attach).toHaveBeenCalledOnce();
    expect(port.detach).not.toHaveBeenCalled();
    expect(calls("subscriptions.open")).toHaveLength(2);
    const reopened = calls("subscriptions.open")[1]?.[1] as {
      subscriptionId: string;
      cursor?: unknown;
    };
    expect(reopened.subscriptionId).not.toBe(originalId);
    expect(reopened).not.toHaveProperty("cursor");
    expect(commit).toHaveBeenCalledTimes(1);
    emit({ value: "fresh" }, 4);
    await flush();
    expect(commit.mock.calls.map(([value]) => value)).toEqual([
      { value: "old" },
      { value: "fresh" },
    ]);
    expect(calls("subscriptions.ack")).toHaveLength(2);
    expect(calls("subscriptions.ack")[1]?.[1]).toMatchObject({
      subscriptionId: reopened.subscriptionId,
      cursor: { sequence: 4 },
    });
  });
  it("bounds consecutive healthy-socket resyncs instead of opening a logical retry storm", async () => {
    const { runtime, port, emit, calls } = fixture();
    const errors = vi.fn();
    runtime.retain(
      { kind: "session", sessionId: "s" },
      { parse: (value) => value, commit: vi.fn(), onError: errors },
    );
    await flush();
    for (let sequence = 1; sequence <= 4; sequence++) {
      emit(undefined, sequence, {}, "resync-required");
      await flush();
    }
    expect(calls("subscriptions.open")).toHaveLength(3);
    expect(errors).toHaveBeenCalledOnce();
    expect(port.attach).toHaveBeenCalledOnce();
    expect(port.detach).not.toHaveBeenCalled();
  });
  it("supersedes an application backlog without letting its retired commit overwrite a fresh snapshot", async () => {
    const { runtime, emit, calls } = fixture();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const applied: unknown[] = [];
    runtime.retain(
      { kind: "session", sessionId: "s" },
      {
        parse: (value) => value,
        commit: async (value, input) => {
          if (value === "held") await held;
          if (input.isCurrent()) applied.push(value);
        },
      },
    );
    await flush();
    emit("held", 1);
    await flush();
    for (let sequence = 2; sequence <= 34; sequence++) emit("queued-old", sequence);
    await flush();
    expect(calls("subscriptions.open")).toHaveLength(2);
    emit("fresh", 35);
    await flush();
    expect(applied).toEqual(["fresh"]);
    release();
    await flush();
    expect(applied).toEqual(["fresh"]);
    expect(calls("subscriptions.ack")).toHaveLength(1);
  });
  it("gives a later consumer a fresh logical snapshot while retaining one physical owner", async () => {
    const { runtime, port, emit, calls } = fixture();
    const later = vi.fn();
    runtime.retain(
      { kind: "project", projectId: "p" },
      { parse: (value) => value, commit: vi.fn() },
    );
    await flush();
    emit({ value: 1 });
    await flush();
    runtime.retain({ kind: "project", projectId: "p" }, { parse: (value) => value, commit: later });
    await flush();
    expect(calls("subscriptions.open")).toHaveLength(2);
    emit({ value: 2 }, 2);
    await flush();
    expect(later).toHaveBeenCalledOnce();
    expect(port.attach).toHaveBeenCalledOnce();
  });
  it("does not submit a command when cancellation arrives during signal registration", async () => {
    const { runtime, port } = fixture();
    const release = vi.fn();
    await expect(
      runtime.request(
        "commands.dispatch",
        { type: "send", commandId: "cancelled-before-send", sessionId: "s", text: "no effect" },
        {
          signal: {
            aborted: false,
            subscribe: (callback) => {
              callback();
              return release;
            },
          },
        },
      ),
    ).rejects.toMatchObject({
      commandId: "cancelled-before-send",
      uncertain: false,
      code: "RPC_WS_CANCELLED",
    });
    expect(port.request).not.toHaveBeenCalled();
    expect(port.cancel).not.toHaveBeenCalled();
    expect(runtime.pendingCount).toBe(0);
    expect(release).toHaveBeenCalledOnce();
  });
  it.each([
    ["authentication", "auth", "RPC_WS_BLOCKED"],
    ["identity", "identity", "RPC_WS_IDENTITY"],
    ["schema", "schema", "RPC_WS_SCHEMA"],
    [undefined, "schema", "RPC_WS_SCHEMA"],
  ] as const)(
    "preserves native blocked category %s and rejects later data",
    async (category, failure, code) => {
      const { runtime, receive, emit, calls, port } = fixture();
      const errors = vi.fn();
      const commit = vi.fn();
      runtime.retain(
        { kind: "session", sessionId: "s" },
        { parse: (value) => value, commit, onError: errors },
      );
      await flush();
      emit({ data: 1 });
      await flush();
      receive({
        kind: "state",
        environmentId: "env",
        generation: 1,
        phase: "blocked",
        category,
      });
      emit({ data: 2 }, 2);
      await flush();
      expect(runtime.state).toMatchObject({
        transport: "blocked",
        content: "stale",
        failure,
      });
      expect(errors).toHaveBeenCalledOnce();
      expect(errors.mock.calls[0][0]).toMatchObject({
        code,
        generation: 1,
        message: `${code}: Host connection admission was refused`,
      });
      expect(commit).toHaveBeenCalledOnce();
      expect(calls("subscriptions.ack")).toHaveLength(1);
      expect(port.attach).toHaveBeenCalledOnce();
    },
  );
  it("ignores blocked events from another environment or a retired generation", async () => {
    const { runtime, receive, ready } = fixture();
    const errors = vi.fn();
    runtime.retain(
      { kind: "session", sessionId: "s" },
      { parse: (value) => value, commit: vi.fn(), onError: errors },
    );
    await flush();
    ready(2);
    await flush();
    receive({
      kind: "state",
      environmentId: "other",
      generation: 2,
      phase: "blocked",
      category: "identity",
    });
    receive({
      kind: "state",
      environmentId: "env",
      generation: 1,
      phase: "blocked",
      category: "authentication",
    });
    expect(runtime.state.transport).toBe("ready");
    expect(errors).not.toHaveBeenCalled();
  });
  it("keeps a closed network route distinct from blocked admission", async () => {
    const { runtime, receive, port } = fixture();
    const errors = vi.fn();
    runtime.retain(
      { kind: "session", sessionId: "s" },
      { parse: (value) => value, commit: vi.fn(), onError: errors },
    );
    await flush();
    receive({
      kind: "state",
      environmentId: "env",
      generation: 1,
      phase: "closed",
    });
    expect(errors).toHaveBeenCalledOnce();
    expect(errors.mock.calls[0][0]).not.toHaveProperty("code");
    expect(runtime.state.transport).toBe("closed");
    expect(port.detach).toHaveBeenCalledOnce();
  });
  it("queues the ninth control FIFO and deducts queue time from its original deadline", async () => {
    const clock = new TestClock();
    const { runtime, port, calls } = fixture(clock);
    const releases = new Map<string, (value: { generation: number; result: null }) => void>();
    vi.mocked(port.request).mockImplementation(
      (_method, params) =>
        new Promise((resolve) => {
          releases.set((params as { commandId: string }).commandId, resolve);
        }),
    );
    const jobs = Array.from({ length: 9 }, (_, i) =>
      runtime.request("commands.status", { commandId: `c-${i}` }, { responseTimeoutMs: 12000 }),
    );
    await flush();
    expect(calls("commands.status")).toHaveLength(8);
    clock.advance(3000);
    releases.get("c-0")!({ generation: 1, result: null });
    await flush();
    expect(calls("commands.status")).toHaveLength(9);
    expect(calls("commands.status")[8][2].responseTimeoutMs).toBe(9000);
    for (let i = 1; i < 9; i++) releases.get(`c-${i}`)!({ generation: 1, result: null });
    await Promise.all(jobs);
    expect(clock.timers.size).toBe(0);
  });

  it("does not dispatch a queued cancelled, expired, or changed-generation request", async () => {
    const clock = new TestClock();
    const { runtime, port, calls, ready } = fixture(clock);
    vi.mocked(port.request).mockImplementation(() => new Promise(() => {}));
    const active = Array.from({ length: 8 }, (_, i) =>
      runtime.request("commands.status", { commandId: `active-${i}` }).catch((error) => error),
    );
    await flush();
    let cancel!: () => void;
    const cancelled = runtime
      .request(
        "commands.status",
        { commandId: "cancelled" },
        {
          signal: {
            aborted: false,
            subscribe: (callback) => {
              cancel = callback;
              return () => {};
            },
          },
        },
      )
      .catch((error) => error);
    const expired = runtime
      .request("commands.status", { commandId: "expired" }, { responseTimeoutMs: 100 })
      .catch((error) => error);
    const changed = runtime
      .request("commands.status", { commandId: "changed" })
      .catch((error) => error);
    await flush();
    cancel();
    clock.advance(100);
    ready(2);
    expect(await cancelled).toMatchObject({ code: "RPC_WS_CANCELLED", uncertain: false });
    expect(await expired).toMatchObject({ code: "RPC_WS_DEADLINE", uncertain: false });
    expect(await changed).toMatchObject({ code: "RPC_WS_UNAVAILABLE", uncertain: false });
    expect(calls("commands.status")).toHaveLength(8);
    expect(port.cancel).not.toHaveBeenCalled();
    await runtime.close();
    await Promise.all(active);
  });

  it("retains a control slot until the native promise settles after local cancellation", async () => {
    const { runtime, port, calls } = fixture(new TestClock());
    const releases: Array<(value: { generation: number; result: null }) => void> = [];
    vi.mocked(port.request).mockImplementation(
      () => new Promise((resolve) => releases.push(resolve)),
    );
    let cancel!: () => void;
    const first = runtime
      .request(
        "commands.status",
        { commandId: "first" },
        {
          signal: {
            aborted: false,
            subscribe: (callback) => {
              cancel = callback;
              return () => {};
            },
          },
        },
      )
      .catch((error) => error);
    const rest = Array.from({ length: 7 }, (_, i) =>
      runtime.request("commands.status", { commandId: `other-${i}` }).catch((error) => error),
    );
    await flush();
    const queued = runtime
      .request("commands.status", { commandId: "queued" })
      .catch((error) => error);
    await flush();
    cancel();
    await first;
    await flush();
    expect(calls("commands.status")).toHaveLength(8);
    releases[0]({ generation: 1, result: null });
    await flush();
    expect(calls("commands.status")).toHaveLength(9);
    for (const release of releases.slice(1)) release({ generation: 1, result: null });
    await Promise.all([...rest, queued]);
  });

  it("opens subscription demands up to maxSubscriptionControlsPerSocket while queuing the next", async () => {
    const { runtime, port, calls } = fixture(new TestClock());
    const limit = WS_LIMITS.maxSubscriptionControlsPerSocket;
    const releases: Array<() => void> = [];
    vi.mocked(port.request).mockImplementation((method, params) => {
      if (method !== "subscriptions.open")
        return Promise.resolve({ generation: 1, result: { accepted: true } });
      return new Promise((resolve) =>
        releases.push(() =>
          resolve({
            generation: 1,
            result: {
              subscriptionId: (params as { subscriptionId: string }).subscriptionId,
              streamId: "stream",
            },
          }),
        ),
      );
    });
    for (let i = 0; i < limit + 1; i++)
      runtime.retain(
        { kind: "session", sessionId: `s-${i}` },
        { parse: (value) => value, commit: () => {} },
      );
    await flush();
    expect(calls("subscriptions.open")).toHaveLength(limit);
    releases[0]();
    await flush();
    expect(calls("subscriptions.open")).toHaveLength(limit + 1);
    for (const release of releases.slice(1)) release();
    await flush();
  });
  it("bounds queued controls and closes without cancelling unsubmitted requests", async () => {
    const { runtime, port, calls } = fixture(new TestClock());
    vi.mocked(port.request).mockImplementation(() => new Promise(() => {}));
    const jobs = Array.from({ length: 72 }, (_, i) =>
      runtime.request("commands.status", { commandId: `bounded-${i}` }).catch((error) => error),
    );
    await flush();
    expect(calls("commands.status")).toHaveLength(8);
    expect(runtime.pendingCount).toBe(72);
    await expect(
      runtime.request("commands.dispatch", {
        type: "cancel",
        commandId: "overflow",
        sessionId: "s",
        runId: "r",
      }),
    ).rejects.toMatchObject({ code: "RPC_WS_OVERLOAD", uncertain: false, commandId: "overflow" });
    await runtime.close();
    const outcomes = await Promise.all(jobs);
    expect(outcomes.slice(8).every((error) => error.uncertain === false)).toBe(true);
    expect(port.cancel).toHaveBeenCalledTimes(8);
    expect(calls("commands.status")).toHaveLength(8);
    expect(runtime.pendingCount).toBe(0);
  });

  it("passes only remaining response budget to bulk resolution", async () => {
    const clock = new TestClock();
    const { runtime, port } = fixture(clock);
    let deliver!: (value: { generation: number; result: unknown }) => void;
    vi.mocked(port.request).mockImplementation(
      () =>
        new Promise((resolve) => {
          deliver = resolve;
        }),
    );
    vi.mocked(port.bulk).mockImplementation(() => new Promise(() => {}));
    const result = runtime
      .request("epics.list", {}, { responseTimeoutMs: 12000 })
      .catch((error) => error);
    await flush();
    clock.advance(3000);
    deliver({
      generation: 1,
      result: {
        $bulk: {
          kind: "bulk",
          transferId: "bulk",
          environmentId: "env",
          totalBytes: 2,
          chunkBytes: 2,
          sha256: "a".repeat(64),
          expiresAt: 100,
        },
      },
    });
    await flush();
    expect(port.bulk).toHaveBeenCalledWith(expect.anything(), { responseTimeoutMs: 9000 });
    clock.advance(9000);
    expect(await result).toMatchObject({ name: "HostRpcUncertainError", uncertain: true });
  });
  it("rejects a queued command on a blocked event with its original identity", async () => {
    const { runtime, port, calls, receive } = fixture(new TestClock());
    vi.mocked(port.request).mockImplementation(() => new Promise(() => {}));
    const active = Array.from({ length: 8 }, (_, i) =>
      runtime.request("commands.status", { commandId: `held-${i}` }).catch((error) => error),
    );
    await flush();
    const queued = runtime
      .request("commands.dispatch", {
        type: "cancel",
        commandId: "queued-command",
        sessionId: "s",
        runId: "r",
      })
      .catch((error) => error);
    await flush();
    receive({
      kind: "state",
      environmentId: "env",
      generation: 1,
      phase: "blocked",
      category: "authentication",
    });
    expect(await queued).toMatchObject({
      code: "RPC_WS_BLOCKED",
      uncertain: false,
      commandId: "queued-command",
    });
    expect(calls("commands.dispatch")).toHaveLength(0);
    expect(port.cancel).not.toHaveBeenCalled();
    await runtime.close();
    await Promise.all(active);
  });
  it("counts startup time against a command deadline before any native request", async () => {
    const clock = new TestClock();
    const { runtime, port } = fixture(clock);
    let finishListen!: (stop: () => void) => void;
    vi.mocked(port.listen).mockImplementation(
      () =>
        new Promise((resolve) => {
          finishListen = resolve;
        }),
    );
    const command = runtime
      .request(
        "commands.dispatch",
        { type: "cancel", commandId: "startup-deadline", sessionId: "s", runId: "r" },
        { responseTimeoutMs: 100 },
      )
      .catch((error) => error);
    await flush();
    clock.advance(100);
    expect(await command).toMatchObject({
      code: "RPC_WS_DEADLINE",
      uncertain: false,
      commandId: "startup-deadline",
    });
    expect(port.request).not.toHaveBeenCalled();
    expect(port.cancel).not.toHaveBeenCalled();
    await runtime.close();
    finishListen(() => {});
    await flush();
  });
  it("counts in-flight subscription closes toward socket capacity until they settle or reset", async () => {
    const { runtime, port, calls, receive } = fixture();
    const pendingCloses: Array<() => void> = [];
    vi.mocked(port.request).mockImplementation(async (method, params) => {
      if (method === "subscriptions.close") {
        await new Promise<void>((resolve) => {
          pendingCloses.push(resolve);
        });
        return { generation: 1, result: { accepted: true } };
      }
      return {
        generation: 1,
        result:
          method === "subscriptions.open"
            ? {
                subscriptionId: (params as { subscriptionId: string }).subscriptionId,
                streamId: "stream",
              }
            : { accepted: true },
      };
    });
    const releases: Array<() => void> = [];
    for (let i = 0; i < WS_LIMITS.maxSubscriptionsPerSocket; i++) {
      releases.push(
        runtime.retain(
          { kind: "session", sessionId: `s-${i}` },
          { parse: (value) => value, commit: vi.fn() },
        ),
      );
    }
    await flush();
    expect(runtime.subscriptionCount).toBe(WS_LIMITS.maxSubscriptionsPerSocket);
    // Release one subscription while its close is still in flight on the wire.
    releases[0]!();
    await flush();
    expect(runtime.subscriptionCount).toBe(WS_LIMITS.maxSubscriptionsPerSocket - 1);
    expect(calls("subscriptions.close")).toHaveLength(1);
    expect(pendingCloses).toHaveLength(1);
    // Opening a new subscription before the close finishes must still respect the 64-slot limit.
    expect(() =>
      runtime.retain(
        { kind: "session", sessionId: "s-replacement" },
        { parse: (value) => value, commit: vi.fn() },
      ),
    ).toThrow("Host subscription limit reached");
    // Once the close completes, the slot is released.
    pendingCloses.shift()!();
    await flush();
    const releaseReplacement = runtime.retain(
      { kind: "session", sessionId: "s-replacement" },
      { parse: (value) => value, commit: vi.fn() },
    );
    await flush();
    expect(runtime.subscriptionCount).toBe(WS_LIMITS.maxSubscriptionsPerSocket);
    // Disconnecting also clears any in-flight close reservations for the dead socket.
    releaseReplacement();
    await flush();
    expect(pendingCloses).toHaveLength(1);
    receive({
      kind: "state",
      environmentId: "env",
      generation: 1,
      phase: "retry-wait",
      category: "unavailable",
    });
    expect(() =>
      runtime.retain(
        { kind: "session", sessionId: "s-after-disconnect" },
        { parse: (value) => value, commit: vi.fn() },
      ),
    ).not.toThrow();
    pendingCloses.shift()!();
    await flush();
  });
  it("removes the subscription entry when giving up after two failed resyncs", async () => {
    const { runtime, emit, calls } = fixture();
    const errors = vi.fn();
    runtime.retain(
      { kind: "session", sessionId: "s-exhausted" },
      { parse: (value) => value, commit: vi.fn(), onError: errors },
    );
    await flush();
    expect(runtime.subscriptionCount).toBe(1);
    for (let sequence = 1; sequence <= 3; sequence++) {
      emit(undefined, sequence, {}, "resync-required");
      await flush();
    }
    expect(errors).toHaveBeenCalledOnce();
    expect(runtime.subscriptionCount).toBe(0);
    // Re-retaining the same target opens a fresh subscription instead of hitting a stale closed entry.
    runtime.retain(
      { kind: "session", sessionId: "s-exhausted" },
      { parse: (value) => value, commit: vi.fn() },
    );
    await flush();
    expect(runtime.subscriptionCount).toBe(1);
    expect(calls("subscriptions.open")).toHaveLength(4);
  });

  it("closes an orphaned in-flight open when a refresh replaces its subscription id", async () => {
    const { runtime, port, calls } = fixture();
    let resolveFirstOpen!: (value: { generation: number; result: unknown }) => void;
    let firstOpen = true;
    let releaseClose!: () => void;
    const base = vi.mocked(port.request).getMockImplementation()!;
    vi.mocked(port.request).mockImplementation((method, params, options) => {
      if (method === "subscriptions.open" && firstOpen) {
        firstOpen = false;
        return new Promise((resolve) => {
          resolveFirstOpen = resolve;
        });
      }
      if (method === "subscriptions.close") {
        return new Promise((resolve) => {
          releaseClose = () => resolve({ generation: 1, result: { accepted: true } });
        });
      }
      return base(method, params, options);
    });
    const release = runtime.retain(
      { kind: "session", sessionId: "s-orphan" },
      { parse: (value) => value, commit: vi.fn() },
    );
    await flush();
    const firstId = (calls("subscriptions.open")[0]![1] as { subscriptionId: string })
      .subscriptionId;
    // Simulate a second consumer triggering refresh while the first open is still in flight,
    // or a resync-required control arriving before the open reply settled.
    // Force streamId unset -> resync via control overflow isn't needed; retain a second consumer after
    // resolving or release during in-flight open.
    release();
    await flush();
    // Release sent a close while open was in flight; let that early close finish first.
    expect(calls("subscriptions.close")).toHaveLength(1);
    releaseClose();
    await flush();
    // Now the in-flight open resolves on native AFTER the early close already failed/settled.
    resolveFirstOpen({ generation: 1, result: { subscriptionId: firstId, streamId: "stream-1" } });
    await flush();
    // Runtime must close the newly opened subscription so native does not leak it.
    expect(calls("subscriptions.close")).toHaveLength(2);
    releaseClose();
    await flush();
    expect(runtime.reservedSubscriptionCount).toBe(0);
  });

  it("does not send a spurious close when subscriptions.open is refused pre-admission", async () => {
    const { runtime, port, calls } = fixture();
    const base = vi.mocked(port.request).getMockImplementation()!;
    vi.mocked(port.request).mockImplementation(async (method, params, options) => {
      if (method === "subscriptions.open") {
        throw Object.assign(
          new Error(
            "RPC_WS_SUBSCRIPTION: Subscription identity, ownership or capacity is unavailable",
          ),
          { code: "RPC_WS_SUBSCRIPTION", uncertain: false },
        );
      }
      return base(method, params, options);
    });
    let release!: () => void;
    const errors = vi.fn(() => release());
    release = runtime.retain(
      { kind: "session", sessionId: "s-refused" },
      { parse: (value) => value, commit: vi.fn(), onError: errors },
    );
    await flush();
    expect(errors).toHaveBeenCalledOnce();
    expect(calls("subscriptions.close")).toHaveLength(0);
    expect(runtime.reservedSubscriptionCount).toBe(0);
  });

  it("cancels timed-out subscriptions.open and closes a late-resolving orphan", async () => {
    const clock = new TestClock();
    const { runtime, port, calls } = fixture(clock);
    let resolveLateOpen!: (value: { generation: number; result: unknown }) => void;
    const base = vi.mocked(port.request).getMockImplementation()!;
    vi.mocked(port.request).mockImplementation((method, params, options) => {
      if (method === "subscriptions.open") {
        return new Promise((resolve) => {
          resolveLateOpen = resolve;
        });
      }
      return base(method, params, options);
    });
    const errors = vi.fn();
    await runtime.start();
    runtime.retain(
      { kind: "session", sessionId: "s-timeout" },
      { parse: (value) => value, commit: vi.fn(), onError: errors },
    );
    await flush();
    const opened = calls("subscriptions.open")[0]!;
    const subId = (opened[1] as { subscriptionId: string }).subscriptionId;
    clock.advance(WS_LIMITS.defaultResponseTimeoutMs);
    await flush();
    expect(errors).toHaveBeenCalledOnce();
    expect(vi.mocked(port.cancel)).toHaveBeenCalledWith(opened[2]!.requestId);
    // Native still completes the open after the local JS timeout fired.
    resolveLateOpen({ generation: 1, result: { subscriptionId: subId, streamId: "stream-late" } });
    await flush();
    expect(calls("subscriptions.close")).toHaveLength(1);
    expect((calls("subscriptions.close")[0]![1] as { subscriptionId: string }).subscriptionId).toBe(
      subId,
    );
  });

  it("retries a transient subscriptions.close overload and prioritizes close over ordinary controls", async () => {
    const clock = new TestClock();
    const { runtime, port, calls } = fixture(clock);
    const base = vi.mocked(port.request).getMockImplementation()!;
    let failCloseOnce = true;
    vi.mocked(port.request).mockImplementation((method, params, options) => {
      if (method === "subscriptions.close" && failCloseOnce) {
        failCloseOnce = false;
        return Promise.reject(
          Object.assign(new Error("RPC_WS_OVERLOAD: busy"), {
            code: "RPC_WS_OVERLOAD",
            uncertain: false,
          }),
        );
      }
      if (method === "connection.probe") return new Promise(() => {});
      return base(method, params, options);
    });
    const release = runtime.retain(
      { kind: "session", sessionId: "s-close-retry" },
      { parse: (value) => value, commit: vi.fn() },
    );
    await flush();
    // Saturate the ordinary control lane (`maxControlJobsPerDevice = 8`).
    for (let i = 0; i < WS_LIMITS.maxControlJobsPerDevice; i++) {
      void runtime.request("connection.probe", {}).catch(() => {});
    }
    await flush();
    // Subscription close must run on the dedicated subscription lane and retry the transient overload.
    release();
    await flush();
    expect(calls("subscriptions.close")).toHaveLength(1);
    expect(runtime.reservedSubscriptionCount).toBe(1);
    clock.advance(200);
    await flush();
    expect(calls("subscriptions.close")).toHaveLength(2);
    expect(runtime.reservedSubscriptionCount).toBe(0);
  });

  it("retries the close of a refreshed subscription and then opens its replacement", async () => {
    const clock = new TestClock();
    const { runtime, port, emit, calls } = fixture(clock);
    const base = vi.mocked(port.request).getMockImplementation()!;
    let failCloseOnce = true;
    vi.mocked(port.request).mockImplementation((method, params, options) => {
      if (method === "subscriptions.close" && failCloseOnce) {
        failCloseOnce = false;
        return Promise.reject(
          Object.assign(new Error("RPC_WS_OVERLOAD: busy"), {
            code: "RPC_WS_OVERLOAD",
            uncertain: false,
          }),
        );
      }
      return base(method, params, options);
    });
    runtime.retain(
      { kind: "session", sessionId: "s-refresh-retry" },
      { parse: (value) => value, commit: vi.fn() },
    );
    await flush();
    emit(undefined, 1, {}, "resync-required");
    await flush();
    expect(calls("subscriptions.close")).toHaveLength(1);
    expect(runtime.reservedSubscriptionCount).toBe(2);
    clock.advance(200);
    await flush();
    const closed = calls("subscriptions.close").map(
      ([, params]) => (params as { subscriptionId: string }).subscriptionId,
    );
    expect(closed).toHaveLength(2);
    expect(closed[1]).toBe(closed[0]);
    expect(calls("subscriptions.open")).toHaveLength(2);
    expect(runtime.reservedSubscriptionCount).toBe(1);
  });

  it("rotates unapplied subscription ids across generations so a stale open cannot duplicate or leak", async () => {
    const { runtime, port, receive, calls } = fixture();
    let resolveStaleOpen!: (value: { generation: number; result: unknown }) => void;
    let first = true;
    const base = vi.mocked(port.request).getMockImplementation()!;
    vi.mocked(port.request).mockImplementation((method, params, options) => {
      if (method === "subscriptions.open" && first) {
        first = false;
        return new Promise((resolve) => {
          resolveStaleOpen = resolve;
        });
      }
      return base(method, params, options);
    });
    runtime.retain(
      { kind: "session", sessionId: "s-gen-rotate" },
      { parse: (value) => value, commit: vi.fn() },
    );
    await flush();
    const firstId = (calls("subscriptions.open")[0]![1] as { subscriptionId: string })
      .subscriptionId;
    // Generation advances before the first open completed.
    receive({ kind: "state", environmentId: "env", generation: 2, phase: "connecting" });
    receive({ kind: "state", environmentId: "env", generation: 2, phase: "ready" });
    await flush();
    expect(calls("subscriptions.open")).toHaveLength(2);
    const secondId = (calls("subscriptions.open")[1]![1] as { subscriptionId: string })
      .subscriptionId;
    expect(secondId).not.toBe(firstId);
    // If the stale gen-1 IPC still resolves on gen-2, it closes only the stale id.
    resolveStaleOpen({
      generation: 2,
      result: { subscriptionId: firstId, streamId: "stream-stale" },
    });
    await flush();
    expect(calls("subscriptions.close")).toHaveLength(1);
    expect((calls("subscriptions.close")[0]![1] as { subscriptionId: string }).subscriptionId).toBe(
      firstId,
    );
  });
});
