import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import type {
  FilesViewed,
  PullRequestRef,
} from "../../../shared/model/host-contracts/pull-requests";
import { pullRequestRefKey, pullRequestRequest } from "../model/pullRequestClient";
import { pullRequestFilesViewedQuery, pullRequestKeys } from "../model/pullRequestQueries";
import {
  EMPTY_VIEWED_OVERLAY,
  overlayViewed,
  settleViewed,
  viewedChunks,
  viewedCount,
  viewedStates,
  type ViewedOverlay,
} from "../model/viewedFiles";
import { usePullRequestInterest } from "./usePullRequestInterest";

type ViewedChange = {
  identity: string;
  cwd: string;
  ref: PullRequestRef;
  paths: string[];
  viewed: boolean;
  seq: number;
};

/**
 * GitHub's per-file "Viewed" marks with an optimistic overlay: a toggle shows at once, the
 * Host's answer replaces it, and a failed change falls back to the server state.
 */
export function usePullRequestFilesViewed(
  cwd: string | undefined,
  ref: PullRequestRef | undefined,
  enabled = true,
) {
  usePullRequestInterest(cwd, ref, enabled);
  const client = useQueryClient();
  const query = useQuery(pullRequestFilesViewedQuery({ cwd, ref, enabled }));
  const identity = cwd && ref ? `${cwd}\n${pullRequestRefKey(ref)}` : "";
  const [pending, setPending] = useState<{ identity: string; overlay: ViewedOverlay }>({
    identity: "",
    overlay: EMPTY_VIEWED_OVERLAY,
  });
  const overlay = pending.identity === identity ? pending.overlay : EMPTY_VIEWED_OVERLAY;
  const sequence = useRef(0);

  const mutation = useMutation({
    mutationFn: async (change: ViewedChange): Promise<FilesViewed | undefined> => {
      let result: FilesViewed | undefined;
      for (const files of viewedChunks(change.paths, change.viewed))
        result = await pullRequestRequest(change.cwd, "pullRequests.setFilesViewed", {
          ref: change.ref,
          files,
        });
      return result;
    },
    onSuccess: (result, change) => {
      if (result)
        client.setQueryData(pullRequestKeys.part(change.cwd, "filesViewed", change.ref), result);
    },
    onError: (_error, change) => {
      // Earlier chunks may have landed; read the marks again instead of guessing.
      void client
        .invalidateQueries({
          queryKey: pullRequestKeys.part(change.cwd, "filesViewed", change.ref),
        })
        .catch(() => {});
    },
    onSettled: (_result, _error, change) =>
      setPending((previous) =>
        previous.identity === change.identity
          ? { identity: previous.identity, overlay: settleViewed(previous.overlay, change.seq) }
          : previous,
      ),
  });

  function setViewed(paths: readonly string[], viewed: boolean) {
    if (!cwd || !ref || paths.length === 0) return;
    const seq = ++sequence.current;
    setPending((previous) => ({
      identity,
      overlay: overlayViewed(
        previous.identity === identity ? previous.overlay : EMPTY_VIEWED_OVERLAY,
        paths,
        viewed,
        seq,
      ),
    }));
    mutation.mutate({ identity, cwd, ref, paths: [...paths], viewed, seq });
  }

  /** States and the `viewed / total` counter for the files in the order shown. */
  function statesFor(paths: readonly string[]) {
    const states = viewedStates(paths, query.data, overlay);
    return { states, ...viewedCount(states) };
  }

  return { query, overlay, setViewed, statesFor, error: mutation.error };
}
