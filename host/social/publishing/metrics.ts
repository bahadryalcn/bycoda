import type {
  BestTimesResult,
  MetricsHistoryResult,
} from "../../../src/features/social/model/publishingKit";
import type { SocialAccount, SocialJob } from "../../../src/features/social/model/social";
import type { SocialActionContext, SocialActionModule } from "../core/social-actions";
import { exact, finite, str } from "../core/social-helpers";
import type { SocialPrincipal } from "../social";
import type { SocialAudienceStore } from "../store/social-audience-store";
import { publishedAt } from "../execution/public-time";
import { bestTimes, comparableEngagement } from "./best-times";
import {
  accountActive,
  canReadMetrics,
  claimPass,
  hasReadableId,
  isPublicPost,
  measurePosts,
  metricBatch,
  metricSupport,
} from "./metric-reader";
import type { PublishingBackgroundContext } from "./publishing-background";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A post is measured once at each of these ages. */
const CHECKPOINTS = [HOUR, 6 * HOUR, DAY, 3 * DAY, 7 * DAY, 14 * DAY, 30 * DAY];
/** The last checkpoint stays open for a week, so a Host that was off can still take it. */
const SAMPLING_WINDOW = 37 * DAY;
const RETENTION = 400 * DAY;
const PASS_INTERVAL = 10 * 60_000;
const MAX_POSTS_PER_PASS = 30;
const MAX_SKIPS_PER_PASS = 500;
const MAX_JOBS_PER_ACCOUNT = 500;
const MAX_HISTORY_SAMPLES = 5000;
const MAX_COMPARED_POSTS = 1000;

/** The sampler's own identity. It only reads accounts; it never sends or approves. */
const HOST: SocialPrincipal = { kind: "owner", actorId: "host:metrics", provider: "host" };

/** Start of the newest checkpoint that has passed without a measurement, if any. */
export function dueCheckpoint(
  published: number,
  lastCheckAt: number | undefined,
  now: number,
): number | undefined {
  const age = CHECKPOINTS.findLast((checkpoint) => published + checkpoint <= now);
  if (age === undefined) return undefined;
  const due = published + age;
  return lastCheckAt === undefined || lastCheckAt < due ? due : undefined;
}

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

type DuePost = { job: SocialJob; due: number };

async function duePosts(
  ctx: PublishingBackgroundContext,
  account: SocialAccount,
  now: number,
): Promise<DuePost[]> {
  const jobs = (
    await ctx.service.publishedJobs({
      since: now - SAMPLING_WINDOW,
      accountId: account.id,
      limit: MAX_JOBS_PER_ACCOUNT,
    })
  ).filter(isPublicPost);
  const checks = await ctx.store.latestMetricChecks(jobs.map((job) => job.id));
  return jobs.flatMap((job) => {
    const due = dueCheckpoint(publishedAt(job), checks.get(job.id)?.at, now);
    return due === undefined ? [] : [{ job, due }];
  });
}

/** Measures due posts, the longest overdue first. Offline time costs checkpoints, never a burst. */
export async function sampleDueMetrics(ctx: PublishingBackgroundContext): Promise<void> {
  const { service, store } = ctx;
  if ((await service.setting("stopped")) === "true") return;
  const now = ctx.now();
  if (!(await claimPass(store, "metrics.nextPassAt", now, PASS_INTERVAL))) return;
  await store.pruneMetricSamples(now - RETENTION);
  const queue: (DuePost & { accountId: string })[] = [];
  let skips = 0;
  for (const account of await service.accounts(HOST)) {
    if (!ctx.current()) return;
    if (!accountActive(account, ctx.executorId)) continue;
    const support = metricSupport(account, now);
    if (support !== "unsupported" && !(await canReadMetrics(store, account, now))) continue;
    for (const { job, due } of await duePosts(ctx, account, now)) {
      if (support === "ready" && hasReadableId(account, job)) {
        queue.push({ accountId: account.id, job, due });
      } else if (skips < MAX_SKIPS_PER_PASS) {
        skips++;
        await store.addMetricCheck({
          jobId: job.id,
          accountId: account.id,
          at: now,
          skipped: "unsupported",
        });
      }
    }
  }
  queue.sort((a, b) => a.due - b.due);
  const byAccount = groupBy(queue.slice(0, MAX_POSTS_PER_PASS), (item) => item.accountId);
  for (const [accountId, items] of byAccount) await measureAccount(ctx, accountId, items);
}

