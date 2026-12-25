import { getGroupLockView } from "../../group-lock/public/projectLock";
import type { RemoteMessageOperation } from "../../inbox/public/remoteInbox";
import { isManagedMessageAction, runManagedMessage } from "../model/managedMessages";
import { isMessagingProviderEnabled } from "../model/messagingProviders";
import { messagingPurgeGeneration } from "../model/messagingCache";
import type {
  EmailContent,
  MessageAccountActions,
  MessagingAccount,
  MessageThread,
  ThreadMessage,
  ThreadMessagePage,
} from "../model/messagingTypes";

type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

const MAX_MOBILE_HTML_BYTES = 256 * 1024;
const MAX_MOBILE_INLINE_IMAGES = 8;
const MAX_MOBILE_INLINE_IMAGE_CHARS = 350_000;
const SAFE_RASTER_DATA_URL = /^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/]+=*$/i;

function safeEmailContent(value: EmailContent | undefined): EmailContent | undefined {
  if (
    !value ||
    typeof value.html !== "string" ||
    !value.html.trim() ||
    value.html.length > MAX_MOBILE_HTML_BYTES
  ) {
    return undefined;
  }
  const inlineImages = Array.isArray(value.inlineImages)
    ? value.inlineImages
        .slice(0, MAX_MOBILE_INLINE_IMAGES)
        .filter(
          (image) =>
            image &&
            typeof image.contentId === "string" &&
            image.contentId.length > 0 &&
            image.contentId.length <= 256 &&
            typeof image.dataUrl === "string" &&
            image.dataUrl.length <= MAX_MOBILE_INLINE_IMAGE_CHARS &&
            SAFE_RASTER_DATA_URL.test(image.dataUrl),
        )
        .map(({ contentId, dataUrl }) => ({ contentId, dataUrl }))
    : [];
  return { html: value.html, inlineImages };
}

function plainMessage(message: ThreadMessage) {
  const { id, threadId, author, authorAddress, at, body, emailContent, outbound, attachments } =
    message;
  const safeContent = safeEmailContent(emailContent);
  return {
    id,
    threadId,
    author,
    authorAddress,
    at,
    body,
    ...(safeContent ? { emailContent: safeContent } : {}),
    ...(message.replyTo?.length ? { replyTo: message.replyTo } : {}),
    outbound,
    attachments: attachments.map(({ name, size }) => ({ name, size })),
  };
}

/** The local desktop owns credentials. The phone receives only text and attachment metadata. */
export async function runMobileMessage(
  operation: RemoteMessageOperation,
  requestId: string,
  invoke: Invoke,
  deadline?: number,
) {
  if (isManagedMessageAction(operation)) {
    return runManagedMessage(operation, invoke, deadline);
  }
  const generation = messagingPurgeGeneration();
  const check = () => {
    const privacy = getGroupLockView();
    if (
      !privacy.storageAvailable ||
      privacy.lock.lockedGroupIds.size ||
      generation !== messagingPurgeGeneration()
    )
      throw new Error("Unlock the desktop before opening messages.");
    if (deadline !== undefined && deadline <= Date.now())
      throw new Error("This messaging request expired.");
  };
  check();
  const accounts = ((await invoke("messaging_list_accounts")) as MessagingAccount[]).filter(
    ({ provider, connected }) =>
      connected &&
      (provider === "email" || provider === "slack") &&
      isMessagingProviderEnabled(provider),
  );
  check();
  if (operation.action === "message-accounts") {
    return {
      accounts: accounts.map(({ id, provider, label, identity, updatedAt }) => ({
        id,
        provider,
        label,
        identity,
        updatedAt,
      })),
    };
  }
  const { accountId, accountRevision } = operation;
  const account = accounts.find((a) => a.id === accountId && a.updatedAt === accountRevision);
  if (!account) throw new Error("Reconnect this account on the desktop.");
  const args = { accountId, accountRevision };
  if (operation.action === "message-list") {
    const threads = (await invoke("messaging_list_threads", args)) as MessageThread[];
    check();
    // Learned while the list loaded, so it is asked afterwards. Without it the phone hides them.
    const actions = (await invoke("messaging_account_actions", args).catch(
      () => null,
    )) as MessageAccountActions | null;
    check();
    return {
      ...(actions ? { actions } : {}),
      threads: threads
        .filter((row) => row.accountId === accountId && row.provider === account.provider)
        .map(({ id, provider, title, participants, preview, updatedAt, unread }) => ({
          id,
          accountId,
          provider,
          title,
          participants,
          preview,
          updatedAt,
          unread,
        })),
    };
  }
  // Owner actions from the phone. Listing, reading and managed agent reads never reach these.
  if (operation.action === "message-mark-read") {
    const threadIds = (await invoke("messaging_mark_read", {
      ...args,
      threads: operation.threads,
    })) as string[];
    return { threadIds };
  }
  if (operation.action === "message-archive")
    return (await invoke("messaging_archive_threads", {
      ...args,
      threads: operation.threads,
    })) as { threadIds: string[]; undo?: string };
  if (operation.action === "message-unarchive") {
    await invoke("messaging_unarchive_threads", { ...args, undo: operation.undo });
    return { done: true };
  }
  if (operation.action === "message-send") {
    if (account.provider !== "email") throw new Error("Choose an email account for this message.");
    const message = (await invoke("messaging_send_mail", {
      accountId,
      body: operation.body,
      requestId,
      mail: {
        to: operation.to,
        ...(operation.cc?.length ? { cc: operation.cc } : {}),
        ...(operation.bcc?.length ? { bcc: operation.bcc } : {}),
        subject: operation.subject,
      },
    })) as ThreadMessage;
    check();
    return { message: plainMessage(message) };
  }
  const threadId = operation.threadId;
  if (operation.action === "message-page") {
    const page = (await invoke("messaging_thread_messages", {
      ...args,
      threadId,
      before: operation.before ?? null,
    })) as ThreadMessagePage;
    check();
    return {
      messages: page.messages.filter((message) => message.threadId === threadId).map(plainMessage),
      earlier: page.earlier,
    };
  }
  if (operation.action !== "message-reply") throw new Error("Unknown messaging operation.");
  const mail =
    account.provider === "email" && (operation.cc?.length || operation.bcc?.length)
      ? {
          ...(operation.cc?.length ? { cc: operation.cc } : {}),
          ...(operation.bcc?.length ? { bcc: operation.bcc } : {}),
        }
      : undefined;
  const message = (await invoke("messaging_reply", {
    ...args,
    threadId,
    body: operation.body,
    requestId,
    ...(mail ? { mail } : {}),
  })) as ThreadMessage;
  check();
  return { message: plainMessage(message) };
}
