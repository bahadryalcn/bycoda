import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { SocialClient } from "../../model/socialClient";
import { socialContentSnapshotKey, socialQueryScope } from "../../model/socialQuery";
import { appendSocialWorkspacePage, socialRows } from "../../model/socialWorkspace";
import type { SocialCampaign, SocialJob, SocialSnapshot } from "../../model/social";
import type { SocialProgram } from "../../model/socialProgram";
import type { CalendarWindowInput, CalendarWindowResult } from "../../model/publishingKit";
import { useFirstPageRefresh } from "../../hooks/useFirstPageRefresh";
import { refreshContentPages, type ContentPage, type Offsets } from "./contentRefresh";
import { nextSlotsKey } from "./useContentKit";

/** Automatic refresh of the content list, programs and scheduled window while the screen is active. */
const CONTENT_REFRESH_MS = 30_000;
/** The posts of the coming days only feed a count, so they are read less often. */
const UPCOMING_REFRESH_MS = 5 * 60_000;

/** A Host from before `calendar.window` rejects the method by name; the calendar then shows jobs only. */
const isUnsupported = (error: unknown) => String(error).includes("Unsupported social operation");

/** Advance each bounded collection independently; exhausted collections keep their last page. */
export function nextContentOffsets(snapshot?: SocialSnapshot): Offsets | undefined {
  const offsets: Offsets = {};
  let more = false;
  for (const collection of ["campaigns", "jobs"] as const) {
    const page = snapshot?.pages?.[collection];
    if (!page) continue;
    const next = page.offset + page.limit;
    const hasMore = next < page.total;
    offsets[collection] = hasMore ? next : page.offset;
    more ||= hasMore;
  }
  return more ? offsets : undefined;
}

export type ScheduledRange = { from: number; to: number };

const RANGE_PAGE = 100;
const RANGE_ATTEMPTS = 3;

/**
 * Every publish job scheduled in [from, to), whatever its creation date, with the campaigns they belong to.
 * The window is read page by page in schedule order; if the window's size changed while reading (a post was
 * added or moved), the pass restarts so no row is skipped or repeated. The last attempt is kept as is: the
 * screen refetches on its own interval and after each save.
 */
export async function loadScheduledJobs(
  client: SocialClient,
  projectId: string | undefined,
  range: ScheduledRange,
): Promise<{ jobs: SocialJob[]; campaigns: SocialCampaign[] }> {
  let result: { jobs: SocialJob[]; campaigns: SocialCampaign[] } = { jobs: [], campaigns: [] };
  for (let attempt = 0; attempt < RANGE_ATTEMPTS; attempt++) {
    const jobs: SocialJob[] = [];
    const campaigns: SocialCampaign[] = [];
    let offset = 0;
    let total = 0;
    let firstTotal: number | undefined;
    do {
      const { snapshot } = await client.sectionSnapshot({
        section: "campaigns",
        projectId,
        limit: RANGE_PAGE,
        offsets: { jobs: offset },
        filters: {
          jobs: { kind: "publish", scheduledFrom: range.from, scheduledTo: range.to },
        },
      });
      const page = snapshot?.pages?.jobs;
      if (!snapshot || !page) throw new Error("The Host did not return the scheduled posts.");
      total = page.total;
      firstTotal ??= total;
      jobs.push(...snapshot.jobs);
      campaigns.push(...socialRows(snapshot.campaigns, snapshot.related?.campaigns));
      offset += RANGE_PAGE;
    } while (offset < total);
    result = { jobs: socialRows(jobs), campaigns: socialRows(campaigns) };
    if (firstTotal === total) break;
  }
  return result;
}

/**
 * Campaigns and jobs reach the list view through bounded offset pages, newest first. The calendar views pass
 * the visible `range` instead and read the jobs scheduled in it, plus the drafts and program posts without
 * a job. `upcoming` reads the jobs of another window for a summary. Hidden screens stop polling.
 */
