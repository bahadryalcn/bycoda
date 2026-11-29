import { beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ invoke: vi.fn(), tauri: true }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => native.tauri, invoke: native.invoke }));

import {
  createMemoryDurableStore,
  DurableStoreConflictError,
  durableClientStore,
  purgeLegacyClientStorage,
} from "./durableClientStore";

beforeEach(() => {
  native.invoke.mockReset();
  native.tauri = true;
});

describe("memory store", () => {
  it("creates only when the key is absent and updates only at the current version", async () => {
    const store = createMemoryDurableStore();
    const v1 = await store.write("a", { n: 1 }, undefined);
    expect(await store.read("a")).toEqual({ value: { n: 1 }, version: v1 });
    await expect(store.write("a", { n: 2 }, undefined)).rejects.toBeInstanceOf(
      DurableStoreConflictError,
    );
    const v2 = await store.write("a", { n: 2 }, v1);
    expect(v2).not.toBe(v1);
    await expect(store.write("a", { n: 3 }, v1)).rejects.toBeInstanceOf(DurableStoreConflictError);
    expect((await store.read<{ n: number }>("a"))?.value.n).toBe(2);
  });

  it("deletes with null, then allows a fresh create", async () => {
    const store = createMemoryDurableStore();
    const v1 = await store.write("a", 1, undefined);
    await expect(store.write("a", null, 99)).rejects.toBeInstanceOf(DurableStoreConflictError);
    expect(await store.write("a", null, v1)).toBeUndefined();
    expect(await store.read("a")).toBeUndefined();
    expect(await store.list("")).toEqual([]);
    expect(await store.write("a", 2, undefined)).toBeDefined();
    expect(await store.write("missing", null, undefined)).toBeUndefined();
  });

  it("lists live entries by prefix in key order", async () => {
    const store = createMemoryDurableStore();
    await store.write("q:2", "b", undefined);
    await store.write("q:1", "a", undefined);
    await store.write("other", "x", undefined);
    const gone = await store.write("q:3", "c", undefined);
    await store.write("q:3", null, gone);
    expect((await store.list("q:")).map((entry) => [entry.key, entry.value])).toEqual([
      ["q:1", "a"],
      ["q:2", "b"],
    ]);
  });

  it("does not alias stored values", async () => {
    const store = createMemoryDurableStore();
    const value = { items: [1] };
    await store.write("a", value, undefined);
    value.items.push(2);
    expect((await store.read<typeof value>("a"))?.value.items).toEqual([1]);
  });

  it("keeps one store per scope outside Tauri", async () => {
    native.tauri = false;
    await durableClientStore("shared-queue.v3").write("k", 1, undefined);
    expect(await durableClientStore("shared-queue.v3").read("k")).toBeDefined();
    expect(await durableClientStore("attachment-ownership.v2").read("k")).toBeUndefined();
  });
});

