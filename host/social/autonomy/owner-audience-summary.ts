import type { SocialApprovalSummary } from "../../../src/features/notifications/model/socialApprovalDetails";
import type { CaptureRule, SocialList } from "../../../src/features/social/model/audience";
import type { AutonomyPolicy } from "../../../src/features/social/model/autonomy";
import type { Sequence } from "../../../src/features/social/model/outreach";
import {
  SOCIAL_PLATFORM_NAMES,
  type SocialPlatform,
} from "../../../src/features/social/model/social";
import {
  parseCaptureFilter,
  parseCaptureSource,
  parseCaptureAction,
  parseFilter,
} from "../audience/audience-validation";
import { CHANNEL_ACTION } from "../outreach/outreach-input";

export type Sender = {
  id: string;
  name?: string;
  from?: string;
  platform: SocialPlatform | "email";
  levels: AutonomyPolicy["levels"];
  workingHours?: AutonomyPolicy["workingHours"];
  grants: unknown;
};
const sources: Record<string, string> = {
  own_post_comments: "Comments on your posts",
  own_post_likes: "Likes on your posts",
  own_post_shares: "Shares of your posts",
  mentions: "Mentions",
  dm_senders: "Direct messages",
  followers: "Followers",
  keyword: "Keyword search",
  hashtag: "Hashtag search",
  account_commenters: "Comments on another account",
};
const titles: Record<string, string> = {
  "lists.save": "Save a list",
  "lists.addMembers": "Add people to a list",
  "audience.collect": "Collect people once",
  "captureRules.save": "Save a collect rule",
  "captureRules.delete": "Delete a collect rule",
  "sequences.save": "Save a message series",
  "sequences.start": "Start a message series",
  "sequences.resume": "Resume a message series",
};
const permissions: Record<string, string> = {
  read: "Read account activity",
  draft: "Create drafts",
  comment: "Post comments",
  message: "Send messages",
};

