import { useQuery } from "@tanstack/react-query";
import type { PullRequestRef } from "../../../shared/model/host-contracts/pull-requests";
import {
  pullRequestActivityQuery,
  pullRequestThreadCommentsQuery,
} from "../model/pullRequestQueries";
import { usePullRequestInterest } from "./usePullRequestInterest";

/** Comments, review threads and commits of a pull request. */
export function usePullRequestActivity(
  cwd: string | undefined,
  ref: PullRequestRef | undefined,
  enabled = true,
) {
  usePullRequestInterest(cwd, ref, enabled);
  return useQuery(pullRequestActivityQuery({ cwd, ref, enabled }));
}

/** The next page of one review thread's comments, from the thread's `nextCursor`. */
export function usePullRequestThreadComments(
  cwd: string | undefined,
  ref: PullRequestRef | undefined,
  threadId: string | undefined,
  cursor: string | undefined,
) {
  usePullRequestInterest(cwd, ref, !!threadId && !!cursor);
  return useQuery(pullRequestThreadCommentsQuery({ cwd, ref, threadId, cursor }));
}
