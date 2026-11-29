import { describe, expect, it } from "vitest";

import {
  createMemoryDurableStore,
  DurableStoreConflictError,
  durableClientStore,
  purgeLegacyClientStorage,
} from "./durableClientStore";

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

  it("keeps one store per scope", async () => {
    await durableClientStore("shared-queue.v3").write("k", 1, undefined);
    expect(await durableClientStore("shared-queue.v3").read("k")).toBeDefined();
    expect(await durableClientStore("attachment-ownership.v2").read("k")).toBeUndefined();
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
