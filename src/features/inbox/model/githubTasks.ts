import { errorText } from "../../../shared/lib/errors";
import { fetchJiraInboxPage, type JiraListContinuation } from "./jiraInboxPage";
import type { GithubStatus } from "./githubStatus";
import { t } from "../../../shared/i18n";
import { formatGithubRelativeTime as formatRelativeTime } from "../../../shared/i18n/format";
import { invoke } from "@tauri-apps/api/core";
import { createStore } from "../../../shared/lib/store";
import { githubRead, resetGithubReadBlock } from "./githubReadGate";
import {
  clearGithubRepositories,
  discoverGithubRepositories,
  forgetMissingGithubCheckout,
} from "./githubRepositories";
export { githubRepo, githubRepositories } from "./githubRepositories";
import { isRemoteProjectPath, pathKey } from "../../../shared/lib/paths";
import { monotonicNow } from "../../../shared/lib/time/timestamps";
import { isReadFresh } from "../../../shared/lib/readPolicy";
import { isInboxProviderEnabled } from "../../settings/public/experimentalFeatures";
import { INBOX_VISIBLE_POLL_MS } from "./inboxPolling";
import { clearKnownInboxItems } from "./inboxSeen";
import {
  linearConnected,
  linearTeamIdsForFetch,
  listLinearIssues,
  listLinearTeams,
  readHiddenLinearTeamIds,
  requireHiddenLinearTeamIds,
} from "./linear";
import { clearJiraCache, jiraConnected, readHiddenJiraProjectIds } from "./jira";
import {
  clearGitlabCache,
  gitlabConnected,
  gitlabRepo,
  listGitlabTodos,
  listGitlabWorkItems,
} from "./gitlab";
import {
  azureDevOpsConnected,
  azureDevOpsRepo,
  clearAzureDevOpsCache,
  listAzureDevOpsTodos,
  listAzureDevOpsWorkItems,
} from "./azureDevOps";
import {
  collectRailProjects,
  normalizeProjectPath,
  sameProjectPath,
  type RecentProject,
} from "../../projects/model/recents";
import { recordInboxSelfActivity } from "./inboxSelfActivity";
import {
  inboxSnapshotFence,
  purgeInboxSnapshots,
  readInboxSnapshot,
  saveInboxSnapshot,
} from "./inboxSnapshots";
import { noteWorkItemMutation, subscribeWorkItemMutations } from "./workItemReads";
import {
  azureDevOpsWorkItemToInboxItem,
  gitlabWorkItemToInboxItem,
  linearIssueToInboxItem,
} from "./inboxItemMappers";

export { formatRelativeTime };

export type GithubTaskKind = "issue" | "pr";
export type InboxKind = GithubTaskKind | "linear" | "jira";

export type GithubLabel = {
  name: string;
  color: string;
};

export type GithubAssignee = {
  login: string;
  /** Stable Jira identity; display names are not unique. */
  accountId?: string;
  avatarUrl?: string;
};

export type GithubWorkItem = {
  kind: GithubTaskKind;
  number: number;
  title: string;
  url: string;
  state: string;
  /** GitHub issue closure reason, such as `completed` or `not_planned`. */
  stateReason?: string;
  createdAt?: string;
  updatedAt: string;
  labels: GithubLabel[];
  assignees: GithubAssignee[];
  draft: boolean;
  repo: string;
};

export type InboxProvider = "github" | "linear" | "jira" | "gitlab" | "azuredevops";

export type InboxItem = Omit<GithubWorkItem, "kind"> & {
  /** Board context when this Jira issue was opened from a board. */
  jiraBoardId?: number;
  kind: InboxKind;
  projectPath: string;
  provider: InboxProvider;
  id?: string;
  identifier?: string;
  teamId?: string;
  teamName?: string;
  /** Linear project the issue belongs to. Empty when it sits outside every project. */
  projectId?: string;
  projectName?: string;
  stateType?: string;
  /** GitLab To-Do action that caused this item to need attention. */
  attentionReason?: string;
};

export type GithubWorkItemDetails = {
  headRefOid?: string;
  body: string;
  author: string;
  authorAvatarUrl?: string;
  baseRefName?: string;
  headRefName?: string;
  reviewDecision?: string;
};

export type GithubWorkItemComment = {
  id: string;
  kind: string;
  author: string;
  authorAvatarUrl?: string;
  body: string;
  createdAt: string;
  url: string;
  state: string;
  path: string;
  line: number | null;
  resolved: boolean;
  threadId: string;
  replies: GithubWorkItemComment[];
};

export type GithubWorkItemCommit = {
  oid: string;
  messageHeadline: string;
  author: string;
  committedDate: string;
  url: string;
};

export type GithubWorkItemThread = {
  comments: GithubWorkItemComment[];
  commits: GithubWorkItemCommit[];
  truncated: boolean;
  reviewDecision: string;
  baseRefName: string;
  headRefName: string;
};

export type GithubPrFile = {
  path: string;
  additions: number;
  deletions: number;
};

export type GithubPrDiff = {
  headOid?: string;
  additions: number;
  deletions: number;
  files: GithubPrFile[];
  patch: string;
  truncated: boolean;
};

export type GithubWorkItemQuery = {
  kind: GithubTaskKind;
  assignedToMe: boolean;
  state: "open" | "all";
  search: string;
};

export type InboxQuery = Omit<GithubWorkItemQuery, "kind"> & {
  githubKinds?: readonly GithubTaskKind[];
  linearHiddenTeamIds?: string[];
  jiraHiddenProjectIds?: string[];
  jiraAssignees?: string[];
  jiraUnassigned?: boolean;
  jiraStatuses?: string[];
  /** Background callers explicitly opt out of Jira network reads. */
  jiraEnabled?: boolean;
  /**
   * Read only these providers (a paired phone asking for one source). Unset reads every
   * connected provider; the others are not contacted at all instead of read and dropped.
   */
  onlyProviders?: readonly InboxProvider[];
};

export type InboxProviderErrors = Partial<Record<InboxProvider, string>>;

export type { GithubStatus } from "./githubStatus";

export type GithubStarStatus = "starred" | "notStarred" | "unavailable";

export type InboxListResult = {
  items: InboxItem[];
  errors: InboxProviderErrors;
  pendingProviders?: InboxProvider[];
  jiraPage?: JiraListContinuation;
  /**
   * Jira marks a verified next cursor. Other providers mark a full finite
   * response as incomplete without claiming a next page or a total.
   */
  limited?: InboxProvider[];
};

const INBOX_CACHE_FRESH_MS = INBOX_VISIBLE_POLL_MS;

/** Closed history competes for the same slots, so an unfiltered fetch needs the wider page. */
const INBOX_ALL_LIMIT = 100;

/** Rows a list read returns when it names no limit (`git_github_work_items`, `jira_list_issues`). */
const INBOX_DEFAULT_LIMIT = 40;

function inboxRequestLimit(query: Pick<InboxQuery, "state">): number {
  return query.state === "all" ? INBOX_ALL_LIMIT : INBOX_DEFAULT_LIMIT;
}

/** True when a read came back full, so older rows may have been left out. */
export function inboxReadReachedLimit(rows: number, query: Pick<InboxQuery, "state">): boolean {
  return rows >= inboxRequestLimit(query);
}

/** Repo lookups and list calls of one provider that run at once. */
export const INBOX_PROVIDER_CONCURRENCY = 4;
/** The background refresh reads fewer lists at once: nobody waits for it, and each starts `gh`. */
const INBOX_BACKGROUND_CONCURRENCY = 2;
/** A background refresh reads this share of the repositories the user is not looking at. */
const INBOX_HIDDEN_SHARE = 1 / 4;

/** A refresh for badges and notifications, with no Inbox on screen. */
export type InboxBackgroundRead = {
  /** Repositories to read every time; the others take turns and keep their last rows between. */
  isActive: (project: { path: string; repo: string }) => boolean;
  /** Settles when a `gh` process may start. */
  ready?: () => Promise<void>;
};