async function measureAccount(
  ctx: PublishingBackgroundContext,
  accountId: string,
  items: DuePost[],
): Promise<void> {
  let offset = 0;
  while (offset < items.length && ctx.current()) {
    // Earlier reads take time: the owner may have paused or disconnected the account meanwhile.
    const account = await ctx.service.account(accountId);
    if (
      !accountActive(account, ctx.executorId) ||
      !(await canReadMetrics(ctx.store, account, ctx.now()))
    )
      return;
    const batch = items.slice(offset, offset + metricBatch(account)).map((item) => item.job);
    if (!(await measurePosts(ctx, account, batch))) return;
    offset += batch.length;
  }
}

/** The project a principal is limited to; undefined means the owner sees every project. */
async function projectScope(
  ctx: SocialActionContext,
  projectId: unknown,
): Promise<string | undefined> {
  const { principal, service } = ctx;
  if (projectId !== undefined)
    return (await service.project(principal, str(projectId, "project", 200))).id;
  if (principal.kind === "owner") return undefined;
  if (!principal.projectId) throw new Error("Choose a project to read post metrics.");
  return principal.projectId;
}

/** The zone of the account's saved posting times, else this Host's. Saving validates it. */
async function postingZone(store: SocialAudienceStore, accountId: string): Promise<string> {
  const saved = await store.getRecord("posting-slots", accountId);
  return saved?.timeZone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
}

export const metricActions: SocialActionModule = {
  "metrics.history": {
    readOnly: true,
    ownerOnly: false,
    tool: true,
    async run(ctx, input): Promise<MetricsHistoryResult> {
      exact(input, ["projectId", "accountId", "jobId", "from", "to"]);
      const from = finite(input.from, "from");
      const to = finite(input.to, "to", from);
      const projectId = await projectScope(ctx, input.projectId);
      const accounts =
        input.accountId === undefined
          ? await ctx.service.accounts(ctx.principal)
          : [await ctx.service.access(ctx.principal, str(input.accountId, "account", 200), "read")];
      return ctx.store.listMetricSamples({
        accountIds: accounts.map((account) => account.id),
        projectId,
        ...(input.jobId === undefined ? {} : { jobId: str(input.jobId, "job", 200) }),
        from,
        to,
        limit: MAX_HISTORY_SAMPLES,
      });
    },
  },
  "metrics.bestTimes": {
    readOnly: true,
    ownerOnly: false,
    tool: true,
    async run(ctx, input): Promise<BestTimesResult> {
      exact(input, ["accountId"]);
      const accountId = str(input.accountId, "account", 200);
      await ctx.service.access(ctx.principal, accountId, "read");
      const projectId = await projectScope(ctx, undefined);
      const jobs = (
        await ctx.service.publishedJobs({
          since: ctx.now() - RETENTION,
          accountId,
          limit: MAX_COMPARED_POSTS,
        })
      ).filter(
        (job) =>
          isPublicPost(job) && (projectId === undefined || job.projectIds.includes(projectId)),
      );
      const samples = groupBy(
        await ctx.store.metricSamplesOf(jobs.map((job) => job.id)),
        (sample) => sample.jobId,
      );
      const posts = jobs.flatMap((job) => {
        const published = publishedAt(job);
        const engagement = comparableEngagement(published, samples.get(job.id) ?? []);
        return engagement === undefined ? [] : [{ publishedAt: published, engagement }];
      });
      const timeZone = await postingZone(ctx.store, accountId);
      return { accountId, timeZone, ...bestTimes(posts, timeZone) };
    },
  },
};
