import type { SocialCampaign, SocialJob } from "../../model/social";

/** A due post normally starts within one Host pass; only a longer wait is worth a word. */
const LATE_AFTER_MS = 2 * 60_000;

/** A job that should have gone out already. A paused post waits on purpose. */
export function isLate(
  campaign: Pick<SocialCampaign, "paused">,
  job: SocialJob | undefined,
  now: number,
): boolean {
  return !campaign.paused && job?.status === "queued" && job.scheduledAt < now - LATE_AFTER_MS;
}

/** The first comment of the post that `parent` sent. */
export function firstCommentJob(
  jobs: SocialJob[],
  parent: Pick<SocialJob, "id"> | undefined,
): SocialJob | undefined {
  return (
    parent &&
    jobs.find(
      (job) =>
        job.followUp?.parentJobId === parent.id && job.followUp.source.kind === "first-comment",
    )
  );
}
