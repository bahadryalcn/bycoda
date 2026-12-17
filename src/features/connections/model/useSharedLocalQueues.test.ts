// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Session } from "../../sessions/model/session";
import {
  mergeQueueChange,
  QUEUE_LEASE_TTL_MS,
  QueueNotReadyError,
  QueueDeferredError,
  QueueRunLeaseBlockedError,
  QueueRunLeasePendingError,
  type SharedQueue,
} from "./sharedQueue";
import { desktopQueueClientId } from "./sharedQueueClient";
import { notifyLocalHostReachable } from "./hostWake";
import { DeliveryUnknownError, type DeliverySettlement } from "../../../shared/lib/deliveryUnknown";
import { resetLateSettlementsForTests } from "../../sessions/model/deliveryReview";
import { readDeliveryProgress } from "../../sessions/model/deliveryProgress";
import { StoreDatabase } from "../../../../host/store-db";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { setImmediate as nextWorkerTurn } from "node:timers/promises";
import { SessionQueues } from "../../../../host/sessions/session-queue";
import {
  heldSharedQueueLeases,
  QUEUE_SYNC_DEADLINE_MS,
  sharedLocalQueueReady,
  resumeSharedLocalQueue,
  requeueSharedLocalHead,
  submitSharedLocalQueue,
  useSharedLocalQueues,
  useLocalSharedQueueClient,
  wakeSharedLocalQueues,
} from "./useSharedLocalQueues";

const mocks = vi.hoisted(() => ({ request: vi.fn(), writeAttachment: vi.fn(), upload: vi.fn() }));
import { createMemoryDurableStore, type DurableClientStore } from "./durableClientStore";
const durable = vi.hoisted(() => ({ store: undefined as unknown as DurableClientStore }));
vi.mock("./durableClientStore", async (original) => ({
  ...(await original<typeof import("./durableClientStore")>()),
  durableClientStore: () => durable.store,
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: unknown) =>
    command === "write_attachment"
      ? mocks.writeAttachment(args)
      : [{ id: "local", environmentId: "host", localHost: true, endpoint: "http://127.0.0.1:1" }],
}));
vi.mock("./connections", () => ({
  cachedRemoteCapabilities: () => ["sessions.queue"],
  loadRemoteCapabilities: async () => ["sessions.queue"],
  remoteRequest: (...args: unknown[]) => mocks.request(...args),
}));
vi.mock("./remoteAttachments", () => ({
  uploadRemoteAttachments: (...args: unknown[]) => mocks.upload(...args),
}));

const databases: StoreDatabase[] = [];
async function flushTurn() {
  if (!databases.length) return Promise.resolve();
  await nextWorkerTurn();
  for (const db of databases) await db.scope(() => undefined);
}
let root: Root;
let queue: SharedQueue;
let sessionsRef: { current: Session[] };
/** The workspace store's change notifications (`subscribeShell`). */
const sessionListeners = new Set<() => void>();
const subscribeSessions = (listener: () => void) => {
  sessionListeners.add(listener);
  return () => void sessionListeners.delete(listener);
};
/** Every write to the list tells the subscribers, as the store does. */
function observed(initial: Session[]): { current: Session[] } {
  let value = initial;
  return {
    get current() {
      return value;
    },
    set current(next: Session[]) {
      value = next;
      sessionListeners.forEach((listener) => listener());
    },
  };
}
let localClient: ReturnType<typeof useLocalSharedQueueClient>;
const reachable = { current: true };
const row = (id: string, text = id) => ({ id, text, attachments: [] });
const setSessions = (update: (sessions: Session[]) => Session[]) => {
  sessionsRef.current = update(sessionsRef.current);
};
function Probe() {
  useSharedLocalQueues(sessionsRef, setSessions, reachable, subscribeSessions);
  localClient = useLocalSharedQueueClient("chat");
  return null;
}
beforeEach(() => {
  mocks.request.mockReset();
  mocks.writeAttachment.mockReset().mockResolvedValue("/saved/legacy.png");
  mocks.upload
    .mockReset()
    .mockImplementation(async (_machine: string, attachments: unknown[]) => attachments);
  durable.store = createMemoryDurableStore();
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queue = { messages: [], revision: 0 };
  sessionListeners.clear();
  sessionsRef = observed([
    {
      id: "chat",
      cwd: "/repo",
      blocks: [{ id: "user", role: "user", text: "task" }],
      queuedMessages: [row("a")],
      queueStatus: "active",
    } as Session,
  ]);
  mocks.request.mockImplementation(async (_machine, method, params) => {
    if (method.endsWith(".change"))
      queue = {
        ...mergeQueueChange(queue, {
          before: params.before,
          after: params.after,
        }),
        // A host from before drain leases: the first owner is permanent.
        ...(params.takeOwnership ? { consumer: params.clientId } : {}),
        revision: queue.revision + 1,
      };
    if (method.endsWith(".claim"))
      queue = {
        ...queue,
        revision: queue.revision + 1,
        claim: { id: params.id, clientId: params.clientId, token: "claimed" },
      };
    if (method.endsWith(".finish"))
      queue = {
        ...queue,
        revision: queue.revision + 1,
        messages: params.accepted
          ? queue.messages.filter((message) => message.id !== queue.claim?.id)
          : queue.messages,
        claim: undefined,
      };
    return structuredClone(queue);
  });
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  resetLateSettlementsForTests();
  act(() => root.unmount());
  vi.useRealTimers();
  for (const db of databases.splice(0)) await db.close();
  vi.unstubAllGlobals();
});
async function mount() {
  await act(async () => {
    for (const db of databases) await db.ready;
    root.render(createElement(Probe));
  });
  await act(async () => {
    for (let i = 0; i < 40; i++) await flushTurn();
  });
}