/** `Promise.allSettled` over lazily started tasks, at most `limit` running at
 * once; results keep the task order. */
export async function settleWithLimit<T>(
  tasks: readonly (() => Promise<T>)[],
  limit: number = INBOX_PROVIDER_CONCURRENCY,
): Promise<PromiseSettledResult<T>[]> {
  const results = new Array<PromiseSettledResult<T>>(tasks.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < tasks.length) {
      const index = cursor++;
      try {
        results[index] = { status: "fulfilled", value: await tasks[index]!() };
      } catch (reason) {
        results[index] = { status: "rejected", reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), tasks.length) }, worker));
  return results;
}

type InboxListCache = InboxListResult & {
  key: string;
  /** Age of the oldest rows, so an opened Inbox reads again what the background left out. */
  fetchedAt: number;
  /** Last background refresh, which may have left repositories out. */
  polledAt?: number;
  githubSources?: Map<string, GithubInboxSource>;
  repoSources?: RepoInboxSources;
};

const inboxListCaches = new Map<string, InboxListCache>();
type GithubInboxSource = {
  items: InboxItem[];
  error?: string;
  limited?: boolean;
  /** When these rows were read. */
  readAt?: number;
};
type RepoInboxSource = {
  items: InboxItem[];
  error?: string;
  limited?: boolean;
};
type RepoInboxSources = Partial<Record<"gitlab" | "azuredevops", Map<string, RepoInboxSource>>>;
// Query-scoped source receipts let a failed repository retain its own rows without
// reviving removed rows from a repository that refreshed successfully.
type InboxFetchResult = InboxListResult & {
  githubSources?: Map<string, GithubInboxSource>;
  repoSources?: RepoInboxSources;
};
let inboxCacheGeneration = 0;
const inboxListInflight = new Map<string, Promise<InboxListResult>>();
const inboxProgressStores = new Map<string, ReturnType<typeof createStore<[InboxListResult]>>>();
const inboxProgressLatest = new Map<string, InboxListResult>();
const githubLists = new Map<string, { items: GithubWorkItem[]; at: number }>();
const githubListsInflight = new Map<string, Promise<GithubWorkItem[]>>();
const workItemByKey = new Map<string, GithubWorkItem>();
const workItemInflight = new Map<string, Promise<GithubWorkItem>>();
const detailsByKey = new Map<string, GithubWorkItemDetails>();
const detailsInflight = new Map<string, Promise<GithubWorkItemDetails>>();
const threadByKey = new Map<string, GithubWorkItemThread>();
const threadInflight = new Map<string, Promise<GithubWorkItemThread>>();
const prDiffByKey = new Map<string, GithubPrDiff>();
const prDiffInflight = new Map<string, Promise<GithubPrDiff>>();

export const GITHUB_WORK_ITEM_FRESH_MS = 120_000;
const itemScopes = new Map<string, { scope: string }>();
function ensureItemScope(cwd: string, repo: string, kind: GithubTaskKind, number: number) {
  const key = detailsCacheKey(repo, kind, number);
  const scope = normalizeProjectPath(cwd);
  // An evicted scope is unknown too; never reuse data whose owner is lost.
  const hasDiff = [false, true].some((fullContext) => {
    const diffKey = prDiffCacheKey(repo, number, fullContext);
    return prDiffByKey.has(diffKey) || prDiffInflight.has(diffKey);
  });
  const owner = itemScopes.get(key);
  if (
    owner?.scope !== scope &&
    (itemScopes.has(key) ||
      workItemByKey.has(key) ||
      detailsByKey.has(key) ||
      threadByKey.has(key) ||
      workItemInflight.has(key) ||
      detailsInflight.has(key) ||
      threadInflight.has(key) ||
      hasDiff)
  )
    invalidateGithubWorkItem(repo, kind, number);
  itemScopes.delete(key);
  itemScopes.set(key, owner?.scope === scope ? owner : { scope });
  while (itemScopes.size > 128) itemScopes.delete(itemScopes.keys().next().value!);
}
function scopeMatches(key: string, cwd?: string) {
  return cwd == null || itemScopes.get(key)?.scope === normalizeProjectPath(cwd);
}
const fetchedAt = new Map<string, number>();
const ITEM_CACHE_LIMIT = 128;
function freshEnough(key: string, maxAgeMs?: number) {
  const at = fetchedAt.get(key);
  return maxAgeMs != null && isReadFresh(at, maxAgeMs);
}
function remember<T>(cache: Map<string, T>, key: string, value: T, namespace: string) {
  cache.delete(key);
  cache.set(key, value);
  fetchedAt.set(`${namespace}:${key}`, monotonicNow());
  while (cache.size > ITEM_CACHE_LIMIT) {
    const oldest = cache.keys().next().value!;
    cache.delete(oldest);
    fetchedAt.delete(`${namespace}:${oldest}`);
  }
}

/** Patches can be megabytes, so the diff cache is also bounded by their total size. */
const DIFF_CACHE_MAX_CHARS = 8_000_000;
function trimDiffCache(cache: Map<string, { patch: string }>) {
  let chars = 0;
  for (const diff of cache.values()) chars += diff.patch?.length ?? 0;
  for (const oldest of cache.keys()) {
    // The diff just stored always stays.
    if (chars <= DIFF_CACHE_MAX_CHARS || cache.size <= 1) break;
    chars -= cache.get(oldest)?.patch?.length ?? 0;
    cache.delete(oldest);
    fetchedAt.delete(`diff:${oldest}`);
  }
}
function invalidateGithubWorkItem(repo: string, kind: GithubTaskKind, number: number) {
  const key = detailsCacheKey(repo, kind, number);
  workItemByKey.delete(key);
  workItemInflight.delete(key);
  fetchedAt.delete(`item:${key}`);
  detailsByKey.delete(key);
  detailsInflight.delete(key);
  threadByKey.delete(key);
  threadInflight.delete(key);
  fetchedAt.delete(`details:${key}`);
  fetchedAt.delete(`thread:${key}`);
  for (const full of [false, true]) {
    const diffKey = prDiffCacheKey(repo, number, full);
    prDiffByKey.delete(diffKey);
    prDiffInflight.delete(diffKey);
    fetchedAt.delete(`diff:${diffKey}`);
  }
}

// A provider write changes what lists show: every cached list is due on its next read, while
// the rows stay on screen until that read replaces them.
subscribeWorkItemMutations(() => {
  githubLists.clear();
  for (const [key, cache] of inboxListCaches)
    inboxListCaches.set(key, { ...cache, fetchedAt: 0, polledAt: undefined });
});

/** Drops every cached list and detail, including the protected snapshots on disk. */
export function clearInboxCache() {
  inboxCacheGeneration += 1;
  purgeInboxSnapshots();
  clearJiraCache();
  clearKnownInboxItems();
  inboxListCaches.clear();
  inboxListInflight.clear();
  inboxProgressStores.clear();
  inboxProgressLatest.clear();
  githubLists.clear();
  githubListsInflight.clear();
  clearGithubRepositories();
  workItemByKey.clear();
  workItemInflight.clear();
  detailsByKey.clear();
  detailsInflight.clear();
  fetchedAt.clear();
  itemScopes.clear();
  threadByKey.clear();
  threadInflight.clear();
  prDiffByKey.clear();
  prDiffInflight.clear();
  clearGitlabCache();
  clearAzureDevOpsCache();
}

