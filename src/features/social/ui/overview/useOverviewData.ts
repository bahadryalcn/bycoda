import { redactDiagnosticText } from "@bycoda/account-contracts";
import { useEffect, useRef, useState } from "react";
import { t } from "../../../../shared/i18n";
import type { SocialAccountRequest } from "../../model/accountRequests";
import type {
  Capability,
  SocialAccount,
  SocialCampaign,
  SocialContact,
  SocialDraft,
  SocialJob,
  SocialSnapshot,
  SocialReplyReplacement,
  SocialThread,
  SocialWorkspaceQuery,
} from "../../model/social";
import type { NeedsHumanItem } from "../../model/socialActions";
import type { PendingPlatformRequest } from "../../model/socialAttention";
import type { SocialClient } from "../../model/socialClient";
import { socialQueryScope } from "../../model/socialQuery";
import type { YouTubeOperation } from "../../model/youtubeManagement";
import { readInstagramDecisions } from "../inbox/InstagramModerationReviews";
import { appendSocialWorkspacePage, socialRows } from "../../model/socialWorkspace";
import { startOfLocalDay } from "./overviewModel";

const OVERVIEW_POLL_MS = 30_000;
const NEXT_POSTS_WINDOW_MS = 14 * 86_400_000;
const NEXT_POSTS_LIMIT = 20;
const ATTENTION_LIMIT = 50;

export type OverviewSourceError = {
  id: string;
  message: string;
  details?: string;
};

type OverviewState = {
  scope: string;
  checkedAt?: number;
  accountsSnapshot?: SocialSnapshot;
  accounts: SocialAccount[];
  capabilities: Record<string, Capability[]>;
  accountsLoaded: boolean;
  accountsLoading: boolean;
  accountsError?: string;
  scheduledJobs: SocialJob[];
  scheduledCampaigns: SocialCampaign[];
  scheduledLoaded: boolean;
  more?: boolean;
  moreSchedule?: boolean;
  recoveryReady?: boolean;
  currentReplyDraftIds?: string[];
  replyReplacements?: SocialReplyReplacement[];
  historyJobs: SocialJob[];
  drafts: SocialDraft[];
  contacts: SocialContact[];
  threads: SocialThread[];
  needsHuman: NeedsHumanItem[];
  needsHumanKnown: boolean;
  accountRequests: SocialAccountRequest[];
  platformRequests: PendingPlatformRequest[];
  sourceErrors: OverviewSourceError[];
};

function emptyState(scope: string): OverviewState {
  return {
    scope,
    accounts: [],
    capabilities: {},
    accountsLoaded: false,
    accountsLoading: false,
    scheduledJobs: [],
    scheduledCampaigns: [],
    scheduledLoaded: false,
    historyJobs: [],
    drafts: [],
    contacts: [],
    threads: [],
    needsHuman: [],
    needsHumanKnown: false,
    accountRequests: [],
    platformRequests: [],
    sourceErrors: [],
  };
}

function diagnosticOf(caught: unknown): string | undefined {
  if (!(caught instanceof Error) || !caught.message) return undefined;
  return redactDiagnosticText(caught.message) || undefined;
}

