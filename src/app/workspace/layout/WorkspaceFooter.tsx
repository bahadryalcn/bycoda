import { memo, useState } from "react";
import { useStableHandlers } from "../../../shared/hooks/useStableHandlers";
import type { ComponentProps } from "react";
import type { SettingsSectionId } from "../../../features/settings/model/settings";
import { canOpenTerminalIn } from "../../../features/projects/model/recents";
import { ProjectTerminalDock } from "../../../features/terminal/ui/ProjectTerminalDock";
import { ApprovalToasts } from "../../../features/sessions/ui/ApprovalToasts";
import { SessionProjectIcon } from "../../../features/projects/ui/useSessionProjectAppearance";
import { LocalHostVersionPrompt } from "../../../features/connections/public/LocalHostDownNotice";
import { runUpdateFlow } from "../../model/updater";
import { useMachineUpdates } from "../../model/useMachineUpdates";
import { HiddenDictationIndicator } from "../../../features/voice/ui/HiddenDictationIndicator";
import { TerminalControls, UsageFooter } from "../../shell/UsageFooter";
import { WorkspaceControls } from "../../shell/WorkspaceControls";
import {
  useTitleBarControlsSlot,
  useTitleBarNotificationsSlot,
  useTitleBarOverflowSlot,
} from "../../shell/TitleBarActionsSlot";
import { useSidebarUsageHost } from "../../shell/SidebarUsageSlot";
import { Portal } from "../../../shared/ui/Portal";
import { useT } from "../../../shared/i18n";
import { requestBackgroundTarget } from "../input/backgroundTargets";
import type { SettingsAnchor } from "../../../features/settings/ui/SettingsView";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Badge } from "../../../shared/ui/Badge";
import { FlaskConical } from "../../../shared/ui/icons";

type UsageFooterProps = ComponentProps<typeof UsageFooter>;
type UsageFooterTools = NonNullable<UsageFooterProps["tools"]>;
type ApprovalProps = ComponentProps<typeof ApprovalToasts>;

export interface WorkspaceFooterProps {
  // Surface state that hides the usage footer and drives the controls
  searchViewOpen: boolean;
  inboxViewOpen: boolean;
  notesViewOpen: boolean;
  serversViewOpen?: boolean;
  automationsViewOpen: boolean;
  settingsOpen: boolean;
  settingsSection: SettingsSectionId;
  openSettings: (section?: SettingsSectionId, anchor?: SettingsAnchor) => void;
  // Usage and project terminal
  projectCwd: string;
  usageProviders: UsageFooterProps["providers"];
  usageSession: UsageFooterProps["session"];
  onSelectProviderAccount: UsageFooterProps["onSelectAccount"];
  runningTerminals: UsageFooterProps["terminals"];
  runningTerminalOpen: UsageFooterProps["terminalOpen"];
  onToggleRunningTerminal: UsageFooterProps["onToggleTerminal"];
  onNewTerminal: UsageFooterProps["onNewTerminal"];
  remoteTerminalAvailable?: boolean;
  onShowProjectTerminal: UsageFooterProps["onShowTerminal"];
  currentProjectDock: ComponentProps<typeof ProjectTerminalDock>["dock"] | undefined;
  dockVisible: boolean;
  conversationTools: Omit<UsageFooterTools, "onOpenFile"> | null | undefined;
  onOpenFile: UsageFooterTools["onOpenFile"];
  // Approval toasts
  notificationTriggerTarget: HTMLSpanElement | null;
  pendingNotifications: ApprovalProps["notices"];
  hiddenApprovalToasts: ApprovalProps["popupNotices"];
  onOpenApprovalSession: (sessionId: string) => void | Promise<boolean>;
  onApproval: ApprovalProps["onApproval"];
}

