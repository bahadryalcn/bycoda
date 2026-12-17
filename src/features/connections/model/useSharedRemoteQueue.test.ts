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
    expect(current.queue).toHaveProperty("claim.id", "a");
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

describe("render stability on unchanged polls", () => {
  it("does not re-render or replace the queue reference when polls return unchanged state with advancing hostTime", async () => {
    await act(async () => root.unmount());
    vi.useFakeTimers();
    let hostTime = 1_000_000;
    mocks.request.mockReset().mockImplementation(async () => {
      hostTime += 15_000;
      return { ...structuredClone(saved), leased: true, hostTime };
    });
    let renders = 0;
    function CountingProbe() {
      renders++;
      current = useSharedRemoteQueue("chat", "machine", "host", true, wakeToken);
      return null;
    }
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(CountingProbe)));
    expect(current.loaded).toBe(true);

    const rendersAfterLoad = renders;
    const queueAfterLoad = current.queue;
    mocks.request.mockClear();

    for (let i = 0; i < 4; i++) {
      await act(async () => void (await vi.advanceTimersByTimeAsync(REMOTE_QUEUE_SAFETY_MS)));
    }
    expect(mocks.request).toHaveBeenCalledTimes(4);
    expect(renders).toBe(rendersAfterLoad);
    expect(current.queue).toBe(queueAfterLoad);

    // A real Host metadata update still triggers a re-render and updates holdReason.
    saved = { ...saved, holdReason: "Provider crashed", revision: saved.revision + 1 };
    await act(async () => void (await vi.advanceTimersByTimeAsync(REMOTE_QUEUE_SAFETY_MS)));
    expect(renders).toBeGreaterThan(rendersAfterLoad);
    expect(current.queue).not.toBe(queueAfterLoad);
    expect(queueHoldReason("chat")).toBe("Provider crashed");
  });
});

