import { useCallback, useEffect, useRef, useState } from "react";
import { errorText } from "../../../shared/lib/errors";
import { coalesceRead, isReadFresh } from "../../../shared/lib/readPolicy";
import { monotonicNow } from "../../../shared/lib/time/timestamps";
import { listThreadMessages } from "../model/messagingApi";
import type { MessageThread, ThreadMessage, ThreadMessagePage } from "../model/messagingTypes";
import {
  appendThreadMessage,
  extendThreadPage,
  refreshThreadPage,
  type ThreadPageState,
} from "../model/threadMessages";
import { threadKey } from "../model/messageThreads";
import {
  accountGeneration,
  isAccountLive,
  messagingAccountRevision,
  rememberThreadFailure,
  rememberThreadPage,
  runMessagingRead,
  subscribeMessagingCaches,
  threadPageCache,
  threadPageFailures,
} from "../model/messagingCache";
import { readCachedThreadPage } from "../model/messagingSnapshots";

export const THREAD_REFRESH_INTERVAL_MS = 60_000;

const newestReads = new Map<
  string,
  Promise<{ page: ThreadPageState; activityAt: number } | undefined>
>();
const earlierReads = new Map<string, Promise<ThreadMessagePage | undefined>>();

type LoadedState = {
  key: string;
  page: ThreadPageState | null;
  error: string | null;
  /** The page came from the protected snapshot; the first network page replaces it. */
  hydrated?: boolean;
};

type EarlierState = { key: string; loading: boolean; error: string | null };

/**
 * Messages of one thread, oldest first, as the newest page plus any earlier pages the reader
 * opened. A refresh merges the newest page into what is loaded instead of replacing it; a
 * response for a thread that is no longer the requested one is dropped; the cached newest page
 * shows at once while a reload runs.
 */
