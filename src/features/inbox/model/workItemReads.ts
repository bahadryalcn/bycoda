import { isReadFresh } from "../../../shared/lib/readPolicy";
import { boundedGet, boundedSet, createStore } from "../../../shared/lib/store";
import { monotonicNow } from "../../../shared/lib/time/timestamps";

/**
 * Read options for one work item resource. A cached answer is reused only when the caller names
 * the list revision (`updatedAt`) it was read for, that revision is unchanged and the answer is
 * younger than `maxAgeMs`; without a revision every call reads again. `force` skips reuse and any
 * pending read.
 */
export type WorkItemReadOptions = { updatedAt?: string; maxAgeMs?: number; force?: boolean };

type Entry<T> = { value: T; at: number; updatedAt?: string };
type Pending<T> = { promise: Promise<T>; updatedAt?: string };

/**
 * Bounded per-resource cache shared by the work item providers. Concurrent reads of one key and
 * revision share a promise; a read that was superseded (forced read, mutation or clear) never
 * writes its answer, so a late completion cannot bring back data the user already moved past.
 * The success time is set only by a successful read; a failure leaves the older answer as is.
 */
export function createWorkItemReads<T>(
  options: { limit?: number; weigh?: (value: T) => number; maxWeight?: number } = {},
) {
  const limit = options.limit ?? 128;
  const cache = new Map<string, Entry<T>>();
  const pending = new Map<string, Pending<T>>();

  function trim() {
    const { weigh, maxWeight } = options;
    if (!weigh || maxWeight === undefined) return;
    let total = 0;
    for (const entry of cache.values()) total += weigh(entry.value);
    for (const [key, entry] of cache) {
      // The newest answer always stays.
      if (total <= maxWeight || cache.size <= 1) break;
      total -= weigh(entry.value);
      cache.delete(key);
    }
  }

  return {
    peek(key: string): T | null {
      return boundedGet(cache, key)?.value ?? null;
    },
    read(key: string, load: () => Promise<T>, read: WorkItemReadOptions = {}): Promise<T> {
      const { updatedAt, maxAgeMs, force } = read;
      if (force) {
        cache.delete(key);
        pending.delete(key);
      }
      const cached = boundedGet(cache, key);
      if (
        cached &&
        updatedAt &&
        cached.updatedAt === updatedAt &&
        isReadFresh(cached.at, maxAgeMs ?? 0)
      )
        return Promise.resolve(cached.value);
      const current = pending.get(key);
      if (current && current.updatedAt === updatedAt) return current.promise;
      // The provider call starts now, not on a later tick, so callers see it at once.
      let started: Promise<T>;
      try {
        started = Promise.resolve(load());
      } catch (reason) {
        started = Promise.reject(reason);
      }
      const promise: Promise<T> = started
        .then((value) => {
          if (pending.get(key)?.promise === promise) {
            boundedSet(cache, key, { value, at: monotonicNow(), updatedAt }, limit);
            trim();
          }
          return value;
        })
        .finally(() => {
          if (pending.get(key)?.promise === promise) pending.delete(key);
        });
      pending.set(key, { promise, updatedAt });
      return promise;
    },
    /** Drops one resource and supersedes its pending read. */
    invalidate(key: string) {
      cache.delete(key);
      pending.delete(key);
    },
    clear() {
      cache.clear();
      pending.clear();
    },
  };
}

const mutations = createStore({
  onError: () => {
    /* A listener cannot fail the mutation that already succeeded. */
  },
});

/**
 * Called after any successful write to a provider (comment, transition, move). The Inbox list
 * cache listens and treats every list as due, so the next read shows the change.
 */
export function noteWorkItemMutation() {
  mutations.notify();
}

export function subscribeWorkItemMutations(listener: () => void): () => void {
  return mutations.subscribe(listener);
}
