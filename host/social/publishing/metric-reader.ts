import type {
  SocialAccount,
  SocialJob,
  SocialPlatform,
} from "../../../src/features/social/model/social";
import {
  POST_METRICS,
  type MetricSample,
  type PostMetric,
} from "../../../src/features/social/model/publishingKit";
import { SocialPlatformError } from "../../../src/integrations/social/adapter";
import { accountCapabilities } from "../../../src/integrations/social/capabilities";
import type { PLATFORM_POST_METRICS } from "../../../src/integrations/social/post-metrics";
import { utcDay } from "../../../src/shared/lib/time/timestamps";
import type { MetricCheck, SocialAudienceStore } from "../store/social-audience-store";
import type { PublishingBackgroundContext } from "./publishing-background";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

type MetricSource = {
  /** Ids the official read accepts; a post published another way has a different id. */
  postId: RegExp;
  /** Posts per provider request. */
  batch: number;
  /** Requests a day per account, far below every platform allowance so owner actions keep theirs. */
  dailyReads: number;
};

/**
 * How the Host reads the posts of every platform in PLATFORM_POST_METRICS, which names the
 * numbers. A platform or connection outside that table has no post metrics.
 */
const SOURCES: Record<keyof typeof PLATFORM_POST_METRICS, MetricSource> = {
  x: {
    postId: /^\d{1,19}$/,
    batch: 100,
    dailyReads: 50,
  },
  instagram: {
    postId: /^\d{1,30}$/,
    batch: 1,
    dailyReads: 100,
  },
  facebook: {
    postId: /^\d{1,30}(?:_\d{1,30})?$/,
    batch: 1,
    dailyReads: 100,
  },
  linkedin: {
    postId: /^urn:li:(?:share|ugcPost):[1-9]\d{0,24}$/,
    batch: 1,
    // One member post takes up to eleven requests, one per metric.
    dailyReads: 30,
  },
  youtube: {
    postId: /^[\w-]{11}$/,
    batch: 50,
    dailyReads: 100,
  },
  tiktok: {
    postId: /^\d{1,30}$/,
    batch: 20,
    dailyReads: 100,
  },
  threads: {
    postId: /^[1-9]\d{0,29}$/,
    batch: 1,
    dailyReads: 100,
  },
  bluesky: {
    postId: /^at:\/\/did:(?:plc|web):[A-Za-z0-9.:%-]{1,250}\/app\.bsky\.feed\.post\/[a-z2-7]{13}$/,
    batch: 25,
    dailyReads: 100,
  },
  pinterest: {
    postId: /^\d{1,30}$/,
    batch: 1,
    dailyReads: 50,
  },
};

const READ_COUNTER = "metric-read";
/** A single post that keeps failing loses its checkpoint instead of blocking the account. */
const MAX_POST_FAILURES = 5;
const MAX_BACKOFF = 24 * HOUR;

type MetricContext = Pick<PublishingBackgroundContext, "service" | "store" | "now">;
type PostMetrics = Partial<Record<PostMetric, number>>;
type Backoff = { failures: number; until: number };

const sourceOf = (account: SocialAccount): MetricSource | undefined =>
  account.connection === "browser"
    ? undefined
    : (SOURCES as Partial<Record<SocialPlatform, MetricSource>>)[account.platform];

export const metricBatch = (account: SocialAccount): number => sourceOf(account)?.batch ?? 1;

/**
 * `waiting` can change without a new connection type: an expired token, a missing scope or, on X,
 * the owner's paid API choice that is still absent.
 */
export function metricSupport(
  account: SocialAccount,
  now: number,
): "ready" | "waiting" | "unsupported" {
  if (!sourceOf(account)) return "unsupported";
  const status = accountCapabilities(account, now).find(
    (item) => item.operation === "analytics",
  )?.status;
  if (status === "available") return "ready";
  return status === undefined || status === "unsupported" ? "unsupported" : "waiting";
}

/** The account works on this Host and the owner has not paused it. */
export const accountActive = (account: SocialAccount, executorId: string): boolean =>
  account.connected &&
  account.accessApproved &&
  !account.paused &&
  account.executorId === executorId;

export const hasReadableId = (account: SocialAccount, job: SocialJob): boolean =>
  job.platformId !== undefined && sourceOf(account)?.postId.test(job.platformId) === true;

/** Private uploads have no audience, so their numbers would only distort the account's average. */
export function isPublicPost(job: SocialJob): boolean {
  const { youtube, tiktok } = job.payload;
  if (youtube?.publishAt !== undefined) return true;
  return (
    (job.visibility ?? youtube?.privacy) !== "private" &&
    tiktok?.privacy !== "SELF_ONLY" &&
    tiktok?.mode !== "inbox"
  );
}

const backoffKey = (accountId: string) => `metrics.backoff:${accountId}`;

async function readBackoff(
  store: SocialAudienceStore,
  accountId: string,
): Promise<Backoff | undefined> {
  const saved = await store.getSetting(backoffKey(accountId));
  if (!saved) return undefined;
  const value = JSON.parse(saved) as Backoff;
  return value.failures > 0 ? value : undefined;
}

