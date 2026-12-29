import { useSyncExternalStore } from "react";
import { t } from "../../../shared/i18n";
import type { MessageThread, MessagingAccount, MessagingProvider } from "./messagingTypes";

/** Thread ids are only unique within one account. */
export function threadKey(thread: Pick<MessageThread, "accountId" | "id">): string {
  return JSON.stringify([thread.accountId, thread.id]);
}

/** Mail snippets can end halfway through an Outlook conditional comment. */
export function threadPreview(thread: MessageThread): string {
  const text =
    thread.provider === "email"
      ? thread.preview.replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
      : thread.preview;
  return text.replace(/\s+/g, " ").trim();
}

/** Last-good threads of one account plus the error or partial warning of its newest load. */
export type AccountThreads = {
  threads: MessageThread[];
  error: string | null;
  warning?: string | null;
  loaded: boolean;
  successAt?: number;
  retryAt?: number;
};

export type AccountThreadsResult =
  | { ok: true; threads: MessageThread[]; warning?: string | null }
  | { ok: false; error: string };

/** A failed refresh keeps the previously loaded threads and records the error beside them. */
export function applyAccountResult(
  previous: AccountThreads | undefined,
  result: AccountThreadsResult,
): AccountThreads {
  if (result.ok) {
    return {
      threads: result.threads,
      error: null,
      ...(result.warning ? { warning: result.warning } : {}),
      loaded: true,
    };
  }
  return {
    threads: previous?.threads ?? [],
    error: result.error,
    loaded: previous?.loaded ?? false,
  };
}

/** Threads of the given accounts, newest first; a stable key order breaks ties. */
export function mergeThreads(
  accounts: readonly MessagingAccount[],
  byAccount: Readonly<Record<string, AccountThreads | undefined>>,
): MessageThread[] {
  const seen = new Set<string>();
  const merged: MessageThread[] = [];
  for (const account of accounts)
    for (const thread of byAccount[account.id]?.threads ?? []) {
      // Native rows carry their account; trust the account we asked instead.
      const owned = thread.accountId === account.id ? thread : { ...thread, accountId: account.id };
      const key = threadKey(owned);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(owned);
    }
  return merged.sort((a, b) => {
    const delta = (b.updatedAt || 0) - (a.updatedAt || 0);
    if (delta !== 0) return delta;
    const ka = threadKey(a);
    const kb = threadKey(b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
}

export type AccountFailure = { account: MessagingAccount; error: string; partial?: boolean };

export function accountFailures(
  accounts: readonly MessagingAccount[],
  byAccount: Readonly<Record<string, AccountThreads | undefined>>,
): AccountFailure[] {
  const failures: AccountFailure[] = [];
  for (const account of accounts) {
    const entry = byAccount[account.id];
    if (entry?.error) failures.push({ account, error: entry.error });
    else if (entry?.warning) failures.push({ account, error: entry.warning, partial: true });
  }
  return failures;
}

export type MessageFilters = {
  hiddenAccountIds: string[];
};

export const DEFAULT_MESSAGE_FILTERS: MessageFilters = {
  hiddenAccountIds: [],
};

/** Drops hidden ids of accounts that no longer exist. */
export function pruneMessageFilters(
  filters: MessageFilters,
  accounts: readonly MessagingAccount[],
): MessageFilters {
  const ids = new Set(accounts.map((account) => account.id));
  return {
    hiddenAccountIds: filters.hiddenAccountIds.filter((id) => ids.has(id)),
  };
}

/** One count when accounts are hidden, as the shared filter trigger shows it. */
export function messageFilterCount(filters: MessageFilters): number {
  return filters.hiddenAccountIds.length > 0 ? 1 : 0;
}

export function toggleListValue<T>(values: readonly T[], value: T): T[] {
  return values.includes(value) ? values.filter((entry) => entry !== value) : [...values, value];
}

/** Applies the account filter and a case-insensitive search over title, preview and participants. */
export function filterThreads(
  threads: readonly MessageThread[],
  filters: MessageFilters,
  search: string,
): MessageThread[] {
  const hiddenAccounts = new Set(filters.hiddenAccountIds);
  const terms = search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return threads.filter((thread) => {
    if (hiddenAccounts.has(thread.accountId)) return false;
    if (terms.length === 0) return true;
    const haystack = [thread.title, threadPreview(thread), ...thread.participants]
      .join("\n")
      .toLocaleLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

/** Moves a thread forward after a reply so the list reflects the sent message right away. */
export function patchAccountThread(
  state: AccountThreads | undefined,
  threadId: string,
  patch: Partial<Pick<MessageThread, "preview" | "updatedAt" | "unread">>,
): AccountThreads | undefined {
  if (!state) return state;
  return {
    ...state,
    threads: state.threads.map((thread) =>
      thread.id === threadId ? { ...thread, ...patch } : thread,
    ),
  };
}

// Local read marks for this app run; the server's read state is never changed.
const seenAt = new Map<string, number>();

const listeners = new Set<() => void>();
let revision = 0;
function subscribeSeen(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function seenRevision() {
  return revision;
}
export function useThreadSeenRevision() {
  return useSyncExternalStore(subscribeSeen, seenRevision, seenRevision);
}
export function supportsThreadUnread(provider: MessagingProvider) {
  return provider === "email" || provider === "slack";
}
export function markThreadSeen(thread: MessageThread): void {
  const key = threadKey(thread);
  if ((seenAt.get(key) ?? -Infinity) >= thread.updatedAt) return;
  seenAt.set(key, thread.updatedAt);
  revision++;
  for (const notify of listeners) notify();
}

export function threadUnread(thread: MessageThread): boolean {
  if (!supportsThreadUnread(thread.provider) || !thread.unread) return false;
  const seen = seenAt.get(threadKey(thread));
  return seen == null || seen < thread.updatedAt;
}

export function resetThreadSeenForTests(): void {
  seenAt.clear();
}

const MESSAGING_PROVIDERS: readonly MessagingProvider[] = ["email", "slack", "discord", "teams"];

/** Whether `id` names a messaging provider the app knows, offered or paused. */
export const isKnownMessagingProvider = (id: string): boolean =>
  MESSAGING_PROVIDERS.some((provider) => provider === id);

/** The Inbox sources these accounts supply: one per service with an account, in a fixed order. */
export function messagingSources(accounts: readonly MessagingAccount[]): MessagingProvider[] {
  return MESSAGING_PROVIDERS.filter((provider) =>
    accounts.some((account) => account.provider === provider),
  );
}

/** The translated name of a service's Inbox source; call it while rendering. */
export function messagingSourceLabel(provider: MessagingProvider): string {
  return provider === "email" ? t("Mail") : messagingProviderLabel(provider);
}

/** The translated provider name; call it while rendering so it follows the language. */
export function messagingProviderLabel(provider: MessagingProvider): string {
  switch (provider) {
    case "email":
      return t("Email");
    case "slack":
      return t("Slack");
    case "discord":
      return t("Discord");
    case "teams":
      return t("Microsoft Teams");
  }
}
