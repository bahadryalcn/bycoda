/**
 * Pure analytics calculations for the Social Analytics screen: KPI rollups, daily publishing trend,
 * platform breakdown and post delivery rows. React-free so they can be tested directly.
 */
import { formatDate, t } from "../../../../shared/i18n";
import { truncateGraphemes } from "../../../../shared/lib/text/truncate";
import type { BarChartDatum, LineChartDatum } from "../../../../shared/ui/Charts";
import type {
  SocialAccount,
  SocialCampaign,
  SocialJob,
  SocialPlatform,
  SocialSnapshot,
} from "../../model/social";
import { channelName } from "../common/PlatformIcon";
import { campaignState, latestPublishJobs } from "../content/ContentList";
import { contentStateLabel, type ContentState } from "../content/ContentStatus";
import type { SocialAnalyticsTarget } from "../shell/screens";

export type AnalyticsRange = "7d" | "30d" | "90d";

export const ANALYTICS_RANGE_DAYS: Record<AnalyticsRange, number> = {
  "7d": 7,
  "30d": 30,
  "90d": 90,
};

const DAY_MS = 24 * 60 * 60 * 1000;
const SNIPPET_MAX_GRAPHEMES = 90;

export function parseAnalyticsTarget(target: unknown): SocialAnalyticsTarget {
  if (!target || typeof target !== "object") return {};
  const record = target as Record<string, unknown>;
  const accountId = typeof record.accountId === "string" ? record.accountId : undefined;
  const range =
    record.range === "7d" || record.range === "30d" || record.range === "90d"
      ? record.range
      : undefined;
  return { accountId, range };
}

export function rangeLabel(range: AnalyticsRange): string {
  switch (range) {
    case "7d":
      return t("Last 7 days");
    case "30d":
      return t("Last 30 days");
    case "90d":
      return t("Last 90 days");
  }
}