export function inboxListCacheKey(
  projects: readonly { path: string }[],
  query: InboxQuery,
): string {
  const paths = uniqueInboxProjects(projects)
    .map((project) => normalizeProjectPath(project.path))
    .sort()
    .join("|");
  // Unspecified scope is read from storage; an unreadable one gets its own key so
  // it never serves or overwrites the unscoped list.
  const teams = scopeKey(query.linearHiddenTeamIds ?? readHiddenLinearTeamIds());
  const jiraProjects = scopeKey(query.jiraHiddenProjectIds ?? readHiddenJiraProjectIds());
  return `${query.assignedToMe ? 1 : 0}:${query.state}:${paths}:${teams}:${jiraProjects}:${query.search.trim()}:${[...(query.githubKinds ?? ["issue", "pr"])].sort().join(",")}:${query.jiraEnabled === false ? "no-jira" : "jira"}:${JSON.stringify([query.jiraAssignees ?? [], query.jiraUnassigned ?? false, query.jiraStatuses ?? []])}${query.onlyProviders ? `:only=${[...new Set(query.onlyProviders)].sort().join(",")}` : ""}`;
}

function scopeKey(ids: readonly string[] | null): string {
  return ids ? [...ids].sort().join(",") : "!unavailable";
}

export function peekInboxList(
  projects: readonly { path: string }[],
  query: InboxQuery,
): InboxListResult | null {
  const key = inboxListCacheKey(projects, query);
  const inboxListCache = inboxListCaches.get(key);
  if (!inboxListCache) return null;
  return {
    items: inboxListCache.items,
    errors: inboxListCache.errors,
    jiraPage: inboxListCache.jiraPage,
    ...(inboxListCache.limited?.length ? { limited: inboxListCache.limited } : {}),
  };
}

export function cacheInboxContinuation(
  projects: readonly { path: string }[],
  query: InboxQuery,
  result: InboxListResult,
) {
  const key = inboxListCacheKey(projects, query);
  const current = inboxListCaches.get(key);
  if (current) inboxListCaches.set(key, { ...current, ...result });
}

export function inboxListIsFresh(
  projects: readonly { path: string }[],
  query: InboxQuery,
  now = Date.now(),
  maxAgeMs = INBOX_CACHE_FRESH_MS,
): boolean {
  const key = inboxListCacheKey(projects, query);
  const inboxListCache = inboxListCaches.get(key);
  return inboxListCache != null && now - inboxListCache.fetchedAt < maxAgeMs;
}

/**
 * Fills a scope that has no list yet from its protected snapshot. The entry has no success
 * time, so the network read still runs; a list that landed first, a cache clear or a lock wins.
 */
export async function hydrateInboxList(
  projects: readonly { path: string }[],
  query: InboxQuery,
): Promise<InboxListResult | null> {
  const key = inboxListCacheKey(projects, query);
  if (inboxListCaches.has(key) || inboxProgressLatest.has(key)) return null;
  const generation = inboxCacheGeneration;
  const snapshot = await readInboxSnapshot(
    key,
    projects.map((project) => project.path),
  );
  if (
    !snapshot ||
    generation !== inboxCacheGeneration ||
    inboxListCaches.has(key) ||
    inboxProgressLatest.has(key)
  )
    return null;
  inboxListCaches.set(key, { key, ...snapshot, fetchedAt: 0 });
  while (inboxListCaches.size > 16) inboxListCaches.delete(inboxListCaches.keys().next().value!);
  return snapshot;
}

/** Preserve the real fetch age when the Inbox query mounts again. */
export function inboxListFetchedAt(
  projects: readonly { path: string }[],
  query: InboxQuery,
): number {
  return inboxListCaches.get(inboxListCacheKey(projects, query))?.fetchedAt ?? 0;
}

let githubWasConnected = false;

export async function githubStatus(): Promise<GithubStatus> {
  const status = await invoke<GithubStatus>("git_github_status");
  // Signed out: the next sign-in may be another account with its own quota, so an old pause
  // no longer applies. The status read only reports state; no credential is touched.
  if (!status.connected) resetGithubReadBlock("local");
  // Lists saved for the signed-out account must not show for the next one.
  if (githubWasConnected && !status.connected) purgeInboxSnapshots();
  githubWasConnected = status.connected;
  return status;
}

/** Whether the active GitHub CLI account has starred Bycoda. */
export function githubBycodaStarStatus(): Promise<GithubStarStatus> {
  return invoke<GithubStarStatus>("github_bycoda_star_status");
}

/** Star Bycoda for the active GitHub CLI account. */
export function starBycodaOnGithub(): Promise<void> {
  return invoke<void>("github_star_bycoda");
}

export function listGithubWorkItems(
  cwd: string,
  repo: string,
  query: GithubWorkItemQuery,
  options?: { force?: boolean },
): Promise<GithubWorkItem[]> {
  const key = JSON.stringify([
    normalizeProjectPath(cwd),
    repo.trim().toLowerCase(),
    query.kind,
    query.assignedToMe,
    query.state,
    query.search.trim(),
  ]);
  const cached = githubLists.get(key);
  if (!options?.force && cached && isReadFresh(cached.at, INBOX_CACHE_FRESH_MS))
    return Promise.resolve(cached.items);
  const pending = githubListsInflight.get(key);
  if (pending) return pending;
  const generation = inboxCacheGeneration;
  const promise = githubRead<GithubWorkItem[]>("git_github_work_items", {
    cwd,
    repo,
    kind: query.kind,
    assignedToMe: query.assignedToMe,
    state: query.state,
    search: query.search.trim(),
    limit: query.state === "all" ? INBOX_ALL_LIMIT : undefined,
  })
    .then((items) => {
      if (generation === inboxCacheGeneration) {
        githubLists.delete(key);
        githubLists.set(key, { items, at: monotonicNow() });
        while (githubLists.size > 128) githubLists.delete(githubLists.keys().next().value!);
      }
      return items;
    })
    .finally(() => {
      if (githubListsInflight.get(key) === promise) githubListsInflight.delete(key);
    });
  githubListsInflight.set(key, promise);
  return promise;
}

function workItemLookupKey(repo: string, kind: GithubTaskKind, number: number): string {
  return `${repo.trim().toLowerCase()}:${kind}:${number}`;
}

export function peekGithubWorkItem(
  repo: string,
  kind: GithubTaskKind,
  number: number,
  cwd?: string,
): GithubWorkItem | null {
  if (!scopeMatches(workItemLookupKey(repo, kind, number), cwd)) return null;
  return workItemByKey.get(workItemLookupKey(repo, kind, number)) ?? null;
}

/** Fetch one exact item after targeted Inbox navigation misses its list cache. */
export function githubWorkItem(
  cwd: string,
  repo: string,
  kind: GithubTaskKind,
  number: number,
  options?: { force?: boolean; maxAgeMs?: number },
): Promise<GithubWorkItem> {
  ensureItemScope(cwd, repo, kind, number);
  const generation = inboxCacheGeneration;
  const key = workItemLookupKey(repo, kind, number);
  const cached = workItemByKey.get(key);
  if (
    cached &&
    !options?.force &&
    (options?.maxAgeMs == null || freshEnough(`item:${key}`, options.maxAgeMs))
  )
    return Promise.resolve(cached);
  if (options?.force) workItemInflight.delete(key);
  const pending = workItemInflight.get(key);
  if (pending) return pending;
  const promise = githubRead<GithubWorkItem>("git_github_work_item", {
    cwd,
    repo,
    kind,
    number,
  })
    .then((item) => {
      if (generation === inboxCacheGeneration && workItemInflight.get(key) === promise)
        remember(workItemByKey, key, item, "item");
      return item;
    })
    .finally(() => {
      if (workItemInflight.get(key) === promise) workItemInflight.delete(key);
    });
  workItemInflight.set(key, promise);
  return promise;
}

export function formatGithubQuery(query: GithubWorkItemQuery): string {
  const parts: string[] = [];
  if (query.assignedToMe) parts.push("assignee:@me");
  parts.push(query.kind === "pr" ? "is:pr" : "is:issue");
  if (query.state === "open") parts.push("is:open");
  const text = query.search.trim();
  if (text) parts.push(text);
  return parts.join(" ");
}

