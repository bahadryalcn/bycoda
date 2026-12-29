import { randomUUID } from "node:crypto";
import { applyRuleAccess } from "../rules/rule-access";
import {
  POST_METRICS,
  type BoostRule,
  type PostMetric,
} from "../../../src/features/social/model/publishingKit";
import type { SocialAccount, SocialJob } from "../../../src/features/social/model/social";
import { socialCharacterCount, socialLimit } from "../../../src/features/social/model/socialLimits";
import {
  firstCommentIssue,
  firstCommentSupport,
} from "../../../src/integrations/social/first-comment";
import { accountPostMetrics } from "../../../src/integrations/social/post-metrics";
import type { SocialActionContext, SocialActionModule } from "../core/social-actions";
import { exact, finite, sanitizeSocialError, str } from "../core/social-helpers";
import type { SocialServiceApi } from "../core/social-service-api";
import type { MetricCheck, SocialAudienceStore } from "../store/social-audience-store";
import { publishedAt } from "../execution/public-time";
import { assertFollowUpAccess } from "../execution/own-post-follow-up";
import {
  accountActive,
  canReadMetrics,
  claimPass,
  isPublicPost,
  measurePosts,
} from "./metric-reader";
import type { PublishingBackgroundContext } from "./publishing-background";

const DAY = 86_400_000;
const MAX_RULES = 100;
const MAX_FIRINGS_PER_DAY = 3;
const MAX_POSTS_PER_RULE = 500;
const PASS_INTERVAL = 5 * 60_000;
/** An older sample is read again before acting, so a post deleted since then never fires. */
const FRESH_SAMPLE = 60 * 60_000;
const CONFIRM_ENABLE = "ENABLE_AUTOMATIC_FOLLOW_UPS";

async function allRules(store: SocialAudienceStore): Promise<BoostRule[]> {
  return (await store.listRecords("boost-rule", { limit: MAX_RULES })).items.sort(
    (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
  );
}

async function ruleOf(ctx: SocialActionContext, id: unknown): Promise<BoostRule> {
  const rule = await ctx.store.getRecord("boost-rule", str(id, "rule", 200));
  if (!rule) throw new Error("Follow-up rule not found.");
  return rule;
}

function canRepost(service: SocialServiceApi, account: SocialAccount): boolean {
  // adapterFor refuses an X account without the owner's paid API choice.
  if (account.connection === "browser" || (account.platform === "x" && !account.xApiProduct))
    return false;
  return service.adapterFor(account).repostOwnPost !== undefined;
}

/** Why the account can never carry out the rule, checked when it is saved, enabled and run. */
function ruleIssue(
  service: SocialServiceApi,
  account: SocialAccount,
  rule: Pick<BoostRule, "metric" | "action" | "projectId">,
): string | undefined {
  const metrics = accountPostMetrics(account);
  if (!metrics.length) return "This account has no official post metrics, so a rule cannot run.";
  if (!metrics.includes(rule.metric))
    return `This platform does not report ${rule.metric}. Choose one of: ${metrics.join(", ")}.`;
  if (rule.action.kind === "repost")
    return canRepost(service, account)
      ? undefined
      : "This platform or connection cannot repost its own posts.";
  return (
    firstCommentSupport(account) ?? firstCommentIssue(account, { firstComment: rule.action.text })
  );
}

function parseAction(raw: unknown): BoostRule["action"] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("Choose a comment or a repost.");
  const action = raw as Record<string, unknown>;
  if (action.kind === "repost") {
    exact(action, ["kind"]);
    return { kind: "repost" };
  }
  if (action.kind !== "comment") throw new Error("Choose a comment or a repost.");
  exact(action, ["kind", "text"]);
  return { kind: "comment", text: str(action.text, "comment", 10_000) };
}

function parseMetric(value: unknown): PostMetric {
  const metric = POST_METRICS.find((name) => name === value);
  if (!metric) throw new Error(`Choose one of: ${POST_METRICS.join(", ")}.`);
  return metric;
}

function whole(value: unknown, field: string, minimum: number, maximum: number): number {
  const number = finite(value, field, minimum, maximum);
  if (!Number.isInteger(number)) throw new Error(`Invalid ${field}. Use a whole number.`);
  return number;
}

type RuleSettings = Pick<
  BoostRule,
  "name" | "projectId" | "accountId" | "metric" | "threshold" | "action" | "windowDays"
>;

const settingsOf = (rule: RuleSettings) =>
  JSON.stringify([
    rule.name,
    rule.projectId,
    rule.accountId,
    rule.metric,
    rule.threshold,
    rule.action.kind,
    rule.action.kind === "comment" ? rule.action.text : "",
    rule.windowDays,
  ]);

