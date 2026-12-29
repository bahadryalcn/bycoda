/** The Rules list as one pure model: six kinds of rule to a sentence, a state, one reason and its fix. */
import { formatNumber, getLocale, t } from "../../../../shared/i18n";
import {
  missingPermissions,
  STEP_ACTION,
  waitingSteps,
  type StepWait,
} from "../../model/aiPermissions";
import type { CaptureRule, SocialList } from "../../model/audience";
import type { AutonomyPolicy } from "../../model/autonomy";
import type { EmailAccount, Sequence } from "../../model/outreach";
import type { BoostRule, SocialFeed } from "../../model/publishingKit";
import { idleCollectReason, replyPermissions } from "../../model/ruleForms";
import type {
  Capability,
  SocialAccount,
  SocialJob,
  SocialPermission,
  SocialPolicies,
  SocialRule,
} from "../../model/social";
import type { SequenceStats } from "../../model/socialActions";
import type { ProgramSchedule, SocialProgram } from "../../model/socialProgram";
import { effectiveSocialPolicy } from "../../model/socialPolicy";
import { accountHealth, weekdayLabels } from "../accounts/accountsModel";
import { listDisplayName } from "../audience/audienceModel";
import { captureSourceLabel } from "../audience/findPeopleSource";
import type { SocialRuleKind } from "../shell/screens";
import {
  followUpAccountIssue,
  followUpActionIssue,
  followUpActionText,
  followUpTriggerText,
} from "./followUpRuleModel";

export type RuleRecord =
  | { kind: "reply"; rule: SocialRule }
  | { kind: "collect"; rule: CaptureRule }
  | { kind: "series"; rule: Sequence }
  | { kind: "repeat"; rule: SocialProgram }
  | { kind: "feed"; rule: SocialFeed }
  | { kind: "follow-up"; rule: BoostRule };

/** The one action that removes a reason. `edit` opens the rule, the others act or open their place. */
export type RuleFix =
  | { kind: "edit" | "check" | "find-people" | "model" | "access" }
  | { kind: "account" | "resume" | "access-view"; accountId: string }
  | { kind: "let-send"; waits: StepWait[] };

export type RuleReason = { text: string; details?: string; fix?: RuleFix };

export type RuleRow = RuleRecord & {
  key: string;
  id: string;
  name: string;
  /** What the rule does; left out when the name already says it. */
  sentence?: string;
  accountIds: string[];
  projectId?: string;
  enabled: boolean;
  /** "Asks me" or "By itself", for rules that send. */
  mode?: string;
  /** One result: a count, or when something last or next happens. */
  result?: { text: string; at?: number };
  /** Answers of a reply rule that wait in the Inbox. */
  waiting?: number;
  /** Why an enabled rule does nothing, or why a rule stopped. */
  reason?: RuleReason;
  /** The built-in Commenters rule can only be switched. */
  fixed?: true;
};

export type RulesInput = {
  accounts: readonly SocialAccount[];
  capabilities: Readonly<Record<string, readonly Pick<Capability, "operation" | "status">[]>>;
  policies?: SocialPolicies;
  jobs: readonly Pick<SocialJob, "ruleId" | "createdAt" | "status">[];
  /** Answers that wait in the Inbox, per reply rule. Absent from a Host that cannot count them. */
  waiting?: Readonly<Record<string, number>>;
  emails: readonly EmailAccount[];
  /** False while a list could not be read: a missing record is then unknown, not deleted. */
  emailsRead: boolean;
  lists: readonly SocialList[];
  listsRead: boolean;
  /** Per account and email account; an unread policy is absent and claims nothing. */
  levels: Readonly<Record<string, AutonomyPolicy | undefined>>;
  stats: Readonly<Record<string, SequenceStats | undefined>>;
  reply: readonly SocialRule[];
  collect: readonly CaptureRule[];
  series: readonly Sequence[];
  seriesRead: boolean;
  repeats: readonly SocialProgram[];
  /** When each repeating post is sent next; absent until it is read, or when none remains. */
  nextPosts: Readonly<Record<string, number | undefined>>;
  feeds: readonly SocialFeed[];
  followUps: readonly BoostRule[];
  now: number;
};

