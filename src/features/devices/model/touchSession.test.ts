import { describe, expect, it, vi } from "vitest";
import {
  createSocketTouchSession,
  createTouchSession,
  type TouchPhase,
  type TouchPoint,
} from "./touchSession";

const deferred = () => {
  let resolve!: () => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
};
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const setup = (overrides: { gate?: () => boolean; after?: Promise<unknown> } = {}) => {
  const calls: Array<[TouchPhase, TouchPoint]> = [];
  const pending: Array<ReturnType<typeof deferred>> = [];
  const onFailure = vi.fn();
  const session = createTouchSession({
    start: { x: 0.1, y: 0.1 },
    after: overrides.after ?? Promise.resolve(),
    gate: overrides.gate ?? (() => true),
    send: (phase, point) => {
      calls.push([phase, point]);
      const request = deferred();
      pending.push(request);
      return request.promise;
    },
    onFailure,
  });
  const phases = () => calls.map(([phase]) => phase);
  const answer = async (index: number) => {
    pending[index]!.resolve();
    await flush();
  };
  return { session, calls, pending, phases, answer, onFailure };
};

it("sends down at once, merges moves behind one request and orders up last", async () => {
  const { session, calls, phases, answer } = setup();
  await flush();
  expect(phases()).toEqual(["down"]);
  session.move({ x: 0.2, y: 0.2 });
  session.move({ x: 0.3, y: 0.3 });
  await flush();
  expect(phases()).toEqual(["down"]);
  await answer(0);
  expect(calls[1]).toEqual(["move", { x: 0.3, y: 0.3 }]);
  session.move({ x: 0.4, y: 0.4 });
  session.move({ x: 0.5, y: 0.5 });
  session.end("up", { x: 0.6, y: 0.6 });
  await answer(1);
  // The pending move is dropped; the final position travels with up.
  expect(calls.slice(2)).toEqual([["up", { x: 0.6, y: 0.6 }]]);
  await answer(2);
  await expect(session.done).resolves.toBe(true);
  expect(session.closed).toBe(true);
});

it("sends a tap as down then up even when up arrives while down is in flight", async () => {
  const { session, phases, answer } = setup();
  await flush();
  session.end("up");
  await flush();
  expect(phases()).toEqual(["down"]);
  await answer(0);
  expect(phases()).toEqual(["down", "up"]);
  await answer(1);
  await expect(session.done).resolves.toBe(true);
});

it("keeps a fast swipe when the user releases before the first down is acknowledged", async () => {
  const { session, phases, answer, calls } = setup();
  await flush();
  session.move({ x: 0.2, y: 0.4 });
  session.move({ x: 0.3, y: 0.7 });
  session.end("up", { x: 0.3, y: 0.8 });
  await answer(0);
  expect(calls[1]).toEqual(["move", { x: 0.3, y: 0.7 }]);
  await answer(1);
  expect(phases()).toEqual(["down", "move", "up"]);
  await answer(2);
  await expect(session.done).resolves.toBe(true);
});

it("sends nothing when cancelled or gated off before down", async () => {
  const gate = vi.fn(() => false);
  const gated = setup({ gate });
  await expect(gated.session.done).resolves.toBe(false);
  expect(gated.calls).toEqual([]);
  const blocker = deferred();
  const queued = setup({ after: blocker.promise });
  queued.session.end("cancel");
  blocker.resolve();
  await expect(queued.session.done).resolves.toBe(false);
  expect(queued.calls).toEqual([]);
});

it("waits for earlier input before down", async () => {
  const blocker = deferred();
  const { phases, session, answer } = setup({ after: blocker.promise });
  await flush();
  expect(phases()).toEqual([]);
  blocker.resolve();
  await flush();
  expect(phases()).toEqual(["down"]);
  session.end("cancel");
  await answer(0);
  expect(phases()).toEqual(["down", "cancel"]);
  await answer(1);
  await expect(session.done).resolves.toBe(false);
});

it("cancels after the request in flight and drops merged moves", async () => {
  const { session, phases, answer } = setup();
  await flush();
  await answer(0);
  session.move({ x: 0.2, y: 0.2 });
  await flush();
  session.move({ x: 0.3, y: 0.3 });
  session.end("cancel");
  session.end("up");
  session.move({ x: 0.9, y: 0.9 });
  await answer(1);
  expect(phases()).toEqual(["down", "move", "cancel"]);
  await answer(2);
  await expect(session.done).resolves.toBe(false);
});

