import { useQuery } from "@tanstack/react-query";
import type { PullRequestRef } from "../../../shared/model/host-contracts/pull-requests";
import { pullRequestDetailQuery } from "../model/pullRequestQueries";
import { usePullRequestInterest } from "./usePullRequestInterest";

/** The full pull request: body, reviewers, labels, check runs, merge options, capabilities. */
export function usePullRequestDetail(
  cwd: string | undefined,
  ref: PullRequestRef | undefined,
  enabled = true,
) {
  usePullRequestInterest(cwd, ref, enabled);
  return useQuery(pullRequestDetailQuery({ cwd, ref, enabled }));
}
