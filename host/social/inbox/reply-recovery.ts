import type {
  SocialDraft,
  SocialDraftJobReview,
  SocialJob,
  SocialReplyReplacement,
} from "../../../src/features/social/model/social";
import { submittedToPlatform } from "../execution/social-job-gates";
import type { HostStore } from "../../store";
import { readSocialRecord } from "../store/social-audience-store";
import {
  draftDestination,
  otherCommentDestination,
} from "../../../src/features/social/model/socialReply";
export { draftDestination };

// A replaced cancellation has a new key. Include jobs for earlier drafts of this
// exact event and channel as well as the current key, including legacy rows.
export async function jobsForDraft(store: HostStore, draft: SocialDraft): Promise<SocialJob[]> {
  const key = draftDestination(draft);
  const rows = await store.db
    .prepare(`
    WITH matching_drafts(id) AS (
      SELECT ? UNION ALL SELECT id FROM social_records INDEXED BY social_drafts_destination
      WHERE kind='draft' AND json_extract(value,'$.threadId')=?
      AND json_extract(value,'$.inboundEventId')=?
      AND json_extract(value,'$.accountId')=?
      AND coalesce(json_extract(value,'$.instagramPrivateReply'),0)=?
      AND coalesce(json_extract(value,'$.facebookPrivateReply'),0)=?
    )
    SELECT value FROM (
      SELECT id,value FROM social_jobs_all WHERE dedupe_key=?
      UNION ALL
      SELECT id,value FROM social_jobs_all WHERE json_extract(value,'$.draftId') IN (SELECT id FROM matching_drafts)
      AND dedupe_key!=?
    ) ORDER BY json_extract(value,'$.createdAt') DESC,id DESC
  `)
    .all(
      draft.id,
      draft.threadId ?? null,
      draft.inboundEventId ?? null,
      draft.accountId,
      Number(!!draft.instagramPrivateReply),
      Number(!!draft.facebookPrivateReply),
      key,
      key,
    );
  return rows.map((row) => JSON.parse(String(row.value)) as SocialJob);
}

type ReplyApproval = { approvedAt: number; cancellations: string[] };
const approval = (store: HostStore, id: string) =>
  readSocialRecord<ReplyApproval>(store, "reply-approval", id);

export const cancelledBeforeSend = (job: SocialJob) =>
  job.status === "cancelled" &&
  job.dispatchedAt === undefined &&
  !job.delivery &&
  !job.platformId &&
  !job.url &&
  !submittedToPlatform(job);

// A frozen clock cannot order a new draft and a cancellation. Remember the actual
// jobs present at creation so cancellation after composition never counts as consent.
export async function rememberReplacement(store: HostStore, draft: SocialDraft) {
  if (draft.kind !== "reply" || !draft.inboundEventId) return;
  const jobs = await jobsForDraft(store, draft);
  if (!jobs.length || !jobs.every(cancelledBeforeSend)) return;
  await store.db
    .prepare("INSERT INTO social_records VALUES ('reply-replacement',?,?)")
    .run(draft.id, JSON.stringify(jobs.map((job) => job.id)));
}

const sameDestination = `
    d.kind='draft' AND json_extract(d.value,'$.threadId')=json_extract(candidate.value,'$.threadId')
    AND json_extract(d.value,'$.inboundEventId')=json_extract(candidate.value,'$.inboundEventId')
    AND json_extract(d.value,'$.accountId')=json_extract(candidate.value,'$.accountId')
    AND json_extract(d.value,'$.kind')='reply'
    AND coalesce(json_extract(d.value,'$.instagramPrivateReply'),0)=coalesce(json_extract(candidate.value,'$.instagramPrivateReply'),0)
    AND coalesce(json_extract(d.value,'$.facebookPrivateReply'),0)=coalesce(json_extract(candidate.value,'$.facebookPrivateReply'),0)`;

