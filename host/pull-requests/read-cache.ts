import type { PullRequestRef } from "../../src/shared/model/host-contracts/pull-requests";
import { pullRequestKey } from "./pull-request-ref";
import type { CacheRow, PullRequestStorage } from "./pull-request-storage";

/** Small parts persist in SQLite; diffs, logs and per-viewer lists stay in memory. */
export type CachePart =
  | "snapshot"
  | "detail"
  | "checks"
  | "activity"
  | "filesViewed"
  | "diff"
  | "log"
  | "viewer"
  | "candidates";

const PERSISTED_PARTS: ReadonlySet<CachePart> = new Set([
  "snapshot",
  "detail",
  "checks",
  "activity",
  "filesViewed",
]);
export const ALL_CACHE_PARTS: readonly CachePart[] = [
  "snapshot",
  "detail",
  "checks",
  "activity",
  "filesViewed",
  "diff",
  "log",
  "viewer",
  "candidates",
];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Default time to live per part. Callers pass `ttlMs` where it depends on the value (logs). */
export const CACHE_TTL_MS: Record<CachePart, number> = {
  snapshot: 30_000,
  detail: MINUTE,
  checks: 15_000,
  activity: MINUTE,
  filesViewed: 15_000,
  diff: 24 * HOUR,
  log: 10_000,
  viewer: 10 * MINUTE,
  candidates: 10 * MINUTE,
};
/** A merged or closed pull request changes rarely. */
export const ENDED_DETAIL_TTL_MS = 10 * MINUTE;
/** Finished job logs never change; running ones use the `log` default. */
export const FINISHED_LOG_TTL_MS = HOUR;
/** How old a cached value may be when a read fails and the cache answers instead. */
export const STALE_FALLBACK_MS = 10 * MINUTE;
/** Persisted rows older than this are deleted by the hourly prune. */
export const CACHE_RETENTION_MS = 24 * HOUR;
export const CACHE_PRUNE_INTERVAL_MS = HOUR;
export const MEMORY_CACHE_LIMITS = { entries: 32, chars: 64 * 1024 * 1024 } as const;

export type CachePrior<T> = { value: T; etag?: string; headSha?: string; fetchedAt: number };
export type CacheLoadResult<T> = { value: T; etag?: string; headSha?: string; ttlMs?: number };
export type CacheRead<T> = {
  value: T;
  /** An expired cached value while a fresh read is pending or has failed. */
  stale: boolean;
  fetchedAt: number;
};
export type CacheReadInput<T> = {
  ref: PullRequestRef;
  part: CachePart;
  /** Separates entries of one part: a diff's `base..head`, a commit sha, a check id. */
  variant?: string;
  /** Skip the time to live; still joins a read already in flight. */
  fresh?: boolean;
  /** Fall back to a cached value up to 10 minutes old on failure. Defaults to `!fresh`. */
  allowStale?: boolean;
  /** Reads GitHub. `prior` is the last stored value with its etag, for conditional requests. */
  load: (prior: CachePrior<T> | undefined) => Promise<CacheLoadResult<T>>;
};

type Entry = {
  value: unknown;
  etag?: string;
  headSha?: string;
  fetchedAt: number;
  expiresAt: number;
  chars: number;
};

export type ReadCacheOptions = {
  storage: Pick<PullRequestStorage, "cacheRow" | "putCacheRow" | "expireCache" | "pruneCache"> &
    Partial<Pick<PullRequestStorage, "cacheRows">>;
  now?: () => number;
  memoryEntries?: number;
  memoryChars?: number;
  /** Persistence failures never fail a read; they are reported here. */
  onError?: (error: unknown) => void;
};

export function cacheKey(ref: PullRequestRef, part: CachePart, variant?: string): string {
  const base = `${pullRequestKey(ref)}:${part}`;
  return variant ? `${base}:${variant}` : base;
}

/** Object results carry `stale: true` on the wire, as the contracts define. */
export function withStale<T extends object>(read: CacheRead<T>): T & { stale?: true } {
  return read.stale ? { ...read.value, stale: true } : read.value;
}

