import { useCallback, type Dispatch, type SetStateAction } from "react";
import { t } from "../../../shared/i18n";
import { type Session } from "../../../features/sessions/model/session";
import { localHostSessionRow } from "../../../features/connections/public/localHost";
import { rememberProject, type RecentProject } from "../../../features/projects/model/recents";
import { useSessionReminders } from "../../../features/notifications/hooks/useSessionReminders";
import { type SidebarTabId } from "../../../features/settings/model/appearance";

export interface SessionReminderActionsDeps {
  sessions: Session[];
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
  sessions,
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
    async (sessionId: string) => {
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
    sessions.filter((session) => !session.inboxAsk).map((session) => session.id),
  );

  return { sessionReminders };
}