/** False while the account is backed off, out of today's reads or without official metrics. */
export async function canReadMetrics(
  store: SocialAudienceStore,
  account: SocialAccount,
  now: number,
): Promise<boolean> {
  const source = sourceOf(account);
  if (!source || metricSupport(account, now) !== "ready") return false;
  const backoff = await readBackoff(store, account.id);
  // A clock that moved back must not hold the account longer than the longest delay.
  if (backoff && now < backoff.until && backoff.until - now <= MAX_BACKOFF) return false;
  return (await store.getCounter(account.id, READ_COUNTER, utcDay(now))) < source.dailyReads;
}

function pick(value: Record<string, unknown> | undefined): PostMetrics {
  const result: PostMetrics = {};
  for (const name of POST_METRICS) {
    const count = value?.[name];
    if (typeof count === "number" && Number.isFinite(count) && count >= 0) result[name] = count;
  }
  return result;
}

/** One provider read for at most `metricBatch` posts, keyed by platform post id. */
async function readMetrics(
  { service, now }: MetricContext,
  account: SocialAccount,
  postIds: string[],
): Promise<Record<string, PostMetrics>> {
  const adapter = service.adapterFor(account);
  const credential = await service.credentialFor(account.id);
  if (
    !credential?.accessToken ||
    (credential.expiresAt !== undefined && credential.expiresAt <= now())
  )
    throw new SocialPlatformError("expired");
  const token = credential.accessToken;
  const [postId] = postIds;
  if (account.platform === "linkedin" && adapter.linkedinAnalytics) {
    const { metrics } = await adapter.linkedinAnalytics(account, token, { kind: "posts", postId });
    return {
      [postId]: pick({
        impressions: metrics.impressions,
        reach: metrics.membersReached,
        likes: metrics.reactions ?? metrics.likes,
        comments: metrics.comments,
        shares: metrics.reshares,
      }),
    };
  }
  if (account.platform === "instagram" && adapter.instagramInsights) {
    const { metrics } = await adapter.instagramInsights(account, token, { mediaId: postId });
    return {
      [postId]: pick(
        Object.fromEntries(POST_METRICS.map((name) => [name, metrics[name]?.value] as const)),
      ),
    };
  }
  if (!adapter.getAnalytics) throw new SocialPlatformError("unsupported");
  const result = await adapter.getAnalytics(account, token, postIds);
  return Object.fromEntries(postIds.map((id) => [id, pick(result[id])]));
}

/** Records the failure. Returns how many reads of this account have failed in a row. */
async function backOff(
  { store, now }: MetricContext,
  accountId: string,
  error: SocialPlatformError | undefined,
): Promise<number> {
  const failures = ((await readBackoff(store, accountId))?.failures ?? 0) + 1;
  const first = error?.code === "expired" ? HOUR : 10 * MINUTE;
  const wait = first * 2 ** Math.min(failures - 1, 6);
  const until = Math.min(now() + MAX_BACKOFF, Math.max(error?.retryAt ?? 0, now() + wait));
  await store.putSetting(backoffKey(accountId), JSON.stringify({ failures, until }));
  return failures;
}

/**
 * Reads and stores the current numbers of up to `metricBatch` posts of one account. A post the
 * platform no longer returns is stored as skipped. Returns undefined when the read itself failed:
 * the account is then backed off, nothing is stored, and the caller must leave it alone.
 */
export async function measurePosts(
  ctx: MetricContext,
  account: SocialAccount,
  jobs: SocialJob[],
): Promise<MetricCheck[] | undefined> {
  const { store } = ctx;
  await store.incrementCounter(account.id, READ_COUNTER, utcDay(ctx.now()));
  let values: Record<string, PostMetrics> = {};
  let skipped: MetricCheck["skipped"] = "unavailable";
  try {
    values = await readMetrics(
      ctx,
      account,
      jobs.map((job) => job.platformId!),
    );
  } catch (error) {
    const known = error instanceof SocialPlatformError ? error : undefined;
    if (known?.code === "unsupported") skipped = "unsupported";
    // The provider answered: these posts are gone or closed to this account.
    else if (known?.code !== "rejected" && known?.code !== "denied") {
      const failures = await backOff(ctx, account.id, known);
      const transient = known?.code === "rate_limit" || known?.code === "expired";
      if (transient || jobs.length > 1 || failures < MAX_POST_FAILURES) return undefined;
      skipped = "failed";
    }
  }
  if (await readBackoff(store, account.id))
    await store.putSetting(backoffKey(account.id), JSON.stringify({ failures: 0, until: 0 }));
  const at = ctx.now();
  const checks: MetricCheck[] = [];
  for (const job of jobs) {
    const metrics = values[job.platformId!] ?? {};
    const sample: MetricSample = { jobId: job.id, accountId: account.id, at, ...metrics };
    const check: MetricCheck = Object.keys(metrics).length ? sample : { ...sample, skipped };
    await store.addMetricCheck(check);
    checks.push(check);
  }
  return checks;
}

/** Claims a pass when its interval has gone by. The time is stored, so a restart keeps the pace. */
export async function claimPass(
  store: SocialAudienceStore,
  key: string,
  now: number,
  interval: number,
): Promise<boolean> {
  const next = Number((await store.getSetting(key)) ?? 0);
  // A stored time further away than one interval comes from a clock that has since moved back.
  if (now < next && next - now <= interval) return false;
  await store.putSetting(key, String(now + interval));
  return true;
}