it("drains a restored inline image without copying its bytes into a full WebView store", async () => {
  mocks.upload.mockImplementation(
    async (_machine: string, attachments: Record<string, unknown>[]) =>
      attachments.map(({ data: _data, ...file }) => file),
  );
  const image = {
    id: "legacy-image",
    name: "image.png",
    mimeType: "image/png",
    kind: "image" as const,
    size: 3,
    data: "YWJj",
  };
  sessionsRef.current = [
    { ...sessionsRef.current[0], queuedMessages: [{ ...row("a"), attachments: [image] }] },
  ];
  // The saved record never holds image bytes: a write that carries them is refused.
  const save = durable.store.write.bind(durable.store);
  const storage = vi
    .spyOn(durable.store, "write")
    .mockImplementation(async (key, value, version) => {
      if (JSON.stringify(value).includes('"data":"YWJj"'))
        throw new DOMException("Storage quota exceeded", "QuotaExceededError");
      return save(key, value, version);
    });
  try {
    await mount();
    expect(sharedLocalQueueReady("chat")).toBe(true);
    expect(mocks.writeAttachment).toHaveBeenCalledOnce();
    expect(queue.messages[0].attachments[0]).toMatchObject({
      id: image.id,
      path: "/saved/legacy.png",
    });
    expect(sessionsRef.current[0].queuedMessages?.[0].attachments[0].data).toBeUndefined();
    const send = vi.fn(() => true);
    expect(await submitSharedLocalQueue("chat", "a", false, send)).toBe(true);
    expect(send).toHaveBeenCalledOnce();
    expect(queue.messages).toEqual([]);
  } finally {
    storage.mockRestore();
  }
});

it("keeps a queue edit made while an old inline image is being saved", async () => {
  const image = {
    id: "legacy-edit",
    name: "image.png",
    mimeType: "image/png",
    kind: "image" as const,
    size: 3,
    data: "YWJj",
  };
  sessionsRef.current = [
    { ...sessionsRef.current[0], queuedMessages: [{ ...row("a"), attachments: [image] }] },
  ];
  let complete!: (path: string) => void;
  mocks.writeAttachment.mockImplementation(
    () =>
      new Promise<string>((resolve) => {
        complete = resolve;
      }),
  );
  await mount();
  expect(sharedLocalQueueReady("chat")).toBe(false);
  const send = vi.fn(() => true);
  await expect(submitSharedLocalQueue("chat", "a", false, send)).rejects.toBeInstanceOf(
    QueueNotReadyError,
  );
  expect(send).not.toHaveBeenCalled();
  await act(async () => {
    sessionsRef.current = [
      {
        ...sessionsRef.current[0],
        queuedMessages: [
          { ...row("edited", "new text"), modelTarget: { harness: "codex", model: "new-model" } },
        ],
      },
    ];
    complete("/saved/old.png");
    for (let i = 0; i < 60; i++) await flushTurn();
  });
  expect(queue.messages.map((message) => message.id)).toEqual(["edited"]);
  expect(queue.messages[0]).toMatchObject({
    text: "new text",
    modelTarget: { model: "new-model" },
  });
  expect(mocks.writeAttachment).toHaveBeenCalledOnce();
});

it("retains a restored inline image after a native save failure and recovers without a queue edit", async () => {
  const image = {
    id: "legacy-retry",
    name: "image.png",
    mimeType: "image/png",
    kind: "image" as const,
    size: 3,
    data: "YWJj",
  };
  sessionsRef.current = [
    { ...sessionsRef.current[0], queuedMessages: [{ ...row("a"), attachments: [image] }] },
  ];
  mocks.writeAttachment.mockRejectedValueOnce(new Error("Disk temporarily unavailable"));
  await mount();
  expect(sessionsRef.current[0].queuedMessages?.[0].attachments[0]).toBe(image);
  expect(mocks.request).not.toHaveBeenCalled();
  await tick();
  expect(sharedLocalQueueReady("chat")).toBe(true);
  expect(mocks.writeAttachment).toHaveBeenCalledTimes(2);
  expect(queue.messages[0].attachments[0].path).toBe("/saved/legacy.png");
});
async function tick() {
  await act(async () => {
    vi.advanceTimersByTime(1500);
    for (let i = 0; i < 40; i++) await flushTurn();
  });
}

/** The host's heartbeat answer naming the queue another computer changed. */
async function wake(ids = ["chat"]) {
  await act(async () => {
    wakeSharedLocalQueues(ids);
    for (let i = 0; i < 40; i++) await flushTurn();
  });
}

it("publishes a local queue and applies edits from the other computer without replacing the transcript", async () => {
  const blocks = sessionsRef.current[0].blocks;
  await mount();
  expect(queue.messages).toEqual([row("a")]);
  expect(sharedLocalQueueReady("chat")).toBe(true);
  queue = {
    ...queue,
    messages: [row("a", "edited remotely"), row("b")],
    revision: queue.revision + 1,
  };
  await wake();
  expect(sessionsRef.current[0].queuedMessages?.map((message) => message.text)).toEqual([
    "edited remotely",
    "b",
  ]);
  expect(sessionsRef.current[0].blocks).toBe(blocks);
});

it("shows the rows the Host steers when ready, and drops the mark when the Host releases it", async () => {
  await mount();
  expect(sessionsRef.current[0].queuedSteerIds).toBeUndefined();
  queue = {
    ...queue,
    steerWhenReady: { a: "run-1" },
    revision: queue.revision + 1,
  };
  await wake();
  expect(sessionsRef.current[0].queuedSteerIds).toEqual(["a"]);
  // The turn ended first: the row stays, the mark goes, and nothing else about the row changed.
  queue = { ...queue, steerWhenReady: undefined, revision: queue.revision + 1 };
  await wake();
  expect(sessionsRef.current[0].queuedSteerIds).toBeUndefined();
  expect(sessionsRef.current[0].queuedMessages?.map((message) => message.id)).toEqual(["a"]);
});

it("preserves a new local row created while the host poll is pending", async () => {
  await mount();
  const original = mocks.request.getMockImplementation()!;
  let resolve!: (value: SharedQueue) => void;
  mocks.request.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const polling = wake();
  await act(async () => {
    await Promise.resolve();
  });
  sessionsRef.current = [{ ...sessionsRef.current[0], queuedMessages: [row("a"), row("new")] }];
  await act(async () => resolve(structuredClone(queue)));
  await polling;
  mocks.request.mockImplementation(original);
  await wake();
  expect(queue.messages.map((message) => message.id)).toEqual(["a", "new"]);
  expect(sessionsRef.current[0].queuedMessages?.map((message) => message.id)).toEqual(["a", "new"]);
});

