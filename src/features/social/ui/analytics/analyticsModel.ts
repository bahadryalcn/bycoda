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
import { isPastAttempt } from "../content/calendarModel";
import { campaignState, latestPublishJobs } from "../content/ContentList";
import {
  contentStateLabel,
  publishedReceiptLabel,
  sentCount,
  type ContentState,
} from "../content/ContentStatus";
import { buildPublishedEntries } from "../content/publishedEntries";
import type { SocialPostsTarget } from "../shell/screens";

export type AnalyticsRange = "7d" | "30d" | "90d";

export const ANALYTICS_RANGE_DAYS: Record<AnalyticsRange, number> = {
  "7d": 7,
  "30d": 30,
  "90d": 90,
};

const DAY_MS = 24 * 60 * 60 * 1000;
const SNIPPET_MAX_GRAPHEMES = 90;

export function parseAnalyticsTarget(
  target: unknown,
): Pick<SocialPostsTarget, "accountId" | "range"> {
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

export type PostEngagementMetrics = {
  views?: number;
  reach?: number;
  impressions?: number;
  likes?: number;
  comments?: number;
  shares?: number;
};

export type AccountPlatformMetrics = {
  accountId: string;
  accountName: string;
  platform: SocialPlatform;
  views?: number;
  reach?: number;
  impressions?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  followers?: number;
  byPostId: Record<string, PostEngagementMetrics>;
};

export type PlatformMetricsFailure = {
  accountId: string;
  accountName: string;
  platform: SocialPlatform;
  error: string;
};

export type PlatformMetricsEntryInput = {
  account: Pick<SocialAccount, "id" | "name" | "platform">;
  payload?: unknown;
  error?: string;
};

export type NormalizedPlatformMetrics = {
  accounts: AccountPlatformMetrics[];
  failures: PlatformMetricsFailure[];
  totals: {
    views?: number;
    reach?: number;
    impressions?: number;
    viewsOrReach?: number;
    likes?: number;
    comments?: number;
    shares?: number;
    followers?: number;
  };
  byPostId: Record<string, PostEngagementMetrics>;
  hasAnyMetric: boolean;
};

export type AnalyticsRpcRequest = {
  action: "instagram.insights" | "facebook.insights.read" | "tiktok.analytics.read" | "x.insights";
  input: Record<string, unknown>;
};

const RESERVED_PAYLOAD_KEYS = new Set([
  "source",
  "metrics",
  "posts",
  "daily",
  "profile",
  "coverage",
  "unavailable",
  "byPostId",
  "postMetrics",
  "next",
  "period",
]);

const ACCOUNT_METRIC_KEYS = new Set([
  "views",
  "view_count",
  "video_views",
  "postViews",
  "page_media_view",
  "reach",
  "page_total_media_view_unique",
  "impressions",
  "page_impressions",
  "likes",
  "like_count",
  "page_post_engagements",
  "comments",
  "comment_count",
  "replies",
  "shares",
  "share_count",
  "retweets",
  "quote_tweets",
  "followers",
  "follower_count",
  "followers_count",
  "totalFollowers",
  "page_fans",
  "page_follows",
  "accounts_engaged",
  "total_interactions",
  "saves",
  "profile_links_taps",
  "follows_and_unfollows",
]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Parses finite non-negative numbers and compact formatted counts (e.g. "1.2K", "3,400"). */
function parseMetricCount(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? value : undefined;
  }
  if (typeof value !== "string") return undefined;
  const cleaned = value.trim().replace(/[,\s]/g, "");
  const match = /^(\d+(?:\.\d+)?)([KMB])?$/i.exec(cleaned);
  if (!match) return undefined;
  const base = Number(match[1]);
  if (!Number.isFinite(base) || base < 0) return undefined;
  const suffix = match[2]?.toUpperCase();
  const multiplier =
    suffix === "B" ? 1_000_000_000 : suffix === "M" ? 1_000_000 : suffix === "K" ? 1_000 : 1;
  const result = Math.round(base * multiplier);
  return Number.isFinite(result) ? result : undefined;
}

function addOptional(left: number | undefined, right: number | undefined): number | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  return left + right;
}

