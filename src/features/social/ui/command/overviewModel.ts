import { t } from "../../../../shared/i18n";
import type {
  Capability,
  SocialAccount,
  SocialCampaign,
  SocialJob,
  SocialMedia,
  SocialPlatform,
} from "../../model/social";
import { accountHealth, type AccountHealth } from "../accounts/accountsModel";
import type { ContentState } from "../content/ContentStatus";

export type OverviewAccountRow = {
  account: SocialAccount;
  health: AccountHealth;
  mode: string;
  needsReconnect: boolean;
};

/** API, Browser, or Token connection mode label for one account row. */
export function overviewAccountModeText(account: SocialAccount): string {
  if (account.connection === "browser") return t("Browser");
  if (account.connection === "token") return t("Token");
  return t("API");
}

function accountSortRank(row: OverviewAccountRow): number {
  if (row.health.status === "error") return 0;
  if (row.health.status === "warn") return 1;
  if (row.account.paused) return 2;
  return 3;
}

/**
 * Computes health for each account and sorts problems first: errors (expired), warnings
 * (disconnected, NEEDS_HUMAN, pending), paused accounts, then healthy connected accounts.
 */
export function sortOverviewAccounts(input: {
  accounts: readonly SocialAccount[];
  capabilities: Readonly<Record<string, readonly Capability[]>>;
  /** Undefined means needs-human state is unknown (e.g. its read failed). */
  needsHumanAccountIds?: ReadonlySet<string>;
  /** True when the needs-human check was skipped (not supported by stub); treats accounts as false. */
  needsHumanUnavailableAsHealthy?: boolean;
  now?: number;
}): OverviewAccountRow[] {
  const {
    accounts,
    capabilities,
    needsHumanAccountIds,
    needsHumanUnavailableAsHealthy = false,
    now = Date.now(),
  } = input;
  const rows: OverviewAccountRow[] = accounts.map((account) => {
    const needsHuman = needsHumanAccountIds
      ? needsHumanAccountIds.has(account.id)
      : needsHumanUnavailableAsHealthy
        ? false
        : undefined;
    const health = accountHealth({
      account,
      capabilities: capabilities[account.id] ?? [],
      needsHuman,
      now,
    });
    const needsReconnect = health.status === "error" || !account.connected || needsHuman === true;
    return {
      account,
      health,
      mode: overviewAccountModeText(account),
      needsReconnect,
    };
  });
  return rows.sort((a, b) => accountSortRank(a) - accountSortRank(b));
}

/** Accounts with a connection error or warning that require owner attention. */
export function unhealthyAccountCount(rows: readonly OverviewAccountRow[]): number {
  return rows.filter((row) => row.health.status !== "ok").length;
}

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
 * Groups upcoming publish jobs by campaignId + scheduledAt so a multi-platform post becomes one
 * scannable Control Room row, ordered soonest first.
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