function WorkspaceFooterComponent({
  searchViewOpen,
  inboxViewOpen,
  notesViewOpen,
  serversViewOpen = false,
  automationsViewOpen,
  settingsOpen,
  settingsSection,
  openSettings,
  projectCwd,
  usageProviders,
  usageSession,
  onSelectProviderAccount,
  runningTerminals,
  runningTerminalOpen,
  onToggleRunningTerminal,
  onNewTerminal,
  remoteTerminalAvailable,
  onShowProjectTerminal,
  currentProjectDock,
  dockVisible,
  conversationTools,
  onOpenFile,
  notificationTriggerTarget,
  pendingNotifications,
  hiddenApprovalToasts,
  onOpenApprovalSession,
  onApproval,
}: WorkspaceFooterProps) {
  // Subscribes to locale changes so the memoized footer re-renders with the new strings.
  const t = useT();
  useMachineUpdates();
  // With a title bar that spans the window, the controls live at its trailing edge and usage
  // beside the navigation, so the band below is on screen only for a prompt or a reminder.
  const controlsSlot = useTitleBarControlsSlot();
  const overflowSlot = useTitleBarOverflowSlot();
  const notificationsSlot = useTitleBarNotificationsSlot();
  const usageHost = useSidebarUsageHost();
  const [bellFallback, setBellFallback] = useState<HTMLSpanElement | null>(null);
  const bellTarget = notificationsSlot ?? notificationTriggerTarget ?? bellFallback ?? controlsSlot;
  // These views show no conversation: usage and the terminal controls leave with it.
  const overlayView =
    searchViewOpen ||
    inboxViewOpen ||
    notesViewOpen ||
    serversViewOpen ||
    automationsViewOpen ||
    settingsOpen;
  const terminalAvailable =
    Boolean(currentProjectDock) || remoteTerminalAvailable || canOpenTerminalIn(projectCwd);
  const usageProps = {
    providers: usageProviders,
    session: usageSession,
    onSelectAccount: onSelectProviderAccount,
    onManageAccounts: () => openSettings("providers", "provider-accounts"),
  } satisfies Partial<UsageFooterProps>;
  const terminalProps = {
    terminals: runningTerminals,
    terminalOpen: runningTerminalOpen,
    onToggleTerminal: onToggleRunningTerminal,
    onNewTerminal:
      remoteTerminalAvailable || canOpenTerminalIn(projectCwd) ? onNewTerminal : undefined,
    onShowTerminal: terminalAvailable ? onShowProjectTerminal : undefined,
    terminalUnavailableReason: terminalAvailable
      ? undefined
      : t(
          "The terminal panel is available for local folders. Open this project on its machine to use it.",
        ),
    projectTerminalActive: !!currentProjectDock && currentProjectDock.pane.files.length > 0,
    projectTerminalVisible: dockVisible,
    tools: conversationTools ? { ...conversationTools, onOpenFile } : undefined,
  } satisfies ComponentProps<typeof TerminalControls>;
  const canRefresh =
    inboxViewOpen ||
    (settingsOpen
      ? settingsSection === "providers" || settingsSection === "usage"
      : !searchViewOpen && !notesViewOpen && !serversViewOpen && !automationsViewOpen);
  const controls = <WorkspaceControls canRefresh={canRefresh} />;
  const titleBarControls = (
    <WorkspaceControls canRefresh={canRefresh} mergeTitleBarOverflow menuSide="bottom" />
  );
  const prompts = (
    <>
      <LocalHostVersionPrompt onUpdateApp={updateApp} />
      <HiddenDictationIndicator onOpenSession={onOpenApprovalSession} />
    </>
  );
  const devBadge = import.meta.env.DEV ? (
    <Badge
      data-dev-mode-indicator=""
      size="sm"
      tone="info"
      appearance="subtle"
      role="img"
      aria-label={t("Development build")}
    >
      <FlaskConical className="icon-sm" strokeWidth={1.5} aria-hidden />
    </Badge>
  ) : null;
  return (
    <>
      <div
        data-workspace-footer
        {...surfaceAttributes(
          { frame: "pane", edge: "top" },
          `@container/footer flex h-8 min-w-0 shrink-0 items-center gap-1 px-1.5${
            controlsSlot ? " justify-end empty:hidden" : ""
          }`,
        )}
      >
        <ApprovalToasts
          // Notifications live in the top-right title bar when present; otherwise fall back to an
          // explicit target or the workspace footer slot.
          triggerTarget={bellTarget}
          notices={pendingNotifications}
          popupNotices={hiddenApprovalToasts}
          onFocusSession={onOpenApprovalSession}
          onOpenHistorySession={onOpenApprovalSession}
          onOpenBackground={requestBackgroundTarget}
          onOpenSettings={() => openSettings("notifications", "notifications")}
          onApproval={onApproval}
          projectIcon={SessionProjectIcon}
        />
        {controlsSlot ? (
          prompts
        ) : (
          <>
            {overlayView ? null : <UsageFooter embedded {...usageProps} {...terminalProps} />}
            {controls}
            <div className="flex shrink-0 items-center gap-1">
              {prompts}
              {devBadge}
            </div>
          </>
        )}
      </div>
      {controlsSlot ? (
        <Portal target={controlsSlot}>
          {notificationsSlot || notificationTriggerTarget ? null : (
            <span ref={setBellFallback} className="inline-flex empty:hidden" />
          )}
          {usageHost || settingsOpen ? null : <UsageFooter embedded single {...usageProps} />}
          {overlayView ? null : <TerminalControls {...terminalProps} />}
          {overflowSlot ? null : (
            <>
              {titleBarControls}
              {devBadge}
            </>
          )}
        </Portal>
      ) : null}
      {controlsSlot && overflowSlot ? (
        <Portal target={overflowSlot}>
          {titleBarControls}
          {devBadge}
        </Portal>
      ) : null}
      {controlsSlot && usageHost && !settingsOpen ? (
        <Portal target={usageHost.element}>
          <UsageFooter embedded rail={usageHost.single} {...usageProps} />
        </Portal>
      ) : null}
    </>
  );
}

/** The same owner-visible flow as "Check for Updates": it reports when no update exists. */
const updateApp = async () => {
  await runUpdateFlow(true);
};

const MemoWorkspaceFooter = memo(WorkspaceFooterComponent);

/** Workspace recreates most handlers per render; stable proxies let the memo hold. */
export function WorkspaceFooter(props: WorkspaceFooterProps) {
  return <MemoWorkspaceFooter {...useStableHandlers(props)} />;
}