it("reserves a local queued send until acceptance and prevents a second sender", async () => {
  await mount();
  let accept!: (value: boolean) => void;
  const send = vi.fn(
    () =>
      new Promise<boolean>((done) => {
        accept = done;
      }),
  );
  const first = submitSharedLocalQueue("chat", "a", false, send);
  await act(async () => {
    for (let i = 0; i < 20; i++) await flushTurn();
  });
  expect(send).toHaveBeenCalledOnce();
  // A second sender waits on the first: a deferral, so the row is not refused.
  await expect(submitSharedLocalQueue("chat", "a", false, send)).rejects.toBeInstanceOf(
    QueueDeferredError,
  );
  expect(sharedLocalQueueReady("chat")).toBe(false);
  accept(true);
  expect(await first).toBe(true);
  expect(queue.messages).toEqual([]);
});

it("holds the queue when Stop invalidates preparation instead of launching another turn", async () => {
  await mount();
  const send = vi.fn(() => true);
  sessionsRef.current = [{ ...sessionsRef.current[0], queueStatus: "paused" }];
  // The selected message's turn changed: a temporary hold, never a refusal that pauses.
  await expect(submitSharedLocalQueue("chat", "a", true, send, () => false)).rejects.toBeInstanceOf(
    QueueDeferredError,
  );
  expect(send).not.toHaveBeenCalled();
  await tick();
  expect(queue.messages).toEqual([row("a")]);
  expect(queue.status).toBe("paused");
});

it("recovers a synchronization failure and steers on the same click", async () => {
  await mount();
  mocks.request.mockRejectedValueOnce(new Error("temporary connection failure"));
  await wake();
  const send = vi.fn(() => true);
  expect(await submitSharedLocalQueue("chat", "a", true, send)).toBe(true);
  expect(send).toHaveBeenCalledOnce();
  expect(queue.messages).toEqual([]);
});

it("records a wait, not a rejection, when the host cannot be asked before anything is sent", async () => {
  await mount();
  const send = vi.fn(() => true);
  mocks.request.mockRejectedValue(
    new Error("RPC_WS_INTERRUPTED: Host connection ended before the result was known."),
  );
  await expect(submitSharedLocalQueue("chat", "a", false, send)).rejects.toBeInstanceOf(
    QueueNotReadyError,
  );
  expect(send).not.toHaveBeenCalled();
  expect(readDeliveryProgress("chat")).toMatchObject({
    stage: "waiting",
    detail: expect.stringContaining("RPC_WS_INTERRUPTED"),
  });
  expect(sessionsRef.current[0].queuedMessages).toEqual([row("a")]);
  expect(sessionsRef.current[0].queueStatus).toBe("active");
});

it("records a wait when the durable store that cannot be written stops the claim, and the next send replaces it", async () => {
  await mount();
  const send = vi.fn(() => true);
  const setItem = vi.spyOn(durable.store, "write").mockImplementation(async () => {
    throw new DOMException("quota", "QuotaExceededError");
  });
  try {
    await expect(submitSharedLocalQueue("chat", "a", false, send)).rejects.toBeInstanceOf(
      QueueNotReadyError,
    );
  } finally {
    setItem.mockRestore();
  }
  expect(readDeliveryProgress("chat")).toMatchObject({
    stage: "waiting",
    detail: expect.stringContaining("QuotaExceededError"),
  });
  expect(send).not.toHaveBeenCalled();
  expect(sessionsRef.current[0].queuedMessages).toEqual([row("a")]);
  await wake();
  expect(await submitSharedLocalQueue("chat", "a", false, send)).toBe(true);
  expect(readDeliveryProgress("chat")?.stage).toBe("accepted");
});

it("does not hold the queue when a plain error stops a send after the claim but before the hand-over", async () => {
  await mount();
  const send = vi.fn(() => true);
  await expect(
    submitSharedLocalQueue("chat", "a", false, send, () => {
      throw new Error("preparation failed");
    }),
  ).rejects.toBeInstanceOf(QueueNotReadyError);
  expect(send).not.toHaveBeenCalled();
  await tick();
  expect(readDeliveryProgress("chat")?.stage).toBe("waiting");
  expect(queue.claim).toBeUndefined();
  expect(queue.messages).toEqual([row("a")]);
  expect(queue.status).not.toBe("paused");
});

it("durably releases a paused shared queue without sending a message", async () => {
  await mount();
  sessionsRef.current = [{ ...sessionsRef.current[0], queueStatus: "resuming", busy: true }];
  await resumeSharedLocalQueue("chat");
  expect(queue.status).toBe("active");
  expect(queue.messages).toEqual([row("a")]);
  expect(sharedLocalQueueReady("chat")).toBe(true);
});

it("keeps a shared queue paused when Stop cancels Resume", async () => {
  await mount();
  sessionsRef.current = [{ ...sessionsRef.current[0], queueStatus: "paused" }];
  await expect(resumeSharedLocalQueue("chat", () => false)).rejects.toThrow("cancelled");
  expect(queue.status).toBe("paused");
  expect(queue.messages).toEqual([row("a")]);
});

it.each(["paused", "restored"] as const)(
  "does not release a %s queue when the selected Steer is rejected",
  async (status) => {
    sessionsRef.current[0].queueStatus = status;
    await mount();
    expect(await submitSharedLocalQueue("chat", "a", true, () => false)).toBe(false);
    expect(queue.messages.map((message) => message.id)).toEqual(["a"]);
    expect(queue.status).toBe(status);
    expect(sessionsRef.current[0].queueStatus).toBe(status);
    expect(readDeliveryProgress("chat")?.stage).toBe("rejected");
  },
);