/** What a project must hold on each account. The Host decides; these are for the row's reason. */
export const REPEAT_NEEDS: readonly SocialPermission[] = ["draft", "publish"];
export const FEED_NEEDS: readonly SocialPermission[] = ["draft"];
export const FOLLOW_UP_NEEDS: readonly SocialPermission[] = ["publish", "comment"];

/** `SocialService` stores these on a rule; the rest of the stored reasons are Host sentences. */
const PAUSED_BY_PERSON = "Paused by user/session.";
const STOP_WORD = "A configured stop condition matched.";

export const RULE_GROUPS: readonly { id: string; kinds: readonly SocialRuleKind[] }[] = [
  { id: "answer", kinds: ["reply"] },
  { id: "collect", kinds: ["collect"] },
  { id: "write", kinds: ["series"] },
  { id: "posts", kinds: ["repeat", "feed", "follow-up"] },
];

export function ruleGroupLabel(id: string): string {
  switch (id) {
    case "answer":
      return t("Answer people");
    case "collect":
      return t("Collect people");
    case "write":
      return t("Write to people");
    default:
      return t("Posts");
  }
}

export function ruleKindLabel(kind: SocialRuleKind): string {
  switch (kind) {
    case "reply":
      return t("Reply rule");
    case "collect":
      return t("Collect people");
    case "series":
      return t("Message series");
    case "repeat":
      return t("Repeating post");
    case "feed":
      return t("Feed");
    case "follow-up":
      return t("Follow-up");
  }
}

export function replySentence(rule: Pick<SocialRule, "replyTo" | "trigger" | "answers">): string {
  if (rule.replyTo === "all")
    return rule.trigger === "message"
      ? t("Answer every message with AI")
      : t("Answer every comment with AI");
  const words = rule.answers.map((answer) => answer.keyword).join(", ");
  return rule.trigger === "message"
    ? t("Answer the message “{p0}” with a set text", { p0: words })
    : t("Answer the comment “{p0}” with a set text", { p0: words });
}

export function collectSentence(
  source: CaptureRule["source"]["kind"],
  listName: string | undefined,
  post?: string,
): string {
  if (!listName)
    return post
      ? t("{p0} · {p1}", { p0: captureSourceLabel(source), p1: post })
      : captureSourceLabel(source);
  if (source === "dm_senders") return t("Add people who message me to {p0}", { p0: listName });
  if (source === "own_post_comments")
    return post
      ? t("Add people who comment on {p0} to {p1}", { p0: post, p1: listName })
      : t("Add people who comment on my posts to {p0}", { p0: listName });
  return t("{p0}, into {p1}", { p0: captureSourceLabel(source), p1: listName });
}

export function seriesSentence(steps: number, listName: string | undefined): string {
  const list = listName ?? t("a deleted list");
  return steps === 1
    ? t("Send 1 message to {p0}", { p0: list })
    : t("Send {p0} messages to {p1}", { p0: formatNumber(steps), p1: list });
}

/** When a repeating post goes out, as one phrase. */
export function repeatSentence(schedule: ProgramSchedule): string {
  if (schedule.mode === "frequency")
    return schedule.period === "day"
      ? t("Post {p0} times a day", { p0: formatNumber(schedule.frequency) })
      : t("Post {p0} times a week", { p0: formatNumber(schedule.frequency) });
  if (schedule.mode === "interval")
    return t("Post about every {p0} hours", {
      p0: formatNumber(schedule.minIntervalMinutes / 60, { maximumFractionDigits: 1 }),
    });
  const times = schedule.times.join(", ");
  if (schedule.monthDay)
    return t("Post every month on day {p0} at {p1}", {
      p0: formatNumber(schedule.monthDay),
      p1: times,
    });
  if (schedule.days.length === 7) return t("Post every day at {p0}", { p0: times });
  const days = weekdayLabels(getLocale())
    .filter(({ day }) => schedule.days.includes(day || 7))
    .map(({ label }) => label)
    .join(", ");
  return t("Post on {p0} at {p1}", { p0: days, p1: times });
}

