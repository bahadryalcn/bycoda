import { useQuery } from "@tanstack/react-query";
import type { PullRequestRef } from "../../../shared/model/host-contracts/pull-requests";
import { pullRequestGuideQuery } from "../model/pullRequestQueries";
import { usePullRequestInterest } from "./usePullRequestInterest";

/** The review guide of a pull request and its run state; the stream says when a run ends. */
export function useReviewGuide(
  cwd: string | undefined,
  ref: PullRequestRef | undefined,
  enabled = true,
) {
  usePullRequestInterest(cwd, ref, enabled);
  return useQuery(pullRequestGuideQuery({ cwd, ref, enabled }));
}
