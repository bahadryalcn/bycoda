import { getGroupLockView } from "../../group-lock/public/projectLock";
import type { RemoteMessageOperation } from "../../inbox/public/remoteInbox";
import { isManagedMessageAction, runManagedMessage } from "../model/managedMessages";
import { isMessagingProviderEnabled } from "../model/messagingProviders";
import { messagingPurgeGeneration } from "../model/messagingCache";
import type {
  MessagingAccount,
  MessageThread,
  ThreadMessage,
  ThreadMessagePage,
} from "../model/messagingTypes";

type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

function plainMessage(message: ThreadMessage) {
  const { id, threadId, author, authorAddress, at, body, outbound, attachments } = message;
  return {
    id,
    threadId,
    author,
    authorAddress,
    at,
    body,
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
    return {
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
  const message = (await invoke("messaging_reply", {
    ...args,
    threadId,
    body: operation.body,
    requestId,
  })) as ThreadMessage;
  check();
  return { message: plainMessage(message) };
}