/** The owner sees only names, decisions and effective changes. The exact text stays in the reviewed steps. */
export function audienceSummary(
  action: string,
  input: Record<string, unknown>,
  data: {
    projects: Map<string, string>;
    postLabel?: string;
    senders: Map<string, Sender>;
    list?: SocialList;
    rule?: CaptureRule;
    sequence?: Sequence;
    before: number;
    after: number;
    added: number;
    removed: number;
    collected?: number;
    comments: number;
    people: SocialApprovalSummary["people"];
    enrollments?: {
      active: number;
      added: number;
      suppressed: number;
      scheduled: SocialApprovalSummary["timing"];
      resumeExistingOnly: boolean;
      stopExistingEnrollments?: boolean;
    };
  },
): SocialApprovalSummary {
  const { projects, senders, sequence, rule, list, enrollments } = data;
  const facts: SocialApprovalSummary["facts"] = [];
  function fact(label: string, value: unknown, translate = false) {
    if (value !== undefined && value !== null && value !== "")
      facts.push({ label, value: String(value), ...(translate ? { translate: true } : {}) });
  }
  const account = (id: string) => {
    const sender = senders.get(id);
    if (!sender?.name && !sender?.from) throw new Error("A sending account has no display name.");
    return sender.platform === "email"
      ? [sender.name, sender.from].filter(Boolean).join(" · ")
      : sender.name + " · " + SOCIAL_PLATFORM_NAMES[sender.platform];
  };
  const saveList = action === "lists.save",
    saveRule = action === "captureRules.save",
    capture = action.startsWith("captureRules.");
  const saveSeries = action === "sequences.save";
  fact("Project", [...projects.values()].join(", "));
  if (sequence) fact("Message series", sequence.name);
  if (capture) fact("Collect rule", saveRule ? input.name : rule?.name);
  fact("List", saveList ? input.name : list?.name);
  if (saveList) {
    fact(
      "Membership",
      input.kind === "dynamic" ? "Matches a filter" : "Added by hand or by rules",
      true,
    );
    const filter = parseFilter(input.filter);
    fact("Tags", filter.tags?.join(", "));
    fact("Language", filter.language);
    fact("Platforms", filter.platforms?.map((p) => SOCIAL_PLATFORM_NAMES[p]).join(", "));
    fact("Stages", filter.stages?.map((v) => v.replaceAll("_", " ")).join(", "));
    fact("Minimum score", filter.minScore);
    fact("Search", filter.query);
    fact("Sources", filter.sources?.join(", "));
  }
  if (capture || action === "audience.collect") {
    const source = saveRule || !capture ? parseCaptureSource(input.source) : rule!.source;
    if (source.accountId) fact("Account", account(source.accountId));
    fact("Source", sources[source.kind], true);
    if ("handle" in source) fact("Handle", source.handle);
    if ("query" in source) fact("Search", source.query);
    if ("postRef" in source && source.postRef) fact("Post", data.postLabel ?? source.postRef);
    if (capture) {
      const filter = saveRule ? parseCaptureFilter(input.filter) : rule!.filter;
      fact("Keywords", filter.keywords?.join(", "));
      fact("Language", filter.language);
      fact("Minimum followers", filter.minFollowers);
      fact("Sentiment", filter.sentiment, true);
      const effect = saveRule ? parseCaptureAction(input.action) : rule?.action;
      if (effect?.kind === "tag") fact("Apply tag", effect.tag);
      fact(
        "When",
        action === "captureRules.delete"
          ? "Stop collecting and remove this rule"
          : input.enabled === true
            ? "Future matches only. Nobody is added now."
            : "Off until you turn it on",
        true,
      );
      if (effect?.kind === "enroll" && action !== "captureRules.delete")
        fact(
          "Next action",
          sequence?.status === "active"
            ? "Add matches to the series while it is running."
            : sequence?.status === "paused"
              ? "The series is paused. Matches join the list only. Start the series to include them. Resuming skips them."
              : "Matches join the list only. Start the series to include them.",
          true,
        );
    } else {
      fact("People collected", data.collected);
      if (
        source.kind === "own_post_comments" ||
        source.kind === "account_commenters" ||
        data.comments
      )
        fact("Comments", data.comments);
    }
  }
  if (saveList || action === "lists.addMembers" || (action === "audience.collect" && list)) {
    fact("Before", data.before);
    fact("Added", data.added);
    fact("Removed", data.removed);
    fact("After", data.after);
  }
  if (enrollments) {
    if (saveSeries) fact("Sending", "No messages sent on save", true);
    else {
      fact("Recipients", enrollments.active + enrollments.added - enrollments.suppressed);
      if (action === "sequences.resume") fact("Enrollment", "Existing recipients only", true);
      if (enrollments.suppressed) fact("Excluded", enrollments.suppressed);
    }
    if (enrollments.stopExistingEnrollments)
      fact("Existing recipients", "Stop their remaining messages", true);
  }
  if (sequence) {
    fact("Hourly limit", sequence.pacing.perHour);
    fact("Daily limit", sequence.pacing.perDay);
    if (sequence.pacing.warmupDays) fact("Warm-up days", sequence.pacing.warmupDays);
  }
  return {
    version: 1,
    action,
    title: titles[action] ?? (input.enabled ? "Turn on a collect rule" : "Turn off a collect rule"),
    facts,
    people: data.people,
    timing: saveSeries ? [] : (enrollments?.scheduled ?? []),
    messages:
      sequence?.steps.map((step) => {
        const sender = senders.get(step.accountId!)!;
        return {
          account: account(step.accountId!),
          channel: step.channel,
          delayHours: step.delayHours,
          personalize: step.personalize,
          level: sender.levels[CHANNEL_ACTION[step.channel]] ?? "suggest",
          hours: sender.workingHours,
        };
      }) ?? [],
    access: ((input.access ?? []) as { accountId: string; projectId: string; add: string[] }[]).map(
      (grant) => ({
        project: projects.get(grant.projectId)!,
        account: account(grant.accountId),
        permissions: grant.add.map((p) => permissions[p]),
      }),
    ),
  };
}
