import {
  pullRequestError,
  type PullRequestRef,
  type ReviewDraft,
  type ReviewDraftComment,
} from "../../src/shared/model/host-contracts/pull-requests";
import { isPullRequestRef } from "./pull-request-ref";
import type { PullRequestStorage } from "./pull-request-storage";

const HEAD_SHA = /^[0-9a-f]{40}$/i;

export type ReviewDraftInput = Omit<ReviewDraft, "updatedAt">;

/**
 * One unsent review per pull request, bound to the head its comment lines belong to. A draft
 * whose `headSha` is not the current head was written before the last push; the client offers
 * to re-apply it on the new head (a `set` with that head) or to discard it.
 */
export class ReviewDrafts {
  private readonly storage: Pick<
    PullRequestStorage,
    "draft" | "putDraft" | "deleteDraft" | "writeScope"
  >;
  private readonly now: () => number;

  constructor(options: {
    storage: Pick<PullRequestStorage, "draft" | "putDraft" | "deleteDraft" | "writeScope">;
    now?: () => number;
  }) {
    this.storage = options.storage;
    // oxlint-disable-next-line no-restricted-properties -- timestamp: persisted draft time
    this.now = options.now ?? (() => Date.now());
  }

  async get(ref: PullRequestRef): Promise<ReviewDraft | null> {
    return (await this.storage.draft(ref)) ?? null;
  }

  async set(input: ReviewDraftInput): Promise<ReviewDraft> {
    if (!isPullRequestRef(input.ref))
      throw pullRequestError("UNSUPPORTED", "Only github.com pull requests have review drafts.");
    if (!HEAD_SHA.test(input.headSha))
      throw pullRequestError("FAILED", "A review draft needs the 40-character head commit.");
    const draft: ReviewDraft = {
      ...input,
      headSha: input.headSha.toLowerCase(),
      updatedAt: this.now(),
    };
    await this.storage.putDraft(draft);
    return draft;
  }

  /**
   * Deletes the draft. With `headSha`, only a draft for that head goes, so submitting the
   * review written for one head never drops a draft already re-applied to a newer one.
   */
  async discard(ref: PullRequestRef, headSha?: string): Promise<boolean> {
    return this.discardIf(ref, headSha, () => true);
  }

  /**
   * Deletes the draft for `headSha` once a review submitted on that head carried every one of
   * its line comments. A review sent without them (a verdict from the phone) keeps the
   * unsent comments.
   */
  async discardSubmitted(
    ref: PullRequestRef,
    headSha: string,
    sent: readonly ReviewDraftComment[],
  ): Promise<boolean> {
    const key = (comment: ReviewDraftComment) =>
      JSON.stringify([
        comment.path,
        comment.side,
        comment.line,
        comment.startLine ?? null,
        comment.body,
      ]);
    const carried = new Set(sent.map(key));
    return this.discardIf(ref, headSha, (draft) =>
      draft.comments.every((comment) => carried.has(key(comment))),
    );
  }

  private async discardIf(
    ref: PullRequestRef,
    headSha: string | undefined,
    when: (draft: ReviewDraft) => boolean,
  ): Promise<boolean> {
    if (headSha === undefined) return this.storage.deleteDraft(ref);
    return this.storage.writeScope(async () => {
      const draft = await this.storage.draft(ref);
      if (draft?.headSha !== headSha.toLowerCase() || !when(draft)) return false;
      return this.storage.deleteDraft(ref);
    });
  }
}
