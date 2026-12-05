import { invoke } from "@tauri-apps/api/core";
import { accountGeneration, dropMessagingAccount } from "./messagingCache";
import type {
  BrowserSignInPoll,
  BrowserSignInPurpose,
  BrowserSignInStart,
  MailSendContent,
  MessageThread,
  MessagingAccount,
  MicrosoftDevicePoll,
  MicrosoftDevicePurpose,
  MicrosoftDeviceStart,
  SaveMessagingAccountInput,
  ThreadMessage,
  ThreadMessagePage,
} from "./messagingTypes";

/** Fired after an account is added, edited or removed so Settings and Inbox stay in step. */
export const MESSAGING_ACCOUNTS_CHANGE_EVENT = "bycoda:messaging-accounts-change";

export function notifyMessagingAccountsChange(): void {
  window.dispatchEvent(new Event(MESSAGING_ACCOUNTS_CHANGE_EVENT));
}

export function listMessagingAccounts(): Promise<MessagingAccount[]> {
  return invoke<MessagingAccount[]>("messaging_list_accounts");
}

export async function saveMessagingAccount(
  input: SaveMessagingAccountInput,
): Promise<MessagingAccount> {
  const account = await invoke<MessagingAccount>("messaging_save_account", { input });
  // A saved account may now be another identity or other credentials: its cached data goes.
  dropMessagingAccount(account.id);
  notifyMessagingAccountsChange();
  return account;
}

export async function removeMessagingAccount(accountId: string): Promise<void> {
  await invoke("messaging_remove_account", { accountId });
  dropMessagingAccount(accountId);
  notifyMessagingAccountsChange();
}

/** Clears the native list previews of one account, or of all accounts. */
export function forgetMessagePreviews(accountId?: string): void {
  Promise.resolve()
    .then(() => invoke("messaging_forget_previews", { accountId }))
    .catch((error: unknown) => console.warn("Could not clear message previews:", error));
}

export async function listMessageThreads(
  accountId: string,
  limit?: number,
): Promise<MessageThread[]> {
  const generation = accountGeneration(accountId);
  try {
    return await invoke<MessageThread[]>("messaging_list_threads", { accountId, limit });
  } finally {
    // Native calls can start in any order, so the clear at the drop may have come before this
    // load, which then saved its previews. It has ended now, so this clear comes after it.
    if (accountGeneration(accountId) !== generation) forgetMessagePreviews(accountId);
  }
}

/** The newest page of a conversation, or with `before` (a page's `earlier`) the page of older messages. */
export function listThreadMessages(
  accountId: string,
  threadId: string,
  before?: string,
  accountRevision?: number,
): Promise<ThreadMessagePage> {
  return invoke<ThreadMessagePage>("messaging_thread_messages", {
    accountId,
    threadId,
    before: before ?? null,
    ...(accountRevision === undefined ? {} : { accountRevision }),
  });
}

/** `requestId` must stay the same across retries of one send so it is never sent twice. */
export function replyToThread(
  accountId: string,
  threadId: string,
  body: string,
  requestId: string,
  mail?: MailSendContent,
): Promise<ThreadMessage> {
  return invoke<ThreadMessage>("messaging_reply", {
    accountId,
    threadId,
    body,
    requestId,
    ...(mail ? { mail } : {}),
  });
}

export function sendMail(
  accountId: string,
  body: string,
  requestId: string,
  mail: MailSendContent,
): Promise<ThreadMessage> {
  return invoke<ThreadMessage>("messaging_send_mail", { accountId, body, requestId, mail });
}

export function startMicrosoftDeviceSignIn(
  purpose: MicrosoftDevicePurpose,
  clientId?: string,
  tenant?: string,
): Promise<MicrosoftDeviceStart> {
  return invoke<MicrosoftDeviceStart>("messaging_microsoft_device_start", {
    purpose,
    clientId: clientId?.trim() || null,
    tenant: tenant?.trim() || null,
  });
}

export function pollMicrosoftDeviceSignIn(handle: string): Promise<MicrosoftDevicePoll> {
  return invoke<MicrosoftDevicePoll>("messaging_microsoft_device_poll", { handle });
}

export function startBrowserSignIn(
  purpose: BrowserSignInPurpose,
  options: { clientId?: string; clientSecret?: string; loginHint?: string } = {},
): Promise<BrowserSignInStart> {
  return invoke<BrowserSignInStart>("messaging_browser_sign_in_start", {
    purpose,
    clientId: options.clientId?.trim() || null,
    clientSecret: options.clientSecret?.trim() || null,
    loginHint: options.loginHint?.trim() || null,
  });
}

export function pollBrowserSignIn(handle: string): Promise<BrowserSignInPoll> {
  return invoke<BrowserSignInPoll>("messaging_browser_sign_in_poll", { handle });
}

export function cancelBrowserSignIn(handle: string): Promise<void> {
  return invoke("messaging_browser_sign_in_cancel", { handle });
}
