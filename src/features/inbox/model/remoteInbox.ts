/** Native provider credentials stay in the desktop. Only these inbox operations
 * cross the host heartbeat bridge; no arbitrary Tauri command can be submitted. */
import { messagingServices } from "../../../shared/model/managedIntegrations";
import {
  isRemoteJiraOperation,
  jiraBoardActions,
  parseRemoteJiraOperation,
  type RemoteJiraOperation,
} from "./jiraBoardProtocol";
export const REMOTE_INBOX_VERSION = 1;
/** Projects one remote list read covers; projects past it are reported as omitted. */
export const REMOTE_INBOX_PROJECT_LIMIT = 40;
export const JIRA_COMMENT_IMAGE_COUNT = 4;
export const JIRA_COMMENT_IMAGE_BYTES = 10 * 1024 * 1024;
export const REMOTE_INBOX_PROVIDERS = [
  "github",
  "gitlab",
  "azuredevops",
  "linear",
  "jira",
] as const;
export type RemoteInboxProvider = (typeof REMOTE_INBOX_PROVIDERS)[number];
export type RemoteInboxKind = "issue" | "pr" | "linear" | "jira";
export type RemoteInboxPrAction =
  | "merge"
  | "squash"
  | "rebase"
  | "draft"
  | "ready"
  | "close"
  | "reopen";
export type RemoteInboxItem = {
  provider: RemoteInboxProvider;
  kind: RemoteInboxKind;
  number: number;
  title: string;
  url: string;
  state: string;
  priority?: string;
  updatedAt: string;
  createdAt?: string;
  repo: string;
  projectPath: string;
  id?: string;
  identifier?: string;
  draft: boolean;
  labels: { name: string; color: string }[];
  /** `accountId` is the stable Jira identity the desktop's Assignee filter uses. */
  assignees: { login: string; accountId?: string; avatarUrl?: string }[];
  /** Linear team or Jira project: the desktop's Teams / Projects filter dimension. */
  teamId?: string;
  teamName?: string;
  /** Linear project; empty when the issue sits outside every project. */
  projectId?: string;
  projectName?: string;
};
export type RemoteInboxTarget = Pick<
  RemoteInboxItem,
  "provider" | "kind" | "number" | "repo" | "projectPath"
