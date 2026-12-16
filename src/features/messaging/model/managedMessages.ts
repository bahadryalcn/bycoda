import { getGroupLockView } from "../../group-lock/public/projectLock";
import type { RemoteMessageOperation } from "../../inbox/public/remoteInbox";
import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import { ALL_MESSAGING_PROVIDERS, isMessagingProviderEnabled } from "./messagingProviders";
import { messagingPurgeGeneration } from "./messagingCache";
import type {
  MessagingAccount,
  MessageThread,
  ThreadMessage,
  ThreadMessagePage,
} from "./messagingTypes";

type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

export type DesktopManagedMessageOperation = Extract<
  RemoteMessageOperation,
  {
    action: "message-managed-accounts" | "message-managed-threads" | "message-managed-messages";
  }
>;

export type ManagedMessageAccountRow = {
  id: string;
  provider: DesktopManagedMessageOperation["provider"];
  label: string;
  identity: string;
  accountRevision: number;
};

export type ManagedMessageThreadRow = {
  id: string;
  accountId: string;
  provider: DesktopManagedMessageOperation["provider"];
  title: string;
  participants: string[];
  preview: string;
  updatedAt: number;
  unread: boolean;
};

export type ManagedMessageAttachmentRow = {
  name: string;
  size?: number;
};

export type ManagedMessageRow = {
  id: string;
  threadId: string;
  author: string;
  authorAddress?: string;
  at: number;
  body: string;
  outbound: boolean;
  attachments: ManagedMessageAttachmentRow[];
};

export type ManagedMessageAccountsResult = {
  items: ManagedMessageAccountRow[];
  truncated: boolean;
};

export type ManagedMessageThreadsResult = {
  items: ManagedMessageThreadRow[];
  truncated: boolean;
};

export type ManagedMessagePageResult = {
  items: ManagedMessageRow[];
  earlier?: string;
  truncated: boolean;
};

export const MANAGED_MESSAGE_ACCOUNT_LIMIT = 50;
export const MANAGED_MESSAGE_DEFAULT_LIMIT = 25;
export const MANAGED_MESSAGE_MAX_LIMIT = 50;
export const MANAGED_MESSAGE_MAX_PAYLOAD_BYTES = 64 * 1024;
const MAX_LABEL_GRAPHEMES = 200;
const MAX_IDENTITY_GRAPHEMES = 200;
const MAX_TITLE_GRAPHEMES = 300;
const MAX_PREVIEW_GRAPHEMES = 500;
const MAX_PARTICIPANTS = 20;
const MAX_PARTICIPANT_GRAPHEMES = 120;
const MAX_AUTHOR_GRAPHEMES = 120;
const MAX_ADDRESS_GRAPHEMES = 200;
const MAX_BODY_GRAPHEMES = 4_000;
const MAX_ATTACHMENTS = 20;
const MAX_ATTACHMENT_NAME_GRAPHEMES = 200;
const MAX_CURSOR_LENGTH = 2048;

const encoder = new TextEncoder();
const allowedProviders = new Set<string>(ALL_MESSAGING_PROVIDERS);

function utf8Bytes(value: unknown): number {
  return encoder.encode(JSON.stringify(value)).length;
}

function boundText(value: unknown, max: number): { text: string; truncated: boolean } {
  const raw = typeof value === "string" ? value : "";
  const text = truncateGraphemes(raw, max);
  return { text, truncated: text !== raw };
}

function clampLimit(limit: number | undefined): number {
  if (typeof limit !== "number" || !Number.isSafeInteger(limit))
    return MANAGED_MESSAGE_DEFAULT_LIMIT;
  return Math.min(Math.max(1, limit), MANAGED_MESSAGE_MAX_LIMIT);
}

/** Narrows a remote message job to a read-only managed MCP message operation. */
export function isManagedMessageAction(
  operation: RemoteMessageOperation,
): operation is DesktopManagedMessageOperation {
  return (
    operation.action === "message-managed-accounts" ||
    operation.action === "message-managed-threads" ||
    operation.action === "message-managed-messages"
  );
}

/**
 * Executes a single read-only managed MCP message operation on the local desktop.
 * Enforces group locks, purge generation, provider enablement, provider/account/thread scope,
 * account revision and bounded plain-text output. Never sends or mutates provider state.
 */