it("polls empty idle queues less frequently but still discovers remotely added messages", async () => {
  sessionsRef.current[0].queuedMessages = [];
  await mount();
  const before = mocks.request.mock.calls.length;
  await tick();
  expect(mocks.request.mock.calls).toHaveLength(before);
  queue = { ...queue, messages: [row("remote")], revision: queue.revision + 1 };
  // Idle queues are re-read on a one-minute safety cadence.
  await act(async () => {
    vi.advanceTimersByTime(60_000);
    for (let i = 0; i < 60; i++) await flushTurn();
  });
  expect(sessionsRef.current[0].queuedMessages?.map((message) => message.id)).toEqual(["remote"]);
});

it("prioritizes the active queue and bounds idle initialization across many sessions", async () => {
  const active = sessionsRef.current[0];
  sessionsRef.current = [
    ...Array.from({ length: 100 }, (_, index) => ({
      ...active,
      id: `idle-${index}`,
      queuedMessages: [],
      queueStatus: undefined,
    })),
    active,
  ];
  const queues = new Map<string, SharedQueue>();
  mocks.request.mockImplementation(async (_machine, method, params) => {
    const previous = queues.get(params.sessionId) ?? { messages: [], revision: 0 };
    const value = method.endsWith(".change")
      ? {
          ...mergeQueueChange(previous, {
            before: params.before,
            after: params.after,
          }),
          ...(params.takeOwnership ? { consumer: params.clientId } : {}),
          revision: previous.revision + 1,
        }
      : previous;
    queues.set(params.sessionId, value);
    return structuredClone(value);
  });
  await mount();
  await act(async () => {
    for (let i = 0; i < 300; i++) await flushTurn();
  });
  const firstIds = [...new Set(mocks.request.mock.calls.map((call) => call[2].sessionId))];
  expect(firstIds[0]).toBe("chat");
  expect(firstIds).toHaveLength(9);
  expect(sharedLocalQueueReady("chat")).toBe(true);
  await tick();
  await act(async () => {
    for (let i = 0; i < 300; i++) await flushTurn();
  });
  const nextIds = [...new Set(mocks.request.mock.calls.map((call) => call[2].sessionId))];
  expect(nextIds).toHaveLength(17);
});

it("reconciles a late provider acknowledgement without sending the row twice", async () => {
  await mount();
  let settle!: (value: DeliverySettlement) => void;
  const settlement = new Promise<DeliverySettlement>((resolve) => {
    settle = resolve;
  });
  const send = vi.fn(() => {
    throw new DeliveryUnknownError("late acknowledgement", settlement);
  });
  await expect(submitSharedLocalQueue("chat", "a", true, send)).rejects.toThrow(
    "late acknowledgement",
  );
  expect(queue.claim?.id).toBe("a");
  expect(queue.messages).toHaveLength(1);
  expect(readDeliveryProgress("chat")?.stage).toBe("unknown");
  await act(async () => {
    settle("accepted");
    for (let i = 0; i < 100; i++) await flushTurn();
  });
  expect(send).toHaveBeenCalledOnce();
  expect(queue.messages).toEqual([]);
  expect(queue.claim).toBeUndefined();
  expect(readDeliveryProgress("chat")?.stage).toBe("accepted");
});

it("does not rewrite an already reviewed claim journal when a late acknowledgement arrives", async () => {
  await mount();
  let settle!: (value: DeliverySettlement) => void;
  const settlement = new Promise<DeliverySettlement>((resolve) => {
    settle = resolve;
  });
  const send = vi.fn(() => {
    throw new DeliveryUnknownError("late acknowledgement", settlement);
  });
  await expect(submitSharedLocalQueue("chat", "a", true, send)).rejects.toThrow();
  await tick();
  expect(localClient?.snapshot().recovery).toBeTruthy();
  await localClient!.resolveRecovery(false);
  expect(queue.claim).toBeUndefined();
  await act(async () => {
    settle("accepted");
    for (let i = 0; i < 100; i++) await flushTurn();
  });
  await expect(localClient!.sync()).resolves.toBeUndefined();
  expect(localClient?.snapshot().error).toBeUndefined();
  expect(send).toHaveBeenCalledOnce();
  // The provider did take the message after the owner kept it queued: it is delivered,
  // so it leaves the queue instead of being sent a second time on the next Resume.
  expect(queue.messages).toEqual([]);
  expect(readDeliveryProgress("chat")?.stage).toBe("accepted");
});

it("does not pause the queue when Send now is refused because another computer runs the conversation", async () => {
  const host = useRealHostQueue();
  await mount();
  const send = vi.fn(() => {
    // The mirror reports the other computer's turn after the claim was made.
    sessionsRef.current = [{ ...sessionsRef.current[0], continuingElsewhere: true }];
    return false;
  });
  // The coordination wait is reported to the caller, not as a refusal of the message.
  await expect(submitSharedLocalQueue("chat", "a", true, send)).rejects.toMatchObject({
    message: expect.stringMatching(/Another computer is running this conversation/),
  });
  await tick();
  expect(await host.queues.get("chat")).toMatchObject({ messages: [row("a")], status: "active" });
  expect((await host.queues.get("chat")).claim).toBeUndefined();
  expect(sessionsRef.current[0].queueStatus).toBe("active");
  expect(readDeliveryProgress("chat")).toBeUndefined();
});

it("still pauses the queue when the running turn itself refuses a Send now", async () => {
  const host = useRealHostQueue();
  sessionsRef.current[0].busy = true;
  await mount();
  expect(await submitSharedLocalQueue("chat", "a", true, () => false)).toBe(false);
  await tick();
  expect(await host.queues.get("chat")).toMatchObject({ messages: [row("a")], status: "paused" });
});