/** Start of the local calendar day containing `timestamp`. */
function startOfLocalDay(timestamp: number): number {
  const date = new Date(timestamp);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** Stable YYYY-MM-DD key in local time for a day-start timestamp. */
function localDateKey(dayStart: number): string {
  const date = new Date(dayStart);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Effective timestamp of a publish job for period placement. */
export function publishJobTime(job: SocialJob): number {
  return job.dispatchedAt ?? job.scheduledAt ?? job.createdAt;
}

export function rangeBounds(range: AnalyticsRange, now: number) {
  const days = ANALYTICS_RANGE_DAYS[range];
  const todayStart = startOfLocalDay(now);
  const currentStart = todayStart - (days - 1) * DAY_MS;
  const currentEnd = todayStart + DAY_MS;
  const previousStart = currentStart - days * DAY_MS;
  return { days, todayStart, currentStart, currentEnd, previousStart };
}

export type AnalyticsKpis = {
  published: number;
  previousPublished: number;
  publishedDelta: number;
  scheduled: number;
  failed: number;
  deliveryRate: number | null;
  activeAccounts: number;
  totalAccounts: number;
};

export function computeAnalyticsKpis(input: {
  accounts: readonly SocialAccount[];
  jobs: readonly SocialJob[];
  accountId: string;
  range: AnalyticsRange;
  now: number;
}): AnalyticsKpis {
  const { accounts, jobs, accountId, range, now } = input;
  const { currentStart, currentEnd, previousStart } = rangeBounds(range, now);
  const scopedAccounts = accountId
    ? accounts.filter((account) => account.id === accountId)
    : accounts;
  const activeAccounts = scopedAccounts.filter(
    (account) => account.connected && !account.paused,
  ).length;

  let published = 0;
  let previousPublished = 0;
  let scheduled = 0;
  let failed = 0;

  for (const job of jobs) {
    if (job.kind !== "publish") continue;
    if (accountId && job.accountId !== accountId) continue;
    const at = publishJobTime(job);
    if (job.status === "queued" || job.status === "running") {
      scheduled += 1;
      continue;
    }
    if (job.status === "succeeded") {
      if (at >= currentStart && at < currentEnd) published += 1;
      else if (at >= previousStart && at < currentStart) previousPublished += 1;
    } else if (job.status === "failed") {
      if (at >= currentStart && at < currentEnd) failed += 1;
    }
  }

  const completed = published + failed;
  return {
    published,
    previousPublished,
    publishedDelta: published - previousPublished,
    scheduled,
    failed,
    deliveryRate: completed > 0 ? published / completed : null,
    activeAccounts,
    totalAccounts: scopedAccounts.length,
  };
}

export type AnalyticsTrendResult = {
  data: LineChartDatum[];
  hasFailures: boolean;
};

export function buildTrendData(input: {
  jobs: readonly SocialJob[];
  accountId: string;
  range: AnalyticsRange;
  now: number;
}): AnalyticsTrendResult {
  const { jobs, accountId, range, now } = input;
  const { days, currentStart, currentEnd } = rangeBounds(range, now);
  const buckets = new Map<string, { published: number; failed: number }>();
  const dayStarts: number[] = [];

  for (let offset = 0; offset < days; offset += 1) {
    const start = currentStart + offset * DAY_MS;
    dayStarts.push(start);
    buckets.set(localDateKey(start), { published: 0, failed: 0 });
  }

  let hasFailures = false;
  for (const job of jobs) {
    if (job.kind !== "publish") continue;
    if (accountId && job.accountId !== accountId) continue;
    if (job.status !== "succeeded" && job.status !== "failed") continue;
    const at = publishJobTime(job);
    if (at < currentStart || at >= currentEnd) continue;
    const key = localDateKey(startOfLocalDay(at));
    const bucket = buckets.get(key);
    if (!bucket) continue;
    if (job.status === "succeeded") bucket.published += 1;
    else {
      bucket.failed += 1;
      hasFailures = true;
    }
  }

  const labelStep = range === "7d" ? 1 : range === "30d" ? 5 : 15;
  const data: LineChartDatum[] = dayStarts.map((dayStart, index) => {
    const key = localDateKey(dayStart);
    const bucket = buckets.get(key) ?? { published: 0, failed: 0 };
    const showAxis = index === 0 || index === dayStarts.length - 1 || index % labelStep === 0;
    return {
      key,
      label: formatDate(dayStart, { weekday: "short", month: "short", day: "numeric" }),
      axisLabel: showAxis ? formatDate(dayStart, { month: "short", day: "numeric" }) : undefined,
      values: {
        published: bucket.published,
        ...(hasFailures ? { failed: bucket.failed } : {}),
      },
    };
  });

  return { data, hasFailures };
}

export function buildPlatformBars(input: {
  accounts: readonly SocialAccount[];
  jobs: readonly SocialJob[];
  accountId: string;
  range: AnalyticsRange;
  now: number;
}): BarChartDatum[] {
  const { accounts, jobs, accountId, range, now } = input;
  const { currentStart, currentEnd } = rangeBounds(range, now);
  const accountsById = new Map(accounts.map((account) => [account.id, account]));
  const scopedAccounts = accountId
    ? accounts.filter((account) => account.id === accountId)
    : accounts;

  const counts = new Map<SocialPlatform, { published: number; scheduled: number }>();
  for (const account of scopedAccounts) {
    if (!account.connected) continue;
    if (!counts.has(account.platform)) {
      counts.set(account.platform, { published: 0, scheduled: 0 });
    }
  }

  for (const job of jobs) {
    if (job.kind !== "publish") continue;
    if (accountId && job.accountId !== accountId) continue;
    const account = accountsById.get(job.accountId);
    if (!account) continue;
    const at = publishJobTime(job);
    const entry = counts.get(account.platform) ?? { published: 0, scheduled: 0 };
    if (job.status === "succeeded" && at >= currentStart && at < currentEnd) {
      entry.published += 1;
      counts.set(account.platform, entry);
    } else if (job.status === "queued" || job.status === "running") {
      entry.scheduled += 1;
      counts.set(account.platform, entry);
    }
  }

  return [...counts.entries()]
    .map(([platform, { published, scheduled }]) => {
      const label = channelName(platform);
      return {
        key: platform,
        label,
        axisLabel: label,
        value: published + scheduled,
        values: [published, scheduled],
      };
    })
    .sort((left, right) => right.value - left.value || left.label.localeCompare(right.label));
}

export type AnalyticsPostRow = {
  id: string;
  name: string;
  snippet: string;
  platforms: SocialPlatform[];
  state: ContentState;
  stateLabel: string;
  targets: number;
  date: number;
};

export function buildPostRows(input: {
  campaigns: readonly SocialCampaign[];
  jobs: readonly SocialJob[];
  campaignStates?: SocialSnapshot["campaignStates"];
  accounts: readonly SocialAccount[];
  accountId: string;
  range: AnalyticsRange;
  now: number;
}): AnalyticsPostRow[] {
  const { campaigns, jobs, campaignStates, accounts, accountId, range, now } = input;
  const { currentStart } = rangeBounds(range, now);
  const accountsById = new Map(accounts.map((account) => [account.id, account]));
  const scopedJobs = accountId
    ? jobs.filter((job) => job.kind === "publish" && job.accountId === accountId)
    : jobs.filter((job) => job.kind === "publish");
  const latestJobs = latestPublishJobs(scopedJobs);

  const rows: AnalyticsPostRow[] = [];
  for (const campaign of campaigns) {
    const matchingVariants = accountId
      ? campaign.variants.filter((variant) => variant.accountId === accountId)
      : campaign.variants;
    const latest = latestJobs.get(campaign.id);
    if (accountId && matchingVariants.length === 0 && !latest) continue;

    const variantTimes = matchingVariants
      .map((variant) => variant.scheduledAt)
      .filter((value) => Number.isFinite(value) && value > 0);
    const date = latest
      ? publishJobTime(latest)
      : variantTimes.length > 0
        ? Math.max(...variantTimes)
        : campaign.createdAt;
    if (date < currentStart) continue;

    const firstText =
      matchingVariants.find((variant) => variant.text.trim())?.text.trim() ??
      latest?.payload.text.trim() ??
      "";
    const name = campaign.name.trim() || truncateGraphemes(firstText, 48) || t("Untitled post");
    const snippet = firstText ? truncateGraphemes(firstText, SNIPPET_MAX_GRAPHEMES) : "";

    const platforms: SocialPlatform[] = [];
    for (const variant of matchingVariants) {
      const platform = accountsById.get(variant.accountId)?.platform;
      if (platform && !platforms.includes(platform)) platforms.push(platform);
    }
    if (platforms.length === 0 && latest) {
      const platform = accountsById.get(latest.accountId)?.platform;
      if (platform) platforms.push(platform);
    }

    const state = campaignState(campaign, latestJobs, campaignStates?.[campaign.id]);
    rows.push({
      id: campaign.id,
      name,
      snippet: snippet && snippet !== name ? snippet : "",
      platforms,
      state,
      stateLabel: contentStateLabel(state),
      targets: matchingVariants.length || (latest ? 1 : 0),
      date,
    });
  }

  return rows.sort((left, right) => right.date - left.date);
}