export async function runManagedMessage(
  operation: DesktopManagedMessageOperation,
  invoke: Invoke,
  deadline?: number,
): Promise<ManagedMessageAccountsResult | ManagedMessageThreadsResult | ManagedMessagePageResult> {
  const generation = messagingPurgeGeneration();
  const assertAllowed = () => {
    if (
      !allowedProviders.has(operation.provider) ||
      !isMessagingProviderEnabled(operation.provider)
    )
      throw new Error("This messaging integration is disabled on the desktop.");
    const privacy = getGroupLockView();
    if (
      !privacy.storageAvailable ||
      privacy.lock.lockedGroupIds.size > 0 ||
      (privacy.hiddenGroupIds?.size ?? 0) > 0 ||
      generation !== messagingPurgeGeneration()
    )
      throw new Error("Unlock the desktop before reading private messages.");
    if (deadline !== undefined && deadline <= Date.now())
      throw new Error("This messaging request expired.");
  };

  assertAllowed();
  const rawAccounts = await invoke("messaging_list_accounts");
  assertAllowed();
  if (!Array.isArray(rawAccounts)) throw new Error("Messaging accounts unavailable.");
  const scopedAccounts = (rawAccounts as MessagingAccount[]).filter(
    (account) =>
      account &&
      account.connected === true &&
      account.provider === operation.provider &&
      typeof account.id === "string" &&
      account.id.length > 0 &&
      Number.isSafeInteger(account.updatedAt) &&
      account.updatedAt >= 1,
  );

  if (operation.action === "message-managed-accounts") {
    let truncated = scopedAccounts.length > MANAGED_MESSAGE_ACCOUNT_LIMIT;
    const items: ManagedMessageAccountRow[] = [];
    let bytes = 32;
    for (const account of scopedAccounts.slice(0, MANAGED_MESSAGE_ACCOUNT_LIMIT)) {
      const label = boundText(account.label, MAX_LABEL_GRAPHEMES);
      const identity = boundText(account.identity, MAX_IDENTITY_GRAPHEMES);
      if (label.truncated || identity.truncated) truncated = true;
      const row: ManagedMessageAccountRow = {
        id: account.id,
        provider: operation.provider,
        label: label.text,
        identity: identity.text,
        accountRevision: account.updatedAt,
      };
      const rowBytes = utf8Bytes(row) + 1;
      if (items.length > 0 && bytes + rowBytes > MANAGED_MESSAGE_MAX_PAYLOAD_BYTES) {
        truncated = true;
        break;
      }
      bytes += rowBytes;
      items.push(row);
    }
    return { items, truncated };
  }

  const { accountId, accountRevision } = operation;
  const account = scopedAccounts.find(
    (candidate) => candidate.id === accountId && candidate.updatedAt === accountRevision,
  );
  if (!account) throw new Error("Account unavailable or changed. Refresh accounts and try again.");

  if (operation.action === "message-managed-threads") {
    const limit = clampLimit(operation.limit);
    const rawThreads = await invoke("messaging_list_threads", {
      accountId: account.id,
      accountRevision,
      limit,
    });
    assertAllowed();
    if (!Array.isArray(rawThreads)) throw new Error("Messaging threads unavailable.");
    const scopedThreads = (rawThreads as MessageThread[]).filter(
      (row) =>
        row &&
        row.accountId === account.id &&
        row.provider === account.provider &&
        typeof row.id === "string" &&
        row.id.length > 0,
    );
    let truncated = scopedThreads.length > limit;
    const items: ManagedMessageThreadRow[] = [];
    let bytes = 32;
    for (const thread of scopedThreads.slice(0, limit)) {
      const title = boundText(thread.title, MAX_TITLE_GRAPHEMES);
      const preview = boundText(thread.preview, MAX_PREVIEW_GRAPHEMES);
      const rawParticipants = Array.isArray(thread.participants) ? thread.participants : [];
      if (title.truncated || preview.truncated || rawParticipants.length > MAX_PARTICIPANTS)
        truncated = true;
      const participants = rawParticipants.slice(0, MAX_PARTICIPANTS).map((entry) => {
        const bounded = boundText(entry, MAX_PARTICIPANT_GRAPHEMES);
        if (bounded.truncated) truncated = true;
        return bounded.text;
      });
      const row: ManagedMessageThreadRow = {
        id: thread.id,
        accountId: account.id,
        provider: account.provider,
        title: title.text,
        participants,
        preview: preview.text,
        updatedAt: typeof thread.updatedAt === "number" ? thread.updatedAt : 0,
        unread: thread.unread === true,
      };
      const rowBytes = utf8Bytes(row) + 1;
      if (items.length > 0 && bytes + rowBytes > MANAGED_MESSAGE_MAX_PAYLOAD_BYTES) {
        truncated = true;
        break;
      }
      bytes += rowBytes;
      items.push(row);
    }
    return { items, truncated };
  }

  if (operation.action === "message-managed-messages") {
    const limit = clampLimit(operation.limit);
    const rawPage = (await invoke("messaging_thread_messages", {
      accountId: account.id,
      accountRevision,
      threadId: operation.threadId,
      before: operation.before ?? null,
    })) as ThreadMessagePage | null;
    assertAllowed();
    if (!rawPage || !Array.isArray(rawPage.messages))
      throw new Error("Conversation messages unavailable.");
    const scopedMessages = (rawPage.messages as ThreadMessage[]).filter(
      (message) =>
        message &&
        message.threadId === operation.threadId &&
        typeof message.id === "string" &&
        message.id.length > 0,
    );
    let truncated = scopedMessages.length > limit;
    // Pages are oldest-first; keep the newest entries when bounded.
    const windowed = scopedMessages.slice(-limit);
    const projected: ManagedMessageRow[] = windowed.map((message) => {
      const author = boundText(message.author, MAX_AUTHOR_GRAPHEMES);
      const body = boundText(message.body, MAX_BODY_GRAPHEMES);
      const address =
        typeof message.authorAddress === "string" && message.authorAddress.length > 0
          ? boundText(message.authorAddress, MAX_ADDRESS_GRAPHEMES)
          : undefined;
      const rawAttachments = Array.isArray(message.attachments) ? message.attachments : [];
      if (
        author.truncated ||
        body.truncated ||
        address?.truncated ||
        rawAttachments.length > MAX_ATTACHMENTS
      )
        truncated = true;
      const attachments: ManagedMessageAttachmentRow[] = rawAttachments
        .slice(0, MAX_ATTACHMENTS)
        .map((attachment) => {
          const name = boundText(attachment?.name, MAX_ATTACHMENT_NAME_GRAPHEMES);
          if (name.truncated) truncated = true;
          return {
            name: name.text,
            ...(typeof attachment?.size === "number" &&
            Number.isFinite(attachment.size) &&
            attachment.size >= 0
              ? { size: attachment.size }
              : {}),
          };
        });
      return {
        id: message.id,
        threadId: operation.threadId,
        author: author.text,
        ...(address ? { authorAddress: address.text } : {}),
        at: typeof message.at === "number" ? message.at : 0,
        body: body.text,
        outbound: message.outbound === true,
        attachments,
      };
    });

    const earlier =
      typeof rawPage.earlier === "string" &&
      rawPage.earlier.length > 0 &&
      rawPage.earlier.length <= MAX_CURSOR_LENGTH &&
      !/\p{Cc}/u.test(rawPage.earlier)
        ? rawPage.earlier
        : undefined;

    const keptReversed: ManagedMessageRow[] = [];
    let bytes = 64 + (earlier ? utf8Bytes(earlier) : 0);
    for (let index = projected.length - 1; index >= 0; index -= 1) {
      const row = projected[index]!;
      const rowBytes = utf8Bytes(row) + 1;
      if (keptReversed.length > 0 && bytes + rowBytes > MANAGED_MESSAGE_MAX_PAYLOAD_BYTES) {
        truncated = true;
        break;
      }
      bytes += rowBytes;
      keptReversed.push(row);
    }
    const items = keptReversed.reverse();
    return {
      items,
      ...(earlier ? { earlier } : {}),
      truncated,
    };
  }

  throw new Error("Unsupported managed messaging operation.");
}
