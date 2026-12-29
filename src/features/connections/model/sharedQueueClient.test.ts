// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StoreDatabase } from "../../../../host/store-db";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { HostDomainRefusalError } from "../../../../host/domains/context";
import { SessionQueues } from "../../../../host/sessions/session-queue";
import { pruneDeadWindowQueues, SharedQueueClient, type QueueTransport } from "./sharedQueueClient";
import type { Attachment } from "../../sessions/model/session";
import {
  queuePayloads,
  setQueuePayloadStore,
  sweepOrphanQueuePayloads,
  type QueuePayloadStore,
} from "./sharedQueuePayloads";
import { createMemoryDurableStore, type DurableClientStore } from "./durableClientStore";
const durable = vi.hoisted(() => ({ store: undefined as unknown as DurableClientStore }));
vi.mock("./durableClientStore", async (original) => ({
  ...(await original<typeof import("./durableClientStore")>()),
  durableClientStore: () => durable.store,
}));
import { mergeQueueChange, QUEUE_LEASE_TTL_MS, type SharedQueue } from "./sharedQueue";
// These queue fixtures contain no persisted remote command attachments. Durable
// outbox inventories have their own transaction/recovery regression suites.
vi.mock("./remoteOutbox", async (original) => ({
  ...(await original<typeof import("./remoteOutbox")>()),
  durableRemoteAttachmentIds: vi.fn(async () => []),
}));
import { recordRemoteCapabilities } from "./connections";
import {
  ATTACHMENT_OWNERSHIP_CAPABILITY,
  attachmentOwnerId,
  attachmentOwnershipScope,
} from "./attachmentOwnership";
const inventory = vi.hoisted(() => ({ draftIds: [] as string[], read: vi.fn() }));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(async () => undefined),
}));
vi.mock("../public/localHost", () => ({
  localHostRequest: async (method: string) => {
    inventory.read(method);
    return method === "composerDrafts.list"
      ? {
          drafts: [
            {
              sessionId: "draft",
              draft: { attachments: inventory.draftIds.map((id) => ({ id })) },
            },
          ],
        }
      : { queues: {} };
  },
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ label: "main" }),
  getAllWindows: async () => [{ label: "main" }],
}));
import {
  editRemoteMessage,
  enqueueRemoteMessage,
  removeRemoteMessage,
  reorderRemoteMessages,
  type RemoteQueue,
} from "./remoteQueue";
import type { RefusedCopy } from "./queueRefusal";

const databases: StoreDatabase[] = [];
function database() {
  const db = new StoreDatabase(
    ":memory:",
    pathToFileURL(resolve(__dirname, "../../../../host/store-worker.mjs")),
  );
  databases.push(db);
  return db;
}
afterEach(async () => {
  for (const db of databases.splice(0)) await db.close();
});

const message = (id: string, text = id) => ({ id, text, attachments: [] });
beforeEach(() => {
  durable.store = createMemoryDurableStore();
});
function fixture() {
  let queue: SharedQueue = { messages: [], revision: 0 };
  let offline = false;
  const request: QueueTransport = async (method, params) => {
    if (offline) throw new Error("offline");
    if (method.endsWith(".change")) {
      queue = {
        ...mergeQueueChange(queue, {
          before: params.before as SharedQueue,
          after: params.after as SharedQueue,
        }),
        // A host from before drain leases: the first owner is permanent.
        ...(params.takeOwnership ? { consumer: String(params.clientId) } : {}),
        revision: queue.revision + 1,
      };
    }
    if (method.endsWith(".claim"))
      queue = {
        ...queue,
        revision: queue.revision + 1,
        claim: { id: String(params.id), clientId: String(params.clientId), token: "token" },
      };
    if (method.endsWith(".finish"))
      queue = {
        ...queue,
        revision: queue.revision + 1,
        messages: params.accepted
          ? queue.messages.filter((row) => row.id !== queue.claim?.id)
          : queue.messages,
        claim: undefined,
      };
    return structuredClone(queue) as never;
  };
  const upload = vi.fn(async (_machine, attachments) => attachments);
  const client = (id: string, session = "chat", environment = "host") =>
    new SharedQueueClient("machine", environment, session, id, request, upload);
  return {
    client,
    queue: () => queue,
    offline: (value: boolean) => {
      offline = value;
    },
    replace: (value: SharedQueue) => {
      queue = value;
    },
    upload,
  };
}

it.each([{ messages: [] }, { messages: [message("a", "stale transcript text")] }])(
  "restoring desktop history cannot release a Host delivery hold (%j)",
  async (legacy) => {
    const f = fixture();
    const held = { ...message("a"), deliveryUnknown: true as const };
    f.replace({ messages: [held], status: "paused", revision: 1 });
    await f.client("desktop:a").initialize();
    const restarted = f.client("desktop:a");
    await restarted.initialize({ ...legacy, status: "active" });
    expect(f.queue().messages).toEqual([held]);
    expect(restarted.snapshot().queue.status).toBe("paused");
  },
);

it.each(["reply", "error"])(
  "lets interactive retry overtake a stalled background read and ignores its late stale %s",
  async (settlement) => {
    const clientId = "desktop:interactive";
    let queue: SharedQueue = {
      messages: [message("a")],
      revision: 1,
      consumer: clientId,
      status: "paused",
    };
    let blockNextRead = false;
    let release!: (value: SharedQueue) => void;
    let fail!: (error: Error) => void;
    const calls: string[] = [];
    const request: QueueTransport = async (method, params) => {
      calls.push(method);
      if (method.endsWith(".get") && blockNextRead) {
        blockNextRead = false;
        return new Promise((resolve, reject) => {
          release = resolve as (value: SharedQueue) => void;
          fail = reject;
        });
      }
      if (method.endsWith(".claim"))
        queue = {
          ...queue,
          revision: queue.revision + 1,
          claim: { id: String(params.id), clientId, token: "interactive-token" },
        };
      return structuredClone(queue) as never;
    };
    const client = new SharedQueueClient("machine", "host", "interactive-chat", clientId, request);
    await client.initialize();
    const stale = structuredClone(queue);
    blockNextRead = true;
    const background = client.sync();
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(release).toBeTypeOf("function");
    let retried = false;
    const interactive = client.retry().then(() => {
      retried = true;
    });
    for (let i = 0; i < 30; i++) await Promise.resolve();
    expect(retried).toBe(true);
    await interactive;
    const token = await client.claim("a", true);
    expect(token).toBe("interactive-token");
    if (settlement === "reply") release(stale);
    else fail(new Error("stale read failed"));
    await background;
    expect(client.snapshot().error).toBeUndefined();
    expect(client.snapshot().queue.claim?.token).toBe(token);
    expect(client.snapshot().queue.revision).toBe(queue.revision);
    expect(calls.filter((method) => method.endsWith(".claim"))).toHaveLength(1);
  },
);

it("does not overtake acknowledgement recovery or replay an unknown send", async () => {
  const clientId = "desktop:unknown";
  let queue: SharedQueue = { messages: [message("a")], revision: 1, consumer: clientId };
  let blockRead = false;
  let release!: (value: SharedQueue) => void;
  const calls: string[] = [];
  const request: QueueTransport = async (method, params) => {
    calls.push(method);
    if (method.endsWith(".get") && blockRead) {
      blockRead = false;
      return new Promise((resolve) => {
        release = resolve as (value: SharedQueue) => void;
      });
    }
    if (method.endsWith(".claim"))
      queue = {
        ...queue,
        revision: 2,
        claim: { id: String(params.id), clientId, token: "unknown-token" },
      };
    return structuredClone(queue) as never;
  };
  const client = new SharedQueueClient("machine", "host", "unknown-chat", clientId, request);
  await client.initialize();
  await client.claim("a", true);
  blockRead = true;
  const recovery = client.sync();
  const rejectedRecovery = expect(recovery).rejects.toThrow("unknown");
  for (let i = 0; i < 20; i++) await Promise.resolve();
  const before = calls.length;
  let retried = false;
  const retry = client.retry().finally(() => {
    retried = true;
  });
  const rejectedRetry = expect(retry).rejects.toThrow("unknown");
  for (let i = 0; i < 20; i++) await Promise.resolve();
  expect(retried).toBe(false);
  expect(calls).toHaveLength(before);
  release(structuredClone(queue));
  await rejectedRecovery;
  await rejectedRetry;
  expect(client.snapshot().recovery).toBe("a");
  expect(client.canDrain()).toBe(false);
  expect(calls.filter((method) => method.endsWith(".claim"))).toHaveLength(1);
  expect(calls.some((method) => method.endsWith(".finish"))).toBe(false);
});

it("reconciles a superseded attachment export without adopting its stale cache", async () => {
  const environment = "superseded-attachment-host";
  recordRemoteCapabilities(environment, [ATTACHMENT_OWNERSHIP_CAPABILITY]);
  const queue: SharedQueue = { messages: [message("a")], revision: 1 };
  let blockRead = false;
  let release!: (value: SharedQueue) => void;
  const calls: string[] = [];
  const request: QueueTransport = async (method) => {
    calls.push(method);
    if (method === "attachments.claims") return { claims: [] } as never;
    if (method.startsWith("attachments.")) return undefined as never;
    if (blockRead) {
      blockRead = false;
      return new Promise((resolve) => {
        release = resolve as (value: SharedQueue) => void;
      });
    }
    return structuredClone(queue) as never;
  };
  const client = new SharedQueueClient(
    "machine",
    environment,
    "attachment-chat",
    "desktop:attachments",
    request,
  );
  await client.initialize();
  await vi.waitFor(() => expect(calls).toContain("attachments.claims"));
  blockRead = true;
  const background = client.sync();
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await client.retry();
  const previousInventories = calls.filter((method) => method === "attachments.claims").length;
  release({
    messages: [
      {
        ...message("stale"),
        attachments: [
          { id: "stale-file", name: "old.txt", kind: "file", mimeType: "text/plain", size: 1 },
        ],
      },
    ],
    revision: 0,
  });
  await background;
  await vi.waitFor(() =>
    expect(calls.filter((method) => method === "attachments.claims").length).toBeGreaterThan(
      previousInventories,
    ),
  );
  const scope = attachmentOwnershipScope(
    "machine",
    environment,
    attachmentOwnerId("desktop-queue", "attachment-chat"),
    request,
  );
  expect(await scope.claimId("stale-file")).toBeUndefined();
  expect(client.snapshot().queue.messages.map((row) => row.id)).toEqual(["a"]);
});

it("shows queued messages on another computer and shares edits, order and deletion", async () => {
  const f = fixture();
  const a = f.client("remote:a");
  const b = f.client("remote:b");
  await a.initialize();
  await b.initialize();
  a.update((queue) => enqueueRemoteMessage(queue, message("a")));
  a.update((queue) => enqueueRemoteMessage(queue, message("b")));
  await a.sync();
  await b.sync();
  expect(b.snapshot().queue.messages.map((row) => row.id)).toEqual(["a", "b"]);
  expect(a.canDrain()).toBe(true);
  expect(b.canDrain()).toBe(false);
  b.update((queue) => editRemoteMessage(queue, "a", "edited on pc2", []));
  b.update((queue) => reorderRemoteMessages(queue, ["b", "a"]));
  await b.sync();
  await a.sync();
  expect(a.snapshot().queue.messages.map((row) => row.text)).toEqual(["b", "edited on pc2"]);
  b.update((queue) => removeRemoteMessage(queue, "b"));
  await b.sync();
  await a.sync();
  expect(a.snapshot().queue.messages).toEqual([message("a", "edited on pc2")]);
});

it("keeps interactive retry behind an in-flight queue mutation", async () => {
  let queue: SharedQueue = { messages: [], revision: 0 };
  let release!: () => void;
  let changes = 0;
  let reads = 0;
  const request: QueueTransport = async (method, params) => {
    if (method.endsWith(".change")) {
      changes++;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      queue = {
        ...mergeQueueChange(queue, {
          before: params.before as SharedQueue,
          after: params.after as SharedQueue,
        }),
        consumer: String(params.clientId),
        revision: queue.revision + 1,
      };
    } else if (method.endsWith(".get")) reads++;
    return structuredClone(queue) as never;
  };
  const client = new SharedQueueClient(
    "machine",
    "host",
    "mutation-chat",
    "desktop:mutation",
    request,
  );
  await client.initialize();
  client.update((value) => enqueueRemoteMessage(value, message("a")));
  for (let i = 0; i < 20; i++) await Promise.resolve();
  expect(release).toBeTypeOf("function");
  const previousReads = reads;
  let retried = false;
  const interactive = client.retry().then(() => {
    retried = true;
  });
  for (let i = 0; i < 20; i++) await Promise.resolve();
  expect(retried).toBe(false);
  expect(reads).toBe(previousReads);
  expect(changes).toBe(1);
  release();
  await interactive;
  expect(client.snapshot().queue.messages).toEqual([message("a")]);
  expect(changes).toBe(1);
  expect(client.canDrain()).toBe(true);
});

it("retains offline changes across a remount and applies them after reconnect", async () => {
  const f = fixture();
  const a = f.client("remote:a");
  await a.initialize();
  f.offline(true);
  a.update((queue) => enqueueRemoteMessage(queue, message("offline")));
  await expect(a.sync()).rejects.toThrow("offline");
  expect(a.canDrain()).toBe(false);
  const restored = f.client("remote:new");
  f.offline(false);
  await restored.initialize();
  expect(f.queue().messages).toEqual([message("offline")]);
  expect(restored.canDrain()).toBe(true);
});

it("preserves a conflicting edit as a paused copy when the user retries", async () => {
  const f = fixture();
  const a = f.client("remote:a");
  const b = f.client("remote:b");
  await a.initialize({ messages: [message("a")], status: "active" });
  await b.initialize();
  a.update((queue) => editRemoteMessage(queue, "a", "first", []));
  await a.sync();
  b.update((queue) => editRemoteMessage(queue, "a", "second", []));
  await expect(b.sync()).rejects.toThrow(/another computer/);
  expect(b.snapshot().queue.messages[0].text).toBe("second");
  await b.retry();
  expect(f.queue().messages.map((row) => row.text)).toEqual(["first", "second"]);
  expect(f.queue().status).toBe("paused");
});

