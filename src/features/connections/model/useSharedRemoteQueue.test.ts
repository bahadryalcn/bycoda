// @vitest-environment happy-dom
import { act, createElement } from "react";
import { notifyRemoteRecovered } from "./remoteHealth";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queueHoldReason } from "../../sessions/model/deliveryReview";
import { mergeQueueChange, type SharedQueue } from "./sharedQueue";
import {
  REMOTE_QUEUE_SAFETY_MS,
  REMOTE_QUEUE_WAKE_MIN_MS,
  useSharedRemoteQueue,
} from "./useSharedRemoteQueue";

import { createMemoryDurableStore, type DurableClientStore } from "./durableClientStore";
const durable = vi.hoisted(() => ({ store: undefined as unknown as DurableClientStore }));
vi.mock("./durableClientStore", async (original) => ({
  ...(await original<typeof import("./durableClientStore")>()),
  durableClientStore: () => durable.store,
}));
const mocks = vi.hoisted(() => ({ request: vi.fn(), setQueue: vi.fn(async () => {}) }));
vi.mock("./connections", () => ({
  cachedRemoteCapabilities: () => ["sessions.queue"],
  remoteRequest: (...args: unknown[]) => mocks.request(...args),
}));
vi.mock("../../sessions/data/sessionStore", () => ({
  loadStoredQueue: async () => [],
  setSessionQueue: (...args: unknown[]) =>
    (mocks.setQueue as (...a: unknown[]) => unknown)(...args),
}));
let root: Root;
let current: ReturnType<typeof useSharedRemoteQueue>;
let saved: SharedQueue;
let wakeToken: unknown = 0;
function Probe() {
  current = useSharedRemoteQueue("chat", "machine", "host", true, wakeToken);
  return null;
}
beforeEach(async () => {
  wakeToken = 0;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  durable.store = createMemoryDurableStore();
  saved = { messages: [{ id: "a", text: "task", attachments: [] }], status: "paused", revision: 1 };
  mocks.request.mockReset().mockImplementation(async (_machine, method, params) => {
    if (method.endsWith(".change"))
      saved = {
        ...mergeQueueChange(saved, {
          before: params.before,
          after: params.after,
        }),
        ...(params.takeOwnership ? { consumer: params.clientId } : {}),
        revision: saved.revision + 1,
      };
    return structuredClone(saved);
  });
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each(["timer", "online", "recovered"])(
  "recovers an initial queue-load failure on %s without sending or resuming it",
  async (event) => {
    await act(async () => root.unmount());
    vi.useFakeTimers();
    mocks.request.mockRejectedValueOnce(new Error("Machine is unreachable"));
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Probe)));
    expect(current.loaded).toBe(false);
    expect(current.error).toContain("unreachable");
    mocks.request.mockClear();
    await act(async () => {
      if (event === "timer") await vi.advanceTimersByTimeAsync(6_000);
      else if (event === "online") window.dispatchEvent(new Event("online"));
      else notifyRemoteRecovered("host");
    });
    expect(current.loaded).toBe(true);
    expect(current.error).toBeUndefined();
    expect(saved.status).toBe("paused");
    expect(saved.messages).toHaveLength(1);
    expect(mocks.request.mock.calls.every((call) => call[1] === "sessions.queue.get")).toBe(true);
  },
);

it("gives this window's own pause as the reason, until the queue runs again", async () => {
  const request = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (...args) => {
    if (args[1].endsWith(".change") && args[2].after.editingId)
      throw new Error("Host rejected request: Queue is full.");
    return request(...args);
  });
  await act(async () => {
    current.setEditing("a");
    await current.retryRead();
  });
  expect(saved.status).toBe("paused");
  expect(queueHoldReason("chat")).toContain("Queue is full.");
  await act(async () => {
    expect(await current.release()).toBe(true);
  });
  expect(queueHoldReason("chat")).toBeUndefined();
});

it("waits for durable ownership before confirming Resume", async () => {
  await act(async () => {
    expect(await current.release()).toBe(true);
  });
  expect(saved.status).toBe("active");
  expect(current.canDrain).toBe(true);
  expect(saved.messages).toHaveLength(1);
});

