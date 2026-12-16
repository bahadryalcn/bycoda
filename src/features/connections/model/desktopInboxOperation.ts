import { messagingServices } from "../../../shared/model/managedIntegrations";
import {
  isRemoteJiraOperation,
  type RemoteJiraOperation,
} from "../../inbox/public/jiraBoardProtocol";
import {
  REMOTE_INBOX_PROVIDERS,
  inboxOperationWrites,
  nativeInboxCommand,
  safeInboxError,
  type DesktopInboxReply,
  type RemoteInboxOperation,
  type RemoteInboxList,
  type RemoteInboxProvider,
  type RemoteInboxQuery,
} from "../../inbox/public/remoteInbox";
import {
  experimentalFeatureForInboxProvider,
  isInboxProviderEnabled,
  isMessagingExperimentalEnabled,
} from "../../settings/public/experimentalFeatures";

type RemoteInboxItemTarget = Extract<RemoteInboxOperation, { item: unknown }>["item"];
type CachedReadMetadata = {
  itemIdentity?: string;
  provider?: RemoteInboxProvider;
  identifier?: string;
  origin?: string;
};
type ReadCacheEntry = CachedReadMetadata & {
  expiresAt: number;
  value: unknown;
};
type InFlightReadEntry = CachedReadMetadata & {
  promise: Promise<unknown>;
  invalidated: boolean;
};

const REMOTE_INBOX_READ_CACHE_MAX = 100;
export const REMOTE_INBOX_READ_FRESH_MS = 30_000;
export const REMOTE_INBOX_PROVIDERS_FRESH_MS = 60_000;

const readCache = new Map<string, ReadCacheEntry>();
const inFlightReads = new Map<string, InFlightReadEntry>();

/** Clears the in-memory non-list inbox read cache and in-flight deduplication table. */
export function clearRemoteInboxReadCache(): void {
  readCache.clear();
  inFlightReads.clear();
}

function normalizeInboxPath(path: string): string {
  const value = path.replace(/\\/g, "/").replace(/\/$/, "");
  return /^[a-z]:\//i.test(value) || value.startsWith("//") ? value.toLowerCase() : value;
}

function normalizeOrigin(cwd: string, projectPath?: string): string {
  return normalizeInboxPath(cwd || projectPath || "");
}

function itemIdentityKey(item: RemoteInboxItemTarget, cwd: string): string {
  const origin = normalizeOrigin(cwd, item.projectPath);
  if (item.provider === "linear")
    return JSON.stringify([item.provider, item.kind, item.id ?? "", item.number, origin]);
  if (item.provider === "jira")
    return JSON.stringify([item.provider, item.kind, item.identifier ?? "", item.number, origin]);
  const repo = item.provider === "github" ? item.repo.trim().toLowerCase() : item.repo.trim();
  return JSON.stringify([item.provider, item.kind, repo, item.number, origin]);
}

function touchReadCache(key: string, entry: ReadCacheEntry): void {
  readCache.delete(key);
  readCache.set(key, entry);
  while (readCache.size > REMOTE_INBOX_READ_CACHE_MAX) {
    const oldest = readCache.keys().next().value;
    if (oldest === undefined) break;
    readCache.delete(oldest);
  }
}

function cachedRead(
  key: string,
  ttlMs: number,
  meta: CachedReadMetadata,
  run: () => Promise<unknown>,
): Promise<unknown> {
  const cached = readCache.get(key);
  if (cached) {
    if (cached.expiresAt > Date.now()) {
      touchReadCache(key, cached);
      return Promise.resolve(cached.value);
    }
    readCache.delete(key);
  }
  const existing = inFlightReads.get(key);
  if (existing) return existing.promise;
  const entry: InFlightReadEntry = {
    ...meta,
    invalidated: false,
    promise: Promise.resolve(),
  };
  inFlightReads.set(key, entry);
  entry.promise = (async () => {
    try {
      const value = await run();
      if (!entry.invalidated) {
        touchReadCache(key, {
          ...meta,
          expiresAt: Date.now() + ttlMs,
          value,
        });
      }
      return value;
    } finally {
      if (inFlightReads.get(key) === entry) inFlightReads.delete(key);
    }
  })();
  return entry.promise;
}

function invalidateMatchingReads(matcher: (entry: CachedReadMetadata) => boolean): void {
  for (const [key, entry] of readCache) {
    if (matcher(entry)) readCache.delete(key);
  }
  for (const [key, entry] of inFlightReads) {
    if (matcher(entry)) {
      entry.invalidated = true;
      inFlightReads.delete(key);
    }
  }
}