it.each(["active", "paused", "restored"] as const)(
  "releases a deferred steer claim while retaining the %s queue and its exact rows",
  async (status) => {
    const attachment = {
      id: "file",
      name: "context.txt",
      kind: "file" as const,
      mimeType: "text/plain",
      size: 7,
      path: "/repo/context.txt",
    };
    const first = { ...row("a"), attachments: [attachment] };
    sessionsRef.current[0] = {
      ...sessionsRef.current[0],
      busy: true,
      queueStatus: status,
      queuedMessages: [first, row("b")],
    };
    const host = useRealHostQueue();
    await mount();
    const before = await host.queues.get("chat");
    const attempt = vi.fn(() => {
      throw new QueueDeferredError("Waiting for the current turn");
    });

    await expect(submitSharedLocalQueue("chat", "a", true, attempt)).rejects.toBeInstanceOf(
      QueueDeferredError,
    );
    await tick();

    const retained = await host.queues.get("chat");
    expect(retained.status).toBe(before.status);
    expect(retained.messages).toEqual(before.messages);
    expect(retained.messages.map((message) => message.id)).toEqual(["a", "b"]);
    expect(retained.claim).toBeUndefined();
    expect(sessionsRef.current[0].queueStatus).toBe(before.status);
    expect(readDeliveryProgress("chat")).toBeUndefined();
    expect(attempt).toHaveBeenCalledOnce();

    if (status === "active") {
      sessionsRef.current = [{ ...sessionsRef.current[0], busy: false }];
      await tick();
      const retry = vi.fn(() => true);
      expect(await submitSharedLocalQueue("chat", "a", false, retry)).toBe(true);
      await tick();
      expect(retry).toHaveBeenCalledOnce();
      expect((await host.queues.get("chat")).messages).toEqual([row("b")]);
      expect((await host.queues.get("chat")).claim).toBeUndefined();
    }
  },
);

it.each([
  [QueueRunLeasePendingError, "waiting", "active"],
  [QueueRunLeaseBlockedError, "rejected", "paused"],
] as const)(
  "retains the exact row when a Host writer blocks before delivery",
  async (ErrorClass, stage, status) => {
    const host = useRealHostQueue();
    await mount();
    const detail = "Ownership feedback";
    await expect(
      submitSharedLocalQueue("chat", "a", false, () => {
        throw new ErrorClass(detail);
      }),
    ).rejects.toBeInstanceOf(ErrorClass);
    await tick();
    const retained = await host.queues.get("chat");
    expect(retained).toMatchObject({ status, messages: [row("a")] });
    expect(retained.claim).toBeUndefined();
    expect(retained.messages[0]?.deliveryUnknown).toBeUndefined();
    expect(readDeliveryProgress("chat")).toMatchObject({ stage, detail, queueOnly: true });
  },
);

it("does not undo a Stop that pauses the host queue while a steer is being deferred", async () => {
  const host = useRealHostQueue();
  sessionsRef.current[0].busy = true;
  await mount();
  const attempt = vi.fn(async () => {
    const current = await host.queues.get("chat");
    await host.queues.change("chat", current, { ...current, status: "paused" });
    sessionsRef.current = [{ ...sessionsRef.current[0], busy: false, queueStatus: "paused" }];
    throw new QueueDeferredError("Waiting for the current turn");
  });

  await expect(submitSharedLocalQueue("chat", "a", true, attempt)).rejects.toBeInstanceOf(
    QueueDeferredError,
  );
  await tick();

  expect(await host.queues.get("chat")).toMatchObject({ status: "paused", messages: [row("a")] });
  expect((await host.queues.get("chat")).claim).toBeUndefined();
  expect(sessionsRef.current[0].queueStatus).toBe("paused");
  expect(attempt).toHaveBeenCalledOnce();
});

it("stops renewing the lease of a conversation that left this window", async () => {
  const host = useRealHostQueue();
  await mount();
  expect(heldSharedQueueLeases()).toEqual([{ sessionId: "chat", epoch: 1 }]);
  expect(localClient).toBeDefined();
  // The conversation moved to another window.
  await act(async () => {
    sessionsRef.current = [];
  });
  expect(heldSharedQueueLeases()).toEqual([]);
  expect(localClient).toBeUndefined();
  // Nobody renews it: it runs out and the window that shows it now takes the queue.
  await act(async () => {
    vi.advanceTimersByTime(QUEUE_LEASE_TTL_MS + 1_000);
    for (let i = 0; i < 40; i++) await flushTurn();
  });
  expect(host.queues.live(await host.queues.get("chat"))).toBe(false);
  await host.queues.acquire("chat", "desktop:new-window");
  expect((await host.queues.get("chat")).drain).toMatchObject({ holder: "desktop:new-window" });
});

it("keeps a Resume in flight local: the host never sees it and a read does not cancel it", async () => {
  sessionsRef.current[0].queueStatus = "paused";
  await mount();
  expect(queue.status).toBe("paused");
  sessionsRef.current = [{ ...sessionsRef.current[0], queueStatus: "resuming" }];
  await wake();
  expect(queue.status).toBe("paused");
  expect(sessionsRef.current[0].queueStatus).toBe("resuming");
});

/** The host's durable queue behind the same RPC surface the desktop calls. */
function useRealHostQueue(
  onCall?: (method: string, params: Record<string, unknown>) => void | Promise<void>,
) {
  const db = new StoreDatabase(
    ":memory:",
    pathToFileURL(resolve(__dirname, "../../../../host/store-worker.mjs")),
  );
  databases.push(db);
  // The worker answers in real time while the fake clock jumps whole lease spans:
  // its reply deadline must not fire on the jump (it stays below setTimeout's 2^31 cap).
  db.boundaryDeadlineMs = 2_000_000_000;
  const queues = new SessionQueues(db);
  mocks.request.mockImplementation(async (_machine, method, params) => {
    await onCall?.(method, params);
    const action = method.split(".").pop() as "get" | "change" | "claim" | "finish" | "lease";
    return structuredClone(
      await queues.serve(
        action,
        String(params.sessionId),
        String(params.clientId),
        params,
        action === "change" ? { before: params.before, after: params.after } : undefined,
      ),
    );
  });
  /** What another computer does: append a row to the shared queue. */
  const remoteAppend = async (rowId: string) => {
    const current = await queues.get("chat");
    await queues.change("chat", current, {
      ...current,
      messages: [...current.messages, row(rowId)],
      status: current.status ?? "active",
    });
  };
  return { queues, remoteAppend };
}

it("retries the claim when another computer appends a row between the desktop's read and its claim", async () => {
  let injected = false;
  const host = useRealHostQueue(async (method) => {
    if (method.endsWith(".claim") && !injected) {
      injected = true;
      await host.remoteAppend("b");
    }
  });
  await mount();
  const send = vi.fn(() => true);
  expect(await submitSharedLocalQueue("chat", "a", false, send)).toBe(true);
  expect(send).toHaveBeenCalledOnce();
  expect((await host.queues.get("chat")).messages.map((message) => message.id)).toEqual(["b"]);
  expect((await host.queues.get("chat")).claim).toBeUndefined();
});

