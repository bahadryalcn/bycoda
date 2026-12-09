import {
  pullRequestError,
  type PullRequestRef,
  type ReviewDraft,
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
    if (headSha === undefined) return this.storage.deleteDraft(ref);
    return this.storage.writeScope(async () => {
      const draft = await this.storage.draft(ref);
      if (draft?.headSha !== headSha.toLowerCase()) return false;
      return this.storage.deleteDraft(ref);
    });
  }
}
