// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import {
  AttachmentOwnership,
  attachmentOwnerId,
  attachmentOwnershipScope,
  attachmentOwnershipSourceNames,
  retireClosedAttachmentOwners,
} from "./attachmentOwnership";
import {
  createMemoryDurableStore,
  DurableStoreConflictError,
  type DurableClientStore,
} from "./durableClientStore";
const windows = vi.hoisted(() => ({ label: "main", live: ["main"] }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ label: windows.label }),
  getAllWindows: async () => windows.live.map((label) => ({ label })),
}));
let store: DurableClientStore;
const ownership = (
  ownerId: string,
  scope: string,
  request: ConstructorParameters<typeof AttachmentOwnership>[2],
  target: DurableClientStore = store,
) => new AttachmentOwnership(ownerId, scope, request, target);
const ownedScope = (
  machine: string,
  owner: string,
  request: Parameters<typeof attachmentOwnershipScope>[3],
) => attachmentOwnershipScope(machine, "host", owner, request, store);
/** A store whose writes fail on demand, to prove a failed save never authorizes a release. */
function failingStore(inner: DurableClientStore) {
  const control = { fail: false };
  const wrapped: DurableClientStore = {
    read: (key) => inner.read(key),
    list: (prefix) => inner.list(prefix),
    write: (key, value, version) => {
      if (control.fail) return Promise.reject(new Error("quota"));
      return inner.write(key, value, version);
    },
  };
  return { control, wrapped };
}
beforeEach(() => {
  store = createMemoryDurableStore();
  windows.label = "main";
  windows.live = ["main"];
});
it("drops an idle empty scope from memory and reloads its ledger for the next caller", async () => {
  const request = vi.fn(async (_method: string, _params?: unknown) => ({ claims: [] }));
  const holder = ownedScope("machine-evict", "owner-evict", request);
  await holder.retry();
  const reopened = ownedScope("machine-evict", "owner-evict", request);
  expect(reopened).not.toBe(holder);
  await holder.acquire("draft", ["file"]);
  // The old holder still writes through the shared ledger, so the new instance sees its claim.
  expect(await reopened.claimId("file")).toBe(await holder.claimId("file"));
  expect(await reopened.claimId("file")).toBeDefined();
});
it("keeps a scope whose upload job is still active", async () => {
  const request = vi.fn(async (_method: string, _params?: unknown) => ({ claims: [] }));
  const scope = ownedScope("machine-active-job", "owner-active-job", request);
  scope.beginJob("submit:turn");
  await scope.retry();
  expect(ownedScope("machine-active-job", "owner-active-job", request)).toBe(scope);
  scope.finishJob("submit:turn");
  await scope.retry();
  expect(ownedScope("machine-active-job", "owner-active-job", request)).not.toBe(scope);
});
it("keeps a scope that still holds references", async () => {
  const request = vi.fn(async (_method: string, _params?: unknown) => ({ claims: [] }));
  const scope = ownedScope("machine-held", "owner-held", request);
  await scope.acquire("draft", ["file"]);
  await scope.retry();
  expect(ownedScope("machine-held", "owner-held", request)).toBe(scope);
});
it("retains shared IDs until all durable draft and queue sources are removed", async () => {
  const request = vi.fn(async (_method: string, _params?: unknown) => ({ claims: [] }));
  const scope = ownership("owner", "host", request);
  await scope.acquire("draft", ["file"]);
  await scope.retain("queue", ["file"]);
  await scope.replaceDurable("draft", []);
  expect(request).toHaveBeenCalledTimes(1);
  await scope.replaceDurable("queue", []);
  expect(request).toHaveBeenLastCalledWith(
    "attachments.release",
    expect.objectContaining({ ids: ["file"] }),
  );
});
it("persists release intent and retries it after a process restart", async () => {
  const request = vi.fn(async (method: string) => {
    if (method === "attachments.release") throw new Error("offline");
  });
  const scope = ownership("owner", "offline", request);
  await scope.acquire("draft", ["file"]);
  await expect(scope.replaceDurable("draft", [])).rejects.toThrow("offline");
  const reconnected = vi.fn(async (_method: string, _params?: unknown) => ({ claims: [] }));
  await ownership("owner", "offline", reconnected).retry();
  expect(reconnected).toHaveBeenCalledWith(
    "attachments.release",
    expect.objectContaining({ ids: ["file"] }),
  );
});
it("reacquires a new generation while preserving retry of an uncertain old release", async () => {
  let offline = false;
  const request = vi.fn(async (method: string) => {
    if (offline && method === "attachments.release") throw new Error("offline");
  });
  const scope = ownership("owner", "generation", request);
  await scope.acquire("draft", ["file"]);
  const old = await scope.claimId("file");
  offline = true;
  await expect(scope.replaceDurable("draft", [])).rejects.toThrow();
  await scope.acquire("draft", ["file"]);
  expect(await scope.claimId("file")).not.toBe(old);
  offline = false;
  await scope.retry();
  expect(request).toHaveBeenLastCalledWith("attachments.release", {
    ownerId: "owner",
    claimId: old,
    ids: ["file"],
  });
  await scope.replaceDurable("draft", []);
  expect(request.mock.calls.filter(([method]) => method === "attachments.release")).toHaveLength(3);
});
it("does not release active upload jobs or release merely on abort", async () => {
  const request = vi.fn(async (_method: string, _params?: unknown) => ({ claims: [] }));
  const scope = ownership("owner", "active", request);
  scope.beginJob("submit:turn");
  await scope.acquire("submit:turn", ["file"]);
  await scope.reconcileDurable({});
  scope.finishJob("submit:turn");
  expect(request.mock.calls.filter(([method]) => method === "attachments.release")).toHaveLength(0);
  // A later authoritative durable removal can retire the abandoned upload.
  await scope.reconcileDurable({});
  expect(request.mock.calls.filter(([method]) => method === "attachments.release")).toHaveLength(1);
});
it("reconciles a claimed saved draft after restart without leaking its old upload source", async () => {
  const request = vi.fn(async (_method: string, _params?: unknown) => ({ claims: [] }));
  const owner = attachmentOwnerId("composer", "saved-shell");
  await ownership(owner, "restart", request).acquire("submit:old-job", ["file"]);
  const restored = ownership(attachmentOwnerId("composer", "saved-shell"), "restart", request);
  await restored.reconcileDurable({ draft: ["file"] });
  expect(request.mock.calls.filter(([method]) => method === "attachments.release")).toHaveLength(0);
  await restored.reconcileDurable({ draft: [] });
  expect(request).toHaveBeenLastCalledWith(
    "attachments.release",
    expect.objectContaining({ ids: ["file"] }),
  );
});
it("does not release if durable outbox persistence fails", async () => {
  const { control, wrapped } = failingStore(store);
  const request = vi.fn(async (_method: string, _params?: unknown) => ({ claims: [] }));
  const scope = ownership("owner", "quota", request, wrapped);
  await scope.acquire("draft", ["file"]);
  control.fail = true;
  await expect(scope.replaceDurable("draft", [])).rejects.toThrow("quota");
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls.filter(([method]) => method === "attachments.release")).toHaveLength(0);
});
it("never releases when the release intent write loses a conflict", async () => {
  const request = vi.fn(async (_method: string, _params?: unknown) => ({ claims: [] }));
  const first = ownership("owner", "conflict", request);
  await first.acquire("draft", ["file"]);
  const write = store.write.bind(store);
  let raced = false;
  store.write = async (key, value, version) => {
    if (!raced) {
      raced = true;
      // A concurrent writer (another window) lands between this operation's read and its CAS write.
      const winner = (await store.read<{ sources: Record<string, string[]> }>(key))!;
      await write(
        key,
        { ...winner.value, sources: { ...winner.value.sources, other: ["other-file"] } },
        winner.version,
      );
    }
    return write(key, value, version);
  };
  await expect(first.replaceDurable("draft", [])).rejects.toBeInstanceOf(DurableStoreConflictError);
  expect(request.mock.calls.filter(([method]) => method === "attachments.release")).toHaveLength(0);
  // The next operation re-reads the winner's ledger and succeeds.
  await first.replaceDurable("draft", []);
  expect(await first.sourceNames()).toEqual(["other"]);
  expect(request.mock.calls.filter(([method]) => method === "attachments.release")).toHaveLength(1);
});
it("deletes the ledger key once it is empty", async () => {
  const request = vi.fn(async (_method: string, _params?: unknown) => ({ claims: [] }));
  const scope = ownership("owner", "empty", request);
  await scope.acquire("draft", ["file"]);
  expect(await store.list("")).toHaveLength(1);
  await scope.replaceDurable("draft", []);
  expect(request).toHaveBeenLastCalledWith(
    "attachments.release",
    expect.objectContaining({ ids: ["file"] }),
  );
  expect(await store.list("")).toHaveLength(0);
});
it("resolves a cache generation even when the durable write rejects", async () => {
  const { control, wrapped } = failingStore(store);
  control.fail = true;
  const scope = ownership("owner", "cache-offline", async () => {}, wrapped);
  const generation = await scope.cacheClaimId();
  expect(generation).toEqual(expect.any(String));
  expect(await scope.cacheClaimId()).toBe(generation);
});
it("performs no store writes for attachment-free queue snapshots and keeps one generation", async () => {
  const write = vi.spyOn(store, "write");
  const scope = ownership("owner", "no-attachments", async () => {});
  const first = await scope.cacheClaimId();
  await scope.adoptClaimed("cache", [], first);
  const second = await scope.cacheClaimId();
  await scope.adoptClaimed("cache", [], second);
  expect(second).toBe(first);
  expect(write).not.toHaveBeenCalled();
  // The first snapshot with attachments persists the generation it adopted.
  await scope.adoptClaimed("cache", ["file"], second);
  expect(await scope.cacheClaimId()).toBe(first);
});
it("batches claims and releases at the protocol limit", async () => {
  const request = vi.fn(async (_method: string, _params?: unknown) => ({ claims: [] }));
  const scope = ownership("owner", "batch", request);
  await scope.acquire(
    "draft",
    Array.from({ length: 45 }, (_, index) => `id-${index}`),
  );
  await scope.replaceDurable("draft", []);
  expect(request).toHaveBeenCalledTimes(6);
  for (const [, params] of request.mock.calls)
    expect((params as { ids: string[] }).ids.length).toBeLessThanOrEqual(20);
});
it("acquires surviving references before retiring a closed window, preserving live other owners", async () => {
  const request = vi.fn(async (_method: string, _params?: unknown) => ({ claims: [] }));
  const old = ownedScope(
    "machine-retire",
    JSON.stringify(["composer", "shell", "closed"]),
    request,
  );
  const other = ownedScope(
    "machine-retire",
    JSON.stringify(["composer", "shell", "other"]),
    request,
  );
  await old.acquire("draft", ["file"]);
  await other.acquire("draft", ["file"]);
  windows.live = ["main", "other"];
  const current = ownedScope("machine-retire", attachmentOwnerId("composer", "shell"), request);
  // The retiring ledger is found through the store listing, not an in-memory registry.
  expect(
    await attachmentOwnershipSourceNames("machine-retire", "host", current.ownerId, store),
  ).toEqual(["draft"]);
  await retireClosedAttachmentOwners(
    "machine-retire",
    "host",
    current,
    { draft: ["file"] },
    request,
    store,
  );
  const calls = request.mock.calls as unknown as Array<[string, { ownerId?: string }]>;
  const inventory = calls.findIndex(
    ([method, params]) => method === "attachments.claims" && params.ownerId === old.ownerId,
  );
  const claim = calls.findIndex(
    ([method, params]) => method === "attachments.claim" && params.ownerId === current.ownerId,
  );
  const release = calls.findIndex(([method]) => method === "attachments.release");
  // The retiring owner's Host claims are read, then adopted, before anything is released.
  expect(inventory).toBeGreaterThanOrEqual(0);
  expect(claim).toBeGreaterThan(inventory);
  expect(release).toBeGreaterThan(claim);
  const releases = request.mock.calls.filter(([method]) => method === "attachments.release");
  expect(releases).toHaveLength(1);
  expect(releases[0][1]).toEqual(expect.objectContaining({ ownerId: old.ownerId }));
  // The retired owner's emptied ledger is deleted; the other live owner's and the current one's remain.
  expect(await store.list("")).toHaveLength(2);
});
it("rotates a queue snapshot generation before a fresh get while an old release is delayed", async () => {
  let finish!: () => void;
  const request = vi.fn(async (method: string) => {
    if (method === "attachments.release")
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
  });
  const scope = ownership("owner", "queue-generation", request);
  const old = await scope.cacheClaimId();
  await scope.adoptClaimed("cache", ["file"], old);
  const releasing = scope.replaceDurable("cache", []);
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  const fresh = await scope.cacheClaimId();
  expect(fresh).not.toBe(old);
  const adopted = scope.adoptClaimed("cache", ["file"], fresh);
  finish();
  await releasing;
  await adopted;
  expect(await scope.claimId("file")).toBe(fresh);
  expect(request).toHaveBeenCalledWith("attachments.release", {
    ownerId: "owner",
    claimId: old,
    ids: ["file"],
  });
});
it("repairs a host claim created before a lost queue response was adopted locally", async () => {
  const old = ownership("owner", "lost-response", async () => {});
  const claimId = await old.cacheClaimId();
  const request = vi.fn(async (method: string) =>
    method === "attachments.claims" ? { claims: [{ id: "orphan", claimId }] } : {},
  );
  const restored = ownership("owner", "lost-response", request);
  await restored.reconcileDurable({});
  expect(request).toHaveBeenLastCalledWith("attachments.release", {
    ownerId: "owner",
    claimId,
    ids: ["orphan"],
  });
});
it("reclaims referenced bytes before retiring a phantom older generation", async () => {
  const request = vi.fn(async (method: string) =>
    method === "attachments.claims"
      ? { claims: [{ id: "retained", claimId: "unknown-old-generation" }] }
      : {},
  );
  const scope = ownership("owner", "repair-live", request);
  await scope.reconcileDurable({ draft: ["retained"] });
  expect(request.mock.calls.map(([method]) => method)).toEqual([
    "attachments.claim",
    "attachments.claims",
    "attachments.release",
  ]);
  expect(request).toHaveBeenLastCalledWith("attachments.release", {
    ownerId: "owner",
    claimId: "unknown-old-generation",
    ids: ["retained"],
  });
});
it("pages through host claims and bounds orphan releases to twenty IDs", async () => {
  let pages = 0;
  const request = vi.fn(async (method: string) => {
    if (method !== "attachments.claims") return {};
    pages++;
    return pages === 1
      ? {
          claims: Array.from({ length: 200 }, (_, index) => ({
            id: `file-${index}`,
            claimId: "old",
          })),
          next: { id: "file-199", claimId: "old" },
        }
      : { claims: [{ id: "last", claimId: "old" }] };
  });
  await ownership("owner", "paged", request).reconcileDurable({});
  const releases = request.mock.calls.filter(([method]) => method === "attachments.release");
  expect(pages).toBe(2);
  expect(releases).toHaveLength(11);
});
