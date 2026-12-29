import { t } from "../../../../shared/i18n";
import type { SocialDraft, SocialDraftJobReview, SocialJob, SocialMedia } from "../../model/social";

type RequestFn = <T>(
  action: string,
  input?: Record<string, unknown>,
  requestId?: string,
) => Promise<T>;
export type InboxReplyInput = {
  threadId: string;
  text: string;
  /** Verified fact IDs, empty for a manual reply. */
  factIds: string[];
  instagramPrivateReply?: true;
  media?: SocialMedia[];
};

/** One owner action, including retries. Never change its input or its request IDs. */
export type InboxReplyOperation = {
  input: InboxReplyInput;
  facebookDraft?: {
    action: "facebook.privateReplyDraft" | "facebook.live.replyDraft";
    input: Record<string, unknown>;
  };
  requests: { draft: string; approve: string; send: string; status: string };
  draft?: SocialDraft;
  /** Approval itself releases an existing held job. */
  heldJobId?: string;
  reviewedCancellations?: string[];
  approved?: boolean;
  approvedAt?: number;
  retryId?: string;
  conflict?: SocialJob;
  sendAttempted?: boolean;
  queued?: boolean;
  job?: SocialJob;
  pending?: Promise<void>;
};

export function createInboxReplyOperation(
  input: InboxReplyInput,
  facebookDraft?: InboxReplyOperation["facebookDraft"],
): InboxReplyOperation {
  return {
    input: { ...input, factIds: [...input.factIds] },
    ...(facebookDraft ? { facebookDraft } : {}),
    requests: {
      draft: crypto.randomUUID(),
      approve: crypto.randomUUID(),
      send: crypto.randomUUID(),
      status: crypto.randomUUID(),
    },
  };
}

export const updateHost = () => t("Update the Host to approve this draft. Your draft is saved.");
export async function reviewRead<T>(read: () => Promise<T>) {
  try {
    return await read();
  } catch (error) {
    if (String(error).includes("Unsupported social operation.")) throw Error(updateHost());
    throw error;
  }
}

export async function jobsForDraft(call: RequestFn, draftId: string) {
  const result = await reviewRead(() => call<SocialDraftJobReview>("jobs.forDraft", { draftId }));
  if (
    !Array.isArray(result?.jobs) ||
    result.jobs.some((job) => !job?.id || !job.accountId || !job.status)
  )
    throw Error("Invalid draft jobs");
  return result;
}
function checkedReceipt(operation: InboxReplyOperation, job: SocialJob & { conflict?: boolean }) {
  if (!job?.id || !job.status) throw Error("Missing send receipt");
  if (
    job.conflict ||
    !job.draftId ||
    !job.accountId ||
    job.accountId !== operation.draft?.accountId ||
    job.draftId !== operation.draft.id
  ) {
    operation.conflict = job;
    throw Error("Another reply exists for this message");
  }
  return job;
}
async function existingJob(call: RequestFn, operation: InboxReplyOperation) {
  if (operation.job) {
    const result = await call<SocialJob>("jobs.status", { id: operation.job.id });
    if (result?.id !== operation.job.id) throw Error("Missing send receipt");
    return checkedReceipt(operation, result);
  }
  const { jobs, canReplaceCancelled, currentDraft } = await jobsForDraft(call, operation.draft!.id);
  const job = jobs.find((row) => row.status !== "cancelled") ?? jobs[0];
  if (
    job &&
    !(
      canReplaceCancelled === true &&
      jobs.every((row) => row.status === "cancelled" && row.dispatchedAt == null)
    )
  )
    return checkedReceipt(operation, job);
  if (currentDraft === false) throw Error("Reply draft superseded");
  return undefined;
}
export function canEditAfterReceipt(status: SocialJob["status"] | undefined): boolean {
  return status === "failed" || status === "cancelled";
}

/** Receipt replay uses the exact request and reviewed draft; Host still owns every gate. */
export function resumeInboxReply(
  call: RequestFn,
  operation: InboxReplyOperation,
  verifyRetry?: () => Promise<void>,
): Promise<void> {
  if (operation.pending) return operation.pending;
  if (operation.queued) return Promise.resolve();
  const run = async () => {
    if (!operation.draft) {
      operation.draft = await call<SocialDraft>(
        operation.facebookDraft?.action ?? "replies.draft",
        operation.facebookDraft?.input ?? operation.input,
        operation.requests.draft,
      );
    }
    if (!operation.approved) {
      const approved = await call<SocialDraft>(
        "drafts.approve",
        {
          id: operation.draft.id,
          reviewedDraft: operation.draft,
          ...(operation.reviewedCancellations
            ? { reviewedCancellations: operation.reviewedCancellations }
            : {}),
        },
        operation.requests.approve,
      );
      operation.approved = true;
      if (approved?.id === operation.draft.id && approved.accountId === operation.draft.accountId)
        operation.approvedAt = approved.approvedAt;
    }
    if (operation.heldJobId) {
      const receipt = await call<SocialJob>("jobs.status", { id: operation.heldJobId });
      if (receipt?.id !== operation.heldJobId) throw Error("Missing release receipt");
      operation.job = checkedReceipt(operation, receipt);
      operation.queued = ["queued", "running", "succeeded"].includes(receipt.status);
      return;
    }
    const retry = !!operation.sendAttempted;
    if (retry) {
      operation.job = await existingJob(call, operation);
      if (!operation.job) {
        if (!Number.isFinite(operation.approvedAt)) throw Error("Missing approval time");
        await verifyRetry?.();
        operation.retryId ??= crypto.randomUUID();
      }
    }
    if (!operation.job) {
      operation.sendAttempted = true;
      try {
        const result = await call<SocialJob>(
          "replies.send",
          { id: operation.draft.id, ...(retry ? { retryApprovedAt: operation.approvedAt } : {}) },
          retry ? operation.retryId : operation.requests.send,
        );
        operation.job = checkedReceipt(operation, result);
      } catch (error) {
        if (!retry || operation.conflict) throw error;
        operation.job = await existingJob(call, operation);
        if (!operation.job) throw error;
      }
    }
    if (canEditAfterReceipt(operation.job?.status) || operation.job?.status === "review") return;
    operation.queued = true;
    await call(
      "inbox.setStatus",
      { threadId: operation.draft.threadId ?? operation.input.threadId, status: "replied" },
      operation.requests.status,
    ).catch(() => undefined);
  };
  operation.pending = run().finally(() => {
    operation.pending = undefined;
  });
  return operation.pending;
}