it("leaves the queue untouched when the host cannot be asked before anything is sent", async () => {
  let down = false;
  const host = useRealHostQueue(async (method) => {
    if (down && !method.endsWith(".change")) throw new Error("Host unreachable");
  });
  await mount();
  down = true;
  const send = vi.fn(() => true);
  await expect(submitSharedLocalQueue("chat", "a", false, send)).rejects.toBeInstanceOf(
    QueueNotReadyError,
  );
  expect(send).not.toHaveBeenCalled();
  down = false;
  await tick();
  expect(await host.queues.get("chat")).toMatchObject({ messages: [row("a")], status: "active" });
  expect(sessionsRef.current[0].queueStatus).toBe("active");
});

it("does not pause the queue when the host starts running the conversation while its head is being claimed", async () => {
  const host = useRealHostQueue();
  await mount();
  // The mirror marks the conversation as continuing on the host after the
  // dispatcher decided to send, so the send is refused for now.
  const send = vi.fn(() => {
    sessionsRef.current = [{ ...sessionsRef.current[0], continuingElsewhere: true }];
    return false;
  });
  // A busy conversation is a temporary hold: the row waits, the queue is not paused.
  await expect(submitSharedLocalQueue("chat", "a", false, send)).rejects.toBeInstanceOf(
    QueueDeferredError,
  );
  await tick();
  expect(await host.queues.get("chat")).toMatchObject({ messages: [row("a")], status: "active" });
  expect((await host.queues.get("chat")).claim).toBeUndefined();
  expect(sessionsRef.current[0].queueStatus).toBe("active");
});

it("puts a deferred row back at the head of the host queue under a new id the Host still admits", async () => {
  const host = useRealHostQueue();
  await mount();
  // The send was accepted and the row left the queue; the provider then refused it
  // before any write. The Host drops a same-id re-add of a removed row, so it is restored
  // under a new id.
  expect(await submitSharedLocalQueue("chat", "a", false, () => true)).toBe(true);
  await tick();
  expect((await host.queues.get("chat")).messages).toEqual([]);
  expect(requeueSharedLocalHead("chat", row("a"))).toBe(true);
  await tick();
  const messages = (await host.queues.get("chat")).messages;
  expect(messages).toHaveLength(1);
  expect(messages[0]).toMatchObject({ text: "a" });
  expect(messages[0].id).not.toBe("a");
  expect((await host.queues.get("chat")).status).toBe("active");
});

it("reports that no shared queue is kept for a conversation it does not own", () => {
  expect(requeueSharedLocalHead("unknown-chat", row("a"))).toBe(false);
});

it("still pauses the queue when a refused send has no waiting state to explain it", async () => {
  const host = useRealHostQueue();
  await mount();
  expect(await submitSharedLocalQueue("chat", "a", false, () => false)).toBe(false);
  await tick();
  expect(await host.queues.get("chat")).toMatchObject({ messages: [row("a")], status: "paused" });
});

it("picks up a row another computer queued on an idle conversation as soon as the host reports it, even while the window is hidden", async () => {
  const host = useRealHostQueue();
  await mount();
  // The desktop owns the queue and has sent everything: the conversation is idle.
  sessionsRef.current = [
    { ...sessionsRef.current[0], queuedMessages: undefined, queueStatus: undefined },
  ];
  await tick();
  expect((await host.queues.get("chat")).messages).toEqual([]);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  try {
    await host.remoteAppend("from-phone");
    // Idle queues are only re-read on the slow safety cadence, never while hidden.
    await tick();
    expect(sessionsRef.current[0].queuedMessages).toBeUndefined();
    // The host's heartbeat answer names the changed queue: it is read at once.
    await act(async () => {
      wakeSharedLocalQueues(["chat"]);
      for (let i = 0; i < 60; i++) await flushTurn();
    });
    expect(sessionsRef.current[0].queuedMessages?.map((message) => message.id)).toEqual([
      "from-phone",
    ]);
    expect(sessionsRef.current[0].queueStatus).toBe("active");
    expect(sharedLocalQueueReady("chat")).toBe(true);
  } finally {
    hidden.mockRestore();
  }
});

// Wake parity: with no interval, each of these reaches the host at once.
const hostCalls = (method: string) =>
  mocks.request.mock.calls.filter((call) => String(call[1]).endsWith(method)).length;
const flush = () =>
  act(async () => {
    for (let i = 0; i < 60; i++) await flushTurn();
  });

it("publishes a local queue edit at once, without waiting for a timer", async () => {
  await mount();
  sessionsRef.current = [{ ...sessionsRef.current[0], queuedMessages: [row("a"), row("typed")] }];
  await flush();
  expect(queue.messages.map((message) => message.id)).toEqual(["a", "typed"]);
});

it("reads a busy conversation's queue when its turn settles, and not before", async () => {
  sessionsRef.current = [{ ...sessionsRef.current[0], busy: true }];
  await mount();
  await act(async () => {
    vi.advanceTimersByTime(30_000);
    for (let i = 0; i < 40; i++) await flushTurn();
  });
  const before = hostCalls(".get");
  // A turn running for thirty seconds read nothing: no interactive queue is polled.
  expect(before).toBeLessThanOrEqual(2);
  sessionsRef.current = [{ ...sessionsRef.current[0], busy: false }];
  await flush();
  expect(hostCalls(".get")).toBeGreaterThan(before);
});

it("catches up the interactive queues on focus and when the window is shown again", async () => {
  await mount();
  const base = hostCalls(".get");
  window.dispatchEvent(new Event("focus"));
  await act(async () => void (await vi.advanceTimersToNextFrame()));
  await flush();
  const focused = hostCalls(".get");
  expect(focused).toBeGreaterThan(base);
  document.dispatchEvent(new Event("visibilitychange"));
  await flush();
  expect(hostCalls(".get")).toBeGreaterThan(focused);
});