export function githubAvatarUrl(login: string, size = 64): string {
  const name = login.trim();
  if (!name) return "";
  return `https://avatars.githubusercontent.com/${encodeURIComponent(name)}?s=${size}`;
}

export function inboxPersonAvatarUrl(
  provider: InboxProvider,
  login: string,
  avatarUrl?: string,
): string {
  const explicit = avatarUrl?.trim() ?? "";
  if (explicit) return explicit;
  if (provider === "github") return githubAvatarUrl(login);
  return "";
}

export function detailsCacheKey(repo: string, kind: GithubTaskKind, number: number): string {
  return workItemLookupKey(repo, kind, number);
}

export function peekGithubWorkItemDetails(
  repo: string,
  kind: GithubTaskKind,
  number: number,
  cwd?: string,
): GithubWorkItemDetails | null {
  if (!scopeMatches(detailsCacheKey(repo, kind, number), cwd)) return null;
  return detailsByKey.get(detailsCacheKey(repo, kind, number)) ?? null;
}

export async function githubWorkItemDetails(
  cwd: string,
  repo: string,
  kind: GithubTaskKind,
  number: number,
  options?: { maxAgeMs?: number; force?: boolean },
): Promise<GithubWorkItemDetails> {
  ensureItemScope(cwd, repo, kind, number);
  const key = detailsCacheKey(repo, kind, number);
  if (options?.force) {
    detailsByKey.delete(key);
    detailsInflight.delete(key);
  }
  const cached = detailsByKey.get(key);
  if (!options?.force && cached && freshEnough(`details:${key}`, options?.maxAgeMs)) return cached;
  const pending = detailsInflight.get(key);
  if (pending) return pending;
  const generation = inboxCacheGeneration;
  const promise = githubRead<GithubWorkItemDetails>("git_github_work_item_details", {
    cwd,
    repo,
    kind,
    number,
  })
    .then((details) => {
      if (generation === inboxCacheGeneration && detailsInflight.get(key) === promise)
        remember(detailsByKey, key, details, "details");
      return details;
    })
    .finally(() => {
      if (detailsInflight.get(key) === promise) detailsInflight.delete(key);
    });
  detailsInflight.set(key, promise);
  return promise;
}

export function peekGithubWorkItemThread(
  repo: string,
  kind: GithubTaskKind,
  number: number,
  cwd?: string,
): GithubWorkItemThread | null {
  if (!scopeMatches(detailsCacheKey(repo, kind, number), cwd)) return null;
  return threadByKey.get(detailsCacheKey(repo, kind, number)) ?? null;
}

export async function githubWorkItemThread(
  cwd: string,
  repo: string,
  kind: GithubTaskKind,
  number: number,
  options?: { force?: boolean; maxAgeMs?: number },
): Promise<GithubWorkItemThread> {
  ensureItemScope(cwd, repo, kind, number);
  const key = detailsCacheKey(repo, kind, number);
  if (options?.force) {
    threadByKey.delete(key);
    threadInflight.delete(key);
  }
  const cached = threadByKey.get(key);
  if (!options?.force && cached && freshEnough(`thread:${key}`, options?.maxAgeMs)) return cached;
  const generation = inboxCacheGeneration;
  const pending = threadInflight.get(key);
  if (pending) return pending;
  const promise = githubRead<GithubWorkItemThread>("git_github_work_item_thread", {
    cwd,
    repo,
    kind,
    number,
  })
    .then((thread) => {
      if (generation === inboxCacheGeneration && threadInflight.get(key) === promise)
        remember(threadByKey, key, thread, "thread");
      return thread;
    })
    .finally(() => {
      if (threadInflight.get(key) === promise) threadInflight.delete(key);
    });
  threadInflight.set(key, promise);
  return promise;
}

export async function githubWorkItemComment(
  cwd: string,
  repo: string,
  kind: GithubTaskKind,
  number: number,
  body: string,
  options?: { inReplyTo?: string },
): Promise<string> {
  ensureItemScope(cwd, repo, kind, number);
  const generation = inboxCacheGeneration;
  const owner = itemScopes.get(detailsCacheKey(repo, kind, number));
  const url = await invoke<string>("git_github_work_item_comment", {
    cwd,
    repo,
    kind,
    number,
    body: body.trim(),
    inReplyTo: options?.inReplyTo?.trim() ?? "",
  });
  if (
    generation === inboxCacheGeneration &&
    itemScopes.get(detailsCacheKey(repo, kind, number)) === owner
  )
    invalidateGithubWorkItem(repo, kind, number);
  noteWorkItemMutation();
  recordInboxSelfActivity({ provider: "github", kind, number, repo });
  return url;
}

export function githubReviewDecisionLabel(decision: string): string {
  switch (decision.trim().toUpperCase()) {
    case "APPROVED":
      return t("Approved");
    case "CHANGES_REQUESTED":
      return t("Changes requested");
    case "REVIEW_REQUIRED":
      return t("Review required");
    default:
      return "";
  }
}

export function githubReviewStateLabel(state: string): string {
  switch (state.trim().toUpperCase()) {
    case "APPROVED":
      return t("Approved");
    case "CHANGES_REQUESTED":
      return t("Requested changes");
    case "DISMISSED":
      return t("Dismissed");
    case "COMMENTED":
      return t("Commented");
    default:
      return "";
  }
}

export function gitlabAttentionLabel(reason: string): string {
  const action = reason.trim().toLowerCase();
  switch (action) {
    case "assigned":
      return t("Assigned to you");
    case "mentioned":
    case "directly_addressed":
      return t("Mentioned you");
    case "review_requested":
      return t("Review requested");
    case "review_submitted":
      return t("Review submitted");
    case "approval_required":
      return t("Approval required");
    case "build_failed":
      return t("Pipeline failed");
    case "unmergeable":
      return t("Cannot be merged");
    case "merge_train_removed":
      return t("Removed from merge train");
    case "member_access_requested":
      return t("Access requested");
    case "marked":
      return t("Added to your to-dos");
    default:
      return action
        .split("_")
        .filter(Boolean)
        .map((word, index) => (index === 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word))
        .join(" ");
  }
}

export function prDiffCacheKey(repo: string, number: number, fullContext = false): string {
  return `${repo.trim().toLowerCase()}:pr:${number}${fullContext ? ":full" : ""}`;
}

export function peekGithubPrDiff(
  repo: string,
  number: number,
  fullContext = false,
  cwd?: string,
): GithubPrDiff | null {
  if (!scopeMatches(detailsCacheKey(repo, "pr", number), cwd)) return null;
  return prDiffByKey.get(prDiffCacheKey(repo, number, fullContext)) ?? null;
}

export async function githubPrDiff(
  cwd: string,
  repo: string,
  number: number,
  options?: { fullContext?: boolean; maxAgeMs?: number; force?: boolean },
): Promise<GithubPrDiff> {
  ensureItemScope(cwd, repo, "pr", number);
  const fullContext = options?.fullContext === true;
  const key = prDiffCacheKey(repo, number, fullContext);
  if (options?.force) {
    prDiffByKey.delete(key);
    prDiffInflight.delete(key);
  }
  const cached = prDiffByKey.get(key);
  if (!options?.force && cached && freshEnough(`diff:${key}`, options?.maxAgeMs)) return cached;
  const generation = inboxCacheGeneration;
  const pending = prDiffInflight.get(key);
  if (pending) return pending;
  const promise = githubRead<GithubPrDiff>("git_github_pr_diff", {
    cwd,
    repo,
    number,
    fullContext,
  })
    .then((diff) => {
      if (generation === inboxCacheGeneration && prDiffInflight.get(key) === promise) {
        remember(prDiffByKey, key, diff, "diff");
        trimDiffCache(prDiffByKey);
      }
      return diff;
    })
    .finally(() => {
      if (prDiffInflight.get(key) === promise) prDiffInflight.delete(key);
    });
  prDiffInflight.set(key, promise);
  return promise;
}

