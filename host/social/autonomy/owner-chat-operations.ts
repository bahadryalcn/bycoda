import { checkProposedAccess } from "../rules/rule-access";
import type { SocialProgram } from "../../../src/features/social/model/socialProgram";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  SOCIAL_PLATFORM_NAMES,
  type SocialAccount,
  type SocialThread,
} from "../../../src/features/social/model/social";
import type { SocialServiceApi } from "../core/social-service-api";
import type { SocialActionModule } from "../core/social-actions";
import { exact, sanitizeSocialError, str } from "../core/social-helpers";
import type { SocialPrincipal } from "../social";
import { hostFileFacts, newExportFile } from "./owner-file-actions";
import {
  audienceOperations,
  reviewAudienceOperation,
  type AudienceContext,
} from "./owner-audience-review";

/** The conversation that asks: a project conversation, or the global Assistant Room thread. */
export type OwnerChatSource = { principal: SocialPrincipal } | { roomThreadId: string };

/**
 * Asks the owner once, in the app, about the exact operations. No session mode or standing consent
 * answers it. The server composition supplies it; without it nothing owner-only can run from chat.
 */
export type OwnerChatApproval = (
  source: OwnerChatSource,
  review: { requestId: string; fields: Record<string, unknown> },
  authorized: () => Promise<boolean>,
) => Promise<boolean>;

type Input = Record<string, unknown>;
type Read = (action: string, input: Input) => Promise<unknown>;
type Operation = {
  /** Input fields, for the agent. */
  input: string;
  /** Values the Host adds, because the owner's answer is the confirmation they stand for. */
  confirm?: Input;
  /** The stored record the operation acts on. The owner sees it, and it must not change meanwhile. */
  subject?: (read: Read, input: Input) => Promise<unknown>;
  /** Binds the operation to the reviewed record. */
  bind?: (input: Input, subject: unknown) => Input;
  /** The result is a secret address: it reaches this conversation but no stored receipt. */
  secret?: true;
  /** Needs a confirmation ID; a repeated request must carry the same one. */
  intent?: true;
};

const rows = (value: unknown): Input[] => {
  const items = Array.isArray(value) ? value : (value as { items?: unknown } | undefined)?.items;
  return Array.isArray(items) ? (items as Input[]) : [];
};
/** The one row of an owner list that the operation names. */
const listed =
  (list: string, field = "id") =>
  async (read: Read, input: Input) => {
    const row = rows(await read(list, { accountId: input.accountId })).find(
      (item) => item.id === input[field],
    );
    if (!row) throw new Error("That item was not found. List the pending items again.");
    return row;
  };
const byId = (action: string) => (read: Read, input: Input) => read(action, { id: input.id });
const replyRule = async (read: Read, input: Input) => {
  const rule = rows(await read("automations.list", {})).find((item) => item.id === input.id);
  if (!rule) throw new Error("Reply rule not found.");
  return rule;
};
const bindVersion = (input: Input, subject: unknown) => ({
  ...input,
  expectedVersion: (subject as Input).version ?? 0,
});
async function reviewedSequence(read: Read, input: Input) {
  let cursor: string | undefined;
  do {
    const page = (await read("sequences.list", cursor ? { cursor } : {})) as {
      items: Input[];
      next?: string;
    };
    const sequence = page.items.find((row) => row.id === input.sequenceId);
    if (sequence) {
      const list = rows(await read("lists.list", {})).find((row) => row.id === sequence.listId);
      if (!list) throw new Error("List not found.");
      return { ...sequence, list };
    }
    cursor = page.next;
  } while (cursor);
  throw new Error("Message series not found.");
}
const campaign = async (read: Read, input: Input) =>
  ((await read("campaigns.preview", { id: input.id })) as { campaign: unknown }).campaign;