async function validateSettings(ctx: SocialActionContext, rule: RuleSettings): Promise<void> {
  const account = await ctx.service.access(ctx.principal, rule.accountId, "read");
  const issue = ruleIssue(ctx.service, account, rule);
  if (issue) throw new Error(issue);
  if (rule.action.kind !== "comment") return;
  const maximum = socialLimit(await ctx.service.policy(account), "comment");
  const length = socialCharacterCount(rule.action.text);
  if (maximum !== undefined && length > maximum)
    throw new Error(`The comment is longer than this account allows: ${length}/${maximum}.`);
}

export const boostActions: SocialActionModule = {
  "boosts.list": {
    readOnly: true,
    ownerOnly: true,
    async run(ctx, input): Promise<BoostRule[]> {
      exact(input, ["projectId"]);
      const rules = await allRules(ctx.store);
      if (input.projectId === undefined) return rules;
      const project = await ctx.service.project(
        ctx.principal,
        str(input.projectId, "project", 200),
      );
      return rules.filter((rule) => rule.projectId === project.id);
    },
  },
  "boosts.save": {
    readOnly: false,
    ownerOnly: true,
    async run(ctx, input): Promise<BoostRule> {
      exact(input, [
        "id",
        "name",
        "projectId",
        "accountId",
        "metric",
        "threshold",
        "action",
        "windowDays",
      ]);
      const project = await ctx.service.project(
        ctx.principal,
        str(input.projectId, "project", 200),
      );
      const settings: RuleSettings = {
        name: str(input.name, "name", 100),
        projectId: project.id,
        accountId: str(input.accountId, "account", 200),
        metric: parseMetric(input.metric),
        threshold: whole(input.threshold, "threshold", 1, 1_000_000_000),
        action: parseAction(input.action),
        windowDays: whole(input.windowDays, "window", 1, 30),
      };
      await validateSettings(ctx, settings);
      return ctx.store.transaction(async () => {
        const now = ctx.now();
        if (input.id === undefined) {
          if ((await allRules(ctx.store)).length >= MAX_RULES)
            throw new Error(`Keep at most ${MAX_RULES} follow-up rules.`);
          const id = randomUUID();
          return ctx.store.putRecord("boost-rule", id, {
            id,
            ...settings,
            enabled: false,
            fired: 0,
            createdAt: now,
            updatedAt: now,
          });
        }
        const { lastError: _stale, ...current } = await ruleOf(ctx, input.id);
        if (settingsOf(current) === settingsOf(settings)) {
          if (current.enabled)
            assertFollowUpAccess(await ctx.service.account(current.accountId), current.projectId);
          return ruleOf(ctx, input.id);
        }
        // The owner confirmed the previous rule, not this one.
        return ctx.store.putRecord("boost-rule", current.id, {
          ...current,
          ...settings,
          enabled: false,
          // Always a new value: it is how `boosts.setEnabled` recognizes the reviewed rule.
          updatedAt: Math.max(now, current.updatedAt + 1),
        });
      });
    },
  },
  "boosts.setEnabled": {
    readOnly: false,
    ownerOnly: true,
    async run(ctx, input): Promise<BoostRule> {
      exact(input, ["id", "enabled", "confirm", "expectedUpdatedAt", "access"]);
      const { enabled } = input;
      if (typeof enabled !== "boolean") throw new Error("Choose whether the rule is on.");
      if (enabled && input.confirm !== CONFIRM_ENABLE)
        throw new Error("Confirm automatic follow-ups before turning this rule on.");
      const rule = await ruleOf(ctx, input.id);
      if (enabled) await validateSettings(ctx, rule);
      return ctx.store.transaction(async () => {
        const { lastError: _stale, ...current } = await ruleOf(ctx, rule.id);
        // The confirmation covers the rule the owner saw, not one another window saved since.
        if (enabled && current.updatedAt !== input.expectedUpdatedAt)
          throw new Error("The rule changed. Review it again before turning it on.");
        await applyRuleAccess(ctx, "boosts.setEnabled", input);
        if (enabled) {
          await ctx.service.project(ctx.principal, current.projectId);
          assertFollowUpAccess(await ctx.service.account(current.accountId), current.projectId);
        }
        return ctx.store.putRecord("boost-rule", current.id, {
          ...current,
          enabled,
          updatedAt: Math.max(ctx.now(), current.updatedAt + 1),
        });
      });
    },
  },
  "boosts.delete": {
    readOnly: false,
    ownerOnly: true,
    async run(ctx, input): Promise<{ deleted: boolean }> {
      exact(input, ["id"]);
      return { deleted: await ctx.store.deleteBoostRule(str(input.id, "rule", 200)) };
    },
  },
};