function mergePostMetrics(
  base: PostEngagementMetrics | undefined,
  incoming: PostEngagementMetrics,
  mode: "replace" | "sum" = "replace",
): PostEngagementMetrics {
  if (!base) return { ...incoming };
  if (mode === "sum") {
    return {
      ...(addOptional(base.views, incoming.views) !== undefined
        ? { views: addOptional(base.views, incoming.views) }
        : {}),
      ...(addOptional(base.reach, incoming.reach) !== undefined
        ? { reach: addOptional(base.reach, incoming.reach) }
        : {}),
      ...(addOptional(base.impressions, incoming.impressions) !== undefined
        ? { impressions: addOptional(base.impressions, incoming.impressions) }
        : {}),
      ...(addOptional(base.likes, incoming.likes) !== undefined
        ? { likes: addOptional(base.likes, incoming.likes) }
        : {}),
      ...(addOptional(base.comments, incoming.comments) !== undefined
        ? { comments: addOptional(base.comments, incoming.comments) }
        : {}),
      ...(addOptional(base.shares, incoming.shares) !== undefined
        ? { shares: addOptional(base.shares, incoming.shares) }
        : {}),
    };
  }
  return {
    views: incoming.views ?? base.views,
    reach: incoming.reach ?? base.reach,
    impressions: incoming.impressions ?? base.impressions,
    likes: incoming.likes ?? base.likes,
    comments: incoming.comments ?? base.comments,
    shares: incoming.shares ?? base.shares,
  };
}

function hasPostMetric(metrics: PostEngagementMetrics): boolean {
  return (
    metrics.views !== undefined ||
    metrics.reach !== undefined ||
    metrics.impressions !== undefined ||
    metrics.likes !== undefined ||
    metrics.comments !== undefined ||
    metrics.shares !== undefined
  );
}

function extractFlatPostMetrics(
  record: Record<string, unknown>,
): PostEngagementMetrics | undefined {
  const views = parseMetricCount(
    record.views ?? record.view_count ?? record.video_views ?? record.postViews,
  );
  const reach = parseMetricCount(record.reach);
  const impressions = parseMetricCount(record.impressions);
  const likes = parseMetricCount(record.likes ?? record.like_count);
  const comments = parseMetricCount(record.comments ?? record.comment_count ?? record.replies);
  const retweets = parseMetricCount(record.retweets);
  const quoteTweets = parseMetricCount(record.quote_tweets);
  const shares =
    parseMetricCount(record.shares ?? record.share_count) ?? addOptional(retweets, quoteTweets);
  const metrics: PostEngagementMetrics = {
    ...(views !== undefined ? { views } : {}),
    ...(reach !== undefined ? { reach } : {}),
    ...(impressions !== undefined ? { impressions } : {}),
    ...(likes !== undefined ? { likes } : {}),
    ...(comments !== undefined ? { comments } : {}),
    ...(shares !== undefined ? { shares } : {}),
  };
  return hasPostMetric(metrics) ? metrics : undefined;
}

function extractPostMetrics(value: unknown): PostEngagementMetrics | undefined {
  const record = asRecord(value);
  if (!record) return undefined;

  let merged = extractFlatPostMetrics(record);

  const nestedMetrics = asRecord(record.metrics);
  if (nestedMetrics) {
    const nested = extractFlatPostMetrics(nestedMetrics);
    if (nested) merged = mergePostMetrics(merged, nested, "replace");
  }

  if (Array.isArray(record.buckets)) {
    let bucketTotals: PostEngagementMetrics | undefined;
    for (const entry of record.buckets) {
      const bucket = asRecord(entry);
      const bucketMetrics = asRecord(bucket?.metrics);
      const parsed = bucketMetrics ? extractFlatPostMetrics(bucketMetrics) : undefined;
      if (parsed) bucketTotals = mergePostMetrics(bucketTotals, parsed, "sum");
    }
    if (bucketTotals) merged = mergePostMetrics(merged, bucketTotals, "replace");
  }

  return merged && hasPostMetric(merged) ? merged : undefined;
}