> & {
  id?: string;
  identifier?: string;
};
export type RemoteInboxComment = {
  id: string;
  body: string;
  author: string;
  createdAt: string;
  kind: string;
  url: string;
  resolved: boolean;
  replies: RemoteInboxComment[];
  threadId?: string;
};
/** GitHub native replies address a review thread; Linear addresses a comment. */
export function inboxReplyTarget(
  provider: RemoteInboxProvider,
  comment: Pick<RemoteInboxComment, "id" | "threadId">,
): string | undefined {
  const value =
    provider === "github" ? comment.threadId : provider === "linear" ? comment.id : undefined;
  return value?.trim() || undefined;
}
export type RemoteInboxDetails = {
  body: string;
  author: string;
  baseRefName?: string;
  headRefName?: string;
  reviewDecision?: string;
};
export type RemoteInboxThread = {
  comments: RemoteInboxComment[];
  truncated: boolean;
  reviewDecision?: string;
};
export type RemoteInboxList = {
  items: RemoteInboxItem[];
  errors: Partial<Record<RemoteInboxProvider, string>>;
  /** Projects past REMOTE_INBOX_PROJECT_LIMIT. Their items are absent from `items`; scope to one with its id. */
  omittedProjects?: { id: string; path: string }[];
};
export type RemoteInboxProviderState = {
  provider: RemoteInboxProvider;
  connected: boolean;
  error?: string;
  experimental?: boolean;
  experimentalDisabled?: boolean;
};
export type RemoteInboxQuery = {
  assignedToMe: boolean;
  state: "open" | "all";
  search: string;
  githubKinds?: ("issue" | "pr")[];
  /** Limits discovery to these providers; omitted means every connected provider. */
  providers?: RemoteInboxProvider[];
  /**
   * An explicit refresh by the owner. Without it the desktop may answer from its recent list
   * (the same cache its own Inbox uses) instead of asking every provider again.
   */
  refresh?: boolean;
};
export type RemoteInboxReviewComment = {
  path: string;
  line: number;
  side: "LEFT" | "RIGHT";
  body: string;
  startLine?: number;
};
export type RemoteInboxReview = {
  commitId: string;
  event: "COMMENT" | "APPROVE" | "REQUEST_CHANGES";
  body: string;
  comments: RemoteInboxReviewComment[];
};
export type RemoteInboxRecordBundleResult = {
  details?: unknown;
  thread?: unknown;
  checks?: unknown;
  errors?: Partial<Record<"details" | "thread" | "checks", string>>;
};
export type RemoteInboxOperation =
  | RemoteJiraOperation
  | { action: "providers"; managed?: boolean }
  | {
      action: "list";
      projects: { path: string }[];
      omittedProjects?: { id: string; path: string }[];
      query: RemoteInboxQuery;
    }
  | { action: "details" | "thread" | "checks"; item: RemoteInboxTarget; cwd: string }
  | {
      action: "record-bundle";
      item: RemoteInboxTarget;
      cwd: string;
      includeChecks?: boolean;
    }
  | { action: "comment"; item: RemoteInboxTarget; cwd: string; body: string; inReplyTo?: string }
  | {
      action: "jira-comment-images";
      item: RemoteInboxTarget;
      cwd: string;
      imageRoot: string;
      body: string;
      images: { path: string; sha256: string }[];
      permit?: string;
    }
  | { action: "review-context"; item: RemoteInboxTarget; cwd: string }
  | {
      action: "reviewers";
      item: RemoteInboxTarget;
      cwd: string;
      mode: "list" | "request" | "remove";
      logins: string[];
    }
  | {
      action: "labels";
      item: RemoteInboxTarget;
      cwd: string;
      mode: "list" | "add" | "remove";
      names: string[];
    }
  | {
      action: "reaction";
      item: RemoteInboxTarget;
      cwd: string;
      mode: "add" | "remove";
      subjectId: string;
      content: string;
    }
  | ({ action: "review"; item: RemoteInboxTarget; cwd: string } & RemoteInboxReview)
  | {
      action: "pr-action";
      item: RemoteInboxTarget;
      cwd: string;
      prAction: RemoteInboxPrAction;
      expectedHeadOid?: string;
    };
type MessageAccount = { accountId: string; accountRevision: number };
export type ManagedMessageProvider = (typeof messagingServices)[number];
export type ManagedMessageOperation =
  | { action: "message-managed-accounts"; provider: ManagedMessageProvider }
  | (MessageAccount & {
      action: "message-managed-threads";
      provider: ManagedMessageProvider;
      limit?: number;
    })
  | (MessageAccount & {
      action: "message-managed-messages";
      provider: ManagedMessageProvider;
      threadId: string;
      before?: string;
      limit?: number;
    });
export type MobileMessageOperation =
  | { action: "message-accounts" }
  | (MessageAccount & { action: "message-list" })
  | (MessageAccount & { action: "message-page"; threadId: string; before?: string })
  | (MessageAccount & {
      action: "message-reply";
      threadId: string;
      body: string;
      cc?: string[];
      bcc?: string[];
    })
  | (MessageAccount & {
      action: "message-send";
      to: string[];
      cc?: string[];
      bcc?: string[];
      subject: string;
      body: string;
    })
  | (MessageAccount & { action: "message-mark-read"; threads: MessageThreadTarget[] })
  | (MessageAccount & { action: "message-archive"; threads: MessageThreadTarget[] })
  | (MessageAccount & { action: "message-unarchive"; undo: string });
/** A conversation the owner changes, up to the newest message shown (`through`, in ms). */
export type MessageThreadTarget = { threadId: string; through: number };
/** Most conversations one owner action may change. */
export const MAX_MESSAGE_ACTION_THREADS = 50;
export type RemoteMessageOperation = MobileMessageOperation | ManagedMessageOperation;

export const MANAGED_MESSAGE_MAX_LIMIT = 50;

const managedMessageProviderSet = new Set<string>(messagingServices);

