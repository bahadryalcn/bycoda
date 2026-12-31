import { PermissionsSettings } from "../../permissions";
import { ScrollArea } from "../../../shared/ui/ScrollArea";
import { Text } from "../../../shared/ui/Text";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import type { BackgroundSessionTarget } from "../../tasks";
import { Button } from "../../../shared/ui/Button";
import { shouldHandleGlobalEscape } from "../../../shared/ui/overlay";
import { Heading } from "../../../shared/ui/Heading";
import { SettingsPageHeader } from "./SettingsLoadingSurface";
import { Tab, TabList, TabPanel, Tabs } from "../../../shared/ui/Tabs";
import { useConfirm } from "../../../shared/ui/ConfirmDialog";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { t, useLocale } from "../../../shared/i18n";
import { observeResize } from "../../../shared/lib/observeResize";
import { ConnectionsSettings } from "../../connections/public/ConnectionsSettings";
import { Maximize2, Minimize2, RotateCcw } from "../../../shared/ui/icons";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import "./BycodaSettings.css";
import { AccountScreen } from "../../account";
import { SignedInAccountNotifications } from "../../account/ui/AccountNotifications";
import { SettingsAccountRow, accountRowId, navigationGroups } from "./SettingsAccountRow";
import { SecretsSettings } from "../../secrets";
import { McpSettings } from "./McpSettings";
import { GroupLockSettings } from "../../group-lock/ui/GroupLockSettings";
import { SETTINGS_SECTION_ICONS } from "../../../app/shell/SettingsRail";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { type RecentProject } from "../../projects";
import type { SessionSummary, Session } from "../../sessions";
import {
  AUTOMATIC_SAVE_SECTIONS,
  settingsSectionsByGroup,
  settingsSectionDescription,
  settingsSectionLabel,
  settingsSectionForAnchor,
  settingsAnchorForSection,
  settingsRevealAnchor,
  type CollapsedProjectRailMode,
  type SettingsSectionId,
} from "../model/settings";
import { SkillsPage } from "../../skills/ui/SkillsPage";
import { WorktreesPage } from "../../source-control/public/WorktreesPage";
import { removeWorktree, type RemoveWorktree } from "../../source-control/public/worktrees";
import {
  settingDomId,
  RevealedSetting,
  PageAutomaticSaveHint,
  SettingsPageResetRegistry,
  type SettingsPageResetRegistration,
  Group,
  Row,
  Toggle,
  Select,
  useLeaveGuard,
} from "../../../shared/ui/settings";
import { SettingsSearch } from "./SettingsSearch";
import { settingsRevealControl } from "./settingsReveal";
import { GeneralPage, HelpSettings } from "./GeneralSettings";
import { SessionFolderRow } from "./SessionFolderSettings";
import { NewProjectFolderRow } from "./NewProjectFolderSettings";
import { ExternalMcpAccess } from "./ExternalMcpAccess";
import { LegalDocuments } from "./PoliciesSettings";
import { NotificationAlerts } from "./NotificationsSettings";
import { ProjectNotificationSettings } from "../../notifications/ui/ProjectNotificationSettings";
import { WorkspacePage } from "./WorkspaceSettings";
import { WorkspaceEditorSettings } from "./WorkspaceEditorSettings";
import { PrivacyStartupSettings } from "./PrivacyStartupSettings";
import { FileAccessSettings } from "./FileAccessSettings";
import { SourceControlPage } from "./SourceControlSettings";
import { ChatPage } from "./ChatSettings";
import { DictationSettings, VoiceSettings } from "../../voice/public/SettingsPages";
import { IntegrationsPage } from "./integrations/IntegrationsSettings";
import { AppearanceSaveFeedback, useAppearanceSettings } from "./useAppearanceSettings";
import { AppearancePage } from "./AppearanceSettings";
import { KeybindingsPage } from "./ShortcutSettings";
import { TerminalPage } from "./TerminalSettings";
import { ProvidersSection } from "./ProvidersSection";
import { ProviderDecisionModels } from "./ProviderDecisionModels";
import { ArchivePage } from "./ArchiveSettings";
import { ExperimentalPage } from "./ExperimentalSettings";
import { ToolSettingsPage } from "./ToolSettings";
import { DesktopControlSettings } from "../../host-tools";
import { SHOW_EXCLUDED_FILES_DEFAULT } from "../model/appearance";

