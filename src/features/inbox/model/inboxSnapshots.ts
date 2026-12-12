import { invoke } from "@tauri-apps/api/core";
import { getGroupLockView, isProjectLocked } from "../../group-lock/public/projectLock";
import { registerInboxSnapshotInvalidation } from "../public/rendererBootstrap";
import { isInboxProviderEnabled } from "../../settings/public/experimentalFeatures";
import { azureDevOpsConnected } from "./azureDevOps";
import type { InboxItem, InboxListResult, InboxProvider } from "./githubTasks";
import { gitlabConnected } from "./gitlab";
import { jiraConnected } from "./jira";
import { linearConnected } from "./linear";

/**
 * Protected Inbox list snapshots kept by native code (`src-tauri/src/inbox_cache.rs`). A snapshot
 * fills the list at once on a cold open while the network read runs and never counts as a fresh
 * read. Native code opens it only for the same provider identity and the same scope key
 * (projects and filters). Snapshots stay hidden while a project of the scope is locked or the
 * privacy settings are unreadable; a newly engaged lock, a sign-in change or a cache clear purges
 * them and fences writes from reads that started earlier. Only list summaries are stored.
 */

const PROVIDERS: readonly InboxProvider[] = ["github", "linear", "jira", "gitlab", "azuredevops"];
const MAX_ITEMS = 300;

type CachedList = { value: unknown; savedAt: number };
type StoredList = { items: InboxItem[]; limited?: InboxProvider[] };

let generation = 0;
let identity: Promise<string | null> | null = null;

function readable(paths: readonly string[]): boolean {
  return (
    getGroupLockView().storageAvailable !== false && !paths.some((path) => isProjectLocked(path))
  );
}

/**
 * Who the lists belong to: the enabled providers and each connected account that local status
 * names. Status reads are local (stored configuration), so this never waits on the network.
 * A failed status read keeps the cache off rather than binding it to a partial identity.
 */
function snapshotIdentity(): Promise<string | null> {
  identity ??= settle(() =>
    Promise.all([linearConnected(), jiraConnected(), gitlabConnected(), azureDevOpsConnected()]),
  )
    .then((statuses) => {
      if (!statuses) return null;
      const [linear, jira, gitlab, azure] = statuses;
      return JSON.stringify({
        providers: PROVIDERS.filter((provider) => isInboxProviderEnabled(provider)),
        linear: linear.connected,
        jira: jira.connected ? [jira.site, jira.email] : null,
        gitlab: gitlab.connected ? gitlab.url : null,
        azuredevops: azure.connected ? azure.url : null,
      });
    })
    .catch(() => null);
  const current = identity;
  // A failed read is retried next time instead of keeping the cache off for the session.
  void current.then((value) => {
    if (value === null && identity === current) identity = null;
  });
  return current;
}

function isItem(value: unknown): value is InboxItem {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Record<string, unknown>;
  return (
    PROVIDERS.includes(item.provider as InboxProvider) &&
    typeof item.kind === "string" &&
    typeof item.number === "number" &&
    typeof item.title === "string" &&
    typeof item.url === "string" &&
    typeof item.state === "string" &&
    typeof item.updatedAt === "string" &&
    typeof item.repo === "string" &&
    typeof item.projectPath === "string" &&
    typeof item.draft === "boolean" &&
    Array.isArray(item.labels) &&
    Array.isArray(item.assignees)
  );
}

/** Schema check before display; anything unexpected discards the whole snapshot. */
export function parseInboxSnapshot(value: unknown): StoredList | null {
  if (typeof value !== "object" || value === null) return null;
  const { items, limited } = value as Record<string, unknown>;
  if (!Array.isArray(items) || items.length > MAX_ITEMS || !items.every(isItem)) return null;
  if (
    limited !== undefined &&
    (!Array.isArray(limited) ||
      !limited.every((provider) => PROVIDERS.includes(provider as InboxProvider)))
  )
    return null;
  return { items, ...(limited?.length ? { limited: limited as InboxProvider[] } : {}) };
}

/** The purge generation a read starts under; pass it to `saveInboxSnapshot`. */
export function inboxSnapshotFence(): Promise<number | null> {
  return settle(() => invoke<number>("inbox_cache_fence"));
}

/** Native calls never fail the Inbox read they serve; the cache is then simply skipped. */
function settle<T>(call: () => Promise<T>): Promise<T | null> {
  try {
    return Promise.resolve(call()).catch(() => null);
  } catch {
    return Promise.resolve(null);
  }
}

/** The snapshot of one list scope, or null when there is none or it may not be shown. */
export async function readInboxSnapshot(
  scope: string,
  paths: readonly string[],
): Promise<InboxListResult | null> {
  if (!readable(paths)) return null;
  const started = generation;
  const owner = await snapshotIdentity();
  if (!owner || started !== generation) return null;
  const cached = await settle(() =>
    invoke<CachedList | null>("inbox_cached_list", { identity: owner, scope }),
  );
  if (!cached || started !== generation || !readable(paths)) return null;
  const list = parseInboxSnapshot(cached.value);
  return list ? { ...list, errors: {} } : null;
}

/** Stores the settled list of a scope; a purge since `fence` was read drops the write. */
export async function saveInboxSnapshot(
  scope: string,
  paths: readonly string[],
  result: InboxListResult,
  fence: Promise<number | null>,
): Promise<void> {
  const started = generation;
  const [owner, native] = await Promise.all([snapshotIdentity(), fence]);
  if (!owner || native === null || started !== generation || !readable(paths)) return;
  const value: StoredList = {
    items: result.items.slice(0, MAX_ITEMS),
    ...(result.limited?.length ? { limited: result.limited } : {}),
  };
  await settle(() => invoke("inbox_save_list", { identity: owner, scope, fence: native, value }));
}

export { purgeInboxSnapshots } from "../public/rendererBootstrap";
function invalidateSnapshots(): void {
  generation += 1;
  identity = null;
}
registerInboxSnapshotInvalidation(invalidateSnapshots);
export const resetInboxSnapshotsForTests = invalidateSnapshots;
