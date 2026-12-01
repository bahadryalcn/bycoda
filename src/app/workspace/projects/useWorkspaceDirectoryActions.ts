import type { PrivacyMutationToken } from "../../../features/group-lock/model/roomPrivacyProjection";
import { rememberProjectInMutation } from "../../../features/projects/model/recents";
import {
  loadProjectBaseRemote,
  saveProjectBaseRemote,
} from "../../../features/projects/model/additionalDirs";
import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { setSessions } from "../../../features/sessions/model/sessionsStore";
import {
  newSession,
  newSessionForProject,
  type Session,
  type WorkspaceMode,
} from "../../../features/sessions/model/session";
import { isBlankSession } from "../../../features/projects/model/projectReturn";
import {
  normalizeProjectPath,
  rememberProject,
  sameProjectPath,
  type RecentProject,
} from "../../../features/projects/model/recents";
import {
  leafIds,
  neighborLeafId,
  newTab,
  setSplitRatio,
  type FocusDir,
  type PaneEdge,
  type WorkspaceTab,
} from "../../../features/workspace/model/layout";

const EDGE_FOR_DIR: Record<FocusDir, PaneEdge> = {
  left: "left",
  right: "right",
  up: "top",
  down: "bottom",
};
import { removeTabFromGroup, tabGroupProject } from "../../../features/workspace/model/tabGroups";
import {
  keepSessionChanges,
  notifyReviewChanged,
} from "../../../features/sessions/model/checkpoint";
import { notifyGitChanged } from "../../../platform/tauri/fs";
import { forgetHarnessSession } from "../../../integrations/harness";
import { t } from "../../../shared/i18n";
import { projectName } from "../../../shared/lib/paths";
import { toast } from "../../../shared/ui/ToastRegion";
import type { WorktreeFocus } from "../../../features/source-control/model/worktreeFocus";
import { hostSessionBinding } from "../../../features/connections/model/sessionExecutionBinding";
import { remoteExecutionEnvironment } from "../../../features/connections/model/sessionMachineTarget";
import { isProjectLocked } from "../../../features/group-lock/model/groupLock";
import { leaveDraftPlace, moveDraft, sessionStarted } from "./draftMove";

export interface WorkspaceDirectoryActionsDeps {
  activeTab: WorkspaceTab | undefined;
  onFocusPane: (paneId: string) => void;
  onMovePane: (fromId: string, toId: string, edge: PaneEdge) => void;
  windowTransferPendingRef: MutableRefObject<boolean>;
  movingTabIds: MutableRefObject<Set<string>>;
  setTabs: (update: WorkspaceTab[] | ((previous: WorkspaceTab[]) => WorkspaceTab[])) => void;
  sessionsRef: { current: Session[] };
  setProjectCwd: Dispatch<SetStateAction<string>>;
  setRecents: Dispatch<SetStateAction<RecentProject[]>>;
  setSessions: typeof setSessions;
  projectOfTab: (id: string) => string | undefined;
  appendTab: (tab: WorkspaceTab, cwd?: string) => void;
  setActiveTabId: (id: string) => void;
  setComposerFocused: Dispatch<SetStateAction<boolean>>;
  sidebarCwdRef: MutableRefObject<string>;
  workspaceNavigation: { selectWorkspace: (project: string, focus?: WorktreeFocus) => void };
}

