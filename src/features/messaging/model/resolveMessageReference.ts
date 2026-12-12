import type { MessageThreadReference } from "../../../shared/model/integrationLinks";
import { t } from "../../../shared/i18n";
import { listMessagingAccounts } from "./messagingApi";
import { messagingPurgeGeneration, syncMessagingAccounts, threadListCache } from "./messagingCache";
import type { MessageThread } from "./messagingTypes";

/** Reauthorize the exact account and its revision before reading any messages. */
export async function resolveMessageReference(target: MessageThreadReference, signal: AbortSignal) {
  const privacyGeneration = messagingPurgeGeneration();
  const accounts = await listMessagingAccounts();
  signal.throwIfAborted();
  if (privacyGeneration !== messagingPurgeGeneration()) throw new Error(t("Locked"));
  const account = accounts.find(
    (candidate) =>
      candidate.id === target.accountId &&
      candidate.provider === target.provider &&
      candidate.connected &&
      candidate.updatedAt === target.revision,
  );
  if (!account) throw new Error(t("No account connected"));

  syncMessagingAccounts(accounts);
  const summary = threadListCache
    .get(account.id)
    ?.threads.find(
      (candidate) =>
        candidate.id === target.threadId &&
        candidate.provider === account.provider &&
        candidate.accountId === account.id,
    );
  const thread: MessageThread = summary ?? {
    id: target.threadId,
    accountId: account.id,
    provider: account.provider,
    title: t("Conversation"),
    participants: [],
    preview: "",
    unread: false,
    updatedAt: 0,
  };
  return { account, thread };
}