const atRevision = (input: Input, subject: unknown): Input => ({
  expectedRevision: (subject as { revision?: number }).revision,
  ...input,
});
const confirmed = { confirm: true };
const file = async (_read: Read, input: Input) => await hostFileFacts(input.path);
/** The comment a moderation acts on, so the owner reads its text and account instead of an ID. */
const comment = async (read: Read, input: Input) => {
  const thread = (await read("thread.read", { id: input.threadId })) as SocialThread;
  const inbound = thread.events.filter((event) => event.direction === "inbound");
  const found =
    input.commentId === undefined
      ? inbound.at(-1)
      : inbound.find((event) => event.platformId === input.commentId);
  return { accountId: thread.accountId, comment: found?.text ?? "Unknown comment" };
};
/** The campaign plan and the posts under review; other posts change status while the owner reads. */
const programUnderReview = async (read: Read, input: Input) => {
  const status = (await read("programs.status", { id: input.id })) as {
    program: Input;
    occurrences: Input[];
    firstSample?: Input;
  };
  const post = input.occurrenceId
    ? status.occurrences.find((item) => item.id === input.occurrenceId)
    : (status.firstSample ??
      status.occurrences.find((item) => item.programRevision === status.program.revision));
  if (input.occurrenceId && !post) throw new Error("That post was not found.");
  return { program: status.program, ...(post ? { post } : {}) };
};

/**
 * Owner-only operations a conversation may propose. Everything here waits for the owner's answer.
 * Left out on purpose: anything that carries a credential or signs in.
 */
