import { useCallback, type MutableRefObject } from "react";
import { flushSync } from "react-dom";
import type { setSessions } from "../../../features/sessions/model/sessionsStore";
import { getSession } from "../../../features/sessions/data/sessionStore";
import { rememberLoadedSession } from "../../../features/sessions/data/sessionCache";
import { sessionWorkCwd, type Session } from "../../../features/sessions/model/session";
import { leafIds, newTab, type WorkspaceTab } from "../../../features/workspace/model/layout";
import { bindHarnessSession, isLiveHarness } from "../../../integrations/harness";
import { type WindowMovePosition } from "../../model/windowTransferPopout";
import {
  reserveSessionWindow,
  remoteSessionOwnershipKey,
} from "../../model/sessionWindowOwnership";
import { remoteSessionFor } from "../../../features/connections/model/connections";
import { prefetchLocalSessionPage } from "../../../features/connections/model/localSessionPagePreview";
import { isRemoteProjectPath, sameProjectPath } from "../../../features/projects/model/recents";
import { getGroupLockView } from "../../../features/group-lock/model/groupLock";
import { isProjectLockedIn } from "../../../features/group-lock/model/lockState";

export interface SessionLoadingDeps {
  sessionsRef: { current: Session[] };
  setSessions: typeof setSessions;
  setTabs: (update: WorkspaceTab[] | ((previous: WorkspaceTab[]) => WorkspaceTab[])) => void;
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  onPopOutPane: (paneId: string, position: WindowMovePosition) => void;
  lastPersisted: MutableRefObject<Map<string, string>>;
  loadedSessionCache: MutableRefObject<Map<string, Session>>;
  sessionLoads: MutableRefObject<Map<string, Promise<Session | null>>>;
  sessionLoadEpochs: MutableRefObject<Map<string, number>>;
  openingSessionIds: MutableRefObject<Set<string>>;
  removingSessionIds: MutableRefObject<Set<string>>;
  activeSessionPrefetch: MutableRefObject<Promise<Session | null> | null>;
  sidebarCwd: string;
  refreshHistory: (cwd: string) => Promise<void>;
}

