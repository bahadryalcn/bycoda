import { useQuery } from "@tanstack/react-query";
import type { PullRequestRef } from "../../../shared/model/host-contracts/pull-requests";
import { pullRequestCheckLogQuery, pullRequestDiffQuery } from "../model/pullRequestQueries";
import { usePullRequestInterest } from "./usePullRequestInterest";

/** The pull request's diff, or one commit's when `commit` is a 40-character SHA. */
export function usePullRequestDiff(
  cwd: string | undefined,
  ref: PullRequestRef | undefined,
  options: { commit?: string; fullContext?: boolean; enabled?: boolean } = {},
) {
  const { enabled = true, commit, fullContext } = options;
  usePullRequestInterest(cwd, ref, enabled);
  return useQuery(pullRequestDiffQuery({ cwd, ref, enabled, commit, fullContext }));
}

/** One check's log tail, steps and annotations. */
export function usePullRequestCheckLog(
  cwd: string | undefined,
  ref: PullRequestRef | undefined,
  checkId: string | undefined,
  tailLines?: number,
) {
  usePullRequestInterest(cwd, ref, !!checkId);
  return useQuery(pullRequestCheckLogQuery({ cwd, ref, checkId, tailLines }));
}
