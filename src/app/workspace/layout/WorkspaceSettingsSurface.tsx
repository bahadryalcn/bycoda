import { Suspense, memo, useCallback, useMemo, useState } from "react";
import { useStableHandlers } from "../../../shared/hooks/useStableHandlers";
import type { ComponentProps, Dispatch, SetStateAction } from "react";
import { QuickDeleteWorktreeDialog } from "../../../features/source-control/ui/QuickDeleteWorktreeDialog";
import { WorktreesPage } from "../../../features/source-control/ui/WorktreesPage";
import { Modal } from "../../../shared/ui/Modal";
import { useLeaveGuard } from "../../../shared/ui/settings";
import { Button } from "../../../shared/ui/Button";
import { Eye } from "../../../shared/ui/icons";
import { t, useLocale } from "../../../shared/i18n/git";
import type { WorktreeManagementRequest } from "../../../features/source-control/model/worktreeManagement";
import { SettingsView } from "../surfaces/lazySurfaces";
import { NavigationBoundary } from "../../shell/NavigationBoundary";
import { WindowControls } from "../../shell/WindowControls";
import { IS_MAC } from "../../../platform/tauri/platform";
import { RecoveryBoundary } from "../../../shared/ui/RecoveryBoundary";
import {
  SettingsLoadingSurface,
  SettingsPageHeader,
} from "../../../features/settings/ui/SettingsLoadingSurface";

type SettingsProps = ComponentProps<typeof SettingsView>;
type QuickDeleteProps = ComponentProps<typeof QuickDeleteWorktreeDialog>;
let sessionPeek = false;

/**
 * `page` replaces the workspace area with Settings (the owner of that area hides the workspace).
 * `dialog` shows Settings in the shared Modal over the visible work context at one fixed size for
 * every page (never resized by page or content), with an optional maximize/restore.
 */
export type SettingsPresentationMode = "page" | "dialog";

export interface WorkspaceSettingsSurfaceProps {
  /** Defaults to `page` until the workspace keeps its chrome mounted behind the overlay. */
  presentation?: SettingsPresentationMode;
  // Worktree management dialog
  worktreeManagementRequest: QuickDeleteProps["request"] | null;
  worktreeManagementRevision: number;
  setWorktreeManagementRequest: Dispatch<SetStateAction<WorktreeManagementRequest | null>>;
  onRemoveWorktree: QuickDeleteProps["onRemove"];
  // Settings view
  settingsOpen: boolean;
  settingsSection: SettingsProps["section"];
  settingsAnchor: SettingsProps["anchor"];
  notificationProjectPath: SettingsProps["notificationProjectPath"];
  notificationSettingsRequest: SettingsProps["notificationSettingsRequest"];
  visibleRecents: SettingsProps["recents"];
  sidebarCwd: SettingsProps["cwd"];
  sidebarHistory: SettingsProps["sessions"];
  /** The history loader's first-load failure/pending flags for `sidebarCwd`; Archive must not read either as an empty archive. */
  historyFailed?: boolean;
  historyPending?: boolean;
  onRetryHistory?: () => void;
  sessions: SettingsProps["liveSessions"];
  onCheckWorktreeRemoval: SettingsProps["onCheckWorktreeRemoval"];
  onDeleteWorktreeSessions: SettingsProps["onDeleteWorktreeSessions"];
  onCloseSettings: SettingsProps["onClose"];
  onSelectSettingsSection: SettingsProps["onSelectSection"];
  onOpenArchivedSession: SettingsProps["onOpenSession"];
  onOpenBackgroundSession?: SettingsProps["onOpenBackgroundSession"];
  onArchiveHistorySession: SettingsProps["onArchiveSession"];
  onDeleteHistorySession: SettingsProps["onDeleteSession"];
  onRestoreProject: SettingsProps["onRestoreProject"];
  onRemoveProject: (path: string, options: { purgeData: boolean }) => Promise<void>;
  onOpenWhatsNew: SettingsProps["onOpenWhatsNew"];
  collapsedProjectRailMode: SettingsProps["collapsedProjectRailMode"];
  setCollapsedProjectRailMode: SettingsProps["onCollapsedProjectRailModeChange"];
}

