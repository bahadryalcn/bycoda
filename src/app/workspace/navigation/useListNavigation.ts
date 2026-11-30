import {
  useCallback,
  useMemo,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import type { Session } from "../../../features/sessions/model/session";
import type { LinkedSessionUpdate } from "../../../features/inbox/model/linkedSessionUpdates";
import { isFilesystemTab, type WorkspaceTab } from "../../../features/workspace/model/layout";
import { switchSessionInTab } from "../../../features/workspace/model/workspaceTabGroups";
import { adjacentItemId } from "../../../features/workspace/model/tabKeys";
import {
  adjacentSession,
  type SessionNavigationItem,
} from "../../../features/sessions/model/sessionNavigation";
import {
  isRemoteProjectPath,
  loadRecents,
  normalizeProjectPath,
  projectRailItems,
  sameProjectPath,
} from "../../../features/projects/model/recents";
import {
  foldLinkedProjects,
  savedProjectLinks,
} from "../../../features/projects/model/projectRepositories";
import { getGroupLockView } from "../../../features/group-lock/model/groupLock";
import { visibleProjects } from "../../../features/group-lock/model/lockState";
import {
  remoteSessionFor,
  rememberRemoteSession,
} from "../../../features/connections/model/connections";
import { remoteCreateShellFor } from "../../../features/connections/model/remoteCreateIntent";
import { resolveRemoteSessionTarget } from "../../../features/connections/model/remoteSessionNavigation";

export interface ListNavigationDeps {
  tabs: WorkspaceTab[];
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  activeTabIdRef: MutableRefObject<string>;
  sessionsRef: MutableRefObject<Session[]>;
  sessionNavigationIdsRef: MutableRefObject<readonly SessionNavigationItem[]>;
  projectCwdRef: MutableRefObject<string>;
  linkedSessionUpdatesRef: MutableRefObject<ReadonlyMap<string, LinkedSessionUpdate>>;
  setComposerFocused: Dispatch<SetStateAction<boolean>>;
  setTabs: (update: WorkspaceTab[] | ((previous: WorkspaceTab[]) => WorkspaceTab[])) => void;
  ensureOpenSession: (sessionId: string) => Promise<Session | null>;
  onPrefetchHistorySession: (sessionId: string) => void;
  onSelectHistorySession: (sessionId: string) => Promise<unknown>;
  onSelectRemoteSession: (project: string, remoteSessionId: string) => void;
  revealLinkedSessionUpdate: (sessionId: string, update: LinkedSessionUpdate) => void;
  onSelectProject: (path: string) => void;
}

export interface ListNavigation {
  openFilePaths: string[];
  onSessionNavigationOrder: (items: readonly SessionNavigationItem[]) => void;
  onNavigateSessionList: (delta: number, inCurrentTab?: boolean) => void;
  onNavigateProjectList: (delta: number) => void;
}

/** Keyboard list stepping for sessions and projects, plus the open-file path list. */
export function useListNavigation({
  tabs,
  tabsRef,
  activeTabIdRef,
  sessionsRef,
  sessionNavigationIdsRef,
  projectCwdRef,
  linkedSessionUpdatesRef,
  setComposerFocused,
  setTabs,
  ensureOpenSession,
  onPrefetchHistorySession,
  onSelectHistorySession,
  onSelectRemoteSession,
  revealLinkedSessionUpdate,
  onSelectProject,
}: ListNavigationDeps): ListNavigation {
  const openFilePaths = useMemo(() => {
    const paths: string[] = [];
    const seen = new Set<string>();
    for (const tab of tabs) {
      for (const pane of tab.editorPanes) {
        for (const file of pane.files) {
          if (!isFilesystemTab(file) || seen.has(file.path)) continue;
          seen.add(file.path);
          paths.push(file.path);
        }
      }
    }
    return paths;
  }, [tabs]);

  const onSessionNavigationOrder = useCallback(
    (items: readonly SessionNavigationItem[]) => {
      sessionNavigationIdsRef.current = items;
    },
    [sessionNavigationIdsRef],
  );

  const onNavigateSessionList = useCallback(
    (delta: number, inCurrentTab = false) => {
      const activeWorkspace = tabsRef.current.find((entry) => entry.id === activeTabIdRef.current);
      if (!activeWorkspace || activeWorkspace.diffFocused) return;
      const current = sessionsRef.current.find(
        (session) => session.id === activeWorkspace.focusedId,
      );
      if (!current) return;
      const remoteProject = isRemoteProjectPath(current.cwd);
      const navigationId = remoteProject ? remoteSessionFor(current.id) : current.id;
      if (!navigationId) return;

      // The list holds every copy of the project: a step can land on another computer's session.
      const target = adjacentSession(
        sessionNavigationIdsRef.current,
        { id: navigationId, cwd: current.cwd },
        delta,
      );
      if (!target) return;
      // This computer owns every local path, also when a tab runs in a checkout of the project.
      const sameOwner =
        isRemoteProjectPath(target.cwd) === remoteProject &&
        (!remoteProject || sameProjectPath(target.cwd, current.cwd));
      if (sameOwner && target.id === navigationId) return;
      const next = target.id;
      if (!sameOwner) {
        // Another computer owns it: open it there, never inside this tab's session.
        if (isRemoteProjectPath(target.cwd)) onSelectRemoteSession(target.cwd, next);
        else void onSelectHistorySession(next);
        return;
      }
      if (remoteProject) {
        // Another tab (or the one creating it) already shows `next`: go there, since
        // binding this shell too would take the session over and blank that tab.
        const owner = inCurrentTab
          ? resolveRemoteSessionTarget(
              tabsRef.current,
              sessionsRef.current,
              current.cwd,
              next,
              remoteSessionFor,
              remoteCreateShellFor,
            )
          : undefined;
        if (inCurrentTab && !owner) {
          rememberRemoteSession(current.id, next);
          setComposerFocused(true);
        } else {
          onSelectRemoteSession(current.cwd, next);
        }
        return;
      }
      // Stepping gives no hover to warm the transcript, so load the one a
      // further step away once this switch has its own session.
      const prefetchAhead = () => {
        const ahead = adjacentSession(sessionNavigationIdsRef.current, target, delta);
        if (ahead && ahead.id !== current.id && !isRemoteProjectPath(ahead.cwd))
          onPrefetchHistorySession(ahead.id);
      };
      if (!inCurrentTab) {
        void onSelectHistorySession(next).then(prefetchAhead);
        return;
      }
      const activeTabId = activeWorkspace.id;
      const focusedId = current.id;
      void ensureOpenSession(next).then((session) => {
        prefetchAhead();
        if (!session || session.inboxAsk) return;
        if (activeTabIdRef.current !== activeTabId) return;
        const currentTab = tabsRef.current.find((tab) => tab.id === activeTabId);
        if (currentTab?.focusedId !== focusedId) return;
        setTabs((prev) => switchSessionInTab(prev, activeTabId, focusedId, next) ?? prev);
        setComposerFocused(true);
        const linkedUpdate = linkedSessionUpdatesRef.current.get(next);
        if (linkedUpdate) revealLinkedSessionUpdate(next, linkedUpdate);
      });
    },
    [
      ensureOpenSession,
      onPrefetchHistorySession,
      onSelectHistorySession,
      onSelectRemoteSession,
      revealLinkedSessionUpdate,
      tabsRef,
      sessionNavigationIdsRef,
      sessionsRef,
      linkedSessionUpdatesRef,
      activeTabIdRef,
      setTabs,
      setComposerFocused,
    ],
  );

  const onNavigateProjectList = useCallback(
    (delta: number) => {
      // Steps over rail rows: another machine's copy of a project is part of its row.
      const links = savedProjectLinks(loadRecents());
      const current = links.rowOf(normalizeProjectPath(projectCwdRef.current));
      const ids = projectRailItems(
        foldLinkedProjects(
          visibleProjects(getGroupLockView().lock, loadRecents(), (project) => project.path),
          links,
        ),
        current,
      ).map((project) => project.path);
      const next = adjacentItemId(ids, current, delta);
      if (!next || sameProjectPath(next, current)) return;
      onSelectProject(next);
    },
    [onSelectProject, projectCwdRef],
  );

  return {
    openFilePaths,
    onSessionNavigationOrder,
    onNavigateSessionList,
    onNavigateProjectList,
  };
}
