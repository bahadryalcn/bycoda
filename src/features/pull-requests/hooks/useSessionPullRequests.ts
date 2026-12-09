import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  PullRequestWatch,
  SessionPullRequestSummary,
} from "../../../shared/model/host-contracts/pull-requests";
import { pullRequestRequest } from "../model/pullRequestClient";
import { pullRequestKeys, pullRequestLinksQuery } from "../model/pullRequestQueries";
import { usePullRequestInterest } from "./usePullRequestInterest";

const NONE: readonly SessionPullRequestSummary[] = [];

/**
 * A session's pull requests: the compact summaries its session row already carries (badge,
 * composer line) and, when `links` is on, the full link records with watch state. Keeps the
 * project's refresh stream open so link changes and wake notices arrive.
 */
export function useSessionPullRequests(input: {
  cwd: string | undefined;
  sessionId: string | undefined;
  /** `session.pullRequests` from the session row. */
  summaries: readonly SessionPullRequestSummary[] | undefined;
  links?: boolean;
}) {
  const { cwd, sessionId, links = true } = input;
  const summaries = input.summaries ?? NONE;
  usePullRequestInterest(cwd, "project", !!sessionId);
  const client = useQueryClient();
  const query = useQuery(pullRequestLinksQuery(cwd, sessionId, links && !!sessionId));
  const watch = useMutation({
    mutationFn: (change: {
      cwd: string;
      linkId: string;
      watching: boolean;
      until?: PullRequestWatch["until"];
    }) =>
      pullRequestRequest(change.cwd, "pullRequests.watchSet", {
        linkId: change.linkId,
        watching: change.watching,
        ...(change.until ? { until: change.until } : {}),
      }),
    onSuccess: (_result, change) =>
      void client
        .invalidateQueries({ queryKey: pullRequestKeys.part(change.cwd, "links") })
        .catch(() => {}),
  });

  return {
    summaries,
    /** The links whose watch keeps the session waiting (the composer's "Watching" line). */
    holding: summaries.filter((summary) => summary.holding),
    links: query,
    watchError: watch.error,
    setWatching: (linkId: string, watching: boolean, until?: PullRequestWatch["until"]) => {
      if (cwd) watch.mutate({ cwd, linkId, watching, ...(until ? { until } : {}) });
    },
  };
}