function extractSeriesValue(entry: unknown, takeLatest: boolean): number | undefined {
  const direct = parseMetricCount(entry);
  if (direct !== undefined) return direct;
  const record = asRecord(entry);
  if (!record) return undefined;
  const explicit = parseMetricCount(record.value ?? record.displayValue);
  if (explicit !== undefined) return explicit;
  const list = Array.isArray(record.points)
    ? record.points
    : Array.isArray(record.values)
      ? record.values
      : undefined;
  if (!list || list.length === 0) return undefined;
  const numbers: number[] = [];
  for (const item of list) {
    const point = asRecord(item);
    const amount = parseMetricCount(point ? point.value : item);
    if (amount !== undefined) numbers.push(amount);
  }
  if (numbers.length === 0) return undefined;
  return takeLatest ? numbers[numbers.length - 1] : numbers.reduce((sum, item) => sum + item, 0);
}

function assignAccountMetric(
  target: AccountPlatformMetrics,
  key: string,
  value: number | undefined,
): void {
  if (value === undefined) return;
  switch (key) {
    case "views":
    case "view_count":
    case "video_views":
    case "postViews":
    case "page_media_view":
      target.views ??= value;
      break;
    case "reach":
    case "page_total_media_view_unique":
      target.reach ??= value;
      break;
    case "impressions":
    case "page_impressions":
      target.impressions ??= value;
      break;
    case "likes":
    case "like_count":
    case "page_post_engagements":
      target.likes ??= value;
      break;
    case "comments":
    case "comment_count":
    case "replies":
      target.comments ??= value;
      break;
    case "shares":
    case "share_count":
    case "retweets":
      target.shares ??= value;
      break;
    case "followers":
    case "follower_count":
    case "followers_count":
    case "totalFollowers":
    case "page_fans":
    case "page_follows":
      target.followers ??= value;
      break;
  }
}

function ingestPostMap(
  source: Record<string, unknown>,
  target: Record<string, PostEngagementMetrics>,
  skipReserved: boolean,
): void {
  for (const [postId, raw] of Object.entries(source)) {
    if (!postId) continue;
    if (skipReserved && (RESERVED_PAYLOAD_KEYS.has(postId) || ACCOUNT_METRIC_KEYS.has(postId))) {
      continue;
    }
    const parsed = extractPostMetrics(raw);
    if (parsed) {
      target[postId] = mergePostMetrics(target[postId], parsed, "replace");
    }
  }
}

