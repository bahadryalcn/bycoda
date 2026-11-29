/**
 * Client-side key/value store for queue and ledger records. The Host owns every durable record
 * now, so this window keeps these working copies in memory. A delete writes a null value that
 * keeps its version, so a "must not exist" write checks against that tombstone version instead
 * of an absent row.
 */

export type DurableScope = "shared-queue.v3" | "attachment-ownership.v2";
/** Opaque to callers; compare only by passing it back to `write`. */
export type DurableVersion = number;
export type DurableEntry<T> = { value: T; version: DurableVersion };

/** A compare-and-set lost a race; re-read and re-apply the change. */
export class DurableStoreConflictError extends Error {}

export interface DurableClientStore {
  read<T>(key: string): Promise<DurableEntry<T> | undefined>;
  /**
   * `value` null deletes. `expectedVersion` undefined means the key must not exist.
   * Throws DurableStoreConflictError on a CAS miss. Returns the new version (undefined after a delete).
   */
  write<T>(
    key: string,
    value: T | null,
    expectedVersion: DurableVersion | undefined,
  ): Promise<DurableVersion | undefined>;
  /** Every live entry whose key starts with `prefix`, ordered by key. */
  list<T>(prefix: string): Promise<Array<{ key: string } & DurableEntry<T>>>;
}

const LEGACY_PREFIXES = [
  "bycoda:shared-queue:v1:",
  "bycoda:shared-queue:v2:",
  "bycoda:attachment-ownership:v1:",
];

/** Old localStorage records are never read again; drop them to free the origin quota. */
export function purgeLegacyClientStorage(
  storage: Storage | undefined = typeof localStorage === "undefined" ? undefined : localStorage,
): void {
  if (!storage) return;
  const stale: string[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (key !== null && LEGACY_PREFIXES.some((prefix) => key.startsWith(prefix))) stale.push(key);
  }
  for (const key of stale) storage.removeItem(key);
}

type Row = { value: unknown; version: number };

/** Compare-and-set store with tombstones, held in memory. */
export function createMemoryDurableStore(): DurableClientStore {
  const rows = new Map<string, Row>();
  const live = (key: string) => {
    const row = rows.get(key);
    return row && row.value !== null ? row : undefined;
  };
  return {
    async read<T>(key: string) {
      const row = live(key);
      return row ? { value: structuredClone(row.value) as T, version: row.version } : undefined;
    },
    async write<T>(key: string, value: T | null, expectedVersion: DurableVersion | undefined) {
      const row = rows.get(key);
      // A tombstone is "absent" to the caller but keeps its version for the check.
      const current = row && row.value !== null ? row.version : undefined;
      if (current !== expectedVersion) throw new DurableStoreConflictError(`${key} changed.`);
      if (value === null && !row) return undefined;
      const version = (row?.version ?? 0) + 1;
      rows.set(key, { value: value === null ? null : structuredClone(value), version });
      return value === null ? undefined : version;
    },
    async list<T>(prefix: string) {
      return [...rows.keys()]
        .filter((key) => key.startsWith(prefix) && live(key))
        .sort()
        .map((key) => {
          const row = live(key) as Row;
          return { key, value: structuredClone(row.value) as T, version: row.version };
        });
    },
  };
}

const memoryStores = new Map<DurableScope, DurableClientStore>();

/** Tests only: forget every per-scope in-memory store so state never leaks between tests. */
export function resetDurableClientStoresForTests(): void {
  memoryStores.clear();
}

/** One in-memory store per scope. */
export function durableClientStore(scope: DurableScope): DurableClientStore {
  let store = memoryStores.get(scope);
  if (!store) {
    store = createMemoryDurableStore();
    memoryStores.set(scope, store);
  }
  return store;
}
