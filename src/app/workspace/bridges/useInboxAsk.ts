import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { t } from "../../../shared/i18n";
import type { InboxSessionPortal } from "../../../features/inbox/ui/InboxDiscussionPanel";
import { inboxAskContext, inboxAskKey } from "../../../features/inbox/model/inboxAsk";
import { type InboxItem } from "../../../features/inbox/model/githubTasks";
import { inboxTrackerDescription } from "../../../features/inbox/model/inboxContext";
import {
  gitlabWorkItemDetails,
  peekGitlabWorkItemDetails,
} from "../../../features/inbox/model/gitlab";
import {
  azureDevOpsWorkItemDetails,
  peekAzureDevOpsWorkItemDetails,
} from "../../../features/inbox/model/azureDevOps";
import {
  newDefaultSession,
  newSession,
  type Session,
} from "../../../features/sessions/model/session";
import {
  deleteSession,
  isSessionDeleted,
  type SessionSummary,
} from "../../../features/sessions/data/sessionStore";
import {
  localHostSessionRows,
  refreshLocalHostSessions,
} from "../../../features/connections/public/localHost";
import { getGroupLockView } from "../../../features/group-lock/model/groupLock";
import { isProjectLockedIn } from "../../../features/group-lock/model/lockState";
import { setSessions } from "../../../features/sessions/model/sessionsStore";
import {
  leafIds,
  replaceLeafId,
  type WorkspaceTab,
} from "../../../features/workspace/model/layout";
import { sessionChildHarnesses } from "../../../features/sessions/model/handoff";
import { forgetHarnessSession } from "../../../integrations/harness";
import { routeWindowDestination } from "../../model/windowNavigation";
import type { ToolWindow } from "../../model/toolWindows";
import type { SidebarTabId } from "../../../features/settings/model/appearance";

export interface InboxAskPortalState {
  inboxAskPortal: InboxSessionPortal | null;
  setInboxAskPortal: Dispatch<SetStateAction<InboxSessionPortal | null>>;
  openingInboxSessions: MutableRefObject<Map<string, Promise<string>>>;
}

/** Portal state for the inbox ask surface plus the in-flight ask registry. */
export function useInboxAskPortal(): InboxAskPortalState {
  const [inboxAskPortal, setInboxAskPortal] = useState<InboxSessionPortal | null>(null);
  const openingInboxSessions = useRef(new Map<string, Promise<string>>());
  return { inboxAskPortal, setInboxAskPortal, openingInboxSessions };
}

export interface InboxAskOpenDeps {
  openingInboxSessions: MutableRefObject<Map<string, Promise<string>>>;
  sessionsRef: MutableRefObject<Session[]>;
  sidebarCwd: string;
  ensureOpenSession: (sessionId: string) => Promise<Session | null>;
}

/** The item as a discussion gets it, with its description where the inbox list has none. */
async function readInboxAskItem(item: InboxItem) {
  const description =
    item.provider === "linear" || item.provider === "jira"
      ? await inboxTrackerDescription(item)
      : item.provider === "gitlab" && (item.kind === "issue" || item.kind === "pr")
        ? (
            peekGitlabWorkItemDetails(item.repo, item.kind, item.number) ??
            (await gitlabWorkItemDetails(item.repo, item.kind, item.number))
          ).body
        : item.provider === "azuredevops" && (item.kind === "issue" || item.kind === "pr")
          ? (
              peekAzureDevOpsWorkItemDetails(item.repo, item.kind, item.number) ??
              (await azureDevOpsWorkItemDetails(item.repo, item.kind, item.number))
            ).body
          : undefined;
  return inboxAskContext(item, description);
}

/** Opens the newest saved discussion of an item. If one may exist but cannot be read or opened,
 * this throws: a new chat would hide the saved one, which may still run. */
async function openSavedInboxAsk(
  key: string,
  ensureOpenSession: InboxAskOpenDeps["ensureOpenSession"],
): Promise<Session | undefined> {
  let failure: unknown;
  try {
    // The loaded list can be old, so read it again.
    await refreshLocalHostSessions();
    const row = [...localHostSessionRows().values()]
      .filter(
        ({ summary }) =>
          summary.inboxAsk === key && !summary.archived && !isSessionDeleted(summary.id),
      )
      .sort((a, b) => b.summary.updatedAt - a.summary.updatedAt)[0];
    if (!row) return undefined;
    const { lock } = getGroupLockView();
    if (
      !isProjectLockedIn(lock, row.cwd) &&
      !(row.summary.cwd && isProjectLockedIn(lock, row.summary.cwd))
    ) {
      const saved = await ensureOpenSession(row.summary.id);
      if (saved?.inboxAsk?.key === key) return saved;
    }
  } catch (error) {
    failure = error;
  }
  if (failure) console.warn("App operation failed", failure);
  throw new Error(t("This conversation could not be opened. Try again."));
}

/** Opens the ask session of an inbox item: a loaded one, a saved one, or else a new one. */
export function useInboxAskOpen(deps: InboxAskOpenDeps) {
  const { openingInboxSessions, sessionsRef, sidebarCwd, ensureOpenSession } = deps;
  return useCallback(
    (item: InboxItem): Promise<string> => {
      const key = inboxAskKey(item);
      const pending = openingInboxSessions.current.get(key);
      if (pending) return pending;
      const opening = (async () => {
        let session = sessionsRef.current.find((entry) => entry.inboxAsk?.key === key);
        session ??= await openSavedInboxAsk(key, ensureOpenSession);
        if (!session) {
          const candidate = item.projectPath || sidebarCwd;
          const cwd =
            candidate && candidate !== "~" ? candidate : await invoke<string>("default_cwd");
          const inboxAsk = await readInboxAskItem(item);
          session = {
            ...newDefaultSession(cwd),
            get title() {
              return t("Ask · {p0}", { p0: item.title });
            },
            inboxAsk,
          };
          sessionsRef.current = [...sessionsRef.current, session];
          setSessions(sessionsRef.current);
        }
        return session.id;
      })();
      openingInboxSessions.current.set(key, opening);
      void opening.then(
        () => openingInboxSessions.current.delete(key),
        () => openingInboxSessions.current.delete(key),
      );
      return opening;
    },
    [sidebarCwd, ensureOpenSession],
  );
}