type WorkspacePage = {
  signature: string;
  snapshot: SocialSnapshot;
  offsets: NonNullable<SocialWorkspaceQuery["offsets"]>;
};
type RequestPage = { signature: string; items: PendingPlatformRequest[]; next?: string };
function overviewPages(scope: string, client: SocialClient) {
  return {
    scope,
    client,
    sections: new Map<string, WorkspacePage[]>(),
    platforms: new Map<string, RequestPage[]>(),
  };
}
export async function readPages(
  client: SocialClient,
  query: SocialWorkspaceQuery,
  limit: number,
  alive: () => boolean,
  cache = new Map<string, WorkspacePage[]>(),
  expand = false,
) {
  const key = query.section!;
  const fields: ("jobs" | "threads" | "drafts")[] =
    key === "inbox" ? ["threads", "drafts"] : ["jobs"];
  const saved = cache.get(key) ?? [];
  const pages = saved.slice();
  const advance = (page: WorkspacePage) => {
    const offsets: WorkspacePage["offsets"] = {};
    for (const field of fields) {
      const detail = page.snapshot.pages?.[field];
      if (!detail) continue;
      const length = page.snapshot[field]?.length ?? 0;
      if (detail.offset + length < detail.total) {
        if (!length || detail.offset !== (page.offsets[field] ?? 0)) throw Error("Incomplete page");
        offsets[field] = detail.offset + length;
      } else if (detail.offset) offsets[field] = detail.offset;
    }
    return offsets;
  };
  const hasMore = (page: WorkspacePage) =>
    fields.some((field) => {
      const info = page.snapshot.pages?.[field];
      return info && info.offset + (page.snapshot[field]?.length ?? 0) < info.total;
    });
  // A cursor includes the Host revision, query filters and offset. Compare only
  // the first page with its previous version before reusing any later offset.
  let at = 0;
  let reads = limit;
  for (let i = 0; i < reads && alive(); i++) {
    if (at && !hasMore(pages[at - 1])) break;
    const offsets = at ? advance(pages[at - 1]) : {};
    const { snapshot, cursor } = await client.sectionSnapshot({
      ...query,
      ...(at ? { offsets } : {}),
    });
    if (!snapshot) throw Error("Missing section");
    const signature = JSON.stringify([
      query,
      cursor,
      ...fields.map((field) => [
        snapshot.pages?.[field],
        snapshot[field]?.map((row) => [row.id, "status" in row ? row.status : undefined]),
      ]),
    ]);
    const reuse = at === 0 && pages[0]?.signature === signature;
    if (at === 0 && !reuse) pages.length = 0;
    pages[at++] = { snapshot, offsets, signature };
    if (!hasMore(pages[at - 1])) {
      pages.length = at;
      break;
    }
    if (reuse) {
      if (!expand) break;
      at = pages.length;
      reads = 2;
    }
  }
  if (!pages.length || !alive()) throw Error("Inactive overview");
  cache.set(key, pages);
  let snapshot: SocialSnapshot | undefined;
  for (const page of pages)
    snapshot = appendSocialWorkspacePage(snapshot, page.snapshot, page.offsets);
  return { snapshot, more: hasMore(pages[pages.length - 1]) };
}

export const youtubeOperations = (client: SocialClient, accountId: string, cursor?: string) =>
  client.request<{ items: YouTubeOperation[]; next?: string; revision?: number }>(
    "youtube.operations.list",
    {
      accountId,
      ...(cursor ? { cursor } : {}),
    },
  );