it("looks again as soon as the local host is reachable", async () => {
  reachable.current = false;
  try {
    await mount();
    expect(mocks.request).not.toHaveBeenCalled();
    reachable.current = true;
    notifyLocalHostReachable();
    await flush();
    expect(queue.messages).toEqual([row("a")]);
  } finally {
    reachable.current = true;
  }
});

it("takes the queue over when another window's lease runs out, with one timer and no tick", async () => {
  const host = useRealHostQueue();
  await host.queues.change(
    "chat",
    { messages: [], revision: 0 },
    { messages: [row("a")], status: "active" },
  );
  await host.queues.serve("lease", "chat", "desktop:other-window", { leaseAware: true }, undefined);
  await mount();
  expect((await host.queues.get("chat")).drain?.holder).toBe("desktop:other-window");
  expect(sharedLocalQueueReady("chat")).toBe(false);
  await act(async () => {
    vi.advanceTimersByTime(QUEUE_LEASE_TTL_MS - 5_000);
    for (let i = 0; i < 40; i++) await flushTurn();
  });
  expect((await host.queues.get("chat")).drain?.holder).toBe("desktop:other-window");
  await act(async () => {
    vi.advanceTimersByTime(6_000);
    for (let i = 0; i < 60; i++) await flushTurn();
  });
  expect((await host.queues.get("chat")).drain?.holder).toBe(desktopQueueClientId);
  expect(sharedLocalQueueReady("chat")).toBe(true);
});

it("backs off while the host answers with errors instead of retrying every tick", async () => {
  await mount();
  mocks.request.mockReset();
  mocks.request.mockRejectedValue(new Error("Host unreachable"));
  await wake();
  await act(async () => {
    for (let elapsed = 0; elapsed < 60_000; elapsed += 500) {
      vi.advanceTimersByTime(500);
      for (let i = 0; i < 20; i++) await flushTurn();
    }
  });
  // The old 1.5 s tick retried about forty times a minute.
  expect(mocks.request.mock.calls.length).toBeLessThanOrEqual(10);
});

it("keeps no shared queue for a conversation the Host does not store, and asks again when its turn starts or ends", async () => {
  const known = mocks.request.getMockImplementation()!;
  mocks.request.mockRejectedValue(
    new Error("Host rejected request: Session not found on this machine"),
  );
  await mount();
  // Not a failed queue: nothing holds sending back, and the conversation's own queue is sent.
  expect(localClient).toBeUndefined();
  expect(sharedLocalQueueReady("chat")).toBe(true);
  const send = vi.fn(() => true);
  expect(await submitSharedLocalQueue("chat", "a", false, send)).toBe(true);
  expect(send).toHaveBeenCalledWith();
  const asked = mocks.request.mock.calls.length;
  expect(asked).toBe(1);
  await act(async () => {
    for (let elapsed = 0; elapsed < 55_000; elapsed += 500) {
      vi.advanceTimersByTime(500);
      for (let i = 0; i < 20; i++) await flushTurn();
    }
  });
  // The failure backoff would have asked after 1.5, 3, 6, 12 and 24 s.
  expect(mocks.request.mock.calls).toHaveLength(asked);
  sessionsRef.current = [{ ...sessionsRef.current[0], busy: true }];
  await flush();
  expect(mocks.request.mock.calls).toHaveLength(asked + 1);
  expect(localClient).toBeUndefined();
  // The Host stores the conversation now: its queue is shared from the next look on.
  mocks.request.mockImplementation(known);
  sessionsRef.current = [{ ...sessionsRef.current[0], busy: false }];
  await flush();
  expect(localClient).toBeDefined();
  expect(queue.messages).toEqual([row("a")]);
  expect(sharedLocalQueueReady("chat")).toBe(true);
});

it("does not resume while a given-up send may still be answered, and resumes once it has been", async () => {
  await mount();
  let settle!: (value: DeliverySettlement) => void;
  const settlement = new Promise<DeliverySettlement>((resolve) => {
    settle = resolve;
  });
  const send = vi.fn(() => {
    throw new DeliveryUnknownError("late acknowledgement", settlement);
  });
  await expect(submitSharedLocalQueue("chat", "a", true, send)).rejects.toThrow();
  await tick();
  // "Keep queued, pause": the row stays, the provider call is still open.
  await localClient!.resolveRecovery(false);
  expect(queue.claim).toBeUndefined();
  expect(queue.messages.map((message) => message.id)).toEqual(["a"]);
  expect(await resumeSharedLocalQueue("chat")).toBe("late");
  expect(sharedLocalQueueReady("chat")).toBe(false);
  expect(queue.status).not.toBe("active");
  await act(async () => {
    settle("rejected");
    for (let i = 0; i < 100; i++) await flushTurn();
  });
  expect(await resumeSharedLocalQueue("chat")).toBe("resumed");
  expect(queue.status).toBe("active");
});

function releasing() {
  const released: unknown[] = [];
  const host = useRealHostQueue();
  const serve = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (machine, method, params) => {
    if (String(method).endsWith(".release")) {
      released.push(params.epoch);
      return null;
    }
    return serve(machine, method, params);
  });
  return { host, released };
}

it("gives the lease back when the window closes", async () => {
  const { host, released } = releasing();
  await mount();
  expect(host.queues.live(await host.queues.get("chat"))).toBe(true);
  await act(async () => {
    window.dispatchEvent(new Event("pagehide"));
    for (let i = 0; i < 20; i++) await flushTurn();
  });
  expect(released).toEqual([1]);
});

it("gives the lease back when the conversation leaves the window", async () => {
  const { released } = releasing();
  await mount();
  await act(async () => {
    sessionsRef.current = [];
    for (let i = 0; i < 20; i++) await flushTurn();
  });
  expect(released).toEqual([1]);
});

