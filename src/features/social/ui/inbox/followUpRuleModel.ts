import {
  FIRST_COMMENT_RECONNECT,
  FIRST_COMMENT_UNSUPPORTED,
  FIRST_COMMENT_X_PRODUCT,
  firstCommentSupport,
} from "../../../../integrations/social/first-comment";
import { accountPostMetrics, canRepostOwnPost } from "../../../../integrations/social/post-metrics";
import { formatNumber, t } from "../../../../shared/i18n";
import type { BoostRule, BoostRuleSaveInput, PostMetric } from "../../model/publishingKit";
import type { SocialAccount } from "../../model/social";

/** What the owner types; numbers stay text until they are saved. */
export type FollowUpForm = {
  accountId: string;
  projectId: string;
  metric: PostMetric;
  threshold: string;
  action: BoostRule["action"]["kind"];
  text: string;
  windowDays: string;
};

export const MAX_THRESHOLD = 1_000_000_000;
export const MAX_WINDOW_DAYS = 30;
export const MAX_COMMENT_LENGTH = 10_000;

export function metricText(metric: PostMetric): string {
  switch (metric) {
    case "views":
      return t("Views");
    case "reach":
      return t("Reach");
    case "impressions":
      return t("Impressions");
    case "likes":
      return t("Likes");
    case "comments":
      return t("Comments");
    case "shares":
      return t("Shares");
  }
}

function commentIssue(account: SocialAccount): string | undefined {
  const issue = firstCommentSupport(account);
  switch (issue) {
    case FIRST_COMMENT_UNSUPPORTED:
      return t("This platform or connection cannot comment on its own posts.");
    case FIRST_COMMENT_RECONNECT:
      return t("Reconnect this account with permission to comment on its own posts.");
    case FIRST_COMMENT_X_PRODUCT:
      return t("Turn on a paid X API product for this account first.");
    default:
      return issue;
  }
}

function repostIssue(account: SocialAccount): string | undefined {
  if (!canRepostOwnPost(account))
    return t("This platform or connection cannot repost its own posts.");
  return account.platform === "x" && !account.xApiProduct
    ? t("Turn on a paid X API product for this account first.")
    : undefined;
}

/** Why the account cannot carry out this action, for the reasons the Host would refuse it. */
export const followUpActionIssue = (
  account: SocialAccount,
  action: FollowUpForm["action"],
): string | undefined => (action === "repost" ? repostIssue(account) : commentIssue(account));

/** Why the account cannot have a rule at all: no numbers to watch, or nothing it could do. */
export const followUpAccountIssue = (account: SocialAccount): string | undefined =>
  accountPostMetrics(account).length
    ? repostIssue(account) && commentIssue(account)
    : t("This account has no official post metrics, so a rule cannot run.");

export function emptyFollowUpForm(
  accounts: readonly SocialAccount[],
  projectId?: string,
): FollowUpForm {
  const account = accounts.find((item) => !followUpAccountIssue(item));
  return {
    accountId: account?.id ?? "",
    projectId: projectId ?? Object.keys(account?.grants ?? {})[0] ?? "",
    // Every platform with post metrics reports likes.
    metric: "likes",
    threshold: "",
    action: account && commentIssue(account) ? "repost" : "comment",
    text: "",
    windowDays: "7",
  };
}

export const followUpFormOf = (rule: BoostRule): FollowUpForm => ({
  accountId: rule.accountId,
  projectId: rule.projectId,
  metric: rule.metric,
  threshold: String(rule.threshold),
  action: rule.action.kind,
  text: rule.action.kind === "comment" ? rule.action.text : "",
  windowDays: String(rule.windowDays),
});

const wholeBetween = (value: string, maximum: number): number | undefined => {
  const number = value.trim() ? Number(value) : Number.NaN;
  return Number.isInteger(number) && number >= 1 && number <= maximum ? number : undefined;
};

/** The exact `boosts.save` input, or what is still missing. */
export function followUpInput(
  name: string,
  form: FollowUpForm,
  accounts: readonly SocialAccount[],
  id?: string,
): { input: BoostRuleSaveInput } | { blocker: string } {
  if (!name.trim()) return { blocker: t("Enter a name for the rule.") };
  const account = accounts.find((item) => item.id === form.accountId);
  if (!account) return { blocker: t("Choose an account.") };
  const issue = followUpAccountIssue(account) ?? followUpActionIssue(account, form.action);
  if (issue) return { blocker: issue };
  if (!form.projectId) return { blocker: t("Choose a project first.") };
  const grants = account.grants[form.projectId] ?? [];
  if (!grants.includes("publish") || !grants.includes("comment"))
    return {
      blocker: t("The project needs publication and comment permission for this account."),
    };
  if (!accountPostMetrics(account).includes(form.metric))
    return { blocker: t("This platform does not report this number.") };
  const threshold = wholeBetween(form.threshold, MAX_THRESHOLD);
  if (threshold === undefined)
    return {
      blocker: t("Enter a whole number between {p0} and {p1}.", {
        p0: formatNumber(1),
        p1: formatNumber(MAX_THRESHOLD),
      }),
    };
  const windowDays = wholeBetween(form.windowDays, MAX_WINDOW_DAYS);
  if (windowDays === undefined)
    return {
      blocker: t("Enter between {p0} and {p1} days.", {
        p0: formatNumber(1),
        p1: formatNumber(MAX_WINDOW_DAYS),
      }),
    };
  const text = form.text.trim();
  if (form.action === "comment" && !text) return { blocker: t("Write the comment to send.") };
  return {
    input: {
      ...(id ? { id } : {}),
      name: name.trim(),
      projectId: form.projectId,
      accountId: account.id,
      metric: form.metric,
      threshold,
      action: form.action === "comment" ? { kind: "comment", text } : { kind: "repost" },
      windowDays,
    },
  };
}

export const followUpTriggerText = (rule: Pick<BoostRule, "metric" | "threshold">): string =>
  t("When a post reaches {p0} ({p1})", {
    p0: formatNumber(rule.threshold),
    p1: metricText(rule.metric),
  });

export const followUpActionText = (rule: Pick<BoostRule, "action">): string =>
  rule.action.kind === "repost" ? t("Reposts the post") : t("Comments on the post");
