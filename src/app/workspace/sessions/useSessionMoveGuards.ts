import { useCallback, useRef, type MutableRefObject } from "react";
import { leafIds, type WorkspaceTab } from "../../../features/workspace/model/layout";
import { orchestrator } from "../../../features/orchestration/model/orchestration";
import {
  isPreparingHandoff,
  sessionChildHarnesses,
} from "../../../features/sessions/model/handoff";
import { cancelHarnessTurn } from "../../../integrations/harness";
import { sessionsRef } from "../../../features/sessions/model/sessionsStore";
import type { Session } from "../../../features/sessions/model/session";
import { remoteSessionFor } from "../../../features/connections/model/connections";
import { localHostSessionRow } from "../../../features/connections/model/localHostState";
import { isRemoteTurnStopping } from "../../../features/connections/model/remoteTurnStop";
import { waitForRemovalStop } from "./historySessionRemoval";
import { t } from "../../../shared/i18n";
import { shownRun } from "../control/shownRuns";
import { stopWithoutPane } from "../control/stopWithoutPane";

export interface SessionMoveGuardDeps {
  windowTransferPendingRef: MutableRefObject<boolean>;
  tabsRef: MutableRefObject<WorkspaceTab[]>;
}

// Sessions and tabs that are mid-move between windows or panes. Single instance
// per Workspace; the move flows read and write these sets directly.
export function useSessionMoveGuards({ windowTransferPendingRef, tabsRef }: SessionMoveGuardDeps) {
  const skipForgetSessionIds = useRef(new Set<string>());
  const movingTabIds = useRef(new Set<string>());
  const movingSessionIds = useRef(new Set<string>());
  const isMovingPane = useCallback(
    (paneId: string) =>
      windowTransferPendingRef.current ||
      tabsRef.current.some(
        (tab) => movingTabIds.current.has(tab.id) && leafIds(tab.layout).includes(paneId),
      ),
    [windowTransferPendingRef, tabsRef],
  );

  return { skipForgetSessionIds, movingTabIds, movingSessionIds, isMovingPane };
}

export interface StopSessionForRemovalDeps {
  turnGen: MutableRefObject<Map<string, number>>;
  flushHarnessEvents: () => void;
}

export function useStopSessionForRemoval({
  turnGen,
  flushHarnessEvents,
}: StopSessionForRemovalDeps) {
  const stopSessionForRemoval = useCallback(
    async (sessionId: string, review?: { stopRunId?: string }): Promise<Session | undefined> => {
      const current = () => sessionsRef.current.find((session) => session.id === sessionId);
      const remote = remoteSessionFor(sessionId);
      const hostId = remote ?? sessionId;
      const listedRun = () => {
        const row = remote ? undefined : localHostSessionRow(sessionId)?.summary;
        return row?.status === "running" ? row : undefined;
      };
      if (review?.stopRunId && (shownRun(hostId) || listedRun())) {
        const changed = () => {
          const shown = shownRun(hostId);
          const listed = listedRun();
          return (
            remoteSessionFor(sessionId) !== remote ||
            (shown && shown !== review.stopRunId) ||
            (listed?.runId && listed.runId !== review.stopRunId)
          );
        };
        if (changed())
          throw new Error(
            t(
              "A turn that was not shown here is running, so it was not stopped. Check the chat first.",
            ),
          );
        if (isRemoteTurnStopping(sessionId))
          throw new Error(t("Wait for the current run to finish."));
        // If only an old list entry remains, let the Host's removal guard decide.
        if (shownRun(hostId)) {
          await stopWithoutPane(sessionId, current(), () => {});
          await waitForRemovalStop(sessionId, !remote);
        }
        if (changed()) throw new Error(t("Wait for the current run to finish."));
        return current();
      }
      const session = current();
      if (
        shownRun(hostId) ||
        listedRun() ||
        (review && session && (session.busy || isPreparingHandoff(session)))
      )
        throw new Error(t("Wait for the current run to finish."));
      if (review) return session;
      // Inbox restart and worktree cleanup have their own provider lifecycle.
      try {
        await orchestrator.stopForSession(sessionId);
      } catch (error) {
        // Removal continues; the run is released with the session.
        console.warn("App operation failed", error);
      }
      const open = current();
      // A session preparing a handoff has no busy flag worth trusting: stop it too.
      if (!open || !(open.busy || isPreparingHandoff(open))) return open;

      turnGen.current.set(sessionId, (turnGen.current.get(sessionId) ?? 0) + 1);
      flushHarnessEvents();
      await Promise.all(
        sessionChildHarnesses(open).map((harness) =>
          cancelHarnessTurn(harness, sessionId).catch((error) => {
            console.warn("App operation failed", error);
          }),
        ),
      );
      flushHarnessEvents();
      return current();
    },
    [flushHarnessEvents, turnGen],
  );

  return stopSessionForRemoval;
}
