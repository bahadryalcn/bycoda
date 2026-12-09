import { useQuery } from "@tanstack/react-query";
import type { PullRequestRef } from "../../../shared/model/host-contracts/pull-requests";
import { pullRequestSnapshotQuery } from "../model/pullRequestQueries";
import { usePullRequestInterest } from "./usePullRequestInterest";

/** One pull request's compact state (chips, badges); reads of one render share a Host call. */
export function usePullRequestSnapshot(
  cwd: string | undefined,
  ref: PullRequestRef | undefined,
  enabled = true,
) {
  usePullRequestInterest(cwd, ref, enabled);
  return useQuery(pullRequestSnapshotQuery({ cwd, ref, enabled }));
}
