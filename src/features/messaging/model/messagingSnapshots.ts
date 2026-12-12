import { invoke } from "@tauri-apps/api/core";
import { getGroupLockView } from "../../group-lock/public/projectLock";
import type { AccountThreads } from "./messageThreads";
import {
  accountGeneration,
  accountIdentity,
  isCurrentMessagingAccount,
  needsMessagingSignIn,
  threadListCache,
} from "./messagingCache";
import type { MessageThread, MessagingAccount, ThreadMessagePage } from "./messagingTypes";
import type { ThreadPageState } from "./threadMessages";
import { refreshThreadPage } from "./threadMessages";

/**
 * Protected email snapshots kept by native code (`src-tauri/src/messaging/snapshots.rs`). They
 * show at once on a cold open, while the network read runs or after it fails, and never count as
 * a fresh read. Native code opens a snapshot only for the same account revision and identity;
 * every result here is checked again against the account generation, so a lock, removal or
 * re-sign-in that happened meanwhile discards it.
 */

type CachedThreads = { threads: MessageThread[]; savedAt: number };
type CachedThreadPage = { page: ThreadMessagePage; savedAt: number };

const hydratedLists = new Set<string>();

/** Snapshots stay hidden while the privacy settings that guard locked groups are unreadable. */
function snapshotsReadable(): boolean {
  const privacy = getGroupLockView();
  return privacy.storageAvailable !== false && privacy.lock.lockedGroupIds.size === 0;
}

function isThreadList(value: unknown, account: MessagingAccount): value is MessageThread[] {
  return (
    Array.isArray(value) &&
    value.every(
      (thread) =>
        typeof thread === "object" &&
        thread !== null &&
        (thread as MessageThread).accountId === account.id &&
        (thread as MessageThread).provider === account.provider &&
        typeof (thread as MessageThread).id === "string",
    )
  );
}

/**
 * Fills a Mail or Slack list from its snapshot once per account generation, unless a
 * network result already landed. The entry has no success time, so the network read still runs.
 */
export async function hydrateAccountThreads(
  account: MessagingAccount,
  generation: number,
): Promise<AccountThreads | undefined> {
  if (
    (account.provider !== "email" && account.provider !== "slack") ||
    !snapshotsReadable() ||
    needsMessagingSignIn(account.id)
  )
    return undefined;
  const key = JSON.stringify([accountIdentity(account), generation]);
  if (hydratedLists.has(key)) return undefined;
  hydratedLists.add(key);
  const current = () =>
    accountGeneration(account.id) === generation && isCurrentMessagingAccount(account);
  const cached = await invoke<CachedThreads | null>("messaging_cached_threads", {
    accountId: account.id,
    accountRevision: account.updatedAt,
  }).catch(() => null);
  if (!cached || !isThreadList(cached.threads, account) || !current()) return undefined;
  if (!snapshotsReadable()) return undefined;
  const existing = threadListCache.get(account.id);
  if (existing?.loaded) return undefined;
  // A failure that landed first keeps its error and retry backoff beside the snapshot.
  const next: AccountThreads = {
    ...existing,
    threads: cached.threads,
    error: existing?.error ?? null,
    loaded: true,
  };
  threadListCache.set(account.id, next);
  return next;
}

/** The snapshot of a conversation's newest page for an authorized account revision. */
export async function readCachedThreadPage(
  accountId: string,
  generation: number,
  accountRevision: number,
  threadId: string,
): Promise<ThreadPageState | undefined> {
  if (!snapshotsReadable() || needsMessagingSignIn(accountId)) return undefined;
  const cached = await invoke<CachedThreadPage | null>("messaging_cached_thread", {
    accountId,
    accountRevision,
    threadId,
  }).catch(() => null);
  if (!cached || !Array.isArray(cached.page?.messages)) return undefined;
  if (accountGeneration(accountId) !== generation || !snapshotsReadable()) return undefined;
  return refreshThreadPage(null, cached.page);
}

export function resetMessagingSnapshotsForTests(): void {
  hydratedLists.clear();
}