it("confirms Resume when the released row was already sent before the read returned", async () => {
  const request = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (...args) => {
    const result = await request(...args);
    // The drainer takes the only row as soon as the queue is active.
    if (saved.status === "active")
      saved = { ...saved, messages: [], status: undefined, revision: saved.revision + 1 };
    return result;
  });
  await act(async () => {
    expect(await current.release()).toBe(true);
  });
  expect(saved.messages).toHaveLength(0);
});

it("retries a synchronization error and prepares the selected row on the same action", async () => {
  mocks.request.mockRejectedValueOnce(new Error("offline"));
  await act(async () => {
    await expect(current.release()).rejects.toThrow("offline");
  });
  await act(async () => {
    expect(await current.prepareSend(true)).toBe(true);
  });
  expect(current.error).toBeUndefined();
  expect(saved.messages).toHaveLength(1);
});

it("does not release the queue when Stop happens during synchronization", async () => {
  let valid = true;
  const request = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementationOnce(async (...args) => {
    valid = false;
    return request(...args);
  });
  await act(async () => {
    await expect(current.release(() => valid)).rejects.toThrow("cancelled");
  });
  expect(saved.status).toBe("paused");
  expect(saved.messages).toHaveLength(1);
});

it("restores a pause when Stop arrives after ownership was written", async () => {
  let valid = true;
  const request = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (...args) => {
    const result = await request(...args);
    if (saved.status === "active") valid = false;
    return result;
  });
  await act(async () => {
    await expect(current.release(() => valid)).rejects.toThrow("cancelled");
  });
  expect(saved.status).toBe("paused");
  expect(saved.messages).toHaveLength(1);
});

describe("reading the queue", () => {
  const reads = () =>
    mocks.request.mock.calls.filter((call) => String(call[1]).endsWith(".get")).length;
  async function remount() {
    await act(async () => root.unmount());
    vi.useFakeTimers();
    mocks.request.mockClear();
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Probe)));
    expect(current.loaded).toBe(true);
    mocks.request.mockClear();
  }
  const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

  it("does not poll the host every second and a half", async () => {
    await remount();
    await advance(REMOTE_QUEUE_SAFETY_MS - 1_000);
    expect(reads()).toBe(0);
  });

  it("keeps one slow safety read while the window is visible", async () => {
    await remount();
    await advance(REMOTE_QUEUE_SAFETY_MS + 500);
    expect(reads()).toBe(1);
  });

  it("reads at once when the host reports the session moved", async () => {
    await remount();
    wakeToken = "revision 8";
    await act(async () => root.render(createElement(Probe)));
    expect(reads()).toBe(1);
  });

  it("reads once more when the first read still lists a message the host just started", async () => {
    await remount();
    wakeToken = "running:run-2";
    await act(async () => root.render(createElement(Probe)));
    expect(reads()).toBe(1);
    expect(current.queue.messages).toHaveLength(1);
    // The host takes the started message off the queue after its turn is already visible.
    saved = { ...saved, messages: [], status: undefined, revision: saved.revision + 1 };
    await advance(REMOTE_QUEUE_WAKE_MIN_MS);
    expect(reads()).toBe(2);
    expect(current.queue.messages).toHaveLength(0);
    // Nothing waits any more, so the next turn needs only its own read.
    wakeToken = "running:run-3";
    await act(async () => root.render(createElement(Probe)));
    await advance(REMOTE_QUEUE_WAKE_MIN_MS);
    await advance(REMOTE_QUEUE_WAKE_MIN_MS);
    expect(reads()).toBe(3);
  });

  it("reads at most once per throttle window while the session moves at streaming rate", async () => {
    await remount();
    for (let flush = 1; flush <= 40; flush++) {
      wakeToken = `revision ${flush}`;
      await act(async () => root.render(createElement(Probe)));
      await advance(120);
    }
    // 4.8 s of streaming: the first move reads at once, one more read closes the window.
    expect(reads()).toBeLessThanOrEqual(2);
    await advance(REMOTE_QUEUE_WAKE_MIN_MS);
    expect(reads()).toBeLessThanOrEqual(3);
  });

  it("does not write the native copy again when a read brings the same rows", async () => {
    await remount();
    mocks.setQueue.mockClear();
    for (let i = 1; i <= 3; i++) {
      wakeToken = `status ${i}`;
      await act(async () => root.render(createElement(Probe)));
      await advance(REMOTE_QUEUE_WAKE_MIN_MS + 100);
    }
    expect(reads()).toBeGreaterThanOrEqual(3);
    expect(mocks.setQueue).not.toHaveBeenCalled();
  });

  it("reads nothing while hidden and catches up when shown again", async () => {
    await remount();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    try {
      await advance(REMOTE_QUEUE_SAFETY_MS * 4);
      expect(reads()).toBe(0);
      hidden.mockReturnValue(false);
      await act(async () => document.dispatchEvent(new Event("visibilitychange")));
      expect(reads()).toBe(1);
    } finally {
      hidden.mockRestore();
    }
  });

  it("backs off absent remote sessions instead of retrying on the fast failure ladder", async () => {
    await act(async () => root.unmount());
    vi.useFakeTimers();
    mocks.request
      .mockReset()
      .mockRejectedValue(new Error("Host rejected request: Session not found on this machine"));
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Probe)));
    expect(reads()).toBe(1);
    // In 20 s, fast failure backoff (1.5, 3, 6, 12 s) would retry 3+ times; absent sessions wait at least REMOTE_QUEUE_SAFETY_MS.
    await advance(14_000);
    expect(reads()).toBe(1);
  });
});

