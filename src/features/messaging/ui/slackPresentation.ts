import { t } from "../../../shared/i18n";
import { threadPreview, type MessageFilters } from "../model/messageThreads";
import type {
  MessageThread,
  MessagingAccount,
  MessagingProvider,
  ThreadMessage,
} from "../model/messagingTypes";

export type SlackConversationKind = "channel" | "dm" | "group_dm";
export type SlackScopeFilter = "all" | "channels" | "dms";

export type SlackListEntry =
  | { kind: "section"; id: "channels" | "dms"; count: number }
  | { kind: "thread"; thread: MessageThread };

const SLACK_CHANNEL_ID = /^C[A-Z0-9]{8,}$/;
const SLACK_DM_ID = /^D[A-Z0-9]{8,}$/;

/**
 * Classifies a Slack conversation from native thread data (where titles are `#channel`,
 * person names, or comma-separated group DM names and `participants` may be empty).
 */
export function classifySlackConversation(
  thread: Pick<MessageThread, "id" | "title" | "participants">,
): SlackConversationKind {
  const title = thread.title.trim();
  if (title.startsWith("#")) return "channel";
  if (SLACK_CHANNEL_ID.test(thread.id)) return "channel";
  if (SLACK_DM_ID.test(thread.id)) return "dm";
  if (title === "Group message") return "group_dm";
  if (thread.participants.length > 1) return "group_dm";
  const commaParts = title
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (commaParts.length > 1) return "group_dm";
  return "dm";
}

export function matchesSlackScope(
  thread: Pick<MessageThread, "id" | "title" | "participants">,
  scope: SlackScopeFilter,
): boolean {
  if (scope === "all") return true;
  const kind = classifySlackConversation(thread);
  return scope === "channels" ? kind === "channel" : kind !== "channel";
}

export function slackConversationKindLabel(kind: SlackConversationKind): string {
  switch (kind) {
    case "channel":
      return t("Channel");
    case "dm":
      return t("Direct message");
    case "group_dm":
      return t("Group message");
  }
}

export function formatSlackWorkspaceLabel(
  account: Pick<MessagingAccount, "label" | "identity">,
): string {
  const label = account.label.trim();
  const identity = account.identity.trim();
  if (label && identity && label !== identity) return `${label}, ${identity}`;
  return label || identity || t("Slack workspace");
}

export function slackWorkspaceShortLabel(
  account: Pick<MessagingAccount, "label" | "identity">,
): string {
  return account.label.trim() || account.identity.trim() || t("Slack workspace");
}

function normalizedName(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

/**
 * Returns non-empty, unique participant names that add context beyond the conversation title
 * (for example, omitting a 1:1 DM's single participant when it repeats the heading).
 */
export function slackDisplayParticipants(
  thread: Pick<MessageThread, "title" | "participants">,
): string[] {
  const titleKey = normalizedName(thread.title);
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const participant of thread.participants) {
    const trimmed = participant.trim();
    if (!trimmed) continue;
    const key = normalizedName(trimmed);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(trimmed);
  }
  if (unique.length === 0) return [];
  if (unique.length === 1 && normalizedName(unique[0]) === titleKey) return [];
  if (normalizedName(unique.join(", ")) === titleKey) return [];
  return unique;
}

/**
 * Uses explicit thread participants when available, and otherwise derives recent inbound senders
 * from loaded messages so native Slack threads (whose list summary has no participants) still show
 * active people in the header.
 */
export function slackActiveParticipants(
  thread: Pick<MessageThread, "title" | "participants">,
  messages: readonly ThreadMessage[] | null | undefined,
  max = 3,
): string[] {
  const explicit = slackDisplayParticipants(thread);
  if (explicit.length > 0 || !messages || messages.length === 0) return explicit;
  const titleKey = normalizedName(thread.title);
  const derived: string[] = [];
  const seen = new Set<string>();
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.outbound) continue;
    const author = message.author.trim();
    if (!author) continue;
    const key = normalizedName(author);
    if (key === titleKey || seen.has(key)) continue;
    seen.add(key);
    derived.push(author);
    if (derived.length >= max) break;
  }
  return derived;
}

/** Readable single-line preview for Slack rows, unwrapping bare `<https://...>` link tokens. */
export function slackPreviewText(thread: MessageThread): string {
  const preview = threadPreview(thread).replace(/<(https?:\/\/[^>\s]+)>/g, "$1");
  return preview === thread.title.trim() ? "" : preview;
}

