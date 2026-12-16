import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import {
  managedPrefix as prefix,
  messagingServices,
} from "../../src/shared/model/managedIntegrations";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import {
  MANAGED_MESSAGE_MAX_LIMIT,
  parseManagedMessageOperation,
  type ManagedMessageOperation,
  type ManagedMessageProvider,
  type RemoteInboxReceipt,
} from "../../src/features/inbox/model/remoteInbox";
import { scrubRuntimeLogText } from "../execution/runtime-logs";
import { callResult, type CallResult } from "../mcp/hub/tool-results";

/**
 * Explicit, owner-approved, read-only private message access for Bycoda-managed messaging
 * integrations (`email`, `slack`, `discord`, `teams`).
 *
 * Security invariants:
 * - Every call requires fresh desktop owner approval BEFORE any private messaging operation.
 * - Never remembers approval, never grants automatic access, and never exposes send/reply tools.
 * - Mints a fresh job ID per approved request so pre-lock receipts cannot be replayed.
 * - Re-validates provider/account/thread scope, strips unsafe fields and bounds output on Host.
 */

export const MANAGED_MESSAGE_TOOLS = ["accounts", "threads", "messages"] as const;
export type ManagedMessageToolName = (typeof MANAGED_MESSAGE_TOOLS)[number];

export type ManagedMessageApproval = {
  /** Managed MCP server name, e.g. `bycoda:email`. */
  server: string;
  /** Read-only tool name: `accounts`, `threads`, or `messages`. */
  tool: ManagedMessageToolName;
  /** Single-line, scrubbed, control-free JSON preview (<= 2000 Unicode chars) for `mcp.call.authorize`. */
  arguments: string;
  provider: ManagedMessageProvider;
  operation: ManagedMessageOperation;
};

/**
 * Isolated per-request desktop owner approval callback. Must prompt the owner every time
 * (never memoize or bypass for full-access/auto modes) and return `true` only on explicit approval.
 */
export type ManagedMessageApprover = (
  approval: ManagedMessageApproval,
  signal: AbortSignal,
) => Promise<boolean>;

/**
 * Host-owned bridge to `ProviderInboxBridge` for read-only `ManagedMessageOperation` jobs.
 * Payloads and results stay in volatile Host memory and dispatch only to the local desktop.
 */
export type ManagedMessageTransport = {
  request: (operation: ManagedMessageOperation, requestId: string) => Promise<RemoteInboxReceipt>;
  result: (requestId: string) => Promise<RemoteInboxReceipt>;
};

export type ManagedMessageReadOptions = {
  authorized?: () => boolean | Promise<boolean>;
  signal?: AbortSignal;
  timeoutSeconds?: number;
};

const POLL_MS = 150;
const DEFAULT_TIMEOUT_SECONDS = 60;
const MAX_TIMEOUT_SECONDS = 110;
const APPROVAL_PREVIEW_MAX_CHARS = 2_000;
const MAX_PAYLOAD_BYTES = 64 * 1024;
const MAX_ACCOUNT_ROWS = 50;
const MAX_PARTICIPANTS = 20;
const MAX_ATTACHMENTS = 20;
const REVOKED = "Session authority revoked.";
const DENIED = "Owner denied this private message read. Do not retry it.";

const messagingProviderSet = new Set<string>(messagingServices);
const noControl = /^\P{Cc}+$/u;

const accountsInputSchema = z.strictObject({});
const threadsInputSchema = z.strictObject({
  accountId: z.string().min(1).max(200).regex(noControl),
  accountRevision: z.number().int().min(1),
  limit: z.number().int().min(1).max(MANAGED_MESSAGE_MAX_LIMIT).optional(),
});
const messagesInputSchema = z.strictObject({
  accountId: z.string().min(1).max(200).regex(noControl),
  accountRevision: z.number().int().min(1),
  threadId: z.string().min(1).max(2048).regex(noControl),
  before: z.string().min(1).max(2048).regex(noControl).optional(),
  limit: z.number().int().min(1).max(MANAGED_MESSAGE_MAX_LIMIT).optional(),
});

const accountRowSchema = z.object({
  id: z.string().min(1).max(200),
  provider: z.enum(messagingServices),
  label: z.string(),
  identity: z.string(),
  accountRevision: z.number().int().min(1),
});
const threadRowSchema = z.object({
  id: z.string().min(1).max(2048),
  accountId: z.string().min(1).max(200),
  provider: z.enum(messagingServices),
  title: z.string(),
  participants: z.array(z.string()),
  preview: z.string(),
  updatedAt: z.number(),
  unread: z.boolean(),
});
const attachmentRowSchema = z.object({
  name: z.string(),
  size: z.number().finite().min(0).optional(),
});
const messageRowSchema = z.object({
  id: z.string().min(1).max(2048),
  threadId: z.string().min(1).max(2048),
  author: z.string(),
  authorAddress: z.string().optional(),
  at: z.number(),
  body: z.string(),
  outbound: z.boolean(),
  attachments: z.array(attachmentRowSchema),
});