export async function readPlatformRequests(
  client: SocialClient,
  accounts: readonly SocialAccount[],
  limit: number,
  alive: () => boolean,
  cache = new Map<string, RequestPage[]>(),
  expand = false,
) {
  let failed = false,
    more = false;
  if (typeof client.request !== "function") return { items: [], failed, more };
  const tasks: Promise<PendingPlatformRequest[]>[] = [];

  const readPending = async (account: SocialAccount) => {
    const key = account.platform + ":" + account.id;
    const pages = (cache.get(key) ?? []).slice();
    let at = 0;
    let reads = limit;
    try {
      for (let i = 0; i < reads && alive(); i++) {
        const cursor = at ? pages[at - 1].next : undefined;
        if (at && !cursor) break;
        const items: PendingPlatformRequest[] = [];
        let next: string | undefined;
        let signature: string;
        if (account.platform === "instagram") {
          const page = await readInstagramDecisions(client, { accountId: account.id }, cursor);
          // Account revisions cover changes behind an unchanged first page.
          signature = at ? "" : JSON.stringify([page.revision, page.next, page.requests]);
          next = page.next;
          for (const row of page.requests)
            if (row.status === "pending" && row.threadId && row.accountId === account.id)
              items.push({
                id: row.id,
                accountId: account.id,
                platform: "instagram",
                source: "instagram_comments",
                summary: t("Instagram comment moderation: {p0}", { p0: row.action }),
                at: row.createdAt,
                moderation: row,
              });
        } else {
          const page = await youtubeOperations(client, account.id, cursor);
          signature = at ? "" : JSON.stringify([page.revision, page.next, page.items]);
          next = page.next;
          for (const row of page.items)
            if (row.accountId === account.id && row.status === "awaiting_approval")
              items.push({
                id: row.id,
                accountId: account.id,
                platform: "youtube",
                source: "youtube",
                summary: t("Pending YouTube request"),
                at: row.createdAt,
                operation: row,
              });
        }
        const reuse = at === 0 && pages[0]?.signature === signature;
        if (at === 0 && !reuse) pages.length = 0;
        pages[at++] = { items, next, signature };
        if (!next) {
          pages.length = at;
          break;
        }
        if (reuse) {
          if (!expand) break;
          at = pages.length;
          reads = 2;
        }
      }
      if (alive()) cache.set(key, pages);
    } catch {
      failed = true;
    }
    if (pages[pages.length - 1]?.next) more = true;
    return [
      ...new Map(
        pages
          .flatMap((p) => p.items)
          .reverse()
          .map((row) => [row.id, row]),
      ).values(),
    ];
  };
  for (const account of accounts) {
    if (!account.connected) continue;
    if (account.platform === "facebook") {
      tasks.push(
        client
          .request<{
            requests?: Array<{
              id: string;
              status?: string;
              summary?: string;
              kind?: string;
              createdAt?: number;
            }>;
          }>("facebook.management.list", { accountId: account.id })
          .then((res) =>
            (res?.requests ?? [])
              .filter((item) => item.status === "pending")
              .map((item) => ({
                id: item.id,
                accountId: account.id,
                platform: "facebook" as const,
                source: "facebook" as const,
                summary: item.summary || item.kind || t("Pending Facebook request"),
                at: item.createdAt ?? 0,
              })),
          )
          .catch(() => {
            failed = true;
            return [];
          }),
      );
    } else if (account.platform === "instagram") {
      tasks.push(
        client
          .request<{
            requests?: Array<{
              id: string;
              status?: string;
              summary?: string;
              kind?: string;
              createdAt?: number;
            }>;
          }>("instagram.management.list", { accountId: account.id })
          .then((res) =>
            (res?.requests ?? [])
              .filter((item) => item.status === "pending")
              .map((item) => ({
                id: item.id,
                accountId: account.id,
                platform: "instagram" as const,
                source: "instagram" as const,
                summary: item.summary || item.kind || t("Pending Instagram request"),
                at: item.createdAt ?? 0,
              })),
          )
          .catch(() => {
            failed = true;
            return [];
          }),
      );
      tasks.push(readPending(account));
    } else if (account.platform === "youtube") {
      tasks.push(readPending(account));
    } else if (account.platform === "snapchat") {
      tasks.push(
        client
          .request<
            Array<{
              id: string;
              status?: string;
              summary?: string;
              kind?: string;
              createdAt?: number;
            }>
          >("snapchat.review.list", { accountId: account.id })
          .then((rows) =>
            (Array.isArray(rows) ? rows : [])
              .filter((item) => item.status === "pending")
              .map((item) => ({
                id: item.id,
                accountId: account.id,
                platform: "snapchat" as const,
                source: "snapchat" as const,
                summary: item.summary || item.kind || t("Pending Snapchat request"),
                at: item.createdAt ?? 0,
              })),
          )
          .catch(() => {
            failed = true;
            return [];
          }),
      );
    } else if (account.platform === "tiktok") {
      tasks.push(
        client
          .request<Array<{ id: string; state?: string; summary?: string; at?: number }>>(
            "tiktok.changes.list",
            { accountId: account.id },
          )
          .then((rows) =>
            (Array.isArray(rows) ? rows : [])
              .filter((item) => item.state === "pending")
              .map((item) => ({
                id: item.id,
                accountId: account.id,
                platform: "tiktok" as const,
                source: "tiktok" as const,
                summary: item.summary || t("Pending TikTok change"),
                at: item.at ?? 0,
              })),
          )
          .catch(() => {
            failed = true;
            return [];
          }),
      );
    }
  }

  const results = await Promise.all(tasks);
  return { items: results.flat(), failed, more };
}

/**
 * Overview data reader: accounts, 14-day scheduled publish jobs (from start of today),
 * held/failed/uncertain history jobs, unapproved reply drafts, browser checks, account requests,
 * and pending platform requests. Each source fails independently and stale replies are dropped.
 */
