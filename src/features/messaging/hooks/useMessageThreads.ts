import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorText } from "../../../shared/lib/errors";
import { coalesceRead, isReadFresh } from "../../../shared/lib/readPolicy";
import { monotonicNow } from "../../../shared/lib/time/timestamps";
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
  accountIdentity,
  isCurrentMessagingAccount,
  messagingRetryAt,
  runMessagingRead,
  subscribeMessagingAccountSync,
  subscribeMessagingCaches,
  syncMessagingAccounts,
  threadListCache,
} from "../model/messagingCache";
import { hydrateAccountThreads } from "../model/messagingSnapshots";
import "../model/messagingLockPurge";

export const MESSAGES_REFRESH_INTERVAL_MS = 60_000;

const listReads = new Map<string, Promise<AccountThreads | undefined>>();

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
      (result): AccountThreadsResult => {
        if (Array.isArray(result)) return { ok: true, threads: result };
        if (result && typeof result === "object" && Array.isArray(result.threads)) {
          return {
            ok: true,
            threads: result.threads,
            ...(typeof result.warning === "string" && result.warning
              ? { warning: result.warning }
              : {}),
          };
        }
        return { ok: false, error: "The account returned an unexpected response." };
      },
      (error: unknown): AccountThreadsResult => ({ ok: false, error: errorText(error) }),
    );
}

function readAccount(account: MessagingAccount, generation: number) {
  const key = JSON.stringify([accountIdentity(account), generation, "list"]);
  const current = () =>
    accountGeneration(account.id) === generation && isCurrentMessagingAccount(account);
  return coalesceRead(listReads, key, async () => {
    if (!current()) return undefined;
    const result = await runMessagingRead(account.id, generation, () => loadAccount(account));
    if (!result || !current()) return undefined;
    const previous = threadListCache.get(account.id);
    const applied = applyAccountResult(previous, result);
    const next = {
      ...applied,
      threads: previous ? shareThreads(previous.threads, applied.threads) : applied.threads,
      ...(result.ok
        ? result.warning
          ? { successAt: undefined, retryAt: messagingRetryAt() }
          : { successAt: Date.now() }
        : { successAt: previous?.successAt, retryAt: messagingRetryAt() }),
    };
    threadListCache.set(account.id, next);
    return next;
  });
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
  const identity = JSON.stringify(connected.map(accountIdentity));
  const connectedRef = useRef(connected);
  const [byAccount, setByAccount] = useState<Record<string, AccountThreads>>(() =>
    Object.fromEntries(threadListCache),
  );
  const [loadingIds, setLoadingIds] = useState<readonly string[]>([]);
  // The generation each running read started with, by account.
  const inFlight = useRef(new Map<string, number>());
  const alive = useRef(true);

  /** `accountIds` limits the load to those accounts; the others keep their current result. */
  const refresh = useCallback((accountIds?: readonly string[], force = false) => {
    for (const account of connectedRef.current) {
      const { id } = account;
      if (accountIds && !accountIds.includes(id)) continue;
      if (!isCurrentMessagingAccount(account)) continue;
      const generation = accountGeneration(id);
      const cached = threadListCache.get(id);
      if (
        !force &&
        cached &&
        (isReadFresh(cached.successAt, MESSAGES_REFRESH_INTERVAL_MS, Date.now()) ||
          (cached.retryAt ?? 0) > monotonicNow())
      ) {
        setByAccount((previous) =>
          previous[id] === cached ? previous : { ...previous, [id]: cached },
        );
        continue;
      }
      if (inFlight.current.get(id) === generation) continue;
      inFlight.current.set(id, generation);
      // A cold mailbox shows its protected snapshot while the network read runs.
      if (!cached?.loaded)
        hydrateAccountThreads(account, generation)
          .then((hydrated) => {
            if (!hydrated || !alive.current || accountGeneration(id) !== generation) return;
            setByAccount((previous) =>
              previous[id]?.loaded ? previous : { ...previous, [id]: hydrated },
            );
          })
          .catch((error: unknown) => console.warn("Messages snapshot failed:", error));
      readAccount(account, generation)
        .then((next) => {
          if (!next || !alive.current || accountGeneration(id) !== generation) return;
          setByAccount((previous) =>
            previous[id] === next ? previous : { ...previous, [id]: next },
          );
        })
        .finally(() => {
          if (inFlight.current.get(id) !== generation) return;
          inFlight.current.delete(id);
          if (alive.current) setLoadingIds([...inFlight.current.keys()]);
        })
        .catch((error: unknown) => console.error("Messages refresh failed:", error));
    }
    setLoadingIds([...inFlight.current.keys()]);
  }, []);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Detach this consumer from pending native reads on unmount.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Timers and native watch callbacks need the latest committed account set.
  useEffect(() => {
    connectedRef.current = connected;
  }, [connected]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Subscribe to external cache invalidations so a removed account's threads disappear immediately.
  useEffect(
    () =>
      subscribeMessagingCaches((accountId, accessError) => {
        if (!alive.current) return;
        inFlight.current.delete(accountId);
        setLoadingIds([...inFlight.current.keys()]);
        const failure = accessError && threadListCache.get(accountId);
        setByAccount((previous) => {
          if (failure) return { ...previous, [accountId]: failure };
          if (!(accountId in previous)) return previous;
          const next = { ...previous };
          delete next[accountId];
          return next;
        });
      }),
    [],
  );

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Synchronize the shared account cache with connected mailboxes.
  useEffect(() => {
    syncMessagingAccounts(connectedRef.current);
    refresh();
  }, [identity, refresh]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Resume reads when the external account store verifies authorization after a purge.
  useEffect(() => subscribeMessagingAccountSync(() => refresh()), [refresh]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Listen for reconnects and poll while the panel is active.
  useEffect(() => {
    if (!active) return;
    const revalidate = () => refresh();
    revalidate();
    window.addEventListener("online", revalidate);
    const timer = window.setInterval(revalidate, MESSAGES_REFRESH_INTERVAL_MS);
    return () => {
      window.removeEventListener("online", revalidate);
      window.clearInterval(timer);
    };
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

  const current = useStableValue(
    shown.filter(isCurrentMessagingAccount),
    (previous, next) =>
      previous.length === next.length &&
      previous.every((account, index) => account === next[index]),
  );
  const merged = useMemo(() => mergeThreads(current, byAccount), [current, byAccount]);
  const threads = useStableValue(
    merged,
    (previous, next) =>
      previous.length === next.length && previous.every((thread, index) => thread === next[index]),
  );
  const failures = useMemo(() => accountFailures(current, byAccount), [current, byAccount]);
  const loaded = shown.every(
    (account) =>
      isCurrentMessagingAccount(account) &&
      (byAccount[account.id]?.loaded || byAccount[account.id]?.error),
  );
  const loading = shown.some((account) => loadingIds.includes(account.id));
  const manualRefresh = useCallback(
    () => refresh(accountId ? [accountId] : undefined, true),
    [refresh, accountId],
  );
  const refreshAccounts = useCallback(
    (accountIds: readonly string[]) => refresh(accountIds, true),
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