/** The Host gives a new conversation to one project; undefined means nobody, so no rule answers. */
export function conversationProject(account: Pick<SocialAccount, "grants">): string | undefined {
  const readers = Object.keys(account.grants).filter((id) => account.grants[id].includes("read"));
  if (readers.length === 1) return readers[0];
  const repliers = readers.filter((id) => account.grants[id].includes("reply"));
  return repliers.length === 1 ? repliers[0] : undefined;
}

function accountReason(input: RulesInput, accountId: string): RuleReason | undefined {
  const account = input.accounts.find((item) => item.id === accountId);
  if (!account) return { text: t("Its account was removed."), fix: { kind: "edit" } };
  const health = accountHealth({
    account,
    capabilities: input.capabilities[accountId] ?? [],
    needsHuman: false,
    now: input.now,
  });
  if (!account.connected || health.status === "error")
    return {
      text: t("{p0} must be connected again.", { p0: account.name }),
      fix: { kind: "account", accountId },
    };
  if (account.paused)
    return { text: t("{p0} is paused.", { p0: account.name }), fix: { kind: "resume", accountId } };
  return undefined;
}

function accessReason(
  input: RulesInput,
  accountId: string,
  projectId: string,
  needed: readonly SocialPermission[],
): RuleReason | undefined {
  const account = input.accounts.find((item) => item.id === accountId);
  if (!account || !missingPermissions(account, projectId, needed).length) return undefined;
  return {
    text: t("Its project may not use {p0} for this.", { p0: account.name }),
    fix: { kind: "access" },
  };
}

function replyReason(input: RulesInput, rule: SocialRule): RuleReason | undefined {
  if (!rule.enabled) {
    if (!rule.pausedReason || rule.pausedReason === PAUSED_BY_PERSON) return undefined;
    return rule.pausedReason === STOP_WORD
      ? { text: t("Turned off: someone wrote one of its stop words.") }
      : {
          text: t("Turned off: its answer is no longer valid."),
          details: rule.pausedReason,
          fix: { kind: "edit" },
        };
  }
  const blocked =
    accountReason(input, rule.accountId) ??
    accessReason(input, rule.accountId, rule.projectId, replyPermissions(rule.mode));
  if (blocked) return blocked;
  const account = input.accounts.find((item) => item.id === rule.accountId)!;
  if (
    rule.replyTo === "all" &&
    input.policies &&
    !effectiveSocialPolicy(input.policies, account.platform, rule.agent).agent
  )
    return { text: t("No AI model is chosen."), fix: { kind: "model" } };
  if (conversationProject(account) !== rule.projectId)
    return {
      text: t("New conversations on {p0} do not go to its project.", { p0: account.name }),
      fix: { kind: "access-view", accountId: account.id },
    };
  return undefined;
}

function collectReason(input: RulesInput, rule: CaptureRule): RuleReason | undefined {
  if (!rule.enabled) return undefined;
  const idle = idleCollectReason(rule);
  if (idle === "source")
    return { text: t("A rule cannot collect these people."), fix: { kind: "find-people" } };
  if (idle)
    return {
      text:
        idle === "followers"
          ? t("It adds nobody: follower counts of new people are unknown.")
          : t("It adds nobody new: the language of new people is unknown."),
      fix: { kind: "edit" },
    };
  if (input.listsRead && !input.lists.some((list) => list.id === rule.targetListId))
    return { text: t("Its list was deleted."), fix: { kind: "edit" } };
  if (rule.statusReason)
    return {
      text: t("The post it is limited to was not found."),
      details: rule.statusReason,
      fix: { kind: "edit" },
    };
  if (rule.source.accountId) {
    const blocked = accountReason(input, rule.source.accountId);
    if (blocked) return blocked;
  }
  const { action } = rule;
  if (action?.kind === "enroll") {
    const series = input.series.find((item) => item.id === action.sequenceId);
    if (!series && !input.seriesRead) return undefined;
    if (!series) return { text: t("Its message series was deleted."), fix: { kind: "edit" } };
    if (series.listId !== rule.targetListId)
      return {
        text: t("People are added, but {p0} writes to another list.", { p0: series.name }),
        fix: { kind: "edit" },
      };
    if (series.status !== "active")
      return { text: t("People are added, but {p0} is turned off.", { p0: series.name }) };
  }
  return undefined;
}