describe("keeping a follow-up the host did not take", () => {
  const draft = { id: "late", text: "do this too", attachments: [] };
  async function claimInFlight() {
    saved = {
      ...saved,
      revision: saved.revision + 1,
      claim: { id: "a", clientId: "desktop:win", token: "t" },
    };
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersToNextFrame();
    });
  }

  it("waits for a claim in flight and then stores the message, paused when asked", async () => {
    vi.useFakeTimers();
    await claimInFlight();
    expect(current.queue.claim).toBeDefined();
    let kept: boolean | undefined;
    await act(async () => {
      void current.keep(draft, true).then((value) => (kept = value));
    });
    expect(kept).toBeUndefined();
    // The desktop finishes its send; the next attempt finds the queue free.
    saved = { ...saved, revision: saved.revision + 1, claim: undefined };
    await act(async () => void (await vi.advanceTimersByTimeAsync(5_000)));
    expect(kept).toBe(true);
    expect(saved.messages.map((row) => row.id)).toEqual(["a", "late"]);
    expect(saved.status).toBe("paused");
  });

  it("says so when the queue never takes it, instead of dropping it silently", async () => {
    vi.useFakeTimers();
    await claimInFlight();
    let kept: boolean | undefined;
    await act(async () => {
      void current.keep(draft, false).then((value) => (kept = value));
    });
    await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
    expect(kept).toBe(false);
    expect(saved.messages.map((row) => row.id)).toEqual(["a"]);
  });

  it("does not add the same row twice", async () => {
    await act(async () => {
      expect(await current.keep({ id: "a", text: "task", attachments: [] }, false)).toBe(true);
    });
    expect(saved.messages.map((row) => row.id)).toEqual(["a"]);
  });
});

describe("settling an unconfirmed delivery from this computer", () => {
  const unknown = {
    id: "a",
    text: "task",
    attachments: [],
    deliveryUnknown: true as const,
  };
  beforeEach(async () => {
    saved = {
      messages: [unknown, { id: "b", text: "next", attachments: [] }],
      status: "paused",
      revision: 2,
    };
    await act(async () => current.retry());
  });
  const settle = (outcome: Parameters<typeof current.resolveDelivery>[1]) =>
    act(async () => current.resolveDelivery("a", outcome));

  it.each([
    ["delivered", ["b"], "paused"],
    ["discard", ["b"], "paused"],
  ] as const)("%s takes the row out and holds the rest", async (outcome, ids, status) => {
    await settle(outcome);
    expect(saved.messages.map((row) => row.id)).toEqual(ids);
    expect(saved.status).toBe(status);
  });

  it("send again clears the doubt and lets the queue drain", async () => {
    await settle("retry");
    expect(saved.messages.map((row) => row.id)).toEqual(["a", "b"]);
    expect(saved.messages[0].deliveryUnknown).toBeUndefined();
    expect(saved.status).toBe("active");
  });

  it("keep clears the doubt and pauses the queue", async () => {
    await settle("keep");
    expect(saved.messages[0].deliveryUnknown).toBeUndefined();
    expect(saved.status).toBe("paused");
  });
});

