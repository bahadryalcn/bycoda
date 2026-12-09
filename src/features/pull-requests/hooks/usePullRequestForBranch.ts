import { useQuery } from "@tanstack/react-query";
import { pullRequestForBranchQuery } from "../model/pullRequestQueries";
import { usePullRequestInterest } from "./usePullRequestInterest";

/**
 * The open or latest pull request of the checkout's branch, or null when it has none. Pass the
 * shown `branch` so a branch switch starts its own read instead of reusing the previous answer.
 */
export function usePullRequestForBranch(cwd: string | undefined, enabled = true, branch?: string) {
  const query = useQuery(pullRequestForBranchQuery(cwd, enabled, branch));
  // Once found, the pull request itself is leased so its changes reach this read.
  usePullRequestInterest(cwd, query.data?.ref ?? "project", enabled);
  return query;
}