// One choice for inbox pages, exact review and retry. Approval order is independent
// of draft creation. Only a suggestion created after approval can supersede it.
// Use the actual clock and insertion order for that check, since approvedAt can
// advance several times during one clock tick.
const currentReply = `
  SELECT id FROM (
    SELECT d.id, d.rowid AS draftOrder, json_extract(d.value,'$.createdAt') AS createdAt,
      json_extract(d.value,'$.approvedAt') AS approvedAt,
      MAX(coalesce(json_extract(a.value,'$.recordedAt'),json_extract(d.value,'$.approvedAt'))) OVER () AS lastApproval,
      MAX(a.rowid) OVER () AS approvalOrder
    FROM social_records d INDEXED BY social_drafts_destination
    LEFT JOIN social_records a ON a.kind='reply-approval' AND a.id=d.id
      AND json_extract(a.value,'$.approvedAt')=json_extract(d.value,'$.approvedAt')
    WHERE ${sameDestination}
  )
  ORDER BY CASE WHEN approvedAt IS NULL AND (lastApproval IS NULL OR createdAt>lastApproval
    OR (createdAt=lastApproval AND draftOrder>approvalOrder)) THEN draftOrder END DESC,
    approvedAt DESC, id DESC LIMIT 1`;

async function isCurrentReply(store: HostStore, draft: SocialDraft) {
  const current = await store.db
    .prepare(`
    SELECT candidate.id FROM social_records candidate
    WHERE candidate.kind='draft' AND candidate.id=? AND candidate.id=(${currentReply})
  `)
    .get(draft.id);
  return !!current;
}

async function otherReplyOperation(store: HostStore, draft: SocialDraft) {
  const row = await store.db
    .prepare(`
    SELECT json_extract(value,'$.operationId') AS operationId FROM social_jobs_all
    WHERE dedupe_key=? AND status='succeeded' AND json_extract(value,'$.accountId')=?
      AND json_extract(value,'$.kind')='reply' LIMIT 1
  `)
    .get(otherCommentDestination(draft), draft.accountId);
  return row?.operationId ? { otherReplyOperationId: String(row.operationId) } : {};
}

export async function draftJobReview(
  store: HostStore,
  draft: SocialDraft,
): Promise<SocialDraftJobReview> {
  const jobs = await jobsForDraft(store, draft);
  if (draft.kind !== "reply" || !draft.inboundEventId) return { jobs };
  const currentDraft = await isCurrentReply(store, draft);
  const review = {
    jobs,
    currentDraft,
    ...(currentDraft && draft.approvedAt != null ? await otherReplyOperation(store, draft) : {}),
  };
  if (!currentDraft || !jobs.length || !jobs.every(cancelledBeforeSend)) return review;
  const prior = draft.approvedAt != null ? await approval(store, draft.id) : undefined;
  const seen =
    draft.approvedAt == null
      ? await readSocialRecord<string[]>(store, "reply-replacement", draft.id)
      : prior?.approvedAt === draft.approvedAt
        ? prior.cancellations
        : undefined;
  const canReplaceCancelled =
    seen?.length === jobs.length && jobs.every((job) => seen.includes(job.id));
  return { ...review, canReplaceCancelled };
}

/** Resolve each page against all drafts, including competitors outside that page.
 * Only replacements need their entire cancellation history checked individually. */
export async function replyChoices(store: HostStore, drafts: readonly SocialDraft[]) {
  const candidates = new Map(
    drafts
      .filter((draft) => draft.kind === "reply" && draft.inboundEventId)
      .map((draft) => [draft.id, draft]),
  );
  if (!candidates.size) return {};
  const rows = await store.db
    .prepare(`
    SELECT candidate.id, json_array_length(a.value,'$.cancellations') AS cancelled
    FROM social_records candidate
    LEFT JOIN social_records a ON a.kind='reply-approval' AND a.id=candidate.id
      AND json_extract(a.value,'$.approvedAt')=json_extract(candidate.value,'$.approvedAt')
    WHERE candidate.kind='draft' AND candidate.id IN (SELECT value FROM json_each(?))
      AND candidate.id=(${currentReply})
  `)
    .all(JSON.stringify([...candidates.keys()]));
  const currentReplyDraftIds: string[] = [];
  const replyReplacements: SocialReplyReplacement[] = [];
  for (const row of rows) {
    const draft = candidates.get(String(row.id))!;
    currentReplyDraftIds.push(draft.id);
    if (draft.approvedAt == null || row.cancelled == null) continue;
    if (!row.cancelled) {
      replyReplacements.push({ id: draft.id, approvedAt: draft.approvedAt, cancellations: [] });
      continue;
    }
    const review = await draftJobReview(store, draft);
    if (review.canReplaceCancelled)
      replyReplacements.push({
        id: draft.id,
        approvedAt: draft.approvedAt,
        cancellations: review.jobs.map((job) => job.id),
      });
  }
  return { currentReplyDraftIds, ...(replyReplacements.length ? { replyReplacements } : {}) };
}