/**
 * The `data-setting-id` Settings should reveal when it opens: one of the ids in
 * `SETTINGS_INDEX`. Integrations pass their provider id.
 */
export type SettingsAnchor = string;

/** Settings pages mounted in this document; the root carries `data-app-settings-open` while > 0. */
let mountedSettingsViews = 0;

type Props = {
  section: SettingsSectionId;
  /** Stable setting anchor to reveal after navigation. */
  anchor?: SettingsAnchor | null;
  /** Project to focus when opening notification settings from a quick action. */
  notificationProjectPath?: string | null;
  /** Changes for each quick action, including repeated requests for one project. */
  notificationSettingsRequest?: number;
  recents?: RecentProject[];
  cwd: string;
  sessions: SessionSummary[];
  liveSessions?: Session[];
  onRemoveWorktree?: RemoveWorktree;
  onCheckWorktreeRemoval?: RemoveWorktree;
  onDeleteWorktreeSessions?: (sessionIds: readonly string[]) => Promise<boolean>;
  besideRail?: boolean;
  /**
   * Rendered inside an overlay that owns the window chrome: no duplicate titlebar or native
   * window controls, and the overlay owns Escape, the close action and focus return.
   */
  embedded?: boolean;
  /** Current overlay geometry. Presentation changes restyle this tree; they never remount it. */
  maximized?: boolean;
  /** Shows a maximize/restore action in the page header when the host can resize the surface. */
  onToggleMaximize?: () => void;
  headerAction?: React.ReactNode;
  windowControls?: React.ReactNode;
  onClose: () => void;
  /** Lets search jump to a setting that lives on another page. */
  onSelectSection?: (section: SettingsSectionId) => void;
  onOpenSession: (sessionId: string) => void;
  onOpenBackgroundSession?: (target: BackgroundSessionTarget) => void | Promise<void>;
  onArchiveSession: (sessionId: string, archived: boolean) => void;
  onDeleteSession: (sessionId: string) => void;
  /** Whether `sessions` is complete; Archive must not read loading or failed history as empty. */
  sessionsStatus?: ComponentProps<typeof ArchivePage>["sessionsStatus"];
  onRestoreProject?: (path: string) => void | Promise<void>;
  onDeleteProject?: (path: string) => void | Promise<void>;
  onOpenWhatsNew: (version: string) => void;
  collapsedProjectRailMode?: CollapsedProjectRailMode;
  onCollapsedProjectRailModeChange?: (mode: CollapsedProjectRailMode) => void;
};

