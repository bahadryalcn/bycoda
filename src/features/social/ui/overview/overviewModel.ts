import { t } from "../../../../shared/i18n";
import type { AiAction } from "../../model/autonomy";
import type {
  SocialAccount,
  SocialCampaign,
  SocialJob,
  SocialMedia,
  SocialPlatform,
} from "../../model/social";
import type { AccountHealth } from "../accounts/accountsModel";
import type { ContentState } from "../content/ContentStatus";
import type { SocialOverviewTarget } from "../shell/screens";

export type OverviewNextPost = {
  key: string;
  campaignId: string;
  scheduledAt: number;
  caption: string;
  thumbnailUrl?: string;
  platforms: SocialPlatform[];
  state: ContentState;
};

const SAFE_IMAGE_URL = /^(?:https?:|data:image\/|blob:)/i;

function firstSafeImageUrl(media: readonly SocialMedia[] | undefined): string | undefined {
  if (!media) return undefined;
  for (const item of media) {
    if (item.kind === "image" && item.url && SAFE_IMAGE_URL.test(item.url.trim())) {
      return item.url.trim();
    }
  }
  return undefined;
}

function groupState(jobs: readonly SocialJob[]): ContentState {
  if (jobs.some((job) => job.status === "failed")) return "failed";
  const reviewJob = jobs.find((job) => job.status === "review");
  if (reviewJob) return reviewJob.reviewReason === "needs_human" ? "needs_human" : "review";
  if (jobs.some((job) => job.status === "running")) return "running";
  return "queued";
}

/**
 * Groups upcoming publish jobs by campaignId + scheduledAt so a multi-account post becomes one
 * scannable Overview row, ordered soonest first.
 */
export function groupNextPosts(input: {
  jobs: readonly SocialJob[];
  campaigns: readonly SocialCampaign[];
  accounts: readonly SocialAccount[];
}): OverviewNextPost[] {
  const { jobs, campaigns, accounts } = input;
  const campaignsById = new Map(campaigns.map((campaign) => [campaign.id, campaign]));
  const accountsById = new Map(accounts.map((account) => [account.id, account]));
  const grouped = new Map<string, SocialJob[]>();
  for (const job of jobs) {
    if (
      job.kind !== "publish" ||
      !job.campaignId ||
      job.status === "cancelled" ||
      job.status === "succeeded"
    ) {
      continue;
    }
    const key = `${job.campaignId}:${job.scheduledAt}`;
    const existing = grouped.get(key);
    if (existing) existing.push(job);
    else grouped.set(key, [job]);
  }
  const posts: OverviewNextPost[] = [];
  for (const [key, groupJobs] of grouped) {
    const first = groupJobs[0]!;
    const campaignId = first.campaignId!;
    const campaign = campaignsById.get(campaignId);
    const jobText = groupJobs.map((job) => job.payload.text.trim()).find(Boolean);
    const variantText = campaign?.variants.map((variant) => variant.text.trim()).find(Boolean);
    const caption = jobText || variantText || campaign?.name.trim() || t("Untitled post");
    let thumbnailUrl = firstSafeImageUrl(campaign?.variants[0]?.media);
    if (!thumbnailUrl) {
      for (const job of groupJobs) {
        thumbnailUrl = firstSafeImageUrl(job.payload.media);
        if (thumbnailUrl) break;
      }
    }
    const platforms = [
      ...new Set(
        groupJobs
          .map((job) => accountsById.get(job.accountId)?.platform)
          .filter((platform): platform is SocialPlatform => platform !== undefined),
      ),
    ];
    posts.push({
      key,
      campaignId,
      scheduledAt: first.scheduledAt,
      caption,
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
      platforms,
      state: groupState(groupJobs),
    });
  }
  return posts.sort((a, b) => a.scheduledAt - b.scheduledAt);
}

/** Local start of today (00:00:00.000) so overdue or failed-today posts still show in Next posts. */
export function startOfLocalDay(now = Date.now()): number {
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** Plain action verb for an account needing attention (never generic "Reconnect" unless signing in). */
export function accountAttentionActionLabel(account: SocialAccount, health: AccountHealth): string {
  if (health.status === "error" || !account.connected) return t("Sign in");
  if (account.paused) return t("Resume");
  return t("Open");
}

export function parseOverviewTarget(target: unknown): SocialOverviewTarget {
  if (!target || typeof target !== "object") return {};
  const record = target as Record<string, unknown>;
  return {
    ...(record.view === "activity" ? { view: "activity" as const } : {}),
    ...(typeof record.jobId === "string" && record.jobId ? { jobId: record.jobId } : {}),
  };
}

const ACTION_LABELS: Record<string, () => string> = {
  "replies.send": () => t("Sent a reply"),
  "messages.send": () => t("Sent a message"),
  "comments.send": () => t("Posted a comment"),
  "campaigns.create": () => t("Post created"),
  "campaigns.schedule": () => t("Scheduled a post"),
  "email.send": () => t("Sent an email"),
  "sequences.start": () => t("Started a message series"),
  "lists.addMembers": () => t("Added people to a list"),
  "lists.removeMembers": () => t("Removed people from a list"),
  "people.update": () => t("Updated a person"),
  "audience.collect": () => t("Collected people"),
  "ai.stop": () => t("Stopped AI"),
};

/** Plain title for an activity row; falls back to the Host's summary for other operations. */
export function activityTitle(item: AiAction): string {
  const label = ACTION_LABELS[item.action]?.();
  if (label) return label;
  return activitySummary(item);
}

/** Keep descriptive summaries, but never substitute an internal operation or record ID. */
export function activitySummary(item: AiAction): string {
  const summary = item.summary.trim();
  return !summary ||
    summary === item.id ||
    summary.startsWith(item.action) ||
    /^[\w-]+(?:\.[\w-]+)+(\s|$)/.test(summary)
    ? (ACTION_LABELS[item.action]?.() ?? t("Action"))
    : summary;
}