const accountsOutputSchema = z.object({
  items: z.array(accountRowSchema),
  truncated: z.boolean(),
});
const threadsOutputSchema = z.object({
  items: z.array(threadRowSchema),
  truncated: z.boolean(),
});
const messagesOutputSchema = z.object({
  items: z.array(messageRowSchema),
  earlier: z.string().optional(),
  truncated: z.boolean(),
});

const TOOL_SPECS: Record<
  ManagedMessageToolName,
  {
    description: string;
    input: z.ZodType;
    output: z.ZodType;
  }
> = {
  accounts: {
    description:
      "List connected accounts for this messaging integration with their accountRevision. Read-only; never sends messages. Requires explicit desktop owner approval for every request.",
    input: accountsInputSchema,
    output: accountsOutputSchema,
  },
  threads: {
    description:
      "List recent conversations for one account (requires accountId and accountRevision from accounts). Read-only; never sends messages. Requires explicit desktop owner approval for every request.",
    input: threadsInputSchema,
    output: threadsOutputSchema,
  },
  messages: {
    description:
      "Read bounded plain-text messages from one conversation (requires accountId, accountRevision and threadId; pass earlier as before for older pages). Read-only; never sends messages. Requires explicit desktop owner approval for every request.",
    input: messagesInputSchema,
    output: messagesOutputSchema,
  },
};

export function isManagedMessageProvider(id: string): id is ManagedMessageProvider {
  return messagingProviderSet.has(id);
}

/** One owner-approved read-only message tool for a messaging integration; undefined otherwise. */
export function managedMessageDescription(id: string, tool: string) {
  if (!isManagedMessageProvider(id)) return undefined;
  if (!Object.hasOwn(TOOL_SPECS, tool)) return undefined;
  const name = tool as ManagedMessageToolName;
  const spec = TOOL_SPECS[name];
  return {
    server: prefix + id,
    name,
    access: "read" as const,
    description: spec.description,
    signature: `${name}(input)`,
    inputSchema: z.toJSONSchema(spec.input),
    outputSchema: z.toJSONSchema(spec.output),
  };
}

/** All owner-approved read-only message tools for a messaging integration, optionally filtered. */
export function managedMessageDescriptions(id: string, query?: string) {
  if (!isManagedMessageProvider(id)) return [];
  const needle = query?.trim().toLowerCase();
  return MANAGED_MESSAGE_TOOLS.flatMap((name) => {
    const desc = managedMessageDescription(id, name)!;
    if (needle && !`${desc.name} ${desc.description}`.toLowerCase().includes(needle)) return [];
    return [desc];
  });
}

function boundApprovalPreview(raw: string): string {
  const scrubbed = scrubRuntimeLogText(raw, raw.length)
    .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
    .trim();
  let limit = APPROVAL_PREVIEW_MAX_CHARS;
  let preview = truncateGraphemes(scrubbed, limit);
  // Rust's mcp_call_approval_message counts Unicode scalar values (`chars().count() <= 2000`).
  while ([...preview].length > APPROVAL_PREVIEW_MAX_CHARS && limit > 1) {
    limit = Math.max(1, limit - Math.max(1, [...preview].length - APPROVAL_PREVIEW_MAX_CHARS));
    preview = truncateGraphemes(scrubbed, limit);
  }
  return preview;
}

/** Formats the exact single-line scrubbed preview shown to the owner in `mcp.call.authorize`. */
export function formatManagedMessageApproval(
  provider: ManagedMessageProvider,
  tool: ManagedMessageToolName,
  operation: ManagedMessageOperation,
): ManagedMessageApproval {
  const summary: Record<string, unknown> = {
    access: "read-only",
    provider,
    operation: tool,
  };
  if (operation.action === "message-managed-threads") {
    summary.accountId = operation.accountId;
    summary.accountRevision = operation.accountRevision;
    if (operation.limit !== undefined) summary.limit = operation.limit;
  } else if (operation.action === "message-managed-messages") {
    summary.accountId = operation.accountId;
    summary.accountRevision = operation.accountRevision;
    summary.threadId = operation.threadId;
    if (operation.before !== undefined) summary.before = operation.before;
    if (operation.limit !== undefined) summary.limit = operation.limit;
  }
  return {
    server: prefix + provider,
    tool,
    arguments: boundApprovalPreview(JSON.stringify(summary)),
    provider,
    operation,
  };
}