export const OWNER_CHAT_OPERATIONS: Readonly<Record<string, Operation>> = {
  ...audienceOperations,
  // Accounts and projects
  "accounts.create": {
    input: "platform, name, accountType, projectIds?, connection? (browser|oauth|token)",
  },
  "accounts.grants": {
    input:
      "accountId, projectId, permissions (read, draft, publish, reply, message, comment; the full new list, [] unlinks)",
  },
  "accounts.assistantGrant": {
    input: "accountId, permissions (read, draft), expectedVersion (from accounts.directory)",
  },
  "accounts.pause": { input: "accountId, paused" },
  "accounts.disconnect": { input: "accountId" },
  "accounts.requests.approve": { input: "id, mode (create|signin), name?" },
  "accounts.requests.dismiss": { input: "id" },
  "browser.settings.set": { input: "accountId, visibility (hidden|visible)" },
  "profiles.save": {
    input:
      "projectId, productName, brandVoice, facts [{id?, topic, text, source}] (replaces the whole profile)",
  },
  // Autonomy and stops
  "autonomy.set": {
    input:
      "accountId, policy {levels? {publish|reply|comment|message|email|outreach|audience|contacts: suggest|approve|autonomous}, limits?, workingHours?}",
    confirm: { confirm: "ENABLE_AUTONOMY" },
  },
  "policy.saveReviewed": {
    input: "policies, expectedPolicies (from policy.get without accountId)",
    confirm: { confirm: "UPDATE_SOCIAL_POLICY" },
  },
  "execution.enable": { input: "none", confirm: { confirm: "ENABLE_EXTERNAL_SENDS" } },
  "execution.stop": { input: "stopped" },
  "ai.resume": { input: "none" },
  "inbox.polling": { input: "enabled" },
  "inbox.settings": { input: "autoRefresh, intervals?" },
  "inbox.sync": { input: "accountId" },
  "thread.assign": { input: "id, projectId" },
  // Bots
  "automations.create": {
    input:
      "as the automations.create tool; mode may be automatic. replyTo all lets AI answer every message",
  },
  "automations.activate": {
    input: "id",
    confirm: { confirm: "ENABLE_AUTOMATIC_REPLIES" },
    subject: replyRule,
    bind: bindVersion,
  },
  "automations.update": {
    input: "id and every field of automations.create; the rule is saved turned off",
    subject: replyRule,
    bind: bindVersion,
  },
  "automations.delete": { input: "id", subject: replyRule, bind: bindVersion },
  "sequences.delete": { input: "sequenceId", subject: reviewedSequence, bind: bindVersion },
  "boosts.save": {
    input: "a follow-up rule, as boosts.list returns it, without its counters",
  },
  "boosts.setEnabled": {
    input: "id, enabled",
    confirm: { confirm: "ENABLE_AUTOMATIC_FOLLOW_UPS" },
    subject: async (read, input) => {
      const rule = rows(await read("boosts.list", {})).find((item) => item.id === input.id);
      if (!rule) throw new Error("Follow-up rule not found.");
      return rule;
    },
    bind: (input, subject) => ({
      ...input,
      expectedUpdatedAt: (subject as { updatedAt: number }).updatedAt,
    }),
  },
  "boosts.delete": { input: "id" },
  "programs.activate": {
    input: "id, expectedRevision?, access?",
    confirm: confirmed,
    subject: programUnderReview,
    bind: (input, subject) => {
      const { program, post } = subject as { program: Input; post?: Input };
      return {
        ...atRevision(input, program),
        expectedOccurrenceId: post?.id,
        expectedOccurrenceRevision: post?.revision,
      };
    },
  },
  "programs.pause": { input: "id" },
  "programs.cancel": { input: "id" },
  "programs.edit": { input: "id, occurrenceId, accountId, expectedRevision, variant" },
  "programs.regenerate": { input: "id, occurrenceId, accountId" },
  "programs.reschedule": { input: "id, occurrenceId, scheduledAt" },
  "programs.approve": {
    input: "id, occurrenceId, accountId, expectedRevision, steps",
    confirm: confirmed,
    subject: programUnderReview,
  },
  // Posts and replies
  "campaigns.approveReviewed": {
    input: "id, expectedRevision?",
    subject: campaign,
    bind: atRevision,
  },
  "campaigns.scheduleReviewed": {
    input: "id, expectedRevision?",
    subject: campaign,
    bind: atRevision,
  },
  "campaigns.pause": { input: "id, paused" },
  "campaigns.reschedule": { input: "campaignId, expectedRevision, scheduledAt, accountIds?" },
  "drafts.approve": {
    input: "id (then send it with replies.send, messages.send or comments.send)",
    subject: byId("drafts.read"),
    bind: (input, subject) => ({ ...input, reviewedDraft: subject }),
  },
  "jobs.retry": { input: "id", subject: byId("jobs.status") },
  // Publishing kit
  "slots.save": { input: "accountId, timeZone, slots" },
  "slots.reset": { input: "accountId" },
  "sets.save": { input: "id?, name, projectId?, accountIds, signatureId?, platform?" },
  "sets.delete": { input: "id" },
  "signatures.save": { input: "id?, name, text, projectId?, autoAdd?" },
  "signatures.delete": { input: "id" },
  "library.update": { input: "id, name?, tags?" },
  "library.delete": { input: "id" },
  "feeds.save": { input: "as feeds.list returns it, without its state" },
  "feeds.delete": { input: "id" },
  "feeds.check": { input: "id" },
  "library.addFile": {
    input:
      "path (full path of a PNG, JPEG, WebP, MP4, MOV, WebM or PDF on this computer), name?, projectId?, tags?, alt?. Its media.uploadId goes into a post's media; $N.uploadId in a later input stands for it",
    subject: file,
  },
  "library.add": { input: "name, media {kind, url or uploadId, alt?}, projectId?, tags?" },
  "library.addFromStudio": { input: "jobId (a finished Studio job), projectId?, name?" },
  "clips.create": {
    input:
      "name, projectId?, source {kind: video, uploadId}, options {count, maxSeconds, aspectRatio (9:16|1:1|16:9), captions, language?, instructions?}",
  },
  "clips.cancel": { input: "id", subject: byId("clips.get") },
  "previewLinks.create": {
    input:
      "campaignId, expiresInHours? (default 168, at most 720), allowFeedback?. Anyone with the address can see the post",
    secret: true,
    subject: (read, input) => campaign(read, { id: input.campaignId }),
  },
  "previewLinks.revoke": { input: "id (from owner.read previewLinks.list)" },
  "previewLinks.markRead": { input: "campaignId, until (time in ms)" },
  "publishing-plans.create": { input: "name, accountId, projectId, campaignIds, schedule" },
  "publishing-plans.update": {
    input: "id, expectedRevision, name, accountId, projectId, campaignIds, schedule",
  },
  "publishing-plans.pause": { input: "id" },
  "publishing-plans.activate": {
    input: "id",
    confirm: { confirm: "ACTIVATE_PUBLISHING_PLAN" },
    subject: async (read, input) => {
      const plan = rows(await read("publishing-plans.list", {})).find(
        (item) => item.id === input.id,
      );
      if (!plan) throw new Error("Publishing plan not found.");
      return plan;
    },
    bind: (input, subject) => ({
      ...input,
      revision: (subject as { revision: number }).revision,
    }),
  },
  // People
  "people.delete": { input: "personId", subject: (read, input) => read("people.get", input) },
  "people.exportFile": {
    input:
      "path (full path of a new .json file on this computer), personId? or listId? (neither exports everyone). The data goes to the file, not into this conversation",
    subject: async (read, input) => ({
      newFile: await newExportFile(input.path),
      people:
        input.personId !== undefined
          ? ((await read("people.get", { personId: input.personId })) as { person: Input }).person
              .name
          : input.listId !== undefined
            ? (rows(await read("lists.list", {})).find((item) => item.id === input.listId)?.name ??
              "Unknown list")
            : "Everyone",
    }),
  },
  "audience.importFile": {
    input:
      "path (full path of a .csv, .xlsx or .json file on this computer, up to 5 MiB), accountId, listId?, mapping?",
    subject: file,
  },
  "suppressions.remove": { input: "id" },
  // Direct platform changes
  "facebook.page.update": {
    input: "accountId, patch (as facebook.management.request)",
    confirm: { confirm: "UPDATE_FACEBOOK_PAGE" },
  },
  "facebook.page.uploadPhoto": {
    input: "accountId, kind (avatar|cover), uploadId",
    confirm: { confirm: "UPLOAD_FACEBOOK_PAGE_PHOTO" },
  },
  "facebook.post.edit": {
    input: "accountId, postId, text",
    confirm: { confirm: "EDIT_FACEBOOK_POST" },
  },
  "facebook.post.delete": {
    input: "accountId, postId",
    confirm: { confirm: "DELETE_FACEBOOK_POST" },
  },
  "facebook.comment.moderate": {
    input: "threadId, action (hide|unhide|delete|like|unlike)",
    confirm: { confirm: "MODERATE_FACEBOOK_COMMENT" },
    subject: comment,
  },
  "facebook.live.create": {
    input: "accountId, title, description?",
    confirm: { confirm: "CREATE_FACEBOOK_LIVE" },
  },
  "facebook.live.start": {
    input: "accountId, liveId. Starts a public broadcast",
    confirm: { confirm: "START_FACEBOOK_LIVE" },
  },
  "facebook.live.end": {
    input: "accountId, liveId",
    confirm: { confirm: "END_FACEBOOK_LIVE" },
  },
  "instagram.comments.moderate": {
    input: "threadId, commentId, action (hide|unhide|delete)",
    confirm: { confirm: "MODERATE_INSTAGRAM_COMMENT" },
    subject: comment,
  },
  "tiktok.profile.update": {
    input: "accountId, patch {name?, username?, bio?, website?, avatarUploadId?}",
    confirm: confirmed,
  },
  "tiktok.privacy.update": {
    input: "accountId, patch (fields as tiktok.changes.request privacy.update)",
    confirm: confirmed,
  },
  "tiktok.comments.sync": { input: "accountId" },
  "tiktok.messages.sync": { input: "accountId" },
  "x.apply": {
    input:
      "accountId, kind (like|repost|bookmark|hideReply|deletePost with postId; follow|mute|block with userId; addListMember|removeListMember|createList|updateList|deleteList with listId, userId, name, description, private), enabled",
    confirm: { confirm: "APPLY_X_ACTION" },
    intent: true,
  },
  // Platform changes that wait for review
  "facebook.management.approve": {
    input: "accountId, reviewed (the request exactly as facebook.management.list returns it)",
  },
  "facebook.management.dismiss": { input: "accountId, id" },
  "instagram.comments.requests.decide": {
    input: "id, reviewed (exactly as instagram.comments.requests.list returns it), decision",
  },
  "instagram.management.dismiss": { input: "accountId, id" },
  "tiktok.changes.apply": {
    input: "accountId, reviewId",
    confirm: confirmed,
    subject: listed("tiktok.changes.list", "reviewId"),
  },
  "tiktok.changes.dismiss": { input: "accountId, reviewId", confirm: confirmed },
  "snapchat.review.decide": {
    input: "accountId, id, approve",
    subject: listed("snapchat.review.list"),
  },
  "youtube.operation.approve": {
    input: "accountId, id",
    subject: listed("youtube.operations.list"),
  },
  "youtube.operation.reconcile": { input: "accountId, id, status" },
  "linkedin.management.submit": {
    input: "id, accountId, reviewed (exactly as linkedin.management.get returns it)",
  },
};