function invalidateForWrite(operation: RemoteInboxOperation): void {
  if (!inboxOperationWrites(operation)) return;
  if (operation.action === "jira-board-transition" || operation.action === "jira-board-move") {
    const origin = normalizeOrigin(operation.cwd);
    invalidateMatchingReads(
      (entry) =>
        entry.provider === "jira" &&
        entry.identifier === operation.key &&
        (!entry.origin || !origin || entry.origin === origin),
    );
    return;
  }
  if ("item" in operation) {
    const identity = itemIdentityKey(operation.item, operation.cwd);
    invalidateMatchingReads((entry) => entry.itemIdentity === identity);
  }
}

async function runWithWriteInvalidation<T>(
  operation: RemoteInboxOperation,
  execute: () => Promise<T>,
): Promise<T> {
  invalidateForWrite(operation);
  try {
    return await execute();
  } finally {
    invalidateForWrite(operation);
  }
}

export type DesktopInboxRunner = {
  invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
  /**
   * `refresh` is the owner's explicit refresh: read every provider again. Otherwise a recent list
   * may answer. `onlyProviders` limits which providers are contacted at all.
   */
  list: (
    projects: { path: string }[],
    query: Omit<RemoteInboxQuery, "providers" | "refresh"> & {
      jiraEnabled?: boolean;
      onlyProviders?: RemoteInboxProvider[];
    },
    options?: { refresh?: boolean },
  ) => Promise<RemoteInboxList>;
  results: Map<string, DesktopInboxReply>;
  running: Set<string>;
  onNotesChanged?: () => void | Promise<void>;
  jira?: (operation: RemoteJiraOperation, deadline?: number) => Promise<unknown>;
};

/**
 * How old a list a paired phone may be answered from. The desktop's own Inbox and earlier phone
 * reads fill the same cache, so opening or re-filtering on the phone does not ask every provider
 * again; the owner's explicit refresh always does.
 */
export const REMOTE_INBOX_LIST_FRESH_MS = 60_000;

/** A phone's list read: a recent cached list answers at once, anything else reads the providers. */
export async function readRemoteInboxList<Query, Result>(
  cache: {
    fresh: (query: Query, maxAgeMs: number) => boolean;
    peek: (query: Query) => Result | null;
    read: (query: Query) => Promise<Result>;
  },
  query: Query,
  options?: { refresh?: boolean },
): Promise<Result> {
  if (!options?.refresh && cache.fresh(query, REMOTE_INBOX_LIST_FRESH_MS)) {
    const cached = cache.peek(query);
    if (cached) return cached;
  }
  return cache.read(query);
}

