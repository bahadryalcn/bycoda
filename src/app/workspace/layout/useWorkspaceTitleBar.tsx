import type { ComponentProps, MutableRefObject } from "react";
import { type WorkspaceTab } from "../../../features/workspace/model/layout";
import { TitleBar } from "../../shell/TitleBar";
import type { WindowTransferPayload } from "../../model/windowTransfer";
import type { useMoveTabsToNewWindow } from "../windows/useMoveTabsToNewWindow";
import type { useTabVisitState } from "../navigation/useTabVisitHistory";
import type { useRailNavigation } from "../navigation/useRailNavigation";

type TitleBarProps = ComponentProps<typeof TitleBar>;

export interface WorkspaceTitleBarDeps {
  windowTransfer: WindowTransferPayload | null;
  detachedSessionWindow: boolean;
  detachedAgents?: TitleBarProps["detachedAgents"];
  onSelectDetachedAgent?: TitleBarProps["onSelectDetachedAgent"];
  onMoveTabsToNewWindow: ReturnType<typeof useMoveTabsToNewWindow>["onMoveTabsToNewWindow"];
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  titleTabs: TitleBarProps["tabs"];
  activeTabId: string;
  sidebarCwd: string;
  projectRailOpen: boolean;
  sessionSidebarOpen: boolean;
  compactProjectRail: boolean;
  spansWindow: boolean;
  searchActive: boolean;
  searchPending: boolean;
  onSearch: TitleBarProps["onSearch"];
  tabVisitNav: ReturnType<typeof useTabVisitState>["tabVisitNav"];
  surfaceForward: ReturnType<typeof useRailNavigation>["surfaceForward"];
  onRailBack: TitleBarProps["onGoBack"];
  onRailForward: TitleBarProps["onGoForward"];
  onToggleSidebar: TitleBarProps["onToggleSidebar"];
  activateTab: TitleBarProps["onSelect"];
  onNew: TitleBarProps["onNew"];
  onNewTerminal: TitleBarProps["onNewTerminal"];
  onOpenSettings: TitleBarProps["onOpenSettings"];
  onOpenInbox: TitleBarProps["onOpenInbox"];
  notesEnabled: boolean;
  onOpenNotes: TitleBarProps["onOpenNotes"];
  onCloseTitleTab: TitleBarProps["onClose"];
  onCloseTabs: TitleBarProps["onCloseMany"];
  onCloseIdleTabs: TitleBarProps["onCloseIdleTabs"];
  countIdleTabs: TitleBarProps["countIdleTabs"];
  onArchiveTitleTab: TitleBarProps["onArchiveTab"];
  onDeleteTitleTab: TitleBarProps["onDeleteTab"];
  onReorderTabs: TitleBarProps["onReorder"];
  onPlaceTabOnPane: TitleBarProps["onPlaceOnPane"];
  layoutControl: TitleBarProps["layout"];
  onMoveTabToNewWindow: TitleBarProps["onMoveToNewWindow"];
  onCancelMoveToNewWindow: TitleBarProps["onCancelMoveToNewWindow"];
  onGoToFile: TitleBarProps["onGoToFile"];
  onPinFile: TitleBarProps["onPinFile"];
  onKeepSession: TitleBarProps["onKeepSession"];
  visibleRecents: TitleBarProps["recents"];
  onSelectProject: TitleBarProps["onSelectProject"];
}

export function useWorkspaceTitleBar({
  windowTransfer,
  detachedSessionWindow,
  detachedAgents,
  onSelectDetachedAgent,
  onMoveTabsToNewWindow,
  tabsRef,
  titleTabs,
  activeTabId,
  sidebarCwd,
  projectRailOpen,
  sessionSidebarOpen,
  compactProjectRail,
  spansWindow,
  searchActive,
  searchPending,
  onSearch,
  tabVisitNav,
  surfaceForward,
  onRailBack,
  onRailForward,
  onToggleSidebar,
  activateTab,
  onNew,
  onNewTerminal,
  onOpenSettings,
  onOpenInbox,
  notesEnabled,
  onOpenNotes,
  onCloseTitleTab,
  onCloseTabs,
  onCloseIdleTabs,
  countIdleTabs,
  onArchiveTitleTab,
  onDeleteTitleTab,
  onReorderTabs,
  onPlaceTabOnPane,
  layoutControl,
  onMoveTabToNewWindow,
  onCancelMoveToNewWindow,
  onGoToFile,
  onPinFile,
  onKeepSession,
  visibleRecents,
  onSelectProject,
}: WorkspaceTitleBarDeps) {
  return (
    <TitleBar
      detached={detachedSessionWindow}
      detachedAgents={detachedAgents}
      onSelectDetachedAgent={onSelectDetachedAgent}
      onReturnTabToMain={
        windowTransfer
          ? (tabId) => void onMoveTabsToNewWindow([tabId], { targetWindowLabel: "main" })
          : undefined
      }
      onReturnToMain={
        windowTransfer
          ? () =>
              void onMoveTabsToNewWindow(
                tabsRef.current.map((tab) => tab.id),
                { targetWindowLabel: "main" },
              )
          : undefined
      }
      tabs={titleTabs}
      activeId={activeTabId}
      cwd={sidebarCwd}
      projectRailOpen={!detachedSessionWindow && projectRailOpen}
      sessionSidebarOpen={!detachedSessionWindow && sessionSidebarOpen}
      compactProjectRail={compactProjectRail}
      spansWindow={spansWindow}
      searchActive={searchActive}
      searchPending={searchPending}
      onSearch={onSearch}
      canGoBack={tabVisitNav.canBack}
      canGoForward={surfaceForward.canForward || tabVisitNav.canForward}
      onGoBack={onRailBack}
      onGoForward={onRailForward}
      onToggleSidebar={onToggleSidebar}
      onSelect={activateTab}
      onNew={onNew}
      onNewTerminal={onNewTerminal}
      onOpenSettings={onOpenSettings}
      onOpenInbox={onOpenInbox}
      onOpenNotes={notesEnabled ? onOpenNotes : undefined}
      onClose={onCloseTitleTab}
      onCloseMany={onCloseTabs}
      onCloseIdleTabs={onCloseIdleTabs}
      countIdleTabs={countIdleTabs}
      onArchiveTab={onArchiveTitleTab}
      onDeleteTab={onDeleteTitleTab}
      onReorder={(ids) => {
        for (const tab of tabsRef.current) {
          if (ids.includes(tab.id) && tab.previewSessionId) onKeepSession?.(tab.previewSessionId);
        }
        onReorderTabs(ids);
      }}
      onPlaceOnPane={onPlaceTabOnPane}
      layout={layoutControl}
      onMoveToNewWindow={onMoveTabToNewWindow}
      onCancelMoveToNewWindow={onCancelMoveToNewWindow}
      onGoToFile={onGoToFile}
      onPinFile={onPinFile}
      onKeepSession={onKeepSession}
      recents={visibleRecents}
      onSelectProject={onSelectProject}
    />
  );
}
