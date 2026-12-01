import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import {
  closeLeaf,
  findSurfacePane,
  leafIds,
  type WorkspaceTab,
} from "../../../features/workspace/model/layout";
import {
  planWorkspaceTabClose,
  type WorkspaceTabCloseScope,
} from "../../../features/workspace/model/workspaceTabGroups";
import { type Session } from "../../../features/sessions/model/session";
import type { useCloseTabActions } from "./useCloseTabActions";
import { closeUnlessUnsent } from "../helpers/unsentClose";

export interface ClosePaneActionDeps {
  activeTab: WorkspaceTab | undefined;
  onCloseFile: (paneId: string, fileId: string, opts?: { skipConfirm?: boolean }) => void;
  onCloseTab: ReturnType<typeof useCloseTabActions>["onCloseTab"];
  onClearTabSession: (id: string) => void;
  refreshHistory: (cwd: string) => Promise<unknown>;
  sidebarCwd: string;
  tabCloseScope: WorkspaceTabCloseScope;
  tabWorktreeOf: (tab: WorkspaceTab) => string | null;
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  sessionsRef: MutableRefObject<Session[]>;
  activeTabIdRef: MutableRefObject<string>;
  movingTabIds: MutableRefObject<Set<string>>;
  windowTransferPendingRef: MutableRefObject<boolean>;
  setTabs: (update: WorkspaceTab[] | ((previous: WorkspaceTab[]) => WorkspaceTab[])) => void;
  setComposerFocused: Dispatch<SetStateAction<boolean>>;
}

/** Close the focused pane or session of the active tab, and title-bar tab close. */
export function useClosePaneActions({
  activeTab,
  onCloseFile,
  onCloseTab,
  onClearTabSession,
  refreshHistory,
  sidebarCwd,
  tabCloseScope,
  tabWorktreeOf,
  tabsRef,
  sessionsRef,
  activeTabIdRef,
  movingTabIds,
  windowTransferPendingRef,
  setTabs,
  setComposerFocused,
}: ClosePaneActionDeps) {
  const onClosePane = useCallback(
    (sessionId?: string, targetTabId?: string) => {
      // The project terminal is shared by every workspace tab in the project.
      // Keep the global close command scoped to workspace tabs and panes even
      // while the dock has focus; terminal tabs have their own close buttons.
      const closingTab = targetTabId
        ? tabsRef.current.find((tab) => tab.id === targetTabId)
        : activeTab;
      if (!closingTab) return;
      const focusedSurface = findSurfacePane(closingTab, closingTab.focusedId);
      if (windowTransferPendingRef.current || movingTabIds.current.has(closingTab.id)) return;
      if (sessionId === undefined && focusedSurface) {
        onCloseFile(focusedSurface.pane.id, focusedSurface.pane.activeFileId);
        return;
      }
      const closingId = sessionId ?? closingTab.focusedId;
      const ids = leafIds(closingTab.layout);
      const sessionIds = ids.filter((paneId) =>
        sessionsRef.current.some((session) => session.id === paneId),
      );
      if (!sessionIds.includes(closingId)) return;
      const nextTab = closeLeaf(closingTab, closingId);
      if (!nextTab) {
        const closePlan = planWorkspaceTabClose({
          tabs: tabsRef.current,
          sessions: sessionsRef.current,
          closingTabId: closingTab.id,
          scope: tabCloseScope,
          worktreeOf: tabWorktreeOf,
          activeCwd: sidebarCwd,
        });
        if (closePlan.action === "keep") onClearTabSession(closingTab.id);
        else onCloseTab(closingTab.id);
        return;
      }
      closeUnlessUnsent([closingId], () => {
        // The question may have been open for a while, so the layout is read again.
        const latest = tabsRef.current.find((tab) => tab.id === closingTab.id);
        const next =
          latest && leafIds(latest.layout).includes(closingId)
            ? closeLeaf(latest, closingId)
            : undefined;
        if (
          !latest ||
          !next ||
          windowTransferPendingRef.current ||
          movingTabIds.current.has(latest.id)
        )
          return false;
        setTabs((prev) =>
          prev.map((t) =>
            t.id === latest.id ? { ...t, layout: next.layout, focusedId: next.focusedId } : t,
          ),
        );
        if (latest.id === activeTabIdRef.current && closingId === latest.focusedId) {
          setComposerFocused(sessionsRef.current.some((session) => session.id === next.focusedId));
        }
        void refreshHistory(sidebarCwd);
        return true;
      });
    },
    [
      activeTab,
      onCloseFile,
      onCloseTab,
      onClearTabSession,
      refreshHistory,
      sidebarCwd,
      tabCloseScope,
      setComposerFocused,
      windowTransferPendingRef,
      activeTabIdRef,
      movingTabIds,
      setTabs,
      tabsRef,
      sessionsRef,
      tabWorktreeOf,
    ],
  );

  const onCloseTitleTab = useCallback(
    (id: string) => {
      if (windowTransferPendingRef.current || movingTabIds.current.has(id)) return;
      const closePlan = planWorkspaceTabClose({
        tabs: tabsRef.current,
        sessions: sessionsRef.current,
        closingTabId: id,
        scope: tabCloseScope,
        worktreeOf: tabWorktreeOf,
        activeCwd: sidebarCwd,
      });
      if (closePlan.action === "keep" && id === activeTabIdRef.current) {
        onClosePane();
        return;
      }
      onCloseTab(id);
    },
    [
      onClosePane,
      onCloseTab,
      tabCloseScope,
      sidebarCwd,
      movingTabIds,
      tabsRef,
      sessionsRef,
      tabWorktreeOf,
      windowTransferPendingRef,
      activeTabIdRef,
    ],
  );

  return { onClosePane, onCloseTitleTab };
}