function validMessageToken(value: unknown, max: number): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= max && !/\p{Cc}/u.test(value)
  );
}

const MAIL_ADDRESS_PATTERN = /^[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)+$/i;
const MAX_MOBILE_MAIL_RECIPIENTS = 50;

function parseMessageAddressList(value: unknown, required: boolean): string[] | undefined {
  if (value === undefined) {
    if (required) throw new Error("Enter at least one recipient.");
    return undefined;
  }
  if (!Array.isArray(value)) {
    if (required) throw new Error("Invalid email recipients.");
    return undefined;
  }
  const seen = new Set<string>();
  const list: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") throw new Error("Invalid email recipients.");
    const trimmed = entry.trim();
    if (!trimmed || trimmed.length > 254 || !MAIL_ADDRESS_PATTERN.test(trimmed))
      throw new Error("Invalid email recipients.");
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      list.push(trimmed);
    }
  }
  if (required && list.length === 0) throw new Error("Enter at least one recipient.");
  if (list.length > MAX_MOBILE_MAIL_RECIPIENTS) throw new Error("Too many email recipients.");
  return list.length ? list : undefined;
}

// Keep this parser separate from work-item tools. Mail access belongs to the paired owner.
export function parseMessageOperation(input: Record<string, unknown>): MobileMessageOperation {
  const { action, accountId, accountRevision, threadId, before, body, to, cc, bcc, subject } =
    input;
  if (action === "message-accounts") return { action };
  const valid = (value: unknown, max: number): value is string =>
    typeof value === "string" && value.length > 0 && value.length <= max && !/[\r\n\0]/.test(value);
  if (
    !valid(accountId, 200) ||
    typeof accountRevision !== "number" ||
    !Number.isSafeInteger(accountRevision) ||
    accountRevision < 1
  )
    throw new Error("Invalid messaging account.");
  if (action === "message-list") return { action, accountId, accountRevision };
  if (action === "message-send") {
    const toList = parseMessageAddressList(to, false) ?? [];
    const ccList = parseMessageAddressList(cc, false);
    const bccList = parseMessageAddressList(bcc, false);
    const total = toList.length + (ccList?.length ?? 0) + (bccList?.length ?? 0);
    if (total === 0) throw new Error("Enter at least one recipient.");
    if (total > MAX_MOBILE_MAIL_RECIPIENTS) throw new Error("Too many email recipients.");
    const cleanSubject = typeof subject === "string" ? subject.trim() : "";
    if (cleanSubject.length > 500 || /[\r\n\0]/.test(cleanSubject) || /\p{Cc}/u.test(cleanSubject))
      throw new Error("Invalid email subject.");
    if (typeof body !== "string" || !body.trim() || body.length > 32000 || body.includes("\0"))
      throw new Error("Invalid messaging request.");
    return {
      action,
      accountId,
      accountRevision,
      to: toList,
      ...(ccList ? { cc: ccList } : {}),
      ...(bccList ? { bcc: bccList } : {}),
      subject: cleanSubject,
      body,
    };
  }
  if (action === "message-mark-read" || action === "message-archive") {
    const { threads } = input;
    if (!Array.isArray(threads) || !threads.length || threads.length > MAX_MESSAGE_ACTION_THREADS)
      throw new Error("Invalid conversation selection.");
    return {
      action,
      accountId,
      accountRevision,
      threads: threads.map((entry: unknown) => {
        const { threadId: id, through } = (entry ?? {}) as Record<string, unknown>;
        if (!valid(id, 2048) || !Number.isSafeInteger(through) || Number(through) < 1)
          throw new Error("Invalid conversation selection.");
        return { threadId: id, through: Number(through) };
      }),
    };
  }
  if (action === "message-unarchive") {
    const { undo } = input;
    if (!valid(undo, 100)) throw new Error("This archive can no longer be undone.");
    return { action, accountId, accountRevision, undo };
  }
  if (!valid(threadId, 2048)) throw new Error("Invalid conversation.");
  if (action === "message-page" && (before == null || valid(before, 2048)))
    return { action, accountId, accountRevision, threadId, ...(before ? { before } : {}) };
  if (
    action === "message-reply" &&
    typeof body === "string" &&
    body.trim() &&
    body.length <= 32000 &&
    !body.includes("\0")
  ) {
    const ccList = parseMessageAddressList(cc, false);
    const bccList = parseMessageAddressList(bcc, false);
    if ((ccList?.length ?? 0) + (bccList?.length ?? 0) >= MAX_MOBILE_MAIL_RECIPIENTS)
      throw new Error("Too many email recipients.");
    return {
      action,
      accountId,
      accountRevision,
      threadId,
      body,
      ...(ccList ? { cc: ccList } : {}),
      ...(bccList ? { bcc: bccList } : {}),
    };
  }
  throw new Error("Invalid messaging request.");
}