it("does not import stale backups into an already consumed host queue", async () => {
  const f = fixture();
  f.replace({ messages: [], revision: 12 });
  const a = f.client("remote:a");
  await a.initialize({ messages: [message("stale")], status: "restored" });
  expect(a.snapshot().queue.messages).toEqual([]);
});

it("restores unpublished local rows from the durable baseline without resurrecting a consumed row", async () => {
  const f = fixture();
  const a = f.client("desktop:a");
  await a.initialize({ messages: [message("consumed")], status: "active" });
  f.replace({ ...f.queue(), messages: [], status: undefined, revision: f.queue().revision + 1 });
  // The app restarted: the window keeps its identity, and with it its saved queue.
  const restored = f.client("desktop:a");
  await restored.initialize({
    messages: [message("consumed"), message("offline-new")],
    status: "restored",
  });
  expect(f.queue().messages).toEqual([message("offline-new")]);
  expect(f.queue().status).toBe("restored");
});

it("keeps host and session identities separate in its durable outbox", async () => {
  const f = fixture();
  const a = f.client("remote:a", "chat", "one");
  await a.initialize();
  f.offline(true);
  a.update((queue) => enqueueRemoteMessage(queue, message("one")));
  await expect(a.sync()).rejects.toThrow();
  const other = f.client("remote:b", "chat", "two");
  f.offline(false);
  await other.initialize();
  expect(other.snapshot().queue.messages).toEqual([]);
});

it("recovers an acknowledged desktop send after a lost finish response", async () => {
  const f = fixture();
  const a = f.client("desktop:a");
  await a.initialize({ messages: [message("a")], status: "active" });
  const token = await a.claim("a", false);
  f.offline(true);
  await expect(a.finish(token!, true)).rejects.toThrow();
  // The app restarted: the window keeps its identity, and with it its saved queue.
  const restored = f.client("desktop:a");
  f.offline(false);
  await restored.initialize();
  expect(restored.snapshot().queue.messages).toEqual([]);
});

it("atomically claims host-owned queue views on every reply and releases only after durable consume", async () => {
  recordRemoteCapabilities("managed-view-host", [ATTACHMENT_OWNERSHIP_CAPABILITY]);
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  let queue: SharedQueue = {
    revision: 1,
    consumer: "remote:managed-view",
    messages: [
      {
        id: "row",
        text: "queued",
        attachments: [
          {
            id: "host-file",
            name: "a.txt",
            kind: "file",
            mimeType: "text/plain",
            size: 1,
            hostEnvironmentId: "managed-view-host",
          },
        ],
      },
    ],
  };
  const request: QueueTransport = async (method, params) => {
    calls.push({ method, params });
    if (method === "attachments.claims") return { claims: [] } as never;
    if (method === "sessions.queue.claim")
      queue = { ...queue, claim: { id: "row", clientId: "remote:managed-view", token: "held" } };
    if (method === "sessions.queue.finish") queue = { ...queue, claim: undefined, messages: [] };
    return structuredClone(queue) as never;
  };
  const client = new SharedQueueClient(
    "managed-view-machine",
    "managed-view-host",
    "managed-view-session",
    "remote:managed-view",
    request,
    vi.fn(async (_machine, files) => files),
  );
  await client.initialize();
  const snapshot = client.snapshot();
  expect(snapshot.queue.messages[0].attachments[0].id).toBe("host-file");
  expect(calls[0]).toMatchObject({
    method: "sessions.queue.get",
    params: { ownerId: expect.any(String), claimId: expect.any(String) },
  });
  const token = await client.claim("row", false);
  expect(token).toBe("held");
  expect(calls.some((call) => call.method === "attachments.release")).toBe(false);
  await client.finish(token!, true);
  await vi.waitFor(() =>
    expect(calls.some((call) => call.method === "attachments.release")).toBe(true),
  );
  for (const call of calls.filter((call) => call.method.startsWith("sessions.queue.")))
    expect(call.params).toMatchObject({ ownerId: expect.any(String), claimId: expect.any(String) });
});

it("opens a queue without scanning global drafts, queues or outbox when no owner needs recovery", async () => {
  const environment = "clean-queue-host";
  recordRemoteCapabilities(environment, [ATTACHMENT_OWNERSHIP_CAPABILITY]);
  const { durableRemoteAttachmentIds } = await import("./remoteOutbox");
  vi.mocked(durableRemoteAttachmentIds).mockClear();
  inventory.read.mockClear();
  const calls: string[] = [];
  const request: QueueTransport = async (method) => {
    calls.push(method);
    return (
      method === "attachments.claims" ? { claims: [] } : { messages: [], revision: 0 }
    ) as never;
  };
  const client = new SharedQueueClient("m", environment, "clean-session", "desktop:main", request);
  await client.initialize();
  await vi.waitFor(() => expect(calls).toContain("attachments.claims"));
  expect(inventory.read).not.toHaveBeenCalled();
  expect(durableRemoteAttachmentIds).not.toHaveBeenCalled();
});

it("rechecks previously adopted global drafts when reopening with no closed window", async () => {
  const environment = "adopted-queue-host";
  recordRemoteCapabilities(environment, [ATTACHMENT_OWNERSHIP_CAPABILITY]);
  const calls: string[] = [];
  const request: QueueTransport = async (method) => {
    calls.push(method);
    return (
      method === "attachments.claims" ? { claims: [] } : { messages: [], revision: 0 }
    ) as never;
  };
  const owner = attachmentOwnerId("desktop-queue", "reopen");
  await attachmentOwnershipScope("m", environment, owner, request).acquire("recovered:draft", [
    "held",
  ]);
  inventory.draftIds = ["held"];
  inventory.read.mockClear();
  try {
    const client = new SharedQueueClient("m", environment, "reopen", "desktop:main", request);
    await client.initialize();
    await vi.waitFor(() => expect(calls).toContain("attachments.claims"));
    expect(inventory.read).toHaveBeenCalledWith("composerDrafts.list");
    expect(calls).not.toContain("attachments.release");
    inventory.draftIds = [];
    await client.sync();
    await vi.waitFor(() => expect(calls).toContain("attachments.release"));
  } finally {
    inventory.draftIds = [];
  }
});

it("hands closed-window queue claims to durable global drafts and retires them after that draft clears", async () => {
  recordRemoteCapabilities("closed-queue-host", [ATTACHMENT_OWNERSHIP_CAPABILITY]);
  inventory.draftIds = ["exported-file"];
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const request: QueueTransport = async (method, params) => {
    calls.push({ method, params });
    return (
      method === "attachments.claims" ? { claims: [] } : { messages: [], revision: 0 }
    ) as never;
  };
  const oldOwner = JSON.stringify(["desktop-queue", "closed-queue-session", "closed-window"]);
  await attachmentOwnershipScope(
    "closed-queue-machine",
    "closed-queue-host",
    oldOwner,
    request,
  ).acquire("cache", ["exported-file"]);
  const client = new SharedQueueClient(
    "closed-queue-machine",
    "closed-queue-host",
    "closed-queue-session",
    "remote:closed",
    request,
    vi.fn(async (_machine, files) => files),
  );
  try {
    await client.initialize();
    await vi.waitFor(() =>
      expect(
        calls.some(
          (call) => call.method === "attachments.release" && call.params.ownerId === oldOwner,
        ),
      ).toBe(true),
    );
    const newClaim = calls.find(
      (call) => call.method === "attachments.claim" && call.params.ownerId !== oldOwner,
    );
    expect(newClaim?.params.ids).toEqual(["exported-file"]);
    expect(
      calls.some(
        (call) =>
          call.method === "attachments.release" && call.params.ownerId === newClaim?.params.ownerId,
      ),
    ).toBe(false);
    inventory.draftIds = [];
    await client.sync();
    await vi.waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === "attachments.release" &&
            call.params.ownerId === newClaim?.params.ownerId,
        ),
      ).toBe(true),
    );
  } finally {
  }
});

it("adopts only the global references a retired closed-window owner actually held", async () => {
  recordRemoteCapabilities("narrow-queue-host", [ATTACHMENT_OWNERSHIP_CAPABILITY]);
  inventory.draftIds = ["held-file", "host-only-file", "other-draft-file"];
  const oldOwner = JSON.stringify(["desktop-queue", "narrow-queue-session", "closed-window"]);
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const request: QueueTransport = async (method, params) => {
    calls.push({ method, params });
    // The Host also holds a claim the closed window's ledger never recorded.
    if (method === "attachments.claims")
      return {
        claims: params.ownerId === oldOwner ? [{ id: "host-only-file", claimId: "lost-save" }] : [],
      } as never;
    return { messages: [], revision: 0 } as never;
  };
  await attachmentOwnershipScope(
    "narrow-queue-machine",
    "narrow-queue-host",
    oldOwner,
    request,
  ).acquire("cache", ["held-file"]);
  const client = new SharedQueueClient(
    "narrow-queue-machine",
    "narrow-queue-host",
    "narrow-queue-session",
    "remote:narrow",
    request,
    vi.fn(async (_machine, files) => files),
  );
  try {
    await client.initialize();
    await vi.waitFor(() =>
      expect(
        calls.some(
          (call) => call.method === "attachments.release" && call.params.ownerId === oldOwner,
        ),
      ).toBe(true),
    );
    const claimed = calls
      .filter((call) => call.method === "attachments.claim" && call.params.ownerId !== oldOwner)
      .flatMap((call) => call.params.ids as string[]);
    expect(new Set(claimed)).toEqual(new Set(["held-file", "host-only-file"]));
    // A later refresh never widens the adopted set to newer global drafts.
    inventory.draftIds = ["held-file", "host-only-file", "other-draft-file", "new-draft-file"];
    await client.sync();
    await client.sync();
    const after = calls
      .filter((call) => call.method === "attachments.claim" && call.params.ownerId !== oldOwner)
      .flatMap((call) => call.params.ids as string[]);
    expect(after).not.toContain("other-draft-file");
    expect(after).not.toContain("new-draft-file");
  } finally {
  }
});

it("claims again against the new revision when another computer changed the queue first", async () => {
  const clientId = "desktop:racing";
  let queue: SharedQueue = {
    messages: [message("a")],
    revision: 1,
    consumer: clientId,
    status: "active",
  };
  let claims = 0;
  const request: QueueTransport = async (method, params) => {
    if (method.endsWith(".claim")) {
      claims++;
      // The other computer appends after the desktop read and before its claim lands.
      if (claims === 1) queue = { ...queue, revision: 2, messages: [message("a"), message("b")] };
      if (params.revision !== queue.revision)
        throw new Error("The shared queue changed. Refresh it before sending.");
      queue = {
        ...queue,
        revision: queue.revision + 1,
        claim: { id: String(params.id), clientId, token: "token" },
      };
    }
    return structuredClone(queue) as never;
  };
  const client = new SharedQueueClient("machine", "host", "racing-chat", clientId, request);
  await client.initialize();
  expect(await client.claim("a", false)).toBe("token");
  expect(claims).toBe(2);
});

it("stops retrying a claim that keeps being refused and reports the refusal", async () => {
  const clientId = "desktop:racing";
  let queue: SharedQueue = {
    messages: [message("a")],
    revision: 1,
    consumer: clientId,
    status: "active",
  };
  let claims = 0;
  const request: QueueTransport = async (method) => {
    if (method.endsWith(".claim")) {
      claims++;
      queue = { ...queue, revision: queue.revision + 1 };
      throw new Error("The shared queue changed. Refresh it before sending.");
    }
    return structuredClone(queue) as never;
  };
  const client = new SharedQueueClient("machine", "host", "racing-chat", clientId, request);
  await client.initialize();
  await expect(client.claim("a", false)).rejects.toThrow(/shared queue changed/);
  expect(claims).toBeLessThan(10);
});

it("reports an unconfirmed send from its journal, but not while no send was started", async () => {
  const f = fixture();
  const a = f.client("desktop:a");
  await a.initialize({ messages: [message("a")], status: "active" });
  expect(await a.unconfirmed()).toBe(false);
  expect(await a.claim("a", false)).toBe("token");
  expect(await a.unconfirmed()).toBe(true);
  expect(a.snapshot().recovery).toBe("a");
  await a.resolveRecovery(true);
  expect(await a.unconfirmed()).toBe(false);
  expect(f.queue().messages).toEqual([]);
});

/** The host's durable queue behind its real RPC surface, with a clock the test moves. */
function leasedHost() {
  const clock = { at: 5_000_000 };
  const queues = new SessionQueues(database(), () => clock.at);
  const request: QueueTransport = async (method, params) => {
    const action = method.split(".").pop() as "get" | "change" | "claim" | "finish" | "lease";
    vi.setSystemTime(clock.at);
    return structuredClone(
      await queues.serve(
        action,
        String(params.sessionId),
        String(params.clientId),
        params,
        action === "change" ? { before: params.before, after: params.after } : undefined,
      ),
    ) as never;
  };
  const client = (id: string) =>
    new SharedQueueClient("machine", "host", "chat", id, request, async (_m, files) => files);
  return { clock, queues, client };
}
const waitingRow = (id: string) => ({ id, text: id, attachments: [] });