it("reports a rejected request once, tries one best-effort cancel and closes", async () => {
  const { session, phases, pending, onFailure } = setup();
  await flush();
  pending[0]!.resolve();
  await flush();
  session.move({ x: 0.2, y: 0.2 });
  await flush();
  const failure = new Error("DEVICE_CONTROL_LEASE_INVALID");
  pending[1]!.reject(failure);
  await flush();
  expect(onFailure).toHaveBeenCalledTimes(1);
  expect(onFailure).toHaveBeenCalledWith(failure, "move");
  expect(phases()).toEqual(["down", "move", "cancel"]);
  pending[2]!.reject(new Error("also fails"));
  await expect(session.done).resolves.toBe(false);
  session.end("up");
  session.move({ x: 0.5, y: 0.5 });
  expect(phases()).toEqual(["down", "move", "cancel"]);
  expect(session.closed).toBe(true);
});

it("treats an uncertain down as failed and never sends move or up", async () => {
  const { session, phases, pending, onFailure } = setup();
  await flush();
  session.move({ x: 0.2, y: 0.2 });
  session.end("up");
  pending[0]!.reject(new Error("RPC_WS_DEADLINE"));
  await flush();
  expect(onFailure).toHaveBeenCalledWith(expect.any(Error), "down");
  expect(phases()).toEqual(["down", "cancel"]);
  pending[1]!.resolve();
  await expect(session.done).resolves.toBe(false);
});