function defaultTtl(part: CachePart, value: unknown): number {
  if ((part === "detail" || part === "snapshot") && typeof value === "object" && value !== null) {
    const state = (value as { state?: unknown }).state;
    if (state === "merged" || state === "closed") return ENDED_DETAIL_TTL_MS;
  }
  return CACHE_TTL_MS[part];
}

/**
 * Pull request reads with a time to live per part and one in-flight read per key. A read that
 * fails answers with a cached value up to 10 minutes old (`stale`). Persisted parts are mirrored
 * in memory and written through to SQLite; memory parts live in a bounded LRU.
 */
export class PullRequestReadCache {
  private readonly storage: ReadCacheOptions["storage"];
  private readonly now: () => number;
  private readonly memoryEntries: number;
  private readonly memoryChars: number;
  private readonly onError: (error: unknown) => void;
  /** Mirror of persisted rows this process has read or written. */
  private readonly persisted = new Map<string, Entry>();
  /** Persisted keys already looked up in SQLite, so a miss costs one query. */
  private readonly checked = new Set<string>();
  /** SQLite lookups in progress; concurrent readers of one key share one. */
  private readonly lookups = new Map<string, Promise<void>>();
  /** Insertion order is recency order. */
  private readonly memory = new Map<string, Entry>();
  private memoryUsed = 0;
  private readonly inFlight = new Map<string, Promise<CacheRead<unknown>>>();
  /** Bumped by `invalidate`; a read that started before keeps its result out of the cache. */
  private readonly generations = new Map<string, number>();
  private readonly writes = new Set<Promise<void>>();

  constructor(options: ReadCacheOptions) {
    this.storage = options.storage;
    // oxlint-disable-next-line no-restricted-properties -- timestamp: expiry survives restarts
    this.now = options.now ?? (() => Date.now());
    this.memoryEntries = options.memoryEntries ?? MEMORY_CACHE_LIMITS.entries;
    this.memoryChars = options.memoryChars ?? MEMORY_CACHE_LIMITS.chars;
    this.onError =
      options.onError ??
      ((error) => console.warn("Pull request cache write failed", String(error)));
  }

  async read<T>(input: CacheReadInput<T>): Promise<CacheRead<T>> {
    const key = cacheKey(input.ref, input.part, input.variant);
    if (!input.fresh) {
      const entry = await this.entry(key, input.part);
      if (entry && entry.expiresAt > this.now())
        return { value: entry.value as T, stale: false, fetchedAt: entry.fetchedAt };
    }
    // Checked after the lookup awaited: another caller may have started the read meanwhile.
    const flight = this.inFlight.get(key) as Promise<CacheRead<T>> | undefined;
    // Share the provider request, never another caller's permission to fall back.
    try {
      return await (flight ?? this.start(key, input));
    } catch (error) {
      if (input.allowStale ?? !input.fresh) {
        const prior = await this.entry(key, input.part);
        if (prior && this.now() - prior.fetchedAt <= STALE_FALLBACK_MS)
          return { value: prior.value as T, stale: true, fetchedAt: prior.fetchedAt };
      }
      throw error;
    }
  }

  /** Hydrates persisted keys for `refs` in one batched SQLite read to avoid N+1 link queries. */
  async prefetch(refs: readonly PullRequestRef[], parts: readonly CachePart[]): Promise<void> {
    const persistedParts = parts.filter((part) => PERSISTED_PARTS.has(part));
    if (!refs.length || !persistedParts.length) return;
    const missing: string[] = [];
    const seen = new Set<string>();
    const wait: Promise<void>[] = [];
    for (const ref of refs) {
      for (const part of persistedParts) {
        const key = cacheKey(ref, part);
        if (seen.has(key) || this.persisted.has(key)) continue;
        seen.add(key);
        const existing = this.lookups.get(key);
        if (existing) {
          wait.push(existing);
          continue;
        }
        if (this.checked.has(key)) continue;
        missing.push(key);
      }
    }
    if (missing.length) {
      if (this.storage.cacheRows) {
        for (const key of missing) this.checked.add(key);
        const batch = this.storage
          .cacheRows(missing)
          .then(
            (rows) => {
              for (const [key, row] of rows) {
                if (this.persisted.has(key)) continue;
                this.persisted.set(key, {
                  value: row.payload,
                  etag: row.etag,
                  headSha: row.headSha,
                  fetchedAt: row.fetchedAt,
                  expiresAt: row.expiresAt,
                  chars: 0,
                });
              }
            },
            (error: unknown) => {
              for (const key of missing) this.checked.delete(key);
              this.onError(error);
            },
          )
          .finally(() => {
            for (const key of missing) {
              if (this.lookups.get(key) === batch) this.lookups.delete(key);
            }
          });
        for (const key of missing) this.lookups.set(key, batch);
        wait.push(batch);
      } else {
        for (const key of missing) {
          const lookup = this.hydrate(key).finally(() => this.lookups.delete(key));
          this.lookups.set(key, lookup);
          wait.push(lookup);
        }
      }
    }
    if (wait.length) await Promise.all(wait);
  }