/** Read-only managed MCP message operations. Kept separate from phone RPC and never sends. */
export function parseManagedMessageOperation(
  input: Record<string, unknown>,
): ManagedMessageOperation {
  const { action, provider, accountId, accountRevision, threadId, before, limit } = input;
  if (typeof provider !== "string" || !managedMessageProviderSet.has(provider))
    throw new Error("Unsupported messaging integration.");
  const scopedProvider = provider as ManagedMessageProvider;
  if (action === "message-managed-accounts") {
    return { action, provider: scopedProvider };
  }
  if (
    !validMessageToken(accountId, 200) ||
    typeof accountRevision !== "number" ||
    !Number.isSafeInteger(accountRevision) ||
    accountRevision < 1
  )
    throw new Error("Invalid messaging account.");
  if (
    limit !== undefined &&
    (typeof limit !== "number" ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > MANAGED_MESSAGE_MAX_LIMIT)
  )
    throw new Error("Invalid messaging limit.");
  if (action === "message-managed-threads") {
    return {
      action,
      provider: scopedProvider,
      accountId,
      accountRevision,
      ...(limit !== undefined ? { limit } : {}),
    };
  }
  if (action === "message-managed-messages") {
    if (!validMessageToken(threadId, 2048)) throw new Error("Invalid conversation.");
    if (before != null && !validMessageToken(before, 2048))
      throw new Error("Invalid conversation cursor.");
    return {
      action,
      provider: scopedProvider,
      accountId,
      accountRevision,
      threadId,
      ...(before ? { before } : {}),
      ...(limit !== undefined ? { limit } : {}),
    };
  }
  throw new Error("Invalid managed messaging request.");
}

export function isManagedMessageOperation(
  operation: RemoteInboxOperation | RemoteMessageOperation,
): operation is ManagedMessageOperation {
  return (
    operation.action === "message-managed-accounts" ||
    operation.action === "message-managed-threads" ||
    operation.action === "message-managed-messages"
  );
}

export function isMessageOperation(
  operation: RemoteInboxOperation | RemoteMessageOperation,
): operation is RemoteMessageOperation {
  return operation.action.startsWith("message-");
}

export type DesktopInboxJob = {
  id: string;
  operation: RemoteInboxOperation | RemoteMessageOperation;
  deadline?: number;
  /** Name of the device that asked, when the Host knows it. */
  requestedBy?: string;
};
export type DesktopInboxReply = { id: string; result?: unknown; error?: string };
export type DesktopInboxPayload = {
  version: number;
  messaging?: boolean;
  replies?: DesktopInboxReply[];
};
export type RemoteInboxJobState = "queued" | "running" | "completed" | "failed" | "uncertain";
export type RemoteInboxReceipt = {
  id: string;
  state: RemoteInboxJobState;
  result?: unknown;
  error?: string;
};
export type RemoteInboxAvailability = { available: boolean; messaging?: boolean; reason?: string };