export function useThreadMessages(thread: MessageThread, accountRevision?: number) {
  const key = threadKey(thread);
  const { accountId, id: threadId, provider, updatedAt } = thread;
  const generation = accountGeneration(accountId);
  const verifiedRevision = messagingAccountRevision(accountId);
  const revision = accountRevision ?? verifiedRevision;
  const scope = JSON.stringify([key, provider, generation, revision]);
  // A linked conversation can reuse data only after its caller verified the account revision.
  const authorized =
    accountRevision === undefined
      ? generation === 0 || isAccountLive(accountId)
      : accountRevision === verifiedRevision;
  const cached = authorized ? threadPageCache.get(key) : undefined;
  const cachedPage = cached?.read?.revision === revision ? (cached ?? null) : null;
  const [state, setState] = useState<LoadedState>(() => ({
    key: scope,
    page: cachedPage,
    error: null,
  }));
  const [earlierState, setEarlierState] = useState<EarlierState>({
    key: scope,
    loading: false,
    error: null,
  });
  const [loadingScope, setLoadingScope] = useState<string | null>(null);
  const request = useRef(0);
  const earlierRequest = useRef(0);
  const earlierPending = useRef(false);

  /** `replace` (an explicit reload) starts over from the newest page; a refresh merges into it. */
  const load = useCallback(
    function loadPage(replace: boolean): void {
      if (!authorized || accountGeneration(accountId) !== generation) return;
      const cached = threadPageCache.get(key);
      const read = cached?.read;
      const failure = threadPageFailures.get(key);
      // A conversation with nothing in memory shows its protected snapshot until the network
      // answers, and keeps showing it when the network read fails (offline).
      const hydrate = () => {
        if (cached || revision === undefined || (provider !== "email" && provider !== "slack"))
          return;
        const token = request.current;
        readCachedThreadPage(accountId, generation, revision, threadId)
          .then((page) => {
            if (!page || token !== request.current) return;
            setState((previous) =>
              previous.key === scope && previous.page
                ? previous
                : {
                    key: scope,
                    page,
                    error: previous.key === scope ? previous.error : null,
                    hydrated: true,
                  },
            );
          })
          .catch((error: unknown) => console.warn("Conversation snapshot failed:", error));
      };
      if (!replace && !newestReads.has(scope) && failure && failure.retryAt > monotonicNow()) {
        setLoadingScope(null);
        setState((previous) => ({
          key: scope,
          page: previous.key === scope ? previous.page : (cached ?? null),
          error: failure.error,
          hydrated: previous.key === scope && previous.hydrated,
        }));
        hydrate();
        return;
      }
      if (
        !replace &&
        !newestReads.has(scope) &&
        read?.revision === revision &&
        (!updatedAt || read?.activityAt === updatedAt) &&
        isReadFresh(read?.successAt, THREAD_REFRESH_INTERVAL_MS, Date.now())
      ) {
        setLoadingScope(null);
        if (cached) {
          rememberThreadPage(key, cached);
          setState((previous) =>
            previous.key === scope && previous.page
              ? previous
              : { key: scope, page: cached, error: null },
          );
        }
        return;
      }
      const token = ++request.current;
      // Stale once a newer load started, or the account was dropped (removed, disconnected, re-identified).
      const stale = () => token !== request.current || accountGeneration(accountId) !== generation;
      setLoadingScope(scope);
      hydrate();
      coalesceRead(newestReads, scope, async () => {
        try {
          const page = await runMessagingRead(accountId, generation, () =>
            listThreadMessages(accountId, threadId, undefined, revision),
          );
          if (!page || accountGeneration(accountId) !== generation) return undefined;
          if (!Array.isArray(page.messages))
            throw new Error("The account returned an unexpected response.");
          // Before the first successful read only locally sent replies enter memory.
          // Keep those while replacing the separate, potentially stale disk snapshot.
          const local = threadPageCache.get(key);
          const newest = refreshThreadPage(
            local && !local.read
              ? { messages: local.messages, earlier: page.earlier ?? null }
              : null,
            page,
          );
          threadPageFailures.delete(key);
          rememberThreadPage(key, {
            ...newest,
            read: { activityAt: updatedAt, revision, successAt: Date.now() },
          });
          return { page: newest, activityAt: updatedAt };
        } catch (error) {
          if (accountGeneration(accountId) === generation)
            rememberThreadFailure(key, errorText(error));
          throw error;
        }
      })
        .then((newest) => {
          if (!newest || stale()) return;
          setState((previous) => ({
            key: scope,
            page: refreshThreadPage(
              replace || previous.key !== scope || previous.hydrated ? null : previous.page,
              newest.page,
            ),
            error: null,
          }));
          if (updatedAt > newest.activityAt) loadPage(false);
        })
        .catch((error: unknown) => {
          if (stale()) return;
          setState((previous) => ({
            key: scope,
            page: previous.key === scope ? previous.page : null,
            error: errorText(error),
            hydrated: previous.key === scope && previous.hydrated,
          }));
        })
        .finally(() => {
          if (token === request.current) setLoadingScope(null);
        });
    },
    [accountId, authorized, generation, key, provider, revision, scope, threadId, updatedAt],
  );

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Drop the conversation and outstanding reads when the shared account cache is cleared.
  useEffect(
    () =>
      subscribeMessagingCaches((dropped) => {
        if (dropped !== accountId) return;
        request.current += 1;
        earlierRequest.current += 1;
        earlierPending.current = false;
        setLoadingScope(null);
        setState({ key: scope, page: null, error: null });
        setEarlierState({
          key: scope,
          loading: false,
          error: null,
        });
      }),
    [accountId, scope],
  );

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Refresh native messages on activity and detach visibility listeners on unmount.
  useEffect(() => {
    load(false);
    const revalidate = () => {
      if (document.visibilityState === "visible") load(false);
    };
    window.addEventListener("focus", revalidate);
    window.addEventListener("online", revalidate);
    document.addEventListener("visibilitychange", revalidate);
    return () => {
      request.current += 1;
      window.removeEventListener("focus", revalidate);
      window.removeEventListener("online", revalidate);
      document.removeEventListener("visibilitychange", revalidate);
    };
  }, [load]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Invalidate outstanding pagination requests when the thread changes or unmounts.
  useEffect(
    () => () => {
      earlierRequest.current += 1;
      earlierPending.current = false;
    },
    [scope],
  );

  const view =
    authorized && state.key === scope
      ? state
      : {
          key: scope,
          page: cachedPage,
          error: null,
        };
  const cursor = view.page?.earlier ?? null;

  const loadEarlier = useCallback(() => {
    if (
      !authorized ||
      !cursor ||
      earlierPending.current ||
      accountGeneration(accountId) !== generation
    )
      return;
    const token = ++earlierRequest.current;
    earlierPending.current = true;
    setEarlierState({ key: scope, loading: true, error: null });
    const readKey = JSON.stringify([scope, cursor]);
    coalesceRead(earlierReads, readKey, () =>
      runMessagingRead(accountId, generation, () =>
        listThreadMessages(accountId, threadId, cursor, revision),
      ),
    )
      .then((page) => {
        if (
          !page ||
          token !== earlierRequest.current ||
          accountGeneration(accountId) !== generation
        )
          return;
        const messages = Array.isArray(page.messages) ? page.messages : [];
        setState((previous) => {
          if (previous.key !== scope || !previous.page) return previous;
          const next = extendThreadPage(previous.page, cursor, { messages, earlier: page.earlier });
          return next ? { ...previous, page: next } : previous;
        });
        setEarlierState({ key: scope, loading: false, error: null });
      })
      .catch((error: unknown) => {
        if (token !== earlierRequest.current || accountGeneration(accountId) !== generation) return;
        setEarlierState({ key: scope, loading: false, error: errorText(error) });
      })
      .finally(() => {
        if (token === earlierRequest.current) earlierPending.current = false;
      });
  }, [accountId, authorized, cursor, generation, revision, scope, threadId]);

  /** Adds a sent message to this thread, even if the user moved to another thread meanwhile. */
  const append = useCallback(
    (message: ThreadMessage) => {
      if (!authorized || accountGeneration(accountId) !== generation) return;
      const cached = threadPageCache.get(key);
      const next = {
        ...cached,
        messages: appendThreadMessage(cached?.messages ?? [], message),
        earlier: cached?.earlier ?? null,
      };
      // A reply sent after its account was dropped stays out of the cache.
      if (isAccountLive(accountId)) rememberThreadPage(key, next);
      setState((previous) =>
        previous.key === scope
          ? {
              ...previous,
              page: {
                messages: appendThreadMessage(previous.page?.messages ?? [], message),
                earlier: previous.page?.earlier ?? null,
              },
            }
          : previous,
      );
    },
    [accountId, authorized, generation, key, scope],
  );

  const reload = useCallback(() => load(true), [load]);
  const earlier = earlierState.key === scope ? earlierState : null;
  return {
    messages: view.page?.messages ?? null,
    error: view.error,
    loading: loadingScope === scope,
    reload,
    append,
    hasEarlier: cursor !== null,
    loadingEarlier: earlier?.loading ?? false,
    earlierError: earlier?.error ?? null,
    loadEarlier,
  };
}
