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

/**
 * One check's log tail, steps and annotations. A disabled read sends nothing but still shows
 * the answer already cached for the same check revision.
 */
export function usePullRequestCheckLog(
  cwd: string | undefined,
  ref: PullRequestRef | undefined,
  checkId: string | undefined,
  options: { enabled?: boolean; revision?: string; tailLines?: number } = {},
) {
  const { enabled = true, revision, tailLines } = options;
  usePullRequestInterest(cwd, ref, enabled && !!checkId);
  return useQuery(pullRequestCheckLogQuery({ cwd, ref, checkId, tailLines, revision, enabled }));
}