/** Name of a social or email account; undefined when it was removed, or its list was not read. */
export function senderName(
  input: Pick<RulesInput, "accounts" | "emails">,
  accountId: string,
): string | undefined {
  return [...input.accounts, ...input.emails].find((item) => item.id === accountId)?.name;
}

/** Rows exist only once the social accounts were read. The email accounts are a read of their own. */
export function senderLabel(
  input: Pick<RulesInput, "accounts" | "emails" | "emailsRead">,
  accountId: string,
  byEmail: boolean,
): string {
  return (
    senderName(input, accountId) ??
    (byEmail && !input.emailsRead ? t("Email account") : t("Removed account"))
  );
}

/** What a row and its sheet call the accounts of the rule. */
export function ruleAccountLabels(
  input: Pick<RulesInput, "accounts" | "emails" | "emailsRead">,
  row: RuleRow,
): string[] {
  const byEmail = (accountId: string) =>
    row.kind === "series" &&
    row.rule.steps.some((step) => step.channel === "email" && step.accountId === accountId);
  return row.accountIds.map((id) => senderLabel(input, id, byEmail(id)));
}

/** Names every account and action that holds a series back, as the button beside it changes them all. */
function waitText(input: RulesInput, waits: readonly StepWait[]): string {
  const names = waits.map(({ accountId, action }) => ({
    action,
    p0: senderLabel(input, accountId, action === "email"),
  }));
  if (names.length === 1) {
    const [{ action, p0 }] = names;
    return action === "email"
      ? t("Waiting: AI may not send email from {p0} by itself.", { p0 })
      : action === "comment"
        ? t("Waiting: AI may not comment from {p0} by itself.", { p0 })
        : t("Waiting: AI may not send messages from {p0} by itself.", { p0 });
  }
  const all = names.map(({ action, p0 }) =>
    action === "email"
      ? t("email from {p0}", { p0 })
      : action === "comment"
        ? t("comments from {p0}", { p0 })
        : t("messages from {p0}", { p0 }),
  );
  return t("Waiting: AI may not send these by itself: {p0}.", { p0: all.join(", ") });
}

function seriesReason(input: RulesInput, series: Sequence): RuleReason | undefined {
  if (series.status !== "active") return undefined;
  const list = input.lists.find((item) => item.id === series.listId);
  if (!list && !input.listsRead) return undefined;
  if (!list) return { text: t("Its list was deleted."), fix: { kind: "edit" } };
  const projectId = list.projectIds[0];
  if (!projectId) return { text: t("Its list has no project."), fix: { kind: "edit" } };
  for (const step of series.steps) {
    const accountId = step.accountId ?? "";
    if (step.channel === "email") {
      if (input.emailsRead && !senderName(input, accountId))
        return { text: t("Its account was removed."), fix: { kind: "edit" } };
      continue;
    }
    const action = STEP_ACTION[step.channel] as "message" | "comment";
    const blocked =
      accountReason(input, accountId) ??
      accessReason(input, accountId, projectId, ["read", "draft", action]);
    if (blocked) return blocked;
    const operation = action === "message" ? "message.start" : "comment";
    const rows = input.capabilities[accountId] ?? [];
    if (
      rows.length &&
      !rows.some((row) => row.operation === operation && row.status === "available")
    )
      return {
        text:
          action === "message"
            ? t("{p0} cannot start messages.", { p0: senderName(input, accountId) ?? "" })
            : t("{p0} cannot comment.", { p0: senderName(input, accountId) ?? "" }),
        fix: { kind: "edit" },
      };
  }
  const waits = waitingSteps(series.steps, input.levels);
  return waits.length
    ? { text: waitText(input, waits), fix: { kind: "let-send", waits } }
    : undefined;
}