it("restores an explicitly removed row with a fresh identity and keeps the empty queue's pause", async () => {
  let receipt!: Exclude<ReturnType<typeof current.removeUndoable>, false>;
  await act(async () => {
    const removed = current.removeUndoable("a");
    if (!removed) throw new Error("removal failed");
    receipt = removed;
  });
  expect(saved.messages).toEqual([]);
  await act(async () => {
    expect(await receipt.undo()).toBe(true);
  });
  expect(saved.messages).toHaveLength(1);
  expect(saved.messages[0].id).not.toBe("a");
  expect(saved.messages[0].text).toBe("task");
  expect(saved.status).toBe("paused");
});

it("keeps a stable restoration identity when an undo synchronization fails and retries", async () => {
  let receipt!: Exclude<ReturnType<typeof current.removeUndoable>, false>;
  await act(async () => {
    const removed = current.removeUndoable("a");
    if (!removed) throw new Error("removal failed");
    receipt = removed;
  });
  mocks.request.mockRejectedValueOnce(new Error("offline"));
  await act(async () => {
    await expect(receipt.undo()).rejects.toThrow("offline");
  });
  const id = current.queue.messages[0]?.id;
  expect(id).toBeTruthy();
  await act(async () => {
    expect(await receipt.undo()).toBe(true);
  });
  expect(saved.messages.map((row) => row.id)).toEqual([id]);
});

it.each(["chronological", "reverse"] as const)(
  "keeps the original order across shared removals undone in %s order",
  async (order) => {
    await act(async () => {
      current.enqueue({ id: "b", text: "b", attachments: [] });
      current.enqueue({ id: "c", text: "c", attachments: [] });
    });
    const receipts: Exclude<ReturnType<typeof current.removeUndoable>, false>[] = [];
    for (const id of ["a", "b", "c"])
      await act(async () => {
        const receipt = current.removeUndoable(id);
        if (!receipt) throw new Error("removal failed");
        receipts.push(receipt);
      });
    if (order === "reverse") receipts.reverse();
    for (const receipt of receipts)
      await act(async () => {
        expect(await receipt.undo()).toBe(true);
      });
    expect(saved.messages.map((row) => row.text)).toEqual(["task", "b", "c"]);
  },
);

describe("a failed queue read", () => {
  it("carries its context, keeps the first-seen time and holds sending until it is read, once", async () => {
    await act(async () => root.unmount());
    mocks.request.mockReset().mockImplementation(async () => {
      throw new Error("Machine is unreachable");
    });
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Probe)));
    expect(current.loaded).toBe(false);
    expect(current.failure).toMatchObject({
      machineId: "machine",
      environmentId: "host",
      sessionId: "chat",
      operation: "queue.read",
      code: "QUEUE_READ_UNREACHABLE",
      transient: true,
    });
    const first = current.failure!.at;
    // Sending is held: nothing is written to the host while the queue cannot be read.
    await act(async () => {
      expect(await current.prepareSend()).toBe(false);
    });
    expect(mocks.request.mock.calls.some((call) => String(call[1]).endsWith(".change"))).toBe(
      false,
    );
    expect(current.failure!.at).toBe(first);
    // Reload repeats the read only, then the message is sent exactly once.
    mocks.request.mockReset().mockImplementation(async () => structuredClone(saved));
    await act(async () => current.retry());
    await vi.waitFor(() => expect(current.loaded).toBe(true));
    expect(current.failure).toBeUndefined();
    expect(mocks.request.mock.calls.every((call) => String(call[1]).endsWith(".get"))).toBe(true);
    expect(saved.messages).toHaveLength(1);
  });
});