/** Warm linked-panel data; failures remain retryable when the panel opens. */
export function prefetchGithubWorkItem(
  cwd: string,
  target: { repo: string; kind: GithubTaskKind; number: number },
) {
  const { repo, kind, number } = target;
  const options = { maxAgeMs: GITHUB_WORK_ITEM_FRESH_MS };
  void githubWorkItem(cwd, repo, kind, number, options).catch(() => undefined);
  void githubWorkItemDetails(cwd, repo, kind, number, options).catch(() => undefined);
  void githubWorkItemThread(cwd, repo, kind, number, options).catch(() => undefined);
  if (kind === "pr") void githubPrDiff(cwd, repo, number, options).catch(() => undefined);
}

export async function listInboxItems(
  projects: readonly { path: string }[],
  query: InboxQuery,
  options?: {
    force?: boolean;
    retryFailedOnly?: boolean;
    maxAgeMs?: number;
    onProgress?: (result: InboxListResult) => void;
    /** Keep the settled list as a protected snapshot for the next cold open. */
    snapshot?: boolean;
    background?: InboxBackgroundRead;
  },
): Promise<InboxListResult> {
  const cacheKey = inboxListCacheKey(projects, query);
  const { background } = options ?? {};
  const now = Date.now();
  const polledAt = background && inboxListCaches.get(cacheKey)?.polledAt;
  if (
    !options?.force &&
    !options?.retryFailedOnly &&
    (inboxListIsFresh(projects, query, now, options?.maxAgeMs) ||
      (polledAt !== undefined && now - polledAt < (options?.maxAgeMs ?? INBOX_CACHE_FRESH_MS)))
  ) {
    return peekInboxList(projects, query) ?? { items: [], errors: {} };
  }
  // An opened Inbox never waits for the slower background refresh, which leaves rows out.
  const key = background && !inboxListInflight.has(cacheKey) ? `background:${cacheKey}` : cacheKey;
  const pending = inboxListInflight.get(key);
  let progressStore = inboxProgressStores.get(key);
  if (!progressStore) {
    progressStore = createStore<[InboxListResult]>({
      onError: () => {
        /* A view cannot fail provider discovery. */
      },
    });
    inboxProgressStores.set(key, progressStore);
  }
  const unsubscribeProgress = options?.onProgress
    ? progressStore.subscribe(options.onProgress)
    : undefined;
  const latest = inboxProgressLatest.get(key);
  if (pending && latest && options?.onProgress) {
    try {
      options.onProgress(latest);
    } catch {
      /* A view cannot fail provider discovery. */
    }
  }
  const unsubscribe = () => {
    unsubscribeProgress?.();
    if (!progressStore!.size && inboxProgressStores.get(key) === progressStore)
      inboxProgressStores.delete(key);
  };
  if (pending) return pending.finally(unsubscribe);
  const generation = inboxCacheGeneration;
  const fence = options?.snapshot ? inboxSnapshotFence() : null;
  const promise = fetchInboxItems(projects, query, {
    ...options,
    onProgress: (result) => {
      if (generation !== inboxCacheGeneration) return;
      inboxProgressLatest.set(key, result);
      progressStore!.notify(result);
    },
  })
    .then(({ githubSources, repoSources, ...publicResult }) => {
      let result = publicResult;
      if (generation === inboxCacheGeneration) {
        const previous = inboxListCaches.get(cacheKey);
        // The Inbox was opened meanwhile and read everything: keep its newer rows.
        if (background && previous && previous.fetchedAt > now)
          return peekInboxList(projects, query)!;
        // GitHub, GitLab and Azure DevOps retain failures per source when their
        // jobs ran; a provider-wide merge would also resurrect deleted/closed
        // rows from healthy repositories or sibling kinds.
        const scopedProviders = new Set<InboxProvider>(["github"]);
        if (repoSources?.gitlab) scopedProviders.add("gitlab");
        if (repoSources?.azuredevops) scopedProviders.add("azuredevops");
        const failed = new Set(
          Object.keys(result.errors).filter(
            (provider) => !scopedProviders.has(provider as InboxProvider),
          ),
        );
        const items = dedupeInboxItems(
          [...result.items, ...(previous?.items.filter((item) => failed.has(item.provider)) ?? [])],
          projects.map((project) => project.path),
        );
        result = { ...result, items };
        const readAt = Date.now();
        const oldest = Math.min(
          readAt,
          ...[...(githubSources?.values() ?? [])].map((source) => source.readAt ?? readAt),
        );
        inboxListCaches.delete(cacheKey);
        inboxListCaches.set(cacheKey, {
          key: cacheKey,
          ...result,
          githubSources,
          repoSources,
          // Both keep rows of an earlier read, and only `oldest` tells how old they are.
          fetchedAt: background || options?.retryFailedOnly ? oldest : readAt,
          ...(background ? { polledAt: readAt } : {}),
        });
        while (inboxListCaches.size > 16)
          inboxListCaches.delete(inboxListCaches.keys().next().value!);
        // Never reseal retained rows from a failed provider as a successful fresh read.
        if (fence && !Object.keys(result.errors).length) {
          const paths = projects.map((project) => project.path);
          void saveInboxSnapshot(cacheKey, paths, result, fence);
        }
      }
      return result;
    })
    .finally(() => {
      if (inboxListInflight.get(key) === promise) {
        inboxListInflight.delete(key);
        inboxProgressLatest.delete(key);
      }
    });
  inboxListInflight.set(key, promise);
  return promise.finally(unsubscribe);
}

