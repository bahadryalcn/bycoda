import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { flushSync } from "react-dom";
import type { AgentTextMark } from "../../../features/connections/model/agentText";
import { waitForRemoteSessionActions } from "../../../features/connections/public/remoteSessionActions";
import { acceptQuickLaunch } from "../../model/quickLaunchSession";
import { leafIds, splitPane, type WorkspaceTab } from "../../../features/workspace/model/layout";
import { loadRecents, sameProjectPath } from "../../../features/projects/model/recents";
import { sessionsRef, setSessions } from "../../../features/sessions/model/sessionsStore";
import type { QuickLaunch } from "../../../features/quick-composer/model/quickComposer";
import { keepWorkModeLaunch } from "../../../features/quick-composer/model/quickWorkModes";
import type { AppSessionPlacement } from "../../../features/agent-app/model/agentApp";
import type { Attachment } from "../../../features/sessions/model/session";
import type { Submit } from "../helpers/types";
import { readRequestedChat } from "../control/appRequest";
import { isRemoteProjectPath } from "../../../shared/lib/paths";
import type { SidebarTabId } from "../../../features/settings/model/appearance";

export interface QuickSessionLaunchDeps {
  appendTab: (tab: WorkspaceTab, cwd: string) => void;
  submitSession: Submit;
  onSaveDraft: (
    id: string,
    prompt: string,
    attachments: Attachment[],
    ...mark: [AgentTextMark?]
  ) => boolean;
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  setTabs: (tabs: WorkspaceTab[]) => void;
  setActiveTabId: (id: string) => void;
  setComposerFocused: (focused: boolean) => void;
  setSearchViewOpen: (open: boolean) => void;
  setInboxViewOpen: (open: boolean) => void;
  setNotesViewOpen: (open: boolean) => void;
  setAutomationsViewOpen: (open: boolean) => void;
  setServersViewOpen?: (open: boolean) => void;
  setSidebarTab: (tab: SidebarTabId, project?: string) => void;
  setProjectCwd: Dispatch<SetStateAction<string>>;
  setRecents: Dispatch<SetStateAction<ReturnType<typeof loadRecents>>>;
}

// Quick composer launch into a session or beside an anchor session. Verbatim from Workspace.
export function useQuickSessionLaunch({
  appendTab,
  submitSession,
  onSaveDraft,
  tabsRef,
  setTabs,
  setActiveTabId,
  setComposerFocused,
  setSearchViewOpen,
  setInboxViewOpen,
  setNotesViewOpen,
  setAutomationsViewOpen,
  setServersViewOpen,
  setSidebarTab,
  setProjectCwd,
  setRecents,
}: QuickSessionLaunchDeps) {
  const launchQuickSession = useCallback(
    (
      launch: QuickLaunch,
      deliveryId: string,
      placement?: AppSessionPlacement,
      ...mark: [AgentTextMark?]
    ) =>
      acceptQuickLaunch(
        // An agent's text is never a command, so only the owner's launch can ask for a mode.
        mark[0]?.agentText ? launch : keepWorkModeLaunch(launch),
        deliveryId,
        {
          getSessions: () => sessionsRef.current,
          // A connected computer's chats are not in this computer's Host.
          startedChat: async (id) =>
            isRemoteProjectPath(launch.cwd) ? undefined : readRequestedChat(id),
          updateSessions: setSessions,
          appendTab,
          placeSession: (sessionId, target, cwd) => {
            const anchor = sessionsRef.current.find(
              (session) => session.id === target.besideSessionId,
            );
            const tab = tabsRef.current.find((entry) =>
              leafIds(entry.layout).includes(target.besideSessionId),
            );
            if (!anchor || !sameProjectPath(anchor.cwd, cwd) || !tab)
              throw new Error("The target session must be open in this project");
            const nextTabs = tabsRef.current.map((entry) =>
              entry.id === tab.id
                ? {
                    ...entry,
                    layout: splitPane(
                      entry.layout,
                      target.besideSessionId,
                      target.direction,
                      sessionId,
                    ),
                    focusedId: launch.reveal ? sessionId : entry.focusedId,
                    diffFocused: launch.reveal ? false : entry.diffFocused,
                  }
                : entry,
            );
            tabsRef.current = nextTabs;
            setTabs(nextTabs);
            return tab.id;
          },
          setProjectCwd,
          setRecents,
          revealTab: (id, cwd) => {
            setActiveTabId(id);
            setComposerFocused(false);
            setSearchViewOpen(false);
            setInboxViewOpen(false);
            setNotesViewOpen(false);
            setAutomationsViewOpen(false);
            setServersViewOpen?.(false);
            setSidebarTab("sessions", cwd);
          },
          submit: submitSession,
          saveDraft: async (id, prompt, attachments, ...draftMark) => {
            // The new conversation's pane saves its draft.
            await waitForRemoteSessionActions(id);
            return flushSync(() => onSaveDraft(id, prompt, attachments, ...draftMark));
          },
        },
        placement,
        ...mark,
      ),
    [appendTab, submitSession, onSaveDraft],
  );

  return { launchQuickSession };
}