/** Owner lists that show what waits for a decision. Each reads one account linked to the caller. */
export const OWNER_CHAT_READS: readonly string[] = [
  "boosts.list",
  "automations.list",
  "facebook.management.list",
  "instagram.management.list",
  "instagram.comments.requests.list",
  "tiktok.changes.list",
  "snapchat.review.list",
  "youtube.operations.list",
  "linkedin.management.get",
  "publishing-plans.list",
];
/** Owner lists of one post. The caller must be able to read the post. */
const CAMPAIGN_READS: readonly string[] = ["previewLinks.list", "previewLinks.feedback"];

const MAX_OPERATIONS = 10;
/** `$1.id` or `$1.uploadId` stands for what operation 1 of the same request returned. */
const REFERENCE = /^\$(\d{1,2})\.(id|uploadId)$/;
/** Every string in an input, so a reference also works inside `media` or `source`. */
const strings = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : value && typeof value === "object"
      ? Object.values(value).flatMap(strings)
      : [];

const chatId = (source: OwnerChatSource) =>
  "principal" in source
    ? (source.principal.sessionId ?? source.principal.threadId ?? source.principal.actorId)
    : source.roomThreadId;
const ownerPrincipal = (source: OwnerChatSource): SocialPrincipal => ({
  kind: "owner",
  actorId: `owner-chat:${chatId(source)}`,
  provider: "owner",
});