async function fetchInboxItems(
  projects: readonly { path: string }[],
  query: InboxQuery,
  options?: {
    force?: boolean;
    retryFailedOnly?: boolean;
    onProgress?: (result: InboxListResult) => void;
    background?: InboxBackgroundRead;
  },
): Promise<InboxFetchResult> {
  const unique = uniqueInboxProjects(projects);
  const preferredPaths = unique.map((project) => project.path);
  const cacheKey = inboxListCacheKey(projects, query);
  const currentCache = () => inboxListCaches.get(cacheKey);
  const previousCache = currentCache();
  const previousSources = previousCache?.githubSources;

  // Providers are independent, so a slow one does not hold the others back.
  // Each reports its own error; the merge below keeps the fixed provider order.
  const fetchGithub = async (): Promise<{
    items: InboxItem[];
    error?: string;
    limited?: boolean;
    sources?: Map<string, GithubInboxSource>;
  }> => {
    if (query.githubKinds?.length === 0) return { items: [] };
    const discovery = await settleWithLimit(
      unique.map((project) => () => discoverGithubRepositories(project.path)),
    );
    const resolved = discovery.flatMap((result, index) =>
      result.status === "fulfilled"
        ? result.value.map((repo) => ({ path: unique[index]!.path, repo }))
        : [],
    );
    const grouped = groupProjectsByRepo(resolved);
    const sources = new Map<string, GithubInboxSource>();
    const jobs = grouped.flatMap((project) =>
      (query.githubKinds ?? (["issue", "pr"] as const)).map((kind) => ({
        key: `${normalizeProjectPath(project.path)}:${project.repo.toLowerCase()}:${kind}`,
        project,
        kind,
      })),
    );
    // Preserve repository/kind order when equal-timestamp rows are merged;
    // network completion order must not reorder the collection.
    for (const { key } of jobs) sources.set(key, { items: [] });
    const { background } = options ?? {};
    const kept = new Set<string>();
    if (background) {
      const activeRepos = new Set(
        resolved
          .filter((project) => background.isActive(project))
          .map((project) => project.repo.trim().toLowerCase()),
      );
      // A repository without an earlier good read is read now: rows that first show up in a
      // later refresh would be announced as new.
      const hidden = grouped
        .filter((project) => !activeRepos.has(project.repo.toLowerCase()))
        .map((project) => {
          const keys = jobs.filter((job) => job.project === project).map((job) => job.key);
          const reads = keys.map((key) => previousSources?.get(key));
          return {
            keys,
            known: reads.every((read) => read && !read.error),
            readAt: Math.min(...reads.map((read) => read?.readAt ?? 0)),
          };
        })
        .filter((project) => project.known)
        .sort((a, b) => a.readAt - b.readAt);
      const due = options?.force ? 0 : Math.ceil(hidden.length * INBOX_HIDDEN_SHARE);
      for (const { keys } of hidden.slice(due)) for (const key of keys) kept.add(key);
    }
    await settleWithLimit(
      jobs.map(({ key, project, kind }) => async () => {
        const previous = previousSources?.get(key);
        if (previous && (kept.has(key) || (options?.retryFailedOnly && !previous.error))) {
          sources.set(key, previous);
          return;
        }
        try {
          await background?.ready?.();
          const items = await listGithubWorkItems(
            project.path,
            project.repo,
            { ...query, kind },
            { force: options?.force || options?.retryFailedOnly },
          );
          sources.set(key, {
            items: items.map((item) => ({
              ...item,
              projectPath: project.path,
              provider: "github" as const,
              repo: item.repo || project.repo,
            })),
            readAt: Date.now(),
            ...(inboxReadReachedLimit(items.length, query) ? { limited: true } : {}),
          });
        } catch (error) {
          const message = inboxErrorMessage(error);
          if (forgetMissingGithubCheckout(project.path, message)) {
            sources.delete(key);
            return;
          }
          const current = currentCache();
          const latestPrevious = current?.githubSources?.get(key) ?? previous;
          const retained =
            latestPrevious?.items ??
            current?.items.filter(
              (item) =>
                item.provider === "github" &&
                item.repo.toLowerCase() === project.repo.toLowerCase() &&
                item.kind === kind,
            ) ??
            [];
          sources.set(key, {
            items: retained,
            error: `${project.repo} (${kind}): ${message}`,
            readAt: latestPrevious?.readAt,
            ...(latestPrevious?.limited ? { limited: true } : {}),
          });
        }
      }),
      background ? INBOX_BACKGROUND_CONCURRENCY : INBOX_PROVIDER_CONCURRENCY,
    );
    const discoveryErrors: string[] = [];
    discovery.forEach((result, index) => {
      if (result.status !== "rejected") return;
      const path = unique[index]!.path;
      discoveryErrors.push(`${path}: ${inboxErrorMessage(result.reason)}`);
      // Discovery failure is not evidence that a formerly visible repository
      // was deleted. Preserve only receipts owned by that exact checkout.
      const prefix = `${normalizeProjectPath(path)}:`;
      const current = currentCache();
      const latestSources = current?.githubSources ?? previousSources;
      let retainedFromSources = false;
      for (const [key, previous] of latestSources ?? []) {
        if (key.startsWith(prefix) && !sources.has(key)) {
          sources.set(key, previous);
          retainedFromSources = true;
        }
      }
      if (!retainedFromSources) {
        const retained =
          current?.items.filter(
            (item) =>
              item.provider === "github" &&
              item.projectPath &&
              sameProjectPath(item.projectPath, path),
          ) ?? [];
        if (retained.length)
          sources.set(`discovery:${normalizeProjectPath(path)}`, { items: retained });
      }
    });
    const errors = [
      ...discoveryErrors,
      ...[...sources.values()].flatMap((source) => (source.error ? [source.error] : [])),
    ];
    return {
      sources,
      items: dedupeInboxItems(
        [...sources.values()].flatMap((source) => source.items),
        preferredPaths,
      ),
      ...([...sources.values()].some((source) => source.limited) ? { limited: true } : {}),
      ...(errors.length ? { error: [...new Set(errors)].join("\n") } : {}),
    };
  };

  const fetchLinear = async (): Promise<{
    items: InboxItem[];
    error?: string;
    limited?: boolean;
  }> => {
    if (!(await linearConnected()).connected) return { items: [] };
    try {
      return await fetchLinearInboxItems(query);
    } catch (error) {
      return { items: [], error: inboxErrorMessage(error) };
    }
  };

  const fetchJira = async (): Promise<{
    items: InboxItem[];
    error?: string;
    limited?: boolean;
    jiraPage?: JiraListContinuation;
  }> => {
    if (query.jiraEnabled === false) return { items: [] };
    try {
      if (!(await jiraConnected()).connected) return { items: [] };
      return await fetchJiraInboxItems(query);
    } catch (error) {
      return { items: [], error: inboxErrorMessage(error) };
    }
  };

  const fetchRepositoryProvider = async (
    provider: "gitlab" | "azuredevops",
    connected: () => Promise<{ connected: boolean }>,
  ): Promise<{
    items: InboxItem[];
    error?: string;
    limited?: boolean;
    repoSources?: Map<string, RepoInboxSource>;
  }> =>
    (await connected()).connected
      ? fetchRepositoryInboxItems(provider, unique, query, preferredPaths, () => {
          const cache = currentCache();
          return {
            sources: cache?.repoSources?.[provider],
            items: cache?.items.filter((item) => item.provider === provider) ?? [],
          };
        })
      : { items: [] };

  type ProviderRead = {
    jiraPage?: JiraListContinuation;
    items: InboxItem[];
    error?: string;
    limited?: boolean;
    sources?: Map<string, GithubInboxSource>;
    repoSources?: Map<string, RepoInboxSource>;
  };
  const only = query.onlyProviders;
  const skipped = async (): Promise<ProviderRead> => ({ items: [] });
  const scoped = (provider: InboxProvider, work: () => Promise<ProviderRead>) =>
    isInboxProviderEnabled(provider) && (!only || only.includes(provider)) ? work : skipped;
  const jobs: [InboxProvider, () => Promise<ProviderRead>][] = [
    ["github", scoped("github", fetchGithub)],
    ["linear", scoped("linear", fetchLinear)],
    ["jira", scoped("jira", fetchJira)],
    ["gitlab", scoped("gitlab", () => fetchRepositoryProvider("gitlab", gitlabConnected))],
    [
      "azuredevops",
      scoped("azuredevops", () => fetchRepositoryProvider("azuredevops", azureDevOpsConnected)),
    ],
  ];
  const ready = new Map<InboxProvider, ProviderRead>();
  const previous = peekInboxList(projects, query);
  const [github, linear, jira, gitlab, azuredevops] = await Promise.all(
    jobs.map(async ([provider, work]) => {
      const value: ProviderRead =
        options?.retryFailedOnly && provider !== "github" && previous
          ? {
              items: previous.items.filter((item) => item.provider === provider),
              error: previous.errors[provider],
              ...(provider === "jira" ? { jiraPage: previous.jiraPage } : {}),
              ...(previous.limited?.includes(provider) ? { limited: true } : {}),
            }
          : await work().catch((reason) => ({
              items: [] as InboxItem[],
              error: inboxErrorMessage(reason),
            }));
      ready.set(provider, value);
      const errors: InboxProviderErrors = {};
      for (const [name, result] of ready) if (result.error) errors[name] = result.error;
      const latestPrevious = currentCache() ?? previous;
      const items = dedupeInboxItems(
        [
          ...jobs.flatMap(([name]) => ready.get(name)?.items ?? []),
          ...(latestPrevious?.items.filter((item) => {
            if (!ready.has(item.provider)) return true;
            const entry = ready.get(item.provider);
            return Boolean(entry?.error && item.provider !== "github" && !entry.repoSources);
          }) ?? []),
        ],
        preferredPaths,
      );
      const limited = jobs.map(([name]) => name).filter((name) => ready.get(name)?.limited);
      if (items.length || Object.keys(errors).length || limited.length) {
        options?.onProgress?.({
          items,
          errors,
          jiraPage: ready.get("jira")?.jiraPage,
          pendingProviders: jobs.map(([name]) => name).filter((name) => !ready.has(name)),
          ...(limited.length ? { limited } : {}),
        });
      }
      return value;
    }),
  );
  const errors: InboxProviderErrors = {};
  if (github.error) errors.github = github.error;
  if (linear.error) errors.linear = linear.error;
  if (jira.error) errors.jira = jira.error;
  if (gitlab.error) errors.gitlab = gitlab.error;
  if (azuredevops.error) errors.azuredevops = azuredevops.error;
  const limited = jobs.map(([name]) => name).filter((name) => ready.get(name)?.limited);

  const repoSources: RepoInboxSources = {};
  if (gitlab.repoSources) repoSources.gitlab = gitlab.repoSources;
  if (azuredevops.repoSources) repoSources.azuredevops = azuredevops.repoSources;

  const latestPrevious = currentCache() ?? previous;
  return {
    jiraPage: jira.jiraPage ?? (jira.error ? latestPrevious?.jiraPage : undefined),
    githubSources: github.sources,
    ...(Object.keys(repoSources).length ? { repoSources } : {}),
    items: dedupeInboxItems(
      [...github.items, ...linear.items, ...jira.items, ...gitlab.items, ...azuredevops.items],
      preferredPaths,
    ),
    errors,
    ...(limited.length ? { limited } : {}),
  };
}

