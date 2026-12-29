/**
 * Pure calculations over the Host's stored metric samples. A sample holds a post's cumulative
 * counts at one moment, so trends come from differences between samples, never from their sum.
 */
import type { SocialJob } from "../../model/social";
import { POST_METRICS, type MetricSample, type PostMetric } from "../../model/publishingKit";
import {
  publishJobTime,
  type AnalyticsPostRow,
  type PostEngagementMetrics,
} from "./analyticsModel";

/** A first sample this close to publishing counts as that day's gain; a later one is a baseline. */
export const FIRST_SAMPLE_WINDOW_MS = 48 * 60 * 60 * 1000;

/** Local calendar days of the range, oldest first, each as its start time. */
export function rangeDays(start: number, days: number): number[] {
  const first = new Date(start);
  return Array.from({ length: days }, (_, offset) =>
    new Date(first.getFullYear(), first.getMonth(), first.getDate() + offset).getTime(),
  );
}

function localDay(timestamp: number): number {
  const date = new Date(timestamp);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function availableMetrics(samples: readonly MetricSample[]): PostMetric[] {
  return POST_METRICS.filter((metric) => samples.some((sample) => sample[metric] !== undefined));
}

/**
 * Gain of one metric per local day, summed over posts. A post's gain lands on the day of the later
 * sample; a decrease counts as 0. `publishedAt` maps job id to publish time.
 */
export function dailyGains(input: {
  samples: readonly MetricSample[];
  metric: PostMetric;
  publishedAt: ReadonlyMap<string, number>;
  days: readonly number[];
}): number[] {
  const { samples, metric, publishedAt, days } = input;
  const gains = new Map(days.map((day) => [day, 0]));
  const previous = new Map<string, number>();
  for (const sample of [...samples].sort((left, right) => left.at - right.at)) {
    const value = sample[metric];
    if (value === undefined) continue;
    const before = previous.get(sample.jobId);
    previous.set(sample.jobId, value);
    let gain = 0;
    if (before !== undefined) {
      gain = Math.max(0, value - before);
    } else {
      const published = publishedAt.get(sample.jobId);
      if (published !== undefined && sample.at - published <= FIRST_SAMPLE_WINDOW_MS) gain = value;
    }
    const day = localDay(sample.at);
    const total = gains.get(day);
    if (total !== undefined) gains.set(day, total + gain);
  }
  return days.map((day) => gains.get(day) ?? 0);
}

export function publishTimes(jobs: readonly SocialJob[]): Map<string, number> {
  return new Map(
    jobs.filter((job) => job.kind === "publish").map((job) => [job.id, publishJobTime(job)]),
  );
}

export type StoredPostRow = AnalyticsPostRow & {
  /** Set when the row's metrics include stored samples: the oldest of the ones used. */
  storedAt?: number;
};

/**
 * Fills posts whose live metrics were not loaded from the newest stored sample of each of their
 * publish jobs. Live values win per job, so one loaded channel does not hide the others.
 */
export function withStoredMetrics(input: {
  rows: readonly AnalyticsPostRow[];
  jobs: readonly SocialJob[];
  accountId: string;
  samples: readonly MetricSample[];
  liveByPostId: Readonly<Record<string, PostEngagementMetrics>>;
}): StoredPostRow[] {
  const { rows, jobs, accountId, samples, liveByPostId } = input;
  const newest = new Map<string, MetricSample>();
  for (const sample of samples) {
    const current = newest.get(sample.jobId);
    if (!current || sample.at > current.at) newest.set(sample.jobId, sample);
  }
  if (newest.size === 0) return [...rows];

  return rows.map((row) => {
    const counted = new Set<string>();
    const total: PostEngagementMetrics = {};
    let storedAt: number | undefined;
    for (const job of jobs) {
      if (job.kind !== "publish") continue;
      if (job.campaignId !== row.id && job.id !== row.id) continue;
      if (accountId && job.accountId !== accountId) continue;
      // Retries of one post share its platform id and must count once.
      const identity = job.platformId || job.id;
      if (counted.has(identity)) continue;
      const live = job.platformId ? liveByPostId[job.platformId] : undefined;
      const stored = live ? undefined : newest.get(job.id);
      const source: PostEngagementMetrics | undefined = live ?? stored;
      if (!source) continue;
      counted.add(identity);
      if (stored) storedAt = Math.min(storedAt ?? stored.at, stored.at);
      for (const metric of POST_METRICS) {
        const value = source[metric];
        if (value !== undefined) total[metric] = (total[metric] ?? 0) + value;
      }
    }
    if (storedAt === undefined) return row;
    const score = POST_METRICS.map((metric) => total[metric]).find((value) => value !== undefined);
    return score === undefined ? row : { ...row, metrics: total, metricsScore: score, storedAt };
  });
}