/**
 * Applies Slack workspace visibility, Channels/DMs scope, and case-insensitive search across
 * title (with or without `#`), preview, participants, and workspace name.
 */
export function filterSlackThreads(
  threads: readonly MessageThread[],
  filters: MessageFilters,
  search: string,
  scope: SlackScopeFilter,
  accounts: readonly MessagingAccount[],
): MessageThread[] {
  const hiddenAccounts = new Set(filters.hiddenAccountIds);
  const workspaceTerms = new Map(
    accounts.map((account) => [account.id, `${account.label}\n${account.identity}`]),
  );
  const terms = search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return threads.filter((thread) => {
    if (hiddenAccounts.has(thread.accountId)) return false;
    if (!matchesSlackScope(thread, scope)) return false;
    if (terms.length === 0) return true;
    const title = thread.title.trim();
    const bareTitle = title.startsWith("#") ? title.slice(1) : title;
    const haystack = [
      title,
      bareTitle,
      slackPreviewText(thread),
      ...thread.participants,
      workspaceTerms.get(thread.accountId) ?? "",
    ]
      .join("\n")
      .toLocaleLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

/**
 * Groups channels above direct messages when both appear under the `all` view so users can scan
 * channels vs DMs at a glance without losing recency order within each group.
 */
export function groupSlackThreads(
  threads: readonly MessageThread[],
  scope: SlackScopeFilter,
): SlackListEntry[] {
  if (scope !== "all") return threads.map((thread) => ({ kind: "thread", thread }));
  const channels: MessageThread[] = [];
  const dms: MessageThread[] = [];
  for (const thread of threads) {
    if (classifySlackConversation(thread) === "channel") channels.push(thread);
    else dms.push(thread);
  }
  if (channels.length === 0 || dms.length === 0)
    return threads.map((thread) => ({ kind: "thread", thread }));
  return [
    { kind: "section", id: "channels", count: channels.length },
    ...channels.map((thread): SlackListEntry => ({ kind: "thread", thread })),
    { kind: "section", id: "dms", count: dms.length },
    ...dms.map((thread): SlackListEntry => ({ kind: "thread", thread })),
  ];
}

/** Display order of Slack threads matching `groupSlackThreads`, so default selection lands on the first row. */
export function orderSlackThreads(
  threads: readonly MessageThread[],
  scope: SlackScopeFilter,
): MessageThread[] {
  if (scope !== "all") return [...threads];
  const channels: MessageThread[] = [];
  const dms: MessageThread[] = [];
  for (const thread of threads) {
    if (classifySlackConversation(thread) === "channel") channels.push(thread);
    else dms.push(thread);
  }
  return channels.length > 0 && dms.length > 0 ? [...channels, ...dms] : [...threads];
}

const SLACK_SETUP_ERROR_PATTERN =
  /sign-in expired|reconnect|bot token|missing.*scope|oauth|invalid_auth|token_revoked|not_authed|not a member|\/invite/i;
const EMAIL_SETUP_ERROR_PATTERN =
  /sign-in expired|reconnect|rejected the sign-in|xoauth2|oauth|credentials are missing|password sign-in|app password|authenticationfailed|invalid credentials|login failed|\b535\b/i;
const DISCORD_SETUP_ERROR_PATTERN =
  /bot token|cannot read channel|cannot post in channel|no longer in the account|channel .* was not found|not have permission|reconnect|credentials are missing/i;
const TEAMS_SETUP_ERROR_PATTERN =
  /sign-in expired|reconnect|sign in with microsoft|denied access|grant consent|chat\.readwrite|credentials are missing/i;

/** Whether a Slack error points to credentials, scopes, or workspace setup that Settings can fix. */
export function isSlackSetupError(error: string | null | undefined): boolean {
  return Boolean(error && SLACK_SETUP_ERROR_PATTERN.test(error));
}

/** Whether a messaging provider error points to credentials, permissions, or account setup that Settings can fix. */
export function isMessagingSetupError(
  provider: MessagingProvider,
  error: string | null | undefined,
): boolean {
  if (!error) return false;
  switch (provider) {
    case "slack":
      return isSlackSetupError(error);
    case "email":
      return EMAIL_SETUP_ERROR_PATTERN.test(error);
    case "discord":
      return DISCORD_SETUP_ERROR_PATTERN.test(error);
    case "teams":
      return TEAMS_SETUP_ERROR_PATTERN.test(error);
  }
}