export function useContentData(
  client: SocialClient,
  projectId: string | undefined,
  active: boolean,
  range?: ScheduledRange,
  upcoming?: ScheduledRange,
) {
  const cache = useQueryClient();
  const scope = [...socialQueryScope(client), "content"] as const;
  const snapshotKey = socialContentSnapshotKey(client, projectId);
  const snapshotScope = JSON.stringify(snapshotKey);
  const [refreshFailure, setRefreshFailure] = useState<{ scope: string; error: unknown }>();
  const pollError = refreshFailure?.scope === snapshotScope ? refreshFailure.error : undefined;
  const readPage = async (offsets: Offsets): Promise<ContentPage> => ({
    snapshot: (
      await client.sectionSnapshot({
        section: "campaigns",
        projectId,
        limit: 100,
        offsets,
      })
    ).snapshot,
    offsets,
  });
  const snapshot = useInfiniteQuery({
    queryKey: snapshotKey,
    initialPageParam: {} as Offsets,
    queryFn: ({ pageParam }) => readPage(pageParam),
    getNextPageParam: (last) => nextContentOffsets(last.snapshot),
    enabled: active,
    // The newest-page poll below keeps the list current; only an invalidation makes it stale.
    staleTime: Infinity,
  });
  // Only the newest page is re-read, so loading more pages never makes a poll dearer.
  useFirstPageRefresh({
    active,
    queryKey: snapshotKey,
    intervalMs: CONTENT_REFRESH_MS,
    read: () => readPage({}),
    merge: refreshContentPages,
    onRefreshError: (error) =>
      setRefreshFailure(error === undefined ? undefined : { scope: snapshotScope, error }),
  });
  const programs = useQuery({
    queryKey: [...scope, "programs", projectId ?? ""],
    queryFn: () => client.request<SocialProgram[]>("programs.list", projectId ? { projectId } : {}),
    enabled: active,
    staleTime: 10_000,
    refetchInterval: active ? CONTENT_REFRESH_MS : false,
  });
  const scheduledKey = (window?: ScheduledRange) => [
    ...scope,
    "scheduled",
    projectId ?? "",
    window?.from ?? 0,
    window?.to ?? 0,
  ];
  const scheduled = useQuery({
    queryKey: scheduledKey(range),
    queryFn: () => loadScheduledJobs(client, projectId, range!),
    enabled: active && !!range,
    staleTime: 10_000,
    refetchInterval: active ? CONTENT_REFRESH_MS : false,
    refetchOnMount: "always",
  });
  const upcomingJobs = useQuery({
    queryKey: scheduledKey(upcoming),
    queryFn: () => loadScheduledJobs(client, projectId, upcoming!),
    enabled: active && !!upcoming,
    staleTime: UPCOMING_REFRESH_MS,
    refetchInterval: active ? UPCOMING_REFRESH_MS : false,
  });
  const planned = useQuery({
    queryKey: [...scope, "planned", projectId ?? "", range?.from ?? 0, range?.to ?? 0],
    queryFn: () => {
      const input: CalendarWindowInput = {
        ...(projectId ? { projectId } : {}),
        from: range!.from,
        to: range!.to,
      };
      return client.request<CalendarWindowResult>("calendar.window", input);
    },
    enabled: active && !!range,
    staleTime: 10_000,
    refetchInterval: (query) =>
      active && !isUnsupported(query.state.error) ? CONTENT_REFRESH_MS : false,
  });
  let combined: SocialSnapshot | undefined;
  for (const page of snapshot.data?.pages ?? []) {
    if (page.snapshot) combined = appendSocialWorkspacePage(combined, page.snapshot, page.offsets);
  }
  if (combined)
    combined = {
      ...combined,
      campaigns: socialRows(combined.campaigns, combined.related?.campaigns),
      jobs: socialRows(combined.jobs, combined.related?.jobs),
    };
  const loadMore = () => {
    if (snapshot.isFetching) return;
    void snapshot.fetchNextPage().catch(() => undefined);
  };
  return {
    snapshot: combined,
    programs: programs.data ?? [],
    loading: snapshot.isPending,
    programsLoading: programs.isPending,
    /** Jobs scheduled in the requested `range`; empty until that window has loaded. */
    scheduledJobs: scheduled.data?.jobs ?? [],
    scheduledCampaigns: scheduled.data?.campaigns ?? [],
    scheduledLoading: !!range && scheduled.isPending,
    error: !combined ? (snapshot.error ?? undefined) : undefined,
    refreshError: combined
      ? ((snapshot.isFetchNextPageError ? undefined : snapshot.error) ?? pollError)
      : undefined,
    programsError: programs.error ?? undefined,
    scheduledError: scheduled.error ?? undefined,
    scheduledUnavailable: !!range && !scheduled.data && scheduled.isError,
    /** Jobs scheduled in `upcoming`; undefined until they have loaded. */
    upcomingJobs: upcomingJobs.data?.jobs,
    /** Saved posts and program posts of the `range` that have no job yet. */
    plannedDrafts: planned.data?.drafts ?? [],
    plannedOccurrences: planned.data?.occurrences ?? [],
    plannedLoading: !!range && planned.isPending,
    plannedError: isUnsupported(planned.error) ? undefined : (planned.error ?? undefined),
    plannedUnsupported: isUnsupported(planned.error),
    retrySnapshot: () => {
      void snapshot
        .refetch()
        .then((result) => {
          if (!result.isError)
            setRefreshFailure((current) =>
              current?.scope === snapshotScope ? undefined : current,
            );
        })
        .catch(() => undefined);
    },
    retryPrograms: () => {
      void programs.refetch().catch(() => undefined);
    },
    retryScheduled: () => {
      void scheduled.refetch().catch(() => undefined);
    },
    retryPlanned: () => {
      void planned.refetch().catch(() => undefined);
    },
    hasMore: snapshot.hasNextPage,
    loadingMore: snapshot.isFetchingNextPage,
    moreError: snapshot.isFetchNextPageError ? snapshot.error?.message : undefined,
    loadMore,
    /** Settles when the visible posts have been read again; read failures show through the errors above. */
    refetch: async () => {
      // Observers follow selection changes; a delayed save must invalidate its original keys.
      await Promise.allSettled([
        cache.invalidateQueries({ queryKey: snapshotKey, exact: true }),
        cache.invalidateQueries({
          queryKey: [...scope, "programs", projectId ?? ""],
          exact: true,
        }),
        // Every range already visited for the project, not only the current one.
        cache.invalidateQueries({ queryKey: [...scope, "scheduled", projectId ?? ""] }),
        cache.invalidateQueries({ queryKey: [...scope, "planned", projectId ?? ""] }),
        cache.invalidateQueries({ queryKey: nextSlotsKey(client) }),
      ]);
    },
  };
}
