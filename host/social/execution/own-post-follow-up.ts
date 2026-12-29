import { randomUUID } from "node:crypto";
import { autonomyLevel, nextWorkingStart } from "../../../src/features/social/model/autonomy";
import type { BoostRule } from "../../../src/features/social/model/publishingKit";
import type {
  SocialAccount,
  SocialCampaign,
  SocialJob,
} from "../../../src/features/social/model/social";
import { SocialPlatformError, type SocialAdapter } from "../../../src/integrations/social/adapter";
import {
  firstCommentIssue,
  ownPostCommentOperation,
} from "../../../src/integrations/social/first-comment";
import { enqueueAutomationEvent } from "../../automations/event-outbox";
import type { AutonomyDecision } from "../autonomy/autonomy-gate";
import { readAutonomyPolicy } from "../autonomy/autonomy-policy";
import { hash, sanitizeSocialError } from "../core/social-helpers";
import type { SocialServiceInternals } from "../core/social-internals";
import type { OwnPostFollowUp } from "../core/social-service-api";
import { readSocialRecord } from "../store/social-audience-store";
import { approvalJobFields } from "./social-job-gates";
import { SocialJobNotFoundError } from "./social-human-review";
import { heldUntil } from "./public-time";

/** A comment waits this long after the platform itself was due to make its post public. */
const NATIVE_PUBLISH_MARGIN_MS = 60_000;
const NOT_PUBLISHED = "The published post is no longer available for this follow-up.";

export function assertFollowUpAccess(account: SocialAccount, projectId: string) {
  const grants = account.grants[projectId];
  if (!grants?.includes("publish") || !grants.includes("comment"))
    throw new Error("The project needs publication and comment permission for this account.");
}

/** At most one first comment exists per published job, and this unique key finds it. */
export const firstCommentKey = (parentJobId: string) => `followup:${parentJobId}:first-comment`;

const dedupeKey = ({ parentJobId, source }: Pick<OwnPostFollowUp, "parentJobId" | "source">) =>
  source.kind === "first-comment"
    ? firstCommentKey(parentJobId)
    : `followup:${parentJobId}:boost-rule:${source.ruleId}`;

/** The owner-approved content of a rule. Its counters and name change without a new approval. */
const ruleSignature = (rule: BoostRule) =>
  hash(
    JSON.stringify([
      rule.projectId,
      rule.accountId,
      rule.metric,
      rule.threshold,
      rule.action,
      rule.windowDays,
    ]),
  );

function repostIssue(s: SocialServiceInternals, account: SocialAccount): string | undefined {
  return account.connection !== "browser" && s.adapterFor(account).repostOwnPost
    ? undefined
    : "This platform or connection cannot repost its own posts.";
}

function followUpIssue(
  s: SocialServiceInternals,
  account: SocialAccount,
  parent: SocialJob,
  action: OwnPostFollowUp["action"],
): string | undefined {
  return action.kind === "repost"
    ? repostIssue(s, account)
    : firstCommentIssue(account, { ...parent.payload, firstComment: action.text });
}

const jobById = (s: SocialServiceInternals, id: string) => s.jobArchive.firstJob("id=?", [id]);

/** An unapproved post that AI published alone needs its own decision to comment. */
async function firstCommentDecision(
  s: SocialServiceInternals,
  parent: SocialJob,
  campaign: SocialCampaign,
): Promise<AutonomyDecision | undefined> {
  if (parent.approval?.kind !== "autonomy" || (await s.approved(campaign.id, campaign)))
    return undefined;
  const policy = await readAutonomyPolicy(s.audience, parent.accountId);
  if (autonomyLevel(policy, "comment") !== "autonomous") return { mode: "approve" };
  // Limits and working hours are applied at dispatch, where a closed window defers the job.
  const start = nextWorkingStart(policy, s.now());
  return {
    mode: "autonomous",
    approval: { kind: "autonomy", accountId: parent.accountId, version: policy.version },
    scheduledAt: Number.isFinite(start) ? start : s.now(),
  };
}