export function safeInboxError(error: unknown): string {
  return String(error)
    .replace(/Bearer\s+[\w.~+/=-]+/gi, "Bearer …")
    .replace(/\b(token|password|passphrase|secret|credential)\s*[=:]\s*\S+/gi, "$1 …")
    .replace(/([?&](?:access_token|token|key|secret|password)=)[^&#\s]*/gi, "$1…")
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1…@")
    .slice(0, 600);
}

const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid inbox request.");
  return value as Record<string, unknown>;
};
const text = (value: unknown, label: string, maximum = 500, empty = false): string => {
  if (
    typeof value !== "string" ||
    (!empty && !value.trim()) ||
    value.length > maximum ||
    value.includes("\0")
  )
    throw new Error(`Invalid inbox ${label}.`);
  return value;
};
export function inboxOperationWrites(operation: DesktopInboxJob["operation"]): boolean {
  return (
    operation.action === "message-reply" ||
    operation.action === "message-send" ||
    operation.action === "message-mark-read" ||
    operation.action === "message-archive" ||
    operation.action === "message-unarchive" ||
    operation.action === "comment" ||
    operation.action === "jira-comment-images" ||
    operation.action === "pr-action" ||
    operation.action === "review" ||
    operation.action === "reaction" ||
    ((operation.action === "reviewers" || operation.action === "labels") &&
      operation.mode !== "list") ||
    operation.action === "jira-board-transition" ||
    operation.action === "jira-board-move"
  );
}
export function parseRemoteInboxOperation(
  input: Record<string, unknown>,
  projects: readonly { id: string; cwd: string }[],
): RemoteInboxOperation {
  const action = input.action;
  const scoped =
    input.projectId === undefined
      ? projects
      : projects.filter((project) => project.id === input.projectId);
  if (input.projectId !== undefined && scoped.length === 0)
    throw new Error("Inbox project does not belong to this computer.");
  if ((jiraBoardActions as readonly unknown[]).includes(action)) {
    if (typeof input.projectId !== "string" || scoped.length !== 1)
      throw new Error("Select the owning project before opening a Jira board");
    const { projectId: _projectId, requestId: _requestId, confirm: _confirm, ...jira } = input;
    return parseRemoteJiraOperation(jira, scoped[0]!.cwd);
  }
  if (action === "providers") return { action };
  if (action === "list") {
    const query = input.query === undefined ? {} : record(input.query);
    if (query.state !== undefined && query.state !== "open" && query.state !== "all")
      throw new Error("Invalid inbox state filter.");
    if (query.assignedToMe !== undefined && typeof query.assignedToMe !== "boolean")
      throw new Error("Invalid inbox assignee filter.");
    if (query.refresh !== undefined && typeof query.refresh !== "boolean")
      throw new Error("Invalid inbox refresh flag.");
    const kinds = query.githubKinds;
    if (
      kinds !== undefined &&
      (!Array.isArray(kinds) ||
        kinds.length > 2 ||
        kinds.some((kind) => kind !== "issue" && kind !== "pr"))
    )
      throw new Error("Invalid inbox item filters.");
    const providers = query.providers;
    if (
      providers !== undefined &&
      (!Array.isArray(providers) ||
        providers.length < 1 ||
        providers.length > REMOTE_INBOX_PROVIDERS.length ||
        providers.some((name) => !REMOTE_INBOX_PROVIDERS.includes(name as RemoteInboxProvider)))
    )
      throw new Error("Invalid inbox provider filter.");
    const omitted = scoped.slice(REMOTE_INBOX_PROJECT_LIMIT);
    return {
      action,
      projects: scoped
        .slice(0, REMOTE_INBOX_PROJECT_LIMIT)
        .map((project) => ({ path: project.cwd })),
      ...(omitted.length
        ? { omittedProjects: omitted.map((project) => ({ id: project.id, path: project.cwd })) }
        : {}),
      query: {
        assignedToMe: query.assignedToMe === true,
        state: query.state === "all" ? "all" : "open",
        search: query.search === undefined ? "" : text(query.search, "search", 500, true),
        ...(kinds === undefined ? {} : { githubKinds: kinds as ("issue" | "pr")[] }),
        ...(providers === undefined
          ? {}
          : { providers: [...new Set(providers as RemoteInboxProvider[])] }),
        ...(query.refresh === true ? { refresh: true } : {}),
      },
    };
  }
  if (
    ![
      "details",
      "thread",
      "checks",
      "record-bundle",
      "reviewers",
      "labels",
      "reaction",
      "comment",
      "pr-action",
      "review",
      "review-context",
    ].includes(String(action))
  )
    throw new Error("Unsupported inbox operation.");
  const target = record(input.item);
  if (!REMOTE_INBOX_PROVIDERS.includes(target.provider as RemoteInboxProvider))
    throw new Error("Unsupported inbox provider.");
  const provider = target.provider as RemoteInboxProvider;
  const kind = target.kind;
  if (
    provider === "linear"
      ? kind !== "linear"
      : provider === "jira"
        ? kind !== "jira"
        : kind !== "issue" && kind !== "pr"
  )
    throw new Error("Inbox item kind does not match its provider.");
  if (!Number.isSafeInteger(target.number) || Number(target.number) < 1)
    throw new Error("Invalid inbox item number.");
  const item: RemoteInboxTarget = {
    provider,
    kind: kind as RemoteInboxKind,
    number: Number(target.number),
    repo: text(target.repo ?? "", "repository", 1000, provider === "linear" || provider === "jira"),
    projectPath:
      typeof target.projectPath === "string"
        ? text(target.projectPath, "project path", 16_384, true)
        : "",
    ...(target.id === undefined ? {} : { id: text(target.id, "item ID", 200) }),
    ...(target.identifier === undefined
      ? {}
      : { identifier: text(target.identifier, "item key", 200) }),
  };
  if (provider === "linear" && !item.id) throw new Error("Linear issue ID is required.");
  if (provider === "jira" && !item.identifier) throw new Error("Jira issue key is required.");
  const normalized = (path: string) => {
    const value = path.replace(/\\/g, "/").replace(/\/$/, "");
    return /^[a-z]:\//i.test(value) || value.startsWith("//") ? value.toLowerCase() : value;
  };
  const matched = scoped.find(
    (candidate) => normalized(candidate.cwd) === normalized(item.projectPath),
  );
  if (item.projectPath && !matched)
    throw new Error("This inbox item belongs to another project. Select its owning project first.");
  const project = matched ?? scoped[0];
  if (provider === "github" && !project)
    throw new Error("Add this repository as a project on the computer first.");
  const cwd = project?.cwd ?? "";
  if (action === "reviewers" || action === "labels" || action === "reaction") {
    if (provider !== "github" || kind !== "pr")
      throw new Error("Only GitHub pull requests support this operation.");
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(item.repo))
      throw new Error("Invalid GitHub repository.");
    if (action === "reaction") {
      if (input.mode !== "add" && input.mode !== "remove")
        throw new Error("Invalid reaction mode.");
      const subjectId = text(input.subjectId, "reaction subject", 200);
      if (
        !/^[A-Za-z0-9_=-]+$/.test(subjectId) ||
        ![
          "THUMBS_UP",
          "THUMBS_DOWN",
          "LAUGH",
          "HOORAY",
          "CONFUSED",
          "HEART",
          "ROCKET",
          "EYES",
        ].includes(String(input.content))
      )
        throw new Error("Invalid reaction.");
      return { action, item, cwd, mode: input.mode, subjectId, content: String(input.content) };
    }
    const modes =
      action === "reviewers" ? ["list", "request", "remove"] : ["list", "add", "remove"];
    if (!modes.includes(String(input.mode))) throw new Error("Invalid pull request metadata mode.");
    const values = input[action === "reviewers" ? "logins" : "names"] ?? [];
    if (
      !Array.isArray(values) ||
      values.length > 20 ||
      (input.mode !== "list" && values.length === 0) ||
      (input.mode === "list" && values.length !== 0)
    )
      throw new Error("Invalid pull request metadata values.");
    const checked = values.map((value) => {
      const name = text(value, "metadata value", action === "reviewers" ? 100 : 100);
      if (
        [...name].some((char) => char.charCodeAt(0) < 0x20) ||
        name !== name.trim() ||
        (action === "reviewers" && !/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(name))
      )
        throw new Error("Invalid pull request metadata value.");
      return name;
    });
    return action === "reviewers"
      ? {
          action,
          item,
          cwd,
          mode: input.mode as "list" | "request" | "remove",
          logins: [...new Set(checked)],
        }
      : {
          action,
          item,
          cwd,
          mode: input.mode as "list" | "add" | "remove",
          names: [...new Set(checked)],
        };
  }
  if (action === "checks") {
    if (provider !== "github" || kind !== "pr")
      throw new Error("Only GitHub pull requests support checks.");
    return { action, item, cwd };
  }
  if (action === "record-bundle") {
    if (input.includeChecks !== undefined && typeof input.includeChecks !== "boolean")
      throw new Error("Invalid inbox bundle checks flag.");
    return {
      action,
      item,
      cwd,
      ...(input.includeChecks === undefined ? {} : { includeChecks: input.includeChecks }),
    };
  }
  if (action === "review" || action === "review-context") {
    if (provider !== "github" || kind !== "pr")
      throw new Error("Only GitHub pull requests support reviews.");
    if (action === "review-context") return { action, item, cwd };
    const commitId = text(input.commitId, "review commit", 40);
    if (!/^[a-f0-9]{40}$/.test(commitId)) throw new Error("Invalid inbox review commit SHA.");
    if (!["COMMENT", "APPROVE", "REQUEST_CHANGES"].includes(String(input.event)))
      throw new Error("Invalid inbox review event.");
    if (!Array.isArray(input.comments) || input.comments.length > 50)
      throw new Error("Invalid inbox review comments (maximum 50).");
    const body = text(
      input.body,
      "review body",
      30_000,
      input.event === "APPROVE" || (input.event === "COMMENT" && input.comments.length > 0),
    );
    const comments = input.comments.map((entry): RemoteInboxReviewComment => {
      const comment = record(entry);
      const path = text(comment.path, "review path", 1000);
      if (
        path.startsWith("/") ||
        path.includes("\\") ||
        path.includes(":") ||
        path.split("/").some((part) => !part || part === "." || part === "..")
      )
        throw new Error("Invalid inbox review relative path.");
      if (
        !Number.isSafeInteger(comment.line) ||
        Number(comment.line) < 1 ||
        Number(comment.line) > 2147483647 ||
        (comment.side !== "LEFT" && comment.side !== "RIGHT")
      )
        throw new Error("Invalid inbox review line or side.");
      if (
        comment.startLine !== undefined &&
        (!Number.isSafeInteger(comment.startLine) ||
          Number(comment.startLine) < 1 ||
          Number(comment.startLine) >= Number(comment.line))
      )
        throw new Error("Invalid inbox review line range.");
      return {
        path,
        line: Number(comment.line),
        side: comment.side,
        body: text(comment.body, "review comment", 30_000),
        ...(comment.startLine === undefined ? {} : { startLine: Number(comment.startLine) }),
      };
    });
    if (body.length + comments.reduce((total, comment) => total + comment.body.length, 0) > 60_000)
      throw new Error("Inbox review content is too large.");
    return {
      action,
      item,
      cwd,
      commitId,
      event: input.event as RemoteInboxReview["event"],
      body,
      comments,
    };
  }
  if (action === "details" || action === "thread") return { action, item, cwd };
  if (action === "comment") {
    if (input.imagePaths !== undefined)
      throw new Error("Jira comment images require a focused conversation session.");
    const inReplyTo =
      input.inReplyTo === undefined ? undefined : text(input.inReplyTo, "reply ID", 200);
    if (inReplyTo && provider !== "github" && provider !== "linear")
      throw new Error("This provider supports conversation comments, without threaded replies.");
    if (inReplyTo && provider === "github" && kind !== "pr")
      throw new Error("GitHub threaded replies require a pull request review thread.");
    return {
      action,
      item,
      cwd,
      body: text(input.body, "comment", 30_000).trim(),
      ...(inReplyTo ? { inReplyTo } : {}),
    };
  }
  if (provider !== "github" || kind !== "pr")
    throw new Error("Only GitHub pull requests support native state actions on this desktop.");
  if (
    !["merge", "squash", "rebase", "draft", "ready", "close", "reopen"].includes(
      String(input.prAction),
    )
  )
    throw new Error("Unsupported pull request action.");
  const merging = ["merge", "squash", "rebase"].includes(String(input.prAction));
  const expectedHeadOid = input.expectedHeadOid;
  if (merging && (typeof expectedHeadOid !== "string" || !/^[a-f0-9]{40}$/i.test(expectedHeadOid)))
    throw new Error("Refresh and review the PR head before merging; expectedHeadOid is required.");
  return {
    action: "pr-action",
    item,
    cwd,
    prAction: input.prAction as RemoteInboxPrAction,
    ...(merging ? { expectedHeadOid: expectedHeadOid as string } : {}),
  };
}