function normalizeSingleAccountPayload(
  account: Pick<SocialAccount, "id" | "name" | "platform">,
  payload: unknown,
): AccountPlatformMetrics {
  const result: AccountPlatformMetrics = {
    accountId: account.id,
    accountName: account.name,
    platform: account.platform,
    byPostId: {},
  };
  const record = asRecord(payload);
  if (!record) return result;

  // 1. Direct top-level scalar counts.
  assignAccountMetric(
    result,
    "views",
    parseMetricCount(record.views ?? record.video_views ?? record.postViews),
  );
  assignAccountMetric(result, "reach", parseMetricCount(record.reach));
  assignAccountMetric(result, "impressions", parseMetricCount(record.impressions));
  assignAccountMetric(result, "likes", parseMetricCount(record.likes ?? record.like_count));
  assignAccountMetric(
    result,
    "comments",
    parseMetricCount(record.comments ?? record.comment_count ?? record.replies),
  );
  assignAccountMetric(
    result,
    "shares",
    parseMetricCount(record.shares ?? record.share_count ?? record.retweets),
  );
  assignAccountMetric(
    result,
    "followers",
    parseMetricCount(
      record.followers ?? record.follower_count ?? record.followers_count ?? record.totalFollowers,
    ),
  );

  // 2. Profile sub-object (X insights / TikTok profile payloads).
  const profile = asRecord(record.profile);
  if (profile) {
    assignAccountMetric(
      result,
      "followers",
      parseMetricCount(profile.followers ?? profile.followers_count ?? profile.follower_count),
    );
    assignAccountMetric(result, "likes", parseMetricCount(profile.likes ?? profile.likes_count));
  }

  // 3. Daily bucket array (X insights daily rollups).
  if (Array.isArray(record.daily)) {
    let dailyTotals: PostEngagementMetrics | undefined;
    for (const entry of record.daily) {
      const bucket = asRecord(entry);
      const metrics = asRecord(bucket?.metrics) ?? bucket;
      const parsed = metrics ? extractFlatPostMetrics(metrics) : undefined;
      if (parsed) dailyTotals = mergePostMetrics(dailyTotals, parsed, "sum");
    }
    if (dailyTotals) {
      assignAccountMetric(result, "views", dailyTotals.views);
      assignAccountMetric(result, "reach", dailyTotals.reach);
      assignAccountMetric(result, "impressions", dailyTotals.impressions);
      assignAccountMetric(result, "likes", dailyTotals.likes);
      assignAccountMetric(result, "comments", dailyTotals.comments);
      assignAccountMetric(result, "shares", dailyTotals.shares);
    }
  }

  // 4. `metrics` field: Facebook/TikTok Studio array OR Instagram named-metrics map OR per-post map.
  if (Array.isArray(record.metrics)) {
    for (const entry of record.metrics) {
      const row = asRecord(entry);
      if (!row) continue;
      const key =
        typeof row.name === "string" ? row.name : typeof row.key === "string" ? row.key : undefined;
      if (!key) continue;
      const isFollowerMetric =
        key === "followers" ||
        key === "follower_count" ||
        key === "followers_count" ||
        key === "totalFollowers" ||
        key === "page_fans" ||
        key === "page_follows";
      assignAccountMetric(result, key, extractSeriesValue(row, isFollowerMetric));
    }
  } else {
    const metricsRecord = asRecord(record.metrics);
    if (metricsRecord) {
      for (const [key, val] of Object.entries(metricsRecord)) {
        if (ACCOUNT_METRIC_KEYS.has(key)) {
          const isFollowerMetric =
            key === "followers" ||
            key === "follower_count" ||
            key === "followers_count" ||
            key === "totalFollowers" ||
            key === "page_fans" ||
            key === "page_follows";
          assignAccountMetric(result, key, extractSeriesValue(val, isFollowerMetric));
        } else {
          const postMetrics = extractPostMetrics(val);
          if (postMetrics) {
            result.byPostId[key] = mergePostMetrics(result.byPostId[key], postMetrics, "replace");
          }
        }
      }
    }
  }

  // 5. Per-post collections (`posts`, `byPostId`, `postMetrics`, or flat post-ID map).
  if (Array.isArray(record.posts)) {
    for (const item of record.posts) {
      const row = asRecord(item);
      if (!row) continue;
      const postId =
        typeof row.id === "string"
          ? row.id
          : typeof row.postId === "string"
            ? row.postId
            : typeof row.platformId === "string"
              ? row.platformId
              : typeof row.mediaId === "string"
                ? row.mediaId
                : typeof row.item_id === "string"
                  ? row.item_id
                  : undefined;
      if (!postId) continue;
      const parsed = extractPostMetrics(row);
      if (parsed) {
        result.byPostId[postId] = mergePostMetrics(result.byPostId[postId], parsed, "replace");
      }
    }
  } else {
    const postsMap = asRecord(record.posts);
    if (postsMap) ingestPostMap(postsMap, result.byPostId, false);
  }

  const explicitByPostId = asRecord(record.byPostId) ?? asRecord(record.postMetrics);
  if (explicitByPostId) ingestPostMap(explicitByPostId, result.byPostId, false);

  ingestPostMap(record, result.byPostId, true);

  // 6. Roll up missing account-level engagement totals from per-post metrics.
  const postValues = Object.values(result.byPostId);
  if (postValues.length > 0) {
    let rollup: PostEngagementMetrics | undefined;
    for (const post of postValues) {
      rollup = mergePostMetrics(rollup, post, "sum");
    }
    if (rollup) {
      assignAccountMetric(result, "views", rollup.views);
      assignAccountMetric(result, "reach", rollup.reach);
      assignAccountMetric(result, "impressions", rollup.impressions);
      assignAccountMetric(result, "likes", rollup.likes);
      assignAccountMetric(result, "comments", rollup.comments);
      assignAccountMetric(result, "shares", rollup.shares);
    }
  }

  return result;
}