function isExpectedRepoDiscoveryNonMatch(
  provider: "gitlab" | "azuredevops",
  error: unknown,
): boolean {
  const message = inboxErrorMessage(error).trim();
  const lower = message.toLowerCase();
  if (provider === "gitlab" && lower === "no gitlab remote matches the configured host")
    return true;
  if (
    provider === "azuredevops" &&
    lower === "no azure devops remote matches the configured organization"
  )
    return true;
  // Stale recents (deleted folders) and non-Git folders must stay quiet like GitHub discovery.
  if (
    /^cannot open working directory: [^\r\n]+(?:\(os error [23]\)|not a directory)\s*$/i.test(
      message,
    )
  )
    return true;
  if (
    /not a git repository|^no git remotes found\s*$|\(os error 267\)/i.test(message) &&
    !/executable|program|command not found|failed to (?:spawn|start)/i.test(message)
  )
    return true;
  return false;
}

async function fetchRepositoryInboxItems(
  provider: "gitlab" | "azuredevops",
  projects: readonly { path: string }[],
  query: InboxQuery,
  preferredPaths: readonly string[],
  readPrevious: () => {
    sources?: Map<string, RepoInboxSource>;
    items: readonly InboxItem[];
  },
): Promise<{
  items: InboxItem[];
  error?: string;
  limited?: boolean;
  repoSources: Map<string, RepoInboxSource>;
}> {
  const { findRepo, listTodos, listWorkItems, toInboxItem } =
    provider === "gitlab"
      ? {
          findRepo: gitlabRepo,
          listTodos: listGitlabTodos,
          listWorkItems: listGitlabWorkItems,
          toInboxItem: gitlabWorkItemToInboxItem,
        }
      : {
          findRepo: azureDevOpsRepo,
          listTodos: listAzureDevOpsTodos,
          listWorkItems: listAzureDevOpsWorkItems,
          toInboxItem: azureDevOpsWorkItemToInboxItem,
        };
  const localProjects = projects.filter(
    (project) => !isRemoteProjectPath(project.path) && !/^remote:/i.test(project.path),
  );
  const discovery = await settleWithLimit(
    localProjects.map((project) => async () => ({
      path: project.path,
      repo: (await findRepo(project.path)).trim(),
    })),
  );
  const resolved = discovery.flatMap((result) =>
    result.status === "fulfilled" && result.value.repo.length > 0 ? [result.value] : [],
  );
  const grouped = groupProjectsByRepo(resolved);
  const sources = new Map<string, RepoInboxSource>();

  if (query.assignedToMe) {
    // Assigned todos are account-wide; local repository lookup only fills projectPath mapping.
    const localPathByRepo = new Map(
      grouped.map((project) => [project.repo.toLowerCase(), project.path]),
    );
    const jobs = (["issue", "pr"] as const).map((kind) => ({
      key: `assigned:${kind}`,
      kind,
    }));
    for (const { key } of jobs) sources.set(key, { items: [] });
    await settleWithLimit(
      jobs.map(({ key, kind }) => async () => {
        try {
          const items = await listTodos({
            kind,
            limit: query.state === "all" ? INBOX_ALL_LIMIT : undefined,
          });
          sources.set(key, {
            items: items.map((item) =>
              toInboxItem(item, localPathByRepo.get(item.repo.toLowerCase()) ?? "", item.repo),
            ),
            ...(inboxReadReachedLimit(items.length, query) ? { limited: true } : {}),
          });
        } catch (error) {
          const { sources: previousSources, items: previousItems } = readPrevious();
          const previous = previousSources?.get(key);
          const retained = previous?.items ?? previousItems.filter((item) => item.kind === kind);
          sources.set(key, {
            items: retained,
            error: `Assigned (${kind}): ${inboxErrorMessage(error)}`,
            ...(previous?.limited ? { limited: true } : {}),
          });
        }
      }),
    );
    const errors = [...sources.values()].flatMap((source) => (source.error ? [source.error] : []));
    return {
      repoSources: sources,
      items: dedupeInboxItems(
        [...sources.values()].flatMap((source) => source.items),
        preferredPaths,
      ),
      ...([...sources.values()].some((source) => source.limited) ? { limited: true } : {}),
      ...(errors.length ? { error: [...new Set(errors)].join("\n") } : {}),
    };
  }

  const jobs = grouped.flatMap((project) =>
    (["issue", "pr"] as const).map((kind) => ({
      key: `${normalizeProjectPath(project.path)}:${project.repo.toLowerCase()}:${kind}`,
      project,
      kind,
    })),
  );
  for (const { key } of jobs) sources.set(key, { items: [] });
  await settleWithLimit(
    jobs.map(({ key, project, kind }) => async () => {
      try {
        const items = await listWorkItems(project.path, {
          kind,
          assignedToMe: false,
          state: query.state,
          limit: query.state === "all" ? INBOX_ALL_LIMIT : undefined,
        });
        sources.set(key, {
          items: items.map((item) => toInboxItem(item, project.path, project.repo)),
          ...(inboxReadReachedLimit(items.length, query) ? { limited: true } : {}),
        });
      } catch (error) {
        const { sources: previousSources, items: previousItems } = readPrevious();
        const previous = previousSources?.get(key);
        const retained =
          previous?.items ??
          previousItems.filter(
            (item) => item.repo.toLowerCase() === project.repo.toLowerCase() && item.kind === kind,
          );
        sources.set(key, {
          items: retained,
          error: `${project.repo} (${kind}): ${inboxErrorMessage(error)}`,
          ...(previous?.limited ? { limited: true } : {}),
        });
      }
    }),
  );

  const discoveryErrors: string[] = [];
  discovery.forEach((result, index) => {
    if (result.status !== "rejected") return;
    if (isExpectedRepoDiscoveryNonMatch(provider, result.reason)) return;
    const path = localProjects[index]!.path;
    discoveryErrors.push(`${path}: ${inboxErrorMessage(result.reason)}`);
    const prefix = `${normalizeProjectPath(path)}:`;
    const { sources: previousSources, items: previousItems } = readPrevious();
    let retainedFromSources = false;
    for (const [key, previous] of previousSources ?? []) {
      if (key.startsWith(prefix) && !sources.has(key)) {
        sources.set(key, previous);
        retainedFromSources = true;
      }
    }
    if (!retainedFromSources) {
      const retained = previousItems.filter(
        (item) => item.projectPath && sameProjectPath(item.projectPath, path),
      );
      if (retained.length)
        sources.set(`discovery:${normalizeProjectPath(path)}`, { items: retained });
    }
  });

  const errors = [
    ...discoveryErrors,
    ...[...sources.values()].flatMap((source) => (source.error ? [source.error] : [])),
  ];
  return {
    repoSources: sources,
    items: dedupeInboxItems(
      [...sources.values()].flatMap((source) => source.items),
      preferredPaths,
    ),
    ...([...sources.values()].some((source) => source.limited) ? { limited: true } : {}),
    ...(errors.length ? { error: [...new Set(errors)].join("\n") } : {}),
  };
}

