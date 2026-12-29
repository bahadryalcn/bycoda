import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import { useSyncExternalStore } from "react";
import { t } from "../../../shared/i18n";
import { currentReplyDrafts, draftDestination, otherCommentDestination } from "./socialReply";
import type { SocialAccountRequest } from "./accountRequests";
import type { NeedsHumanItem } from "./socialActions";
import type { SocialClient } from "./socialClient";
import type {
  Capability,
  SocialAccount,
  SocialContact,
  SocialDraft,
  SocialJob,
  SocialPlatform,
  SocialReplyReplacement,
  SocialThread,
} from "./social";

const excerpt = (text: string, max = 72) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return truncateGraphemes(flat, max);
};

export type PlatformRequestSource =
  | "facebook"
  | "instagram"
  | "instagram_comments"
  | "youtube"
  | "snapchat"
  | "tiktok";

export type PendingPlatformRequest = {
  moderation?: import("./instagramModeration").InstagramModerationReview;
  operation?: import("./youtubeManagement").YouTubeOperation;
  id: string;
  accountId: string;
  platform: SocialPlatform;
  source: PlatformRequestSource;
  summary: string;
  at: number;
};

export type AccountAttentionCheck = (input: {
  account: SocialAccount;
  capabilities: readonly Pick<Capability, "status">[];
  needsHuman: boolean | undefined;
  now: number;
}) => { needsYou: boolean; status: "ok" | "warn" | "error"; text: string };

export type NeedsYouItem =
  | {
      kind: "browser_check";
      id: string;
      at: number;
      priority: 0;
      tone: "warning";
      accountId: string;
      /** Absent until the accounts were read; the row then names only the platform. */
      accountName?: string;
      platform: SocialPlatform;
      item: NeedsHumanItem;
    }
  | {
      kind: "failed_send";
      id: string;
      at: number;
      priority: 1;
      tone: "danger";
      accountId: string;
      accountName: string;
      platform?: SocialPlatform;
      job: SocialJob;
      excerpt: string;
      reason: string;
    }
  | {
      kind: "uncertain_send";
      id: string;
      at: number;
      priority: 1;
      tone: "warning";
      accountId: string;
      accountName: string;
      platform?: SocialPlatform;
      job: SocialJob;
      excerpt: string;
      reason: string;
    }
  | {
      kind: "held_job";
      id: string;
      at: number;
      priority: 2;
      tone: "warning";
      accountId: string;
      accountName: string;
      platform?: SocialPlatform;
      job: SocialJob;
      draft?: SocialDraft;
      excerpt: string;
    }
  | {
      kind: "reply_draft";
      id: string;
      at: number;
      priority: 2;
      tone: "warning";
      accountId: string;
      accountName: string;
      platform?: SocialPlatform;
      draft: SocialDraft;
      contactName?: string;
      recipientHandle?: string;
      excerpt: string;
    }
  | {
      kind: "account_request";
      id: string;
      at: number;
      priority: 3;
      tone: "warning";
      platform: SocialPlatform;
      request: SocialAccountRequest;
    }
  | {
      kind: "platform_request";
      request: PendingPlatformRequest;
      id: string;
      at: number;
      priority: 3;
      tone: "warning";
      accountId: string;
      accountName: string;
      platform: SocialPlatform;
      source: PlatformRequestSource;
      summary: string;
    }
  | {
      kind: "account_attention";
      id: string;
      at: number;
      priority: 4;
      tone: "danger" | "warning";
      account: SocialAccount;
      statusText: string;
    };

export type NeedsYouResult = {
  /** Every concrete row waiting for the person. Badge count MUST equal `items.length`. */
  items: NeedsYouItem[];
};

/**
 * Maps exact fixed Host job-error messages to short, translated reasons safe to show directly on
 * a row. Unknown or raw provider text (codes, JSON, stack traces, untranslated English messages)
 * returns `undefined` so it stays behind `ErrorDetails`.
 */
