import { type Dispatch, type MutableRefObject, type SetStateAction, useCallback } from "react";
import { remoteSessionActions } from "../../../features/connections/public/remoteSessionActions";
import type { Block, ModelTarget, Session } from "../../../features/sessions/model/session";
import { type setSessions } from "../../../features/sessions/model/sessionsStore";
import {
  leafIds,
  newTab,
  splitPane,
  type WorkspaceTab,
} from "../../../features/workspace/model/layout";
import { t } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { toast } from "../../../shared/ui/ToastRegion";
import { type Submit } from "../helpers/types";
import { secondOpinionSession } from "./handoffSession";
import { usePreparedContext } from "./usePreparedContext";

export interface SecondOpinionDeps {
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: typeof setSessions;
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  setTabs: (update: WorkspaceTab[] | ((previous: WorkspaceTab[]) => WorkspaceTab[])) => void;
  activeTabIdRef: MutableRefObject<string>;
  setActiveTabId: (id: string) => void;
  setProjectTerminalFocused: Dispatch<SetStateAction<boolean>>;
  setComposerFocused: Dispatch<SetStateAction<boolean>>;
  appendTab: (tab: WorkspaceTab, cwd?: string) => void;
  submitWhenOpen: (...args: Parameters<Submit>) => Promise<boolean>;
}

export type OpenSessionBeside = (
  sourceId: string,
  session: Session,
  cwd: string,
  focusComposer?: boolean,
) => void;

/**
 * Asks another model to review a reply. The source's Host writes the request, then a new
 * conversation opens beside the source and its pane sends that request.
 */
export function useSecondOpinion({
  sessionsRef,
  setSessions,
  tabsRef,
  setTabs,
  activeTabIdRef,
  setActiveTabId,
  setProjectTerminalFocused,
  setComposerFocused,
  appendTab,
  submitWhenOpen,
}: SecondOpinionDeps) {
  const prepareContext = usePreparedContext(sessionsRef);
  const openSessionBeside = useCallback(
    (sourceId: string, session: Session, cwd: string, focusComposer = false) => {
      const nextSessions = [...sessionsRef.current, session];
      sessionsRef.current = nextSessions;
      setSessions(nextSessions);

      const tab = tabsRef.current.find((entry) => leafIds(entry.layout).includes(sourceId));
      if (tab) {
        const nextTabs = tabsRef.current.map((entry) =>
          entry.id === tab.id
            ? {
                ...entry,
                layout: splitPane(entry.layout, sourceId, "right", session.id),
                focusedId: session.id,
                diffFocused: false,
              }
            : entry,
        );
        tabsRef.current = nextTabs;
        setTabs(nextTabs);
        if (tab.id !== activeTabIdRef.current) setActiveTabId(tab.id);
      } else {
        const nextTab = newTab(session.id);
        appendTab(nextTab, cwd);
        setActiveTabId(nextTab.id);
      }

      setProjectTerminalFocused(false);
      setComposerFocused(focusComposer);
    },
    [appendTab],
  );

  const onSecondOpinion = useCallback(
    (sourceId: string, target: ModelTarget, turn: Block[]): Promise<void> => {
      const isOpen = (id: string) => sessionsRef.current.some((session) => session.id === id);
      const start = (): Promise<void> =>
        prepareContext({
          mode: "secondOpinion",
          sourceId,
          target,
          turn,
          text: {
            preparing: () => t("Preparing the second opinion…"),
            failed: () => t("The second opinion could not be prepared."),
          },
          open: (source, context) => {
            const { session, text, secondOpinion } = secondOpinionSession(source, target, context);
            const id = `second-opinion-send:${session.id}`;
            const send = async () => {
              // Only for a message that was certainly not sent. Anything that may have been sent
              // stays with its pane, which checks it under the same id.
              let kept = false;
              const keep = () => {
                if (kept) return true;
                kept = true;
                toast.show({
                  id,
                  tone: "danger",
                  message: t("The second opinion was not sent."),
                  detail: remoteSessionActions(session.id)
                    ? t("Check the new conversation for the reason, then retry.")
                    : t(
                        "The computer that runs this conversation is not connected. Your message is kept.",
                      ),
                  durationMs: null,
                  action: {
                    label: t("Retry"),
                    onClick: () => {
                      if (!kept) return;
                      kept = false;
                      toast.dismiss(id);
                      // A closed conversation took nothing, so the review starts over.
                      void (isOpen(session.id) ? send() : start()).catch(console.warn);
                    },
                  },
                });
                return true;
              };
              try {
                const accepted = await submitWhenOpen(session.id, text, [], {
                  secondOpinion,
                  onSendRejected: keep,
                });
                // The owner closed the conversation before it could send.
                if (!accepted && isOpen(session.id)) keep();
              } catch (error) {
                // It may have been sent, so nothing here sends it again.
                toast.show({
                  id,
                  tone: "danger",
                  message: t(
                    "Check the new conversation before asking for a second opinion again.",
                  ),
                  detail: errorText(error),
                  durationMs: null,
                });
              }
            };
            openSessionBeside(sourceId, session, source.cwd);
            void send();
          },
        });
      return start();
    },
    [openSessionBeside, prepareContext, sessionsRef, submitWhenOpen],
  );
  return { openSessionBeside, onSecondOpinion };
}