/** Queues at most one follow-up per parent job and source; a repeat returns the first job. */
export async function enqueueOwnPostFollowUp(
  s: SocialServiceInternals,
  input: OwnPostFollowUp,
): Promise<SocialJob> {
  const key = dedupeKey(input);
  return await s.transaction(async () => {
    const existing = await s.jobArchive.firstJob("dedupe_key=?", [key]);
    if (existing) return existing;
    const parent = await jobById(s, input.parentJobId);
    if (!parent) throw new SocialJobNotFoundError();
    if (parent.kind !== "publish" || parent.status !== "succeeded" || !parent.platformId)
      throw new Error("Only a published post can have a follow-up.");
    const account = await s.get<SocialAccount>("account", parent.accountId);
    let fields: Pick<SocialJob, "projectIds" | "provider" | "actorId" | "sessionId">;
    let source: NonNullable<SocialJob["followUp"]>["source"];
    let decision: AutonomyDecision | undefined;
    if (input.source.kind === "first-comment") {
      if (!parent.campaignId || input.action.kind !== "comment")
        throw new Error("Only a planned post can have a first comment.");
      const campaign = await s.get<SocialCampaign>("campaign", parent.campaignId);
      const { projectIds, provider, actorId, sessionId } = parent;
      fields = { projectIds, provider, actorId, sessionId };
      source = { kind: "first-comment", campaignId: campaign.id };
      decision = await firstCommentDecision(s, parent, campaign);
    } else {
      const { ruleId } = input.source;
      const rule = await s.audience.getRecord("boost-rule", ruleId);
      if (
        !rule?.enabled ||
        rule.accountId !== parent.accountId ||
        !parent.projectIds.includes(rule.projectId) ||
        JSON.stringify(rule.action) !== JSON.stringify(input.action)
      )
        throw new Error("The follow-up rule was paused or changed.");
      assertFollowUpAccess(account, rule.projectId);
      const issue = followUpIssue(s, account, parent, input.action);
      if (issue) throw new Error(issue);
      fields = {
        projectIds: [rule.projectId],
        provider: "social-rule",
        actorId: `rule:${rule.id}`,
      };
      source = { kind: "boost-rule", ruleId, signature: ruleSignature(rule) };
    }
    const publicAt = heldUntil(parent);
    const due =
      publicAt === undefined ? s.now() : Math.max(s.now(), publicAt + NATIVE_PUBLISH_MARGIN_MS);
    const approval = approvalJobFields(decision, due);
    return await s.writeJob({
      id: randomUUID(),
      operationId: `followup-${randomUUID()}`,
      dedupeKey: key,
      accountId: parent.accountId,
      ...fields,
      followUp: { parentJobId: parent.id, action: input.action.kind, source },
      kind: "comment",
      payload: {
        text: input.action.kind === "comment" ? input.action.text : "",
        media: [],
        postId: parent.platformId,
        // The YouTube API comments only after it proves the video belongs to this channel.
        ...(account.platform === "youtube" && account.connection !== "browser"
          ? { recipientId: account.platformId }
          : {}),
      },
      ...approval,
      scheduledAt: Math.max(due, approval.scheduledAt),
      attempts: 0,
      createdAt: s.now(),
    });
  });
}

/** A paused post or program keeps its follow-up queued; the owner may resume it. */
export async function followUpHeld(s: SocialServiceInternals, job: SocialJob): Promise<boolean> {
  if (job.followUp?.source.kind !== "first-comment") return false;
  const campaign = await readSocialRecord<SocialCampaign>(
    s.store,
    "campaign",
    job.followUp.source.campaignId,
  );
  if (campaign?.paused) return true;
  const parent = await jobById(s, job.followUp.parentJobId);
  return !!parent?.programId && (await s.programs.publishingState(parent.programId)) === "paused";
}

/** The authority of a follow-up, read again for every check before it leaves the Host. */
export async function assertFollowUpAuthority(
  s: SocialServiceInternals,
  job: SocialJob,
  account: SocialAccount,
): Promise<void> {
  const { parentJobId, source, action } = job.followUp!;
  const parent = await jobById(s, parentJobId);
  if (
    parent?.kind !== "publish" ||
    parent.status !== "succeeded" ||
    parent.accountId !== job.accountId ||
    !parent.platformId ||
    parent.platformId !== job.payload.postId
  )
    throw new Error(NOT_PUBLISHED);
  for (const projectId of job.projectIds) {
    await s.store.project(projectId);
    assertFollowUpAccess(account, projectId);
  }
  if (source.kind === "first-comment") {
    const campaign = await s.get<SocialCampaign>("campaign", source.campaignId);
    if (campaign.paused) throw new Error("Post was paused before dispatch.");
    if (parent.programId && (await s.programs.publishingState(parent.programId)) !== "authorized")
      throw new Error("Repeating post was paused before dispatch.");
    const variant = campaign.variants.find((item) => item.accountId === job.accountId);
    if (
      parent.campaignId !== campaign.id ||
      parent.dedupeKey !== `campaign:${campaign.id}:${campaign.revision}:${job.accountId}` ||
      variant?.firstComment !== job.payload.text ||
      (job.approval?.kind !== "autonomy" && !(await s.approved(campaign.id, campaign)))
    )
      throw new Error("Post approval changed. Review the current preview.");
  } else {
    const rule = await s.audience.getRecord("boost-rule", source.ruleId);
    if (!rule?.enabled || ruleSignature(rule) !== source.signature)
      throw new Error("The follow-up rule was paused or changed.");
  }
  const issue = followUpIssue(
    s,
    account,
    parent,
    action === "repost" ? { kind: "repost" } : { kind: "comment", text: job.payload.text },
  );
  if (issue) throw new Error(issue);
  s.capability(account, action === "repost" ? "publish" : ownPostCommentOperation(account));
}

