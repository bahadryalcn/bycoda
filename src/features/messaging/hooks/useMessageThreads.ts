import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorText } from "../../../shared/lib/errors";
import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";
import { listMessageThreads } from "../model/messagingApi";
import { useStableValue } from "../../../shared/hooks/useStableValue";
import type { MessageThread, MessagingAccount, MessagingProvider } from "../model/messagingTypes";
import {
  accountFailures,
  applyAccountResult,
  mergeThreads,
  patchAccountThread,
  type AccountThreads,
  type AccountThreadsResult,
} from "../model/messageThreads";
import {
  accountGeneration,
  subscribeMessagingCaches,
  syncMessagingAccounts,
  threadListCache,
} from "../model/messagingCache";
import "../model/messagingLockPurge";

export const MESSAGES_REFRESH_INTERVAL_MS = 60_000;

// Last-good threads per account survive tab switches while the account stays connected.
let lastLoadedAt: number | null = null;

function shareThreads(previous: MessageThread[], incoming: MessageThread[]): MessageThread[] {
  const byId = new Map(previous.map((thread) => [thread.id, thread]));
  const shared = incoming.map((thread) => {
    const old = byId.get(thread.id);
    return old &&
      old.accountId === thread.accountId &&
      old.provider === thread.provider &&
      old.title === thread.title &&
      old.preview === thread.preview &&
      old.updatedAt === thread.updatedAt &&
      old.unread === thread.unread &&
      old.url === thread.url &&
      old.participants.length === thread.participants.length &&
      old.participants.every((participant, index) => participant === thread.participants[index])
      ? old
      : thread;
  });
  return previous.length === shared.length &&
    shared.every((thread, index) => thread === previous[index])
    ? previous
    : shared;
}

function loadAccount(account: MessagingAccount): Promise<AccountThreadsResult> {
  return Promise.resolve()
    .then(() => listMessageThreads(account.id))
    .then(
      (threads): AccountThreadsResult =>
        Array.isArray(threads)
          ? { ok: true, threads }
          : { ok: false, error: "The account returned an unexpected response." },
      (error: unknown): AccountThreadsResult => ({ ok: false, error: errorText(error) }),
    );
}

/**
 * Threads of one service's connected accounts, newest first. Pass every account: all of them
 * load in parallel, so switching services is instant, and the caches are synced against the
 * full list, so a partial one would drop the other services. Each account loads and lands on
 * its own, so a slow one delays no other; a failed account keeps its last-good threads and
 * reports its error. Reads of one account never overlap. `loading` is about the shown service.
 * `active` (panel shown, window focused) enables the periodic refresh, nothing polls otherwise.
 * `accountId` narrows the visible results and manual refresh to a single mailbox.
 */