export function knownJobErrorReason(error: string | undefined): string | undefined {
  const raw = error?.trim();
  if (!raw) return undefined;
  switch (raw) {
    case "OAuth token expired or revoked. Reconnect the account.":
    case "OAuth token expired.":
    case "Account credentials expired.":
    case "Credentials expired.":
    case "Browser session expired.":
      return t("Account connection expired. Reconnect the account.");
    case "Platform permissions or account role do not allow this operation.":
      return t("Account permissions do not allow this.");
    case "Platform rate limit reached.":
      return t("Platform rate limit reached. Try again later.");
    case "Platform accepted the media and is processing it. Awaiting publication confirmation.":
      return t("Platform is still processing the media.");
    case "This content or operation is unsupported by the platform adapter.":
      return t("This platform does not support this action.");
    case "Comments are disabled on the target YouTube video.":
      return t("Comments are disabled on this video.");
    case "Human verification is required in the browser. The job is waiting for you.":
    case "A person must complete a verification step in the browser.":
      return t("Waiting for you in the browser.");
    case "The page did not match the expected layout. A person must check it.":
      return t("The page did not match what was expected. Check it before retrying.");
    case "Platform outcome is uncertain. Review before another send.":
    case "Send outcome requires review.":
    case "Telegram delivery receipt is unknown. Review before another send.":
      return t("Delivery could not be confirmed. Do not resend blindly.");
    case "Platform rejected the request. Check content and account access.":
      return t("The platform rejected the send. Check the content and account access.");
    case "Contact opted out.":
      return t("This person opted out of messages.");
    case "Daily publication limit reached.":
      return t("Daily posting limit reached.");
    case "Cancelled by user/session.":
      return t("Cancelled.");
    case "Execution stopped.":
      return t("Sending was stopped.");
    default:
      return undefined;
  }
}

function uncertainReasonText(job: SocialJob): string {
  switch (job.reviewReason) {
    case "retry_exhausted":
      return t("Stopped after repeated attempts. Review before retrying.");
    case "needs_human":
      return t("Waiting for you in the browser.");
    default:
      return (
        knownJobErrorReason(job.error) ??
        t("Delivery could not be confirmed. Do not resend blindly.")
      );
  }
}

/**
 * Client-scoped dismissed reply drafts. Shared between Inbox and Overview so dismissing a waiting
 * draft in either screen hides it in both for this retained Host without leaking across Hosts.
 */
type DismissedStore = {
  ids: ReadonlySet<string>;
  listeners: Set<() => void>;
};
const dismissedByClient = new WeakMap<SocialClient, DismissedStore>();
const EMPTY_DISMISSED: ReadonlySet<string> = new Set();

function dismissedStore(client: SocialClient): DismissedStore {
  let store = dismissedByClient.get(client);
  if (!store) {
    store = { ids: new Set(), listeners: new Set() };
    dismissedByClient.set(client, store);
  }
  return store;
}

export function dismissReplyDraft(client: SocialClient, draftId: string): void {
  const store = dismissedStore(client);
  if (store.ids.has(draftId)) return;
  const next = new Set(store.ids);
  next.add(draftId);
  store.ids = next;
  for (const listener of store.listeners) listener();
}

export function useDismissedReplyDrafts(client: SocialClient): ReadonlySet<string> {
  const store = dismissedStore(client);
  return useSyncExternalStore(
    (listener) => {
      store.listeners.add(listener);
      return () => {
        store.listeners.delete(listener);
      };
    },
    () => store.ids,
    () => EMPTY_DISMISSED,
  );
}

export type ReplyDraftEligibilityOptions = {
  projectId?: string;
  dismissed?: ReadonlySet<string>;
  jobs?: readonly SocialJob[];
  threads?: ReadonlyMap<string, SocialThread>;
};

/**
 * The single eligibility rule shared by Inbox and Overview "Needs you" for waiting reply drafts.
 * A draft is waiting only when it is an unapproved, non-dismissed, non-rule, text-only AI/system
 * reply draft whose generation finished, not already sent/queued/cancelled by a job, and matching
 * the thread's latest inbound message when thread context is available.
 */