/**
 * Normalizes and aggregates heterogeneous live platform analytics payloads across accounts.
 * Gracefully preserves partial failures without throwing.
 */
export function normalizePlatformMetrics(
  entries: readonly PlatformMetricsEntryInput[],
): NormalizedPlatformMetrics {
  const accounts: AccountPlatformMetrics[] = [];
  const failures: PlatformMetricsFailure[] = [];
  const byPostId: Record<string, PostEngagementMetrics> = {};
  const totals: NormalizedPlatformMetrics["totals"] = {};

  for (const entry of entries) {
    if (entry.error) {
      failures.push({
        accountId: entry.account.id,
        accountName: entry.account.name,
        platform: entry.account.platform,
        error: entry.error,
      });
      continue;
    }

    const normalized = normalizeSingleAccountPayload(entry.account, entry.payload);
    accounts.push(normalized);

    totals.views = addOptional(totals.views, normalized.views);
    totals.reach = addOptional(totals.reach, normalized.reach);
    totals.impressions = addOptional(totals.impressions, normalized.impressions);
    const primaryExposure = normalized.views ?? normalized.reach ?? normalized.impressions;
    totals.viewsOrReach = addOptional(totals.viewsOrReach, primaryExposure);
    totals.likes = addOptional(totals.likes, normalized.likes);
    totals.comments = addOptional(totals.comments, normalized.comments);
    totals.shares = addOptional(totals.shares, normalized.shares);
    totals.followers = addOptional(totals.followers, normalized.followers);

    for (const [postId, metrics] of Object.entries(normalized.byPostId)) {
      byPostId[postId] = mergePostMetrics(byPostId[postId], metrics, "replace");
    }
  }

  const hasAnyMetric =
    totals.viewsOrReach !== undefined ||
    totals.likes !== undefined ||
    totals.comments !== undefined ||
    totals.shares !== undefined ||
    totals.followers !== undefined ||
    Object.keys(byPostId).length > 0;

  return {
    accounts,
    failures,
    totals,
    byPostId,
    hasAnyMetric,
  };
}

/** Returns the live analytics RPC action + payload for an account, or undefined if unsupported. */
export function analyticsRequestForAccount(
  account: SocialAccount,
  range: AnalyticsRange,
  now: number,
): AnalyticsRpcRequest | undefined {
  if (!account.connected) return undefined;
  if (account.platform === "instagram" && account.connection !== "browser") {
    const until = Math.max(2, Math.floor(now / 1000));
    const since = Math.max(1, until - ANALYTICS_RANGE_DAYS[range] * 24 * 60 * 60);
    return {
      action: "instagram.insights",
      input: { accountId: account.id, since, until },
    };
  }
  if (
    account.platform === "facebook" &&
    account.accountType === "page" &&
    account.connection !== "browser"
  ) {
    return {
      action: "facebook.insights.read",
      input: { accountId: account.id },
    };
  }
  if (account.platform === "tiktok") {
    return {
      action: "tiktok.analytics.read",
      input: { accountId: account.id },
    };
  }
  if (
    account.platform === "x" &&
    (account.connection === "oauth" || account.connection === undefined) &&
    Boolean(account.xApiProduct)
  ) {
    return {
      action: "x.insights",
      input: { accountId: account.id },
    };
  }
  return undefined;
}