export function useMessageThreads(
  accounts: readonly MessagingAccount[],
  provider: MessagingProvider,
  active: boolean,
  accountId: string | null = null,
) {
  const connected = useMemo(() => accounts.filter((account) => account.connected), [accounts]);
  const shown = useMemo(
    () =>
      connected.filter(
        (account) => account.provider === provider && (!accountId || account.id === accountId),
      ),
    [connected, provider, accountId],
  );
  const identity = connected.map((account) => `${account.id}:${account.updatedAt}`).join("\n");
  const connectedRef = useRef(connected);
  const [byAccount, setByAccount] = useState<Record<string, AccountThreads>>(() =>
    Object.fromEntries(threadListCache),
  );
  const [loadingIds, setLoadingIds] = useState<readonly string[]>([]);
  // The generation each running read started with, by account.
  const inFlight = useRef(new Map<string, number>());
  // Accounts that changed during their read and were then refreshed: they load again after it.
  const queued = useRef(new Set<string>());
  const alive = useRef(true);

  /** `accountIds` limits the load to those accounts; the others keep their current result. */
  const refresh = useCallback((accountIds?: readonly string[]) => {
    const settle = (
      account: MessagingAccount,
      generation: number,
      result: AccountThreadsResult,
    ) => {
      // The account was removed, disconnected or re-identified while this read was in flight.
      if (accountGeneration(account.id) !== generation) return;
      const previous = threadListCache.get(account.id);
      const applied = applyAccountResult(previous, result);
      const threads = previous ? shareThreads(previous.threads, applied.threads) : applied.threads;
      const next =
        previous &&
        threads === previous.threads &&
        applied.error === previous.error &&
        applied.loaded === previous.loaded
          ? previous
          : { ...applied, threads };
      threadListCache.set(account.id, next);
      if (alive.current)
        setByAccount((previous) =>
          previous[account.id] === next ? previous : { ...previous, [account.id]: next },
        );
    };
    const load = (account: MessagingAccount) => {
      const { id } = account;
      const generation = accountGeneration(id);
      inFlight.current.set(id, generation);
      loadAccount(account)
        .then((result) => settle(account, generation, result))
        .catch((error: unknown) => console.error("Messages refresh failed:", error))
        .finally(() => {
          inFlight.current.delete(id);
          lastLoadedAt = monotonicNow();
          if (!alive.current) return;
          // Never reload only because the caches were dropped: a group lock does that too.
          const current = connectedRef.current.find((other) => other.id === id);
          if (queued.current.delete(id) && current) load(current);
          setLoadingIds([...inFlight.current.keys()]);
        });
    };
    // Drops caches of accounts that left or changed before any read starts.
    syncMessagingAccounts(connectedRef.current);
    for (const account of connectedRef.current) {
      if (accountIds && !accountIds.includes(account.id)) continue;
      const running = inFlight.current.get(account.id);
      if (running === undefined) load(account);
      else if (running !== accountGeneration(account.id)) queued.current.add(account.id);
    }
    setLoadingIds([...inFlight.current.keys()]);
  }, []);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    connectedRef.current = connected;
  }, [connected]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Subscribe to external cache invalidations so a removed account's threads disappear immediately.
  useEffect(
    () =>
      subscribeMessagingCaches((accountId) => {
        if (!alive.current) return;
        setByAccount((previous) => {
          if (!(accountId in previous)) return previous;
          const next = { ...previous };
          delete next[accountId];
          return next;
        });
      }),
    [],
  );

  // First load and every change to the connected account set.
  useEffect(() => {
    refresh();
  }, [identity, refresh]);

  useEffect(() => {
    if (!active) return;
    if (lastLoadedAt != null && elapsedSince(lastLoadedAt) >= MESSAGES_REFRESH_INTERVAL_MS)
      refresh();
    const timer = window.setInterval(() => refresh(), MESSAGES_REFRESH_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [active, refresh]);

  const patchThread = useCallback(
    (
      thread: MessageThread,
      patch: Partial<Pick<MessageThread, "preview" | "updatedAt" | "unread">>,
    ) => {
      const next = patchAccountThread(threadListCache.get(thread.accountId), thread.id, patch);
      if (!next) return;
      threadListCache.set(thread.accountId, next);
      if (alive.current) setByAccount((previous) => ({ ...previous, [thread.accountId]: next }));
    },
    [],
  );

  const merged = useMemo(() => mergeThreads(shown, byAccount), [shown, byAccount]);
  const threads = useStableValue(
    merged,
    (previous, next) =>
      previous.length === next.length && previous.every((thread, index) => thread === next[index]),
  );
  const failures = useMemo(() => accountFailures(shown, byAccount), [shown, byAccount]);
  const loaded = shown.every(
    (account) => byAccount[account.id]?.loaded || byAccount[account.id]?.error,
  );
  const loading = shown.some((account) => loadingIds.includes(account.id));
  const manualRefresh = useCallback(
    () => refresh(accountId ? [accountId] : undefined),
    [refresh, accountId],
  );
  const refreshAccounts = useCallback(
    (accountIds: readonly string[]) => refresh(accountIds),
    [refresh],
  );
  return {
    threads,
    failures,
    loading,
    loaded,
    refresh: manualRefresh,
    refreshAccounts,
    patchThread,
  };
}
