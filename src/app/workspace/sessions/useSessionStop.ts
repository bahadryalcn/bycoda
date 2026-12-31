import { errorText } from "../../../shared/lib/errors";
import { hostSessionBinding } from "../../../features/connections/model/sessionExecutionBinding";
import {
  useCallback,
  useEffect,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { nextQueueStatus } from "../../../features/connections/model/queueState";
import { noteSharedLocalStop } from "../../../features/connections/model/useSharedLocalQueues";
import { orchestrator } from "../../../features/orchestration/model/orchestration";
import { cancelHarnessTurn, stopStreaming } from "../../../integrations/harness";
import {
  cancelHandoff,
  isPreparingHandoff,
  sessionChildHarnesses,
} from "../../../features/sessions/model/handoff";
import { markConversationTurnStopped } from "../../../features/sessions/model/conversationRewind";
import { hasActiveSubmit } from "../../../features/sessions/model/activeSubmits";
import { notifyReviewChanged } from "../../../features/sessions/model/checkpoint";
import { sessionWorkCwd, type Session } from "../../../features/sessions/model/session";
import { remoteSessionActions } from "../../../features/connections/model/remoteSessionActions";
import { remoteSessionProject } from "../../../features/connections/model/sessionMachineTarget";
import {
  cancelAdoptedTurn,
  isAdoptedTurnStopping,
} from "../../../features/connections/model/adoptedSessionCommands";
import { t } from "../../../shared/i18n";
import { toast } from "../../../shared/ui/ToastRegion";
import {
  deferUnhandledEscape,
  focusedBusyAgentSessionId,
  shouldStopFocusedTurnOnEscape,
} from "../../../features/workspace/model/tabKeys";
import { type WorkspaceTab } from "../../../features/workspace/model/layout";
import { notifyFinishedWorkspace } from "../helpers/workspaceNotify";
import { crewManagedSession } from "../../../features/crews/public/managed";
import { refuseCrewManagedSession } from "./crewManagedGuard";
import { remoteSessionFor } from "../../../features/connections/model/connections";
import { describeRemoteError } from "../../../features/connections/model/remoteFailure";
import { shownRun } from "../control/shownRuns";
import { stopWithoutPane } from "../control/stopWithoutPane";

/** Reports whether a stop requested for an orchestrated run is still the current one. */
type StopGuard = (() => boolean) & { stopOrchestration?: () => Promise<void> };

export interface SessionStopDeps {
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  turnGen: MutableRefObject<Map<string, number>>;
  retiringTurns: MutableRefObject<Map<string, number>>;
  flushHarnessEvents: () => void;
  deferWorkspaceWork: (callback: () => void, delay: number) => void;
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  activeTabIdRef: MutableRefObject<string>;
  projectTerminalFocusedRef: MutableRefObject<boolean>;
  /** Mirror written here; the ref is declared in Workspace because the automation launch hook reads it. */
  onStopRef: MutableRefObject<
    (
      sessionId: string,
      managed?: boolean,
      current?: StopGuard,
      awaitOutcome?: boolean,
    ) => void | Promise<void>
  >;
}

/** Stop-turn callback, its onStopRef mirror, and the window Escape stop listener. Verbatim bodies. */
export function useSessionStop(deps: SessionStopDeps) {
  const {
    sessionsRef,
    setSessions,
    turnGen,
    retiringTurns,
    flushHarnessEvents,
    deferWorkspaceWork,
    tabsRef,
    activeTabIdRef,
    projectTerminalFocusedRef,
    onStopRef,
  } = deps;

  const onStop = useCallback(
    (sessionId: string, managed = false, current?: StopGuard, awaitOutcome = false) => {
      if (current && !current()) return;
      // Crew conversations are stopped from Crews only.
      if (refuseCrewManagedSession(sessionId)) return;
      const remote = sessionsRef.current.find((s) => s.id === sessionId);
      if (current && remote && (hostSessionBinding(remote) || remoteSessionProject(remote))) return;
      // A remote desktop command has no original orchestration receipt. Hold it
      // rather than retargeting an orchestrator that appeared after the heartbeat.
      if (current && !managed && orchestrator.forSession(sessionId)) {
        if (current.stopOrchestration) void current.stopOrchestration().catch(console.error);
        return;
      }
      // A closed chat is not in the window's list; only its Host can have a turn for it.
      const closed = !remote && !managed && !current && !orchestrator.forSession(sessionId);
      if (closed || (remote && (hostSessionBinding(remote) || remoteSessionProject(remote)))) {
        const actions = remoteSessionActions(sessionId);
        // The pane also ends a message it is still preparing.
        actions?.stop();
        // A pane without the Host's current messages cannot stop the run itself.
        if (actions && (!actions.approvalSource || actions.approvalSource())) return;
        if (actions && !shownRun(remoteSessionFor(sessionId) ?? sessionId)) return;
        const toastId = `host-stop:${sessionId}`;
        toast.dismiss(toastId);
        const failed = (title: string) => toast.show({ id: toastId, tone: "warning", title });
        const stopping = stopWithoutPane(sessionId, remote, () =>
          failed(t("Could not stop it. Try again.")),
        );
        if (awaitOutcome) return stopping;
        void stopping.catch((error: unknown) =>
          failed(t("Could not stop the turn: {p0}", { p0: describeRemoteError(error).message })),
        );
        return;
      }
      if (!managed) {
        const stopping = orchestrator.stopForSession(sessionId);
        if (stopping) {
          void stopping.catch(console.error);
          return;
        }
      }
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      if (session?.continuingElsewhere && !session.busy) {
        if (isAdoptedTurnStopping(sessionId)) return;
        const toastId = `adopted-stop:${sessionId}`;
        toast.dismiss(toastId);
        // There is no local runner to retire, but in-flight attachment preparation
        // still belongs to this generation and must not send after Stop.
        turnGen.current.set(sessionId, (turnGen.current.get(sessionId) ?? 0) + 1);
        const stoppingGeneration = turnGen.current.get(sessionId);
        noteSharedLocalStop(sessionId);
        setSessions((prev) =>
          prev.map((entry) =>
            entry.id === sessionId && entry.queuedMessages?.length
              ? { ...entry, queueStatus: nextQueueStatus(entry.queueStatus, "pause") }
              : entry,
          ),
        );
        void cancelAdoptedTurn(
          sessionId,
          session.adoptedRunId,
          session.adoptedAuthorityGeneration,
        ).catch((error) => {
          if (turnGen.current.get(sessionId) !== stoppingGeneration) return;
          const latest = sessionsRef.current.find((entry) => entry.id === sessionId);
          if (
            !latest?.continuingElsewhere ||
            latest.busy ||
            latest.adoptedRunId !== session.adoptedRunId ||
            latest.adoptedAuthorityGeneration !== session.adoptedAuthorityGeneration
          )
            return;
          toast.show({
            id: toastId,
            tone: "warning",
            title: t("Could not stop the turn: {p0}", { p0: errorText(error) }),
          });
        });
        return;
      }
      // Completion may arrive while the provider is processing Stop. Prevent
      // that completion from draining another queued turn in the meantime.
      setSessions((prev) =>
        prev.map((s) =>
          s.id === sessionId && s.queuedMessages?.length
            ? { ...s, queueStatus: nextQueueStatus(s.queueStatus, "pause") }
            : s,
        ),
      );
      // A send still unsettled (a recovery notice, a late provider answer) pauses the
      // queue when it settles; the paused display alone would not stop a late success.
      noteSharedLocalStop(sessionId);
      flushHarnessEvents();
      if (current && !current()) return;
      const generation = turnGen.current.get(sessionId) ?? 0;
      if ((retiringTurns.current.get(sessionId) ?? 0) < 0) {
        if (awaitOutcome) return Promise.reject(new Error("Stop is already in progress."));
        return;
      }
      // A distinct marker survives the submit's own cleanup while Stop is in flight.
      const stoppingMarker = -generation - 1;
      retiringTurns.current.set(sessionId, stoppingMarker);
      const failureBlockId = `stop-error:${sessionId}`;
      const operation = (async () => {
        try {
          // Keep the current event generation live until cancellation is delivered.
          // A failed Stop must leave provider events and another Stop actionable.
          const cancellations = await Promise.allSettled(
            session
              ? sessionChildHarnesses(session).map((id) => cancelHarnessTurn(id, sessionId))
              : [],
          );
          if ((turnGen.current.get(sessionId) ?? 0) !== generation) {
            if (awaitOutcome)
              throw new Error("Stop outcome is unknown because the session generation changed.");
            return;
          }
          const failure = cancellations.find((result) => result.status === "rejected");
          if (failure?.status === "rejected") {
            const detail = errorText(failure.reason);
            setSessions((prev) =>
              prev.map((s) =>
                s.id === sessionId
                  ? {
                      ...s,
                      blocks: [
                        ...s.blocks.filter((block) => block.id !== failureBlockId),
                        {
                          id: failureBlockId,
                          role: "system" as const,
                          notice: "error" as const,
                          text: `Stop failed: ${detail}. Try Stop again.`,
                        },
                      ],
                      ...(s.queuedMessages?.length
                        ? { queueStatus: nextQueueStatus(s.queueStatus, "pause") }
                        : {}),
                    }
                  : s,
              ),
            );
            throw new Error(`Stop failed: ${detail}. Try Stop again.`);
          }
          // Output emitted while cancellation was in flight is still queued for
          // this generation; apply it now so a later flush cannot reopen a
          // streaming block after the turn is marked stopped.
          flushHarnessEvents();
          turnGen.current.set(sessionId, generation + 1);
          setSessions((prev) =>
            prev.map((s) => {
              if (s.id !== sessionId) return s;
              const stopped = s.busy
                ? markConversationTurnStopped(stopStreaming(s))
                : stopStreaming(s);
              const completed = isPreparingHandoff(stopped) ? cancelHandoff(stopped) : stopped;
              const ready = {
                ...completed,
                worktreePreparing: undefined,
                blocks: completed.blocks.filter((block) => block.id !== failureBlockId),
              };
              return ready.queuedMessages?.length
                ? { ...ready, queueStatus: nextQueueStatus(ready.queueStatus, "pause") }
                : ready;
            }),
          );
          if (session) {
            notifyFinishedWorkspace(
              sessionId,
              sessionWorkCwd(session),
              deferWorkspaceWork,
              "workspace-first",
            );
          } else {
            notifyReviewChanged(sessionId);
          }
        } finally {
          if (retiringTurns.current.get(sessionId) === stoppingMarker) {
            if (hasActiveSubmit(sessionId)) retiringTurns.current.set(sessionId, generation);
            else retiringTurns.current.delete(sessionId);
          }
        }
      })();
      if (awaitOutcome) return operation;
      void operation.catch(console.error);
    },
    [flushHarnessEvents],
  );
  onStopRef.current = onStop;

  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      // Every typed character reaches this listener; only Escape needs the tabs and sessions.
      if (event.key !== "Escape") return;
      const target = event.target instanceof Element ? event.target : null;
      const inTerminal = Boolean(target?.closest(".bycoda-terminal"));
      const activeTabId = activeTabIdRef.current;
      const sessionId = focusedBusyAgentSessionId(
        activeTabId,
        tabsRef.current,
        sessionsRef.current,
        projectTerminalFocusedRef.current,
      );
      // Escape is not a way to stop a crew conversation; stay quiet instead of nagging.
      if (!sessionId || crewManagedSession(sessionId)) return;
      if (
        !sessionId ||
        !shouldStopFocusedTurnOnEscape(event, {
          inTerminal,
          focusedSessionBusy: true,
        })
      ) {
        return;
      }

      // Other surfaces (drag/reorder included) can claim Escape later in the
      // same keydown dispatch. Defer the destructive stop until every handler
      // has had a chance to preventDefault, then verify focus did not move.
      deferUnhandledEscape(event, () => {
        const stillFocusedSessionId = focusedBusyAgentSessionId(
          activeTabIdRef.current,
          tabsRef.current,
          sessionsRef.current,
          projectTerminalFocusedRef.current,
        );
        if (activeTabIdRef.current !== activeTabId || stillFocusedSessionId !== sessionId) {
          return;
        }
        onStop(sessionId);
      });
    };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [onStop, projectTerminalFocusedRef, sessionsRef, activeTabIdRef, tabsRef]);

  const onStopForRoom = useCallback(
    async (sessionId: string) => {
      const session = sessionsRef.current.find((entry) => entry.id === sessionId);
      if (
        !session ||
        session.continuingElsewhere ||
        crewManagedSession(sessionId) ||
        orchestrator.forSession(sessionId)
      )
        throw new Error("Session stop owner is unavailable in this window.");
      if (hostSessionBinding(session) || remoteSessionProject(session)) {
        // A Host turn: the pane also ends a message it is still preparing, and the
        // Host's answer settles the Room request (both share one Stop per run).
        remoteSessionActions(sessionId)?.stop();
        await stopWithoutPane(sessionId, session, () =>
          toast.show({
            id: `host-stop:${sessionId}`,
            tone: "warning",
            title: t("Could not stop it. Try again."),
          }),
        );
        return;
      }
      await onStop(sessionId, false, undefined, true);
    },
    [onStop, sessionsRef],
  );
  return { onStop, onStopForRoom };
}