/** Connected accounts in scope whose capabilities include an available `analytics` operation. */
export function eligibleAnalyticsAccounts(
  accounts: readonly SocialAccount[],
  capabilities: SocialSnapshot["capabilities"] | undefined,
  accountId: string,
  range: AnalyticsRange,
  now: number,
): SocialAccount[] {
  if (!capabilities) return [];
  const scoped = accountId ? accounts.filter((account) => account.id === accountId) : accounts;
  return scoped.filter((account) => {
    const caps = capabilities[account.id];
    const hasAnalyticsCap = caps?.some(
      (capability) => capability.operation === "analytics" && capability.status === "available",
    );
    return Boolean(hasAnalyticsCap && analyticsRequestForAccount(account, range, now));
  });
}

/** Formats compact per-post engagement metrics for the Posts table cell. */
export function formatPostMetricsSummary(
  metrics: PostEngagementMetrics,
  formatCompact: (value: number) => string,
): string {
  const parts: string[] = [];
  if (metrics.views !== undefined) {
    parts.push(t("{p0} views", { p0: formatCompact(metrics.views) }));
  } else if (metrics.reach !== undefined) {
    parts.push(t("{p0} reach", { p0: formatCompact(metrics.reach) }));
  } else if (metrics.impressions !== undefined) {
    parts.push(t("{p0} impressions", { p0: formatCompact(metrics.impressions) }));
  }
  if (metrics.likes !== undefined) {
    parts.push(t("{p0} likes", { p0: formatCompact(metrics.likes) }));
  }
  if (metrics.comments !== undefined && parts.length < 3) {
    parts.push(t("{p0} comments", { p0: formatCompact(metrics.comments) }));
  }
  if (metrics.shares !== undefined && parts.length < 2) {
    parts.push(t("{p0} shares", { p0: formatCompact(metrics.shares) }));
  }
  return parts.join(", ");
}

function isHttpUrl(value: string | undefined): value is string {
  return typeof value === "string" && /^https?:\/\//i.test(value.trim());
}

/** Combined engagement count (likes + comments + shares), or undefined when none are reported. */
export function totalEngagements(totals: NormalizedPlatformMetrics["totals"]): number | undefined {
  return addOptional(addOptional(totals.likes, totals.comments), totals.shares);
}