/** Repeat the UI's job check in the approval transaction, before recording consent. */
export async function checkReviewedCancellations(
  store: HostStore,
  draft: SocialDraft,
  ids: unknown,
) {
  const { jobs, canReplaceCancelled } = await draftJobReview(store, draft);
  if (
    draft.kind !== "reply" ||
    !Array.isArray(ids) ||
    ids.length !== jobs.length ||
    (jobs.length && (!canReplaceCancelled || jobs.some((job) => !ids.includes(job.id))))
  )
    throw new Error("Reply history changed. Review the draft again.");
}

/** Capture exactly the cancellations already present during explicit owner approval.
 * The clock can be identical across edits, cancellations and replacement approvals. */
export async function recordReplyApproval(store: HostStore, draft: SocialDraft, now: number) {
  // Include approval records retained after editing cleared the draft's approvedAt.
  // The caller holds the approval transaction across this read and both writes.
  const prior = draft.inboundEventId
    ? await store.db
        .prepare(`
        SELECT MAX(coalesce(json_extract(a.value,'$.approvedAt'),json_extract(d.value,'$.approvedAt'))) AS approvedAt
        FROM social_records candidate
        JOIN social_records d INDEXED BY social_drafts_destination ON ${sameDestination}
        LEFT JOIN social_records a ON a.kind='reply-approval' AND a.id=d.id
        WHERE candidate.kind='draft' AND candidate.id=?
      `)
        .get(draft.id)
    : await approval(store, draft.id);
  const approvedAt = Math.max(now, Number(prior?.approvedAt ?? draft.approvedAt ?? 0) + 1);
  const cancellations = (await jobsForDraft(store, draft))
    .filter(cancelledBeforeSend)
    .map((job) => job.id);
  await store.db
    // A new row orders reapproval after any suggestions created in this clock tick.
    .prepare("INSERT OR REPLACE INTO social_records VALUES ('reply-approval',?,?)")
    .run(draft.id, JSON.stringify({ approvedAt, recordedAt: now, cancellations }));
  return approvedAt;
}

/** Runs under the same write transaction as destination reuse and job insertion. */
export async function checkReplyAttempt(
  store: HostStore,
  draft: SocialDraft,
  retryApprovedAt: unknown,
  approved: () => Promise<boolean>,
) {
  const retry = retryApprovedAt !== undefined;
  if (retry && (!Number.isSafeInteger(retryApprovedAt) || draft.approvedAt !== retryApprovedAt))
    throw new Error("Reply approval changed. Review the draft again.");
  const jobs = await jobsForDraft(store, draft);
  if (jobs.some((job) => (retry || job.status === "cancelled") && !cancelledBeforeSend(job)))
    throw new Error("A send already exists for this reply. Check its status.");
  if (retry && draft.inboundEventId && !(await isCurrentReply(store, draft)))
    throw new Error("Reply draft changed. Review the latest draft.");
  // A normal send returns the current winner. Older cancellations cannot authorize
  // a new job, but should not hide the winner from a competing editor.
  if (
    !retry &&
    jobs.some((job) => job.dedupeKey === draftDestination(draft) && job.status !== "cancelled")
  )
    return;
  const cancelled = jobs.filter(cancelledBeforeSend);
  if (!retry && !cancelled.length) return;
  if (!(await approved())) throw new Error("Reply approval changed. Review the draft again.");
  if (!cancelled.length) return;
  const seen = await approval(store, draft.id);
  if (
    !seen ||
    seen.approvedAt !== draft.approvedAt ||
    cancelled.some((job) => !seen.cancellations.includes(job.id))
  )
    throw new Error("A reply was cancelled. Approve the replacement before sending.");
}