/** Refuses before any request where the adapter has no repost. */
export async function repostOwnPost(
  adapter: SocialAdapter,
  account: SocialAccount,
  job: SocialJob,
  token: string,
  beforeSubmit: () => Promise<void>,
) {
  if (!adapter.repostOwnPost || !job.payload.postId) throw new SocialPlatformError("unsupported");
  return await adapter.repostOwnPost(account, token, job.payload.postId, beforeSubmit);
}

type Outcome = "published" | "failed";
function outcomeOf(job: Pick<SocialJob, "status" | "reviewReason">): Outcome | undefined {
  if (job.status === "succeeded") return "published";
  if (job.status === "failed") return "failed";
  // A post that waits for the owner's approval was not sent, so it has no outcome yet.
  return job.status === "review" && job.reviewReason !== "awaiting_approval" ? "failed" : undefined;
}

/** Queues the outcome for every project of the post that may read the account. */
async function enqueueOutcome(
  s: SocialServiceInternals,
  job: SocialJob,
  outcome: Outcome,
  at: number,
): Promise<void> {
  const account = await readSocialRecord<SocialAccount>(s.store, "account", job.accountId);
  if (!account) return;
  // An automation belongs to one project, so a post of several projects reaches each of them.
  for (const [index, projectId] of job.projectIds.entries()) {
    if (!account.grants[projectId]?.includes("read")) continue;
    await enqueueAutomationEvent(s.store, {
      id: `social-post:${job.id}:${outcome}${index ? `:${projectId}` : ""}`,
      kind: outcome === "published" ? "social.post_published" : "social.post_failed",
      projectId,
      at,
      data: {
        accountId: job.accountId,
        platform: account.platform,
        jobId: job.id,
        ...(job.campaignId ? { campaignId: job.campaignId } : {}),
        ...(job.url ? { url: job.url } : {}),
        ...(outcome === "failed"
          ? { reason: sanitizeSocialError(job.error ?? job.reviewReason ?? "Publishing failed.") }
          : {}),
      },
    });
  }
}

/**
 * Runs in the transaction that stores a publish job. The event and the first comment commit with
 * the outcome itself, so a Host that stops right after it neither loses nor repeats them.
 * A post the platform holds until a later time is reported by `reportPublicPosts`.
 */
export async function recordPublishOutcome(
  s: SocialServiceInternals,
  job: SocialJob,
  previous: Pick<SocialJob, "status" | "reviewReason"> | undefined,
): Promise<void> {
  if (job.kind !== "publish") return;
  const outcome = outcomeOf(job);
  if (!outcome || (previous && outcomeOf(previous) === outcome)) return;
  const publicAt = outcome === "published" ? heldUntil(job) : undefined;
  if (publicAt !== undefined && publicAt > s.now())
    await s.store.db
      .prepare("INSERT OR IGNORE INTO social_held_posts(job_id,at) VALUES (?,?)")
      .run(job.id, publicAt);
  else await enqueueOutcome(s, job, outcome, s.now());
  if (outcome !== "published" || !job.platformId || !job.campaignId) return;
  const campaign = await readSocialRecord<SocialCampaign>(s.store, "campaign", job.campaignId);
  const text = campaign?.variants.find((item) => item.accountId === job.accountId)?.firstComment;
  if (text === undefined) return;
  await enqueueOwnPostFollowUp(s, {
    parentJobId: job.id,
    action: { kind: "comment", text },
    source: { kind: "first-comment" },
  });
}

/** Reports the held posts whose public time has come. Each one leaves the table with its event. */
export async function reportPublicPosts(s: SocialServiceInternals): Promise<void> {
  const due = await s.store.db
    .prepare("SELECT job_id,at FROM social_held_posts WHERE at<=? ORDER BY at,job_id LIMIT 100")
    .all(s.now());
  for (const row of due)
    await s.transaction(async () => {
      const { changes } = await s.store.db
        .prepare("DELETE FROM social_held_posts WHERE job_id=?")
        .run(row.job_id);
      const job = Number(changes) ? await jobById(s, String(row.job_id)) : undefined;
      if (job?.status === "succeeded") await enqueueOutcome(s, job, "published", Number(row.at));
    });
}
