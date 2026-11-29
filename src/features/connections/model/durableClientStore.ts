/**
 * Durable client-side key/value store for queue and ledger records. Native builds use the
 * canonical SQLite store (no shared localStorage quota); other runtimes use an in-memory store.
 * The native store has no row delete: a delete writes a null value that keeps its version, so
 * a "must not exist" write checks against that tombstone version instead of an absent row.
 */
import { invoke, isTauri } from "@tauri-apps/api/core";
import { errorText } from "../../../shared/lib/errors";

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

/** Same CAS and tombstone semantics as the native store, for tests and non-Tauri runtimes. */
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

type NativeEntry = { key: string; version: number; value: unknown };
type NativeSnapshot = { entries: NativeEntry[]; revision: number };
type NativePage = NativeSnapshot & { hasMore?: boolean; oversized?: { key: string } | null };
type NativeOutcome = { applied: boolean; entries: NativeEntry[] };

const LIST_LIMIT = 128;
const LIST_MAX_BYTES = 2 * 1024 * 1024;
const LIST_RESTARTS = 5;

let pageToken: Promise<string> | undefined;
function nativePageToken(): Promise<string> {
  return (pageToken ??= invoke<string>("canonical_store_page_token").catch((error: unknown) => {
    pageToken = undefined;
    throw error;
  }));
}

function createNativeDurableStore(scope: DurableScope): DurableClientStore {
  const readRow = async (key: string): Promise<NativeEntry | undefined> => {
    const snapshot = await invoke<NativeSnapshot>("canonical_store_read", { scope, keys: [key] });
    return snapshot.entries.find((entry) => entry.key === key);
  };

  /** One bounded scan at a fixed revision; null when the data changed mid-scan. */
  const scan = async (prefix: string): Promise<NativeEntry[] | null> => {
    const entries: NativeEntry[] = [];
    let after: string | null = null;
    let revision: number | null = null;
    for (;;) {
      let page: NativePage;
      try {
        page = await invoke<NativePage>("canonical_store_list_bounded", {
          scope,
          prefix,
          after,
          limit: LIST_LIMIT,
          maxBytes: LIST_MAX_BYTES,
          expectedRevision: revision,
        });
      } catch (cause) {
        if (errorText(cause) === "CANONICAL_LIST_STALE") return null;
        throw cause;
      }
      if (page.oversized)
        throw new Error(`Stored record ${page.oversized.key} is too large to read safely.`);
      revision = page.revision;
      entries.push(...page.entries);
      if (!page.hasMore || !page.entries.length) return entries;
      after = page.entries[page.entries.length - 1].key;
    }
  };

  return {
    async read<T>(key: string) {
      const row = await readRow(key);
      return row && row.value !== null && row.value !== undefined
        ? { value: row.value as T, version: row.version }
        : undefined;
    },
    async write<T>(key: string, value: T | null, expectedVersion: DurableVersion | undefined) {
      let check = expectedVersion;
      if (check === undefined) {
        const row = await readRow(key);
        if (!row && value === null) return undefined;
        // "Must not exist": a live row is a conflict; only a tombstone's version may be replaced.
        if (row && row.value !== null && row.value !== undefined)
          throw new DurableStoreConflictError(`${key} already exists.`);
        check = row?.version;
      }
      const operationId = crypto.randomUUID();
      const args = {
        scope,
        operationId,
        pageToken: await nativePageToken(),
        checks: [{ key, version: check ?? null }],
        writes: [{ key, value }],
        legacy: [],
        expectedRevision: null,
        claim: null,
      };
      let outcome: NativeOutcome;
      try {
        outcome = await invoke<NativeOutcome>("canonical_store_transaction", args);
      } catch (cause) {
        // The invoke may have committed before failing; only a stored receipt proves the outcome.
        const receipt = await invoke<NativeOutcome | null>("canonical_store_receipt", {
          scope,
          operationId,
        }).catch(() => null);
        if (!receipt) throw cause;
        outcome = receipt;
      }
      if (!outcome.applied) throw new DurableStoreConflictError(`${key} changed.`);
      if (value === null) return undefined;
      return outcome.entries.find((entry) => entry.key === key)?.version;
    },
    async list<T>(prefix: string) {
      for (let attempt = 0; attempt < LIST_RESTARTS; attempt++) {
        const entries = await scan(prefix);
        if (entries)
          return entries
            .filter((entry) => entry.value !== null && entry.value !== undefined)
            .map((entry) => ({ key: entry.key, value: entry.value as T, version: entry.version }));
      }
      throw new DurableStoreConflictError(`${prefix} kept changing while it was read.`);
    },
  };
}

const memoryStores = new Map<DurableScope, DurableClientStore>();

/** Tests only: forget every per-scope in-memory store so state never leaks between tests. */
export function resetDurableClientStoresForTests(): void {
  memoryStores.clear();
}

/** Native canonical store inside Tauri; a per-scope in-memory store elsewhere. */
export function durableClientStore(scope: DurableScope): DurableClientStore {
  if (isTauri()) return createNativeDurableStore(scope);
  let store = memoryStores.get(scope);
  if (!store) {
    store = createMemoryDurableStore();
    memoryStores.set(scope, store);
  }
  return store;
}