type OwnerRequest = { action: string; input: Input };

function parseOperations(raw: unknown): OwnerRequest[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_OPERATIONS)
    throw new Error(`Pass 1 to ${MAX_OPERATIONS} operations.`);
  return raw.map((item: unknown, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item))
      throw new Error("Each operation needs an action and an input object.");
    const entry = item as Input;
    exact(entry, ["action", "input"]);
    const action = str(entry.action, "operation", 100).replace(/^social\./, "");
    if (!Object.hasOwn(OWNER_CHAT_OPERATIONS, action))
      throw new Error(
        `${action} cannot be requested from a conversation. Read owner.operations for the list.`,
      );
    const input = entry.input ?? {};
    if (typeof input !== "object" || Array.isArray(input))
      throw new Error("Each operation needs an action and an input object.");
    for (const value of strings(input)) {
      const reference = REFERENCE.exec(value);
      if (reference && (Number(reference[1]) < 1 || Number(reference[1]) > index))
        throw new Error("A $N reference must name an earlier operation.");
    }
    return { action, input: input as Input };
  });
}

const refers = (input: Input) => strings(input).some((value) => REFERENCE.test(value));

/** Resolves `$N` references against the results so far. */
function resolveReferences<T>(value: T, results: { id?: string; uploadId?: string }[]): T {
  if (typeof value === "string") {
    const reference = REFERENCE.exec(value);
    if (!reference) return value;
    const found = results[Number(reference[1]) - 1]?.[reference[2] as "id" | "uploadId"];
    if (!found) throw new Error(`Operation ${reference[1]} returned no ${reference[2]}.`);
    return found as T;
  }
  if (Array.isArray(value)) return value.map((item) => resolveReferences(item, results)) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, resolveReferences(item, results)]),
    ) as T;
  return value;
}