describe("hidden tab and hidden window polling", () => {
  const getReads = () =>
    mocks.request.mock.calls.filter((call) => String(call[1]).endsWith(".get")).length;
  const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

  it("stops routine reads across 8 idle hidden tabs in a visible document and on online while window hidden", async () => {
    await act(async () => root.unmount());
    vi.useFakeTimers();
    saved = { messages: [], revision: 1 };
    const hooks = new Map<string, ReturnType<typeof useSharedRemoteQueue>>();
    function TabSlot({ id, visible, live }: { id: string; visible: boolean; live: boolean }) {
      hooks.set(id, useSharedRemoteQueue(id, "machine", "host", true, "idle:", { visible, live }));
      return null;
    }
    function MultiTabs({
      visibleTabs,
      liveTabs = [],
    }: {
      visibleTabs: number[];
      liveTabs?: number[];
    }) {
      return createElement(
        "div",
        null,
        Array.from({ length: 8 }, (_, i) =>
          createElement(TabSlot, {
            key: `chat-${i}`,
            id: `chat-${i}`,
            visible: visibleTabs.includes(i),
            live: liveTabs.includes(i),
          }),
        ),
      );
    }

    // First mount all 8 tabs as visible so they load, then hide all 8 tabs.
    mocks.request.mockClear();
    root = createRoot(document.createElement("div"));
    await act(async () =>
      root.render(createElement(MultiTabs, { visibleTabs: [0, 1, 2, 3, 4, 5, 6, 7] })),
    );
    expect(getReads()).toBe(8);
    mocks.request.mockClear();

    await act(async () => root.render(createElement(MultiTabs, { visibleTabs: [] })));
    // 1 minute with 8 hidden idle tabs in a visible document: 0 syncs (previously 32/min).
    await advance(60_000);
    expect(getReads()).toBe(0);

    // 1 visible tab + 7 hidden idle tabs over 1 minute: only the visible tab polls (4/min).
    await act(async () => root.render(createElement(MultiTabs, { visibleTabs: [0] })));
    expect(getReads()).toBe(1);
    mocks.request.mockClear();
    await advance(60_000);
    expect(getReads()).toBe(4);

    // Window hidden + online event across 8 mounted idle hooks: 0 syncs (previously 8).
    mocks.request.mockClear();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    try {
      await act(async () => document.dispatchEvent(new Event("visibilitychange")));
      await act(async () => window.dispatchEvent(new Event("online")));
      await act(async () => notifyRemoteRecovered("host"));
      await advance(60_000);
      expect(getReads()).toBe(0);

      // Window returns visible: only the 1 visible tab catches up, once.
      hidden.mockReturnValue(false);
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("focus"));
        await vi.advanceTimersToNextFrame();
      });
      expect(getReads()).toBe(1);
    } finally {
      hidden.mockRestore();
    }
  });

  it("avoids initial routine reads on hidden idle mount and catches up once when shown", async () => {
    await act(async () => root.unmount());
    vi.useFakeTimers();
    saved = { messages: [], revision: 1 };
    let hook!: ReturnType<typeof useSharedRemoteQueue>;
    function TabProbe({ visible, token }: { visible: boolean; token: string }) {
      hook = useSharedRemoteQueue("hidden-tab", "machine", "host", true, token, { visible });
      return null;
    }

    mocks.request.mockClear();
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(TabProbe, { visible: false, token: ":" })));
    // Initial snapshot arriving as idle must not wake a hidden idle tab either.
    await act(async () => root.render(createElement(TabProbe, { visible: false, token: "idle:" })));
    await advance(60_000);
    expect(getReads()).toBe(0);
    expect(hook.loaded).toBe(false);

    // Switching to the tab + immediate window focus coalesces into one read.
    await act(async () => {
      root.render(createElement(TabProbe, { visible: true, token: "idle:" }));
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersToNextFrame();
    });
    expect(getReads()).toBe(1);
    expect(hook.loaded).toBe(true);
  });

  it("coalesces visibilitychange and focus into a single wake on return", async () => {
    await act(async () => root.unmount());
    vi.useFakeTimers();
    saved = { messages: [], revision: 1 };
    function VisibleProbe() {
      current = useSharedRemoteQueue("chat", "machine", "host", true, wakeToken, { visible: true });
      return null;
    }
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(VisibleProbe)));
    mocks.request.mockClear();

    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    try {
      await act(async () => document.dispatchEvent(new Event("visibilitychange")));
      await advance(REMOTE_QUEUE_SAFETY_MS * 2);
      expect(getReads()).toBe(0);

      hidden.mockReturnValue(false);
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("focus"));
        await vi.advanceTimersToNextFrame();
      });
      await advance(200);
      expect(getReads()).toBe(1);

      // A later standalone focus after the coalesce window still refreshes once.
      await advance(300);
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
        await vi.advanceTimersToNextFrame();
      });
      expect(getReads()).toBe(2);
    } finally {
      hidden.mockRestore();
    }
  });

  it("preserves active delivery, live/busy, leases, recovery and manual actions while hidden", async () => {
    await act(async () => root.unmount());
    vi.useFakeTimers();
    let hook!: ReturnType<typeof useSharedRemoteQueue>;
    function HiddenProbe({
      sessionId = "active-chat",
      visible = false,
      live = false,
      token = "idle:",
    }: {
      sessionId?: string;
      visible?: boolean;
      live?: boolean;
      token?: string;
    }) {
      hook = useSharedRemoteQueue(sessionId, "machine", "host", true, token, { visible, live });
      return null;
    }

    // 1. Active queue delivery keeps polling while tab and window are hidden, then stops once emptied.
    saved = {
      messages: [{ id: "m1", text: "queued", attachments: [] }],
      status: "active",
      revision: 1,
    };
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(HiddenProbe, { visible: true })));
    mocks.request.mockClear();
    await act(async () => root.render(createElement(HiddenProbe, { visible: false })));
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    try {
      await act(async () => document.dispatchEvent(new Event("visibilitychange")));
      await advance(REMOTE_QUEUE_SAFETY_MS);
      expect(getReads()).toBe(1);
      // Online event also wakes an active hidden queue.
      await act(async () => window.dispatchEvent(new Event("online")));
      expect(getReads()).toBe(2);
      // Once the Host drains the message, the hidden queue becomes idle and stops polling.
      saved = { messages: [], revision: 2 };
      await advance(REMOTE_QUEUE_SAFETY_MS);
      expect(getReads()).toBe(3);
      await advance(REMOTE_QUEUE_SAFETY_MS * 3);
      expect(getReads()).toBe(3);

      // 2. Manual action (enqueue + failed mutation retry) works while hidden.
      mocks.request.mockRejectedValueOnce(new Error("offline"));
      await act(async () => {
        expect(hook.enqueue({ id: "m2", text: "manual", attachments: [] })).toBe(true);
      });
      await act(async () => window.dispatchEvent(new Event("online")));
      expect(saved.messages.map((row) => row.id)).toEqual(["m2"]);

      // Removing the last row while offline keeps retrying the pending mutation on online while hidden.
      mocks.request.mockRejectedValueOnce(new Error("offline"));
      await act(async () => {
        expect(hook.remove("m2")).toBe(true);
      });
      expect(saved.messages.map((row) => row.id)).toEqual(["m2"]);
      await act(async () => window.dispatchEvent(new Event("online")));
      expect(saved.messages).toEqual([]);

      // 3. Live/busy hidden tab wakes on turn start/end and then settles back to quiet once idle.
      mocks.request.mockClear();
      await act(async () =>
        root.render(
          createElement(HiddenProbe, { visible: false, live: true, token: "running:r1" }),
        ),
      );
      expect(getReads()).toBe(1);
      await advance(REMOTE_QUEUE_SAFETY_MS);
      expect(getReads()).toBe(2);
      // Turn ends: one final wake so follow-ups can drain, then quiet because queue is empty.
      await act(async () =>
        root.render(createElement(HiddenProbe, { visible: false, live: false, token: "idle:" })),
      );
      expect(getReads()).toBe(3);
      await advance(REMOTE_QUEUE_SAFETY_MS * 3);
      expect(getReads()).toBe(3);

      // 4. Durable send journal recovery still initializes immediately on hidden mount.
      await act(async () => root.unmount());
      const recoveryKey = JSON.stringify(["host", "journal-chat", "remote"]);
      await durable.store.write(
        `${recoveryKey}:send`,
        {
          id: "m-journal",
          clientId: "remote:test",
          token: "tok-1",
          accepted: null,
        },
        undefined,
      );
      saved = {
        messages: [{ id: "m-journal", text: "unconfirmed", attachments: [] }],
        status: "paused",
        revision: 3,
      };
      mocks.request.mockClear();
      root = createRoot(document.createElement("div"));
      await act(async () =>
        root.render(createElement(HiddenProbe, { sessionId: "journal-chat", visible: false })),
      );
      expect(getReads()).toBeGreaterThanOrEqual(1);
      expect(hook.error).toContain("Delivery of a queued message is unknown");

      // 5. Unconfirmed delivery (deliveryUnknown) on a paused hidden queue still polls while hidden.
      await act(async () => root.unmount());
      hidden.mockReturnValue(false);
      saved = {
        messages: [{ id: "m-doubt", text: "doubt", attachments: [], deliveryUnknown: true }],
        status: "paused",
        revision: 4,
      };
      root = createRoot(document.createElement("div"));
      await act(async () =>
        root.render(createElement(HiddenProbe, { sessionId: "doubt-chat", visible: true })),
      );
      expect(hook.loaded).toBe(true);
      mocks.request.mockClear();
      hidden.mockReturnValue(true);
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        root.render(createElement(HiddenProbe, { sessionId: "doubt-chat", visible: false }));
      });
      await advance(REMOTE_QUEUE_SAFETY_MS);
      expect(getReads()).toBe(1);

      // 6. Foreign drain lease on a hidden active queue still polls on safety/expiry.
      await act(async () => root.unmount());
      hidden.mockReturnValue(false);
      saved = {
        messages: [{ id: "m-lease", text: "leased", attachments: [] }],
        status: "active",
        revision: 5,
        leased: true,
        hostTime: Date.now(),
        drain: { holder: "desktop:other", epoch: 1, expiresAt: Date.now() + 5_000 },
      };
      root = createRoot(document.createElement("div"));
      await act(async () =>
        root.render(createElement(HiddenProbe, { sessionId: "lease-chat", visible: true })),
      );
      expect(hook.loaded).toBe(true);
      expect(hook.queue).toHaveProperty("drain.holder", "desktop:other");
      mocks.request.mockClear();
      hidden.mockReturnValue(true);
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        root.render(createElement(HiddenProbe, { sessionId: "lease-chat", visible: false }));
      });
      await advance(REMOTE_QUEUE_SAFETY_MS);
      expect(getReads()).toBeGreaterThanOrEqual(1);
    } finally {
      hidden.mockRestore();
    }
  });
});
