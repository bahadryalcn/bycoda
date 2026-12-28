import { useCallback, type Dispatch, type SetStateAction } from "react";
import { t } from "../../../shared/i18n";
import { type Session } from "../../../features/sessions/model/session";
import type { LiveAgent } from "../../../features/sessions/model/liveAgents";
import { remoteSessionFor } from "../../../features/connections/public/connections";
import { sameProjectPath } from "../../../features/projects/public/recents";
import { isProjectLocked } from "../../../features/group-lock/public/projectLock";
import { remoteSessionOwnershipKey } from "../../model/sessionWindowOwnership";
import { routeWindowDestination } from "../../model/windowNavigation";
import { localHostSessionRow } from "../../../features/connections/public/localHost";
import { rememberProject, type RecentProject } from "../../../features/projects/model/recents";
import { useSessionReminders } from "../../../features/notifications/hooks/useSessionReminders";
import type { ReminderRow } from "../../../features/notifications/hooks/useRemoteReminderLists";
import { type SidebarTabId } from "../../../features/settings/model/appearance";

export interface SessionReminderActionsDeps {
  liveAgents: readonly Pick<LiveAgent, "ownerWindowLabel" | "id" | "cwd">[];
  listedRemoteSessions: readonly ReminderRow[];
  onSelectRemoteSession: (project: string, sessionId: string) => Promise<boolean>;
  ensureOpenSession: (sessionId: string) => Promise<Session | null>;
  /** The shared notification opener: resolves whether the conversation opened. */
  openSession: (sessionId: string) => Promise<boolean>;
  setSearchViewOpen: Dispatch<SetStateAction<boolean>>;
  setInboxViewOpen: Dispatch<SetStateAction<boolean>>;
  setNotesViewOpen: Dispatch<SetStateAction<boolean>>;
  setAutomationsViewOpen: Dispatch<SetStateAction<boolean>>;
  setServersViewOpen?: Dispatch<SetStateAction<boolean>>;
  setSettingsOpen: Dispatch<SetStateAction<boolean>>;
  setFilePickerOpen: Dispatch<SetStateAction<boolean>>;
  setSidebarTab: (tab: SidebarTabId, project?: string) => void;
  setProjectCwd: Dispatch<SetStateAction<string>>;
  setRecents: Dispatch<SetStateAction<RecentProject[]>>;
}

/** Opens the conversation behind a due reminder and persists unsaved reminder sessions. */
export function useSessionReminderActions({
  liveAgents,
  listedRemoteSessions,
  onSelectRemoteSession,
  ensureOpenSession,
  openSession,
  setSearchViewOpen,
  setInboxViewOpen,
  setNotesViewOpen,
  setAutomationsViewOpen,
  setServersViewOpen,
  setSettingsOpen,
  setFilePickerOpen,
  setSidebarTab,
  setProjectCwd,
  setRecents,
}: SessionReminderActionsDeps) {
  const openReminderSession = useCallback(
    async (sessionId: string, remoteProject?: string) => {
      if (remoteProject) {
        const owner = liveAgents.find(
          (agent) =>
            agent.ownerWindowLabel &&
            sameProjectPath(agent.cwd, remoteProject) &&
            (remoteSessionFor(agent.id) ?? agent.id) === sessionId,
        );
        if (owner) {
          if (!(await openSession(owner.id)))
            throw new Error(t("This conversation is no longer available."));
          return;
        }
        // Idle tabs have no live agent. Ask their window to acknowledge the
        // exact Host and conversation before trying to open a tab here.
        if (
          await routeWindowDestination({
            kind: "session",
            sessionId: remoteSessionOwnershipKey(remoteProject, sessionId),
            requireOwned: true,
          })
        )
          return;
        if (
          isProjectLocked(remoteProject) ||
          !(await onSelectRemoteSession(remoteProject, sessionId))
        )
          throw new Error(t("This conversation is no longer available."));
        setSettingsOpen(false);
        setFilePickerOpen(false);
        return;
      }
      const session = await ensureOpenSession(sessionId);
      if (!session || !(await openSession(sessionId)))
        throw new Error(t("This conversation is no longer available."));
      setSearchViewOpen(false);
      setInboxViewOpen(false);
      setNotesViewOpen(false);
      setAutomationsViewOpen(false);
      setServersViewOpen?.(false);
      setSettingsOpen(false);
      setFilePickerOpen(false);
      setSidebarTab("sessions", session.cwd);
      setProjectCwd(session.cwd);
      setRecents(await rememberProject(session.cwd));
    },
    [
      ensureOpenSession,
      liveAgents,
      onSelectRemoteSession,
      openSession,
      setAutomationsViewOpen,
      setSearchViewOpen,
      setServersViewOpen,
      setNotesViewOpen,
      setProjectCwd,
      setSidebarTab,
      setSettingsOpen,
      setRecents,
      setFilePickerOpen,
      setInboxViewOpen,
    ],
  );

  const ensureReminderSessionsSaved = useCallback(async (ids: readonly string[]) => {
    for (const id of ids) {
      // The Host stores the conversation once it has its first message.
      if (!localHostSessionRow(id)) {
        throw new Error(t("Send a message in this conversation before setting a reminder."));
      }
    }
  }, []);

  const sessionReminders = useSessionReminders(
    openReminderSession,
    ensureReminderSessionsSaved,
    listedRemoteSessions,
  );

  return { sessionReminders };
}