export function isPendingReplyDraft(
  draft: SocialDraft,
  options: ReplyDraftEligibilityOptions = {},
): boolean {
  const { projectId, dismissed, jobs, threads } = options;
  if (
    !draft.threadId ||
    draft.kind !== "reply" ||
    draft.approvedAt != null ||
    draft.approval ||
    draft.ruleId ||
    draft.media?.length ||
    draft.facebookPrivateReply ||
    draft.instagramPrivateReply ||
    !draft.text.trim() ||
    dismissed?.has(draft.id) ||
    (draft.generation && draft.generation.status !== "completed") ||
    (!draft.reviewReason && !draft.generation && !draft.inboundEventId && !draft.factIds.length) ||
    (projectId && draft.projectId !== projectId)
  ) {
    return false;
  }
  if (
    jobs?.some(
      (job) =>
        sameReplyDestination(job, draft) &&
        (job.status === "succeeded" ||
          job.status === "queued" ||
          job.status === "running" ||
          (job.status === "cancelled" && job.draftId === draft.id)),
    )
  ) {
    return false;
  }
  const thread = threads?.get(draft.threadId);
  if (thread) {
    if (
      draft.accountId !== thread.accountId ||
      draft.projectId !== thread.projectId ||
      draft.contactId !== thread.contactId
    ) {
      return false;
    }
    if (draft.inboundEventId) {
      const lastInbound = thread.events.filter((event) => event.direction === "inbound").pop();
      if (lastInbound?.id !== draft.inboundEventId) return false;
    }
  }
  return true;
}

/**
 * Whether a waiting reply draft can be approved directly (without editing in Inbox first).
 * Matches Inbox's ReplyBox send gate: any `reviewReason` requires editing before sending.
 */
export function canApproveReplyDraft(
  draft: SocialDraft,
  options: ReplyDraftEligibilityOptions = {},
): boolean {
  return isPendingReplyDraft(draft, options) && !draft.reviewReason;
}

/** Keep channels independent even if they target the very same comment. */
function pendingRepliesByDestination(
  drafts: readonly SocialDraft[],
  options: ReplyDraftEligibilityOptions,
): Map<string, SocialDraft> {
  const pending = new Map<string, SocialDraft>();
  for (const draft of drafts) {
    if (!isPendingReplyDraft(draft, options)) continue;
    const key = draftDestination(draft);
    const previous = pending.get(key);
    if (!previous || draft.createdAt > previous.createdAt) pending.set(key, draft);
  }
  return pending;
}

/** Inbox has one public composer per thread. ReplyBox rechecks the latest inbound event. */
export function pendingReplyDraftsByThread(
  drafts: readonly SocialDraft[],
  options: ReplyDraftEligibilityOptions = {},
): Map<string, SocialDraft> {
  const byThread = new Map<string, SocialDraft>();
  for (const draft of pendingRepliesByDestination(drafts, options).values()) {
    const previous = byThread.get(draft.threadId!);
    if (!previous || draft.createdAt > previous.createdAt) byThread.set(draft.threadId!, draft);
  }
  return byThread;
}

/** Match the same destination the Host locks across separately authored drafts. */
export function sameReplyDestination(job: SocialJob, draft: SocialDraft) {
  if (job.draftId === draft.id) return true;
  if (!draft.threadId || !draft.inboundEventId) return false;
  return job.dedupeKey === draftDestination(draft);
}

/** Only the Host can identify which earlier cancellations this approval acknowledges. */
export function recoverableReply(
  draft: SocialDraft,
  thread: SocialThread | undefined,
  drafts: readonly SocialDraft[],
  jobs: readonly SocialJob[],
  replacement?: SocialReplyReplacement,
  otherReplyOperationId?: string,
): boolean {
  const last = thread?.events[thread.events.length - 1];
  const current = replacement?.id === draft.id && replacement.approvedAt === draft.approvedAt;
  const acknowledged = current ? new Set(replacement.cancellations) : undefined;
  // Workspace previews contain one event. An outbound event is evidence only
  // when its operation delivered the other channel of this very comment.
  const matchesEvent =
    last?.direction === "inbound"
      ? last.id === draft.inboundEventId
      : thread?.kind === "comment" &&
        !!last?.id &&
        (last.id === otherReplyOperationId ||
          jobs.some(
            (job) =>
              job.kind === "reply" &&
              job.status === "succeeded" &&
              job.operationId === last.id &&
              job.accountId === draft.accountId &&
              job.dedupeKey === otherCommentDestination(draft),
          ));
  return (
    draft.kind === "reply" &&
    draft.approvedAt != null &&
    !!draft.inboundEventId &&
    !draft.approval &&
    !draft.ruleId &&
    !draft.reviewReason &&
    (!draft.generation || draft.generation.status === "completed") &&
    !!thread &&
    thread.id === draft.threadId &&
    thread.accountId === draft.accountId &&
    thread.projectId === draft.projectId &&
    thread.contactId === draft.contactId &&
    matchesEvent &&
    !drafts.some(
      (other) =>
        other.id !== draft.id &&
        other.accountId === draft.accountId &&
        other.kind === "reply" &&
        draftDestination(other) === draftDestination(draft) &&
        (other.createdAt > draft.createdAt || (!current && other.createdAt === draft.createdAt)),
    ) &&
    !jobs.some(
      (job) =>
        sameReplyDestination(job, draft) &&
        !(job.status === "cancelled" && acknowledged?.has(job.id)),
    )
  );
}

