import type { SocialAccount, SocialJob, SocialPlatform, SocialSnapshot } from "../../model/social";
import { publishedReceiptLabel } from "./ContentStatus";

type PublishedEntry = {
  campaignId: string;
  jobs: SocialJob[];
  publishedAt: number;
  platforms: SocialPlatform[];
  receiptUrl?: string;
  outcome: string;
};

function isHttpUrl(value: string | undefined): value is string {
  return typeof value === "string" && /^https?:\/\//i.test(value.trim());
}

/** Posts the Host reports as sent, newest first, with the accounts that really received them. */
export function buildPublishedEntries(
  snapshot: SocialSnapshot,
  accountsById: ReadonlyMap<string, SocialAccount>,
  accountId?: string,
): PublishedEntry[] {
  const campaignsById = new Map(snapshot.campaigns.map((campaign) => [campaign.id, campaign]));
  const jobsByCampaign = new Map<string, SocialJob[]>();
  for (const job of snapshot.jobs) {
    if (accountId && accountId !== job.accountId) continue;
    if (job.kind !== "publish" || job.followUp || job.status !== "succeeded" || !job.campaignId)
      continue;
    const list = jobsByCampaign.get(job.campaignId);
    if (list) list.push(job);
    else jobsByCampaign.set(job.campaignId, [job]);
  }
  const campaignIds = new Set<string>(jobsByCampaign.keys());
  for (const campaign of snapshot.campaigns) {
    const state = snapshot.campaignStates?.[campaign.id];
    if (accountId && !campaign.variants.some((variant) => variant.accountId === accountId))
      continue;
    if (state === "succeeded" || (!accountId && state === "partial")) campaignIds.add(campaign.id);
  }
  const entries: PublishedEntry[] = [];
  for (const campaignId of campaignIds) {
    const campaign = campaignsById.get(campaignId);
    const jobs = jobsByCampaign.get(campaignId) ?? [];
    const variants =
      campaign?.variants.filter((variant) => !accountId || variant.accountId === accountId) ?? [];
    const state = snapshot.campaignStates?.[campaignId];
    const sent = new Set(jobs.map((job) => job.accountId));
    const accountIds = sent.size
      ? [...sent]
      : state === "succeeded"
        ? variants.map((variant) => variant.accountId)
        : [];
    const total = new Set([...variants.map((variant) => variant.accountId), ...sent]).size;
    const outcome = publishedReceiptLabel(
      !accountId && state === "partial" ? "partial" : "succeeded",
      jobs,
      total,
    );
    const platforms = [
      ...new Set(
        accountIds
          .map((id) => accountsById.get(id)?.platform)
          .filter((platform): platform is SocialPlatform => platform !== undefined),
      ),
    ];
    const publishedAt =
      jobs.reduce(
        (latest, job) => Math.max(latest, job.dispatchedAt ?? job.delivery?.at ?? job.scheduledAt),
        0,
      ) ||
      variants[0]?.scheduledAt ||
      campaign?.createdAt ||
      0;
    const receiptUrl = jobs.length === 1 && isHttpUrl(jobs[0]?.url) ? jobs[0].url : undefined;
    entries.push({
      campaignId,
      jobs,
      publishedAt,
      platforms,
      receiptUrl,
      outcome,
    });
  }
  return entries.sort((a, b) => b.publishedAt - a.publishedAt);
}