describe("native store", () => {
  const scope = "shared-queue.v3";

  it("reads a key and treats a tombstone as absent", async () => {
    native.invoke.mockResolvedValue({
      revision: 3,
      entries: [{ key: "k", version: 4, value: null }],
    });
    expect(await durableClientStore(scope).read("k")).toBeUndefined();
    expect(native.invoke).toHaveBeenCalledWith("canonical_store_read", { scope, keys: ["k"] });
  });

  it("writes with a version check and a fresh operation id", async () => {
    native.invoke.mockImplementation(async (command: string) => {
      if (command === "canonical_store_page_token") return "page-1";
      return { applied: true, entries: [{ key: "k", version: 8, value: null }] };
    });
    const store = durableClientStore(scope);
    expect(await store.write("k", { a: 1 }, 7)).toBe(8);
    await store.write("k", { a: 2 }, 8);
    const calls = native.invoke.mock.calls.filter(
      ([command]) => command === "canonical_store_transaction",
    );
    expect(calls[0][1]).toMatchObject({
      scope,
      pageToken: "page-1",
      checks: [{ key: "k", version: 7 }],
      writes: [{ key: "k", value: { a: 1 } }],
      legacy: [],
      expectedRevision: null,
      claim: null,
    });
    expect(calls[0][1].operationId).not.toBe(calls[1][1].operationId);
  });

  it("checks a tombstone version for must-not-exist and skips deleting an absent key", async () => {
    let row: { key: string; version: number; value: unknown } | undefined = {
      key: "k",
      version: 5,
      value: null,
    };
    native.invoke.mockImplementation(async (command: string) => {
      if (command === "canonical_store_page_token") return "page-1";
      if (command === "canonical_store_read") return { revision: 1, entries: row ? [row] : [] };
      return { applied: true, entries: [{ key: "k", version: 6, value: null }] };
    });
    const store = durableClientStore(scope);
    expect(await store.write("k", 1, undefined)).toBe(6);
    expect(native.invoke).toHaveBeenCalledWith(
      "canonical_store_transaction",
      expect.objectContaining({ checks: [{ key: "k", version: 5 }] }),
    );
    row = undefined;
    native.invoke.mockClear();
    expect(await store.write("k", null, undefined)).toBeUndefined();
    expect(native.invoke).not.toHaveBeenCalledWith(
      "canonical_store_transaction",
      expect.anything(),
    );
    await store.write("k", 1, undefined);
    expect(native.invoke).toHaveBeenCalledWith(
      "canonical_store_transaction",
      expect.objectContaining({ checks: [{ key: "k", version: null }] }),
    );
  });

  it("throws a conflict for must-not-exist when the row is live, without writing", async () => {
    native.invoke.mockImplementation(async (command: string) => {
      if (command === "canonical_store_read")
        return { revision: 1, entries: [{ key: "k", version: 5, value: { a: 1 } }] };
      return { applied: true, entries: [] };
    });
    await expect(durableClientStore(scope).write("k", { a: 2 }, undefined)).rejects.toBeInstanceOf(
      DurableStoreConflictError,
    );
    expect(native.invoke).not.toHaveBeenCalledWith(
      "canonical_store_transaction",
      expect.anything(),
    );
  });

  it("maps a rejected check to a conflict and a delete to an undefined version", async () => {
    native.invoke.mockImplementation(async (command: string) => {
      if (command === "canonical_store_page_token") return "page-1";
      return { applied: false, entries: [] };
    });
    await expect(durableClientStore(scope).write("k", 1, 2)).rejects.toBeInstanceOf(
      DurableStoreConflictError,
    );
    native.invoke.mockImplementation(async (command: string) =>
      command === "canonical_store_page_token"
        ? "page-1"
        : { applied: true, entries: [{ key: "k", version: 3, value: null }] },
    );
    expect(await durableClientStore(scope).write("k", null, 2)).toBeUndefined();
  });

  it("reconciles a thrown transaction through its receipt and never invents success", async () => {
    let receipt: unknown = { applied: true, entries: [{ key: "k", version: 4, value: null }] };
    native.invoke.mockImplementation(async (command: string) => {
      if (command === "canonical_store_page_token") return "page-1";
      if (command === "canonical_store_receipt") return receipt;
      throw new Error("ipc lost");
    });
    const store = durableClientStore(scope);
    expect(await store.write("k", 1, 3)).toBe(4);
    expect(native.invoke).toHaveBeenCalledWith("canonical_store_receipt", {
      scope,
      operationId: expect.any(String),
    });
    receipt = null;
    await expect(store.write("k", 1, 3)).rejects.toThrow("ipc lost");
    receipt = { applied: false, entries: [] };
    await expect(store.write("k", 1, 3)).rejects.toBeInstanceOf(DurableStoreConflictError);
  });

  it("lists with bounded pages at a fixed revision and hides tombstones", async () => {
    const pages: Array<Record<string, unknown>> = [];
    native.invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
      expect(command).toBe("canonical_store_list_bounded");
      pages.push(args);
      return args.after === null
        ? {
            revision: 9,
            hasMore: true,
            entries: [
              { key: "q:1", version: 1, value: "a" },
              { key: "q:2", version: 2, value: null },
            ],
          }
        : { revision: 9, hasMore: false, entries: [{ key: "q:3", version: 1, value: "c" }] };
    });
    expect(await durableClientStore(scope).list("q:")).toEqual([
      { key: "q:1", value: "a", version: 1 },
      { key: "q:3", value: "c", version: 1 },
    ]);
    expect(pages[0]).toEqual({
      scope,
      prefix: "q:",
      after: null,
      limit: 128,
      maxBytes: 2 * 1024 * 1024,
      expectedRevision: null,
    });
    expect(pages[1]).toMatchObject({ after: "q:2", expectedRevision: 9 });
  });

  it("restarts a scan that went stale and rejects oversized records", async () => {
    let stale = true;
    native.invoke.mockImplementation(async () => {
      if (stale) {
        stale = false;
        throw "CANONICAL_LIST_STALE";
      }
      return { revision: 2, hasMore: false, entries: [{ key: "q:1", version: 1, value: 1 }] };
    });
    expect(await durableClientStore(scope).list("q:")).toHaveLength(1);
    native.invoke.mockResolvedValue({
      revision: 2,
      entries: [],
      oversized: { key: "q:big", version: 1, bytes: 3_000_000 },
    });
    await expect(durableClientStore(scope).list("q:")).rejects.toThrow("q:big");
  });
});

describe("purgeLegacyClientStorage", () => {
  it("removes only the three legacy families", () => {
    const keys = new Map<string, string>();
    const storage = {
      get length() {
        return keys.size;
      },
      key: (index: number) => [...keys.keys()][index] ?? null,
      removeItem: (key: string) => void keys.delete(key),
    } as unknown as Storage;
    for (const key of [
      'bycoda:shared-queue:v1:["a"]',
      'bycoda:shared-queue:v2:["a"]:send',
      'bycoda:shared-queue:v2:["a"]:adopted',
      'bycoda:attachment-ownership:v1:["a"]',
      "bycoda:shared-queue:v3:keep",
      "bycoda:attachment-ownership:v2:keep",
      "bycoda:other",
    ])
      keys.set(key, "x");
    purgeLegacyClientStorage(storage);
    expect([...keys.keys()]).toEqual([
      "bycoda:shared-queue:v3:keep",
      "bycoda:attachment-ownership:v2:keep",
      "bycoda:other",
    ]);
  });

  it("tolerates a missing storage", () => {
    expect(() => purgeLegacyClientStorage(undefined)).not.toThrow();
  });
});
