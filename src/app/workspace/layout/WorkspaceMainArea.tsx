import { toolsSessionsFor } from "./useActiveTabContext";
import { useLockSnapshot } from "../../../features/group-lock/hooks/useGroupLock";
import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  type ComponentProps,
  type RefCallback,
} from "react";
import { useStableHandlers } from "../../../shared/hooks/useStableHandlers";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { ProjectTerminalDock } from "../../../features/terminal/ui/ProjectTerminalDock";
import { ToolsWorkspace } from "../../../features/host-tools/ToolsWorkspace";
import type { VoiceWorkspaceOutlet } from "../../../features/voice/ui/VoiceCompanion";
import { PaneTree } from "../../../features/workspace/ui/PaneTree";
import type { EditorPane, WorkspaceTab } from "../../../features/workspace/model/layout";
import type { ProjectTerminalDock as ProjectTerminal } from "../../../features/projects/model/projectTerminal";
import { canOpenTerminalIn, sameProjectPath } from "../../../features/projects/model/recents";
import type { SettingsSectionId } from "../../../features/settings/model/settings";
import {
  hasPendingApproval,
  type Block,
  type Session,
} from "../../../features/sessions/model/session";
import { useShellSessionsSelector } from "../../../features/sessions/model/sessionsStore";
import { LinkedWorkItemPanel } from "../surfaces/lazySurfaces";
import type { LinkedWorkItemPanelState } from "../helpers/types";
import { useTabHibernation } from "../tabs/useTabHibernation";
import { useT } from "../../../shared/i18n";
import { Heading } from "../../../shared/ui/Heading";
import { useCrewsPageOpen } from "../../../features/crews/model/crewsPage";
import { ChatIntegrationOpenContext } from "../../../features/sessions/ui/ChatIntegrationOpenContext";
import {
  SubagentOpenContext,
  type OpenSubagentTabRequest,
  type SubagentTabTarget,
} from "../../../features/sessions/ui/SubagentOpenContext";
import type { ChatIntegrationTarget } from "../../../shared/model/integrationLinks";

type DockProps = ComponentProps<typeof ProjectTerminalDock>;
type PaneTreeProps = ComponentProps<typeof PaneTree>;
type LinkedPanelProps = ComponentProps<typeof LinkedWorkItemPanel>;

/** Props shared by every pane in the session pane tree (PaneTree spreads them into SessionPane). */
export type WorkspaceSessionPaneProps = Omit<
  PaneTreeProps,
  | "visible"
  | "layout"
  | "maximizedPaneId"
  | "onToggleMaximizePane"
  | "sessions"
  | "editorPanes"
  | "dirtyFileIds"
  | "fileErrorCounts"
  | "focusedId"
  | "addToChatSessionId"
  | "composerFocused"
  | "composerFocusToken"
  | "onSelectFile"
  | "onCloseFile"
  | "onCloseOtherFiles"
  | "onOpenInNewWindow"
  | "onPinFile"
  | "onReorderFiles"
  | "onFileDirtyChange"
  | "onFileErrorCountChange"
  | "transcriptPool"
  | "onRatio"
  | "editorNavigation"
  | "onUpdatePlan"
  | "onMovePane"
  | "onMoveFile"
  | "onDetachPane"
  | "onPopOutPane"
  | "onTerminalMetaChange"
>;

export interface WorkspaceMainAreaProps {
  voiceWorkspaceOutlet?: VoiceWorkspaceOutlet;
  // Project terminal dock (markup only; dock state lives in Workspace)
  dockGridRef: RefCallback<HTMLDivElement>;
  projectCwd: string;
  projectTerminals: ProjectTerminal[];
  projectTerminalFocused: boolean;
  focusProjectTerminal: DockProps["onFocus"];
  onHideProjectTerminal: DockProps["onHide"];
  onProjectTerminalSide: DockProps["onSideChange"];
  paintDockSize: DockProps["onSizePaint"];
  commitDockSize: DockProps["onSizeCommit"];
  onNewTerminal: DockProps["onAddTerminal"];
  remoteTerminalAvailable?: boolean;
  onNewTerminalWithProfile: DockProps["onAddTerminalWithProfile"];
  onSplitProjectTerminal: DockProps["onSplitTerminal"];
  openSettings: (section: SettingsSectionId) => void;
  onSelectProjectTerminal: DockProps["onSelectTerminal"];
  onCloseProjectTerminal: DockProps["onCloseTerminal"];
  onCloseProjectTerminals: DockProps["onCloseTerminals"];
  onReorderProjectTerminals: DockProps["onReorderTerminals"];
  onTerminalMetaChange: DockProps["onTerminalMetaChange"];