/** Names of every account and project the operations touch, so the owner does not read bare IDs. */
async function describeTargets(service: SocialServiceApi, owner: SocialPrincipal, values: Input[]) {
  const ids = (field: string, list: string) =>
    new Set(
      values.flatMap((value) => {
        const many = value[list];
        return [value[field], ...(Array.isArray(many) ? many : [])].filter(
          (id): id is string => typeof id === "string",
        );
      }),
    );
  const accountIds = ids("accountId", "accountIds");
  const accounts = (await service.accounts(owner)).filter((account) => accountIds.has(account.id));
  const projects = await Promise.all(
    [...ids("projectId", "projectIds")].map(async (id) => ({
      id,
      name: (await service.project(owner, id)).name,
    })),
  );
  return {
    ...(accounts.length
      ? {
          accounts: accounts.map((account) => ({
            id: account.id,
            platform: SOCIAL_PLATFORM_NAMES[account.platform],
            name: account.name,
          })),
        }
      : {}),
    ...(projects.length ? { projects } : {}),
  };
}

const directoryEntry = (account: SocialAccount) => ({
  id: account.id,
  platform: account.platform,
  name: account.name,
  accountType: account.accountType,
  connection: account.connection,
  connected: account.connected,
  paused: account.paused,
  /** Project ID to the permissions that project holds. */
  projects: account.grants,
  assistant: account.assistantGrant ?? null,
});

/** Every account and project on this Host and their links; names only, no credential or content. */
async function accountDirectory(service: SocialServiceApi, source: OwnerChatSource) {
  return {
    items: (await service.accounts(ownerPrincipal(source))).map(directoryEntry),
    projects: await service.projectNames(),
  };
}

const ownerOperationCatalog = () => ({
  operations: Object.entries(OWNER_CHAT_OPERATIONS).map(([action, { input }]) => ({
    action,
    input,
  })),
  reads: [
    ...OWNER_CHAT_READS.map((action) => ({ action, input: "accountId" })),
    ...CAMPAIGN_READS.map((action) => ({ action, input: "campaignId" })),
  ],
});

/** Reads one post's list after the caller proved access to the post itself. */
async function campaignRead(
  service: SocialServiceApi,
  source: OwnerChatSource,
  action: string,
  input: Input,
) {
  exact(input, ["campaignId"]);
  const id = str(input.campaignId, "post", 200);
  if ("principal" in source) await service.call(source.principal, "campaigns.preview", { id });
  else {
    const { campaign: post } = (await service.call(ownerPrincipal(source), "campaigns.preview", {
      id,
    })) as { campaign: { variants: { accountId: string }[] } };
    for (const { accountId } of post.variants)
      if (!(await service.account(accountId)).assistantGrant?.permissions.includes("read"))
        throw new Error("Assistant has no permission for this social account.");
  }
  return await service.call(ownerPrincipal(source), action, { campaignId: id });
}

/** One owner list, for an account the caller may already read. */
async function ownerChatRead(
  service: SocialServiceApi,
  source: OwnerChatSource,
  raw: Input,
): Promise<unknown> {
  exact(raw, ["action", "input"]);
  const action = str(raw.action, "read", 100);
  const input = (raw.input ?? {}) as Input;
  if (typeof input !== "object" || Array.isArray(input))
    throw new Error("Read input must be an object.");
  if (CAMPAIGN_READS.includes(action)) return await campaignRead(service, source, action, input);
  if (!OWNER_CHAT_READS.includes(action)) throw new Error("Unsupported owner read.");
  const accountId = str(input.accountId, "account", 200);
  const linked =
    "principal" in source
      ? await service.access(source.principal, accountId, "read")
      : await service.account(accountId);
  if (!("principal" in source) && !linked.assistantGrant?.permissions.includes("read"))
    throw new Error("Assistant has no permission for this social account.");
  if (
    action === "automations.list" ||
    action === "publishing-plans.list" ||
    action === "boosts.list"
  ) {
    const projectId = "principal" in source ? source.principal.projectId : undefined;
    const all =
      action === "automations.list"
        ? await service.replyRules()
        : ((await service.call(ownerPrincipal(source), action, {})) as {
            accountId: string;
            projectId: string;
          }[]);
    return all.filter(
      (item) =>
        item.accountId === accountId && (projectId === undefined || item.projectId === projectId),
    );
  }
  // This list is addressed by conversation, so the conversation must belong to the checked account.
  if (action === "instagram.comments.requests.list") {
    const thread = await service.thread(str(input.threadId, "thread", 400));
    if (
      thread?.accountId !== accountId ||
      ("principal" in source && thread.projectId !== source.principal.projectId)
    )
      throw new Error("That conversation does not belong to this account.");
    const { accountId: _accountId, ...rest } = input;
    return await service.call(ownerPrincipal(source), action, rest);
  }
  return await service.call(ownerPrincipal(source), action, input);
}