export type AnalyticsPostRow = {
  id: string;
  name: string;
  snippet: string;
  platforms: SocialPlatform[];
  state: ContentState;
  stateLabel: string;
  published: boolean;
  targets: number;
  metrics?: PostEngagementMetrics;
  metricsScore: number | null;
  receiptUrl?: string;
  deliveryStatus?: NonNullable<SocialJob["delivery"]>["status"];
  failedAccounts: { id: string; name: string }[];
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
  byPostId?: Readonly<Record<string, PostEngagementMetrics>>;
  /** True when more campaign or job pages exist on the Host. */
  incomplete?: boolean;
}): AnalyticsPostRow[] {
  const {
    campaigns,
    jobs,
    campaignStates,
    accounts,
    accountId,
    range,
    now,
    byPostId,
    incomplete = false,
  } = input;
  const { currentStart, currentEnd } = rangeBounds(range, now);
  const accountsById = new Map(accounts.map((account) => [account.id, account]));
  const scopedJobs = accountId
    ? jobs.filter((job) => job.kind === "publish" && job.accountId === accountId)
    : jobs.filter((job) => job.kind === "publish");
  const latestJobs = latestPublishJobs(scopedJobs);
  const publishedEntries = buildPublishedEntries(
    {
      accounts: [...accounts],
      campaigns: campaigns.map((campaign) => ({
        ...campaign,
        variants: campaign.variants.map((variant) => ({
          ...variant,
          media: variant.media ?? [],
        })),
      })),
      jobs: [...jobs],
      campaignStates,
    } as SocialSnapshot,
    accountsById,
    accountId || undefined,
  );
  const publishedByCampaign = new Map(publishedEntries.map((entry) => [entry.campaignId, entry]));

  const platformIdsByCampaign = new Map<string, Set<string>>();
  const jobsByCampaign = new Map<string, SocialJob[]>();
  const jobsByAccount = new Map<string, SocialJob[]>();
  for (const job of scopedJobs) {
    if (!job.campaignId) continue;
    const list = jobsByCampaign.get(job.campaignId);
    if (list) list.push(job);
    else jobsByCampaign.set(job.campaignId, [job]);
    if (!job.followUp) {
      const byAcct = jobsByAccount.get(job.accountId);
      if (byAcct) byAcct.push(job);
      else jobsByAccount.set(job.accountId, [job]);
    }
    if (!job.platformId) continue;
    let ids = platformIdsByCampaign.get(job.campaignId);
    if (!ids) {
      ids = new Set();
      platformIdsByCampaign.set(job.campaignId, ids);
    }
    ids.add(job.platformId);
  }
  const latestByAccount = new Map(
    [...jobsByAccount].map(([id, rows]) => [id, latestPublishJobs(rows)]),
  );

  const rows: AnalyticsPostRow[] = [];
  const seenCampaignIds = new Set<string>();
  for (const campaign of campaigns) {
    seenCampaignIds.add(campaign.id);
    const matchingVariants = accountId
      ? campaign.variants.filter((variant) => variant.accountId === accountId)
      : campaign.variants;
    const latest = latestJobs.get(campaign.id);
    if (accountId && matchingVariants.length === 0 && !latest) continue;

    const entry = publishedByCampaign.get(campaign.id);
    const variantTimes = matchingVariants
      .map((variant) => variant.scheduledAt)
      .filter((value) => Number.isFinite(value) && value > 0);
    const date = latest
      ? publishJobTime(latest)
      : entry?.publishedAt
        ? entry.publishedAt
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

    let metrics: PostEngagementMetrics | undefined;
    if (byPostId) {
      const ids = platformIdsByCampaign.get(campaign.id);
      if (ids) {
        for (const platformId of ids) {
          const matched = byPostId[platformId];
          if (matched) metrics = mergePostMetrics(metrics, matched, "sum");
        }
      }
    }
    const metricsScore = metrics
      ? (metrics.views ??
        metrics.reach ??
        metrics.impressions ??
        metrics.likes ??
        metrics.comments ??
        metrics.shares ??
        0)
      : null;

    const campaignJobs = jobsByCampaign.get(campaign.id) ?? [];
    const receiptUrl =
      entry?.receiptUrl ??
      campaignJobs
        .filter((job) => job.status === "succeeded" && !job.followUp)
        .map((job) => job.url)
        .find(isHttpUrl);
    const deliveryStatus = campaignJobs.find((job) => job.delivery)?.delivery?.status;

    const hostState = campaignStates?.[campaign.id];
    const targetIds = [
      ...new Set([
        ...matchingVariants.map((variant) => variant.accountId),
        ...campaignJobs.filter((job) => !job.followUp).map((job) => job.accountId),
      ]),
    ];
    const targetOutcomes = targetIds.map((targetId) => {
      const job = latestByAccount.get(targetId)?.get(campaign.id);
      const currentJob = job && !isPastAttempt(campaign, job) ? job : undefined;
      const targetState: ContentState = currentJob
        ? currentJob.status
        : incomplete && hostState !== "succeeded" && hostState !== "failed"
          ? "unknown"
          : campaignState(
              campaign,
              latestByAccount.get(targetId),
              accountId ? undefined : hostState,
            );
      return { accountId: targetId, state: targetState, job: currentJob };
    });
    const currentJobs = targetOutcomes
      .map((item) => item.job)
      .filter((job): job is SocialJob => Boolean(job));
    const sent = targetOutcomes.filter((item) => item.state === "succeeded").length;
    const isPartial = Boolean(sentCount(sent, targetOutcomes.length));
    const failedAccounts = targetOutcomes
      .filter((item) => item.state === "failed")
      .map((item) => ({
        id: item.accountId,
        name: accountsById.get(item.accountId)?.name ?? item.accountId,
      }));

    const state: ContentState = isPartial
      ? "partial"
      : targetOutcomes.length === 1
        ? targetOutcomes[0].state
        : incomplete &&
            currentJobs.length === 0 &&
            hostState !== "succeeded" &&
            hostState !== "failed"
          ? "unknown"
          : campaignState(campaign, latestJobs, accountId ? undefined : hostState);
    const stateLabel = publishedReceiptLabel(state, currentJobs, targetOutcomes.length);
    const hasSucceededInRange = Boolean(
      entry &&
      entry.jobs.some((job) => {
        const at = publishJobTime(job);
        return at >= currentStart && at < currentEnd;
      }),
    );
    const published = state === "succeeded" || state === "partial" || hasSucceededInRange;
    rows.push({
      id: campaign.id,
      name,
      snippet: snippet && snippet !== name ? snippet : "",
      platforms,
      state,
      stateLabel,
      published,
      targets: matchingVariants.length || (latest ? 1 : 0),
      metrics,
      metricsScore,
      receiptUrl,
      deliveryStatus,
      failedAccounts,
      date,
    });
  }

  // Include job-only receipts whose campaign is not on any loaded campaign page.
  for (const entry of publishedEntries) {
    if (seenCampaignIds.has(entry.campaignId)) continue;
    if (entry.publishedAt > 0 && entry.publishedAt < currentStart) continue;
    const text = entry.jobs[0]?.payload.text.trim() ?? "";
    const name = truncateGraphemes(text, 48) || t("Published post");
    const snippet = text ? truncateGraphemes(text, SNIPPET_MAX_GRAPHEMES) : "";
    let metrics: PostEngagementMetrics | undefined;
    if (byPostId) {
      for (const job of entry.jobs) {
        if (!job.platformId) continue;
        const matched = byPostId[job.platformId];
        if (matched) metrics = mergePostMetrics(metrics, matched, "sum");
      }
    }
    const metricsScore = metrics
      ? (metrics.views ??
        metrics.reach ??
        metrics.impressions ??
        metrics.likes ??
        metrics.comments ??
        metrics.shares ??
        0)
      : null;
    const receiptUrl = entry.receiptUrl ?? entry.jobs.map((job) => job.url).find(isHttpUrl);
    const deliveryStatus = entry.jobs.find((job) => job.delivery)?.delivery?.status;
    const state: ContentState =
      entry.outcome === contentStateLabel("succeeded") ? "succeeded" : "partial";
    rows.push({
      id: entry.campaignId,
      name,
      snippet: snippet && snippet !== name ? snippet : "",
      platforms: entry.platforms,
      state,
      stateLabel: entry.outcome,
      published: true,
      targets: entry.jobs.length || 1,
      metrics,
      metricsScore,
      receiptUrl,
      deliveryStatus,
      failedAccounts: [],
      date: entry.publishedAt,
    });
  }

  // Also include standalone publish jobs with no campaignId.
  for (const job of scopedJobs) {
    if (job.campaignId || job.followUp) continue;
    if (job.status !== "succeeded" && job.status !== "failed") continue;
    const date = publishJobTime(job);
    if (date < currentStart) continue;
    const text = job.payload.text.trim();
    const name = truncateGraphemes(text, 48) || t("Published post");
    const snippet = text ? truncateGraphemes(text, SNIPPET_MAX_GRAPHEMES) : "";
    const platform = accountsById.get(job.accountId)?.platform;
    const metrics = job.platformId && byPostId ? byPostId[job.platformId] : undefined;
    const metricsScore = metrics
      ? (metrics.views ??
        metrics.reach ??
        metrics.impressions ??
        metrics.likes ??
        metrics.comments ??
        metrics.shares ??
        0)
      : null;
    rows.push({
      id: job.id,
      name,
      snippet: snippet && snippet !== name ? snippet : "",
      platforms: platform ? [platform] : [],
      state: job.status,
      stateLabel: contentStateLabel(job.status),
      published: job.status === "succeeded",
      targets: 1,
      metrics,
      metricsScore,
      receiptUrl: job.status === "succeeded" && isHttpUrl(job.url) ? job.url : undefined,
      deliveryStatus: job.delivery?.status,
      failedAccounts:
        job.status === "failed"
          ? [{ id: job.accountId, name: accountsById.get(job.accountId)?.name ?? job.accountId }]
          : [],
      date,
    });
  }

  return rows.sort((left, right) => right.date - left.date);
}