function seriesResult(stats: SequenceStats | undefined): RuleRow["result"] {
  if (!stats) return undefined;
  if (stats.failed)
    return {
      text: t("{p0} sent, {p1} replied, {p2} failed", {
        p0: formatNumber(stats.sent),
        p1: formatNumber(stats.replied),
        p2: formatNumber(stats.failed),
      }),
    };
  if (!stats.sent) return { text: t("Nothing sent yet") };
  return {
    text: t("{p0} sent, {p1} replied", {
      p0: formatNumber(stats.sent),
      p1: formatNumber(stats.replied),
    }),
  };
}

function firstReason(
  input: RulesInput,
  accountIds: readonly string[],
  projectId: string,
  needed: readonly SocialPermission[],
): RuleReason | undefined {
  for (const accountId of accountIds) {
    const reason =
      accountReason(input, accountId) ?? accessReason(input, accountId, projectId, needed);
    if (reason) return reason;
  }
  return undefined;
}

function followUpReason(input: RulesInput, rule: BoostRule): RuleReason | undefined {
  if (!rule.enabled) return undefined;
  const account = input.accounts.find((item) => item.id === rule.accountId);
  const issue =
    account && (followUpAccountIssue(account) ?? followUpActionIssue(account, rule.action.kind));
  return (
    accountReason(input, rule.accountId) ??
    (issue ? { text: issue, fix: { kind: "edit" } } : undefined) ??
    accessReason(input, rule.accountId, rule.projectId, FOLLOW_UP_NEEDS) ??
    (rule.lastError ? { text: t("The last run failed."), details: rule.lastError } : undefined)
  );
}

/** "Asks me" or "By itself" of a repeating post. */
const programMode = (program: SocialProgram) =>
  program.approval.mode === "semi" ? t("Asks me") : t("By itself");