/**
 * Runs owner-only operations after one answer from the owner. The review carries the exact input,
 * the stored records it acts on and readable names. Operations run in order and stop at the first
 * failure; each has its own receipt, so a repeated request never applies one twice.
 */
async function runOwnerOperations(
  service: SocialServiceApi,
  source: OwnerChatSource,
  raw: Input,
  requestId: string,
  authorized: () => Promise<boolean>,
  env: AudienceContext,
) {
  exact(raw, ["operations", "reason"]);
  const operations = parseOperations(raw.operations);
  const reason = raw.reason === undefined ? undefined : str(raw.reason, "reason", 500);
  if (!service.ownerChatApproval)
    throw new Error("Owner approval is unavailable on this Host. Nothing was changed.");
  const owner = ownerPrincipal(source);
  const read: Read = async (action, input) =>
    action === "automations.list"
      ? await service.replyRules()
      : await service.call(owner, action, input);
  const audience = await Promise.all(
    operations.map(async ({ action, input }) => {
      if (action === "programs.activate" && refers(input))
        throw new Error("Use a saved repeating post so its first sample can be reviewed.");
      if (!Object.hasOwn(audienceOperations, action)) return;
      if (refers(input))
        throw new Error(
          "Use saved list and message series IDs so the owner can review their members and messages.",
        );
      return reviewAudienceOperation(env, service, source, owner, action, input);
    }),
  );
  const subjects = () =>
    Promise.all(
      operations.map(
        async ({ action, input }, index) =>
          audience[index]?.subject ??
          (refers(input) && action !== "sequences.delete"
            ? undefined
            : await OWNER_CHAT_OPERATIONS[action].subject?.(read, input)),
      ),
    );
  const reviewed = await subjects();
  // Keep the reviewed occurrence even if an earlier operation changes it after consent.
  for (const [index, operation] of operations.entries()) {
    const { action, input } = operation;
    if (
      !["programs.activate", "automations.activate", "boosts.setEnabled", "feeds.save"].includes(
        action,
      ) ||
      refers(input)
    )
      continue;
    const subject = reviewed[index];
    const bound = OWNER_CHAT_OPERATIONS[action].bind?.(input, subject) ?? input;
    const program =
      action === "programs.activate" ? (subject as { program: SocialProgram }).program : undefined;
    await checkProposedAccess(
      { service, principal: owner, store: env.store },
      action,
      bound,
      program,
    );
    if (program) operation.input = bound;
  }
  const fields = {
    ...(await describeTargets(service, owner, [
      ...operations.map(({ input }) => input),
      ...reviewed.filter((item): item is Input => !!item && typeof item === "object"),
    ])),
    operations: operations.map((operation, index) => ({
      ...operation,
      ...(reviewed[index] === undefined ? {} : { current: reviewed[index] }),
    })),
    ...(reason ? { "Agent’s reason": reason } : {}),
  };
  if (!(await service.ownerChatApproval(source, { requestId, fields }, authorized)))
    throw new Error("The owner did not approve these changes. Nothing was changed.");
  for (const review of audience) await review?.verify();
  if (!isDeepStrictEqual(await subjects(), reviewed))
    throw new Error(
      "The reviewed content changed during approval. Nothing was changed; ask again.",
    );

  const receipt = createHash("sha256").update(requestId).digest("hex");
  const results: OperationResult[] = [];
  for (const [index, { action, input }] of operations.entries()) {
    try {
      if (!(await authorized())) throw new Error("Conversation authority was revoked.");
      const spec = OWNER_CHAT_OPERATIONS[action];
      const resolved = resolveReferences(input, results);
      const bound =
        spec.bind && reviewed[index] !== undefined
          ? spec.bind(resolved, reviewed[index])
          : resolved;
      const review = audience[index];
      const value = review
        ? await env.store.transaction(async () => {
            await review.verify();
            return service.call(review.owner, action, review.bound, `${receipt}:${index}`);
          })
        : await service.call(
            owner,
            action,
            {
              ...bound,
              ...spec.confirm,
              ...(spec.intent
                ? {
                    intentId: createHash("sha256")
                      .update(`${receipt}:${index}`)
                      .digest("hex")
                      .slice(0, 36),
                  }
                : {}),
            },
            spec.secret ? undefined : `${receipt}:${index}`,
          );
      const record = value && typeof value === "object" ? (value as Input) : undefined;
      if (record?.reason === "no_public_address")
        throw new Error(
          "No link was created: this Host has no public HTTPS address. Set BYCODA_SOCIAL_PUBLIC_MEDIA_BASE_URL and restart the Host.",
        );
      const id = record?.id ?? record?.accountId;
      const uploadId = (record?.media as Input | undefined)?.uploadId;
      results.push({
        action,
        ok: true,
        ...(typeof id === "string" ? { id } : {}),
        ...(typeof uploadId === "string" ? { uploadId } : {}),
        // An account record holds more than the agent needs, such as its executor and scopes.
        result:
          record && "grants" in record
            ? directoryEntry(record as unknown as SocialAccount)
            : (value ?? null),
      });
    } catch (error) {
      results.push({ action, ok: false, error: sanitizeSocialError(error) });
      break;
    }
  }
  return { completed: results.length === operations.length && results.every((r) => r.ok), results };
}