/** Stored-session loading: cache, in-flight loads, open-on-demand and pop-out. */
export function useSessionLoading({
  sessionsRef,
  setSessions,
  setTabs,
  tabsRef,
  onPopOutPane,
  lastPersisted,
  loadedSessionCache,
  sessionLoads,
  sessionLoadEpochs,
  openingSessionIds,
  removingSessionIds,
  activeSessionPrefetch,
  sidebarCwd,
  refreshHistory,
}: SessionLoadingDeps) {
  const invalidateLoadedSession = useCallback((sessionId: string) => {
    openingSessionIds.current.delete(sessionId);
    loadedSessionCache.current.delete(sessionId);
    sessionLoads.current.delete(sessionId);
    sessionLoadEpochs.current.set(sessionId, (sessionLoadEpochs.current.get(sessionId) ?? 0) + 1);
  }, []);

  const loadStoredSession = useCallback((sessionId: string): Promise<Session | null> => {
    const cached = loadedSessionCache.current.get(sessionId);
    if (cached) {
      // The cache owns closed sessions only. Transfer this reference into
      // live state instead of retaining a stale duplicate while it changes.
      loadedSessionCache.current.delete(sessionId);
      return Promise.resolve(cached);
    }

    const pending = sessionLoads.current.get(sessionId);
    if (pending) return pending;

    const epoch = sessionLoadEpochs.current.get(sessionId) ?? 0;
    const loading = getSession(sessionId)
      .then((loaded) => {
        if (
          !loaded ||
          removingSessionIds.current.has(sessionId) ||
          (sessionLoadEpochs.current.get(sessionId) ?? 0) !== epoch
        ) {
          return null;
        }
        return loaded;
      })
      .catch(() => null);
    sessionLoads.current.set(sessionId, loading);
    void loading.then(() => {
      if (sessionLoads.current.get(sessionId) === loading) {
        sessionLoads.current.delete(sessionId);
      }
    });
    return loading;
  }, []);

  const ensureOpenSession = useCallback(
    async (sessionId: string): Promise<Session | null> => {
      const open = sessionsRef.current.find((session) => session.id === sessionId);
      if (open) return open;

      openingSessionIds.current.add(sessionId);
      const restored = await loadStoredSession(sessionId);
      if (!restored || removingSessionIds.current.has(sessionId)) {
        openingSessionIds.current.delete(sessionId);
        void refreshHistory(sidebarCwd);
        return null;
      }
      loadedSessionCache.current.delete(sessionId);
      const appeared = sessionsRef.current.find((session) => session.id === sessionId);
      if (appeared) return appeared;
      if (
        !restored.worktreeRemoved &&
        restored.providerSessionId &&
        isLiveHarness(restored.harness)
      ) {
        bindHarnessSession(
          restored.harness,
          restored.id,
          restored.providerSessionId,
          sessionWorkCwd(restored),
          restored.providerAccountId,
          restored.blocks,
        );
      }
      if (!sessionsRef.current.some((session) => session.id === restored.id)) {
        const next = [...sessionsRef.current, restored];
        sessionsRef.current = next;
        setSessions(next);
      }
      return restored;
    },
    [
      loadStoredSession,
      refreshHistory,
      sidebarCwd,
      loadedSessionCache,
      openingSessionIds,
      sessionsRef,
      removingSessionIds,
      setSessions,
      lastPersisted,
    ],
  );

  const onPopOutSession = useCallback(
    async (
      sessionId: string,
      position: { x: number; y: number; clientX?: number; clientY?: number },
    ) => {
      const epoch = sessionLoadEpochs.current.get(sessionId) ?? 0;
      const loaded =
        sessionsRef.current.find((entry) => entry.id === sessionId) ??
        (await loadStoredSession(sessionId));
      if (
        !loaded ||
        removingSessionIds.current.has(sessionId) ||
        (sessionLoadEpochs.current.get(sessionId) ?? 0) !== epoch ||
        isProjectLockedIn(getGroupLockView().lock, loaded.cwd) ||
        isProjectLockedIn(getGroupLockView().lock, sessionWorkCwd(loaded))
      )
        return;
      const remoteId = remoteSessionFor(loaded.id);
      const keys = [sessionId];
      if (isRemoteProjectPath(loaded.cwd) && !remoteId) return;
      if (isRemoteProjectPath(loaded.cwd) && remoteId)
        keys.push(remoteSessionOwnershipKey(loaded.cwd, remoteId));
      const release = await reserveSessionWindow(keys);
      if (!release) return;
      let retained = false;
      try {
        if (
          removingSessionIds.current.has(sessionId) ||
          (sessionLoadEpochs.current.get(sessionId) ?? 0) !== epoch ||
          isProjectLockedIn(getGroupLockView().lock, loaded.cwd) ||
          isProjectLockedIn(getGroupLockView().lock, sessionWorkCwd(loaded))
        )
          return;
        if (!sessionsRef.current.some((entry) => entry.id === sessionId))
          rememberLoadedSession(loadedSessionCache.current, loaded);
        const session = await ensureOpenSession(sessionId);
        if (
          !session ||
          !sameProjectPath(session.cwd, loaded.cwd) ||
          (remoteId && remoteSessionFor(session.id) !== remoteId) ||
          removingSessionIds.current.has(sessionId) ||
          (sessionLoadEpochs.current.get(sessionId) ?? 0) !== epoch ||
          isProjectLockedIn(getGroupLockView().lock, session.cwd) ||
          isProjectLockedIn(getGroupLockView().lock, sessionWorkCwd(session)) ||
          !sessionsRef.current.some((entry) => entry.id === sessionId)
        )
          return;
        if (!tabsRef.current.some((tab) => leafIds(tab.layout).includes(sessionId))) {
          flushSync(() => {
            const next = [...tabsRef.current, newTab(sessionId)];
            tabsRef.current = next;
            setTabs(next);
          });
        }
        retained = true;
        onPopOutPane(sessionId, position);
      } finally {
        await release(retained).catch((error) =>
          console.error("Conversation ownership release failed", error),
        );
      }
    },
    [ensureOpenSession, loadStoredSession, onPopOutPane],
  );

  const onPrefetchHistorySession = useCallback(
    (sessionId: string) => {
      if (removingSessionIds.current.has(sessionId)) return;
      const privacy = getGroupLockView();
      const epoch = sessionLoadEpochs.current.get(sessionId);
      const warmOwnerPage = (session: Session) => {
        if (
          !session.hostBinding?.created ||
          isProjectLockedIn(privacy.lock, session.cwd) ||
          isProjectLockedIn(privacy.lock, sessionWorkCwd(session))
        )
          return;
        prefetchLocalSessionPage(
          sessionId,
          session.hostBinding,
          () =>
            getGroupLockView() === privacy &&
            !removingSessionIds.current.has(sessionId) &&
            sessionLoadEpochs.current.get(sessionId) === epoch,
        );
      };
      const resident =
        sessionsRef.current.find((session) => session.id === sessionId) ??
        loadedSessionCache.current.get(sessionId);
      if (resident) {
        warmOwnerPage(resident);
        return;
      }
      if (sessionLoads.current.has(sessionId) || activeSessionPrefetch.current) return;
      const loading = loadStoredSession(sessionId);
      activeSessionPrefetch.current = loading;
      void loading.then((loaded) => {
        if (loaded) warmOwnerPage(loaded);
        if (
          loaded &&
          !removingSessionIds.current.has(sessionId) &&
          !sessionsRef.current.some((session) => session.id === sessionId)
        ) {
          rememberLoadedSession(loadedSessionCache.current, loaded);
        }
        if (activeSessionPrefetch.current === loading) {
          activeSessionPrefetch.current = null;
        }
      });
    },
    [loadStoredSession],
  );

  return {
    invalidateLoadedSession,
    ensureOpenSession,
    onPopOutSession,
    onPrefetchHistorySession,
  };
}