it("reads a notice the Host queued for an idle conversation it first did not store", async () => {
  const known = mocks.request.getMockImplementation()!;
  sessionsRef.current = [
    { ...sessionsRef.current[0], queuedMessages: undefined, queueStatus: undefined },
  ];
  mocks.request.mockRejectedValue(
    new Error("Host rejected request: Session not found on this machine"),
  );
  await mount();
  expect(localClient).toBeUndefined();
  mocks.request.mockImplementation(known);
  const notice = {
    ...row("agent_message_1", "Subagent completion"),
    author: {
      kind: "delegation" as const,
      runId: "r",
      title: "Child",
      reason: "completion" as const,
    },
  };
  queue = { messages: [notice], revision: 3, status: "active" };
  await wake();
  expect(sessionsRef.current[0].queuedMessages).toEqual([notice]);
});

it("finds a Host notice on the safety pass when the wake for an unshared idle conversation was missed", async () => {
  const known = mocks.request.getMockImplementation()!;
  sessionsRef.current = [
    { ...sessionsRef.current[0], queuedMessages: undefined, queueStatus: undefined },
  ];
  mocks.request.mockRejectedValue(
    new Error("Host rejected request: Session not found on this machine"),
  );
  await mount();
  expect(localClient).toBeUndefined();
  mocks.request.mockImplementation(known);
  const notice = {
    ...row("agent_message_2", "Subagent completion"),
    author: {
      kind: "delegation" as const,
      runId: "r",
      title: "Child",
      reason: "completion" as const,
    },
  };
  queue = { messages: [notice], revision: 1, status: "active" };
  await act(async () => {
    for (let elapsed = 0; elapsed < 125_000; elapsed += 5_000) {
      vi.advanceTimersByTime(5_000);
      for (let i = 0; i < 20; i++) await flushTurn();
    }
  });
  expect(sessionsRef.current[0].queuedMessages).toEqual([notice]);
});

it("backs off repeated absent-session checks when the conversation does not change", async () => {
  sessionsRef.current = [
    { ...sessionsRef.current[0], queuedMessages: undefined, queueStatus: undefined },
  ];
  mocks.request.mockRejectedValue(
    new Error("Host rejected request: Session not found on this machine"),
  );
  await mount();
  const initialCalls = mocks.request.mock.calls.length;
  expect(initialCalls).toBe(1);
  // Over 10 minutes of idle safety passes, exponential backoff prevents polling every 60 s.
  await act(async () => {
    for (let elapsed = 0; elapsed < 600_000; elapsed += 15_000) {
      vi.advanceTimersByTime(15_000);
      for (let i = 0; i < 20; i++) await flushTurn();
    }
  });
  // Without backoff, 10 minutes at 60 s safety cadence triggers 10 extra calls.
  // With exponential backoff (1m, 2m, 4m, 8m), at most 4 extra calls run in 10 minutes.
  expect(mocks.request.mock.calls.length - initialCalls).toBeLessThanOrEqual(4);
});

/** Per-conversation host queues; `gate` answers every request of the conversations it names later. */
function stalledHost(gated: Set<string>) {
  const queues = new Map<string, SharedQueue>();
  const held: { sessionId: string; release: () => void }[] = [];
  mocks.request.mockImplementation(async (_machine, method, params) => {
    const answer = () => {
      const previous = queues.get(params.sessionId) ?? { messages: [], revision: 0 };
      const value = method.endsWith(".change")
        ? {
            ...mergeQueueChange(previous, { before: params.before, after: params.after }),
            ...(params.takeOwnership ? { consumer: params.clientId } : {}),
            revision: previous.revision + 1,
          }
        : previous;
      queues.set(params.sessionId, value);
      return structuredClone(value);
    };
    if (!gated.has(params.sessionId)) return answer();
    return new Promise((resolve) => {
      held.push({ sessionId: params.sessionId, release: () => resolve(answer()) });
    });
  });
  return { queues, held };
}

async function pastDeadline() {
  await act(async () => {
    for (let elapsed = 0; elapsed <= QUEUE_SYNC_DEADLINE_MS; elapsed += 1_000) {
      vi.advanceTimersByTime(1_000);
      for (let i = 0; i < 10; i++) await flushTurn();
    }
  });
}

it("keeps serving other queues when one queue's host request never answers", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  sessionsRef.current = [
    sessionsRef.current[0],
    { ...sessionsRef.current[0], id: "other", queuedMessages: [row("o1")] },
  ];
  const { queues, held } = stalledHost(new Set(["chat"]));
  try {
    await mount();
    await pastDeadline();
    // The hung queue neither froze the pass nor sent anything: it shows why it waits.
    expect(queues.get("other")?.messages.map((message) => message.id)).toEqual(["o1"]);
    expect(sharedLocalQueueReady("chat")).toBe(false);
    expect(localClient?.snapshot().error).toMatch(/did not answer/);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/Shared queue load timed out/));
    // It is left alone while its request is out: no second request joins or duplicates it.
    await tick();
    expect(held.filter((request) => request.sessionId === "chat")).toHaveLength(1);
  } finally {
    warn.mockRestore();
  }
});

it("applies the late answer of a stalled queue once, without sending its row", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const gated = new Set(["chat"]);
  const { queues, held } = stalledHost(gated);
  try {
    await mount();
    await pastDeadline();
    expect(sharedLocalQueueReady("chat")).toBe(false);
    // The host answers late and normally from now on.
    gated.clear();
    await act(async () => {
      held.splice(0).forEach((request) => request.release());
      for (let i = 0; i < 40; i++) await flushTurn();
    });
    await tick();
    expect(localClient?.snapshot().error).toBeUndefined();
    expect(sharedLocalQueueReady("chat")).toBe(true);
    // The late answer is adopted once: the row stays queued on the host, never doubled or dropped.
    expect(queues.get("chat")?.messages.map((message) => message.id)).toEqual(["a"]);
  } finally {
    warn.mockRestore();
  }
});

it("names a failed queue sync instead of dropping it", async () => {
  await mount();
  expect(sharedLocalQueueReady("chat")).toBe(true);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    mocks.request.mockImplementation(async () => {
      throw new Error("host refused the read");
    });
    await wake();
    await tick();
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/Shared queue sync failed/),
      expect.objectContaining({ message: "host refused the read" }),
    );
    expect(localClient?.snapshot().error).toBe("host refused the read");
    expect(sharedLocalQueueReady("chat")).toBe(false);
  } finally {
    warn.mockRestore();
  }
});