async function fetchLinearInboxItems(
  query: InboxQuery,
): Promise<{ items: InboxItem[]; limited?: boolean }> {
  const hiddenIds = query.linearHiddenTeamIds ?? requireHiddenLinearTeamIds();
  let teamIds: string[] | null = null;
  if (hiddenIds.length > 0) {
    teamIds = linearTeamIdsForFetch(await listLinearTeams(), hiddenIds);
    if (teamIds?.length === 0) return { items: [] };
  }
  const issues = await listLinearIssues({
    assignedToMe: query.assignedToMe,
    state: query.state,
    teamIds: teamIds ?? [],
    limit: query.state === "all" ? INBOX_ALL_LIMIT : undefined,
  });
  // Evaluate truncation on the raw Linear response before hidden-team filtering.
  const limited = inboxReadReachedLimit(issues.length, query);
  const hidden = new Set(hiddenIds);
  return {
    items: issues
      .filter((issue) => hidden.size === 0 || !hidden.has(issue.teamId))
      .map(linearIssueToInboxItem),
    ...(limited ? { limited: true } : {}),
  };
}

async function fetchJiraInboxItems(query: InboxQuery) {
  return fetchJiraInboxPage(query);
}

export function inboxProjectsForRail(recents: RecentProject[], cwd: string): RecentProject[] {
  const map = collectRailProjects(recents, cwd);
  const current = cwd ? map.get(normalizeProjectPath(cwd)) : undefined;
  const rest = [...map.values()].filter(
    (project) => !current || !sameProjectPath(project.path, current.path),
  );
  return current ? [current, ...rest] : rest;
}

export function uniqueInboxProjects(projects: readonly { path: string }[]): { path: string }[] {
  const seen = new Set<string>();
  const unique: { path: string }[] = [];
  for (const project of projects) {
    if (!project.path.trim()) continue;
    const path = normalizeProjectPath(project.path);
    const key = pathKey(path);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push({ path });
  }
  return unique;
}

export function groupProjectsByRepo(
  resolved: readonly { path: string; repo: string }[],
): { path: string; repo: string }[] {
  const seen = new Set<string>();
  const grouped: { path: string; repo: string }[] = [];
  for (const project of resolved) {
    const repo = project.repo.trim().toLowerCase();
    const key = repo || `path:${normalizeProjectPath(project.path)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    grouped.push({
      path: project.path,
      repo: project.repo.trim(),
    });
  }
  return grouped;
}

export function collectInboxResults(
  settled: PromiseSettledResult<InboxItem[]>[],
  preferredPaths: readonly string[] = [],
): { items: InboxItem[]; error?: string } {
  const batches: InboxItem[][] = [];
  const errors: string[] = [];
  for (const result of settled) {
    if (result.status === "fulfilled") batches.push(result.value);
    else errors.push(inboxErrorMessage(result.reason));
  }
  return {
    items: dedupeInboxItems(batches.flat(), preferredPaths),
    ...(errors.length > 0 ? { error: [...new Set(errors)].join("\n") } : {}),
  };
}

function inboxErrorMessage(error: unknown): string {
  return errorText(error);
}

export function inboxIdentityKey(item: {
  provider?: InboxProvider;
  kind: InboxKind;
  number: number;
  repo: string;
  url: string;
  identifier?: string;
  id?: string;
}): string {
  if (item.provider === "linear") {
    const identity = item.identifier?.trim() || item.id?.trim();
    if (identity) return identity.toLowerCase();
    return `linear:${item.number}`;
  }
  if (item.provider === "jira") {
    // The numeric id survives an issue moving projects; its key does not.
    const identity = item.id?.trim() || item.identifier?.trim();
    if (identity) return identity.toLowerCase();
    return `jira:${item.number}`;
  }
  const repo = item.repo.trim().toLowerCase();
  if (repo) return `${repo}:${item.kind}:${item.number}`;
  const url = item.url.trim().toLowerCase();
  if (url) return url;
  return `${item.kind}:${item.number}`;
}

export function dedupeInboxItems(
  items: readonly InboxItem[],
  preferredPaths: readonly string[] = [],
): InboxItem[] {
  const rank = new Map(preferredPaths.map((path, index) => [normalizeProjectPath(path), index]));
  const best = new Map<string, InboxItem>();
  for (const item of items) {
    // Keyed with the provider prefix so identical repo/kind/number triples
    // from different providers never collapse into one card.
    const key = inboxItemKey(item);
    const current = best.get(key);
    if (!current || preferInboxItem(item, current, rank)) best.set(key, item);
  }
  return sortInboxItems([...best.values()]);
}

function preferInboxItem(next: InboxItem, current: InboxItem, rank: Map<string, number>): boolean {
  const nextRank = rank.get(normalizeProjectPath(next.projectPath)) ?? Number.POSITIVE_INFINITY;
  const currentRank =
    rank.get(normalizeProjectPath(current.projectPath)) ?? Number.POSITIVE_INFINITY;
  if (nextRank !== currentRank) return nextRank < currentRank;
  return next.projectPath.localeCompare(current.projectPath) < 0;
}

export function sortInboxItems(items: InboxItem[]): InboxItem[] {
  return [...items].sort((a, b) => {
    const updated = (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0);
    if (updated !== 0) return updated;
    if (a.projectPath !== b.projectPath) {
      return a.projectPath.localeCompare(b.projectPath);
    }
    if (a.kind !== b.kind) return a.kind.localeCompare(b.kind);
    return b.number - a.number;
  });
}

export function inboxItemKey(item: InboxItem): string {
  return `${item.provider}:${inboxIdentityKey(item)}`;
}

export function inboxItemStatus(item: {
  kind: InboxKind;
  state: string;
  draft: boolean;
  stateType?: string;
}): string {
  if (item.kind === "linear") {
    const type = item.stateType?.trim().toLowerCase();
    if (type === "completed" || type === "canceled") return "Closed";
    return "Open";
  }
  if (item.kind === "jira") {
    return item.stateType?.trim().toLowerCase() === "done" ? "Closed" : "Open";
  }
  if (item.draft) return "Draft";
  if (item.state === "merged") return "Merged";
  if (item.state === "closed") return "Closed";
  return "Open";
}

export function matchesInboxQuery(item: InboxItem, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const kind =
    item.kind === "pr"
      ? item.provider === "gitlab"
        ? "merge request mr"
        : "pull request pr"
      : item.kind === "linear"
        ? "linear issue"
        : item.kind === "jira"
          ? "jira issue"
          : "issue";
  const haystack = [
    item.title,
    item.repo,
    item.projectPath,
    item.identifier,
    item.teamName,
    item.projectName,
    item.attentionReason,
    kind,
    `#${item.number}`,
    String(item.number),
    ...item.labels.map((label) => label.name),
    ...item.assignees.map((person) => person.login),
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(needle);
}

export function filterInboxItems(items: readonly InboxItem[], query: string): InboxItem[] {
  return items.filter((item) => matchesInboxQuery(item, query));
}

export function inboxItemRef(item: {
  provider?: InboxProvider;
  number: number;
  identifier?: string;
}): string {
  if (item.provider === "linear" || item.provider === "jira") {
    return item.identifier?.trim() || `#${item.number}`;
  }
  return `#${item.number}`;
}

export { inboxStartDraft, inboxComposerCard, composeInboxMessage } from "./inboxComposer";
export type { InboxComposerCard } from "./inboxComposer";