/** Every rule on this Host, newest kinds grouped later by `RULE_GROUPS`. Finished repeats are left out. */
export function ruleRows(input: RulesInput): RuleRow[] {
  const listName = (id: string) => {
    const list = input.lists.find((item) => item.id === id);
    return list && listDisplayName(list);
  };
  const row = (
    record: RuleRecord,
    rest: Omit<RuleRow, "key" | "id" | "kind" | "rule">,
  ): RuleRow => ({
    ...record,
    ...rest,
    ...(rest.sentence === rest.name ? { sentence: undefined } : {}),
    key: `${record.kind}:${record.rule.id}`,
    id: record.rule.id,
  });
  return [
    ...input.reply.map((rule) => {
      // The Host names only rules with waiting answers.
      const waiting = input.waiting && (input.waiting[rule.id] ?? 0);
      const last = input.jobs.reduce(
        (at, job) =>
          job.ruleId === rule.id && job.status !== "cancelled" ? Math.max(at, job.createdAt) : at,
        0,
      );
      return row(
        { kind: "reply", rule },
        {
          name: rule.name,
          sentence: replySentence(rule),
          accountIds: [rule.accountId],
          projectId: rule.projectId,
          enabled: rule.enabled,
          mode: rule.mode === "automatic" ? t("By itself") : t("Asks me"),
          result: waiting
            ? {
                text:
                  waiting === 1
                    ? t("1 answer waits for you")
                    : t("{p0} answers wait for you", { p0: formatNumber(waiting) }),
              }
            : last
              ? { text: t("Last answer"), at: last }
              : undefined,
          waiting,
          reason: replyReason(input, rule),
        },
      );
    }),
    ...input.collect.map((rule) =>
      row(
        { kind: "collect", rule },
        {
          name: rule.system ? t("Collect everyone who comments") : rule.name,
          sentence: collectSentence(
            rule.source.kind,
            listName(rule.targetListId),
            "postRef" in rule.source ? (rule.postLabel ?? rule.source.postRef) : undefined,
          ),
          accountIds: rule.source.accountId ? [rule.source.accountId] : [],
          enabled: rule.enabled,
          reason: collectReason(input, rule),
          ...(rule.system ? { fixed: true as const } : {}),
        },
      ),
    ),
    ...input.series.map((rule) =>
      row(
        { kind: "series", rule },
        {
          name: rule.name,
          sentence: seriesSentence(rule.steps.length, listName(rule.listId)),
          accountIds: [...new Set(rule.steps.flatMap((step) => step.accountId ?? []))],
          projectId: input.lists.find((list) => list.id === rule.listId)?.projectIds[0],
          enabled: rule.status === "active",
          result: seriesResult(input.stats[rule.id]),
          reason: seriesReason(input, rule),
        },
      ),
    ),
    ...input.repeats
      .filter((rule) => !rule.cancelled)
      .map((rule) =>
        row(
          { kind: "repeat", rule },
          {
            name: rule.name,
            sentence: repeatSentence(rule.schedule),
            accountIds: rule.accountIds,
            projectId: rule.projectId,
            enabled: rule.enabled,
            mode: programMode(rule),
            result:
              rule.enabled && input.nextPosts[rule.id] !== undefined
                ? { text: t("Next post"), at: input.nextPosts[rule.id] }
                : undefined,
            reason: rule.enabled
              ? firstReason(input, rule.accountIds, rule.projectId, REPEAT_NEEDS)
              : rule.reason
                ? { text: t("It stopped."), details: rule.reason, fix: { kind: "edit" } }
                : undefined,
          },
        ),
      ),
    ...input.feeds.map((rule) =>
      row(
        { kind: "feed", rule },
        {
          name: rule.name,
          sentence: t("Turn new items into drafts"),
          accountIds: rule.accountIds,
          projectId: rule.projectId,
          enabled: rule.enabled,
          result: rule.lastCheckedAt
            ? { text: t("Last checked"), at: rule.lastCheckedAt }
            : { text: t("Not checked yet") },
          reason: !rule.enabled
            ? undefined
            : (firstReason(input, rule.accountIds, rule.projectId, FEED_NEEDS) ??
              (rule.lastError
                ? {
                    text: t("The last check failed."),
                    details: rule.lastError,
                    fix: { kind: "check" },
                  }
                : undefined)),
        },
      ),
    ),
    ...input.followUps.map((rule) =>
      row(
        { kind: "follow-up", rule },
        {
          name: rule.name,
          sentence: `${followUpTriggerText(rule)}: ${followUpActionText(rule)}`,
          accountIds: [rule.accountId],
          projectId: rule.projectId,
          enabled: rule.enabled,
          mode: t("By itself"),
          result: rule.lastFiredAt
            ? { text: t("Last run"), at: rule.lastFiredAt }
            : { text: t("Has not run yet") },
          reason: followUpReason(input, rule),
        },
      ),
    ),
  ];
}

/** The rows on screen. The built-in Commenters rule alone, turned off, is nothing the person made. */
export function visibleRules(
  rows: readonly RuleRow[],
  filter: { accountId?: string; projectId?: string; kind?: SocialRuleKind },
): RuleRow[] {
  const made = rows.some((row) => !row.fixed || row.enabled);
  if (!made) return [];
  return rows.filter(
    (row) =>
      (!filter.accountId || !row.accountIds.length || row.accountIds.includes(filter.accountId)) &&
      (!filter.projectId || !row.projectId || row.projectId === filter.projectId) &&
      (!filter.kind || row.kind === filter.kind),
  );
}