describe("acknowledgement replay", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(5_000_000);
  });
  afterEach(() => vi.useRealTimers());

  /** A host whose reply to `finish` can be lost after it applied the change. */
  function lossyHost() {
    const host = leasedHost();
    let lose = false;
    const request: QueueTransport = async (method, params) => {
      const action = method.split(".").pop() as "get" | "change" | "claim" | "finish" | "lease";
      const reply = structuredClone(
        await host.queues.serve(
          action,
          String(params.sessionId),
          String(params.clientId),
          params,
          action === "change" ? { before: params.before, after: params.after } : undefined,
        ),
      );
      if (lose && action === "finish") throw new Error("reply lost");
      return reply as never;
    };
    return {
      ...host,
      loseNextFinish: () => {
        lose = true;
      },
      reachable: () => {
        lose = false;
      },
      client: (id: string) =>
        new SharedQueueClient("machine", "host", "chat", id, request, async (_m, files) => files),
    };
  }
  const sendKey = (id: string) => `${JSON.stringify(["host", "chat", id])}:send`;
  const twoRows = (queue: { messages: unknown[] }) => ({
    ...queue,
    messages: [waitingRow("a"), waitingRow("b")],
    status: "active" as const,
  });

  it("does not pause the queue when a delivered send is replayed after its reply was lost", async () => {
    const host = lossyHost();
    const first = host.client("desktop:win");
    await first.initialize();
    first.update(twoRows);
    await first.sync();
    const token = await first.claim("a", false);
    host.loseNextFinish();
    await expect(first.finish(token!, true)).rejects.toThrow("reply lost");
    host.reachable();
    // The app restarted before it learned the host had applied the change.
    const restarted = host.client("desktop:win");
    await restarted.initialize();
    expect(restarted.snapshot().error).toBeUndefined();
    expect(restarted.snapshot().recovery).toBeUndefined();
    expect((await host.queues.get("chat")).messages.map((row) => row.id)).toEqual(["b"]);
    expect((await host.queues.get("chat")).status).toBe("active");
    expect(restarted.canDrain()).toBe(true);
  });

  it("still holds the queue when a refused send is replayed", async () => {
    const host = lossyHost();
    const first = host.client("desktop:win");
    await first.initialize();
    first.update(twoRows);
    await first.sync();
    const token = await first.claim("a", false);
    host.loseNextFinish();
    await expect(first.finish(token!, false)).rejects.toThrow("reply lost");
    host.reachable();
    const restarted = host.client("desktop:win");
    await restarted.initialize();
    await restarted.sync();
    expect((await host.queues.get("chat")).messages.map((row) => row.id)).toEqual(["a", "b"]);
    expect((await host.queues.get("chat")).status).toBe("paused");
  });

  it("does not pause the queue when a wait for the host is replayed", async () => {
    const host = lossyHost();
    const first = host.client("desktop:win");
    await first.initialize();
    first.update(twoRows);
    await first.sync();
    const token = await first.claim("a", false);
    host.loseNextFinish();
    // Not accepted, but not a refusal either: the host was busy with its own turn.
    await expect(first.finish(token!, false, false)).rejects.toThrow("reply lost");
    host.reachable();
    const restarted = host.client("desktop:win");
    await restarted.initialize();
    expect((await host.queues.get("chat")).status).toBe("active");
  });

  it("settles a replay against a host that moved on, instead of failing every later read", async () => {
    const host = lossyHost();
    const first = host.client("desktop:win");
    await first.initialize();
    first.update(twoRows);
    await first.sync();
    const token = await first.claim("a", false);
    host.loseNextFinish();
    await expect(first.finish(token!, true)).rejects.toThrow("reply lost");
    host.reachable();
    // Meanwhile another send went through, so the host's record of this token is gone.
    const current = await host.queues.get("chat");
    const next = await host.queues.claim("chat", "b", "desktop:win", current.revision, false, {
      epoch: current.drain!.epoch,
    });
    await host.queues.finish("chat", next.claim!.token, true);
    const restarted = host.client("desktop:win");
    await restarted.initialize();
    expect(restarted.snapshot().error).toBeUndefined();
    expect(restarted.snapshot().recovery).toBeUndefined();
    expect(await durable.store.read(sendKey("desktop:win"))).toBeUndefined();
  });

  it("makes the send journal durable before the claim request reaches the host", async () => {
    const host = lossyHost();
    const client = host.client("desktop:win");
    await client.initialize();
    client.update(twoRows);
    await client.sync();
    const order: string[] = [];
    const write = durable.store.write.bind(durable.store);
    vi.spyOn(durable.store, "write").mockImplementation(async (key, value, version) => {
      const next = await write(key, value, version);
      if (key === sendKey("desktop:win")) order.push("journal");
      return next;
    });
    const serve = host.queues.serve.bind(host.queues);
    vi.spyOn(host.queues, "serve").mockImplementation((...args: Parameters<typeof serve>) => {
      if (args[0] === "claim") order.push("claim");
      return serve(...args);
    });
    await client.claim("a", false);
    expect(order.slice(0, 2)).toEqual(["journal", "claim"]);
  });

  it("retries a journal delete that failed on the next sync", async () => {
    const host = lossyHost();
    const client = host.client("desktop:win");
    await client.initialize();
    client.update(twoRows);
    await client.sync();
    const token = await client.claim("a", false);
    const real = durable.store.write.bind(durable.store);
    let failed = false;
    vi.spyOn(durable.store, "write").mockImplementation(async (key, value, version) => {
      if (key === sendKey("desktop:win") && value === null && !failed) {
        failed = true;
        throw new Error("disk busy");
      }
      return real(key, value, version);
    });
    await client.finish(token!, true);
    expect(failed).toBe(true);
    expect(await durable.store.read(sendKey("desktop:win"))).toBeDefined();
    await client.sync(true);
    expect(await durable.store.read(sendKey("desktop:win"))).toBeUndefined();
  });

  it("keeps a known verdict when its journal write fails, instead of reporting an unknown delivery", async () => {
    const host = lossyHost();
    const client = host.client("desktop:win");
    await client.initialize();
    client.update(twoRows);
    await client.sync();
    const token = await client.claim("a", false);
    const real = durable.store.write.bind(durable.store);
    let failed = false;
    vi.spyOn(durable.store, "write").mockImplementation(async (key, value, version) => {
      if (
        key === sendKey("desktop:win") &&
        (value as { accepted?: boolean } | null)?.accepted === true &&
        !failed
      ) {
        failed = true;
        throw new Error("disk busy");
      }
      return real(key, value, version);
    });
    await expect(client.finish(token!, true)).rejects.toThrow("disk busy");
    await client.sync(true);
    expect(client.snapshot().recovery).toBeUndefined();
    expect(client.snapshot().error).toBeUndefined();
    expect((await host.queues.get("chat")).messages.map((row) => row.id)).toEqual(["b"]);
  });

  it("does not keep a pre-claim journal in memory when its write fails", async () => {
    const host = lossyHost();
    const client = host.client("desktop:win");
    await client.initialize();
    client.update(twoRows);
    await client.sync();
    const real = durable.store.write.bind(durable.store);
    let failed = false;
    vi.spyOn(durable.store, "write").mockImplementation(async (key, value, version) => {
      if (key === sendKey("desktop:win") && !failed) {
        failed = true;
        throw new Error("disk busy");
      }
      return real(key, value, version);
    });
    await expect(client.claim("a", false)).rejects.toThrow("disk busy");
    expect((await host.queues.get("chat")).claim).toBeUndefined();
    await client.sync(true);
    expect(client.snapshot().recovery).toBeUndefined();
  });

  it("takes the queue over from a live holder on request, without changing it", async () => {
    const host = lossyHost();
    const first = host.client("desktop:one");
    await first.initialize();
    first.update((queue) => ({ ...queue, messages: [waitingRow("a")], status: "active" }));
    await first.sync();
    const second = host.client("desktop:two");
    await second.initialize();
    expect(second.heldByOther()).toBe(true);
    await second.takeOver();
    expect(second.canDrain()).toBe(true);
    expect(second.heldByOther()).toBe(false);
    expect(await host.queues.get("chat")).toMatchObject({
      messages: [waitingRow("a")],
      status: "active",
      drain: { holder: "desktop:two", epoch: 2 },
    });
  });
});

