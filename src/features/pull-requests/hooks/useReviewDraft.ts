import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import type {
  PullRequestRef,
  ReviewDraft,
} from "../../../shared/model/host-contracts/pull-requests";
import { pullRequestRequest } from "../model/pullRequestClient";
import {
  pullRequestKeys,
  pullRequestReviewDraftQuery,
  REVIEW_DRAFT_SAVE_KEY,
} from "../model/pullRequestQueries";
import { draftIsOutdated, reapplyDraft, type DraftDiffFile } from "../model/reviewDraft";
import { usePullRequestInterest } from "./usePullRequestInterest";

type DraftContent = Omit<ReviewDraft, "ref" | "updatedAt">;
type SaveInput = { cwd: string; ref: PullRequestRef; content: DraftContent; seq: number };

/**
 * The Host-stored review draft of a pull request, bound to the head its comments were written
 * on. `headSha` is the head shown now; a draft of another head is `outdated` until the owner
 * re-applies or discards it.
 */
export function useReviewDraft(
  cwd: string | undefined,
  ref: PullRequestRef | undefined,
  headSha: string | undefined,
  enabled = true,
) {
  usePullRequestInterest(cwd, ref, enabled);
  const client = useQueryClient();
  const query = useQuery(pullRequestReviewDraftQuery({ cwd, ref, enabled }));
  const draftKey = (target: { cwd: string; ref: PullRequestRef }) =>
    pullRequestKeys.part(target.cwd, "draft", target.ref);

  const latestSave = useRef(0);
  const save = useMutation({
    mutationKey: REVIEW_DRAFT_SAVE_KEY,
    mutationFn: (input: SaveInput) =>
      pullRequestRequest(input.cwd, "pullRequests.review.draft.set", {
        ref: input.ref,
        headSha: input.content.headSha,
        body: input.content.body,
        comments: input.content.comments,
        ...(input.content.verdict ? { verdict: input.content.verdict } : {}),
      }),
    // Saves run one after another, so the Host stores edits in the order they were made.
    scope: { id: "pullRequests.review.draft" },
    // Shown at once, so the next edit builds on this one instead of the last saved draft.
    onMutate: (input) => {
      latestSave.current = input.seq;
      client.setQueryData(draftKey(input), {
        ...input.content,
        ref: input.ref,
        updatedAt: Date.now(),
      });
    },
    // An older answer would hide edits still on their way.
    onSuccess: (result, input) => {
      if (input.seq === latestSave.current) client.setQueryData(draftKey(input), result.draft);
    },
    onError: (_error, input) =>
      void client.invalidateQueries({ queryKey: draftKey(input) }).catch(() => {}),
  });
  const saveSequence = useRef(0);
  const mutateSave = (content: DraftContent) => {
    if (cwd && ref) save.mutate({ cwd, ref, content, seq: ++saveSequence.current });
  };
  const discard = useMutation({
    mutationFn: (input: { cwd: string; ref: PullRequestRef }) =>
      pullRequestRequest(input.cwd, "pullRequests.review.draft.discard", { ref: input.ref }),
    onSuccess: (_result, input) => client.setQueryData(draftKey(input), null),
  });

  const draft = query.data ?? null;
  return {
    query,
    draft,
    outdated: draftIsOutdated(draft, headSha ?? ""),
    saving: save.isPending,
    error: save.error ?? discard.error,
    save: mutateSave,
    discard: () => {
      if (cwd && ref) discard.mutate({ cwd, ref });
    },
    /** Moves an outdated draft onto `headSha`; answers how many comments lost their line. */
    reapply: (files: readonly DraftDiffFile[]): number => {
      if (!cwd || !ref || !draft || !headSha) return 0;
      const { draft: moved, dropped } = reapplyDraft(draft, headSha, files);
      mutateSave(moved);
      return dropped;
    },
  };
}