export interface InboxAskRestartDeps {
  onAskInboxItem: (item: InboxItem) => Promise<string>;
  stopSessionForRemoval: (sessionId: string) => Promise<Session | undefined>;
  removingSessionIds: MutableRefObject<Set<string>>;
  sessionsRef: MutableRefObject<Session[]>;
  setInboxAskPortal: Dispatch<SetStateAction<InboxSessionPortal | null>>;
  setTabs: Dispatch<SetStateAction<WorkspaceTab[]>>;
  inboxAskPortal: InboxSessionPortal | null;
  inboxViewOpen: boolean;
  setComposerFocused: Dispatch<SetStateAction<boolean>>;
}

/** Recreates a stopped inbox ask session and keeps the ask portal pointing at it. */
export function useInboxAskRestart(deps: InboxAskRestartDeps) {
  const {
    onAskInboxItem,
    stopSessionForRemoval,
    removingSessionIds,
    sessionsRef,
    setInboxAskPortal,
    setTabs,
    inboxAskPortal,
    inboxViewOpen,
    setComposerFocused,
  } = deps;
  const onRestartInboxAsk = useCallback(
    async (item: InboxItem): Promise<string> => {
      const id = await onAskInboxItem(item);
      // A chat opened from the Host's list knows only the item's key. Read the item before
      // anything is stopped or deleted.
      const inboxAsk = await readInboxAskItem(item);
      const current = sessionsRef.current.find((session) => session.id === id)!;
      removingSessionIds.current.add(id);
      try {
        // The old ask may still be running: never delete it and start a second one over it.
        try {
          await stopSessionForRemoval(id);
        } catch (error) {
          console.warn("App operation failed", error);
          throw new Error(
            t("The running conversation could not be stopped, so it was not restarted. Try again."),
          );
        }
        const stopped = sessionsRef.current.find((session) => session.id === id) ?? current;
        // A child that cannot be confirmed stopped must not block recreating the ask.
        const released = await Promise.allSettled(
          sessionChildHarnesses(stopped).map((harness) => forgetHarnessSession(harness, id)),
        );
        for (const result of released)
          if (result.status === "rejected") console.warn("App operation failed", result.reason);
        await deleteSession(id);
        const fresh = {
          ...newSession(
            stopped.harness,
            stopped.cwd,
            stopped.model,
            stopped.runtimeMode,
            stopped.modelSettings,
          ),
          title: stopped.title,
          inboxAsk,
        };
        const next = sessionsRef.current.map((session) => (session.id === id ? fresh : session));
        sessionsRef.current = next;
        setSessions(next);
        // A tab that shows the discussion goes on with the new chat.
        setTabs((tabs) =>
          tabs.map((tab) =>
            leafIds(tab.layout).includes(id)
              ? {
                  ...tab,
                  layout: replaceLeafId(tab.layout, id, fresh.id),
                  focusedId: tab.focusedId === id ? fresh.id : tab.focusedId,
                  ...(tab.previewSessionId === id ? { previewSessionId: fresh.id } : {}),
                }
              : tab,
          ),
        );
        setInboxAskPortal((portal) =>
          portal?.sessionId === id ? { ...portal, sessionId: fresh.id } : portal,
        );
        return fresh.id;
      } finally {
        removingSessionIds.current.delete(id);
      }
    },
    [onAskInboxItem, stopSessionForRemoval, setTabs],
  );

  useEffect(() => {
    if (!inboxAskPortal || !inboxViewOpen) return;
    setComposerFocused(true);
  }, [inboxAskPortal, inboxViewOpen, setComposerFocused]);

  return { onRestartInboxAsk };
}

export interface OpenInboxSessionDeps {
  sessionsRef: MutableRefObject<Session[]>;
  history: SessionSummary[];
  toolWindow: ToolWindow | null | undefined;
  setInboxViewOpen: Dispatch<SetStateAction<boolean>>;
  setSidebarTab: (tab: SidebarTabId, project?: string) => void;
  onSelectHistorySession: (sessionId: string) => Promise<unknown>;
}

/** Opens an inbox session in the sessions list, routing to another window when needed. */
export function useOpenInboxSession(deps: OpenInboxSessionDeps) {
  const {
    sessionsRef,
    history,
    toolWindow,
    setInboxViewOpen,
    setSidebarTab,
    onSelectHistorySession,
  } = deps;
  return useCallback(
    async (sessionId: string, routed = false) => {
      const cwd =
        sessionsRef.current.find((session) => session.id === sessionId)?.cwd ??
        history.find((session) => session.id === sessionId)?.cwd;
      if (
        routed !== true &&
        (await routeWindowDestination({ kind: "session", sessionId, cwd }, !!toolWindow))
      )
        return;
      setInboxViewOpen(false);
      setSidebarTab("sessions", cwd);
      await onSelectHistorySession(sessionId);
    },
    [history, onSelectHistorySession, toolWindow, sessionsRef, setInboxViewOpen, setSidebarTab],
  );
}