/** The host never chooses a native command. This finite mapping is desktop-owned. */
export function nativeInboxCommand(
  operation: Exclude<RemoteInboxOperation, { action: "providers" | "list" }>,
): { command: string; args: Record<string, unknown> } {
  if (isRemoteJiraOperation(operation))
    throw new Error("Jira board operations require the scoped desktop board owner");
  if (operation.action === "jira-comment-images")
    throw new Error("Jira comment images require desktop owner approval.");
  if (operation.action === "record-bundle")
    throw new Error("Inbox record bundles expand into individual native reads.");
  const { item } = operation;
  if (
    operation.action === "reviewers" ||
    operation.action === "labels" ||
    operation.action === "reaction"
  ) {
    if (item.provider !== "github" || item.kind !== "pr")
      throw new Error("Unsupported GitHub operation.");
    const { action, item: _item, cwd, ...payload } = operation;
    return {
      command: `git_github_pr_${action}`,
      args: { cwd, repo: item.repo, number: item.number, ...payload },
    };
  }
  if (operation.action === "checks") {
    if (item.provider !== "github" || item.kind !== "pr")
      throw new Error("Unsupported inbox checks.");
    return {
      command: "git_github_pr_checks",
      args: { cwd: operation.cwd, repo: item.repo, number: item.number },
    };
  }
  if (operation.action === "review" || operation.action === "review-context") {
    if (item.provider !== "github" || item.kind !== "pr")
      throw new Error("Unsupported inbox review.");
    return {
      command:
        operation.action === "review" ? "git_github_pr_review" : "git_github_pr_review_context",
      args: {
        cwd: operation.cwd,
        repo: item.repo,
        number: item.number,
        ...(operation.action === "review"
          ? {
              review: {
                commitId: operation.commitId,
                event: operation.event,
                body: operation.body,
                comments: operation.comments,
              },
            }
          : {}),
      },
    };
  }
  if (operation.action === "pr-action") {
    if (item.provider !== "github" || item.kind !== "pr")
      throw new Error("Unsupported inbox state action.");
    return {
      command: "git_github_pr_action",
      args: {
        cwd: operation.cwd,
        repo: item.repo,
        number: item.number,
        action: operation.prAction,
        expectedHeadOid: operation.expectedHeadOid ?? "",
      },
    };
  }
  const suffix =
    operation.action === "details"
      ? "details"
      : operation.action === "thread"
        ? "thread"
        : "comment";
  const body = operation.action === "comment" ? { body: operation.body } : {};
  if (item.provider === "github")
    return {
      command: `git_github_work_item_${suffix}`,
      args: {
        cwd: operation.cwd,
        repo: item.repo,
        kind: item.kind,
        number: item.number,
        ...body,
        ...(operation.action === "comment" ? { inReplyTo: operation.inReplyTo ?? "" } : {}),
      },
    };
  if (item.provider === "gitlab" || item.provider === "azuredevops")
    return {
      command: `${item.provider === "gitlab" ? "gitlab" : "azure_devops"}_work_item_${suffix}`,
      args: { repo: item.repo, kind: item.kind, number: item.number, ...body },
    };
  if (item.provider === "linear")
    return {
      command: `linear_issue_${suffix}`,
      args: {
        id: item.id,
        ...body,
        ...(operation.action === "comment" ? { parentId: operation.inReplyTo ?? "" } : {}),
      },
    };
  if (item.provider === "jira")
    return { command: `jira_issue_${suffix}`, args: { key: item.identifier, ...body } };
  throw new Error("Unsupported inbox provider.");
}
