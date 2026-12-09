import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  PullRequestRef,
  ReviewDraft,
} from "../../../shared/model/host-contracts/pull-requests";
import { pullRequestRequest } from "../model/pullRequestClient";
import { pullRequestKeys, pullRequestReviewDraftQuery } from "../model/pullRequestQueries";
import { draftIsOutdated, reapplyDraft, type DraftDiffFile } from "../model/reviewDraft";
import { usePullRequestInterest } from "./usePullRequestInterest";

type DraftContent = Omit<ReviewDraft, "ref" | "updatedAt">;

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

  const save = useMutation({
    mutationFn: (input: { cwd: string; ref: PullRequestRef; content: DraftContent }) =>
      pullRequestRequest(input.cwd, "pullRequests.review.draft.set", {
        ref: input.ref,
        headSha: input.content.headSha,
        body: input.content.body,
        comments: input.content.comments,
        ...(input.content.verdict ? { verdict: input.content.verdict } : {}),
      }),
    onSuccess: (result, input) => client.setQueryData(draftKey(input), result.draft),
  });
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
    save: (content: DraftContent) => {
      if (cwd && ref) save.mutate({ cwd, ref, content });
    },
    discard: () => {
      if (cwd && ref) discard.mutate({ cwd, ref });
    },
    /** Moves an outdated draft onto `headSha`; answers how many comments lost their line. */
    reapply: (files: readonly DraftDiffFile[]): number => {
      if (!cwd || !ref || !draft || !headSha) return 0;
      const { draft: moved, dropped } = reapplyDraft(draft, headSha, files);
      save.mutate({ cwd, ref, content: moved });
      return dropped;
    },
  };
}