function toOperation(
  provider: ManagedMessageProvider,
  tool: ManagedMessageToolName,
  input: unknown,
): ManagedMessageOperation {
  if (tool === "accounts") {
    accountsInputSchema.parse(input);
    return parseManagedMessageOperation({ action: "message-managed-accounts", provider });
  }
  if (tool === "threads") {
    const parsed = threadsInputSchema.parse(input);
    return parseManagedMessageOperation({
      action: "message-managed-threads",
      provider,
      accountId: parsed.accountId,
      accountRevision: parsed.accountRevision,
      ...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
    });
  }
  const parsed = messagesInputSchema.parse(input);
  return parseManagedMessageOperation({
    action: "message-managed-messages",
    provider,
    accountId: parsed.accountId,
    accountRevision: parsed.accountRevision,
    threadId: parsed.threadId,
    ...(parsed.before !== undefined ? { before: parsed.before } : {}),
    ...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
  });
}

function clampText(value: string, max: number): { text: string; truncated: boolean } {
  const text = truncateGraphemes(value, max);
  return { text, truncated: text !== value };
}

function boundAccountsPayload(
  provider: ManagedMessageProvider,
  raw: unknown,
): { items: z.infer<typeof accountRowSchema>[]; truncated: boolean } {
  const parsed = accountsOutputSchema.parse(raw);
  const scoped = parsed.items.filter((row) => row.provider === provider);
  let truncated = parsed.truncated || scoped.length > MAX_ACCOUNT_ROWS;
  const items: z.infer<typeof accountRowSchema>[] = [];
  let bytes = 32;
  for (const row of scoped.slice(0, MAX_ACCOUNT_ROWS)) {
    const label = clampText(row.label, 200);
    const identity = clampText(row.identity, 200);
    if (label.truncated || identity.truncated) truncated = true;
    const bounded = {
      id: row.id,
      provider,
      label: label.text,
      identity: identity.text,
      accountRevision: row.accountRevision,
    };
    const rowBytes = Buffer.byteLength(JSON.stringify(bounded), "utf8") + 1;
    if (items.length > 0 && bytes + rowBytes > MAX_PAYLOAD_BYTES) {
      truncated = true;
      break;
    }
    bytes += rowBytes;
    items.push(bounded);
  }
  return { items, truncated };
}

function boundThreadsPayload(
  provider: ManagedMessageProvider,
  accountId: string,
  limit: number,
  raw: unknown,
): { items: z.infer<typeof threadRowSchema>[]; truncated: boolean } {
  const parsed = threadsOutputSchema.parse(raw);
  const scoped = parsed.items.filter(
    (row) => row.provider === provider && row.accountId === accountId,
  );
  let truncated = parsed.truncated || scoped.length > limit;
  const items: z.infer<typeof threadRowSchema>[] = [];
  let bytes = 32;
  for (const row of scoped.slice(0, limit)) {
    const title = clampText(row.title, 300);
    const preview = clampText(row.preview, 500);
    if (title.truncated || preview.truncated || row.participants.length > MAX_PARTICIPANTS)
      truncated = true;
    const participants = row.participants.slice(0, MAX_PARTICIPANTS).map((entry) => {
      const bounded = clampText(entry, 120);
      if (bounded.truncated) truncated = true;
      return bounded.text;
    });
    const bounded = {
      id: row.id,
      accountId,
      provider,
      title: title.text,
      participants,
      preview: preview.text,
      updatedAt: row.updatedAt,
      unread: row.unread,
    };
    const rowBytes = Buffer.byteLength(JSON.stringify(bounded), "utf8") + 1;
    if (items.length > 0 && bytes + rowBytes > MAX_PAYLOAD_BYTES) {
      truncated = true;
      break;
    }
    bytes += rowBytes;
    items.push(bounded);
  }
  return { items, truncated };
}