/**
 * The name to show for an account. Only a list that was read can say that an account was removed,
 * so `accounts` is undefined until then and so is the name.
 */
export function accountName(
  accounts: readonly Pick<SocialAccount, "id" | "name">[] | undefined,
  accountId: string,
): string | undefined {
  if (!accounts) return undefined;
  return accounts.find((account) => account.id === accountId)?.name ?? t("Removed account");
}

/**
 * Builds the exact row-for-row "Needs you" list for Overview. Every entry corresponds to one
 * rendered row with its own action, so the header badge count always equals the visible rows.
 */
export function buildNeedsYou(input: {
  /** Undefined until the accounts were read. */
  accounts: readonly SocialAccount[] | undefined;
  capabilities: Readonly<Record<string, readonly Capability[]>>;
  jobs: readonly SocialJob[];
  drafts: readonly SocialDraft[];
  recoveryReady?: boolean;
  currentReplyDraftIds?: readonly string[];
  replyReplacements?: readonly SocialReplyReplacement[];
  contacts?: readonly SocialContact[];
  threads?: readonly SocialThread[];
  projectId?: string;
  dismissedDraftIds?: ReadonlySet<string>;
  needsHuman: readonly NeedsHumanItem[];
  needsHumanKnown: boolean;
  accountRequests: readonly SocialAccountRequest[];
  platformRequests?: readonly PendingPlatformRequest[];
  checkAccount: AccountAttentionCheck;
  now?: number;
}): NeedsYouResult {
  const {
    capabilities,
    jobs,
    drafts,
    contacts = [],
    threads = [],
    projectId,
    dismissedDraftIds,
    needsHuman,
    needsHumanKnown,
    accountRequests,
    platformRequests = [],
    checkAccount,
    now = Date.now(),
  } = input;

  const accounts = input.accounts ?? [];
  const accountsById = new Map(accounts.map((account) => [account.id, account]));
  const contactsById = new Map(contacts.map((contact) => [contact.id, contact]));
  const threadsById = new Map(threads.map((thread) => [thread.id, thread]));
  const draftsById = new Map(drafts.map((draft) => [draft.id, draft]));
  const nameOf = (accountId: string) =>
    accountName(input.accounts, accountId) ?? t("Unknown account");
  const platformOf = (accountId: string) => accountsById.get(accountId)?.platform;
  const items: NeedsYouItem[] = [];
  const humanAccountIds = new Set<string>();
  const coveredDraftIds = new Set<string>();
  const draftEligibility: ReplyDraftEligibilityOptions = {
    projectId,
    dismissed: dismissedDraftIds,
    jobs,
    threads: threadsById,
  };

  for (const item of needsHuman) {
    humanAccountIds.add(item.accountId);
    items.push({
      kind: "browser_check",
      id: `human:${item.id}`,
      at: item.at,
      priority: 0,
      tone: "warning",
      accountId: item.accountId,
      accountName: accountName(input.accounts, item.accountId),
      platform: item.platform,
      item,
    });
  }

  for (const job of jobs) {
    if (job.status === "failed") {
      items.push({
        kind: "failed_send",
        id: `failed:${job.id}`,
        at: job.createdAt,
        priority: 1,
        tone: "danger",
        accountId: job.accountId,
        accountName: nameOf(job.accountId),
        platform: platformOf(job.accountId),
        job,
        excerpt: excerpt(job.payload.text) || t("Post without text"),
        reason: knownJobErrorReason(job.error) ?? t("The send failed."),
      });
    } else if (job.status === "review" && job.reviewReason === "awaiting_approval") {
      const candidateDraft = job.draftId ? draftsById.get(job.draftId) : undefined;
      const matchedDraft =
        candidateDraft &&
        candidateDraft.accountId === job.accountId &&
        candidateDraft.kind === job.kind &&
        candidateDraft.approvedAt == null &&
        !dismissedDraftIds?.has(candidateDraft.id) &&
        !candidateDraft.reviewReason &&
        (!candidateDraft.generation || candidateDraft.generation.status === "completed")
          ? candidateDraft
          : undefined;
      if (job.draftId) coveredDraftIds.add(job.draftId);
      if (matchedDraft) coveredDraftIds.add(matchedDraft.id);
      items.push({
        kind: "held_job",
        id: `held:${job.id}`,
        at: job.createdAt,
        priority: 2,
        tone: "warning",
        accountId: job.accountId,
        accountName: nameOf(job.accountId),
        platform: platformOf(job.accountId),
        job,
        ...(matchedDraft ? { draft: matchedDraft } : {}),
        excerpt: excerpt(job.payload.text) || t("Post without text"),
      });
    } else if (job.status === "review") {
      items.push({
        kind: "uncertain_send",
        id: `uncertain:${job.id}`,
        at: job.createdAt,
        priority: 1,
        tone: "warning",
        accountId: job.accountId,
        accountName: nameOf(job.accountId),
        platform: platformOf(job.accountId),
        job,
        excerpt: excerpt(job.payload.text) || t("Post without text"),
        reason: uncertainReasonText(job),
      });
    }
  }

  // Keep every draft available for exact held jobs, but only offer the Host's
  // current choice per destination in the pending and recovery lists.
  const candidates = currentReplyDrafts(drafts, input.currentReplyDraftIds);
  const replies = pendingRepliesByDestination(candidates, draftEligibility);
  if (input.recoveryReady) {
    const replacements = new Map(input.replyReplacements?.map((item) => [item.id, item]));
    for (const draft of candidates) {
      if (
        draft.threadId &&
        accountsById.has(draft.accountId) &&
        (!projectId || projectId === draft.projectId) &&
        !dismissedDraftIds?.has(draft.id) &&
        recoverableReply(
          draft,
          threadsById.get(draft.threadId),
          input.currentReplyDraftIds ? [] : drafts,
          jobs,
          replacements.get(draft.id),
        )
      ) {
        replies.set(draftDestination(draft), draft);
      }
    }
  }
  for (const draft of replies.values()) {
    if (coveredDraftIds.has(draft.id)) continue;
    const contact = draft.contactId ? contactsById.get(draft.contactId) : undefined;
    const text = excerpt(draft.text) || t("Draft without text");
    const audience =
      draft.instagramPrivateReply || draft.facebookPrivateReply
        ? t("Private")
        : draft.threadId && threadsById.get(draft.threadId)?.kind === "comment"
          ? t("Public")
          : undefined;
    items.push({
      kind: "reply_draft",
      id: `draft:${draft.id}`,
      at: draft.createdAt,
      priority: 2,
      tone: "warning",
      accountId: draft.accountId,
      accountName: nameOf(draft.accountId),
      platform: platformOf(draft.accountId),
      draft,
      ...(contact?.accountId === draft.accountId && contact?.name
        ? { contactName: contact.name, recipientHandle: contact.platformId }
        : {}),
      excerpt: audience ? `${audience} · ${text}` : text,
    });
  }

  for (const request of accountRequests) {
    if (request.status !== "pending") continue;
    items.push({
      kind: "account_request",
      id: `request:${request.id}`,
      at: request.createdAt,
      priority: 3,
      tone: "warning",
      platform: request.platform,
      request,
    });
  }

  for (const request of platformRequests) {
    items.push({
      kind: "platform_request",
      request,
      id: `platform:${request.source}:${request.accountId}:${request.id}`,
      at: request.at,
      priority: 3,
      tone: "warning",
      accountId: request.accountId,
      accountName: nameOf(request.accountId),
      platform: request.platform,
      source: request.source,
      summary: excerpt(request.summary, 96),
    });
  }

  for (const account of accounts) {
    // An open browser check already renders a dedicated browser_check row for this account.
    if (humanAccountIds.has(account.id)) continue;
    const result = checkAccount({
      account,
      capabilities: capabilities[account.id] ?? [],
      needsHuman: needsHumanKnown ? false : undefined,
      now,
    });
    if (!result.needsYou) continue;
    items.push({
      kind: "account_attention",
      id: `account:${account.id}`,
      at: account.createdAt,
      priority: 4,
      tone: result.status === "error" ? "danger" : "warning",
      account,
      statusText: result.text,
    });
  }

  items.sort((a, b) => a.priority - b.priority || b.at - a.at);
  return { items };
}