  /** The stored value without reading GitHub, expired or not. */
  async cached<T>(
    ref: PullRequestRef,
    part: CachePart,
    variant?: string,
  ): Promise<(CacheRead<T> & { expired: boolean }) | undefined> {
    const entry = await this.entry(cacheKey(ref, part, variant), part);
    if (!entry) return undefined;
    return {
      value: entry.value as T,
      stale: false,
      fetchedAt: entry.fetchedAt,
      expired: entry.expiresAt <= this.now(),
    };
  }

  /**
   * Stores a value read elsewhere. With `since` (a `generationOf` taken before that read
   * started), a value read across an `invalidate` is dropped like an in-flight read's.
   */
  write<T>(
    ref: PullRequestRef,
    part: CachePart,
    loaded: CacheLoadResult<T>,
    options: { variant?: string; since?: number } = {},
  ) {
    if (options.since !== undefined && this.generationOf(ref) !== options.since) return;
    this.store(cacheKey(ref, part, options.variant), part, loaded, this.now());
  }

  /** Whether a read for this key is currently in flight. */
  isInFlight(ref: PullRequestRef, part: CachePart, variant?: string): boolean {
    return this.inFlight.has(cacheKey(ref, part, variant));
  }

  /** The invalidation generation of one pull request, for `write`'s `since`. */
  generationOf(ref: PullRequestRef): number {
    return this.generation(pullRequestKey(ref));
  }

  /**
   * Expires the parts of one pull request after a change. Values stay for the stale fallback;
   * memory parts are dropped. A read in flight finishes for its callers but is not stored.
   */
  invalidate(ref: PullRequestRef, parts: readonly CachePart[] = ALL_CACHE_PARTS): Promise<void> {
    const refKey = pullRequestKey(ref);
    this.generations.set(refKey, this.generation(refKey) + 1);
    const bases = parts.map((part) => `${refKey}:${part}`);
    const matches = (key: string) =>
      bases.some((base) => key === base || key.startsWith(`${base}:`));
    // Deleting the visited entry while iterating a Map is safe.
    for (const key of this.inFlight.keys()) if (matches(key)) this.inFlight.delete(key);
    for (const [key, entry] of this.persisted) if (matches(key)) entry.expiresAt = 0;
    for (const [key, entry] of this.memory) {
      if (!matches(key)) continue;
      this.memory.delete(key);
      this.memoryUsed -= entry.chars;
    }
    const persistedParts = parts.filter((part) => PERSISTED_PARTS.has(part));
    return this.track(
      Promise.all(persistedParts.map((part) => this.storage.expireCache(`${refKey}:${part}`))),
    );
  }

  /** Deletes persisted rows past 24 hours and forgets mirrored values past the stale window. */
  async prune(): Promise<number> {
    const now = this.now();
    for (const [key, entry] of this.persisted)
      if (entry.expiresAt <= now && now - entry.fetchedAt > STALE_FALLBACK_MS) {
        this.persisted.delete(key);
        this.checked.delete(key);
      }
    return this.storage.pruneCache(now - CACHE_RETENTION_MS);
  }

  /** Prunes now and every hour; returns the stop function. */
  startPruning(): () => void {
    const run = () => void this.prune().catch(this.onError);
    run();
    const timer = setInterval(run, CACHE_PRUNE_INTERVAL_MS);
    timer.unref?.();
    return () => clearInterval(timer);
  }

