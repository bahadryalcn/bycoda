import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { t } from "../../../shared/i18n";
import type { Session, TurnOutcome } from "../../../features/sessions/model/session";
import { newDefaultSession } from "../../../features/sessions/model/session";
import { linkedWorkItemFromInboxItem } from "../../../features/sessions/model/sessionWorkItem";
import { isPreparingHandoff } from "../../../features/sessions/model/handoff";
import { sameProjectPath } from "../../../features/projects/model/recents";
import { type InboxItem } from "../../../features/inbox/model/githubTasks";
import type { CiRepairRequest } from "../../../features/inbox/model/ciRepair";
import { CiRepairStartError } from "../../../features/inbox/model/ciRepairError";
import { trackCiRepair } from "../../../features/inbox/model/ciRepairTracking";
import { type SidebarTabId } from "../../../features/settings/model/appearance";
import type { useSubmitSession } from "../sessions/submit/useSubmitSession";
import { goesWithoutPane, sendWithoutPane } from "../control/messageWithoutPane";
import { watchRequestedTurn } from "../control/requestedTurn";

export interface RepairChecksDeps {
  ensureOpenSession: (sessionId: string) => Promise<Session | null>;
  submitWhenOpen: ReturnType<typeof useSubmitSession>["submitWhenOpen"];
  onSelectHistorySession: (sessionId: string) => Promise<unknown>;
  sessionDefaults: Session | undefined;
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  setInboxViewOpen: Dispatch<SetStateAction<boolean>>;
  setNotesViewOpen: Dispatch<SetStateAction<boolean>>;
  setSearchViewOpen: Dispatch<SetStateAction<boolean>>;
  setServersViewOpen?: Dispatch<SetStateAction<boolean>>;
  setSidebarTab: (tab: SidebarTabId, project?: string) => void;
}

/** Starts a CI repair run for an inbox PR, in a new or chosen project chat. */
export function useRepairChecks(deps: RepairChecksDeps): {
  onRepairChecks: (item: InboxItem, request: CiRepairRequest, sessionId?: string) => Promise<void>;
} {
  const {
    ensureOpenSession,
    submitWhenOpen,
    onSelectHistorySession,
    sessionDefaults,
    sessionsRef,
    setSessions,
    setInboxViewOpen,
    setNotesViewOpen,
    setSearchViewOpen,
    setServersViewOpen,
    setSidebarTab,
  } = deps;

  const onRepairChecks = useCallback(
    async (item: InboxItem, request: CiRepairRequest, sessionId?: string) => {
      const cwd = item.projectPath;
      if (!cwd)
        throw new CiRepairStartError(
          "projectRequired",
          "Choose a local project for this PR first.",
        );
      let session = sessionId ? await ensureOpenSession(sessionId) : undefined;
      if (
        sessionId &&
        (!session ||
          session.inboxAsk ||
          session.orchestrationLeadId ||
          !sameProjectPath(session.cwd, cwd))
      ) {
        throw new CiRepairStartError("chatMismatch", "Choose a chat from this project.");
      }
      if (session && (session.busy || session.pendingSwitch || isPreparingHandoff(session))) {
        throw new CiRepairStartError(
          "chatBusy",
          "This chat is busy. Choose another chat or start a new one.",
        );
      }
      // A chat without a pane takes the repair from here: its new pane cannot send before it has
      // loaded, so waiting for it could lose the repair.
      let requestId: string | undefined;
      if (session) {
        const { prompt, target } = request;
        const message = {
          session,
          text: request.text,
          ciContext: prompt,
          occasion: JSON.stringify(target),
        };
        if (await goesWithoutPane(message))
          requestId = await sendWithoutPane({
            ...message,
            allows: (host) => !host.inboxAsk && !host.orchestrationLeadId,
          });
      }
      if (session && requestId) {
        const sent = { session, requestId };
        trackCiRepair(cwd, request, session.id, (settle) => {
          watchRequestedTurn(sent.session, sent.requestId, settle);
          return true;
        });
      }
      if (!session) {
        session = {
          ...newDefaultSession(cwd, sessionDefaults?.runtimeMode),
          get title() {
            return t("Fix CI #{p0}: {p1}", { p0: item.number, p1: item.title });
          },
          linkedWorkItem: linkedWorkItemFromInboxItem(item) ?? undefined,
        };
        const next = [...sessionsRef.current, session];
        sessionsRef.current = next;
        setSessions(next);
      }
      setInboxViewOpen(false);
      setNotesViewOpen(false);
      setSearchViewOpen(false);
      setServersViewOpen?.(false);
      setSidebarTab("sessions", cwd);
      // The chat's pane sends the message, so the chat opens first.
      await onSelectHistorySession(session.id);
      if (requestId) return;
      let ended: TurnOutcome | undefined;
      let finish: ((outcome: TurnOutcome) => void) | undefined;
      const accepted = await submitWhenOpen(session.id, request.text, [], {
        ciContext: request.prompt,
        noteCard: undefined,
        handoffCard: undefined,
        onTurnEnded: (outcome) => {
          ended = outcome;
          finish?.(outcome);
        },
      });
      trackCiRepair(cwd, request, session.id, (settle) => {
        finish = settle;
        if (ended) settle(ended);
        return accepted;
      });
    },
    [
      ensureOpenSession,
      submitWhenOpen,
      onSelectHistorySession,
      sessionDefaults?.runtimeMode,
      setInboxViewOpen,
      setSidebarTab,
      setNotesViewOpen,
      sessionsRef,
      setSearchViewOpen,
      setSessions,
      setServersViewOpen,
    ],
  );

  return { onRepairChecks };
}