function boundMessagesPayload(
  threadId: string,
  limit: number,
  raw: unknown,
): {
  items: z.infer<typeof messageRowSchema>[];
  earlier?: string;
  truncated: boolean;
} {
  const parsed = messagesOutputSchema.parse(raw);
  const scoped = parsed.items.filter((row) => row.threadId === threadId);
  let truncated = parsed.truncated || scoped.length > limit;
  const windowed = scoped.slice(-limit).map((row) => {
    const author = clampText(row.author, 120);
    const body = clampText(row.body, 4_000);
    const address =
      row.authorAddress && row.authorAddress.length > 0
        ? clampText(row.authorAddress, 200)
        : undefined;
    if (
      author.truncated ||
      body.truncated ||
      address?.truncated ||
      row.attachments.length > MAX_ATTACHMENTS
    )
      truncated = true;
    const attachments = row.attachments.slice(0, MAX_ATTACHMENTS).map((attachment) => {
      const name = clampText(attachment.name, 200);
      if (name.truncated) truncated = true;
      return {
        name: name.text,
        ...(attachment.size !== undefined ? { size: attachment.size } : {}),
      };
    });
    return {
      id: row.id,
      threadId,
      author: author.text,
      ...(address ? { authorAddress: address.text } : {}),
      at: row.at,
      body: body.text,
      outbound: row.outbound,
      attachments,
    };
  });
  const earlier =
    parsed.earlier && parsed.earlier.length <= 2048 && noControl.test(parsed.earlier)
      ? parsed.earlier
      : undefined;
  const keptReversed: z.infer<typeof messageRowSchema>[] = [];
  let bytes = 64 + (earlier ? Buffer.byteLength(earlier, "utf8") : 0);
  for (let index = windowed.length - 1; index >= 0; index -= 1) {
    const row = windowed[index]!;
    const rowBytes = Buffer.byteLength(JSON.stringify(row), "utf8") + 1;
    if (keptReversed.length > 0 && bytes + rowBytes > MAX_PAYLOAD_BYTES) {
      truncated = true;
      break;
    }
    bytes += rowBytes;
    keptReversed.push(row);
  }
  return {
    items: keptReversed.reverse(),
    ...(earlier ? { earlier } : {}),
    truncated,
  };
}

async function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  signal.throwIfAborted();
  let onAbort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason ?? new Error("Operation cancelled."));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/**
 * Runs one explicitly owner-approved read-only private message operation for a Bycoda-managed
 * messaging integration (`email`, `slack`, `discord`, `teams`).
 *
 * Always requests desktop owner approval first (never memoized, never automatic) before
 * dispatching any private operation to the local desktop.
 */
export async function managedMessageRead(
  transport: ManagedMessageTransport,
  approve: ManagedMessageApprover | undefined,
  id: string,
  tool: string,
  input: unknown,
  options: ManagedMessageReadOptions = {},
): Promise<CallResult> {
  const { authorized, signal: parent } = options;
  const assertAuthorized = async () => {
    if (authorized && !(await authorized())) throw new Error(REVOKED);
  };

  parent?.throwIfAborted();
  await assertAuthorized();

  const description = managedMessageDescription(id, tool);
  if (!description || !isManagedMessageProvider(id))
    throw new Error("Unknown Bycoda integration tool.");
  const toolName = description.name;
  const operation = toOperation(id, toolName, input);

  if (typeof approve !== "function")
    throw new Error("Owner approval is required to read private messages.");

  // Request explicit desktop owner approval BEFORE any private messaging operation.
  const approval = formatManagedMessageApproval(id, toolName, operation);
  const approvalController = new AbortController();
  const approvalSignal = parent
    ? AbortSignal.any([parent, approvalController.signal])
    : approvalController.signal;
  let approved: unknown;
  try {
    approved = await raceAbort(approve(approval, approvalSignal), parent);
  } finally {
    approvalController.abort();
  }
  parent?.throwIfAborted();
  await assertAuthorized();
  if (approved !== true) throw new Error(DENIED);

  const timeoutSeconds =
    typeof options.timeoutSeconds === "number" &&
    Number.isFinite(options.timeoutSeconds) &&
    options.timeoutSeconds >= 1
      ? Math.min(options.timeoutSeconds, MAX_TIMEOUT_SECONDS)
      : DEFAULT_TIMEOUT_SECONDS;
  const deadline = AbortSignal.timeout(timeoutSeconds * 1000);
  const signal = parent ? AbortSignal.any([parent, deadline]) : deadline;

  // Fresh job ID per approved read prevents replaying stale receipts from before a group lock.
  const jobRequestId = "msg_" + randomUUID().replaceAll("-", "");
  signal.throwIfAborted();
  let receipt = await raceAbort(transport.request(operation, jobRequestId), signal);
  while (receipt.state === "queued" || receipt.state === "running") {
    await wait(POLL_MS, undefined, { signal });
    signal.throwIfAborted();
    await assertAuthorized();
    receipt = await raceAbort(transport.result(jobRequestId), signal);
  }
  signal.throwIfAborted();
  await assertAuthorized();
  if (receipt.state !== "completed")
    throw new Error(
      receipt.error || "Bycoda private message read failed. Unlock desktop and check Integrations.",
    );

  const structuredContent =
    operation.action === "message-managed-accounts"
      ? boundAccountsPayload(id, receipt.result)
      : operation.action === "message-managed-threads"
        ? boundThreadsPayload(
            id,
            operation.accountId,
            operation.limit ?? MANAGED_MESSAGE_MAX_LIMIT,
            receipt.result,
          )
        : boundMessagesPayload(
            operation.threadId,
            operation.limit ?? MANAGED_MESSAGE_MAX_LIMIT,
            receipt.result,
          );

  return callResult({ structuredContent }, [], undefined, false);
}