describe("drain lease", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(5_000_000);
  });
  afterEach(() => vi.useRealTimers());

  it("lets a desktop that sees waiting work take the lease, and never a remote computer", async () => {
    const host = leasedHost();
    const mac = host.client("remote:mac");
    await mac.initialize();
    mac.update((queue) => enqueueRemoteMessage(queue, waitingRow("m1")));
    await mac.sync();
    expect((await host.queues.get("chat")).drain).toBeUndefined();
    expect(mac.canDrain()).toBe(false);
    expect(mac.hostDrains()).toBe(true);
    const desktop = host.client("desktop:win");
    await desktop.initialize();
    expect(desktop.canDrain()).toBe(true);
    expect((await host.queues.get("chat")).drain).toMatchObject({
      holder: "desktop:win",
      epoch: 1,
    });
    expect(desktop.heldLease()).toEqual({ sessionId: "chat", epoch: 1 });
    expect(desktop.dispatch("m1")).toMatchObject({ leaseAware: true, epoch: 1 });
    // The Mac sees who holds it, and may still send a row it picked itself.
    await mac.sync();
    expect(mac.heldByOther()).toBe(true);
    expect(mac.canSendSelected()).toBe(false);
  });

  it("leaves a live lease to its holder, and takes the queue over only when asked to", async () => {
    const host = leasedHost();
    const first = host.client("desktop:one");
    await first.initialize();
    first.update((queue) => enqueueRemoteMessage(queue, waitingRow("a")));
    await first.sync();
    const second = host.client("desktop:two");
    await second.initialize();
    expect(second.canDrain()).toBe(false);
    expect(second.heldByOther()).toBe(true);
    // Resume: an explicit takeover.
    second.update((queue) => ({ ...queue, status: "active" }), true);
    await second.sync();
    expect(second.canDrain()).toBe(true);
    expect((await host.queues.get("chat")).drain).toMatchObject({
      holder: "desktop:two",
      epoch: 2,
    });
    // The first window finds it has lost the queue.
    await first.sync();
    expect(first.canDrain()).toBe(false);
    await expect(first.claim("a", false)).resolves.toBeUndefined();
  });

  it("stops draining the moment the heartbeat says the lease is gone, and when the lease ran out unrenewed", async () => {
    const host = leasedHost();
    const desktop = host.client("desktop:win");
    await desktop.initialize();
    desktop.update((queue) => enqueueRemoteMessage(queue, waitingRow("a")));
    await desktop.sync();
    expect(desktop.canDrain()).toBe(true);
    desktop.noteLease({ holder: "desktop:win", epoch: 1, expiresAt: Date.now() + 60_000 });
    vi.advanceTimersByTime(30_000);
    expect(desktop.canDrain()).toBe(true); // renewed by the heartbeat
    desktop.noteLease(null);
    expect(desktop.canDrain()).toBe(false);
    expect(desktop.heldLease()).toBeUndefined();
    // The next look takes it back under a new epoch.
    host.clock.at += QUEUE_LEASE_TTL_MS + 1_000;
    await desktop.sync();
    expect(desktop.canDrain()).toBe(true);
    expect((await host.queues.get("chat")).drain?.epoch).toBe(2);
    // Without renewals the client itself stops trusting its lease at expiry.
    vi.advanceTimersByTime(QUEUE_LEASE_TTL_MS + 5_000);
    expect(desktop.canDrain()).toBe(false);
  });

  it("keeps the lease of a hidden window that beats only about once a minute", async () => {
    const host = leasedHost();
    const desktop = host.client("desktop:win");
    await desktop.initialize();
    desktop.update((queue) => enqueueRemoteMessage(queue, waitingRow("a")));
    await desktop.sync();
    const lease = (await host.queues.get("chat")).drain!;
    // Three throttled beats in a row, each a minute after the last.
    for (let beat = 0; beat < 3; beat++) {
      host.clock.at += 60_000;
      expect(host.queues.live(await host.queues.get("chat"))).toBe(true);
      expect(await host.queues.renew("chat", "desktop:win", lease.epoch)).not.toBeNull();
    }
    expect((await host.queues.get("chat")).drain?.epoch).toBe(lease.epoch);
  });

  it("tracks and renews an active non-holder edit and releases it when the editor closes", async () => {
    const host = leasedHost();
    const holder = host.client("desktop:holder");
    await holder.initialize();
    holder.update((queue) => enqueueRemoteMessage(queue, waitingRow("a")));
    await holder.sync();
    expect(holder.canDrain()).toBe(true);
    expect(holder.editRenewAt()).toBeUndefined();

    const editor = host.client("desktop:editor");
    await editor.initialize();
    expect(editor.heldLease()).toBeUndefined();
    editor.update((queue) => ({ ...queue, editingId: "a" }));
    await editor.sync();
    expect(editor.editRenewAt()).toBeDefined();
    expect(holder.editRenewAt()).toBeUndefined();

    // Editor sync halfway through renews its edit while holder's lease keeps running.
    host.clock.at += QUEUE_LEASE_TTL_MS / 2;
    vi.advanceTimersByTime(QUEUE_LEASE_TTL_MS / 2);
    expect(await host.queues.renew("chat", "desktop:holder", 1)).not.toBeNull();
    await editor.sync();
    host.clock.at += QUEUE_LEASE_TTL_MS / 2 + 1_000;
    vi.advanceTimersByTime(QUEUE_LEASE_TTL_MS / 2 + 1_000);
    expect(await host.queues.renew("chat", "desktop:holder", 1)).not.toBeNull();
    expect((await host.queues.reapStale("chat")).editingId).toBe("a");

    // Closing the non-holder editor window releases its edit without dropping holder's drain lease.
    await editor.releaseLease();
    const afterRelease = await host.queues.get("chat");
    expect(afterRelease.editingId).toBeUndefined();
    expect(afterRelease.drain?.holder).toBe("desktop:holder");
    expect(editor.editRenewAt()).toBeUndefined();
  });

  it("lets the queue move on when a restarted window with the same id syncs without opening an editor", async () => {
    const host = leasedHost();
    const crashed = host.client("desktop:win");
    await crashed.initialize();
    crashed.update((queue) => enqueueRemoteMessage(queue, waitingRow("a")));
    await crashed.sync();
    crashed.beginLocalEdit("a");
    await crashed.sync();
    expect((await host.queues.get("chat")).editingId).toBe("a");
    const epoch = (await host.queues.get("chat")).drain!.epoch;

    // App crashes and reopens within 90 s with the exact same persistent desktop clientId, no editor open.
    const reopened = host.client("desktop:win");
    await reopened.initialize();
    expect(reopened.editRenewAt()).toBeUndefined();
    for (let beat = 0; beat < 4; beat++) {
      host.clock.at += QUEUE_LEASE_TTL_MS / 2;
      vi.advanceTimersByTime(QUEUE_LEASE_TTL_MS / 2);
      expect(await host.queues.renew("chat", "desktop:win", epoch)).not.toBeNull();
      await reopened.sync();
    }
    const reaped = await host.queues.reapStale("chat");
    expect(reaped.editingId).toBeUndefined();
    await reopened.sync();
    expect(reopened.snapshot().queue.editingId).toBeUndefined();
    const token = await reopened.claim("a", false);
    expect(token).toBeTruthy();
  });

  it("keeps editor B's draft alive when editor A disappears on the same row", async () => {
    const host = leasedHost();
    const editorA = host.client("desktop:a");
    await editorA.initialize();
    editorA.update((queue) => enqueueRemoteMessage(queue, waitingRow("a")));
    await editorA.sync();
    editorA.beginLocalEdit("a");
    await editorA.sync();

    // Window B reads the queue (already seeing A's editingId), then opens an editor on the same row.
    const editorB = host.client("desktop:b");
    await editorB.initialize();
    expect(editorB.snapshot().queue.editingId).toBe("a");
    editorB.beginLocalEdit("a");
    await editorB.sync();
    expect(editorB.editRenewAt()).toBeDefined();

    // Window A disappears without saving or releasing. Window B keeps syncing across several TTLs.
    for (let beat = 0; beat < 4; beat++) {
      host.clock.at += QUEUE_LEASE_TTL_MS / 2;
      vi.advanceTimersByTime(QUEUE_LEASE_TTL_MS / 2);
      await editorB.sync();
      expect((await host.queues.reapStale("chat")).editingId).toBe("a");
      expect(editorB.snapshot().queue.editingId).toBe("a");
      expect(editorB.snapshot().queue.messages.map((row) => row.id)).toEqual(["a"]);
    }
    // B saves its edited text cleanly and ends edit mode.
    editorB.endLocalEdit("a");
    editorB.update((queue) => ({
      ...queue,
      messages: queue.messages.map((row) =>
        row.id === "a" ? { ...row, text: "Saved by B" } : row,
      ),
      editingId: undefined,
    }));
    await editorB.sync();
    const finalQueue = await host.queues.get("chat");
    expect(finalQueue.editingId).toBeUndefined();
    expect(finalQueue.messages[0].text).toBe("Saved by B");
  });

  it("retries without editToken on change, get and release when an older Host reports params: unrecognized editToken", async () => {
    const oldSchemaError = (method: string) =>
      new Error(`Invalid Host RPC request: ${method} (params: unrecognized editToken)`);
    const makeClientAgainstOld = (
      host: ReturnType<typeof leasedHost>,
      rejectActions: Set<string>,
      seen: { method: string; hasToken: boolean }[],
    ) => {
      const base = host.client("desktop:win");
      const raw = (base as unknown as { request: QueueTransport }).request;
      const wrapped: QueueTransport = async (method, params) => {
        const hasToken = "editToken" in params;
        seen.push({ method, hasToken });
        const action = method.replace(/^sessions\.queue\./, "");
        if (hasToken && rejectActions.has(action)) throw oldSchemaError(method);
        return raw(method, params);
      };
      return new SharedQueueClient(
        "machine",
        "host",
        "chat",
        "desktop:win",
        wrapped,
        async (_machineId, files) => files,
      );
    };

    // 1. Old schema rejects editToken on change (and all subsequent calls skip editToken).
    {
      const host = leasedHost();
      const seed = host.client("desktop:seed");
      await seed.initialize();
      seed.update((queue) => enqueueRemoteMessage(queue, waitingRow("a")));
      await seed.sync();

      const seen: { method: string; hasToken: boolean }[] = [];
      const client = makeClientAgainstOld(host, new Set(["change", "get", "release"]), seen);
      await client.initialize();
      client.beginLocalEdit("a");
      await client.sync();
      expect((await host.queues.get("chat")).editingId).toBe("a");
      expect(seen.filter((call) => call.method === "sessions.queue.change")).toEqual([
        { method: "sessions.queue.change", hasToken: true },
        { method: "sessions.queue.change", hasToken: false },
      ]);
      // Subsequent get and release remember editToken is unsupported and omit it.
      await client.sync();
      await client.releaseLease();
      expect((await host.queues.get("chat")).editingId).toBeUndefined();
    }

    // 2. Old schema rejects editToken specifically on get.
    {
      const host = leasedHost();
      const seed = host.client("desktop:seed");
      await seed.initialize();
      seed.update((queue) => enqueueRemoteMessage(queue, waitingRow("a")));
      await seed.sync();

      const seen: { method: string; hasToken: boolean }[] = [];
      const client = makeClientAgainstOld(host, new Set(["get"]), seen);
      await client.initialize();
      client.beginLocalEdit("a");
      await client.sync();
      expect((await host.queues.get("chat")).editingId).toBe("a");
      const getsAfterChange = seen.filter(
        (call, index) => call.method === "sessions.queue.get" && index > 0,
      );
      expect(getsAfterChange).toEqual([
        { method: "sessions.queue.get", hasToken: true },
        { method: "sessions.queue.get", hasToken: false },
      ]);
    }

    // 3. Old schema rejects editToken specifically on release.
    {
      const host = leasedHost();
      const seed = host.client("desktop:seed");
      await seed.initialize();
      seed.update((queue) => enqueueRemoteMessage(queue, waitingRow("a")));
      await seed.sync();

      const seen: { method: string; hasToken: boolean }[] = [];
      const client = makeClientAgainstOld(host, new Set(["release"]), seen);
      await client.initialize();
      client.beginLocalEdit("a");
      await client.sync();
      await client.releaseLease();
      expect(seen.filter((call) => call.method === "sessions.queue.release")).toEqual([
        { method: "sessions.queue.release", hasToken: true },
        { method: "sessions.queue.release", hasToken: false },
      ]);
      expect(client.editRenewAt()).toBeUndefined();
    }
  });

  it("preserves a local edit token opened while a GET is pending so renewals match past 90 seconds", async () => {
    const host = leasedHost();
    const seed = host.client("desktop:holder");
    await seed.initialize();
    seed.update((queue) => enqueueRemoteMessage(queue, waitingRow("a")));
    await seed.sync();

    const base = host.client("desktop:editor");
    const raw = (base as unknown as { request: QueueTransport }).request;
    let holdNextGet = false;
    let releaseGet!: () => void;
    let getHeld!: () => void;
    const heldReady = new Promise<void>((resolve) => {
      getHeld = resolve;
    });
    const sentTokens: { method: string; token?: string }[] = [];
    const wrapped: QueueTransport = async <T>(method: string, params: Record<string, unknown>) => {
      if (method === "sessions.queue.change" || method === "sessions.queue.get") {
        sentTokens.push({ method, token: params.editToken as string | undefined });
      }
      if (method === "sessions.queue.get" && holdNextGet) {
        holdNextGet = false;
        const result = await raw<T>(method, params);
        getHeld();
        await new Promise<void>((resolve) => {
          releaseGet = resolve;
        });
        return result;
      }
      return raw<T>(method, params);
    };
    const editor = new SharedQueueClient(
      "machine",
      "host",
      "chat",
      "desktop:editor",
      wrapped,
      async (_machineId, files) => files,
    );
    await editor.initialize();

    // Start a GET, open a local edit while that GET is still pending, then let the stale GET answer arrive.
    holdNextGet = true;
    const syncing = editor.sync();
    await heldReady;
    editor.beginLocalEdit("a");
    releaseGet();
    await syncing;

    const changeToken = sentTokens.find((entry) => entry.method === "sessions.queue.change")?.token;
    expect(changeToken).toBeTruthy();

    // Advance fake time well past 90 s: renewals must carry the exact registered token and keep editingId alive.
    for (let beat = 0; beat < 4; beat++) {
      host.clock.at += QUEUE_LEASE_TTL_MS / 2;
      vi.advanceTimersByTime(QUEUE_LEASE_TTL_MS / 2);
      await editor.sync();
      expect((await host.queues.reapStale("chat")).editingId).toBe("a");
    }
    const renewalGets = sentTokens.filter(
      (entry) => entry.method === "sessions.queue.get" && entry.token === changeToken,
    );
    expect(renewalGets.length).toBeGreaterThanOrEqual(4);
  });

  it("keeps and registers B's local edit token when A closes during B's pending GET", async () => {
    const host = leasedHost();
    const editorA = host.client("desktop:a");
    await editorA.initialize();
    editorA.update((queue) => enqueueRemoteMessage(queue, waitingRow("a")));
    await editorA.sync();
    editorA.beginLocalEdit("a");
    await editorA.sync();

    const base = host.client("desktop:b");
    const raw = (base as unknown as { request: QueueTransport }).request;
    let holdNextGet = false;
    let releaseGet!: () => void;
    let getStarted!: () => void;
    const getInFlight = new Promise<void>((resolve) => {
      getStarted = resolve;
    });
    const sentChanges: { editingId?: string; token?: string }[] = [];
    const wrapped: QueueTransport = async <T>(method: string, params: Record<string, unknown>) => {
      if (method === "sessions.queue.change") {
        sentChanges.push({
          editingId: (params.after as SharedQueue | undefined)?.editingId,
          token: params.editToken as string | undefined,
        });
      }
      if (method === "sessions.queue.get" && holdNextGet) {
        holdNextGet = false;
        getStarted();
        await new Promise<void>((resolve) => {
          releaseGet = resolve;
        });
        // Read the Host AFTER A closed its edit so the GET answer arrives unlocked.
        return raw<T>(method, params);
      }
      return raw<T>(method, params);
    };
    const editorB = new SharedQueueClient(
      "machine",
      "host",
      "chat",
      "desktop:b",
      wrapped,
      async (_machineId, files) => files,
    );
    // B initializes while A is editing row "a" (so B's base.editingId === "a").
    await editorB.initialize();
    expect(editorB.snapshot().queue.editingId).toBe("a");

    // Start B's GET; while it is pending, B opens row "a" locally and A closes its edit on the Host.
    holdNextGet = true;
    const syncing = editorB.sync();
    await getInFlight;
    editorB.beginLocalEdit("a");
    editorA.endLocalEdit("a");
    editorA.update((queue) => ({ ...queue, editingId: undefined }));
    await editorA.sync();
    expect((await host.queues.get("chat")).editingId).toBeUndefined();

    // Now B's GET resolves with editingId: undefined; B must keep editingId: "a" and register its token.
    releaseGet();
    await syncing;
    expect(sentChanges).toHaveLength(1);
    expect(sentChanges[0]).toMatchObject({ editingId: "a" });
    expect(sentChanges[0].token).toBeTruthy();
    expect((await host.queues.get("chat")).editingId).toBe("a");
    expect(editorB.editRenewAt()).toBeDefined();
  });

  it("returns the refusal instead of looping forever when registering a second editor fails with QUEUE_FULL", async () => {
    const host = leasedHost();
    const editorA = host.client("desktop:a");
    await editorA.initialize();
    editorA.update((queue) => enqueueRemoteMessage(queue, waitingRow("a")));
    await editorA.sync();
    editorA.beginLocalEdit("a");
    await editorA.sync();

    const base = host.client("desktop:b");
    const raw = (base as unknown as { request: QueueTransport }).request;
    let calls = 0;
    const wrapped: QueueTransport = async (method, params) => {
      calls++;
      if (calls > 10) throw new Error("Infinite retry loop detected");
      if (method === "sessions.queue.change")
        throw new Error("Host rejected request [QUEUE_FULL]: Shared queue is full.");
      return raw(method, params);
    };
    const editorB = new SharedQueueClient(
      "machine",
      "host",
      "chat",
      "desktop:b",
      wrapped,
      async (_machineId, files) => files,
    );
    await editorB.initialize();
    calls = 0;
    // Register editor B on row "a" (already edited by A): definite refusal must reject promptly with bounded calls.
    editorB.beginLocalEdit("a");
    await expect(editorB.sync()).rejects.toThrow(/Shared queue is full/);
    expect(calls).toBeLessThanOrEqual(2);
    expect(editorB.snapshot().error).toContain("Shared queue is full");
  });

  it("passes the host's extra bookkeeping along without tripping over it", async () => {
    const host = leasedHost();
    const plain = host.client("desktop:win");
    const request: QueueTransport = async (method, params) => {
      const reply = (await (plain as unknown as { request: QueueTransport }).request(
        method,
        params,
      )) as SharedQueue & Record<string, unknown>;
      return {
        ...reply,
        holdReason: "Provider crashed",
        ...(reply.claim ? { claim: { ...reply.claim, at: 1, legacy: true } } : {}),
        ...(reply.drain ? { drain: { ...reply.drain, legacy: true } } : {}),
        settled: { token: "old", clientId: "desktop:win", accepted: true, prior: "active" },
      } as never;
    };
    const client = new SharedQueueClient(
      "machine",
      "host",
      "chat",
      "desktop:win",
      request,
      async (_m, files) => files,
    );
    await client.initialize();
    client.update((queue) => ({
      ...enqueueRemoteMessage(queue, waitingRow("a")),
      status: "active",
    }));
    await client.sync();
    const token = await client.claim("a", false);
    expect(token).toBeDefined();
    await client.finish(token!, true);
    expect(client.snapshot().error).toBeUndefined();
    expect(client.snapshot().queue.messages).toEqual([]);
    expect((client.snapshot().queue as SharedQueue).holdReason).toBe("Provider crashed");
  });

  it("judges the lease by the host's clock, however far apart the two clocks are", async () => {
    const host = leasedHost();
    host.clock.at += 3_600_000; // the host runs an hour ahead of this computer
    const desktop = host.client("desktop:win");
    await desktop.initialize();
    desktop.update((queue) => enqueueRemoteMessage(queue, waitingRow("a")));
    await desktop.sync();
    expect(desktop.canDrain()).toBe(true);
  });
});