/** Executes only existing inbox contracts; auth/config/shell commands are absent. */
export async function executeDesktopInboxOperation(
  operation: RemoteInboxOperation,
  runner: Pick<DesktopInboxRunner, "invoke" | "list" | "jira">,
  deadline?: number,
): Promise<unknown> {
  if (isRemoteJiraOperation(operation)) {
    if (!runner.jira) throw new Error("Update the desktop for scoped Jira board access");
    const jira = runner.jira;
    return runWithWriteInvalidation(operation, () => jira(operation, deadline));
  }
  if (operation.action === "jira-comment-images") {
    return runWithWriteInvalidation(operation, () =>
      runner.invoke("jira_agent_comment_with_images", { permit: operation.permit, deadline }),
    );
  }
  if (operation.action === "review") {
    if (
      !Number.isSafeInteger(deadline) ||
      Number(deadline) <= Date.now() ||
      Number(deadline) > Date.now() + 120_000
    )
      throw new Error(
        "The desktop review approval deadline is missing or expired. Update the host and review again.",
      );
    return runWithWriteInvalidation(operation, () =>
      runner.invoke("desktop_inbox_review", { operation, deadline }),
    );
  }
  if (operation.action === "providers") {
    const enabled = REMOTE_INBOX_PROVIDERS.filter((provider) => isInboxProviderEnabled(provider));
    const key = JSON.stringify(["providers", enabled]);
    const providers = await cachedRead(key, REMOTE_INBOX_PROVIDERS_FRESH_MS, {}, () => {
      const commands = {
        github: "git_github_status",
        gitlab: "gitlab_status",
        azuredevops: "azure_devops_status",
        linear: "linear_status",
        jira: "jira_status",
      };
      return Promise.all(
        REMOTE_INBOX_PROVIDERS.map(async (provider) => {
          const experimental = experimentalFeatureForInboxProvider(provider) !== null;
          if (!isInboxProviderEnabled(provider)) {
            return {
              provider,
              connected: false,
              ...(experimental ? { experimental: true, experimentalDisabled: true } : {}),
            };
          }
          try {
            const status = (await runner.invoke(commands[provider])) as {
              connected?: boolean;
            };
            return {
              provider,
              connected: status?.connected === true,
              ...(experimental ? { experimental: true } : {}),
            };
          } catch (error) {
            return {
              provider,
              connected: false,
              error: safeInboxError(error),
              ...(experimental ? { experimental: true } : {}),
            };
          }
        }),
      );
    });
    if (!operation.managed) return providers;
    // Only the service's connection flag crosses the bridge. Never send account identifiers.
    const messages = messagingServices.filter(isMessagingExperimentalEnabled);
    if (!messages.length) return providers;
    const accounts = await runner.invoke("messaging_list_accounts").catch(() => []);
    if (!Array.isArray(accounts)) return providers;
    return [
      ...(providers as unknown[]),
      ...messages.map((provider) => ({
        provider,
        connected: accounts.some(
          (account) => account?.provider === provider && account.connected === true,
        ),
      })),
    ];
  }
  if (operation.action === "list") {
    const { providers, refresh, ...query } = operation.query;
    const enabledProviders = REMOTE_INBOX_PROVIDERS.filter((provider) =>
      isInboxProviderEnabled(provider),
    );
    const scopedProviders = providers
      ? providers.filter((provider) => isInboxProviderEnabled(provider))
      : enabledProviders;
    const wanted = (provider: string) =>
      scopedProviders.includes(provider as (typeof scopedProviders)[number]);
    // Providers that were not asked for or are disabled in Experimentals are never contacted.
    const value = await runner.list(
      operation.projects,
      {
        ...query,
        onlyProviders: [...scopedProviders],
        ...(wanted("github") ? {} : { githubKinds: [] }),
        ...(wanted("jira") ? {} : { jiraEnabled: false }),
      },
      refresh ? { refresh: true } : undefined,
    );
    return {
      ...value,
      ...(operation.omittedProjects ? { omittedProjects: operation.omittedProjects } : {}),
      items: value.items.filter((item) => wanted(item.provider)),
      errors: Object.fromEntries(
        Object.entries(value.errors)
          .filter(([provider]) => wanted(provider))
          .map(([provider, error]) => [provider, safeInboxError(error)]),
      ),
    };
  }
  if (operation.action === "record-bundle") {
    const tasks: {
      key: "details" | "thread" | "checks";
      promise: Promise<unknown>;
    }[] = [
      {
        key: "details",
        promise: executeDesktopInboxOperation(
          { action: "details", item: operation.item, cwd: operation.cwd },
          runner,
          deadline,
        ),
      },
      {
        key: "thread",
        promise: executeDesktopInboxOperation(
          { action: "thread", item: operation.item, cwd: operation.cwd },
          runner,
          deadline,
        ),
      },
    ];
    if (
      operation.includeChecks &&
      operation.item.provider === "github" &&
      operation.item.kind === "pr"
    ) {
      tasks.push({
        key: "checks",
        promise: executeDesktopInboxOperation(
          { action: "checks", item: operation.item, cwd: operation.cwd },
          runner,
          deadline,
        ),
      });
    }
    const settled = await Promise.allSettled(tasks.map((task) => task.promise));
    let details: unknown;
    let thread: unknown;
    let checks: unknown;
    const errors: Partial<Record<"details" | "thread" | "checks", string>> = {};
    settled.forEach((outcome, index) => {
      const key = tasks[index]!.key;
      if (outcome.status === "fulfilled") {
        if (key === "details") details = outcome.value;
        else if (key === "thread") thread = outcome.value;
        else checks = outcome.value;
      } else {
        errors[key] = safeInboxError(outcome.reason);
      }
    });
    return {
      ...(details !== undefined ? { details } : {}),
      ...(thread !== undefined ? { thread } : {}),
      ...(checks !== undefined ? { checks } : {}),
      ...(Object.keys(errors).length ? { errors } : {}),
    };
  }
  if (
    ![
      "details",
      "thread",
      "checks",
      "reviewers",
      "labels",
      "reaction",
      "comment",
      "pr-action",
      "review-context",
      "review",
    ].includes(operation.action)
  )
    throw new Error("Unsupported desktop inbox operation.");
  const { command, args } = nativeInboxCommand(operation);
  const isCachedRead =
    operation.action === "details" ||
    operation.action === "thread" ||
    operation.action === "checks" ||
    operation.action === "review-context" ||
    ((operation.action === "reviewers" || operation.action === "labels") &&
      operation.mode === "list");
  if (isCachedRead) {
    const itemIdentity = itemIdentityKey(operation.item, operation.cwd);
    const keyParts =
      operation.action === "reviewers" || operation.action === "labels"
        ? ["read", operation.action, operation.mode, itemIdentity]
        : ["read", operation.action, itemIdentity];
    return cachedRead(
      JSON.stringify(keyParts),
      REMOTE_INBOX_READ_FRESH_MS,
      {
        itemIdentity,
        provider: operation.item.provider,
        ...(operation.item.identifier ? { identifier: operation.item.identifier } : {}),
        origin: normalizeOrigin(operation.cwd, operation.item.projectPath),
      },
      () => runner.invoke(command, args),
    );
  }
  return runWithWriteInvalidation(operation, () => runner.invoke(command, args));
}