export function SettingsView({
  section: requestedSection,
  anchor: requestedAnchor = null,
  notificationProjectPath = null,
  notificationSettingsRequest = 0,
  recents,
  cwd,
  sessions,
  liveSessions,
  onRemoveWorktree = removeWorktree,
  onCheckWorktreeRemoval,
  onDeleteWorktreeSessions,
  besideRail = false,
  embedded = false,
  maximized = false,
  onToggleMaximize,
  headerAction,
  windowControls,
  onClose,
  onSelectSection,
  onOpenSession,
  onArchiveSession,
  onDeleteSession,
  sessionsStatus,
  onRestoreProject,
  onDeleteProject,
  onOpenWhatsNew,
  collapsedProjectRailMode,
  onCollapsedProjectRailModeChange,
}: Props) {
  useLocale();
  const section = settingsSectionForAnchor(requestedSection, requestedAnchor) ?? requestedSection;
  const anchor = requestedAnchor ?? settingsAnchorForSection(requestedSection);
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  const panelId = useId();
  const categoryRefs = useRef(new Map<SettingsSectionId, HTMLButtonElement>());
  const panelRef = useRef<HTMLDivElement>(null);
  const categoryGroups = settingsSectionsByGroup();
  const categories = categoryGroups.flatMap((group) => group.sections);
  const [compactNavigation, setCompactNavigation] = useState(false);
  const [horizontalNavigation, setHorizontalNavigation] = useState(false);
  const navigationRef = useRef<HTMLDivElement>(null);
  // A reveal belongs to the section it targets; it is dropped when another section opens.
  const [reveal, setReveal] = useState<{
    id: string | null;
    section: SettingsSectionId;
  }>({
    id: anchor,
    section,
  });
  const [revealRequest, setRevealRequest] = useState(0);
  const [revealInputs, setRevealInputs] = useState({
    anchor,
    request: notificationSettingsRequest,
    section,
  });
  const externalChanged =
    revealInputs.anchor !== anchor || revealInputs.request !== notificationSettingsRequest;
  let currentReveal = reveal;
  // Section changes alone must not reapply an old external anchor.
  if (externalChanged) currentReveal = { id: anchor, section };
  if (revealInputs.section !== section && currentReveal.section !== section) {
    currentReveal = { id: null, section };
  }
  if (externalChanged || revealInputs.section !== section) {
    setRevealInputs({ anchor, request: notificationSettingsRequest, section });
  }
  if (currentReveal !== reveal) setReveal(currentReveal);
  const revealed = settingsRevealAnchor(currentReveal.id);
  const notificationHighlightActive =
    section === "notifications" && revealed === "project-notifications";
  const notificationHighlightKey = `${section}|${revealed}|${revealRequest}|${notificationSettingsRequest}`;
  const [expiredHighlightKey, setExpiredHighlightKey] = useState<string | null>(null);
  if (!notificationHighlightActive && expiredHighlightKey !== null) setExpiredHighlightKey(null);
  const notificationHighlight =
    notificationHighlightActive && expiredHighlightKey !== notificationHighlightKey;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const appearance = useAppearanceSettings(
    collapsedProjectRailMode,
    onCollapsedProjectRailModeChange,
  );
  // Page-level "Restore defaults": only a page that registers a handler (useSettingsPageReset) gets
  // the header action, always behind a confirmation. Appearance registers through the shell.
  const [registeredReset, setRegisteredReset] = useState<SettingsPageResetRegistration | null>(
    null,
  );
  const [toolsResetMessage, setToolsResetMessage] = useState("");
  const pageReset =
    section === "appearance" ? { run: appearance.restoreDefaults } : registeredReset;
  const { confirm: confirmPageReset, dialog: pageResetDialog } = useConfirm();
  const leave = useLeaveGuard();

  // Marks the document while a settings page is mounted, so other features (the floating voice
  // launcher) can hide on a root attribute. That restyles only them; a `:root:has()` rule made
  // the whole document restyle on unrelated insertions. Layout effect: no frame with both shown.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps the document root's data-app-settings-open attribute in step with this page being mounted
  useLayoutEffect(() => {
    const root = document.documentElement;
    mountedSettingsViews++;
    root.toggleAttribute("data-app-settings-open", true);
    return () => {
      mountedSettingsViews--;
      root.toggleAttribute("data-app-settings-open", mountedSettingsViews > 0);
    };
  }, []);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Expires the transient notification-settings highlight after 1800ms.
  useEffect(() => {
    if (!notificationHighlightActive) return;
    const timer = setTimeout(() => setExpiredHighlightKey(notificationHighlightKey), 1800);
    return () => clearTimeout(timer);
  }, [notificationHighlightActive, notificationHighlightKey]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keeps the active category tab scrolled into view when section changes.
  useEffect(() => {
    categoryRefs.current.get(section)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [section]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Move the single search control to the toolbar when the container hides the rail.
  useLayoutEffect(() => {
    const nav = navigationRef.current;
    if (!nav) return;
    const update = () => {
      setCompactNavigation(
        nav.parentElement != null && getComputedStyle(nav.parentElement).display === "none",
      );
      setHorizontalNavigation(getComputedStyle(nav).flexDirection === "row");
    };
    update();
    return observeResize(nav, update);
  }, []);

  // Keep the reveal context alive so controlled advanced panels do not hide
  // the focused result when its visual highlight would otherwise expire.
  // A target that never renders (stale deep link, anchor from another page) must not
  // keep this observer running on every panel mutation, so the lookup gives up after
  // REVEAL_LOOKUP_MS. A pending frame still runs, so a target that is just rendering is not lost.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Observes panel DOM mutations to locate, expand, scroll to, and focus the revealed setting target.
  useEffect(() => {
    if (!revealed || (revealed === "project-notifications" && notificationProjectPath)) return;
    const panel = panelRef.current;
    if (!panel) return;
    const REVEAL_LOOKUP_MS = 3000;
    let frame = 0;
    let waitingRow: HTMLElement | undefined;
    const observer = new MutationObserver(locate);
    const lookupDeadline = setTimeout(() => observer.disconnect(), REVEAL_LOOKUP_MS);
    function locate() {
      const target = document.getElementById(settingDomId(revealed!));
      if (!target || !panel?.contains(target)) return;
      if (target instanceof HTMLDetailsElement && !target.open) target.open = true;
      let parent = target.parentElement;
      while (parent && parent !== panel) {
        if (parent instanceof HTMLDetailsElement && !parent.open) parent.open = true;
        parent = parent.parentElement;
      }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (target.getClientRects().length === 0) return;
        if (waitingRow && document.activeElement !== waitingRow) {
          observer.disconnect();
          return;
        }
        // Search should land on the setting itself, not its optional help trigger.
        const control = settingsRevealControl(target);
        // A cached profile or startup row may render before its Host read enables the control.
        if (!control && (revealed === "mcp-loading" || revealed?.startsWith("browser-"))) {
          if (waitingRow === target) return;
          waitingRow = target;
        } else observer.disconnect();
        target.scrollIntoView?.({ block: "center" });
        if (!control && !target.hasAttribute("tabindex")) target.tabIndex = -1;
        (control ?? target).focus({ preventScroll: true });
      });
    }
    observer.observe(panel, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["hidden", "open", "disabled", "aria-disabled", "inert"],
    });
    locate();
    return () => {
      clearTimeout(lookupDeadline);
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [revealed, revealRequest, section, notificationProjectPath, notificationSettingsRequest]);

  const onReveal = (next: SettingsSectionId, settingId: string | null) => {
    const reveal = () => {
      if (next !== section) onSelectSection?.(next);
      setReveal({ id: settingId, section: next });
      setRevealRequest((request) => request + 1);
      // The page title is the meaningful target; the tabpanel itself is not a keyboard stop.
      if (!settingId)
        requestAnimationFrame(() =>
          panelRef.current?.querySelector<HTMLElement>(".settings-page-title")?.focus(),
        );
    };
    if (next === section) reveal();
    else leave.guard(reveal);
  };

  const selectCategory = (next: SettingsSectionId) => {
    if (next === section) return;
    // Another page unmounts this one's editors, so unsaved changes are settled first.
    leave.guard(() => {
      setReveal({ id: null, section });
      onSelectSection?.(next);
    });
  };

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Subscribes to window Escape key when Settings is mounted standalone rather than inside an overlay.
  useEffect(() => {
    // An embedding overlay already owns Escape, ordering it after inner popups and dialogs.
    if (embedded) return;
    const onKey = (event: KeyboardEvent) => {
      if (!shouldHandleGlobalEscape(event)) return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };
    // Let dialogs and other Settings controls handle Escape first.
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [embedded]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Opens the page-bar search from `/` or Ctrl/Cmd+F so any setting is one keystroke away.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const find = (event.ctrlKey || event.metaKey) && !event.altKey && event.key === "f";
      const slash = event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey;
      if (!find && !slash) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      // `/` is a character wherever text is being typed; Ctrl+F stays the browser's inside the editors.
      if (
        target?.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])")
      )
        return;
      const root = panelRef.current
        ?.closest("[data-app-settings]")
        ?.querySelector(".settings-search");
      if (!root) return;
      const field = root.querySelector<HTMLInputElement>("input");
      const trigger = root.querySelector<HTMLButtonElement>("button:not([hidden])");
      if (!field && !trigger) return;
      event.preventDefault();
      if (trigger) trigger.click();
      else field?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // One header row per page: identity on the left, 28px ghost icon actions on the right.
  const pageBar = (
    <header
      {...surfaceAttributes(
        { variant: "canvas", ...(embedded ? { frame: "pane", edge: "block-end" } : {}) },
        "settings-page-bar bycoda-settings-toolbar",
      )}
    >
      <div className="settings-page-bar-inner">
        <div className="bycoda-settings-category-picker">
          <SearchableSelect
            hideLabel
            label={t("Settings categories")}
            value={section}
            disabled={!onSelectSection}
            options={categories.map((category) => ({
              value: category.id,
              label: category.label,
              keywords: settingsSectionDescription(category.id),
            }))}
            onChange={(value) => onReveal(value as SettingsSectionId, null)}
          />
        </div>
        <Text className="settings-breadcrumb" size="secondary" tone="muted" aria-hidden="true">
          {t("Settings")}　/
        </Text>
        <Heading size="page" truncate className="settings-page-title" tabIndex={-1}>
          {settingsSectionLabel(section)}
        </Heading>
        <div className="bycoda-settings-toolbar-actions">
          {compactNavigation ? <SettingsSearch onReveal={onReveal} /> : null}
          {headerAction}
          {pageReset ? (
            <Button
              variant="ghost"
              size="sm"
              type="button"
              iconOnly
              label={
                section === "appearance"
                  ? t("Reset all appearance settings")
                  : t("Restore defaults")
              }
              onClick={() => {
                void confirmPageReset({
                  title: t("Restore defaults"),
                  message:
                    section === "appearance"
                      ? t(
                          "Reset every Appearance setting to its default? Saved themes and your background image library are kept. Each tab also keeps its own reset buttons.",
                        )
                      : section === "tools"
                        ? toolsResetMessage
                        : t(
                            "Restore this page's settings to their defaults? Other pages are not affected.",
                          ),
                  confirmLabel: t("Restore defaults"),
                  onConfirm: pageReset.run,
                });
              }}
            >
              <RotateCcw aria-hidden className="icon-sm" strokeWidth={1.5} />
            </Button>
          ) : null}
          {onToggleMaximize ? (
            <Button
              variant="ghost"
              size="sm"
              type="button"
              iconOnly
              label={maximized ? t("Restore size") : t("Maximize")}
              onClick={onToggleMaximize}
            >
              {maximized ? (
                <Minimize2 aria-hidden="true" className="icon-sm" strokeWidth={1.5} />
              ) : (
                <Maximize2 aria-hidden="true" className="icon-sm" strokeWidth={1.5} />
              )}
            </Button>
          ) : null}
        </div>
      </div>
    </header>
  );

  return (
    <Text
      role="region"
      aria-label={t("Settings")}
      data-app-settings
      data-settings-embedded={embedded || undefined}
      data-settings-maximized={maximized || undefined}
      as="div"
      size="inherit"
      tone="primary"
      {...surfaceAttributes(
        { variant: "canvas" },
        "bycoda-settings bycoda-settings-workbench flex min-h-0 min-w-0 flex-1 flex-col",
      )}
    >
      {embedded ? null : (
        <SettingsPageHeader
          besideRail={besideRail}
          onClose={onClose}
          windowControls={windowControls}
        />
      )}

      <div className="bycoda-settings-body">
        <Tabs
          value={section}
          onValueChange={(next) => selectCategory(next as SettingsSectionId)}
          orientation={horizontalNavigation ? "horizontal" : "vertical"}
          variant="item"
          size="md"
          panels="shared"
          id={panelId}
        >
          <div
            {...surfaceAttributes(
              { variant: "workspace-panel", frame: "pane", edge: "inline-end" },
              "bycoda-settings-navigation",
            )}
          >
            {!compactNavigation ? <SettingsSearch onReveal={onReveal} rail /> : null}
            <TabList
              ref={navigationRef}
              className="bycoda-settings-categories flex min-h-0 flex-col gap-5 overflow-y-auto overscroll-contain"
              label={t("Settings categories")}
            >
              <div role="presentation" className="flex flex-col gap-5 px-2.5 pb-6">
                <SettingsAccountRow section={section} panelId={panelId} onSelect={selectCategory} />
                {navigationGroups(categoryGroups).map((group) => (
                  <div
                    key={group.id}
                    className="bycoda-settings-category-group"
                    role="presentation"
                  >
                    <Text
                      as="span"
                      size="caption"
                      tone="muted"
                      weight="regular"
                      leading="inherit"
                      className="bycoda-settings-category-label"
                      aria-hidden="true"
                    >
                      {group.label}
                    </Text>
                    <div
                      className="bycoda-settings-category-tabs"
                      role="group"
                      aria-label={group.label}
                    >
                      {group.sections.map((category) => {
                        const Icon = SETTINGS_SECTION_ICONS[category.id];
                        return (
                          <Tab
                            key={category.id}
                            value={category.id}
                            align="start"
                            fullWidth
                            textSize="secondary"
                            tooltip={category.label}
                            tooltipWhen="overflow"
                            ref={(node) => {
                              if (node) categoryRefs.current.set(category.id, node);
                              else categoryRefs.current.delete(category.id);
                            }}
                            type="button"
                            controls={panelId}
                            disabled={!onSelectSection && category.id !== section}
                            data-category-group={category.group}
                            icon={<Icon aria-hidden className="icon-sm" strokeWidth={1.5} />}
                          >
                            <Text size="inherit" tone="inherit" truncate>
                              {category.label}
                            </Text>
                          </Tab>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </TabList>
          </div>

          <TabPanel
            ref={panelRef}
            id={panelId}
            labelledBy={section === "account" ? accountRowId(panelId) : undefined}
            tabIndex={undefined}
            className="bycoda-settings-panel flex min-h-0 min-w-0 flex-1 flex-col"
          >
            {section === "skills" ? (
              <RevealedSetting.Provider value={revealed}>
                {pageBar}
                <div data-settings-section="skills" className="bycoda-settings-workspace">
                  <SkillsPage
                    key={cwd}
                    cwd={cwd}
                    revealRequest={revealRequest}
                    header={<span className="sr-only">{settingsSectionLabel(section)}</span>}
                  />
                </div>
              </RevealedSetting.Provider>
            ) : (
              <RevealedSetting.Provider value={revealed}>
                <PageAutomaticSaveHint.Provider value={AUTOMATIC_SAVE_SECTIONS.includes(section)}>
                  <SettingsPageResetRegistry.Provider value={setRegisteredReset}>
                    <ScrollArea
                      axis="y"
                      gutter="stable"
                      // Providers and Usage share account operation owners across navigation.
                      // Other section DOM/effects end on navigation. Feature model owners retain non-secret
                      // drafts, acknowledged baselines and pending/error ownership by Host/target identity.
                      // Keep permission reads and secret-bearing dialogs out of hidden mounted pages.
                      key={section === "usage" ? "providers" : section}
                      data-settings-scroller
                      ref={lockOverscroll}
                      className="@container/settings min-h-0 flex-1 overflow-y-auto overscroll-none"
                    >
                      {pageBar}
                      <div
                        data-settings-section={section}
                        className="bycoda-settings-content bycoda-settings-form min-w-0 w-full"
                      >
                        {section === "general" ? (
                          <GeneralPage onOpenWhatsNew={onOpenWhatsNew} />
                        ) : null}
                        {section === "computerUse" ? <DesktopControlSettings /> : null}
                        {section === "tools" ? (
                          <ToolSettingsPage
                            onResetMessage={setToolsResetMessage}
                            revealRequest={revealRequest + notificationSettingsRequest}
                          />
                        ) : null}
                        {section === "connections" ? (
                          <div className="settings-topics">
                            <ConnectionsSettings revealRequest={revealRequest} />
                          </div>
                        ) : null}
                        {section === "appearance" ? (
                          <AppearancePage appearance={appearance} revealRequest={revealRequest} />
                        ) : null}
                        {section === "workspace" ? (
                          <WorkspacePage>
                            <Group title={t("Explorer")} layout="full">
                              <Row
                                id="show-excluded-files"
                                label={t("Show excluded files")}
                                modified={
                                  appearance.showExcludedFiles !== SHOW_EXCLUDED_FILES_DEFAULT
                                }
                                onReset={() =>
                                  appearance.onShowExcludedFiles(SHOW_EXCLUDED_FILES_DEFAULT)
                                }
                                feedback={
                                  <AppearanceSaveFeedback settingIds={["show-excluded-files"]} />
                                }
                                description={t(
                                  "Show files and folders Git excludes, such as build output and dependencies, in the explorer.",
                                )}
                              >
                                <Toggle
                                  label={t("Show excluded files")}
                                  on={appearance.showExcludedFiles}
                                  onChange={appearance.onShowExcludedFiles}
                                />
                              </Row>
                            </Group>
                            <Group title={t("Folders")}>
                              <SessionFolderRow />
                              <NewProjectFolderRow />
                            </Group>
                            <WorkspaceEditorSettings />
                          </WorkspacePage>
                        ) : null}
                        {section === "permissions" ? (
                          <PermissionsSettings>
                            <FileAccessSettings />
                          </PermissionsSettings>
                        ) : null}
                        {section === "notifications" ? (
                          <div className="settings-topics">
                            <NotificationAlerts />
                            <SignedInAccountNotifications />
                            <div
                              id={settingDomId("project-notifications")}
                              data-setting-id="project-notifications"
                            >
                              <ProjectNotificationSettings
                                cwd={cwd}
                                recents={recents}
                                notificationProjectPath={notificationProjectPath}
                                notificationSettingsRequest={notificationSettingsRequest}
                                highlighted={notificationHighlight}
                              />
                            </div>
                          </div>
                        ) : null}
                        {section === "chat" ? <ChatPage /> : null}
                        {section === "voice" ? (
                          <VoiceSettings onComputerUse={() => onReveal("computerUse", null)} />
                        ) : null}
                        {section === "dictation" ? <DictationSettings /> : null}
                        {section === "policies" ? (
                          <div className="settings-topics">
                            <HelpSettings />
                            <LegalDocuments />
                          </div>
                        ) : null}
                        {section === "keybindings" ? <KeybindingsPage /> : null}
                        {section === "terminal" ? <TerminalPage /> : null}
                        {section === "mcp" ? (
                          <div className="settings-topics">
                            <McpSettings
                              cwd={cwd}
                              recents={recents}
                              byShootRequest={
                                revealed === "mcp-byshoot" ? notificationSettingsRequest : undefined
                              }
                            />
                            <ExternalMcpAccess cwd={cwd} />
                          </div>
                        ) : null}
                        {section === "providers" || section === "usage" ? (
                          <ProvidersSection activePage={section} cwd={cwd} recents={recents} />
                        ) : null}
                        {section === "decisionModels" ? <ProviderDecisionModels /> : null}
                        {section === "worktrees" ? (
                          <SourceControlPage revealRequest={revealRequest}>
                            <WorktreesPage
                              boundary
                              cwd={cwd}
                              recents={recents}
                              liveSessions={liveSessions}
                              onRemove={onRemoveWorktree}
                              onCheckRemove={onCheckWorktreeRemoval}
                              onDeleteSessions={onDeleteWorktreeSessions}
                            />
                          </SourceControlPage>
                        ) : null}
                        {section === "groupLock" ? (
                          <div className="group-privacy settings-topics">
                            <PrivacyStartupSettings />
                            <GroupLockSettings controls={{ Group, Row, Toggle, Select }} />
                          </div>
                        ) : null}
                        {section === "integrations" ? (
                          <IntegrationsPage revealRequest={revealRequest} />
                        ) : null}
                        {section === "account" ? <AccountScreen /> : null}
                        {section === "secrets" ? <SecretsSettings /> : null}
                        {section === "archive" ? (
                          <ArchivePage
                            cwd={cwd}
                            sessions={sessions}
                            sessionsStatus={sessionsStatus}
                            onOpenSession={onOpenSession}
                            onArchiveSession={onArchiveSession}
                            onDeleteSession={onDeleteSession}
                            onRestoreProject={onRestoreProject}
                            onDeleteProject={onDeleteProject}
                          />
                        ) : null}
                        {section === "experimental" ? <ExperimentalPage /> : null}
                      </div>
                    </ScrollArea>
                  </SettingsPageResetRegistry.Provider>
                </PageAutomaticSaveHint.Provider>
              </RevealedSetting.Provider>
            )}
          </TabPanel>
        </Tabs>
      </div>
      {pageResetDialog}
      {leave.dialog}
    </Text>
  );
}
