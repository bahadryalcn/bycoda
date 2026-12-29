import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import type { SocialSnapshot } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { socialContentSnapshotKey } from "../../model/socialQuery";
import { appendSocialWorkspacePage, socialRows } from "../../model/socialWorkspace";
import type { ContentPage, Offsets } from "../content/contentRefresh";
import { nextContentOffsets } from "../content/useContentData";

/**
 * Paged campaign and publish-job reader for Posts > Results.
 * Reuses the content package's offset paging and shared query key so Results and Calendar share
 * loaded pages, merge `related` records, and continue on demand via "Load more".
 */
export function useAnalyticsData(
  client: SocialClient,
  projectId: string | undefined,
  active: boolean,
) {
  const [now, setNow] = useState(Date.now);
  const canRead = typeof client.sectionSnapshot === "function";
  const queryKey = socialContentSnapshotKey(client, projectId);

  const query = useInfiniteQuery({
    queryKey,
    initialPageParam: {} as Offsets,
    queryFn: async ({ pageParam }): Promise<ContentPage> => {
      const response = await client.sectionSnapshot({
        section: "campaigns",
        ...(projectId ? { projectId } : {}),
        limit: 100,
        ...(Object.keys(pageParam).length ? { offsets: pageParam } : {}),
      });
      setNow(Date.now());
      if (!response?.snapshot) throw new Error("Empty analytics snapshot");
      return { snapshot: response.snapshot, offsets: pageParam };
    },
    getNextPageParam: (last) => nextContentOffsets(last.snapshot),
    enabled: active && canRead,
    staleTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });

  let snapshot: SocialSnapshot | undefined;
  for (const page of query.data?.pages ?? []) {
    if (page.snapshot) {
      snapshot = appendSocialWorkspacePage(snapshot, page.snapshot, page.offsets);
    }
  }
  if (snapshot) {
    snapshot = {
      ...snapshot,
      campaigns: socialRows(snapshot.campaigns, snapshot.related?.campaigns),
      jobs: socialRows(snapshot.jobs, snapshot.related?.jobs),
    };
  }

  const loadMore = () => {
    if (query.isFetching) return;
    void query.fetchNextPage().catch(() => undefined);
  };

  const refetch = () => {
    void query.refetch().catch(() => undefined);
  };

  const loadError = !query.isFetchNextPageError ? query.error : undefined;
  const rawError = loadError ? presentRemoteError(loadError) : "";
  const isEmptyResponse =
    loadError instanceof Error && loadError.message === "Empty analytics snapshot";
  const failureTitle = loadError
    ? !isEmptyResponse && rawError
      ? "unreachable"
      : "load_failed"
    : undefined;

  return {
    snapshot,
    now,
    loadingInitial: canRead && !snapshot && query.isFetching,
    fetching: canRead && query.isFetching,
    failureKind: failureTitle,
    errorDetails: !isEmptyResponse && rawError ? rawError : undefined,
    hasMore: Boolean(query.hasNextPage),
    loadingMore: query.isFetchingNextPage,
    moreError: query.isFetchNextPageError
      ? presentRemoteError(query.error, { explicit: true }) || undefined
      : undefined,
    loadMore,
    refetch,
  };
}
