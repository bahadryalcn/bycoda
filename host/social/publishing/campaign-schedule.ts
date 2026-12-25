import type {
  CalendarWindowInput,
  CalendarWindowResult,
  CampaignRescheduleInput,
  CampaignRescheduleResult,
} from "../../../src/features/social/model/publishingKit";
import type { SocialCampaign, SocialJob } from "../../../src/features/social/model/social";
import {
  facebookNativeScheduleAt,
  facebookScheduleTime,
} from "../../../src/integrations/social/adapters/facebook-schedule";
import type { SocialServiceInternals } from "../core/social-internals";
import { resetAttempts, submittedToPlatform } from "../execution/social-job-gates";
import type { SocialPrincipal } from "../social";

/** The calendar answers with at most this many drafts and this many program posts. */
const CALENDAR_LIMIT = 200;

/** Waiting in the queue, with nothing at the platform yet. */
const movable = (job: SocialJob): boolean => job.status === "queued" && !submittedToPlatform(job);

/**
 * Moves the queued targets of a post in one transaction with their approval. A dispatch claims its
 * job in its own transaction, so a target is either moved or already being sent, never both.
 */
export async function rescheduleCampaign(
  s: SocialServiceInternals,
  p: SocialPrincipal,
  { campaignId, expectedRevision, scheduledAt, accountIds }: CampaignRescheduleInput,
): Promise<CampaignRescheduleResult> {
  s.owner(p);
  return await s.transaction(async () => {
    const campaign = await s.get<SocialCampaign>("campaign", campaignId);
    if (campaign.revision !== expectedRevision)
      throw new Error("Campaign changed. Review the current campaign before moving it.");
    if (scheduledAt <= s.now()) throw new Error("Choose a time in the future.");
    if (accountIds?.some((id) => !campaign.variants.some((item) => item.accountId === id)))
      throw new Error("Choose only accounts of this post.");
    const all: SocialJob[] = [];
    for await (const page of s.jobArchive.jobPages("json_extract(value,'$.campaignId')=?", [
      campaign.id,
    ]))
      all.push(...page);
    if (all.some((job) => job.programId))
      throw new Error("This post belongs to a campaign program. Move it with programs.reschedule.");
    const current = all.filter(
      (job) => job.dedupeKey === `campaign:${campaign.id}:${campaign.revision}:${job.accountId}`,
    );
    const jobs = current.filter(
      (job) => movable(job) && (!accountIds || accountIds.includes(job.accountId)),
    );
    if (!jobs.length || accountIds?.some((id) => !jobs.some((job) => job.accountId === id)))
      throw new Error("Only a post that is still waiting in the queue can be moved.");
    if (jobs.some((job) => job.publishingPlanId))
      throw new Error("A publishing plan controls the time of this post. Change the plan instead.");
    for (const job of jobs) {
      const nativeAt = facebookNativeScheduleAt(job.payload.facebook);
      if (nativeAt !== undefined && facebookScheduleTime(nativeAt, scheduledAt) === undefined)
        throw new Error(
          "Facebook publishes this post at its own fixed time, 10 minutes to 75 days after it is sent. Choose an earlier time or create the post again.",
        );
    }
    const moved: SocialCampaign = {
      ...campaign,
      variants: campaign.variants.map((variant) =>
        jobs.some((job) => job.accountId === variant.accountId)
          ? { ...variant, scheduledAt }
          : variant,
      ),
    };
    // Before the record itself: saving a campaign checks the plans that rely on its approval.
    // Only an approval of exactly the previous content is carried over.
    await s.store.db
      .prepare("UPDATE social_approvals SET signature=? WHERE entity_id=? AND signature=?")
      .run(s.approvalSignature(moved), campaign.id, s.approvalSignature(campaign));
    await s.put("campaign", campaign.id, moved);
    for (const job of jobs) {
      job.scheduledAt = scheduledAt;
      resetAttempts(job);
      await s.writeJob(job);
    }
    return { campaign: moved, jobs };
  });
}

async function draftsInWindow(
  s: SocialServiceInternals,
  { projectId, from, to }: CalendarWindowInput,
): Promise<SocialCampaign[]> {
  const rows = await s.store.db
    .prepare(
      `SELECT c.value AS value FROM social_records c WHERE c.kind='campaign'
         ${projectId === undefined ? "" : "AND EXISTS (SELECT 1 FROM json_each(c.value,'$.projectIds') p WHERE p.value=?)"}
         AND EXISTS (
           SELECT 1 FROM json_each(c.value,'$.variants') v
           WHERE json_extract(v.value,'$.scheduledAt')>=? AND json_extract(v.value,'$.scheduledAt')<?
             AND NOT EXISTS (
               SELECT 1 FROM social_jobs_all j WHERE j.dedupe_key=
                 'campaign:'||c.id||':'||json_extract(c.value,'$.revision')||':'||json_extract(v.value,'$.accountId')))
       ORDER BY json_extract(c.value,'$.variants[0].scheduledAt'),c.id LIMIT ?`,
    )
    .all(...(projectId === undefined ? [] : [projectId]), from, to, CALENDAR_LIMIT);
  return rows.map((row) => JSON.parse(String(row.value)) as SocialCampaign);
}

/** Saved posts and program posts without a job. Reads only; no content is generated. */
export async function readCalendarWindow(
  s: SocialServiceInternals,
  p: SocialPrincipal,
  input: CalendarWindowInput,
): Promise<CalendarWindowResult> {
  if (input.projectId !== undefined) await s.project(p, input.projectId);
  if (p.kind !== "owner" && !p.projectId) throw new Error("Verified project identity required.");
  const window = p.kind === "owner" ? input : { ...input, projectId: p.projectId };
  let drafts = await draftsInWindow(s, window);
  if (p.kind !== "owner") {
    const readable = new Set((await s.accounts(p)).map((account) => account.id));
    drafts = drafts.filter((draft) =>
      draft.variants.every((variant) => readable.has(variant.accountId)),
    );
  }
  return {
    drafts,
    occurrences: await s.programs.calendarOccurrences(p, { ...window, limit: CALENDAR_LIMIT }),
  };
}
