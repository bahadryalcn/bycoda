import type { AccountThreads } from "./messageThreads";
import type { MessagingAccount } from "./messagingTypes";
import type { ThreadPageState } from "./threadMessages";
import { monotonicNow } from "../../../shared/lib/time/timestamps";

/**
 * Renderer copies of messaging data: last-good thread lists per account and the newest page of
 * each thread. Every entry belongs to one account, so a removed, disconnected or re-identified
 * account is dropped in one step. A read captures its account's generation when it starts; a
 * reply that finds the generation moved on is discarded, so a late response cannot put the old
 * account's data back.
 */
const MAX_CACHED_THREADS = 50;

/** Last-good threads per account id. */
export const threadListCache = new Map<string, AccountThreads>();
/** Newest page per thread, keyed by `threadKey`; least recently used first. */
export const threadPageCache = new Map<
  string,
  ThreadPageState & { read?: { successAt: number; activityAt: number; revision?: number } }
>();
export const threadPageFailures = new Map<string, { error: string; retryAt: number }>();

const generations = new Map<string, number>();
/** Identity of each connected account the caches were last synced with. */
const identities = new Map<string, string>();
const revisions = new Map<string, number>();
type CacheListener = (accountId: string, accessError?: string) => void;
const listeners = new Set<CacheListener>();
const rejected = new Set<string>();

export function needsMessagingSignIn(accountId: string) {
  return rejected.has(accountId);
}

export function confirmMessagingRead(accountId: string, generation: number) {
  if (generation === accountGeneration(accountId)) rejected.delete(accountId);
}
const accountSyncListeners = new Set<() => void>();
let purgeGeneration = 0;
const activeReads = new Map<string, { running: Set<Promise<void>>; readers: number }>();
const MAX_ACCOUNT_READS = 2;

function accountOfThread(key: string): string {
  return (JSON.parse(key) as [string, string])[0];
}

/** Stagger automatic recovery after provider failures. Explicit retries share running reads. */
export function messagingRetryAt(): number {
  return monotonicNow() + 5_000 + Math.random() * 5_000;
}

/** Changes whenever the account's id, provider, verified identity or stored credentials change. */
export function accountIdentity(account: MessagingAccount): string {
  return JSON.stringify([account.id, account.provider, account.identity, account.updatedAt]);
}

export function accountGeneration(accountId: string): number {
  return generations.get(accountId) ?? 0;
}

export function messagingPurgeGeneration(): number {
  return purgeGeneration;
}

/** Whether the account is currently synced as connected; a dropped account is not. */
export function isAccountLive(accountId: string): boolean {
  return identities.has(accountId);
}

export function isCurrentMessagingAccount(account: MessagingAccount): boolean {
  return identities.get(account.id) === accountIdentity(account);
}

export function messagingAccountRevision(accountId: string): number | undefined {
  return revisions.get(accountId);
}

/** Tauri reads cannot be canceled once invoked. Fence queued and running work at account drops. */
export async function runMessagingRead<Result>(
  accountId: string,
  generation: number,
  load: () => Promise<Result>,
): Promise<Result | undefined> {
  const active = activeReads.get(accountId) ?? { running: new Set<Promise<void>>(), readers: 0 };
  activeReads.set(accountId, active);
  active.readers += 1;
  try {
    while (active.running.size >= MAX_ACCOUNT_READS) await Promise.race(active.running);
    const result = Promise.resolve().then(() => {
      if (accountGeneration(accountId) === generation) return load();
    });
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    active.running.add(settled);
    try {
      const value = await result;
      return accountGeneration(accountId) === generation ? value : undefined;
    } finally {
      active.running.delete(settled);
    }
  } finally {
    active.readers -= 1;
    if (!active.readers) activeReads.delete(accountId);
  }
}

/** Views subscribe to drops so the data they hold leaves the screen with the cache. */
export function subscribeMessagingCaches(listener: CacheListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function subscribeMessagingAccountSync(listener: () => void): () => void {
  accountSyncListeners.add(listener);
  return () => {
    accountSyncListeners.delete(listener);
  };
}

export function rememberThreadPage(
  key: string,
  page: NonNullable<ReturnType<typeof threadPageCache.get>>,
): void {
  threadPageCache.delete(key);
  threadPageCache.set(key, page);
  boundThreadCache(threadPageCache);
}

export function rememberThreadFailure(key: string, error: string): void {
  threadPageFailures.delete(key);
  threadPageFailures.set(key, { error, retryAt: messagingRetryAt() });
  boundThreadCache(threadPageFailures);
}

function boundThreadCache(cache: Map<string, unknown>): void {
  if (cache.size <= MAX_CACHED_THREADS) return;
  const oldest = cache.keys().next().value;
  if (oldest !== undefined) cache.delete(oldest);
}

/** Forgets everything cached for the account and fences its in-flight reads. */
export function dropMessagingAccount(accountId: string): void {
  purgeGeneration += 1;
  rejected.delete(accountId);
  identities.delete(accountId);
  revisions.delete(accountId);
  clearMessageContent(accountId);
}

/** Forget provider data on access loss, keeping the local account and unsent drafts. */
export function rejectMessagingRead(accountId: string, generation: number, error: string) {
  if (accountGeneration(accountId) !== generation || rejected.has(accountId)) return;
  rejected.add(accountId);
  clearMessageContent(accountId, error);
}

function clearMessageContent(accountId: string, error?: string) {
  generations.set(accountId, accountGeneration(accountId) + 1);
  threadListCache.delete(accountId);
  if (error)
    threadListCache.set(accountId, {
      threads: [],
      error,
      loaded: true,
      retryAt: messagingRetryAt(),
    });
  for (const key of threadPageCache.keys()) {
    if (accountOfThread(key) === accountId) threadPageCache.delete(key);
  }
  for (const key of threadPageFailures.keys()) {
    if (accountOfThread(key) === accountId) threadPageFailures.delete(key);
  }
  for (const listener of Array.from(listeners)) listener(accountId, error);
}

/** Forgets every account, used when a group lock engages. */
export function dropAllMessagingCaches(): void {
  purgeGeneration += 1;
  const ids = new Set<string>([
    ...identities.keys(),
    ...threadListCache.keys(),
    ...[...threadPageCache.keys()].map(accountOfThread),
    ...[...threadPageFailures.keys()].map(accountOfThread),
    ...activeReads.keys(),
  ]);
  for (const id of ids) dropMessagingAccount(id);
}

/**
 * Keeps the caches only for connected accounts whose identity is unchanged. An account that is
 * no longer listed as connected, or whose identity changed, is dropped first.
 */
export function syncMessagingAccounts(accounts: readonly MessagingAccount[]): void {
  const live = new Map(
    accounts.filter((account) => account.connected).map((account) => [account.id, account]),
  );
  const known = new Set<string>([
    ...identities.keys(),
    ...threadListCache.keys(),
    ...[...threadPageCache.keys()].map(accountOfThread),
    ...[...threadPageFailures.keys()].map(accountOfThread),
  ]);
  for (const id of known) {
    const account = live.get(id);
    if (!account || !isCurrentMessagingAccount(account)) dropMessagingAccount(id);
  }
  let changed = false;
  for (const account of live.values()) {
    changed ||= !isCurrentMessagingAccount(account);
    identities.set(account.id, accountIdentity(account));
    revisions.set(account.id, account.updatedAt);
  }
  if (changed) for (const listener of accountSyncListeners) listener();
}