/** Pane focus, split ratios, and the cwd, branch, and workspace-mode changes made from a session. */
export function useWorkspaceDirectoryActions({
  activeTab,
  onFocusPane,
  onMovePane,
  windowTransferPendingRef,
  movingTabIds,
  setTabs,
  sessionsRef,
  setProjectCwd,
  setRecents,
  setSessions,
  projectOfTab,
  appendTab,
  setActiveTabId,
  setComposerFocused,
  sidebarCwdRef,
  workspaceNavigation,
}: WorkspaceDirectoryActionsDeps) {
  const onFocusDir = useCallback(
    (dir: FocusDir) => {
      if (!activeTab) return;
      const next = neighborLeafId(activeTab.layout, activeTab.focusedId, dir);
      if (next) onFocusPane(next);
    },
    [activeTab, onFocusPane],
  );

  // Docks the focused pane on the neighbour's edge facing `dir`: the same move
  // the pointer drop makes, so keyboard and drag share one code path.
  const onMovePaneDir = useCallback(
    (dir: FocusDir) => {
      if (!activeTab) return;
      const target = neighborLeafId(activeTab.layout, activeTab.focusedId, dir);
      if (target) onMovePane(activeTab.focusedId, target, EDGE_FOR_DIR[dir]);
    },
    [activeTab, onMovePane],
  );

  const onRatio = useCallback(
    (tabId: string, splitId: string, index: number, ratio: number) => {
      if (windowTransferPendingRef.current || movingTabIds.current.has(tabId)) return;
      setTabs((prev) =>
        prev.map((t) =>
          t.id === tabId ? { ...t, layout: setSplitRatio(t.layout, splitId, index, ratio) } : t,
        ),
      );
    },
    [movingTabIds, setTabs, windowTransferPendingRef],
  );

  const onCwdChange = useCallback(
    (sessionId: string, cwd: string, token?: PrivacyMutationToken) => {
      const remember = (path: string) => {
        if (token) setRecents(rememberProjectInMutation(path, token));
        else
          void rememberProject(path)
            .then(setRecents)
            .catch((error: unknown) => console.error("Could not remember project", error));
      };
      const normalized = normalizeProjectPath(cwd);
      const current = sessionsRef.current.find((s) => s.id === sessionId);
      const previous = current?.cwd;
      // The pickers leave out locked projects; one can lock while its picker is open.
      if (isProjectLocked(normalized)) {
        toast.show({
          tone: "warning",
          message: t("That project is locked now. Unlock it to use it."),
        });
        return;
      }
      if (current && previous && sameProjectPath(previous, normalized)) return;
      // Read right before the move. Nothing below waits, so no send can start in between.
      const started = !!current && sessionStarted(current);
      // Threads stay bound to their project, and projectless ("~") threads stay in
      // No project. Switching from the composer opens a new tab instead of
      // retargeting the conversation. A draft moves until its first send starts.
      if (current && previous && (started || !isBlankSession(current))) {
        setProjectCwd(normalized);
        remember(normalized);
        const session = started
          ? newSessionForProject(current, normalized)
          : newSession(
              current.harness,
              normalized,
              current.model,
              current.runtimeMode,
              current.modelSettings,
            );
        const tab = newTab(session.id);
        setSessions((prev) => [...prev, session]);
        appendTab(tab, normalized);
        setActiveTabId(tab.id);
        setComposerFocused(true);
        return;
      }
      if (started) return;
      if (previous && previous !== "~") {
        void keepSessionChanges(sessionId, previous).catch((error) => {
          console.warn("App operation failed", error);
        });
      }
      setProjectCwd(normalized);
      remember(normalized);
      if (current) {
        // "No project" on a draft that lives on another machine stays a scratch workspace there.
        const machine = normalized === "~" ? remoteExecutionEnvironment(current) : undefined;
        const moved = moveDraft(current, normalized, machine);
        leaveDraftPlace(current, moved);
        setSessions((prev) => prev.map((s) => (s.id === sessionId ? moved : s)));
      }
      // The session's project just moved in place; a group only holds tabs that
      // share one project, so drop this tab out if it no longer matches.
      setTabs((prev) => {
        const tab = prev.find((t) => leafIds(t.layout).includes(sessionId));
        // The tab's visible project follows its focused pane; a background
        // pane changing project doesn't change what the group check should see.
        if (!tab?.groupId || tab.focusedId !== sessionId) return prev;
        const newProject = projectName(normalized);
        const othersProject = tabGroupProject(
          prev.filter((t) => t.id !== tab.id),
          tab.groupId,
          projectOfTab,
        );
        if (othersProject && newProject && othersProject !== newProject) {
          return removeTabFromGroup(prev, tab.id);
        }
        return prev;
      });
      notifyReviewChanged(sessionId);
    },
    [appendTab, projectOfTab],
  );

  const onBranchChange = useCallback(
    (sessionId: string) => {
      const current = sessionsRef.current.find((s) => s.id === sessionId);
      if (current && hostSessionBinding(current)) return;
      notifyGitChanged();
      if (!current) return;
      void forgetHarnessSession(current.harness, sessionId);
      const next = {
        ...current,
        branch: undefined,
        providerSessionId: undefined,
        context: undefined,
      };
      sessionsRef.current = sessionsRef.current.map((s) => (s.id === sessionId ? next : s));
      setSessions((prev) => prev.map((s) => (s.id === sessionId ? next : s)));
      notifyReviewChanged(sessionId);
    },
    [sessionsRef, setSessions],
  );

  const onWorkspaceModeChange = useCallback(
    (sessionId: string, mode: WorkspaceMode, base?: string) => {
      setSessions((prev) =>
        prev.map((session) => {
          if (
            session.id !== sessionId ||
            hostSessionBinding(session) ||
            (!isBlankSession(session) &&
              !(session.workspaceMode && !session.worktreeCwd && !session.busy))
          ) {
            return session;
          }
          return mode === "worktree"
            ? {
                ...session,
                workspaceMode: "worktree",
                worktreeBase: base || session.worktreeBase,
                // The project's remembered "Start from remote" choice, unless already chosen.
                worktreeBaseRemote:
                  session.worktreeBaseRemote ?? (loadProjectBaseRemote(session.cwd) || undefined),
              }
            : {
                ...session,
                workspaceMode: "current",
                worktreeBase: undefined,
                worktreeBaseRemote: undefined,
              };
        }),
      );
    },
    [setSessions],
  );

  const onWorktreeBaseChange = useCallback(
    (sessionId: string, base: string) => {
      setSessions((prev) =>
        prev.map((session) =>
          session.id === sessionId &&
          !hostSessionBinding(session) &&
          (isBlankSession(session) ||
            (!!session.workspaceMode && !session.worktreeCwd && !session.busy)) &&
          session.workspaceMode !== "current"
            ? { ...session, worktreeBase: base }
            : session,
        ),
      );
    },
    [setSessions],
  );
  const onWorktreeBaseRemoteChange = useCallback(
    (sessionId: string, remote: boolean) => {
      const owner = sessionsRef.current.find((s) => s.id === sessionId);
      if (owner) saveProjectBaseRemote(owner.cwd, remote);
      setSessions((prev) =>
        prev.map((session) =>
          session.id === sessionId &&
          !hostSessionBinding(session) &&
          (isBlankSession(session) ||
            (!!session.workspaceMode && !session.worktreeCwd && !session.busy)) &&
          session.workspaceMode !== "current"
            ? { ...session, worktreeBaseRemote: remote }
            : session,
        ),
      );
    },
    [sessionsRef, setSessions],
  );
  const onSelectWorkspace = useCallback(
    (focus?: WorktreeFocus) => {
      setProjectCwd(sidebarCwdRef.current);
      workspaceNavigation.selectWorkspace(sidebarCwdRef.current, focus);
    },
    [workspaceNavigation.selectWorkspace],
  );

  return {
    onFocusDir,
    onMovePaneDir,
    onRatio,
    onCwdChange,
    onBranchChange,
    onWorkspaceModeChange,
    onWorktreeBaseChange,
    onWorktreeBaseRemoteChange,
    onSelectWorkspace,
  };
}