type OperationResult = {
  action: string;
  ok: boolean;
  id?: string;
  uploadId?: string;
  result?: unknown;
  error?: string;
};

/** A stored receipt keeps the outcome without a secret address, which exists only in the answer. */
function withoutSecrets(value: unknown) {
  const { results, ...rest } = value as { results: OperationResult[] };
  return {
    ...rest,
    results: results.map((item) =>
      item.ok && OWNER_CHAT_OPERATIONS[item.action]?.secret
        ? { action: item.action, ok: true, result: "Created earlier. Its address is not stored." }
        : item,
    ),
  };
}

/** One owner tool, for a source whose identity the caller has verified. */
export async function callOwnerTool(
  service: SocialServiceApi,
  source: OwnerChatSource,
  action: string,
  input: Input,
  requestId: string,
  authorized: () => Promise<boolean>,
  env: AudienceContext,
): Promise<unknown> {
  switch (action) {
    case "accounts.directory":
      exact(input, []);
      return await accountDirectory(service, source);
    case "owner.operations":
      exact(input, []);
      return ownerOperationCatalog();
    case "owner.read":
      return await ownerChatRead(service, source, input);
    case "owner.run":
      return await runOwnerOperations(service, source, input, requestId, authorized, env);
    default:
      throw new Error("Unsupported owner tool.");
  }
}

const ownerTool = (action: string, readOnly: boolean): SocialActionModule[string] => ({
  readOnly,
  ownerOnly: false,
  tool: true,
  run: async (ctx, input) =>
    await callOwnerTool(
      ctx.service,
      { principal: ctx.principal },
      action,
      input,
      ctx.requestId ?? ctx.operationId,
      () => ctx.service.principalCurrent(ctx.principal),
      ctx,
    ),
});

/** Tools through which a conversation does what only the owner may do, with the owner's answer. */
export const ownerChatActions: SocialActionModule = {
  "accounts.directory": ownerTool("accounts.directory", true),
  "owner.operations": ownerTool("owner.operations", true),
  "owner.read": ownerTool("owner.read", true),
  "owner.run": {
    ...ownerTool("owner.run", false),
    receipt: { keep: withoutSecrets, restore: async (_store, kept) => kept },
  },
};
