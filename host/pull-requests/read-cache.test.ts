import { afterEach, describe, expect, it, vi } from "vitest";
import { HostStore } from "../store";
import { PullRequestStorage } from "./pull-request-storage";
import {
  CACHE_RETENTION_MS,
  ENDED_DETAIL_TTL_MS,
  PullRequestReadCache,
  STALE_FALLBACK_MS,
  cacheKey,
  withStale,
} from "./read-cache";

const ref = { host: "github.com" as const, repo: "acme/app", number: 7 };
const other = { ...ref, number: 8 };

const stores: HostStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
});

function setup(options: { memoryEntries?: number; memoryChars?: number } = {}) {
  const store = new HostStore(":memory:");
  stores.push(store);
  const storage = new PullRequestStorage(store);
  const clock = { now: 1_000_000 };
  const errors: unknown[] = [];
  const make = () =>
    new PullRequestReadCache({
      storage,
      now: () => clock.now,
      onError: (error) => errors.push(error),
      ...options,
    });
  return { storage, clock, errors, cache: make(), make };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe("pull request read cache", () => {
  it("answers from the cache within the time to live and reads again after it", async () => {
    const { cache, clock } = setup();
    const load = vi.fn(async () => ({ value: { title: `read ${load.mock.calls.length}` } }));
    expect((await cache.read({ ref, part: "snapshot", load })).value.title).toBe("read 1");
    clock.now += 29_000;
    expect((await cache.read({ ref, part: "snapshot", load })).value.title).toBe("read 1");
    clock.now += 2_000;
    expect((await cache.read({ ref, part: "snapshot", load })).value.title).toBe("read 2");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("keeps merged and closed details and snapshots for ten minutes and honours a loader's ttl", async () => {
    const { cache, clock } = setup();
    const detail = vi.fn(async () => ({ value: { state: "merged" } }));
    await cache.read({ ref, part: "detail", load: detail });
    clock.now += ENDED_DETAIL_TTL_MS - 1;
    await cache.read({ ref, part: "detail", load: detail });
    expect(detail).toHaveBeenCalledTimes(1);
    const snapshot = vi.fn(async () => ({ value: { state: "closed" } }));
    await cache.read({ ref: other, part: "snapshot", load: snapshot });
    clock.now += ENDED_DETAIL_TTL_MS - 1;
    await cache.read({ ref: other, part: "snapshot", load: snapshot });
    expect(snapshot).toHaveBeenCalledTimes(1);
    const log = vi.fn(async () => ({ value: "done", ttlMs: 3_600_000 }));
    await cache.read({ ref, part: "log", variant: "42", load: log });
    clock.now += 3_599_000;
    await cache.read({ ref, part: "log", variant: "42", load: log });
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("coalesces concurrent reads of one key, and fresh reads join a read in flight", async () => {
    const { cache } = setup();
    const gate = deferred<{ value: number }>();
    const load = vi.fn(() => gate.promise);
    expect(cache.isInFlight(ref, "checks")).toBe(false);
    const first = cache.read({ ref, part: "checks", load });
    const second = cache.read({ ref, part: "checks", load });
    const fresh = cache.read({ ref, part: "checks", fresh: true, load });
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    expect(cache.isInFlight(ref, "checks")).toBe(true);
    gate.resolve({ value: 3 });
    expect((await Promise.all([first, second, fresh])).map((read) => read.value)).toEqual([
      3, 3, 3,
    ]);
    expect(cache.isInFlight(ref, "checks")).toBe(false);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("bypasses a valid entry for a fresh read", async () => {
    const { cache } = setup();
    let count = 0;
    const load = async () => ({ value: ++count });
    await cache.read({ ref, part: "activity", load });
    expect((await cache.read({ ref, part: "activity", load })).value).toBe(1);
    expect((await cache.read({ ref, part: "activity", fresh: true, load })).value).toBe(2);
  });

  it("shares one request but never reports a stale fallback to a fresh caller", async () => {
    const { cache, clock } = setup();
    await cache.read({ ref, part: "snapshot", load: async () => ({ value: 1 }) });
    clock.now += 60_000;
    const gate = deferred<{ value: number }>();
    const load = vi.fn(() => gate.promise);
    const ordinary = cache.read({ ref, part: "snapshot", load });
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    const fresh = cache.read({ ref, part: "snapshot", fresh: true, load });
    gate.reject(new Error("offline"));
    await expect(fresh).rejects.toThrow("offline");
    await expect(ordinary).resolves.toMatchObject({ value: 1, stale: true });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("answers a failed read with a value up to ten minutes old, marked stale, unless fresh", async () => {
    const { cache, clock } = setup();
    await cache.read({ ref, part: "snapshot", load: async () => ({ value: { title: "a" } }) });
    clock.now += STALE_FALLBACK_MS;
    const failing = async (): Promise<{ value: { title: string } }> => {
      throw new Error("PULL_REQUEST_NETWORK: offline");
    };
    const read = await cache.read({ ref, part: "snapshot", load: failing });
    expect(read).toMatchObject({ stale: true, value: { title: "a" } });
    expect(withStale(read)).toEqual({ title: "a", stale: true });
    await expect(cache.read({ ref, part: "snapshot", fresh: true, load: failing })).rejects.toThrow(
      "PULL_REQUEST_NETWORK",
    );
    await expect(
      cache.read({ ref, part: "snapshot", allowStale: false, load: failing }),
    ).rejects.toThrow("PULL_REQUEST_NETWORK");
    clock.now += 1;
    await expect(cache.read({ ref, part: "snapshot", load: failing })).rejects.toThrow(
      "PULL_REQUEST_NETWORK",
    );
  });

  it("passes the stored etag and head to the loader", async () => {
    const { cache, clock } = setup();
    await cache.read({
      ref,
      part: "checks",
      load: async () => ({ value: [1], etag: 'W/"e1"', headSha: "abc" }),
    });
    clock.now += 60_000;
    const load = vi.fn(async () => ({ value: [2] }));
    await cache.read({ ref, part: "checks", load });
    expect(load).toHaveBeenCalledWith({
      value: [1],
      etag: 'W/"e1"',
      headSha: "abc",
      fetchedAt: 1_000_000,
    });
  });

  it("expires one pull request's parts and keeps a read that raced the change out", async () => {
    const { cache } = setup();
    const gate = deferred<{ value: string }>();
    const racing = cache.read({ ref, part: "detail", load: () => gate.promise });
    await cache.read({ ref: other, part: "detail", load: async () => ({ value: "other" }) });
    await cache.invalidate(ref);
    gate.resolve({ value: "before the change" });
    expect((await racing).value).toBe("before the change");
    const load = vi.fn(async () => ({ value: "after" }));
    expect((await cache.read({ ref, part: "detail", load })).value).toBe("after");
    expect(load).toHaveBeenCalledTimes(1);
    const untouched = vi.fn(async () => ({ value: "again" }));
    expect((await cache.read({ ref: other, part: "detail", load: untouched })).value).toBe("other");
    // The expired value still serves the stale fallback.
    await cache.invalidate(ref, ["detail"]);
    const failed = await cache.read({
      ref,
      part: "detail",
      load: async () => {
        throw new Error("down");
      },
    });
    expect(failed).toMatchObject({ value: "after", stale: true });
  });

  it("persists small parts in SQLite for the next Host process, but not diffs", async () => {
    const { cache, make, storage } = setup();
    await cache.read({ ref, part: "snapshot", load: async () => ({ value: { n: 1 } }) });
    await cache.read({
      ref,
      part: "diff",
      variant: "a..b",
      load: async () => ({ value: "patch" }),
    });
    await cache.flush();
    expect(await storage.cacheRow(cacheKey(ref, "snapshot"))).toMatchObject({
      part: "snapshot",
      payload: { n: 1 },
    });
    expect(await storage.cacheRow(cacheKey(ref, "diff", "a..b"))).toBeUndefined();
    const next = make();
    const load = vi.fn(async () => ({ value: { n: 2 } }));
    expect((await next.read({ ref, part: "snapshot", load })).value).toEqual({ n: 1 });
    expect(load).not.toHaveBeenCalled();
    expect(await next.cached(ref, "diff", "a..b")).toBeUndefined();
  });

  it("evicts memory parts by count and by size, least recently used first", async () => {
    const { cache } = setup({ memoryEntries: 2, memoryChars: 30 });
    const put = (variant: string, value: string) =>
      cache.read({ ref, part: "diff", variant, load: async () => ({ value }) });
    await put("a", "1");
    await put("b", "2");
    await cache.cached(ref, "diff", "a");
    await put("c", "3");
    expect(await cache.cached(ref, "diff", "b")).toBeUndefined();
    expect(await cache.cached(ref, "diff", "a")).toBeDefined();
    await put("big", "x".repeat(26));
    expect(await cache.cached(ref, "diff", "a")).toBeUndefined();
    expect(await cache.cached(ref, "diff", "c")).toBeUndefined();
    await put("huge", "x".repeat(40));
    expect(await cache.cached(ref, "diff", "huge")).toBeUndefined();
    expect(await cache.cached(ref, "diff", "big")).toBeDefined();
  });

  it("prunes persisted rows older than a day", async () => {
    const { cache, clock, make, storage } = setup();
    await cache.read({ ref, part: "snapshot", load: async () => ({ value: 1 }) });
    clock.now += CACHE_RETENTION_MS - 1_000;
    await cache.read({ ref: other, part: "snapshot", load: async () => ({ value: 2 }) });
    await cache.flush();
    clock.now += 2_000;
    expect(await cache.prune()).toBe(1);
    expect(await storage.cacheRow(cacheKey(ref, "snapshot"))).toBeUndefined();
    expect(await make().cached(other, "snapshot")).toMatchObject({ value: 2 });
  });

  it("reports a failed SQLite write without failing the read", async () => {
    const { storage, errors } = setup();
    const cache = new PullRequestReadCache({
      storage: {
        cacheRow: async () => undefined,
        putCacheRow: async () => {
          throw new Error("disk full");
        },
        expireCache: storage.expireCache.bind(storage),
        pruneCache: storage.pruneCache.bind(storage),
      },
      onError: (error) => errors.push(error),
    });
    expect(
      (await cache.read({ ref, part: "snapshot", load: async () => ({ value: 1 }) })).value,
    ).toBe(1);
    await cache.flush();
    expect(String(errors[0])).toContain("disk full");
  });
});
