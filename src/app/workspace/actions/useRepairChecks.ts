import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { hostSessionBinding } from "../../../features/connections/model/sessionExecutionBinding";
import { watchTurnEnd } from "../../../features/connections/model/turnEnds";
import { t } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { appRequestCommandId } from "../../../shared/lib/id/appRequestId";
import { toast } from "../../../shared/ui/ToastRegion";
import type { Session, TurnOutcome } from "../../../features/sessions/model/session";
import { newDefaultSession } from "../../../features/sessions/model/session";
import { linkedWorkItemFromInboxItem } from "../../../features/sessions/model/sessionWorkItem";
import { isPreparingHandoff } from "../../../features/sessions/model/handoff";
import { sameProjectPath } from "../../../features/projects/model/recents";
import { type InboxItem } from "../../../features/inbox/model/githubTasks";
import type { CiRepairRequest } from "../../../features/inbox/model/ciRepair";
import {
  CiRepairStartError,
  presentCiRepairError,
} from "../../../features/inbox/model/ciRepairError";
import { trackCiRepair } from "../../../features/inbox/model/ciRepairTracking";
import { type SidebarTabId } from "../../../features/settings/model/appearance";
import type { useSubmitSession } from "../sessions/submit/useSubmitSession";
import type { SubmitOptions } from "../helpers/types";
import { AppRequestUnknownError } from "../control/appRequest";
import { goesWithoutPane, sendWithoutPane } from "../control/messageWithoutPane";
import { findStartedChat } from "../control/startedChat";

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

  /** The chat each repair opened, by project and target. */
  const newChats = useRef(new Map<string, string>());
  const starting = useRef(new Set<string>());
  /** Attempts that may have been sent. */
  const uncertain = useRef(new Set<string>());
  const retry = useRef<
    (item: InboxItem, request: CiRepairRequest, sessionId?: string) => Promise<void>
  >(async () => {});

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
      const key = JSON.stringify([cwd, request.target]);
      if (!session) {
        // A retry uses the chat that an earlier attempt opened, as long as it is still empty.
        // The notice of a refused send is a system block.
        const opened = newChats.current.get(key);
        session = sessionsRef.current.find(
          (entry) =>
            entry.id === opened &&
            entry.blocks.every((block) => block.role === "system") &&
            !entry.busy &&
            !hostSessionBinding(entry)?.created,
        );
      }
      if (!session) {
        session = {
          ...newDefaultSession(cwd, sessionDefaults?.runtimeMode),
          get title() {
            return t("Fix CI #{p0}: {p1}", { p0: item.number, p1: item.title });
          },
          linkedWorkItem: linkedWorkItemFromInboxItem(item) ?? undefined,
        };
        newChats.current.set(key, session.id);
        const next = [...sessionsRef.current, session];
        sessionsRef.current = next;
        setSessions(next);
      }
      const chat = session;
      const attempt = `${key}:${chat.id}`;
      if (starting.current.has(attempt)) return;
      starting.current.add(attempt);
      const toastId = `ci-repair:${attempt}`;
      toast.dismiss(toastId);
      const open = async () => {
        setInboxViewOpen(false);
        setNotesViewOpen(false);
        setSearchViewOpen(false);
        setServersViewOpen?.(false);
        setSidebarTab("sessions", cwd);
        await onSelectHistorySession(chat.id);
      };
      // Whether the message may have reached the Host. Then it must not be offered again.
      let handedOver = false;
      try {
        const message = {
          session: chat,
          text: request.text,
          ciContext: request.prompt,
          occasion: JSON.stringify(request.target),
        };
        // A chat without a pane takes the repair from here, so it does not wait for a new pane.
        if (sessionId && (await goesWithoutPane(message))) {
          const direct = await findStartedChat(chat, true);
          // An earlier attempt may still arrive, so this never falls back to the pane.
          if (!direct) throw new Error("The computer that runs this chat does not have it.");
          // After an unknown outcome this only finds the earlier repair, if the Host has it.
          const { requestId, earlier } = await sendWithoutPane({
            ...message,
            allows: (host) => !host.inboxAsk && !host.orchestrationLeadId,
          });
          handedOver = true;
          uncertain.current.delete(attempt);
          const commandId = await appRequestCommandId(direct.sessionId, requestId);
          const { machineId, environmentId } = direct;
          trackCiRepair(cwd, request, chat.id, (onEnded) => {
            watchTurnEnd({ machineId, environmentId, commandId, onEnded });
            return true;
          });
          if (earlier)
            toast.show({
              id: toastId,
              tone: "info",
              title: t("The earlier CI repair was already sent, so no new one was started."),
            });
          await open();
          return;
        }
        // The chat's pane sends the message, so the chat opens first.
        await open();
        let ended: TurnOutcome | undefined;
        let finish: ((outcome: TurnOutcome) => void) | undefined;
        let reason = "";
        const options: SubmitOptions = {
          ciContext: request.prompt,
          noteCard: undefined,
          handoffCard: undefined,
          onTurnEnded: (outcome) => {
            ended = outcome;
            finish?.(outcome);
          },
          onRefused: (why) => {
            reason = why;
          },
        };
        // If this throws, nothing says whether the pane took the message.
        handedOver = true;
        const accepted = await submitWhenOpen(chat.id, request.text, [], options);
        handedOver = accepted;
        if (!accepted) throw new Error(reason || t("The chat did not take the message."));
        uncertain.current.delete(attempt);
        trackCiRepair(cwd, request, chat.id, (settle) => {
          finish = settle;
          if (ended) settle(ended);
          return true;
        });
      } catch (error) {
        if (handedOver || error instanceof AppRequestUnknownError) uncertain.current.add(attempt);
        // The form that started the repair may be gone, so the reason is shown here. A later
        // refusal does not say that an earlier, uncertain attempt was not sent.
        if (uncertain.current.has(attempt))
          toast.show({
            id: toastId,
            tone: "warning",
            title: t("The CI repair may have started."),
            message: t("Check the chat before you start it again."),
            detail: errorText(error),
            durationMs: null,
            action: {
              label: t("Open conversation"),
              onClick: () => void open().catch(console.warn),
            },
          });
        else
          toast.show({
            id: toastId,
            tone: "danger",
            message: presentCiRepairError(error),
            durationMs: null,
            action: {
              label: t("Retry"),
              onClick: () => {
                void retry.current(item, request, sessionId).catch((reason: unknown) =>
                  toast.show({
                    id: toastId,
                    tone: "danger",
                    message: presentCiRepairError(reason),
                  }),
                );
              },
            },
          });
      } finally {
        starting.current.delete(attempt);
        // Only a chat that certainly got nothing is used again.
        if (handedOver) newChats.current.delete(key);
      }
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

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- a toast's Retry outlives the render that showed it, so it calls the latest version
  useEffect(() => {
    retry.current = onRepairChecks;
  }, [onRepairChecks]);
  return { onRepairChecks };
}
