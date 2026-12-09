import { useQuery } from "@tanstack/react-query";
import { pullRequestForBranchQuery } from "../model/pullRequestQueries";
import { usePullRequestInterest } from "./usePullRequestInterest";

/** The open or latest pull request of the checkout's branch, or null when it has none. */
export function usePullRequestForBranch(cwd: string | undefined, enabled = true) {
  const query = useQuery(pullRequestForBranchQuery(cwd, enabled));
  // Once found, the pull request itself is leased so its changes reach this read.
  usePullRequestInterest(cwd, query.data?.ref ?? "project", enabled);
  return query;
}