  // Tab / pane tree
  tabs: WorkspaceTab[];
  activeTabId: string;
  onOpenIntegration: (target: ChatIntegrationTarget, cwd?: string) => void;
  onOpenSubagent: (request: OpenSubagentTabRequest) => void;
  onSwitchSubagentTab: (fileId: string, next: SubagentTabTarget) => void;
  windowTransferPending: boolean;
  movingWindows: Set<string>;
  inboxViewOpen: boolean;
  dirtyFiles: PaneTreeProps["dirtyFileIds"];
  fileErrorCounts: PaneTreeProps["fileErrorCounts"];
  /** Hibernation eligibility: a hidden tab with busy or unseen-finished sessions stays mounted. */
  busySessionIds: ReadonlySet<string>;
  unseenFinishedIds: ReadonlySet<string>;
  /** The active session, for the add-to-chat target. */
  activeSessionId: string | undefined;
  composerFocused: boolean;
  composerFocusToken: PaneTreeProps["composerFocusToken"];
  onSelectFileSurface: PaneTreeProps["onSelectFile"];
  onCloseFile: PaneTreeProps["onCloseFile"];
  onCloseOtherFiles: PaneTreeProps["onCloseOtherFiles"];
  onOpenFileInNewWindow: PaneTreeProps["onOpenInNewWindow"];
  onPinFile: PaneTreeProps["onPinFile"];
  onReorderFiles: PaneTreeProps["onReorderFiles"];
  onFileDirtyChange: PaneTreeProps["onFileDirtyChange"];
  onFileErrorCountChange: PaneTreeProps["onFileErrorCountChange"];
  transcriptPool: PaneTreeProps["transcriptPool"];
  onRatio: (tabId: string, splitId: string, index: number, ratio: number) => void;
  editorNavigation: PaneTreeProps["editorNavigation"];
  onUpdatePlan: PaneTreeProps["onUpdatePlan"];
  onMovePane: PaneTreeProps["onMovePane"];
  onMoveFileBetweenPanes: PaneTreeProps["onMoveFile"];
  onDetachPane: PaneTreeProps["onDetachPane"];
  onPopOutPane: PaneTreeProps["onPopOutPane"];
  maximizedPane: { tabId: string; paneId: string } | null;
  onToggleMaximizePane: PaneTreeProps["onToggleMaximizePane"];
  sessionPaneProps: WorkspaceSessionPaneProps;

  // Linked work-item panels
  linkedWorkItemPanels: ReadonlyMap<string, LinkedWorkItemPanelState>;
  repairSessions: LinkedPanelProps["repairSessions"];
  onRepairChecks: LinkedPanelProps["onRepairChecks"];
  closeLinkedWorkItemPanel: (sessionId: string) => void;
  onOpenInboxSession: (sessionId: string) => unknown;
  visibleRecents: LinkedPanelProps["recents"];
  searchViewOpen: boolean;
  settingsOpen: boolean;
  notesViewOpen: boolean;
  serversViewOpen?: boolean;
  automationsViewOpen: boolean;
  activeLinkedWorkItemPanel: LinkedWorkItemPanelState | null;
}

/** Runs on every session update, across every open session: rescan a transcript
 * only when its block array changed. */
const liveBlocksByArray = new WeakMap<Block[], boolean>();
function hasLiveBlock(blocks: Block[]): boolean {
  let live = liveBlocksByArray.get(blocks);
  if (live === undefined) {
    live = blocks.some((block) => block.streaming || block.tool?.status === "in_progress");
    liveBlocksByArray.set(blocks, live);
  }
  return live;
}