describe("durable queue record", () => {
  const recordKey = (id: string, session = "chat") => JSON.stringify(["host", session, id]);
  const saved = async (id: string) =>
    (await durable.store.read<{ base: SharedQueue; desired: SharedQueue }>(recordKey(id)))?.value;

  it("keeps non-desktop clients on their own key", async () => {
    const f = fixture();
    const client = f.client("remote:abc");
    await client.initialize();
    f.offline(true);
    client.update((queue) => enqueueRemoteMessage(queue, message("r")));
    await client.sync().catch(() => {});
    expect(await durable.store.read(recordKey("remote"))).toBeDefined();
    expect(await durable.store.read(recordKey("remote:abc"))).toBeUndefined();
  });

  it("keeps one saved queue per window and loads it only when the window initializes", async () => {
    const f = fixture();
    const first = f.client("desktop:one");
    await first.initialize();
    f.offline(true);
    first.update((queue) => enqueueRemoteMessage(queue, message("kept")));
    await first.sync().catch(() => {});
    const restarted = f.client("desktop:one");
    expect(restarted.snapshot()).toMatchObject({ loaded: false, queue: { messages: [] } });
    f.offline(false);
    await restarted.initialize();
    expect(restarted.snapshot().queue.messages.map((row) => row.id)).toEqual(["kept"]);
    // A second window does not read the first one's pending edits.
    const second = f.client("desktop:two");
    await second.initialize();
    expect(f.queue().messages.map((row) => row.id)).toEqual(["kept"]);
    expect(second.snapshot().queue.messages.map((row) => row.id)).toEqual(["kept"]);
    expect(JSON.stringify(await saved("desktop:one"))).toContain("kept");
  });

  it("saves the host copy without attachment bytes", async () => {
    const f = fixture();
    const file = { id: "f", name: "a.png", mimeType: "image/png", kind: "image" as const, size: 3 };
    f.replace({
      revision: 1,
      messages: [{ ...message("a"), attachments: [{ ...file, data: "AAAA", path: "/p/a.png" }] }],
    } as SharedQueue);
    const client = f.client("desktop:win");
    await client.initialize();
    f.offline(true);
    client.update((queue) => enqueueRemoteMessage(queue, message("b")));
    await client.sync().catch(() => {});
    const record = await saved("desktop:win");
    expect(record?.base.messages[0].attachments[0]).toEqual({ ...file, path: "/p/a.png" });
  });

  it("keeps the record as the baseline once the host holds the same queue", async () => {
    const f = fixture();
    const client = f.client("desktop:win");
    await client.initialize();
    f.offline(true);
    client.update((queue) => enqueueRemoteMessage(queue, message("a")));
    await client.sync().catch(() => {});
    expect((await saved("desktop:win"))?.desired.messages).toHaveLength(1);
    f.offline(false);
    await client.sync();
    const record = await saved("desktop:win");
    expect(record?.base.messages.map((row) => row.id)).toEqual(["a"]);
    expect(record?.desired.messages.map((row) => row.id)).toEqual(["a"]);
  });

  it("writes nothing when a poll changes nothing", async () => {
    const f = fixture();
    const client = f.client("desktop:win");
    await client.initialize();
    client.update((queue) => enqueueRemoteMessage(queue, message("a")));
    await client.sync();
    const write = vi.spyOn(durable.store, "write");
    await client.sync();
    await client.sync();
    expect(write).not.toHaveBeenCalled();
  });

  it("writes nothing when a poll of a leasing host only moves its clock and lease", async () => {
    vi.useFakeTimers();
    try {
      const host = leasedHost();
      const client = host.client("desktop:win");
      await client.initialize();
      client.update((queue) => ({ ...queue, messages: [waitingRow("a")], status: "active" }));
      await client.sync();
      const write = vi.spyOn(durable.store, "write");
      host.clock.at += 10_000;
      await client.sync();
      host.clock.at += 10_000;
      await client.sync();
      expect(write).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("prunes the clean records of dead hidden windows and nothing else", async () => {
    localStorage.clear();
    const instance = (label: string, id: string) =>
      localStorage.setItem(`bycoda:desktop-instance:v1:${label}`, id);
    instance("quick-session-live", "livewin");
    instance("quick-session-gone", "deadwin");
    instance("main", "mainwin");
    const clean = { base: { messages: [], revision: 1 }, desired: { messages: [] } };
    const dirty = { ...clean, desired: { messages: [message("unsent")] } };
    const put = (owner: string, value: object, session = "chat") =>
      durable.store.write(JSON.stringify(["host", session, `desktop:${owner}`]), value, undefined);
    await put("deadwin", clean);
    await put("orphan", clean, "s2");
    await put("deadwin", dirty, "s3");
    await put("deadwin", clean, "s4");
    await durable.store.write(
      `${JSON.stringify(["host", "s4", "desktop:deadwin"])}:send`,
      { id: "x", clientId: "desktop:deadwin", accepted: null },
      undefined,
    );
    await put("livewin", clean, "s5");
    await put("mainwin", clean, "s6");
    await expect(pruneDeadWindowQueues(undefined)).resolves.toBe(0);
    expect(await durable.store.list("")).toHaveLength(7);
    await expect(pruneDeadWindowQueues(["quick-session-live"])).resolves.toBe(2);
    const left = (await durable.store.list<object>("")).map((entry) => entry.key).sort();
    expect(left).toEqual(
      [
        JSON.stringify(["host", "s3", "desktop:deadwin"]),
        JSON.stringify(["host", "s4", "desktop:deadwin"]),
        `${JSON.stringify(["host", "s4", "desktop:deadwin"])}:send`,
        JSON.stringify(["host", "s5", "desktop:livewin"]),
        JSON.stringify(["host", "s6", "desktop:mainwin"]),
      ].sort(),
    );
    expect(localStorage.getItem("bycoda:desktop-instance:v1:quick-session-gone")).toBeNull();
    expect(localStorage.getItem("bycoda:desktop-instance:v1:main")).toBe("mainwin");
    expect(localStorage.getItem("bycoda:desktop-instance:v1:quick-session-live")).toBe("livewin");
  });

  it("holds the sync and shows the reason when the record cannot be saved, then retries", async () => {
    const f = fixture();
    const client = f.client("desktop:win");
    await client.initialize();
    const write = vi.spyOn(durable.store, "write").mockRejectedValue(new Error("disk full"));
    // Write-behind: the row is accepted, nothing reaches the host before it is durable.
    expect(client.update((queue) => enqueueRemoteMessage(queue, message("a")))).toBe(true);
    await expect(client.sync()).rejects.toThrow(/Could not save the queued message.*disk full/);
    expect(client.snapshot().queue.messages.map((row) => row.id)).toEqual(["a"]);
    expect(client.snapshot().error).toMatch(/Could not save the queued message/);
    expect(f.queue().messages).toEqual([]);
    write.mockRestore();
    await client.retry();
    expect(f.queue().messages.map((row) => row.id)).toEqual(["a"]);
    expect(client.snapshot().error).toBeUndefined();
  });

  it("still loads the queue when the attachment ledger cannot be written", async () => {
    const environment = "ledger-full-host";
    recordRemoteCapabilities(environment, [ATTACHMENT_OWNERSHIP_CAPABILITY]);
    const calls: string[] = [];
    const request: QueueTransport = async (method) => {
      calls.push(method);
      if (method === "attachments.claims") return { claims: [] } as never;
      if (method.startsWith("attachments.")) return undefined as never;
      return structuredClone({ messages: [message("a")], revision: 1 }) as never;
    };
    const full: DurableClientStore = {
      ...createMemoryDurableStore(),
      write: async () => {
        throw new Error("ledger full");
      },
    };
    attachmentOwnershipScope(
      "machine",
      environment,
      attachmentOwnerId("desktop-queue", "chat"),
      request,
      full,
    );
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const client = new SharedQueueClient("machine", environment, "chat", "desktop:win", request);
    await client.initialize();
    expect(client.snapshot().loaded).toBe(true);
    expect(client.snapshot().error).toBeUndefined();
    expect(client.snapshot().queue.messages.map((row) => row.id)).toEqual(["a"]);
    expect(calls.some((method) => method.endsWith(".release"))).toBe(false);
  });

  it("does not pause the queue when a write was applied but its reply was lost", async () => {
    let queue: SharedQueue = { messages: [], revision: 0 };
    let lose = false;
    const request: QueueTransport = async (method, params) => {
      if (method.endsWith(".change")) {
        if (
          JSON.stringify((params.before as SharedQueue).messages) !== JSON.stringify(queue.messages)
        )
          throw new Error("Shared queue state changed on another computer.");
        queue = {
          ...mergeQueueChange(queue, {
            before: params.before as SharedQueue,
            after: params.after as SharedQueue,
          }),
          revision: queue.revision + 1,
        };
        if (lose) {
          lose = false;
          throw new Error("RPC_WS_INTERRUPTED: Host connection ended before the result was known.");
        }
      }
      return structuredClone(queue) as never;
    };
    const client = new SharedQueueClient("machine", "host", "chat", "desktop:win", request);
    await client.initialize();
    lose = true;
    client.update((value) => enqueueRemoteMessage(value, message("a")));
    await client.sync().catch(() => {});
    expect(client.snapshot().error).toMatch(/RPC_WS_INTERRUPTED/);
    // The retry is refused as a conflict; the next look finds the host already holds it.
    await client.retry().catch(() => {});
    await client.retry();
    expect(client.snapshot().error).toBeUndefined();
    expect(client.snapshot().queue.status).not.toBe("paused");
    expect(client.snapshot().queue.messages.map((row) => row.id)).toEqual(["a"]);
  });
});

describe("one host, two computers (review round 2)", () => {
  const rows = (...ids: string[]) => ids.map((id) => ({ id, text: id, attachments: [] }));
  function hosted(lose?: { claimReply?: boolean }) {
    const queues = new SessionQueues(database(), () => Date.now());
    const calls: string[] = [];
    const request: QueueTransport = async (method, params) => {
      const action = method.split(".").pop() as "get";
      calls.push(action);
      const reply = structuredClone(
        await queues.serve(
          action,
          String(params.sessionId),
          String(params.clientId),
          params,
          action === ("change" as string)
            ? { before: params.before, after: params.after }
            : undefined,
        ),
      );
      if (lose?.claimReply && action === ("claim" as string)) {
        lose.claimReply = false;
        throw new Error("reply lost");
      }
      return reply as never;
    };
    const make = (id: string) =>
      new SharedQueueClient("machine", "host", "chat", id, request, async (_m, files) => files);
    return { queues, calls, make };
  }

  it("does not pause the queue when only the reply to a claim was lost", async () => {
    const lose = { claimReply: false };
    const { queues, make } = hosted(lose);
    const desk = make("desktop:win");
    await desk.initialize();
    desk.update((queue) => ({ ...queue, messages: rows("a", "b"), status: "active" }));
    await desk.sync();
    lose.claimReply = true;
    await expect(desk.claim("a", false)).rejects.toThrow("reply lost");
    await desk.sync(true);
    expect((await queues.get("chat")).status).toBe("active");
    expect((await queues.get("chat")).claim).toBeUndefined();
    expect((await queues.get("chat")).messages.map((row) => row.id)).toEqual(["a", "b"]);
  });

  it("settles a competing edit by itself: kept as a new message, queue paused, reason shown", async () => {
    const { queues, make } = hosted();
    const desk = make("desktop:win");
    const mac = make("remote:mac");
    await desk.initialize();
    await mac.initialize();
    desk.update((queue) => ({ ...queue, messages: rows("a"), status: "active" }));
    await desk.sync();
    await mac.sync();
    mac.update((queue) => editRemoteMessage(queue, "a", "from the mac", []));
    await mac.sync();
    desk.update((queue) => editRemoteMessage(queue, "a", "from the desktop", []));
    await desk.sync().catch(() => {});
    await desk.sync();
    expect(desk.snapshot().error).toBeUndefined();
    expect(desk.snapshot().notice).toMatch(/another computer/i);
    expect((await queues.get("chat")).status).toBe("paused");
    expect((await queues.get("chat")).messages.map((row) => row.text).sort()).toEqual([
      "from the desktop",
      "from the mac",
    ]);
    // Syncing goes on: a later edit is accepted again.
    expect(desk.update((queue) => queue)).toBe(true);
  });

  it("a Stop pressed while a send is unsettled pauses the queue when a late success arrives", async () => {
    const { queues, make } = hosted();
    const desk = make("desktop:win");
    await desk.initialize();
    desk.update((queue) => ({ ...queue, messages: rows("a", "b"), status: "active" }));
    await desk.sync();
    const token = (await desk.claim("a", false))!;
    desk.noteStop();
    await desk.finish(token, true);
    expect((await queues.get("chat")).messages.map((row) => row.id)).toEqual(["b"]);
    expect((await queues.get("chat")).status).toBe("paused");
  });

  it("gives its lease back, and stops asking a host that has no such call", async () => {
    const calls: string[] = [];
    let unsupported = false;
    const base = hosted();
    const request: QueueTransport = async (method, params) => {
      if (method.endsWith(".release")) {
        calls.push(`release@${String(params.epoch)}`);
        if (unsupported) throw new Error("unknown method sessions.queue.release");
        return null as never;
      }
      const action = method.split(".").pop() as "get";
      return structuredClone(
        await base.queues.serve(
          action,
          String(params.sessionId),
          String(params.clientId),
          params,
          action === ("change" as string)
            ? { before: params.before, after: params.after }
            : undefined,
        ),
      ) as never;
    };
    const desk = new SharedQueueClient(
      "machine",
      "host",
      "chat",
      "desktop:win",
      request,
      async (_m, f) => f,
    );
    await desk.initialize();
    desk.update((queue) => ({ ...queue, messages: rows("a"), status: "active" }), true);
    await desk.sync();
    const lease = desk.heldLease();
    expect(lease).toBeDefined();
    await desk.releaseLease();
    expect(calls).toEqual([`release@${lease!.epoch}`]);
    expect(desk.heldLease()).toBeUndefined();
    unsupported = true;
    const other = new SharedQueueClient(
      "machine",
      "host",
      "other",
      "desktop:win",
      request,
      async (_m, f) => f,
    );
    await other.initialize();
    other.update((queue) => ({ ...queue, messages: rows("a"), status: "active" }), true);
    await other.sync();
    await other.releaseLease();
    await other.releaseLease();
    expect(calls.length).toBe(2); // the second attempt is not repeated
  });
});

it("reports a conversation the host does not store as absent, except while a send is unsettled", async () => {
  const unknown: QueueTransport = async () => {
    throw new Error("Host rejected request: Session not found on this machine");
  };
  const client = new SharedQueueClient("machine", "host", "new-chat", "desktop:a", unknown);
  await client.initialize({ messages: [message("a")], status: "active" });
  expect(client.absent()).toBe(true);
  expect(client.snapshot().loaded).toBe(false);

  const offline = new SharedQueueClient(
    "machine",
    "host",
    "offline-chat",
    "desktop:a",
    async () => {
      throw new Error("offline");
    },
  );
  await offline.initialize();
  expect(offline.absent()).toBe(false);

  // A claim was written before the host forgot the conversation: its outcome is still owed.
  await durable.store.write(
    `${JSON.stringify(["host", "claimed-chat", "desktop:a"])}:send`,
    { id: "a", clientId: "desktop:a", accepted: false, held: false },
    undefined,
  );
  const claimed = new SharedQueueClient("machine", "host", "claimed-chat", "desktop:a", unknown);
  await claimed.initialize();
  expect(claimed.absent()).toBe(false);
  expect(claimed.snapshot().error).toMatch(/Session not found on this machine/);
});

it("sends only one sessions.queue.get when initializing a clean queue", async () => {
  const calls: string[] = [];
  const transport: QueueTransport = async <T>(method: string) => {
    calls.push(method);
    return { messages: [], revision: 1 } as T;
  };
  const client = new SharedQueueClient("machine", "host", "clean-chat", "desktop:a", transport);
  await client.initialize();
  expect(calls).toEqual(["sessions.queue.get"]);
  expect(client.snapshot().loaded).toBe(true);
});

describe("pasted images of queued messages", () => {
  const owner = (id: string) => `bycoda:shared-queue:v2:${JSON.stringify(["host", "chat", id])}`;
  /** The saved record of a window, as the durable store holds it. */
  const savedRecord = async (id: string) =>
    (
      await durable.store.read<{ desired: { messages: { attachments: object[] }[] } }>(
        JSON.stringify(["host", "chat", id]),
      )
    )?.value;
  const paste = (id: string, data: string) => ({
    id,
    name: `${id}.png`,
    mimeType: "image/png",
    kind: "image" as const,
    size: data.length,
    data,
  });
  /** An in-memory payload store; `failReads` simulates an unreadable IndexedDB. */
  function memoryStore() {
    const rows = new Map<string, string>();
    const state = { failReads: false };
    const key = (o: string, id: string) => `${o}|${id}`;
    const store: QueuePayloadStore = {
      put: async (o, id, data) => void rows.set(key(o, id), data),
      read: async (o, ids) => {
        if (state.failReads) throw new Error("idb unreadable");
        return new Map(
          ids.flatMap((id) => (rows.has(key(o, id)) ? [[id, rows.get(key(o, id))!] as const] : [])),
        );
      },
      remove: async (o, ids) => {
        for (const id of ids) rows.delete(key(o, id));
      },
      prune: async (o, keep) => {
        for (const k of rows.keys())
          if (k.startsWith(`${o}|`) && !keep.has(k.slice(o.length + 1))) rows.delete(k);
      },
      owners: async () => [...new Set([...rows.keys()].map((k) => k.slice(0, k.lastIndexOf("|"))))],
    };
    setQueuePayloadStore(store);
    return { rows, state };
  }
  afterEach(() => setQueuePayloadStore());

  async function pasted(f: ReturnType<typeof fixture>, data: string) {
    const client = f.client("desktop:win");
    await client.initialize();
    f.offline(true);
    client.update((queue) =>
      enqueueRemoteMessage(queue, { ...message("a"), attachments: [paste("img", data)] }),
    );
    await client.sync().catch(() => {});
    return client;
  }

  it("keeps a 6 MB paste out of the saved record and restores it after a restart", async () => {
    const payloads = memoryStore();
    const f = fixture();
    const big = "A".repeat(6_000_000);
    await pasted(f, big);
    await vi.waitFor(() => expect(payloads.rows.get(`${owner("desktop:win")}|img`)).toBe(big));
    const raw = JSON.stringify(await savedRecord("desktop:win"));
    expect(raw.length).toBeLessThan(20_000);
    expect(JSON.parse(raw).desired.messages[0].attachments[0]).toMatchObject({
      id: "img",
      externalPayload: true,
    });
    expect(JSON.parse(raw).desired.messages[0].attachments[0]).not.toHaveProperty("data");

    const restarted = f.client("desktop:win");
    await restarted.initialize();
    const file = restarted.snapshot().queue.messages[0].attachments[0];
    expect(file.data).toBe(big);
    expect(file.missing).toBeUndefined();
  });

  it("marks a paste missing only when the store answered and the payload is gone", async () => {
    const payloads = memoryStore();
    const f = fixture();
    await pasted(f, "AAAA");
    await vi.waitFor(() => expect(payloads.rows.size).toBe(1));

    f.upload.mockClear();
    payloads.state.failReads = true;
    const unreadable = f.client("desktop:win");
    await unreadable.initialize();
    expect(unreadable.snapshot().queue.messages[0].attachments[0].missing).toBeUndefined();
    expect(f.upload).not.toHaveBeenCalled();

    payloads.state.failReads = false;
    payloads.rows.clear();
    const gone = f.client("desktop:win");
    await gone.initialize();
    expect(gone.snapshot().queue.messages[0].attachments[0].missing).toBe(true);
  });

  it("does not upload a restored row before its payload is back, then drops the payload once uploaded", async () => {
    const payloads = memoryStore();
    const f = fixture();
    await pasted(f, "AAAA");
    await vi.waitFor(() => expect(payloads.rows.size).toBe(1));
    f.upload.mockClear();
    f.upload.mockImplementation(async (_machine, attachments: Attachment[]) => {
      expect(attachments[0].data).toBe("AAAA");
      return attachments.map(({ id, name, mimeType, kind, size }) => ({
        id,
        name,
        mimeType,
        kind,
        size,
        path: "/host/img.png",
      }));
    });
    const restarted = f.client("desktop:win");
    f.offline(false);
    await restarted.initialize();
    expect(f.upload).toHaveBeenCalled();
    await vi.waitFor(() => expect(payloads.rows.size).toBe(0));
    const saved = await savedRecord("desktop:win");
    expect(saved!.desired.messages[0].attachments[0]).toMatchObject({ path: "/host/img.png" });
    expect(saved!.desired.messages[0].attachments[0]).not.toHaveProperty("externalPayload");
  });

  it("deletes the payload when the row is removed", async () => {
    const payloads = memoryStore();
    const f = fixture();
    const client = await pasted(f, "AAAA");
    await vi.waitFor(() => expect(payloads.rows.size).toBe(1));
    client.update((queue) => removeRemoteMessage(queue, "a"));
    await vi.waitFor(() => expect(payloads.rows.size).toBe(0));
  });

  it("sweeps payloads of records that are gone", async () => {
    const payloads = memoryStore();
    const f = fixture();
    await pasted(f, "AAAA");
    await vi.waitFor(() => expect(payloads.rows.size).toBe(1));
    payloads.rows.set(`${owner("desktop:closed")}|other`, "BBBB");
    await sweepOrphanQueuePayloads();
    expect([...payloads.rows.keys()]).toEqual([`${owner("desktop:win")}|img`]);
    const recordKey = JSON.stringify(["host", "chat", "desktop:win"]);
    await durable.store.write(recordKey, null, (await durable.store.read(recordKey))?.version);
    await sweepOrphanQueuePayloads();
    expect(payloads.rows.size).toBe(0);
  });

  it("clears the marker once the bytes are loaded, so file-backed saves keep them", async () => {
    const payloads = memoryStore();
    const f = fixture();
    await pasted(f, "AAAA");
    await vi.waitFor(() => expect(payloads.rows.size).toBe(1));
    const restarted = f.client("desktop:win");
    await restarted.initialize();
    const file = restarted.snapshot().queue.messages[0].attachments[0];
    expect(file.data).toBe("AAAA");
    expect(file.externalPayload).toBeUndefined();
  });

  it("loads the payload of a marker-only row that arrives after the first load", async () => {
    const payloads = memoryStore();
    const f = fixture();
    const client = f.client("desktop:win");
    await client.initialize();
    payloads.rows.set(`${owner("desktop:win")}|late`, "LATE");
    const legacy = {
      messages: [
        {
          ...message("b"),
          attachments: [
            {
              id: "late",
              name: "late.png",
              mimeType: "image/png",
              kind: "image" as const,
              size: 4,
              externalPayload: true as const,
            },
          ],
        },
      ],
      status: "paused" as const,
    };
    const restarted = f.client("desktop:win");
    await restarted.initialize(legacy as never);
    const file = restarted.snapshot().queue.messages.flatMap((row) => row.attachments)[0];
    expect(file?.data).toBe("LATE");
  });

  it("keeps a small paste inline in the record when the payload store refuses it", async () => {
    const payloads = memoryStore();
    vi.spyOn(queuePayloads(), "put").mockRejectedValue(new Error("idb full"));
    const f = fixture();
    await pasted(f, "AAAA");
    await vi.waitFor(async () => {
      const saved = await savedRecord("desktop:win");
      expect(saved!.desired.messages[0].attachments[0]).toMatchObject({ data: "AAAA" });
    });
    expect(payloads.rows.size).toBe(0);
  });

  it("does not store a paste too big to hold inline when the payload store refuses it", async () => {
    memoryStore();
    const put = vi.spyOn(queuePayloads(), "put").mockRejectedValue(new Error("idb full"));
    const f = fixture();
    const messages: string[] = [];
    const client = f.client("desktop:win");
    client.subscribe(() => messages.push(client.snapshot().error ?? ""));
    await client.initialize();
    f.offline(true);
    client.update((queue) =>
      enqueueRemoteMessage(queue, {
        ...message("a"),
        attachments: [paste("img", "A".repeat(600_000))],
      }),
    );
    await vi.waitFor(() => expect(put).toHaveBeenCalled());
    await vi.waitFor(() => expect(messages.some((error) => /idb full/.test(error))).toBe(true));
    const saved = await savedRecord("desktop:win");
    expect(saved!.desired.messages[0].attachments[0]).not.toHaveProperty("data");
  });

  it("does not delete another pane's payloads that share the saved record", async () => {
    const payloads = memoryStore();
    const f = fixture();
    const shared = `bycoda:shared-queue:v1:${JSON.stringify(["host", "chat", "remote"])}`;
    const a = f.client("remote:a");
    const b = f.client("remote:b");
    await a.initialize();
    await b.initialize();
    f.offline(true);
    a.update((queue) =>
      enqueueRemoteMessage(queue, { ...message("a"), attachments: [paste("pa", "AAAA")] }),
    );
    b.update((queue) =>
      enqueueRemoteMessage(queue, { ...message("b"), attachments: [paste("pb", "BBBB")] }),
    );
    await vi.waitFor(() => expect(payloads.rows.size).toBe(2));
    a.update((queue) => removeRemoteMessage(queue, "a"));
    await vi.waitFor(() => expect(payloads.rows.has(`${shared}|pa`)).toBe(false));
    expect(payloads.rows.has(`${shared}|pb`)).toBe(true);
  });

  it("does not pause a lost write reply for a row with a pasted image", async () => {
    memoryStore();
    let queue: SharedQueue = { messages: [], revision: 0 };
    let lose = true;
    const request: QueueTransport = async (method, params) => {
      if (method.endsWith(".change")) {
        if (
          JSON.stringify((params.before as SharedQueue).messages) !== JSON.stringify(queue.messages)
        )
          throw new Error("Shared queue state changed on another computer.");
        queue = {
          ...mergeQueueChange(queue, {
            before: params.before as SharedQueue,
            after: params.after as SharedQueue,
          }),
          revision: queue.revision + 1,
        };
        if (lose) {
          lose = false;
          throw new Error("RPC_WS_INTERRUPTED: Host connection ended before the result was known.");
        }
      }
      return structuredClone(queue) as never;
    };
    const upload = vi.fn(async (_machine: string, files: { id: string }[]) =>
      files.map((file) => ({
        ...file,
        name: "img.png",
        mimeType: "image/png",
        kind: "image",
        size: 4,
        path: "/host/img.png",
      })),
    );
    const client = new SharedQueueClient(
      "machine",
      "host",
      "chat",
      "desktop:win",
      request,
      upload as never,
    );
    await client.initialize();
    client.update((value) =>
      enqueueRemoteMessage(value, { ...message("a"), attachments: [paste("img", "AAAA")] }),
    );
    await client.sync().catch(() => {});
    await client.retry().catch(() => {});
    await client.retry();
    expect(client.snapshot().error).toBeUndefined();
    expect(client.snapshot().queue.status).not.toBe("paused");
    expect(client.snapshot().queue.messages.map((row) => row.id)).toEqual(["a"]);
  });
});

describe("a change the Host refuses", () => {
  const author = {
    kind: "subagent",
    name: "Reviewer",
    blockId: "agent-row",
    address: { harness: "codex", providerSessionId: "thread-1", id: "child-1" },
    reason: "message",
  } as const;
  const relay = { ...message("relay", "Check the shop"), author };

  /** The real Host queue, with refusals worded as the desktop's connection passes them on. */
  async function hosted() {
    const queues = new SessionQueues(database(), () => Date.now());
    const calls: string[] = [];
    const state: { down?: string } = {};
    const request: QueueTransport = async (method, params) => {
      const action = method.split(".").pop() as "change";
      calls.push(action);
      if (state.down) throw new Error(state.down);
      const change =
        action === "change" ? { before: params.before, after: params.after } : undefined;
      try {
        return structuredClone(
          await queues.serve(
            action,
            String(params.sessionId),
            String(params.clientId),
            params,
            change,
          ),
        ) as never;
      } catch (error) {
        throw new Error(
          error instanceof HostDomainRefusalError
            ? `Host rejected request: ${error.retryable ? "[RPC_WS_RETRYABLE] " : ""}${error.message}`
            : "RPC_WS_REMOTE: The Host operation could not be confirmed. The operation outcome is unknown.",
          { cause: error },
        );
      }
    };
    const kept: { text: string; edited: boolean }[] = [];
    /** The chat's unsent messages. */
    const copies = new Map<string, string>();
    const keep = vi.fn(
      async (
        _host: string,
        _chat: string,
        row: { id: string; text: string },
        { commandId }: RefusedCopy,
      ) => {
        kept.push({ text: row.text, edited: commandId !== row.id });
        copies.set(commandId, row.text);
      },
    );
    const forget = vi.fn(async (_host: string, commandId: string) => {
      copies.delete(commandId);
    });
    const show = vi.fn();
    const make = () =>
      new SharedQueueClient(
        "machine",
        "host",
        "chat",
        "remote:pane",
        request,
        async (_machine, files) => files,
        undefined,
        { keep, forget, show },
      );
    const saved = async () => (await queues.get("chat")).messages.map((row) => row.text);
    return { queues, calls, keep, kept, copies, forget, show, make, saved, state };
  }

  type Refuses = (after: RemoteQueue) => boolean;
  /**
   * A running queue whose first row is being edited, which is all that holds it. Records each
   * accepted change, and the row the Host could send after it.
   */
  async function running(refuses: Refuses) {
    const host = await hosted();
    const { queues } = host;
    await queues.park("chat", undefined, message("a", "Deploy"));
    await queues.park("chat", undefined, message("b", "Report"));
    await queues.park("chat", undefined, relay);
    const before = await queues.get("chat");
    await queues.change("chat", before, { ...before, editingId: "a" });
    const client = host.make();
    await client.initialize();
    const accepted: RemoteQueue[] = [];
    const sendable: string[] = [];
    const serve = queues.serve.bind(queues);
    vi.spyOn(queues, "serve").mockImplementation(async (action, id, owner, params, change) => {
      if (action === "change" && refuses(change!.after as RemoteQueue))
        throw new HostDomainRefusalError("QUEUE_FULL", "validation", false, "Queue is full.");
      const value = await serve(action, id, owner, params, change);
      if (action === "change") accepted.push(change!.after as RemoteQueue);
      const now = await queues.get("chat");
      if (now.status === "active" && !now.editingId && now.messages.length)
        sendable.push(now.messages[0].text);
      return value;
    });
    return { ...host, client, accepted, sendable };
  }
  const find = (queue: RemoteQueue, id: string) => queue.messages.find((row) => row.id === id);
  const replace = (queue: RemoteQueue, id: string, change: object): RemoteQueue => ({
    ...queue,
    editingId: undefined,
    messages: queue.messages.map((row) => (row.id === id ? { ...row, ...change } : row)),
  });
  const other = { harness: "codex" as const, model: "other", modelSettings: {} };
  const old = ["Deploy", "Report", "Check the shop"];

  it.each<
    [
      string,
      { change(queue: RemoteQueue): RemoteQueue; refuses: Refuses; rows: string[]; kept?: string },
    ]
  >([
    [
      "an edit",
      {
        change: (queue) => replace(queue, "a", { text: "Too long" }),
        refuses: (after) => find(after, "a")?.text === "Too long",
        rows: old,
        kept: "Too long",
      },
    ],
    [
      "a removal beside an accepted edit",
      {
        change: (queue) => {
          const next = replace(queue, "b", { text: "New report" });
          return { ...next, messages: next.messages.filter((row) => row.id !== "a") };
        },
        refuses: (after) => !find(after, "a"),
        rows: ["Deploy", "New report", "Check the shop"],
      },
    ],
    [
      "a new model or account",
      {
        change: (queue) => replace(queue, "a", { modelTarget: other }),
        refuses: (after) => find(after, "a")?.modelTarget?.model === "other",
        rows: old,
      },
    ],
    [
      "a new order",
      {
        change: (queue) => ({
          ...queue,
          editingId: undefined,
          messages: [find(queue, "b")!, find(queue, "a")!, find(queue, "relay")!],
        }),
        refuses: (after) => after.messages[0]?.id === "b",
        rows: old,
      },
    ],
    [
      "the start of an edit",
      {
        change: (queue) => ({ ...queue, editingId: "b" }),
        refuses: (after) => after.editingId === "b",
        rows: old,
      },
    ],
    [
      "a change to a row with an author",
      {
        change: (queue) => replace(queue, "relay", { text: "Other" }),
        // The real Host refuses it.
        refuses: () => false,
        rows: old,
      },
    ],
  ])("pauses the queue before it undoes %s, so nothing old is sent", async (_name, test) => {
    const host = await running(test.refuses);
    const { client, accepted, sendable, saved, kept, queues } = host;
    client.update(test.change);
    await client.sync();
    // The pause is the first change the Host takes, while the edited row still holds the queue.
    expect(accepted[0]).toMatchObject({ status: "paused", editingId: "a" });
    expect(accepted.every((queue) => queue.status === "paused")).toBe(true);
    expect(sendable).toEqual([]);
    expect(await saved()).toEqual(test.rows);
    expect((await queues.get("chat")).status).toBe("paused");
    expect(kept.map((copy) => copy.text)).toEqual(test.kept ? [test.kept] : []);
    expect(client.snapshot().error).toBeUndefined();
    expect(client.snapshot().queue.status).toBe("paused");
    expect(client.snapshot().notice).toContain("A queue change was undone");
    // Nothing resumes it later, also not after a restart.
    await client.sync();
    await host.make().initialize();
    expect((await queues.get("chat")).status).toBe("paused");
    expect(sendable).toEqual([]);
  });

  it("releases nothing between single changes and resumes when the Host takes them all", async () => {
    let whole = true;
    const { client, accepted, sendable, saved, queues, show } = await running(() => {
      const refuse = whole;
      whole = false;
      return refuse;
    });
    client.update((queue) => {
      const next = replace(queue, "b", { text: "New report" });
      return { ...next, messages: next.messages.filter((row) => row.id !== "a") };
    });
    await client.sync();
    expect(accepted[0]).toMatchObject({ status: "paused", editingId: "a" });
    expect(accepted.at(-1)?.status).toBe("active");
    // Removing the edited row alone would have released the old "Report".
    expect(new Set(sendable)).toEqual(new Set(["New report"]));
    expect(await saved()).toEqual(["New report", "Check the shop"]);
    expect((await queues.get("chat")).status).toBe("active");
    expect(show).not.toHaveBeenCalled();
  });

  it("undoes nothing when the queue cannot be paused first", async () => {
    const { client, accepted, sendable, kept, show } = await running(() => true);
    client.update((queue) => replace(queue, "a", { text: "Too long" }));
    await expect(client.sync()).rejects.toThrow("Queue is full.");
    expect(accepted).toEqual([]);
    expect(sendable).toEqual([]);
    expect(kept).toEqual([]);
    expect(show).not.toHaveBeenCalled();
    expect(client.snapshot().queue.messages[0].text).toBe("Too long");
  });

  it.each([
    ["a message", (queue: RemoteQueue) => enqueueRemoteMessage(queue, message("c", "Big"))],
    ["an edit", (queue: RemoteQueue) => replace(queue, "a", { text: "Big" })],
  ])("removes the copy of %s that the Host takes after a restart", async (_name, change) => {
    const full = { now: true };
    const host = await running(
      (after) => full.now && after.messages.some((row) => row.text === "Big"),
    );
    const { client, keep, copies, saved, forget } = host;
    const save = keep.getMockImplementation()!;
    // The copy is saved, but the app closes before the undo. The second start is refused again.
    const closes: typeof save = async (...args) => {
      await save(...args);
      throw new Error("closed");
    };
    keep.mockImplementationOnce(closes).mockImplementationOnce(closes);
    client.update(change);
    await expect(client.sync()).rejects.toThrow("closed");
    await host.make().initialize();
    expect(keep).toHaveBeenCalledTimes(2);
    expect([...copies.values()]).toEqual(["Big"]);

    full.now = false;
    forget.mockRejectedValueOnce(new Error("offline"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await host.make().initialize();
    warn.mockRestore();
    expect(await saved()).toContain("Big");
    expect(copies.size).toBe(1);
    // A failed removal is tried again, also after another restart.
    await host.make().initialize();
    expect(copies.size).toBe(0);
  });

  it("removes the copy when the owner changes the row again and the Host takes that", async () => {
    const { client, keep, copies, saved } = await running((after) =>
      after.messages.some((row) => row.text === "Big"),
    );
    const save = keep.getMockImplementation()!;
    keep.mockImplementationOnce(async (...args) => {
      await save(...args);
      client.update((queue) => replace(queue, "a", { text: "Short" }));
    });
    client.update((queue) => replace(queue, "a", { text: "Big" }));
    await client.sync();
    expect(keep).toHaveBeenCalledOnce();
    expect(await saved()).toEqual(["Short", "Report", "Check the shop"]);
    expect(copies.size).toBe(0);
  });

  it("marks the copy of a removed row that Undo adds back, but not of a new message", async () => {
    const { client, keep } = await running((after) =>
      after.messages.some((row) => row.id === "back" || row.id === "new"),
    );
    client.update((queue) => ({
      ...queue,
      messages: queue.messages.filter((row) => row.id !== "b"),
    }));
    await client.sync();
    // Its text counts, not its id. The Host may know it as an agent's.
    client.update((queue) => enqueueRemoteMessage(queue, message("back", " Report ")));
    await client.sync();
    client.update((queue) => enqueueRemoteMessage(queue, message("new", "Also this")));
    await client.sync();
    expect(keep.mock.calls.map(([, , row, copy]) => [row.id, copy.agentText])).toEqual([
      ["back", true],
      ["new", undefined],
    ]);
  });

  it.each([
    ["an added row with an author", { ...relay, id: "again" }],
    ["a cleared delivery mark", relay],
  ])("undoes only %s and saves everything else", async (_name, refused) => {
    const { queues, make, saved, show, kept } = await hosted();
    const stored = { ...relay, deliveryUnknown: true as const };
    const owner = message("owner", "Next");
    await queues.park("chat", undefined, stored);
    const client = make();
    await client.initialize();
    client.update((queue) => ({
      ...queue,
      messages: refused.id === relay.id ? [refused, owner] : [stored, refused, owner],
      status: "paused",
    }));
    await client.sync();
    expect(client.snapshot().error).toBeUndefined();
    expect((await queues.get("chat")).messages).toEqual([stored, owner]);
    expect((await queues.get("chat")).status).toBe("paused");
    expect(client.snapshot().queue.messages).toEqual([stored, owner]);
    expect(kept).toEqual([]);
    expect(show).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledWith("chat", expect.stringContaining("cannot be edited"), false);

    client.update((queue) => enqueueRemoteMessage(queue, message("later", "Later")));
    await client.sync();
    expect(await saved()).toEqual(["Check the shop", "Next", "Later"]);
    expect(show).toHaveBeenCalledTimes(1);
  });

  it("also recovers when the refused change was saved before a restart", async () => {
    const { calls, make, saved, show, state } = await hosted();
    const before = make();
    await before.initialize();
    state.down = "offline";
    before.update((queue) => ({
      ...queue,
      messages: [relay, message("owner", "Next")],
      status: "paused",
    }));
    await expect(before.sync()).rejects.toThrow("offline");

    state.down = undefined;
    const restarted = make();
    await restarted.initialize();
    expect(restarted.snapshot().error).toBeUndefined();
    expect(await saved()).toEqual(["Next"]);
    expect(show).toHaveBeenCalledTimes(1);

    calls.length = 0;
    await make().initialize();
    expect(calls).not.toContain("change");
  });

  it("keeps the owner's text of a refused message and a refused edit", async () => {
    const { queues, make, saved, kept } = await hosted();
    const client = make();
    await client.initialize();
    client.update((queue) => enqueueRemoteMessage(queue, message("a", "First")));
    await client.sync();
    const serve = queues.serve.bind(queues);
    vi.spyOn(queues, "serve").mockImplementation(async (action, id, owner, params, change) => {
      const rows = (change?.after as SharedQueue | undefined)?.messages ?? [];
      if (rows.some((row) => row.text.startsWith("Too long")))
        throw new HostDomainRefusalError("QUEUE_FULL", "validation", false, "Queue is full.");
      return serve(action, id, owner, params, change);
    });
    client.update((queue) => {
      const edited = editRemoteMessage(queue, "a", "Too long edit", []);
      const added = enqueueRemoteMessage(edited, message("b", "Too long message"));
      return enqueueRemoteMessage(added, message("c", "Third"));
    });
    await client.sync();
    expect(kept).toEqual([
      { text: "Too long edit", edited: true },
      { text: "Too long message", edited: false },
    ]);
    expect(await saved()).toEqual(["First", "Third"]);
    expect(client.snapshot().queue.messages.map((row) => row.text)).toEqual(["First", "Third"]);
  });

  it("undoes nothing while the owner's text cannot be kept", async () => {
    const { queues, make, keep, show } = await hosted();
    const client = make();
    await client.initialize();
    const serve = queues.serve.bind(queues);
    vi.spyOn(queues, "serve").mockImplementation(async (action, ...rest) => {
      if (action === "change")
        throw new HostDomainRefusalError("QUEUE_FULL", "validation", false, "Queue is full.");
      return serve(action, ...rest);
    });
    keep.mockRejectedValue(new Error("not saved"));
    client.update((queue) => enqueueRemoteMessage(queue, message("a", "First")));
    await expect(client.sync()).rejects.toThrow("not saved");
    expect(client.snapshot().queue.messages).toEqual([message("a", "First")]);
    expect(show).not.toHaveBeenCalled();
    keep.mockResolvedValue(undefined);
    await client.sync();
    expect(client.snapshot().queue.messages).toEqual([]);
    expect(show).toHaveBeenCalledWith("chat", expect.any(String), true);
  });

  it.each([
    "RPC_WS_INTERRUPTED: Host connection ended before the result was known.",
    "RPC_WS_REMOTE: The Host operation could not be confirmed. The operation outcome is unknown.",
    "Host rejected request: [RPC_WS_RETRYABLE] Another window holds this queue's drain lease.",
    "Host rejected request [RPC_AUTHORIZATION]",
    "Host rejected request: Device authorization is invalid or revoked.",
  ])("undoes nothing after: %s", async (reason) => {
    const { make, saved, keep, show, state } = await hosted();
    const client = make();
    await client.initialize();
    state.down = reason;
    client.update((queue) => enqueueRemoteMessage(queue, message("a", "First")));
    await expect(client.sync()).rejects.toThrow();
    expect(client.snapshot().queue.messages).toEqual([message("a", "First")]);
    expect(keep).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
    state.down = undefined;
    await client.sync();
    expect(await saved()).toEqual(["First"]);
  });
});

describe("snapshot identity and subscriber notifications", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000_000);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("retains snapshot identity and notifies 0 times across unchanged syncs even when hostTime advances or payloads are large", async () => {
    const store = createMemoryDurableStore();
    const writes = vi.spyOn(store, "write");
    const host = leasedHost();
    const bigPayload = "X".repeat(256 * 1024);
    const request: QueueTransport = async (method, params) => {
      const action = method.split(".").pop() as "get" | "change" | "claim" | "finish" | "lease";
      vi.setSystemTime(host.clock.at);
      return structuredClone(
        await host.queues.serve(
          action,
          String(params.sessionId),
          String(params.clientId),
          params,
          action === "change" ? { before: params.before, after: params.after } : undefined,
        ),
      ) as never;
    };
    const client = new SharedQueueClient(
      "machine",
      "host",
      "chat",
      "desktop:main",
      request,
      async (_m, files) => files,
      store,
    );
    await client.initialize();
    client.update((queue) =>
      enqueueRemoteMessage(queue, {
        id: "a",
        text: "with attachment",
        attachments: [
          {
            id: "f1",
            name: "shot.png",
            mimeType: "image/png",
            kind: "image",
            size: bigPayload.length,
            path: "/host/shot.png",
            hostEnvironmentId: "host",
            previewUrl: `data:image/png;base64,${bigPayload}`,
          },
        ],
      }),
    );
    await client.sync();
    // Flush any pending microtasks/durable writes.
    await vi.advanceTimersByTimeAsync(20);
    writes.mockClear();

    const listener = vi.fn();
    const unsubscribe = client.subscribe(listener);
    const stringify = vi.spyOn(JSON, "stringify");
    const initial = client.snapshot();

    for (let i = 0; i < 10; i++) {
      host.clock.at += 1_000;
      await client.sync();
      expect(client.snapshot()).toBe(initial);
    }

    unsubscribe();
    expect(listener).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
    expect(stringify).not.toHaveBeenCalled();
  });

  it("notifies when a foreign or own lease expires across unchanged drain payloads as hostTime advances", async () => {
    const host = leasedHost();
    const owner = host.client("desktop:other");
    const viewer = host.client("desktop:viewer");
    await owner.initialize();
    owner.update((queue) => enqueueRemoteMessage(queue, waitingRow("a")));
    await owner.sync();
    // Pause the queue so viewer will not automatically acquire the lease when it expires.
    owner.update((queue) => ({ ...queue, status: "paused" }));
    await owner.sync();

    await viewer.initialize();
    expect(viewer.heldByOther()).toBe(true);
    expect(viewer.canSendSelected()).toBe(false);

    const listener = vi.fn();
    const unsubscribe = viewer.subscribe(listener);
    const whileHeld = viewer.snapshot();

    // Still live: advancing hostTime does not notify or break snapshot identity.
    host.clock.at += 10_000;
    await viewer.sync();
    expect(viewer.snapshot()).toBe(whileHeld);
    expect(listener).not.toHaveBeenCalled();
    expect(viewer.heldByOther()).toBe(true);

    // Past lease expiry: Host returns the exact same drain object, only hostTime advanced.
    host.clock.at += QUEUE_LEASE_TTL_MS + 5_000;
    await viewer.sync();
    expect(viewer.heldByOther()).toBe(false);
    expect(viewer.canSendSelected()).toBe(true);
    expect(viewer.snapshot()).not.toBe(whileHeld);
    expect(listener).toHaveBeenCalledTimes(1);

    // Subsequent poll while still expired: quiet again and retains identity.
    const afterExpiry = viewer.snapshot();
    host.clock.at += 5_000;
    await viewer.sync();
    expect(viewer.snapshot()).toBe(afterExpiry);
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();

    // Own lease expiring on a paused queue: owner's canDrain flips true -> false and notifies.
    const owner2 = host.client("desktop:own");
    await owner2.initialize();
    owner2.update((queue) => ({ ...queue, status: "active" }), true);
    await owner2.sync();
    owner2.update((queue) => ({ ...queue, status: "paused" }));
    await owner2.sync();
    expect(owner2.canDrain()).toBe(true);

    const ownListener = vi.fn();
    const stopOwn = owner2.subscribe(ownListener);
    const beforeOwnExpiry = owner2.snapshot();

    host.clock.at += 10_000;
    await owner2.sync();
    expect(owner2.snapshot()).toBe(beforeOwnExpiry);
    expect(ownListener).not.toHaveBeenCalled();

    host.clock.at += QUEUE_LEASE_TTL_MS + 5_000;
    await owner2.sync();
    expect(owner2.canDrain()).toBe(false);
    expect(owner2.snapshot()).not.toBe(beforeOwnExpiry);
    expect(ownListener).toHaveBeenCalledTimes(1);

    stopOwn();
  });

  it("still notifies on real queue, metadata, lease, claim, error, recovery, and notice changes", async () => {
    let queue: SharedQueue = {
      messages: [waitingRow("a")],
      status: "paused",
      revision: 1,
      leased: true,
      hostTime: 1_000,
    };
    let nextError: string | undefined;
    const request: QueueTransport = async (method, params) => {
      if (nextError) throw new Error(nextError);
      if (method.endsWith(".claim")) {
        queue = {
          ...queue,
          revision: queue.revision + 1,
          claim: { id: String(params.id), clientId: String(params.clientId), token: "tok-1" },
        };
      }
      if (method.endsWith(".finish")) {
        queue = { ...queue, revision: queue.revision + 1, claim: undefined };
      }
      return structuredClone(queue) as never;
    };
    const client = new SharedQueueClient("machine", "host", "chat", "desktop:main", request);
    await client.initialize();

    const listener = vi.fn();
    const unsubscribe = client.subscribe(listener);
    const expectNotified = (prev: ReturnType<SharedQueueClient["snapshot"]>) => {
      expect(listener).toHaveBeenCalled();
      expect(client.snapshot()).not.toBe(prev);
      listener.mockClear();
    };

    // Unchanged with advancing hostTime -> silent.
    let snap = client.snapshot();
    queue = { ...queue, hostTime: 2_000 };
    await client.sync();
    expect(listener).not.toHaveBeenCalled();
    expect(client.snapshot()).toBe(snap);

    // Metadata: holdReason added, then cleared.
    queue = { ...queue, holdReason: "Provider crashed", hostTime: 3_000 };
    await client.sync();
    expectNotified(snap);
    expect(client.snapshot().queue.holdReason).toBe("Provider crashed");

    snap = client.snapshot();
    queue = { ...queue, holdReason: undefined, hostTime: 4_000 };
    await client.sync();
    expectNotified(snap);
    expect(client.snapshot().queue.holdReason).toBeUndefined();

    // Metadata: steerWhenReady added and changed.
    snap = client.snapshot();
    queue = { ...queue, steerWhenReady: { a: "run-1" }, hostTime: 5_000 };
    await client.sync();
    expectNotified(snap);
    expect(client.snapshot().queue.steerWhenReady).toEqual({ a: "run-1" });

    // Lease granted, renewed, and lost via noteLease.
    snap = client.snapshot();
    queue = {
      ...queue,
      drain: { holder: "desktop:main", epoch: 1, expiresAt: 65_000 },
      hostTime: 6_000,
    };
    await client.sync();
    expectNotified(snap);
    expect(client.canDrain()).toBe(true);

    snap = client.snapshot();
    client.noteLease({ holder: "desktop:main", epoch: 1, expiresAt: 65_000 });
    expect(listener).not.toHaveBeenCalled();
    expect(client.snapshot()).toBe(snap);

    client.noteLease({ holder: "desktop:main", epoch: 1, expiresAt: 95_000 });
    expectNotified(snap);
    expect(client.snapshot().queue.drain?.expiresAt).toBe(95_000);

    snap = client.snapshot();
    client.noteLease(null);
    expectNotified(snap);
    expect(client.canDrain()).toBe(false);

    // Claim added and cleared (and settled metadata).
    snap = client.snapshot();
    queue = {
      ...queue,
      claim: { id: "a", clientId: "desktop:main", token: "tok-1" },
      hostTime: 7_000,
    };
    await client.sync();
    expectNotified(snap);
    expect(client.snapshot().queue.claim?.token).toBe("tok-1");

    snap = client.snapshot();
    queue = {
      ...queue,
      claim: undefined,
      settled: { token: "tok-1", clientId: "desktop:main", accepted: true },
      hostTime: 8_000,
    };
    await client.sync();
    expectNotified(snap);
    expect(client.snapshot().queue.claim).toBeUndefined();
    expect(client.snapshot().queue.settled?.accepted).toBe(true);

    // Stalled / error / recovery to healthy.
    snap = client.snapshot();
    client.noteStalled("Still waiting");
    expectNotified(snap);
    expect(client.snapshot().error).toBe("Still waiting");

    snap = client.snapshot();
    nextError = "Network lost";
    await expect(client.sync()).rejects.toThrow("Network lost");
    expectNotified(snap);
    expect(client.snapshot().error).toBe("Network lost");

    snap = client.snapshot();
    nextError = undefined;
    queue = { ...queue, hostTime: 9_000 };
    await client.sync();
    expectNotified(snap);
    expect(client.snapshot().error).toBeUndefined();

    // Conflict notice set while paused, then cleared when resumed.
    snap = client.snapshot();
    // Force a real merge conflict so notice is set.
    client.mergeLocal(
      { messages: [{ id: "a", text: "different-before", attachments: [] }], status: "paused" },
      { messages: [{ id: "a", text: "my-edit", attachments: [] }], status: "paused" },
    );
    expectNotified(snap);
    expect(client.snapshot().notice).toMatch(/another computer/i);

    unsubscribe();
  });

  it("notifies when unconfirmed recovery state and recoveryAuthor appear and clear", async () => {
    const store = createMemoryDurableStore();
    const author = {
      kind: "subagent",
      name: "Reviewer",
      blockId: "review",
      address: { harness: "codex", providerSessionId: "thread", id: "child" },
      reason: "message",
    } as const;
    let queue: SharedQueue = {
      messages: [{ id: "a", text: "agent notice", attachments: [], author }],
      status: "active",
      revision: 2,
      leased: true,
      hostTime: 1_000,
      drain: { holder: "desktop:main", epoch: 1, expiresAt: 120_000 },
      claim: { id: "a", clientId: "desktop:main", token: "tok-rec" },
    };
    const request: QueueTransport = async (method) => {
      if (method.endsWith(".finish")) {
        queue = { ...queue, messages: [], status: undefined, claim: undefined, revision: 3 };
      }
      return structuredClone(queue) as never;
    };
    const journalKey = `${JSON.stringify(["host", "chat", "desktop:main"])}:send`;
    await store.write(
      journalKey,
      {
        id: "a",
        token: "tok-rec",
        clientId: "desktop:main",
        accepted: null,
      },
      undefined,
    );
    const client = new SharedQueueClient(
      "machine",
      "host",
      "chat",
      "desktop:main",
      request,
      async (_m, files) => files,
      store,
    );
    const listener = vi.fn();
    const unsubscribe = client.subscribe(listener);

    await client.initialize();
    expect(listener).toHaveBeenCalled();
    expect(client.snapshot().recovery).toBe("agent notice");
    expect(client.snapshot().recoveryAuthor).toEqual(author);

    const duringRecovery = client.snapshot();
    listener.mockClear();
    await client.resolveRecovery(true);
    expect(listener).toHaveBeenCalled();
    expect(client.snapshot()).not.toBe(duringRecovery);
    expect(client.snapshot().recovery).toBeUndefined();
    expect(client.snapshot().recoveryAuthor).toBeUndefined();

    unsubscribe();
  });
});