  /** Waits for pending SQLite writes (shutdown and tests). */
  async flush(): Promise<void> {
    while (this.writes.size) await Promise.all(this.writes);
  }

  private start<T>(key: string, input: CacheReadInput<T>): Promise<CacheRead<T>> {
    const refKey = pullRequestKey(input.ref);
    const generation = this.generation(refKey);
    const promise: Promise<CacheRead<T>> = (async () => {
      const prior = await this.entry(key, input.part);
      const loaded = await input.load(
        prior
          ? {
              value: prior.value as T,
              etag: prior.etag,
              headSha: prior.headSha,
              fetchedAt: prior.fetchedAt,
            }
          : undefined,
      );
      const now = this.now();
      if (this.generation(refKey) === generation) this.store(key, input.part, loaded, now);
      return { value: loaded.value, stale: false, fetchedAt: now };
    })().finally(() => {
      if (this.inFlight.get(key) === promise) this.inFlight.delete(key);
    });
    this.inFlight.set(key, promise);
    return promise;
  }

  private generation(refKey: string): number {
    return this.generations.get(refKey) ?? 0;
  }

  private async entry(key: string, part: CachePart): Promise<Entry | undefined> {
    if (!PERSISTED_PARTS.has(part)) {
      const entry = this.memory.get(key);
      if (entry) {
        this.memory.delete(key);
        this.memory.set(key, entry);
      }
      return entry;
    }
    const mirrored = this.persisted.get(key);
    if (mirrored) return mirrored;
    let lookup = this.lookups.get(key);
    if (!lookup) {
      if (this.checked.has(key)) return undefined;
      lookup = this.hydrate(key).finally(() => this.lookups.delete(key));
      this.lookups.set(key, lookup);
    }
    await lookup;
    return this.persisted.get(key);
  }

  private async hydrate(key: string): Promise<void> {
    this.checked.add(key);
    let row: CacheRow | undefined;
    try {
      row = await this.storage.cacheRow(key);
    } catch (error) {
      this.checked.delete(key);
      this.onError(error);
      return;
    }
    // A write that landed while SQLite answered is newer than the row.
    if (!row || this.persisted.has(key)) return;
    this.persisted.set(key, {
      value: row.payload,
      etag: row.etag,
      headSha: row.headSha,
      fetchedAt: row.fetchedAt,
      expiresAt: row.expiresAt,
      chars: 0,
    });
  }

  private store<T>(key: string, part: CachePart, loaded: CacheLoadResult<T>, now: number): void {
    const entry: Entry = {
      value: loaded.value,
      etag: loaded.etag,
      headSha: loaded.headSha,
      fetchedAt: now,
      expiresAt: now + (loaded.ttlMs ?? defaultTtl(part, loaded.value)),
      chars: 0,
    };
    if (PERSISTED_PARTS.has(part)) {
      this.persisted.set(key, entry);
      this.checked.add(key);
      void this.track(
        this.storage.putCacheRow({
          key,
          part,
          payload: loaded.value,
          etag: entry.etag,
          headSha: entry.headSha,
          fetchedAt: entry.fetchedAt,
          expiresAt: entry.expiresAt,
        }),
      ).catch(this.onError);
      return;
    }
    // shortcut: JSON length approximates memory use; measure bytes if the 64 MB cap misbehaves.
    entry.chars = JSON.stringify(loaded.value ?? null).length;
    const previous = this.memory.get(key);
    if (previous) {
      this.memory.delete(key);
      this.memoryUsed -= previous.chars;
    }
    if (entry.chars > this.memoryChars) return;
    this.memory.set(key, entry);
    this.memoryUsed += entry.chars;
    for (const [oldest, old] of this.memory) {
      if (this.memory.size <= this.memoryEntries && this.memoryUsed <= this.memoryChars) break;
      this.memory.delete(oldest);
      this.memoryUsed -= old.chars;
    }
  }

  private track(work: Promise<unknown>): Promise<void> {
    const write: Promise<void> = work
      .then(
        () => undefined,
        (error: unknown) => this.onError(error),
      )
      .finally(() => this.writes.delete(write));
    this.writes.add(write);
    return write;
  }
}