export function useOverviewData(
  client: SocialClient,
  projectId: string | undefined,
  active: boolean,
  disabled = false,
) {
  const scopeKey = `${socialQueryScope(client)[1]}:${projectId ?? ""}`;
  const hasSnapshotApi = typeof client.sectionSnapshot === "function";
  const [stored, setStored] = useState<OverviewState>(() => emptyState(scopeKey));
  const pages = useRef(overviewPages(scopeKey, client));
  const expand = useRef<"needs" | "schedule" | undefined>(undefined);
  const [refreshTick, setRefreshTick] = useState(0);
  const currentState = stored.scope === scopeKey ? stored : emptyState(scopeKey);
  const runIdRef = useRef(0);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Polls Overview snapshots only while this Host and project are active and online.
  useEffect(() => {
    if (!active || disabled) return;
    let mounted = true;
    const isCurrent = (runId: number) => mounted && runIdRef.current === runId;

    const load = async () => {
      const runId = ++runIdRef.current;
      if (pages.current.scope !== scopeKey || pages.current.client !== client)
        pages.current = overviewPages(scopeKey, client);
      const cache = pages.current;
      const extension = expand.current;
      expand.current = undefined;
      setStored((prev) => {
        const base = prev.scope === scopeKey ? prev : emptyState(scopeKey);
        return { ...base, accountsLoading: hasSnapshotApi };
      });

      const hasNeedsHumanApi = typeof client.browser?.needsHuman?.list === "function";
      const hasRequestsApi = typeof client.accountRequests?.list === "function";

      const readNeedsHuman = hasNeedsHumanApi
        ? client.browser.needsHuman.list().then(
            (res) => ({ ok: true as const, items: Array.isArray(res?.items) ? res.items : [] }),
            (caught) => ({ ok: false as const, error: diagnosticOf(caught) }),
          )
        : Promise.resolve(undefined);

      const readRequests = hasRequestsApi
        ? client.accountRequests.list(projectId).then(
            (res) => ({ ok: true as const, items: Array.isArray(res?.items) ? res.items : [] }),
            (caught) => ({ ok: false as const, error: diagnosticOf(caught) }),
          )
        : Promise.resolve(undefined);

      let accountsSnap: SocialSnapshot | undefined;
      let accountsError: string | undefined;
      if (hasSnapshotApi) {
        try {
          const response = await client.sectionSnapshot({ section: "accounts", projectId });
          if (!response?.snapshot) throw new Error("The Host did not return the account snapshot.");
          accountsSnap = response.snapshot;
        } catch (caught) {
          accountsError = diagnosticOf(caught) ?? "";
        }
      }
      if (!isCurrent(runId)) return;

      const accounts = Array.isArray(accountsSnap?.accounts) ? accountsSnap.accounts : [];
      const capabilities = accountsSnap?.capabilities ?? {};

      if (accountsError !== undefined) {
        const [needsHumanRes, requestsRes] = await Promise.all([readNeedsHuman, readRequests]);
        if (!isCurrent(runId)) return;
        const sourceErrors: OverviewSourceError[] = [];
        if (needsHumanRes && !needsHumanRes.ok) {
          sourceErrors.push({
            id: "needsHuman",
            message: t("Waiting browser checks could not be loaded."),
            details: needsHumanRes.error,
          });
        }
        if (requestsRes && !requestsRes.ok) {
          sourceErrors.push({
            id: "accountRequests",
            message: t("Account requests could not be loaded."),
            details: requestsRes.error,
          });
        }
        setStored((prev) => {
          const base = prev.scope === scopeKey ? prev : emptyState(scopeKey);
          return {
            ...base,
            accountsLoading: false,
            accountsError,
            ...(needsHumanRes?.ok
              ? { needsHuman: needsHumanRes.items, needsHumanKnown: true }
              : { needsHumanKnown: false }),
            ...(requestsRes?.ok ? { accountRequests: requestsRes.items } : {}),
            sourceErrors,
          };
        });
        return;
      }

      if (hasSnapshotApi && accounts.length === 0) {
        const [needsHumanRes, requestsRes] = await Promise.all([readNeedsHuman, readRequests]);
        if (!isCurrent(runId)) return;
        const sourceErrors: OverviewSourceError[] = [];
        if (needsHumanRes && !needsHumanRes.ok) {
          sourceErrors.push({
            id: "needsHuman",
            message: t("Waiting browser checks could not be loaded."),
            details: needsHumanRes.error,
          });
        }
        if (requestsRes && !requestsRes.ok) {
          sourceErrors.push({
            id: "accountRequests",
            message: t("Account requests could not be loaded."),
            details: requestsRes.error,
          });
        }
        setStored({
          scope: scopeKey,
          accountsSnapshot: accountsSnap,
          accounts: [],
          capabilities,
          accountsLoaded: true,
          accountsLoading: false,
          accountsError: undefined,
          scheduledJobs: [],
          scheduledCampaigns: [],
          scheduledLoaded: true,
          historyJobs: [],
          drafts: [],
          contacts: [],
          threads: [],
          needsHuman: needsHumanRes?.ok ? needsHumanRes.items : [],
          needsHumanKnown: needsHumanRes ? needsHumanRes.ok : true,
          accountRequests: requestsRes?.ok ? requestsRes.items : [],
          platformRequests: [],
          sourceErrors,
        });
        return;
      }

      if (hasSnapshotApi) {
        setStored((prev) => {
          const base = prev.scope === scopeKey ? prev : emptyState(scopeKey);
          return {
            ...base,
            accountsSnapshot: accountsSnap,
            accounts,
            capabilities,
            accountsLoaded: true,
            accountsLoading: false,
            accountsError: undefined,
          };
        });
      }

      const now = Date.now();
      const readCampaigns = hasSnapshotApi
        ? readPages(
            client,
            {
              section: "campaigns",
              projectId,
              limit: NEXT_POSTS_LIMIT,
              filters: {
                jobs: {
                  kind: "publish",
                  scheduledFrom: startOfLocalDay(now),
                  scheduledTo: startOfLocalDay(now) + NEXT_POSTS_WINDOW_MS,
                },
              },
            },
            2,
            () => isCurrent(runId),
            cache.sections,
            extension === "schedule",
          ).then(
            (res) => ({ ok: true as const, ...res }),
            (caught) => ({ ok: false as const, error: diagnosticOf(caught) }),
          )
        : Promise.resolve(undefined);

      const readHistory = hasSnapshotApi
        ? readPages(
            client,
            {
              section: "history",
              projectId,
              limit: ATTENTION_LIMIT,
            },
            2,
            () => isCurrent(runId),
            cache.sections,
            extension === "needs",
          ).then(
            (res) => ({ ok: true as const, ...res }),
            (caught) => ({ ok: false as const, error: diagnosticOf(caught) }),
          )
        : Promise.resolve(undefined);

      const readInbox = hasSnapshotApi
        ? readPages(
            client,
            {
              section: "inbox",
              projectId,
              limit: ATTENTION_LIMIT,
            },
            2,
            () => isCurrent(runId),
            cache.sections,
            extension === "needs",
          ).then(
            (res) => ({ ok: true as const, ...res }),
            (caught) => ({ ok: false as const, error: diagnosticOf(caught) }),
          )
        : Promise.resolve(undefined);

      const [campaignsRes, historyRes, inboxRes, needsHumanRes, requestsRes, platformRequests] =
        await Promise.all([
          readCampaigns,
          readHistory,
          readInbox,
          readNeedsHuman,
          readRequests,
          readPlatformRequests(
            client,
            accounts,
            2,
            () => isCurrent(runId),
            cache.platforms,
            extension === "needs",
          ),
        ]);
      if (!isCurrent(runId)) return;

      const sourceErrors: OverviewSourceError[] = [];
      if (platformRequests.failed)
        sourceErrors.push({
          id: "platform",
          message: t("Some review requests could not be loaded."),
        });
      if (campaignsRes && !campaignsRes.ok) {
        sourceErrors.push({
          id: "campaigns",
          message: t("Upcoming posts could not be loaded."),
          details: campaignsRes.error,
        });
      }
      if (historyRes && !historyRes.ok) {
        sourceErrors.push({
          id: "history",
          message: t("Pending posts and failed sends could not be loaded."),
          details: historyRes.error,
        });
      }
      if (inboxRes && !inboxRes.ok) {
        sourceErrors.push({
          id: "inbox",
          message: t("Reply drafts could not be loaded."),
          details: inboxRes.error,
        });
      }
      if (needsHumanRes && !needsHumanRes.ok) {
        sourceErrors.push({
          id: "needsHuman",
          message: t("Waiting browser checks could not be loaded."),
          details: needsHumanRes.error,
        });
      }
      if (requestsRes && !requestsRes.ok) {
        sourceErrors.push({
          id: "accountRequests",
          message: t("Account requests could not be loaded."),
          details: requestsRes.error,
        });
      }

      const campaignsSnap = campaignsRes?.ok ? campaignsRes.snapshot : undefined;
      const historySnap = historyRes?.ok ? historyRes.snapshot : undefined;
      const inboxSnap = inboxRes?.ok ? inboxRes.snapshot : undefined;

      setStored((prev) => {
        const base = prev.scope === scopeKey ? prev : emptyState(scopeKey);
        return {
          ...base,
          checkedAt: now,
          scheduledJobs: campaignsSnap
            ? socialRows(campaignsSnap.jobs ?? [], campaignsSnap.related?.jobs ?? [])
            : base.scheduledJobs,
          scheduledCampaigns: campaignsSnap
            ? socialRows(campaignsSnap.campaigns ?? [], campaignsSnap.related?.campaigns ?? [])
            : base.scheduledCampaigns,
          scheduledLoaded: campaignsSnap ? true : base.scheduledLoaded,
          currentReplyDraftIds: inboxSnap?.related?.currentReplyDraftIds,
          replyReplacements: inboxSnap?.related?.replyReplacements,
          recoveryReady: !!(
            historySnap &&
            inboxSnap &&
            historySnap.jobs &&
            inboxSnap.drafts &&
            historySnap.jobs.length === historySnap.pages?.jobs?.total &&
            inboxSnap.drafts.length === inboxSnap.pages?.drafts?.total
          ),
          historyJobs: historySnap
            ? socialRows(historySnap.jobs ?? [], [
                ...(historySnap.related?.jobs ?? []),
                ...(inboxSnap?.related?.jobs ?? []),
              ])
            : base.historyJobs,
          drafts: inboxSnap ? (inboxSnap.drafts ?? []) : base.drafts,
          contacts: inboxSnap
            ? socialRows(inboxSnap.contacts ?? [], inboxSnap.related?.contacts ?? [])
            : base.contacts,
          threads: inboxSnap
            ? socialRows(inboxSnap.threads ?? [], inboxSnap.related?.threads ?? [])
            : base.threads,
          needsHuman: needsHumanRes?.ok ? needsHumanRes.items : base.needsHuman,
          needsHumanKnown: needsHumanRes ? needsHumanRes.ok : true,
          accountRequests: requestsRes?.ok ? requestsRes.items : base.accountRequests,
          platformRequests: platformRequests.items,
          more: !!(
            platformRequests.more ||
            (historyRes?.ok && historyRes.more) ||
            (inboxRes?.ok && inboxRes.more)
          ),
          moreSchedule: !!(
            (campaignsRes && !campaignsRes.ok) ||
            (campaignsRes?.ok && campaignsRes.more)
          ),
          sourceErrors,
        };
      });
    };

    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = () =>
      void load()
        .catch(() => undefined)
        .finally(() => {
          if (mounted) timer = setTimeout(poll, OVERVIEW_POLL_MS);
        });
    poll();
    return () => {
      mounted = false;
      clearTimeout(timer);
    };
  }, [active, client, disabled, hasSnapshotApi, projectId, refreshTick, scopeKey]);

  const refresh = () => setRefreshTick((value) => value + 1);

  return {
    hasSnapshotApi,
    more: currentState.more,
    moreSchedule: currentState.moreSchedule,
    loadMore: () => {
      expand.current = "needs";
      refresh();
    },
    loadMoreSchedule: () => {
      expand.current = "schedule";
      refresh();
    },
    checkedAt: currentState.checkedAt,
    accountsSnapshot: currentState.accountsSnapshot,
    accounts: currentState.accounts,
    capabilities: currentState.capabilities,
    accountsLoaded: currentState.accountsLoaded,
    accountsLoading: currentState.accountsLoading && active && !disabled,
    accountsError: currentState.accountsError,
    scheduledJobs: currentState.scheduledJobs,
    scheduledCampaigns: currentState.scheduledCampaigns,
    scheduledLoaded: currentState.scheduledLoaded,
    recoveryReady: currentState.recoveryReady,
    currentReplyDraftIds: currentState.currentReplyDraftIds,
    replyReplacements: currentState.replyReplacements,
    historyJobs: currentState.historyJobs,
    drafts: currentState.drafts,
    contacts: currentState.contacts,
    threads: currentState.threads,
    needsHuman: currentState.needsHuman,
    needsHumanKnown: currentState.needsHumanKnown,
    accountRequests: currentState.accountRequests,
    platformRequests: currentState.platformRequests,
    sourceErrors: currentState.sourceErrors,
    refreshTick,
    refresh,
  };
}