function WorkspaceSettingsSurfaceComponent({
  presentation = "page",
  worktreeManagementRequest,
  worktreeManagementRevision,
  setWorktreeManagementRequest,
  onRemoveWorktree,
  settingsOpen,
  settingsSection,
  settingsAnchor,
  notificationProjectPath,
  notificationSettingsRequest,
  visibleRecents,
  sidebarCwd,
  sidebarHistory,
  historyFailed,
  historyPending,
  onRetryHistory,
  sessions,
  onCheckWorktreeRemoval,
  onDeleteWorktreeSessions,
  onCloseSettings,
  onSelectSettingsSection,
  onOpenArchivedSession,
  onOpenBackgroundSession,
  onArchiveHistorySession,
  onDeleteHistorySession,
  onRestoreProject,
  onRemoveProject,
  onOpenWhatsNew,
  collapsedProjectRailMode,
  setCollapsedProjectRailMode,
}: WorkspaceSettingsSurfaceProps) {
  useLocale();
  // Geometry state only: toggling it restyles the open dialog and never remounts Settings, so
  // drafts, selection, search and reveal state survive and closing returns to the same view.
  const [maximized, setMaximized] = useState(false);
  const [peek, setPeek] = useState(() => sessionPeek);
  const peeking = peek && settingsSection === "appearance";
  const togglePeek = useCallback(() => {
    setPeek((value) => (sessionPeek = !value));
  }, []);
  const exitPeek = useCallback(() => {
    sessionPeek = false;
    setPeek(false);
    document.querySelector<HTMLButtonElement>("[data-appearance-peek]")?.focus();
  }, []);
  const toggleMaximize = useCallback(() => setMaximized((value) => !value), []);
  // Every way out of Settings asks first while an editor holds unsaved changes.
  const leave = useLeaveGuard();
  const closeSettings = () => leave.guard(onCloseSettings);
  const windowControls = IS_MAC ? null : <WindowControls />;
  const settingsView = (embedded: boolean) => (
    <SettingsView
      windowControls={windowControls}
      section={settingsSection}
      anchor={settingsAnchor}
      notificationProjectPath={notificationProjectPath}
      notificationSettingsRequest={notificationSettingsRequest}
      recents={visibleRecents}
      cwd={sidebarCwd}
      sessions={sidebarHistory}
      sessionsStatus={sessionsStatus}
      liveSessions={sessions}
      onRemoveWorktree={onRemoveWorktree}
      onCheckWorktreeRemoval={onCheckWorktreeRemoval}
      onDeleteWorktreeSessions={onDeleteWorktreeSessions}
      embedded={embedded}
      maximized={embedded ? maximized : undefined}
      onToggleMaximize={embedded ? toggleMaximize : undefined}
      headerAction={
        embedded && settingsSection === "appearance" ? (
          <Button
            type="button"
            iconOnly
            size="sm"
            variant="ghost"
            label={t("Preview in app")}
            aria-pressed={peeking}
            data-appearance-peek
            onClick={togglePeek}
          >
            <Eye className="icon-sm" aria-hidden />
          </Button>
        ) : undefined
      }
      onClose={closeSettings}
      onSelectSection={onSelectSettingsSection}
      onOpenSession={onOpenArchivedSession}
      onOpenBackgroundSession={onOpenBackgroundSession}
      onArchiveSession={onArchiveHistorySession}
      onDeleteSession={onDeleteHistorySession}
      onRestoreProject={onRestoreProject}
      onDeleteProject={(path) => onRemoveProject(path, { purgeData: true })}
      onOpenWhatsNew={onOpenWhatsNew}
      collapsedProjectRailMode={collapsedProjectRailMode}
      onCollapsedProjectRailModeChange={setCollapsedProjectRailMode}
    />
  );
  // Only claim a status when the loader reported one; otherwise Archive keeps
  // its plain "ready" behaviour.
  const sessionsStatus = useMemo<SettingsProps["sessionsStatus"]>(() => {
    if (historyFailed)
      return { state: "unavailable", ...(onRetryHistory ? { onRetry: onRetryHistory } : {}) };
    if (historyPending) return { state: "loading" };
    if (historyFailed === undefined && historyPending === undefined) return undefined;
    return { state: "ready" };
  }, [historyFailed, historyPending, onRetryHistory]);
  return (
    <>
      {worktreeManagementRequest?.deletePath ? (
        <QuickDeleteWorktreeDialog
          key={worktreeManagementRevision}
          request={worktreeManagementRequest}
          onRemove={onRemoveWorktree}
          onClose={() => setWorktreeManagementRequest(null)}
        />
      ) : worktreeManagementRequest ? (
        <Modal
          key={worktreeManagementRevision}
          title={t("Worktrees")}
          size="lg"
          onClose={() => setWorktreeManagementRequest(null)}
        >
          <WorktreesPage
            cwd={worktreeManagementRequest.cwd}
            recents={visibleRecents}
            liveSessions={sessions}
            onRemove={onRemoveWorktree}
            onCheckRemove={onCheckWorktreeRemoval}
            onDeleteSessions={onDeleteWorktreeSessions}
          />
        </Modal>
      ) : null}
      {settingsOpen && presentation === "dialog" ? (
        <Modal
          padding="none"
          title={t("Settings")}
          minimalHeader
          size="settings"
          maximized={maximized && !peeking}
          scroll="none"
          placement={peeking ? "end" : "center"}
          backdrop={!peeking}
          onEscape={peeking ? exitPeek : undefined}
          onClose={closeSettings}
        >
          <div className="flex min-h-0 min-w-0 flex-1">
            {/* Loading and failure stay inside the dialog; the window chrome is not repeated and the
                known section title stays visible while the view loads. */}
            <RecoveryBoundary onBack={onCloseSettings}>
              <Suspense fallback={<SettingsLoadingSurface section={settingsSection} />}>
                {settingsView(true)}
              </Suspense>
            </RecoveryBoundary>
          </div>
        </Modal>
      ) : settingsOpen ? (
        <NavigationBoundary
          name="Settings"
          onBack={onCloseSettings}
          fallback={
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              <SettingsPageHeader onClose={closeSettings} windowControls={windowControls} />
              <SettingsLoadingSurface section={settingsSection} />
            </div>
          }
        >
          {settingsView(false)}
        </NavigationBoundary>
      ) : null}
      {leave.dialog}
    </>
  );
}

const MemoWorkspaceSettingsSurface = memo(WorkspaceSettingsSurfaceComponent);

/** Workspace recreates most handlers per render; stable proxies let the memo hold. */
export function WorkspaceSettingsSurface(props: WorkspaceSettingsSurfaceProps) {
  return <MemoWorkspaceSettingsSurface {...useStableHandlers(props)} />;
}