function WorkspaceMainAreaComponent({
  voiceWorkspaceOutlet,
  dockGridRef,
  projectCwd,
  projectTerminals,
  projectTerminalFocused,
  focusProjectTerminal,
  onHideProjectTerminal,
  onProjectTerminalSide,
  paintDockSize,
  commitDockSize,
  onNewTerminal,
  remoteTerminalAvailable,
  onNewTerminalWithProfile,
  onSplitProjectTerminal,
  openSettings,
  onSelectProjectTerminal,
  onCloseProjectTerminal,
  onCloseProjectTerminals,
  onReorderProjectTerminals,
  onTerminalMetaChange,
  tabs,
  activeTabId,
  onOpenIntegration,
  onOpenSubagent,
  onSwitchSubagentTab,
  windowTransferPending,
  movingWindows,
  inboxViewOpen,
  dirtyFiles,
  fileErrorCounts,
  busySessionIds,
  unseenFinishedIds,
  activeSessionId,
  composerFocused,
  composerFocusToken,
  onSelectFileSurface,
  onCloseFile,
  onCloseOtherFiles,
  onOpenFileInNewWindow,
  onPinFile,
  onReorderFiles,
  onFileDirtyChange,
  onFileErrorCountChange,
  transcriptPool,
  onRatio,
  editorNavigation,
  onUpdatePlan,
  onMovePane,
  onMoveFileBetweenPanes,
  onDetachPane,
  onPopOutPane,
  maximizedPane,
  onToggleMaximizePane,
  sessionPaneProps,
  linkedWorkItemPanels,
  repairSessions,
  onRepairChecks,
  closeLinkedWorkItemPanel,
  onOpenInboxSession,
  visibleRecents,
  searchViewOpen,
  settingsOpen,
  notesViewOpen,
  serversViewOpen = false,
  automationsViewOpen,
  activeLinkedWorkItemPanel,
}: WorkspaceMainAreaProps) {
  const toolsLock = useLockSnapshot();
  const toolsSessions = useShellSessionsSelector(
    (sessions) => toolsSessionsFor(sessions, toolsLock),
    sameEntries,
  );
  const activeToolsConversation =
    toolsSessions.find((session) => session.composerSessionId === activeSessionId) ?? null;
  // Read from the shell store, not a prop: the main area re-renders only when the
  // protected or known sessions change, not on every status change elsewhere.
  const protection = useShellSessionsSelector(
    transcriptProtection,
    (a, b) => sameIds(a.protectedIds, b.protectedIds) && sameIds(a.knownIds, b.knownIds),
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Syncs the imperative transcript pool's protected session ids with the current workspace tabs.
  useLayoutEffect(() => {
    transcriptPool?.setProtectedIds(protection.protectedIds, protection.knownIds);
  }, [transcriptPool, protection]);
  // One identity for every dock, so a memoized dock is not re-rendered for it.
  const selectDefaultTerminalProfile = useStableCallback(() => openSettings("terminal"));
  // Hidden, idle tabs release their pane tree; the tab entry itself is untouched.
  const isHibernated = useTabHibernation({
    tabs,
    activeTabId,
    busySessionIds,
    unseenFinishedIds,
    dirtyFileIds: dirtyFiles,
    movingTabIds: movingWindows,
  });
  const t = useT();
  const crewsOpen = useCrewsPageOpen();
  const routeOpen =
    crewsOpen ||
    inboxViewOpen ||
    searchViewOpen ||
    settingsOpen ||
    notesViewOpen ||
    serversViewOpen ||
    automationsViewOpen;
  const integrationEditorVisible = tabs
    .find((tab) => tab.id === activeTabId)
    ?.editorPanes.some((pane) =>
      pane.files.some((file) => file.id === pane.activeFileId && file.integration),
    );
  const subagentOpenActions = useMemo(
    () => ({
      openTab: onOpenSubagent,
      switchTab: onSwitchSubagentTab,
    }),
    [onOpenSubagent, onSwitchSubagentTab],
  );
  return (
    <main className="relative flex min-h-0 min-w-0 flex-1">
      {/* The session workspace's one h1; a routed screen brings its own (NavigationBoundary). */}
      {routeOpen ? null : (
        <Heading as="h1" size="heading" className="sr-only">
          {t("Sessions")}
        </Heading>
      )}
      <ToolsWorkspace
        outlet={voiceWorkspaceOutlet?.kind === "tools" ? voiceWorkspaceOutlet.element : undefined}
        outletOverlayParent={voiceWorkspaceOutlet?.overlay}
        outletPanelId={
          voiceWorkspaceOutlet?.kind === "tools" ? voiceWorkspaceOutlet.panelId : undefined
        }
        followEligible={!routeOpen}
        activeConversation={activeToolsConversation}
        accessibleSessions={toolsSessions}
      >
        <div className="@container/main-row relative flex min-h-0 min-w-0 flex-1">
          <div ref={dockGridRef} className="grid h-full min-h-0 min-w-0 flex-1">
            {projectTerminals.map((dock) => {
              const show = dock.open && sameProjectPath(dock.projectPath, projectCwd);
              const local = canOpenTerminalIn(dock.projectPath);
              return (
                <div
                  key={dock.projectPath}
                  className={show ? "h-full min-h-0 min-w-0 w-full overflow-hidden" : "hidden"}
                  style={show ? { gridArea: "dock" } : undefined}
                  aria-hidden={!show}
                >
                  <ProjectTerminalDock
                    dock={dock}
                    visible={show}
                    focused={show && projectTerminalFocused}
                    onFocus={focusProjectTerminal}
                    onHide={onHideProjectTerminal}
                    onSideChange={onProjectTerminalSide}
                    onSizePaint={paintDockSize}
                    onSizeCommit={commitDockSize}
                    onAddTerminal={local || remoteTerminalAvailable ? onNewTerminal : undefined}
                    onAddTerminalWithProfile={local ? onNewTerminalWithProfile : undefined}
                    onSplitTerminal={
                      local || remoteTerminalAvailable ? onSplitProjectTerminal : undefined
                    }
                    onSelectDefaultProfile={local ? selectDefaultTerminalProfile : undefined}
                    onSelectTerminal={onSelectProjectTerminal}
                    onCloseTerminal={onCloseProjectTerminal}
                    onCloseTerminals={onCloseProjectTerminals}
                    onReorderTerminals={onReorderProjectTerminals}
                    onTerminalMetaChange={onTerminalMetaChange}
                  />
                </div>
              );
            })}
            <div className="relative flex min-h-0 min-w-0 flex-col [grid-area:main]">
              <ChatIntegrationOpenContext.Provider value={routeOpen ? null : onOpenIntegration}>
                <SubagentOpenContext.Provider value={routeOpen ? null : subagentOpenActions}>
                  <div className="relative min-h-0 min-w-0 flex-1">
                    {tabs.map((tab) => {
                      const tabVisible = tab.id === activeTabId && !inboxViewOpen;
                      return (
                        <div
                          key={tab.id}
                          aria-hidden={tab.id !== activeTabId}
                          className={
                            tab.id === activeTabId
                              ? "absolute inset-0 flex h-full min-h-0 flex-col"
                              : "hidden"
                          }
                        >
                          <div
                            inert={windowTransferPending || movingWindows.has(tab.id)}
                            aria-busy={windowTransferPending || movingWindows.has(tab.id)}
                            className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
                          >
                            {isHibernated(tab) ? null : (
                              <WorkspaceTabPane
                                {...sessionPaneProps}
                                tabId={tab.id}
                                workspaceSwitchingSessionId={
                                  tabVisible
                                    ? sessionPaneProps.workspaceSwitchingSessionId
                                    : undefined
                                }
                                previewSessionId={tab.previewSessionId}
                                sessionOutlet={
                                  tabVisible && voiceWorkspaceOutlet?.kind === "session"
                                    ? voiceWorkspaceOutlet
                                    : undefined
                                }
                                visible={tabVisible}
                                layout={tab.layout}
                                maximizedPaneId={
                                  maximizedPane?.tabId === tab.id ? maximizedPane.paneId : null
                                }
                                onToggleMaximizePane={onToggleMaximizePane}
                                editorPanes={tabPanes(tab)}
                                dirtyFileIds={dirtyFiles}
                                fileErrorCounts={fileErrorCounts}
                                focusedId={
                                  tabVisible && !tab.diffFocused && !projectTerminalFocused
                                    ? tab.focusedId
                                    : ""
                                }
                                addToChatSessionId={
                                  tab.id === activeTabId ? activeSessionId : undefined
                                }
                                composerFocused={
                                  tabVisible && composerFocused && !projectTerminalFocused
                                }
                                composerFocusToken={tabVisible ? composerFocusToken : 0}
                                onSelectFile={onSelectFileSurface}
                                onCloseFile={onCloseFile}
                                onCloseOtherFiles={onCloseOtherFiles}
                                onOpenInNewWindow={onOpenFileInNewWindow}
                                onPinFile={onPinFile}
                                onReorderFiles={onReorderFiles}
                                onFileDirtyChange={onFileDirtyChange}
                                onFileErrorCountChange={onFileErrorCountChange}
                                transcriptPool={transcriptPool}
                                onTabRatio={onRatio}
                                editorNavigation={editorNavigation}
                                onUpdatePlan={onUpdatePlan}
                                onMovePane={onMovePane}
                                onMoveFile={onMoveFileBetweenPanes}
                                onDetachPane={onDetachPane}
                                onPopOutPane={onPopOutPane}
                                onTerminalMetaChange={onTerminalMetaChange}
                              />
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </SubagentOpenContext.Provider>
              </ChatIntegrationOpenContext.Provider>
            </div>
          </div>
          {[...linkedWorkItemPanels.values()].map((panel) => (
            <LinkedWorkItemPanel
              repairSessions={repairSessions}
              onRepairChecks={onRepairChecks}
              onOpenSession={(sessionId) => {
                closeLinkedWorkItemPanel(panel.sessionId);
                onOpenInboxSession(sessionId);
              }}
              key={panel.sessionId}
              sessionId={panel.sessionId}
              target={panel.item}
              openTab={panel.tab}
              cwd={panel.cwd}
              recents={visibleRecents}
              visible={
                !searchViewOpen &&
                !settingsOpen &&
                !inboxViewOpen &&
                !notesViewOpen &&
                !serversViewOpen &&
                !automationsViewOpen &&
                !integrationEditorVisible &&
                activeLinkedWorkItemPanel?.sessionId === panel.sessionId
              }
              onClose={() => closeLinkedWorkItemPanel(panel.sessionId)}
            />
          ))}
        </div>
      </ToolsWorkspace>
    </main>
  );
}

const WorkspaceTabPane = memo(function WorkspaceTabPane({
  tabId,
  onTabRatio,
  ...paneProps
}: Omit<PaneTreeProps, "onRatio"> & {
  tabId: string;
  onTabRatio: WorkspaceMainAreaProps["onRatio"];
}) {
  const handleRatio = useCallback(
    (splitId: string, index: number, ratio: number) => onTabRatio(tabId, splitId, index, ratio),
    [onTabRatio, tabId],
  );
  return <PaneTree {...paneProps} onRatio={handleRatio} />;
});

const MemoWorkspaceMainArea = memo(WorkspaceMainAreaComponent);

/** Workspace recreates most handlers per render; stable proxies let the memo hold. */
export function WorkspaceMainArea(props: WorkspaceMainAreaProps) {
  return <MemoWorkspaceMainArea {...useStableHandlers(props)} />;
}

const panesByTab = new WeakMap<WorkspaceTab, EditorPane[]>();

/** Editor and terminal panes of a tab, one array per tab object so a memoized
 * pane tree sees the same value until the tab itself changes. */
function tabPanes(tab: WorkspaceTab): EditorPane[] {
  let panes = panesByTab.get(tab);
  if (!panes) {
    panes = [...tab.editorPanes, ...(tab.terminalPanes ?? [])];
    panesByTab.set(tab, panes);
  }
  return panes;
}

type TranscriptProtection = { protectedIds: string[]; knownIds: string[] };

function transcriptProtection(sessions: readonly Session[]): TranscriptProtection {
  return {
    protectedIds: sessions
      .filter(
        (session) =>
          session.busy ||
          session.continuingElsewhere ||
          session.pendingQuestion ||
          hasPendingApproval(session.blocks) ||
          hasLiveBlock(session.blocks),
      )
      .map((session) => session.id),
    knownIds: sessions.map((session) => session.id),
  };
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function sameEntries<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((entry, index) => entry === b[index]);
}
