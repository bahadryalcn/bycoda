import { workspaceFailureDetail } from "../../model/workspaceActionError";
import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { type LinkedWorkItem, type Session } from "../../../features/sessions/model/session";
import {
  setSessionLinkedWorkItem,
  setSessionPinned,
  type SessionSummary,
} from "../../../features/sessions/data/sessionStore";
import {
  mergeProjectHistorySummary,
  summaryFromSession,
} from "../../../features/sessions/data/sessionHistory";
import { t } from "../../../shared/i18n";
import { toast } from "../../../shared/ui/ToastRegion";
import { pathKey } from "../../../shared/lib/paths";
import type { useLinkedWorkItemPanelState } from "../bridges/useLinkedWorkItemPanels";
import type { useSessionLoading } from "./useSessionLoading";
import { patchLocalHostSession } from "../../../features/connections/model/localHostState";
import {
  resolvePinTarget,
  samePinTarget,
  type PinAttempt,
  type PinTarget,
} from "../../../features/sessions/data/sessionPinReceipts";

export interface HistorySessionMetaDeps {
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  history: SessionSummary[];
  setHistory: Dispatch<SetStateAction<SessionSummary[]>>;
  setStoredLinkedSessions: Dispatch<SetStateAction<SessionSummary[]>>;
  loadedSessionCache: MutableRefObject<Map<string, Session>>;
  invalidateLoadedSession: ReturnType<typeof useSessionLoading>["invalidateLoadedSession"];
  setLinkedWorkItemPanels: ReturnType<
    typeof useLinkedWorkItemPanelState
  >["setLinkedWorkItemPanels"];
  refreshHistory: (cwd: string) => Promise<unknown>;
  sidebarCwd: string;
}

export function useHistorySessionMeta(deps: HistorySessionMetaDeps) {
  const {
    sessionsRef,
    setSessions,
    history,
    setHistory,
    setStoredLinkedSessions,
    loadedSessionCache,
    invalidateLoadedSession,
    setLinkedWorkItemPanels,
    refreshHistory,
    sidebarCwd,
  } = deps;

  const onPinHistorySession = useCallback(
    async (
      sessionId: string,
      pinned: boolean,
      captured?: { cwd: string; target: PinTarget | null },
    ): Promise<PinAttempt | void> => {
      const open = sessionsRef.current.find(
        (session) =>
          session.id === sessionId && (!captured || pathKey(session.cwd) === pathKey(captured.cwd)),
      );
      try {
        await setSessionPinned(sessionId, pinned);
      } catch (error) {
        toast.show({
          tone: "danger",
          title: t("Could not save changes"),
          message: workspaceFailureDetail(error),
        });
        return;
      }
      setHistory((current) => {
        const existing = current.find(
          (entry) =>
            entry.id === sessionId && (!captured || pathKey(entry.cwd) === pathKey(captured.cwd)),
        );
        if (existing) {
          return mergeProjectHistorySummary(current, { ...existing, pinned });
        }
        if (!open) return current;
        return mergeProjectHistorySummary(current, {
          ...summaryFromSession(open),
          pinned,
        });
      });
    },
    [sessionsRef, setHistory],
  );

  const onSetHistorySessionLinkedWorkItem = useCallback(
    (sessionId: string, linkedWorkItem: LinkedWorkItem | undefined) => {
      const previousLinkedWorkItem =
        sessionsRef.current.find((session) => session.id === sessionId)?.linkedWorkItem ??
        history.find((session) => session.id === sessionId)?.linkedWorkItem;
      invalidateLoadedSession(sessionId);
      loadedSessionCache.current.delete(sessionId);

      const nextSessions = sessionsRef.current.map((session) =>
        session.id === sessionId ? { ...session, linkedWorkItem } : session,
      );
      sessionsRef.current = nextSessions;
      setSessions(nextSessions);
      setHistory((current) =>
        current.map((session) =>
          session.id === sessionId ? { ...session, linkedWorkItem } : session,
        ),
      );
      setStoredLinkedSessions((current) =>
        linkedWorkItem
          ? current.map((session) =>
              session.id === sessionId ? { ...session, linkedWorkItem } : session,
            )
          : current.filter((session) => session.id !== sessionId),
      );
      setLinkedWorkItemPanels((current) => {
        if (!current.has(sessionId)) return current;
        const next = new Map(current);
        next.delete(sessionId);
        return next;
      });

      return setSessionLinkedWorkItem(sessionId, linkedWorkItem).catch((error) => {
        const rolledBackSessions = sessionsRef.current.map((session) =>
          session.id === sessionId && session.linkedWorkItem === linkedWorkItem
            ? { ...session, linkedWorkItem: previousLinkedWorkItem }
            : session,
        );
        sessionsRef.current = rolledBackSessions;
        setSessions(rolledBackSessions);
        setHistory((current) =>
          current.map((session) =>
            session.id === sessionId && session.linkedWorkItem === linkedWorkItem
              ? { ...session, linkedWorkItem: previousLinkedWorkItem }
              : session,
          ),
        );
        setStoredLinkedSessions((current) =>
          previousLinkedWorkItem
            ? current.map((session) =>
                session.id === sessionId
                  ? {
                      ...session,
                      linkedWorkItem: previousLinkedWorkItem,
                    }
                  : session,
              )
            : current.filter((session) => session.id !== sessionId),
        );
        void refreshHistory(sidebarCwd);
        toast.show({
          tone: "danger",
          title: t("Could not update this conversation's GitHub link."),
          message: workspaceFailureDetail(error),
        });
      });
    },
    [
      history,
      invalidateLoadedSession,
      refreshHistory,
      sidebarCwd,
      loadedSessionCache,
      sessionsRef,
      setHistory,
      setLinkedWorkItemPanels,
      setStoredLinkedSessions,
      setSessions,
    ],
  );

  const onPinHistorySessions = useCallback(
    async (sessionIds: readonly string[], pinned: boolean) => {
      await Promise.all(sessionIds.map((sessionId) => onPinHistorySession(sessionId, pinned)));
    },
    [onPinHistorySession],
  );

  const onConfirmedPin = useCallback(
    async (sessionId: string, cwd: string, pinned: boolean, target: PinTarget) => {
      if (!samePinTarget(target, await resolvePinTarget(sessionId, cwd)))
        throw new Error("Pin was applied on its original owner, but the displayed owner changed.");
      setHistory((current) =>
        current.map((entry) =>
          entry.id === sessionId && pathKey(entry.cwd) === pathKey(cwd)
            ? { ...entry, pinned }
            : entry,
        ),
      );
      patchLocalHostSession(sessionId, { pinned });
    },
    [setHistory],
  );
  const onPreparePin = useCallback(async (_sessionId: string, _cwd: string) => {
    // The Host owns session storage; nothing to flush before a pin change.
  }, []);

  return {
    onPinHistorySession,
    onPinHistorySessions,
    onConfirmedPin,
    onPreparePin,
    onSetHistorySessionLinkedWorkItem,
  };
}