describe("createSocketTouchSession", () => {
  const makeFrames = () => {
    let nextId = 1;
    const queued = new Map<number, () => void>();
    return {
      scheduleFrame: (callback: () => void) => {
        const id = nextId++;
        queued.set(id, callback);
        return id;
      },
      cancelFrame: (id: number) => {
        queued.delete(id);
      },
      flushFrame: () => {
        const entries = [...queued.entries()];
        queued.clear();
        for (const [, callback] of entries) callback();
      },
      pendingCount: () => queued.size,
    };
  };

  it("sends down and up immediately without awaiting replies and merges moves per animation frame", async () => {
    const frames = makeFrames();
    const calls: Array<{ seq: number; phase: TouchPhase; point: TouchPoint }> = [];
    let nextSeq = 1;
    const onFailure = vi.fn();
    const session = createSocketTouchSession({
      start: { x: 0.1, y: 0.2 },
      gate: () => true,
      send: (phase, point) => {
        const seq = nextSeq++;
        calls.push({ seq, phase, point });
        return seq;
      },
      onFailure,
      scheduleFrame: frames.scheduleFrame,
      cancelFrame: frames.cancelFrame,
    });

    // `down` goes out synchronously without waiting a tick.
    expect(calls).toEqual([{ seq: 1, phase: "down", point: { x: 0.1, y: 0.2 } }]);

    // Multiple moves within one animation frame merge to only the newest position.
    session.move({ x: 0.2, y: 0.3 });
    session.move({ x: 0.3, y: 0.4 });
    session.move({ x: 0.4, y: 0.5 });
    expect(calls).toHaveLength(1);
    expect(frames.pendingCount()).toBe(1);

    frames.flushFrame();
    expect(calls).toEqual([
      { seq: 1, phase: "down", point: { x: 0.1, y: 0.2 } },
      { seq: 2, phase: "move", point: { x: 0.4, y: 0.5 } },
    ]);

    // A newer move followed by up in the same frame drops the redundant move and sends up at once.
    session.move({ x: 0.5, y: 0.6 });
    session.end("up", { x: 0.6, y: 0.7 });
    expect(frames.pendingCount()).toBe(0);
    expect(calls).toEqual([
      { seq: 1, phase: "down", point: { x: 0.1, y: 0.2 } },
      { seq: 2, phase: "move", point: { x: 0.4, y: 0.5 } },
      { seq: 3, phase: "up", point: { x: 0.6, y: 0.7 } },
    ]);
    await expect(session.done).resolves.toBe(true);
    expect(session.closed).toBe(true);
    expect(onFailure).not.toHaveBeenCalled();
  });

  it("preserves a fast swipe that finishes before the first animation frame", async () => {
    const frames = makeFrames();
    const calls: Array<[TouchPhase, TouchPoint]> = [];
    const session = createSocketTouchSession({
      start: { x: 0.5, y: 0.8 },
      gate: () => true,
      send: (phase, point) => {
        calls.push([phase, point]);
        return calls.length;
      },
      onFailure: vi.fn(),
      scheduleFrame: frames.scheduleFrame,
      cancelFrame: frames.cancelFrame,
    });
    session.move({ x: 0.5, y: 0.5 });
    session.move({ x: 0.5, y: 0.3 });
    session.end("up", { x: 0.5, y: 0.2 });
    expect(frames.pendingCount()).toBe(0);
    expect(calls).toEqual([
      ["down", { x: 0.5, y: 0.8 }],
      ["move", { x: 0.5, y: 0.3 }],
      ["up", { x: 0.5, y: 0.2 }],
    ]);
    await expect(session.done).resolves.toBe(true);
  });

  it("aborts cleanly on socket loss during a drag without sending on the closed socket", async () => {
    const frames = makeFrames();
    const calls: Array<[TouchPhase, TouchPoint]> = [];
    const onFailure = vi.fn();
    const session = createSocketTouchSession({
      start: { x: 0.2, y: 0.2 },
      gate: () => true,
      send: (phase, point) => {
        calls.push([phase, point]);
        return calls.length;
      },
      onFailure,
      scheduleFrame: frames.scheduleFrame,
      cancelFrame: frames.cancelFrame,
    });
    session.move({ x: 0.4, y: 0.4 });
    expect(frames.pendingCount()).toBe(1);

    const drop = new Error("Device media stream closed.");
    session.abort(drop);
    expect(frames.pendingCount()).toBe(0);
    expect(session.closed).toBe(true);
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onFailure).toHaveBeenCalledWith(drop, "down");

    // Further pointer events after socket loss are ignored and never write to the dead socket.
    session.move({ x: 0.7, y: 0.7 });
    session.end("up", { x: 0.8, y: 0.8 });
    frames.flushFrame();
    expect(calls).toEqual([["down", { x: 0.2, y: 0.2 }]]);
    await expect(session.done).resolves.toBe(false);
  });

  it("reports inputFailed once, sends best-effort cancel and closes", async () => {
    const frames = makeFrames();
    const calls: Array<[TouchPhase, TouchPoint]> = [];
    const onFailure = vi.fn();
    const session = createSocketTouchSession({
      start: { x: 0.2, y: 0.2 },
      gate: () => true,
      send: (phase, point) => {
        calls.push([phase, point]);
        return calls.length;
      },
      onFailure,
      scheduleFrame: frames.scheduleFrame,
      cancelFrame: frames.cancelFrame,
    });
    session.move({ x: 0.3, y: 0.3 });
    frames.flushFrame();
    const failure = new Error("DEVICE_CONTROL_LEASE_INVALID");
    session.fail(failure, 2);
    session.fail(failure, 2);
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onFailure).toHaveBeenCalledWith(failure, "move");
    expect(calls).toEqual([
      ["down", { x: 0.2, y: 0.2 }],
      ["move", { x: 0.3, y: 0.3 }],
      ["cancel", { x: 0.3, y: 0.3 }],
    ]);
    await expect(session.done).resolves.toBe(false);
  });

  it("sends nothing when gated off or cancelled while waiting for earlier input", async () => {
    const frames = makeFrames();
    const calls: Array<[TouchPhase, TouchPoint]> = [];
    const blocked = createSocketTouchSession({
      start: { x: 0.1, y: 0.1 },
      gate: () => false,
      send: (phase, point) => {
        calls.push([phase, point]);
        return calls.length;
      },
      onFailure: vi.fn(),
      scheduleFrame: frames.scheduleFrame,
      cancelFrame: frames.cancelFrame,
    });
    await expect(blocked.done).resolves.toBe(false);
    expect(calls).toEqual([]);

    const blocker = deferred();
    const cancelled = createSocketTouchSession({
      start: { x: 0.1, y: 0.1 },
      after: blocker.promise,
      gate: () => true,
      send: (phase, point) => {
        calls.push([phase, point]);
        return calls.length;
      },
      onFailure: vi.fn(),
      scheduleFrame: frames.scheduleFrame,
      cancelFrame: frames.cancelFrame,
    });
    cancelled.end("cancel");
    blocker.resolve();
    await expect(cancelled.done).resolves.toBe(false);
    expect(calls).toEqual([]);
  });
});