async function sendingAllowed(service: SocialServiceApi): Promise<boolean> {
  return (
    (await service.setting("stopped")) !== "true" && (await service.setting("sending")) === "true"
  );
}

const reaches = (rule: BoostRule, check: MetricCheck | undefined): boolean =>
  (check?.[rule.metric] ?? 0) >= rule.threshold;

/**
 * Shows the owner why a rule did not act, and clears that once a pass has no problem. A rule
 * changed or removed meanwhile stays as it is.
 */
async function noteOutcome(ctx: PublishingBackgroundContext, rule: BoostRule, error: unknown) {
  const reason = error === undefined ? undefined : sanitizeSocialError(error);
  if (reason === rule.lastError) return;
  await ctx.store.transaction(async () => {
    const stored = await ctx.store.getRecord("boost-rule", rule.id);
    if (!stored || settingsOf(stored) !== settingsOf(rule)) return;
    const { lastError: _previous, ...current } = stored;
    await ctx.store.putRecord("boost-rule", rule.id, {
      ...current,
      ...(reason === undefined ? {} : { lastError: reason }),
    });
  });
}

/** Published posts of the rule that reached the threshold and were not followed up yet. */
async function candidates(
  ctx: PublishingBackgroundContext,
  rule: BoostRule,
  account: SocialAccount,
): Promise<{ job: SocialJob; check: MetricCheck }[]> {
  const now = ctx.now();
  const since = now - rule.windowDays * DAY;
  const jobs = (
    await ctx.service.publishedJobs({ since, accountId: account.id, limit: MAX_POSTS_PER_RULE })
  ).filter(
    (job) =>
      job.projectIds.includes(rule.projectId) &&
      isPublicPost(job) &&
      (rule.action.kind !== "comment" ||
        !firstCommentIssue(account, { ...job.payload, firstComment: rule.action.text })),
  );
  const ids = jobs.map((job) => job.id);
  const checks = await ctx.store.latestMetricChecks(ids);
  const fired = await ctx.store.boostFiredJobs(rule.id, ids);
  return jobs
    .flatMap((job) => {
      const check = checks.get(job.id);
      return check && !fired.has(job.id) && reaches(rule, check) ? [{ job, check }] : [];
    })
    .sort((a, b) => publishedAt(a.job) - publishedAt(b.job));
}

/** Returns the last refusal of a single post; throws when the rule itself cannot run. */
async function runRule(ctx: PublishingBackgroundContext, rule: BoostRule): Promise<unknown> {
  const { service, store } = ctx;
  const account = await service.account(rule.accountId);
  if (!accountActive(account, ctx.executorId)) return;
  assertFollowUpAccess(account, rule.projectId);
  const issue = ruleIssue(service, account, rule);
  if (issue) throw new Error(issue);
  let left = MAX_FIRINGS_PER_DAY - (await store.boostFiringsSince(rule.id, ctx.now() - DAY));
  if (left <= 0) return;
  let refused: unknown;
  for (const { job, check } of await candidates(ctx, rule, account)) {
    if (left <= 0 || !ctx.current()) break;
    if (ctx.now() - check.at > FRESH_SAMPLE) {
      if (!(await canReadMetrics(store, account, ctx.now()))) break;
      const fresh = await measurePosts(ctx, account, [job]);
      if (!fresh) break;
      if (!reaches(rule, fresh[0])) continue;
    }
    // The read above takes time: the owner may have changed the rule or stopped sending.
    const latest = await store.getRecord("boost-rule", rule.id);
    if (!latest?.enabled || latest.updatedAt !== rule.updatedAt) break;
    if (!ctx.current() || !(await sendingAllowed(service))) break;
    try {
      // Queueing first is safe: a repeat after a crash returns the same job and is then recorded.
      await service.enqueueOwnPostFollowUp({
        parentJobId: job.id,
        action: rule.action,
        source: { kind: "boost-rule", ruleId: rule.id },
      });
    } catch (error) {
      // One refused post must not hold back the others.
      refused = error;
      continue;
    }
    await store.recordBoostFiring(rule.id, job.id, ctx.now());
    left--;
  }
  return refused;
}

export async function runBoostRules(ctx: PublishingBackgroundContext): Promise<void> {
  if (!(await sendingAllowed(ctx.service))) return;
  if (!(await claimPass(ctx.store, "boosts.nextPassAt", ctx.now(), PASS_INTERVAL))) return;
  for (const rule of await allRules(ctx.store)) {
    if (!ctx.current()) return;
    if (!rule.enabled) continue;
    const problem = await runRule(ctx, rule).catch((error: unknown) => error);
    await noteOutcome(ctx, rule, problem);
  }
}
