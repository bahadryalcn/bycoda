import { QueryClientContext } from "@tanstack/react-query";
import { globalSessionKey } from "../../features/sessions/model/globalRecentSessions";
import { isProjectlessCwd } from "../../features/sessions/model/recentSessions";
import { errorText } from "../../shared/lib/errors";
import { CheckboxMark } from "../../shared/ui/Checkbox";
import { surfaceAttributes } from "../../shared/ui/Surface";
import { Text } from "../../shared/ui/Text";
import { LiveText } from "../../shared/ui/LiveText";
import { EmptyState } from "../../shared/ui/EmptyState";
import { motionAttributes } from "../../shared/ui/Motion";
import { ClampText } from "../../shared/ui/ClampText";
import { useHoverCard } from "../../shared/ui/HoverCard";
import { useCrewManagedIndex } from "../../features/crews/public/managed";
import {
  globalSessionsForActionKeys,
  projectSessionCollection,
  remoteSessionSummary,
  sessionRowDetails,
  sessionsForActionIds,
  workingAgentIdsByProject,
} from "./sidebarSessionCollections";
import { copySessions, isCopyLocked, localProjectCopy } from "./linkedCopySessions";
import {
  holdBackUnknownSettled,
  navigationItemsOf,
  ownedHere,
  ownNavigationIds,
  unionIds,
} from "./linkedProjectList";
import {
  planShelfBatches,
  runShelfBatches,
  shelfDeleteRequest,
  type ShelfOutcome,
} from "./settledShelfActions";
import { confirmInApp } from "../../shared/model/appConfirm";
import {
  sessionOwnerKey,
  type SessionNavigationItem,
} from "../../features/sessions/model/sessionNavigation";
import { useLocalCopySessions } from "./useLocalCopySessions";
import { createCopyCardProps } from "./copyCardProps";
import { useProjectLinks } from "../../features/projects/hooks/useProjectLinks";
import {
  projectlessMachineSession,
  remoteSessionProjectAtKey,
} from "../../features/connections/model/sessionMachineTarget";
import { isListedConversation } from "../../shared/model/host-contracts/delegation";
import { snapshotSessionList } from "../../features/sessions/ui/sessionListDropZones";
import { NewSessionProjectDialog } from "../../features/projects/ui/NewSessionProjectDialog";
import { OrganizeWithAiDialog } from "../../features/sessions/ui/OrganizeWithAiDialog";
import type { OrganizeWorkspaceRequest } from "../../features/sessions/model/organizeWorkspacePrompt";
import { useSessionProjectAppearance } from "../../features/projects/ui/useSessionProjectAppearance";
import { sessionProviderHistory } from "../../features/sessions/model/sessionProviderHistory";
import { AssistantManagedBadge } from "../../features/sessions/ui/AssistantManagedBadge";
import { BackgroundSessionMark } from "../../features/sessions/ui/BackgroundSessionMark";
import { StartedSessionMark } from "../../features/sessions/ui/StartedByMarks";
import { CountBadge } from "../../shared/ui/CountBadge";
import { StatusDot } from "../../shared/ui/StatusDot";
import { localReferenceForSession } from "../../features/sessions/model/localSessionNavigation";
import { localSessionLinkFields } from "../../features/sessions/model/localSessionReference";
import { Alert } from "../../shared/ui/Alert";
import { InlineError } from "../../shared/ui/InlineError";
import { TextField } from "../../shared/ui/TextField";
import { Modal } from "../../shared/ui/Modal";
import { Button } from "../../shared/ui/Button";
import { SplitButton } from "../../shared/ui/SplitButton";
import { DescriptionItem, DescriptionList } from "../../shared/ui/DescriptionList";
import { WorkspaceTabList } from "./WorkspaceTabList";
import { Divider } from "../../shared/ui/Divider";
import styles from "./Sidebar.module.css";
import { WorkspaceToolbar } from "../../features/sessions/ui/WorkspaceToolbar";
import {
  SourceControl,
  ProjectSearch,
  SearchableProjectPicker,
  InboxNotificationMenu,
  preloadSidebarSurfaces,
} from "./sidebarSurfaces";
import { RelativeSessionTime } from "./RelativeSessionTime";
import { SessionDetailTimes } from "./SessionDetailTimes";
import {
  SessionProviderMarks,
  SessionProviderTimeline,
} from "../../features/sessions/ui/SessionProviderMarks";
import { useMinuteNow } from "../../shared/hooks/useMinuteNow";
import { useToday } from "../../shared/ui/useToday";
import { SIDE_BY_SIDE_LIMIT } from "../../features/workspace/model/workspaceTabGroups";
import { SearchInput, SearchInputGroup } from "../../shared/ui/SearchInput";
import type { ExpandingSearchHandle } from "../../shared/ui/ExpandingSearch";
import { SidebarSessionSearch } from "./SidebarSessionSearch";
import { MatchText } from "../../shared/ui/MatchText";
import { fuzzyMatch } from "../../shared/lib/fuzzy";
import { themePalette } from "../../shared/theme/palette";
// oxlint-disable-next-line no-restricted-imports -- layoutScroll container coordinates Motion layout projection for session rows.
import { motion as layoutMotion } from "motion/react";
import { t, useFormat, useLocale, useT } from "../../shared/i18n";
import { formatGitLabel } from "./sessionGitLabel";
import { PRODUCT_IDENTITY } from "../../shared/lib/productIdentity";
import { prefetchGithubWorkItem } from "../../features/inbox/model/githubTasks";
import {
  PrSessionBadge,
  cachedPullRequestLinks,
  prSessionBadgeLabel,
  sessionBadgeItem,
  setPullRequestWatch,
  useProjectPullRequestSummaries,
} from "../../features/pull-requests/public/sessionBadge";
import { pullRequestErrorMessage } from "../../features/pull-requests/public/snapshot";
import { PullRequestOpenContext } from "../../features/source-control/ui/PullRequestOpenContext";
import {
  SourceControlPullRequestSessions,
  type RepairChecks,
} from "./SourceControlPullRequestSessions";
import { sessionForPullRequest } from "../workspace/bridges/useLinkedWorkItemPanels";
import { parseGithubWorkItemUrl } from "../../shared/lib/githubWorkItem";
import { confirmSessionDelete } from "../../features/sessions/model/confirmSessionDelete";
import { SessionDeletionNotice } from "../../features/sessions/ui/SessionDeletionNotice";
import { SessionShortActivityDate } from "../../features/sessions/ui/SessionShortActivityDate";
import {
  type WorktreeFocus,
  useWorktreeFocus,
} from "../../features/source-control/model/worktreeFocus";
import { SidebarWorkspaceSwitcher } from "./SidebarWorkspaceSwitcher";
import { SidebarRemoteWorkspaceStatus } from "./SidebarRemoteWorkspaceTitle";
import { OrchestrationSidebarAgents } from "../../features/orchestration/ui/OrchestrationSidebarAgents";
import { CrewSidebar } from "../../features/crews/ui/CrewSessions";
import { useUnsentComposerDraft } from "../../features/sessions/hooks/useUnsentComposerDraft";
import { useSessionRankSignals } from "../../features/sessions/hooks/useSessionRankSignals";
import { useSessionListStatus } from "../../features/sessions/hooks/useSessionListStatus";
import { useSettledShelf } from "../../features/sessions/hooks/useSettledShelf";
import { useRemoteSessionLifecycleLists } from "../../features/sessions/hooks/useSessionLifecycle";
import { isSettledSession } from "../../features/sessions/model/sessionLifecycle";
import {
  sessionLifecycleClient,
  setSessionLifecycle,
} from "../../features/sessions/model/sessionLifecycleClient";
import type { BackgroundSessionTarget } from "../../features/tasks/model/backgroundSession";
import { openExternal } from "../../platform/tauri/openExternal";
import {
  Archive,
  ArrowUp,
  BellOff,
  Bot,
  Chatting,
  CheckCheck,
  CheckList,
  CircleDot,
  Clock,
  Copy,
  Eye,
  FileScript,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderTree,
  GitBranch,
  Link2,
  Download,
  MessageMultiple,
  NewSession,
  PanelLeft,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Search,
  Share,
  SlidersHorizontal,
  Sparkles,
  SplitSquare,
  Laptop,
  Server,
  StandaloneChat,
  Trash2,
  Undo2,
  Ungroup,
  X,
  Zap,
} from "../../shared/ui/icons";
import {
  createContext,
  memo,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useDeferredValue,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type Ref,
} from "react";
import {
  loadSessionSidebarWidth,
  saveSessionSidebarWidth,
  SESSION_SIDEBAR_WIDTH_DEFAULT,
  SESSION_SIDEBAR_WIDTH_MAX,
  SESSION_SIDEBAR_WIDTH_MIN,
  type SidebarTabId,
} from "../../features/settings/model/appearance";
import { type GitFileDiffKind, type GitHistoryCommit } from "../../platform/tauri/fs";
import { MOD } from "../../platform/tauri/platform";
import { copyText } from "../../platform/tauri/clipboard";
import { forgetRemoteQueue } from "../../features/connections/model/useRemoteQueue";
import { useHostSessionBindingReader } from "../../features/connections/public/useHostSessionBinding";
import { RemoteDataStatus } from "../../features/connections/ui/RemoteDataStatus";
import { RemoteLoadError } from "../../features/connections/ui/RemoteLoadError";
import { useRemoteConnectionFeedback } from "../../features/connections/ui/RemoteConnectionFeedback";
import { useRemoteConnection } from "../../features/connections/model/useRemoteConnection";
import { useRemoteLoadFailure } from "../../features/connections/public/remoteHealth";
import { useMachineFocus } from "../../features/connections/hooks/useMachineFocus";
import {
  classifyRemoteError,
  isConnectionFailure,
} from "../../features/connections/model/remoteFailure";
import {
  type SessionListDensity,
  useSessionListDisplay,
} from "../../features/sessions/model/sessionListDisplay";
import {
  applySessionOrder,
  loadSessionOrder,
  moveIdsInOrder,
  type SessionOrder,
  type SessionOrderList,
} from "../../features/sessions/model/sessionOrder";
import { toast } from "../../shared/ui/ToastRegion";
import { reportFailure } from "../../shared/ui/reportFailure";
import { LOADING_DELAY_MS } from "../../shared/hooks/useDelayedVisible";
import "./sessionList.css";
import type { OpenFileFn } from "../../features/search/model/search";
import { sessionDisplayTitle } from "../../features/sessions/model/session";
import { nextUnseenFinishedSessions } from "../../features/sessions/model/sessionDone";
import { orchestrationTaskLabelCode } from "../../features/orchestration/model/orchestrationSummary";
import { orchestrationTaskLabelTextWith } from "../../features/orchestration/ui/orchestrationTaskLabelText";
import { orderedSessionActionIds } from "../../features/sessions/model/sessionSelection";
import { paneEdgeLabel } from "./paneEdgeLabel";
import { paneDropFromPoint, setExternalPaneDrop } from "../../features/workspace/model/paneDrop";
import type { PaneEdge } from "../../features/workspace/model/layout";
import {
  clearDropIndicator,
  createDragChip,
  createListGap,
  setDropIndicator,
  setGrabbing,
  suppressTextSelection,
} from "../../shared/lib/drag";
import {
  isPointerOutsideWindow,
  popOutPosition,
  type WindowMovePosition,
} from "../model/windowTransferPopout";
import {
  compareSessionSummaries,
  filterSessionsByArchive,
  filterSessionsByQuery,
} from "../../features/sessions/data/sessionHistory";
import {
  addSessionToFolder,
  arrangeFolderSessions,
  type FolderMoveTarget,
  moveFolder,
  folderDepth,
  MAX_FOLDER_DEPTH,
  moveFolderOut,
  setFolderPinned,
  createEmptyFolder,
  createFolderWithSessions,
  dissolveFolder,
  folderContaining,
  loadPinnedSessionsCollapsed,
  loadReminderSessionsCollapsed,
  loadSessionFolders,
  removeSessionFromFolder,
  removeSessionsFromFolders,
  renameFolder,
  savePinnedSessionsCollapsed,
  saveReminderSessionsCollapsed,
  saveSessionFolders,
  setFolderCollapsed,
  setFolderBackground,
  setFolderColor,
  setFolderCustomColor,
  setFolderIcon,
  subscribeSessionFolders,
  ungroupedSessions,
  type SessionFolder,
  type SessionFolderTarget,
  type SessionListDropTarget,
  type SessionListEntry,
} from "../../features/sessions/model/sessionFolders";
import {
  buildBatchSettleCommands,
  SessionBulkBar,
  type SessionLifecycleState,
} from "./SessionBulkBar";
import { canOrganizeSessions } from "../../features/sessions/model/sessionOrganizationOperations";
import { useSessionOrganizationSync } from "../../features/sessions/model/sessionOrganizationSync";
import {
  nativeLayout,
  queueFolderDraft,
} from "../../features/sessions/model/sessionOrganizationCache";
import { layoutSignature } from "../../features/sessions/model/sessionOrganizationEdits";
import { isProjectPasswordLocked } from "../../features/group-lock/model/groupLock";
import { isProjectLocked } from "../../features/group-lock/public/projectLock";
import type { PinTarget } from "../../features/sessions/data/sessionPinReceipts";
import {
  SessionListWindow,
  type SessionListRow,
  type SessionListVirtualProps,
} from "./sessionListWindow";
import { SessionFolderListHeader, SessionGroupListRow } from "./SessionFolderListRows";
import {
  SidebarViewPopover,
  type SidebarViewAction,
  type SidebarViewChoice,
} from "./SidebarViewPopover";
import { SessionListItem } from "./SessionListItem";
import {
  SessionAppearanceMark,
  SessionAppearanceTag,
  useSessionAppearance,
} from "../../features/sessions/ui/sessionAppearanceMarks";
import {
  GlobalSessionListWindow,
  globalSectionNavigationKeys,
  type GlobalSessionPaging,
} from "./GlobalSessionListWindow";
import type { GlobalScopeProject } from "./GlobalProjectScopeBar";
import { useSessionJumpHints } from "./useSessionJumpHints";
import {
  buildGlobalSessionSections,
  filterSessionsByProjectScope,
  globalSessionListPrefs,
  globalSessionQuerySince,
  PROJECTLESS_GROUP_KEY,
  visibleGlobalSections,
  type GlobalSessionCatalogTotals,
  type GlobalSessionListPrefs,
} from "../../features/sessions/model/globalSessionSections";
import { sessionStatusOrder } from "../../features/sessions/model/sessionStatusOrder";
import { projectKey } from "../../shared/lib/paths";
import {
  projectDisplayNameFrom,
  useProjectLabels,
} from "../../features/projects/model/projectNames";
import { ShortcutKbd } from "../../shared/ui/ShortcutKbd";
import { useLocalLifecycleMachine } from "../../features/sessions/hooks/useLocalLifecycleMachine";
import { CollectionFooter } from "../../shared/ui/ContinuousList";
import {
  filterSessionsByHarness,
  filterAssistantManagedSessions,
  filterSessionsByStatus,
  filterSessionsByTime,
  harnessesInSessions,
  hasActiveSessionFilters,
  DEFAULT_SESSION_SIDEBAR_FILTERS,
  loadSessionSidebarFilters,
  saveSessionSidebarFilters,
  type GlobalSessionListView,
  type SessionSidebarFilters,
} from "../../features/sessions/model/sessionFilters";
import type { HarnessId, LinkedWorkItem } from "../../features/sessions/model/session";
import type { LiveAgent } from "../../features/sessions/model/liveAgents";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import type { SettingsSectionId } from "../../features/settings/model/settings";
import { useDragResize } from "../../shared/hooks/useDragResize";
import { sidePaneMaxWidth } from "./sidePaneWidth";
import { useGitFileStatuses } from "../../features/source-control/hooks/useGitFileStatuses";
import { useLockOverscroll } from "../../shared/hooks/useLockOverscroll";
import { useRetainedScroll } from "../../shared/hooks/useRetainedScroll";
import { useCheckoutChangeStats } from "./useCheckoutChangeStats";
import { useSidebarTabs } from "./useSidebarTabs";
import { useSidebarSessionList } from "./useSidebarSessionList";
import { useSidebarFolderDrag } from "./useSidebarFolderDrag";
import { useCompactRailDrawer } from "./useCompactRailDrawer";
import { useSessionListMotion } from "./useSessionListMotion";
import { useSingleFlight } from "./useSingleFlight";
import { useSessionSelection } from "./useSessionSelection";
import { useStableCallback } from "../../shared/hooks/useStableCallback";
import { useVisibleProjects, useGroupLock } from "../../features/group-lock/hooks/useGroupLock";
import { useProjectGroupAssignments } from "../../features/projects/model/projectGroups";
import {
  useSidebarLifecycleOwners,
  useHasUnlockedWaitingProject,
  useSidebarLifecycleProjects,
  useSidebarProjectCopies,
} from "./useSidebarProjectCopies";
import {
  workspaceRepositoryPaths,
  workspaceSourceControlRoot,
  type RepositoryReviewRequest,
} from "../../features/source-control/model/workspaceRepositories";
import {
  looksLikeProject,
  isRemoteProjectPath,
  normalizeProjectPath,
  sameProjectPath,
  type RecentProject,
} from "../../features/projects/model/recents";
import { SessionFolderAppearanceMenu } from "../../features/sessions/ui/SessionFolderAppearanceMenu";
import { ExplorerMenu, type ExplorerMenuItem } from "../../features/files/ui/ExplorerMenu";
import { FileTree } from "../../features/files/ui/FileTree";
import {
  SessionRowStatus,
  sessionRowStatusKind,
  type SessionRowStatusKind,
} from "../../features/sessions/ui/SessionRowStatus";
import { waitStillWorking, type SessionWait } from "../../features/sessions/model/sessionWait";
import { HarnessIcon } from "../../features/sessions/ui/HarnessIcon";
import type { RecentSessionsSource } from "./LastSessionsSection";
import { LiveAgentsPreview } from "../../features/sessions/ui/LiveAgentsPreview";
import { ProjectRail } from "./ProjectRail";
import { ProjectCloneRail } from "../../features/connections/ui/ProjectCloneRow";
import { SidebarAccountFooter } from "./SidebarAccountFooter";
import { SidebarUsageSlot } from "./SidebarUsageSlot";
import { actionContentAttributes, ActionHost, InlineAction } from "../../shared/ui/ActionHost";
import { detailTooltipFrame, Tooltip, TOOLTIP_DELAY_MS } from "../../shared/ui/Tooltip";
import { LoadingText } from "../../shared/ui/LoadingText";
import { PaneHeader } from "../../shared/ui/PaneHeader";
import { Sash } from "../../shared/ui/Sash";
import { SidebarToolRow, useSidebarTools } from "./SidebarTools";
import { useKeybindingShortcut } from "../../features/settings/model/useKeybindingShortcut";
import { Popover } from "../../shared/ui/Popover";
import { useProjectMenu } from "./useProjectMenu";
import {
  useSessionFilterItems,
  useSessionLayoutItems,
} from "../../features/sessions/ui/SessionFiltersMenu";
import {
  SessionSettleAction,
  SessionSettleButton,
  toggleLocalSessionSettle,
  useSessionSettleCommand,
  type SessionSettleCommand,
} from "../../features/sessions/ui/SessionSettleAction";
import { LinkSessionWorkItemDialog } from "../../features/sessions/ui/LinkSessionWorkItemDialog";
import { useSidebarReminderPresets } from "./useSidebarReminderPresets";
import {
  formatReminderTimeWith,
  reminderSessionIdWith,
  reminderTime,
  useRemindersSupport,
  type SessionReminder,
} from "../../features/sessions/model/sessionReminders";
import { SessionsNoMatch } from "../../features/sessions/ui/SessionsNoMatch";
import { useRemoteProject } from "../../features/connections/public/useRemoteProject";
import {
  machineHidesView,
  readMachineAvailability,
  useMachineAvailability,
} from "../../features/connections/public/machineAvailability";
import { MachineUnavailable } from "../../features/connections/public/MachineUnavailable";
import { useRemoteSessionBindings } from "../../features/connections/model/useRemoteSessionBinding";
import { pathKey } from "../../shared/lib/paths";
import {
  knownRemoteMachine,
  refreshRemoteProjectSessions,
  sessionAccessForMachine,
  remoteSessionFor,
  useRemoteProjectSessions,
  useRemoteMachines,
} from "../../features/connections/model/connections";
import { machineLabel } from "../../features/connections/model/machineIdentity";
import {
  parseRemotePath,
  remotePath,
  remoteProjectFor,
} from "../../features/connections/model/remoteProjects";
import type { RemoteRailSession } from "../../features/connections/model/remoteRailSessions";

const EMPTY_SESSIONS: SessionSummary[] = [];
const EMPTY_RAIL_ROWS: readonly RemoteRailSession[] = [];
const EMPTY_REMINDERS: SessionReminder[] = [];
const EMPTY_RECENTS: RecentProject[] = [];
const EMPTY_AGENTS: LiveAgent[] = [];
const EMPTY_IDS = new Set<string>();
const EMPTY_MENU_ITEMS: ExplorerMenuItem[] = [];

const MIN_WIDTH = SESSION_SIDEBAR_WIDTH_MIN;
const MAX_WIDTH = SESSION_SIDEBAR_WIDTH_MAX;
const DEFAULT_WIDTH = SESSION_SIDEBAR_WIDTH_DEFAULT;
const REMINDERS_COLOR = themePalette.hexf59e0b;
function projectPathBusy(paths: Iterable<string> | undefined, cwd: string): boolean {
  if (!paths) return false;
  for (const path of paths) {
    if (sameProjectPath(path, cwd)) return true;
  }
  return false;
}

type Props = {
  lastSessionsOpen?: boolean;
  lastSessionsData?: {
    rows: SessionSummary[];
    loading: boolean;
    error: string | null;
    refresh: () => void;
    remoteHistoryLimited?: boolean;
    /** Narrows the paged native history to the list's time window and title search. */
    setQuery?: (query: { since?: number; title?: string; archived?: boolean }) => void;
    catalog?: GlobalSessionCatalogTotals & GlobalSessionPaging;
  };
  lastSessionsRemoteRows?: readonly RemoteRailSession[];
  newListedSessionRequest?: number;
  onNewListedSession?: (projectPath: string) => void | Promise<void>;
  onOpenNoProject?: () => void;
  onOpenLastSessions?: () => void;
  onCloseLastSessions?: () => void;
  /** Leaves Last sessions and any tool page and shows the workspace of the current tab. */
  onShowWorkspace?: () => void;
  onSelectListedSession?: (
    sessionId: string,
    cwd: string,
    options?: { keepOpen?: boolean },
  ) => void;
  recoveryControl?: ReactNode;
  notificationTriggerRef?: (element: HTMLSpanElement | null) => void;
  cwd: string;
  /** Working copy for Changes / explorer git. Falls back to `cwd`. */
  gitCwd?: string;
  /** The active session's working copy; keeps the Changes worktree overview anchored to it. */
  sessionGitCwd?: string;
  /** Branch identity shown for a worktree whose folder has a temporary name. */
  explorerRootLabel?: string;
  /** Open tabs per worktree path key, for the worktree switcher. */
  worktreeTabStats?: ReadonlyMap<string, { tabs: number; busy: boolean }>;
  onSelectWorkspace?: (focus?: WorktreeFocus) => void;
  workspaceSwitchPending?: boolean;
  workspaceSwitchError?: string;
  open: boolean;
  sessions: SessionSummary[];
  busySessionIds: Set<string>;
  /** Sessions whose agent yielded while background work or delegated children run. */
  sessionWaits?: ReadonlyMap<string, SessionWait>;
  approvalSessionIds: Set<string>;
  activeSessionId?: string;
  /** Open tabs, including blank ones not yet in history. */
  openSessions?: readonly SessionSummary[];
  status: "idle" | "error";
  /** Retries loading this project's local session history after a Host read failure. */
  onRetryHistory?: () => void;
  /** First listing for this project has not arrived yet. */
  pending: boolean;
  onSelectSession: (sessionId: string, options?: { keepOpen?: boolean }) => void | Promise<unknown>;
  onSelectRemoteSession?: (
    project: string,
    sessionId: string,
    options?: { preview?: boolean },
  ) => void | Promise<unknown>;
  onRemoteSessionDeleted?: (sessionId: string, project?: string) => void;
  /** The drawn rows with their owners, for keyboard stepping across computers. */
  onSessionNavigationOrder?: (items: readonly SessionNavigationItem[]) => void;
  onPrefetchSession?: (sessionId: string) => void;
  onPlaceSessionOnPane?: (sessionId: string, targetId: string, edge: PaneEdge) => void;
  onPopOutSession?: (sessionId: string, position: WindowMovePosition) => void;
  /** Opens several sessions together as a grid in one new tab. */
  onOpenSessionsSideBySide?: (sessionIds: string[]) => void;
  onRenameSession?: (sessionId: string, title: string, cwd?: string) => void | Promise<void>;
  onRegenerateSessionTitle?: (sessionId: string, cwd?: string) => Promise<void>;
  onArchiveSession?: (
    sessionId: string,
    archived: boolean,
    listed?: SessionSummary,
  ) => void | Promise<unknown>;
  onArchiveSessions?: (sessionIds: readonly string[], archived: boolean) => void;
  onPinSession?: (sessionId: string, pinned: boolean) => void;
  onPinSessions?: (sessionIds: readonly string[], pinned: boolean) => void;
  onConfirmedPin?: (
    sessionId: string,
    cwd: string,
    pinned: boolean,
    target: PinTarget,
  ) => Promise<void>;
  onPreparePin?: (sessionId: string, cwd: string) => Promise<void>;
  onSetSessionLinkedWorkItem?: (
    sessionId: string,
    item: LinkedWorkItem | undefined,
  ) => void | Promise<void>;
  reminders?: readonly SessionReminder[];
  onSetReminders?: (sessionIds: readonly string[], dueAt: number) => void;
  onCancelReminders?: (sessionIds: readonly string[], expectedDueAt?: number) => void;
  onDeleteSession?: (sessionId: string, listed?: SessionSummary) => void | Promise<unknown>;
  onDeleteSessions?: (sessionIds: readonly string[]) => void;
  /** Delete without asking. Resolves false when the session was kept and
   * rejects on an error, so a bulk delete can report it. */
  onDeleteSessionNow?: (sessionId: string, skipWorktreeConfirm?: boolean) => Promise<boolean>;
  onOpenFile: OpenFileFn;
  onOpenTerminal?: (cwd: string) => void;
  onFileMoved?: (from: string, to: string) => void;
  onFileDeleted?: (path: string) => void;
  tab: SidebarTabId;
  onTabChange: (tab: SidebarTabId, project?: string) => void;
  filesSearchOpen: boolean;
  onFilesSearchOpenChange: (open: boolean) => void;
  onOpenFilesSearch?: () => void;
  searchFocusToken?: number;
  onGoBack?: () => void;
  onOpenDiff?: (path: string, kind?: GitFileDiffKind, pin?: boolean) => void;
  onOpenAllChanges?: (kind: GitFileDiffKind) => void;
  onOpenCommit?: (commit: GitHistoryCommit, pin?: boolean) => void;
  onOpenRepository?: (request: RepositoryReviewRequest) => void;
  selectedDiffPath?: string;
  selectedDiffKind?: GitFileDiffKind;
  selectedCommitSha?: string;
  textHarness?: HarnessId;
  recents?: RecentProject[];
  busyProjectPaths?: Iterable<string>;
  waitingProjectPaths?: Iterable<string>;
  liveAgents?: LiveAgent[];
  rowAgents?: readonly LiveAgent[];
  onSelectAgent?: (sessionId: string) => void | Promise<boolean>;
  onPreviewSession?: (sessionId: string, options?: { keepOpen?: boolean }) => void;
  onOpenCrewSession?: (target: BackgroundSessionTarget) => void | Promise<void>;
  recentSessions?: RecentSessionsSource;
  onSelectProject?: (path: string) => void;
  onOpenProject?: () => void | Promise<readonly string[]>;
  onOpenSyncedProject?: (projectId: string, name: string) => void | Promise<void>;
  onRemoveProject?: (path: string, options: { purgeData: boolean }) => void | Promise<void>;
  onRenameProjectFolder?: (path: string, name: string) => Promise<void>;
  onNew?: () => string | void;
  onOrganizeWithAi?: (request: OrganizeWorkspaceRequest) => void;
  onNewTerminal?: () => void;
  onSearch?: () => void;
  onSearchConversations?: (query?: string) => void;
  onOpenInbox?: () => void;
  onOpenInboxItem?: (item: LinkedWorkItem, sessionId: string) => void;
  /** Starts an agent on a pull request's failed checks. */
  onRepairChecks?: RepairChecks;
  onOpenNotes?: () => void;
  onOpenServers?: () => void;
  onOpenTasks?: () => void;
  onGoToFile?: () => void;
  searchActive?: boolean;
  inboxActive?: boolean;
  notesActive?: boolean;
  serversActive?: boolean;
  tasksActive?: boolean;
  socialActive?: boolean;
  assistantActive?: boolean;
  notesEnabled?: boolean;
  onToggleProjectRail?: () => void;
  projectRailOpen?: boolean;
  compactProjectRail?: boolean;
  unseenFinishedIds?: Set<string>;
  inboxUnseen?: boolean;
  /** Linked GitHub work changed after the session last advanced. */
  linkedSessionUpdateIds?: ReadonlySet<string>;
  settingsOpen?: boolean;
  /** Settings dialog is open; the rail selects its Settings tool but stays fully visible. */
  settingsDialogOpen?: boolean;
  settingsSection?: SettingsSectionId;
  onOpenSettings?: () => void;
  onOpenNotificationSettings?: (projectPath?: string) => void;
  onSelectSettingsSection?: (section: SettingsSectionId) => void;
  onCloseSettings?: () => void;
};

const recentPath = (project: RecentProject) => project.path;

/** Stable, so the settled predicate keeps its identity until a lifecycle list changes. */
/** The keys `collectRailProjects(recents, cwd)` yields, without its `Date.now()` timestamp. */
function railProjectKeys(recents: RecentProject[], cwd: string): string[] {
  const keys = new Set<string>();
  for (const item of recents) {
    if (looksLikeProject(item.path)) keys.add(pathKey(normalizeProjectPath(item.path)));
  }
  if (cwd && looksLikeProject(cwd)) keys.add(pathKey(normalizeProjectPath(cwd)));
  return [...keys];
}
const GLOBAL_SESSION_FILTERS = { ...DEFAULT_SESSION_SIDEBAR_FILTERS, time: "all" } as const;

function SidebarComponent({
  lastSessionsOpen = false,
  lastSessionsData,
  lastSessionsRemoteRows,
  onNewListedSession,
  onOpenNoProject,
  newListedSessionRequest = 0,
  onOpenLastSessions,
  onSelectListedSession,
  recoveryControl,
  notificationTriggerRef,
  cwd,
  gitCwd,
  sessionGitCwd,
  explorerRootLabel,
  worktreeTabStats,
  onSelectWorkspace,
  workspaceSwitchPending,
  workspaceSwitchError,
  open,
  sessions,
  busySessionIds,
  sessionWaits,
  approvalSessionIds,
  activeSessionId,
  openSessions = EMPTY_SESSIONS,
  status,
  onRetryHistory,
  pending,
  onSelectSession: onSelectLocalSession,
  onSelectRemoteSession,
  onRemoteSessionDeleted,
  onSessionNavigationOrder,
  onPrefetchSession: onPrefetchLocalSession,
  onPlaceSessionOnPane: onPlaceLocalSessionOnPane,
  onPopOutSession: onPopOutLocalSession,
  onOpenSessionsSideBySide: onOpenLocalSessionsSideBySide,
  onRenameSession: onRenameLocalSession,
  onRegenerateSessionTitle,
  onArchiveSession: onArchiveLocalSession,
  onArchiveSessions: onArchiveLocalSessions,
  onPinSession: onPinLocalSession,
  onPinSessions: onPinLocalSessions,
  onSetSessionLinkedWorkItem: onSetLocalSessionLinkedWorkItem,
  reminders = EMPTY_REMINDERS,
  onSetReminders,
  onCancelReminders,
  onDeleteSession: onDeleteLocalSession,
  onDeleteSessions: onDeleteLocalSessions,
  onDeleteSessionNow: onDeleteLocalSessionNow,
  onOpenFile,
  onOpenTerminal,
  onFileMoved,
  onFileDeleted,
  tab: requestedTab,
  onTabChange,
  filesSearchOpen,
  onFilesSearchOpenChange,
  onOpenFilesSearch,
  searchFocusToken = 0,
  onGoBack,
  onShowWorkspace,
  onOpenDiff,
  onOpenAllChanges,
  onOpenCommit,
  onOpenRepository,
  selectedDiffPath,
  selectedDiffKind,
  selectedCommitSha,
  textHarness,
  recents = EMPTY_RECENTS,
  busyProjectPaths,
  waitingProjectPaths,
  liveAgents = EMPTY_AGENTS,
  rowAgents = liveAgents,
  onSelectAgent,
  onPreviewSession,
  recentSessions,
  onSelectProject,
  onOpenProject,
  onOpenSyncedProject,
  onRemoveProject,
  onRenameProjectFolder,
  onNew,
  onOrganizeWithAi,
  onSearch,
  onSearchConversations,
  onOpenInbox,
  onOpenInboxItem,
  onRepairChecks,
  onOpenNotes,
  onOpenServers,
  onOpenTasks,
  searchActive = false,
  inboxActive = false,
  notesActive = false,
  serversActive = false,
  tasksActive = false,
  socialActive = false,
  assistantActive = false,
  notesEnabled = true,
  onToggleProjectRail,
  projectRailOpen = true,
  compactProjectRail = true,
  unseenFinishedIds: unseenFinishedIdsProp,
  inboxUnseen = false,
  linkedSessionUpdateIds = EMPTY_IDS,
  settingsOpen = false,
  settingsDialogOpen = false,
  onOpenCrewSession,
  settingsSection = "general",
  onOpenSettings,
  onOpenNotificationSettings,
  onSelectSettingsSection,
  onCloseSettings,
}: Props) {
  const t = useT();
  const format = useFormat();
  const remoteProject = isRemoteProjectPath(cwd);
  // The full rail gets every project (it keeps their order and pins and hides
  // locked groups itself); the pickers, scope filter and menus get only what is unlocked.
  const visibleRecents = useVisibleProjects(recents, recentPath);
  const projectLabels = useProjectLabels();
  const localLifecycleMachine = useLocalLifecycleMachine();
  // One repository on several machines lists every copy's sessions in this project's list.
  const projectLinks = useProjectLinks(recents);
  const projectCopies = useSidebarProjectCopies(projectLinks, cwd, !lastSessionsOpen);
  const hasWaitingProjects = useHasUnlockedWaitingProject(waitingProjectPaths);
  const [sessionFilters, setSessionFilters] = useState(loadSessionSidebarFilters);
  const [globalSessionFilters, setGlobalSessionFilters] =
    useState<SessionSidebarFilters>(GLOBAL_SESSION_FILTERS);
  const listFilters = lastSessionsOpen ? globalSessionFilters : sessionFilters;
  // Read again when a local session starts or stops and after an action on one of its rows.
  const [copyRevision, setCopyRevision] = useState(0);
  const localCopySessions = useLocalCopySessions(
    localProjectCopy(projectCopies),
    `${copyRevision}:${[...busySessionIds].sort().join(",")}`,
  );
  // A lock toggle changes the copies, so their key does: the list drops a locked copy at once.
  const copyKey = projectCopies.join("\n");
  const projectCopySessions = copySessions(
    copyKey ? copyKey.split("\n") : [],
    lastSessionsRemoteRows ?? EMPTY_RAIL_ROWS,
    localCopySessions,
    sessionFilters.showBackground,
  );
  const { machines: sessionMachines } = useRemoteMachines(
    cwd === "~" || lastSessionsOpen || projectCopies.length > 0,
  );
  const copyMachine = (path: string) => {
    const environment = parseRemotePath(path)?.environmentId;
    if (!environment) return { label: t("This computer"), local: true };
    const machine = sessionMachines.find((entry) => entry.environmentId === environment);
    return {
      label: machine ? machineLabel(sessionMachines, machine) : t("On another machine"),
      local: false,
    };
  };
  const projectlessMachineName = (project: string) => {
    const environment = projectlessMachineSession(project)?.remoteExecutionEnvironmentId;
    const machine = sessionMachines.find((entry) => entry.environmentId === environment);
    return machine ? machineLabel(sessionMachines, machine) : undefined;
  };
  const tab: SidebarTabId = requestedTab;
  const machineAvailability = useMachineAvailability(remoteProject ? cwd : undefined);
  // An offline machine keeps its last session list unread until it answers again; one this
  // computer cannot ask at all (not added, pairing refused, off, sign-in) drops it.
  const remote = useRemoteProjectSessions(
    cwd,
    remoteProject && (machineAvailability.available || machineAvailability.reason === "offline"),
    machineAvailability.available,
  );
  // While offline the retained list is dimmed under the same unreachable notice as other panes.
  const sessionsFailure = useRemoteLoadFailure(cwd, "sessions");
  const closeFilesSearch = () => onFilesSearchOpenChange(false);
  const remoteConnection = useRemoteConnection(remoteProject ? cwd : undefined);
  useRemoteConnectionFeedback(remoteProject ? cwd : undefined);
  useMachineFocus(remoteConnection.environmentId);
  const remoteConnectionIssue =
    (remoteConnection.status !== "connected" &&
      (remoteConnection.status !== "connecting" || remoteConnection.reconnecting)) ||
    (!!remote.dataState.error && isConnectionFailure(classifyRemoteError(remote.dataState.error)));
  const hostProject = useRemoteProject(cwd);
  const remoteBindings = useRemoteSessionBindings();
  const reminderSessionId = (session: SessionSummary) =>
    reminderSessionIdWith(session, remoteBindings.sessionFor);
  const currentRemoteTarget = {
    cwd,
    machineId: remote.machine?.id,
    projectId: hostProject?.projectId,
    sessions: remote.sessions,
  };
  const remoteChange = async (
    sessionId: string,
    patch: {
      title?: string;
      archived?: boolean;
      pinned?: boolean;
      linkedWorkItem?: LinkedWorkItem | null;
    },
    target = currentRemoteTarget,
    propagateFailure = false,
  ) => {
    if (!target.machineId || !target.projectId) {
      toast.show({
        tone: "warning",
        message: t("Connect this project's machine to change its sessions."),
      });
      return;
    }
    const authorityGeneration = target.sessions.find(
      (entry) => entry.id === sessionId,
    )?.authorityGeneration;
    try {
      await sessionAccessForMachine(target.machineId, false, true).update(sessionId, {
        projectId: target.projectId,
        authorityGeneration,
        ...patch,
      });
      refreshRemoteProjectSessions();
    } catch (error) {
      if (propagateFailure) throw error;
      await reportFailure(error, { toast }).catch(() => {});
    }
  };
  const remoteDelete = async (
    sessionIds: readonly string[],
    target = currentRemoteTarget,
    canDelete = () => true,
    confirmed = false,
  ) => {
    if (sessionIds.length === 0) return;
    const authorityById = new Map(
      target.sessions.map((entry) => [entry.id, entry.authorityGeneration]),
    );
    if (!target.machineId || !target.projectId) {
      toast.show({
        tone: "warning",
        message: t("Connect this project's machine to delete its sessions."),
      });
      return;
    }
    if (
      !confirmed &&
      !(await confirmSessionDelete({
        count: sessionIds.length,
        title:
          sessionIds.length === 1
            ? target.sessions.find((entry) => entry.id === sessionIds[0])?.title
            : undefined,
      }))
    )
      return;
    if (!canDelete()) return;
    const { machineId, projectId } = target;
    const deleteSessions = async () => {
      for (const sessionId of sessionIds) {
        await sessionAccessForMachine(machineId, false, true).delete(
          sessionId,
          projectId,
          authorityById.get(sessionId),
        );
        forgetRemoteQueue(sessionId);
        if (onRemoteSessionDeleted) onRemoteSessionDeleted(sessionId, target.cwd);
      }
      refreshRemoteProjectSessions();
    };
    try {
      await deleteSessions();
    } catch (error) {
      refreshRemoteProjectSessions();
      await reportFailure(error, { toast }).catch(() => {});
    }
  };
  const onSelectSession = remoteProject
    ? (sessionId: string, options?: { keepOpen?: boolean }) =>
        onSelectRemoteSession?.(cwd, sessionId, { preview: !options?.keepOpen })
    : onSelectLocalSession;
  const onPrefetchSession = remoteProject ? undefined : onPrefetchLocalSession;
  const onPlaceSessionOnPane = remoteProject ? undefined : onPlaceLocalSessionOnPane;
  const onPopOutSession = remoteProject ? undefined : onPopOutLocalSession;
  const onOpenSessionsSideBySide = remoteProject ? undefined : onOpenLocalSessionsSideBySide;
  const onRenameSession = remoteProject
    ? (sessionId: string, title: string) => {
        void remoteChange(sessionId, { title });
      }
    : onRenameLocalSession;
  const onArchiveSession = remoteProject
    ? (sessionId: string, archived: boolean) => {
        void remoteChange(sessionId, { archived });
      }
    : onArchiveLocalSession;
  const onArchiveSessions = remoteProject
    ? (sessionIds: readonly string[], archived: boolean) => {
        void Promise.all(sessionIds.map((id) => remoteChange(id, { archived })));
      }
    : onArchiveLocalSessions;
  const onPinSession = remoteProject
    ? (sessionId: string, pinned: boolean) => {
        void remoteChange(sessionId, { pinned });
      }
    : cwd === "~"
      ? undefined
      : onPinLocalSession;
  const onPinSessions = remoteProject
    ? (sessionIds: readonly string[], pinned: boolean) => {
        void Promise.all(sessionIds.map((id) => remoteChange(id, { pinned })));
      }
    : cwd === "~"
      ? undefined
      : onPinLocalSessions;
  const onDeleteSession = remoteProject
    ? (sessionId: string) => {
        void remoteDelete([sessionId]);
      }
    : onDeleteLocalSession;
  const onDeleteSessions = remoteProject
    ? (sessionIds: readonly string[]) => {
        void remoteDelete(sessionIds);
      }
    : onDeleteLocalSessions;
  const onSetSessionLinkedWorkItem = remoteProject
    ? (sessionId: string, item: LinkedWorkItem | undefined) => {
        void remoteChange(sessionId, { linkedWorkItem: item ?? null });
      }
    : onSetLocalSessionLinkedWorkItem;
  const activeRemoteId = activeSessionId ? remoteBindings.sessionFor(activeSessionId) : undefined;
  const activeListedSessionId = remoteProject ? activeRemoteId : activeSessionId;
  const { listedBusySessionIds, listedApprovalSessionIds } = useSessionListStatus(
    remoteProject,
    remote.sessions,
    busySessionIds,
    approvalSessionIds,
  );
  // The list is the project's, so its live state is every copy's: this computer's own sets for
  // its folders, and the machine's reports for the remote copies, whichever copy is open.
  const hasLocalCopy = localProjectCopy(projectCopies) !== undefined;
  const liveBusyIds = unionIds(
    listedBusySessionIds,
    projectCopySessions.busy,
    hasLocalCopy ? busySessionIds : EMPTY_IDS,
  );
  const liveApprovalIds = unionIds(
    listedApprovalSessionIds,
    projectCopySessions.needsInput,
    hasLocalCopy ? approvalSessionIds : EMPTY_IDS,
  );
  const projectSessions: SessionSummary[] = projectSessionCollection(
    remoteProject,
    remote.sessions,
    sessions,
    cwd,
    sessionFilters.showBackground,
  );
  // The list shows the shared notice in place of the sessions (and of their load status) for a
  // machine this computer cannot ask; an offline one keeps a list that was already loaded.
  const sessionsHidden =
    remoteProject &&
    machineHidesView(machineAvailability, remote.loaded || projectSessions.length > 0);
  const sessionsStale = remoteProject && !machineAvailability.available && !sessionsHidden;
  const standaloneRemoteSessions =
    !lastSessionsOpen && cwd === "~"
      ? (lastSessionsRemoteRows ?? EMPTY_RAIL_ROWS)
          .filter(
            ({ project, session }) =>
              projectlessMachineSession(project) &&
              isListedConversation(session, sessionFilters.showBackground),
          )
          .map(({ project, session }) => remoteSessionSummary(session, project))
      : EMPTY_SESSIONS;
  // Count the whole workspace before search, pagination or worktree filters.
  // Local busy IDs also include sessions continued on this desktop's host.
  const workingAgentIds = lastSessionsOpen
    ? workingAgentIdsByProject(liveAgents, remoteBindings.sessionFor)
    : undefined;
  // Rows show commands and subagents of the turn itself as working, so the count does too.
  const onlyWaits = (id: string) => {
    const wait = sessionWaits?.get(id);
    return !!wait && !waitStillWorking(wait);
  };
  const workingSessionIds = new Set<string>(
    (lastSessionsOpen
      ? (lastSessionsData?.rows ?? [])
      : [...projectSessions, ...(remoteProject ? [] : openSessions)]
    )
      .filter(
        (session) =>
          (lastSessionsOpen || sameProjectPath(session.cwd, cwd)) &&
          !session.orchestrationLeadId &&
          isListedConversation(session, listFilters.showBackground) &&
          !onlyWaits(session.id) &&
          (lastSessionsOpen
            ? (busySessionIds.has(session.id) && !approvalSessionIds.has(session.id)) ||
              workingAgentIds?.get(pathKey(session.cwd))?.has(session.id)
            : listedBusySessionIds.has(session.id) && !listedApprovalSessionIds.has(session.id)),
      )
      .map(sessionOwnerKey),
  );
  for (const session of standaloneRemoteSessions) {
    // A mounted standalone tab also appears under "~". Count its Host row only once.
    const shellId = remoteBindings.shellFor(session.id);
    if (shellId) workingSessionIds.delete(sessionOwnerKey({ cwd, id: shellId }));
    if (
      !session.archived &&
      !session.orchestrationLeadId &&
      busySessionIds.has(session.id) &&
      !approvalSessionIds.has(session.id) &&
      !onlyWaits(session.id)
    ) {
      workingSessionIds.add(sessionOwnerKey(session));
    }
  }
  // The other copies' rows sit in this list too, so their working sessions count as well,
  // deduplicated into the same owner-key set so a session is never counted twice.
  const localCopyPath = localProjectCopy(projectCopies);
  if (!lastSessionsOpen) {
    for (const session of [
      ...projectCopySessions.sessions,
      // This computer's blank tabs count the same whichever copy is open.
      ...(localCopyPath
        ? openSessions.filter((session) => sameProjectPath(session.cwd, localCopyPath))
        : []),
    ]) {
      if (
        !session.orchestrationLeadId &&
        isListedConversation(session, listFilters.showBackground) &&
        !onlyWaits(session.id) &&
        (projectCopySessions.busy.has(session.id) ||
          (!isRemoteProjectPath(session.cwd) &&
            busySessionIds.has(session.id) &&
            !approvalSessionIds.has(session.id)))
      ) {
        workingSessionIds.add(sessionOwnerKey(session));
      }
    }
  }
  const workingSessionCount = workingSessionIds.size;
  // The collapsed rail overlays the shared icon count; its label describes the Workspace action.
  const workingSessionsRail =
    workingSessionCount > 0
      ? {
          badge: (
            <CountBadge count={workingSessionCount} tone="accent" data-workspace-working-count="" />
          ),
          label:
            workingSessionCount === 1
              ? t("{p0} working session", { p0: workingSessionCount })
              : t("{p0} working sessions", { p0: workingSessionCount }),
        }
      : undefined;
  const remoteExecutionCwd =
    remote.sessions.find((session) => session.id === activeRemoteId)?.cwd ??
    (activeSessionId ? remoteBindings.pendingWorktree(activeSessionId) : undefined) ??
    (remoteProject && gitCwd && gitCwd !== cwd
      ? (parseRemotePath(gitCwd)?.hostPath ?? gitCwd)
      : undefined) ??
    undefined;
  const executionGitRoot =
    remoteProject && hostProject
      ? remotePath(hostProject.environmentId, remoteExecutionCwd ?? hostProject.cwd)
      : gitCwd || cwd;
  const groupLockView = useGroupLock();
  const { groups: workspaceGroups, lock: workspaceLock } = groupLockView;
  const workspaceAssignments = useProjectGroupAssignments();
  const workspacePaths = workspaceRepositoryPaths(
    cwd,
    workspaceGroups,
    workspaceAssignments,
    recents.map((project) => project.path),
    workspaceLock,
  );
  const gitRoot = workspaceSourceControlRoot(cwd, executionGitRoot, workspacePaths);
  const repositoryPaths = sameProjectPath(gitRoot, cwd) ? workspacePaths : undefined;
  // Source Control's pull request opens in the same panel as the session badge, beside the
  // active session (or one that links it); a remote project's panel is not available here.
  const queryClient = useContext(QueryClientContext);
  const openSourceControlPullRequest =
    onOpenInboxItem && !remoteProject
      ? (url: string) => {
          const item = parseGithubWorkItemUrl(url);
          // The links the session badges already read; no request just to pick a session.
          const links = queryClient ? cachedPullRequestLinks(queryClient, cwd) : [];
          const sessionId =
            item?.kind === "pr"
              ? sessionForPullRequest(sessions, item, activeSessionId, links)
              : undefined;
          if (!item || !sessionId) return false as const;
          onOpenInboxItem(item, sessionId);
        }
      : null;
  const [initialWidth] = useState(loadSessionSidebarWidth);
  const { setPaneRef: attachSidebarPane, sashProps } = useDragResize({
    min: MIN_WIDTH,
    max: () => sidePaneMaxWidth("workspace", MAX_WIDTH, 0.5, MIN_WIDTH),
    defaultWidth: DEFAULT_WIDTH,
    initial: initialWidth,
    onCommit: (value) => saveSessionSidebarWidth(value),
  });

  const sessionsLock = useLockOverscroll<HTMLDivElement>();
  const sessionsScrollRef = useRef<HTMLDivElement>(null);
  const [sessionMenu, setSessionMenu] = useState<{
    x: number;
    y: number;
    sessionId: string;
  } | null>(null);
  const [globalSessionMenu, setGlobalSessionMenu] = useState<{
    x: number;
    y: number;
    session: SessionSummary;
  } | null>(null);
  const [linkingSession, setLinkingSession] = useState<{
    session: SessionSummary;
    global: boolean;
  } | null>(null);
  const [copyIdFailure, setCopyIdFailure] = useState<{
    value: string;
    error?: string;
  } | null>(null);
  const [referenceCopy, setReferenceCopy] = useState<{
    id: string;
    pending: boolean;
    error?: string;
    copied?: boolean;
  } | null>(null);
  const referenceCopyRequest = useRef(0);
  const onDismissSessionMenu = () => {
    referenceCopyRequest.current += 1;
    setReferenceCopy(null);
    setSessionMenu(null);
    setGlobalSessionMenu(null);
  };
  const [copyIdRetrying, setCopyIdRetrying] = useState(false);
  const [folderMenu, setFolderMenu] = useState<{
    x: number;
    y: number;
    folderId: string;
  } | null>(null);
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renamingGlobalKey, setRenamingGlobalKey] = useState<string | null>(null);
  const hostBindingOf = useHostSessionBindingReader();
  // The Host refuses a title change for a chat it has not created, so Rename waits for the first send.
  const awaitsFirstSend = (session: SessionSummary) => hostBindingOf(session)?.created === false;
  const regeneratingTitles = useRef(new Set<string>());
  const [titleActions, setTitleActions] = useState<
    Record<string, { pending: boolean; error?: string }>
  >({});
  const clearTitleAction = (session: SessionSummary) => {
    const key = globalSessionKey(session);
    setTitleActions((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  };
  const regenerateTitle = async (session: SessionSummary) => {
    const key = globalSessionKey(session);
    if (!onRegenerateSessionTitle || regeneratingTitles.current.has(key)) return;
    regeneratingTitles.current.add(key);
    setTitleActions((current) => ({ ...current, [key]: { pending: true } }));
    const run = async () => {
      await onRegenerateSessionTitle(session.id, session.cwd);
      if (lastSessionsOpen) lastSessionsData?.refresh();
      setTitleActions((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
    };
    await run()
      .catch((reason: unknown) => {
        setTitleActions((current) => ({
          ...current,
          [key]: {
            pending: false,
            error: errorText(reason),
          },
        }));
      })
      .finally(() => regeneratingTitles.current.delete(key));
  };
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [sessionOrder, setSessionOrder] = useState<SessionOrder>(() => loadSessionOrder(cwd));
  const sessionStateCwd = useRef(cwd);
  const [sessionFolders, setSessionFolders] = useState<SessionFolder[]>(() =>
    loadSessionFolders(cwd),
  );
  const [pinnedSessionsCollapsed, setPinnedSessionsCollapsed] = useState(() =>
    loadPinnedSessionsCollapsed(cwd),
  );
  const [reminderSessionsCollapsed, setReminderSessionsCollapsed] = useState(() =>
    loadReminderSessionsCollapsed(cwd),
  );
  const lifecycleProjects = useSidebarLifecycleProjects(
    cwd,
    lastSessionsOpen,
    lastSessionsRemoteRows ?? EMPTY_RAIL_ROWS,
    lastSessionsOpen ? (lastSessionsData?.rows ?? []).map((session) => session.cwd) : undefined,
  );
  const lifecycleOwners = useSidebarLifecycleOwners(
    lastSessionsOpen
      ? [...lifecycleProjects, ...(lastSessionsData?.rows ?? []).map((session) => session.cwd)]
      : cwd === "~"
        ? (lastSessionsRemoteRows ?? EMPTY_RAIL_ROWS).map((row) => row.project)
        : [cwd, ...projectCopies],
  );
  const machineIdOfEnvironment = (environmentId: string) => lifecycleOwners.get(environmentId);
  const remoteLifecycleMachines = new Set(
    (lastSessionsOpen ? lifecycleProjects : projectCopies).flatMap((project) => {
      if (!lastSessionsOpen && projectCopySessions.stale.has(pathKey(project))) return [];
      const environmentId = parseRemotePath(project)?.environmentId;
      const machineId = environmentId && machineIdOfEnvironment(environmentId);
      return machineId ? [machineId] : [];
    }),
  );
  const projectLifecycleMachine =
    remoteProject &&
    !lastSessionsOpen &&
    remote.loaded &&
    machineAvailability.available &&
    lifecycleProjects.includes(cwd)
      ? remote.machine?.id
      : undefined;
  if (projectLifecycleMachine) remoteLifecycleMachines.add(projectLifecycleMachine);
  const remoteLifecycle = useRemoteSessionLifecycleLists(
    remoteLifecycleMachines.size ? JSON.stringify([...remoteLifecycleMachines].sort()) : "",
  );
  const projectLifecycleViews = remote.machine
    ? remoteLifecycle.lists.get(remote.machine.id)
    : undefined;
  const {
    shelve: shelveSettled,
    isSettled,
    settledState,
    marksReported,
    collapsed: settledCollapsed,
    setCollapsed: setSettledCollapsed,
    lifecycle: localLifecycle,
  } = useSettledShelf(
    // This computer's records are read whenever one of its folders is in the list.
    !remoteProject || lastSessionsOpen || localProjectCopy(projectCopies) !== undefined,
    remoteLifecycle.lists,
    machineIdOfEnvironment,
  );
  const lifecycleMachine = remoteProject
    ? projectLifecycleMachine
    : localLifecycle.autoSettle && localLifecycle.machineId;
  const lifecycleViews = remoteProject ? projectLifecycleViews : localLifecycle.views;
  const runProjectSettle = async (sessions: readonly SessionSummary[], undo = false) => {
    if (!lifecycleMachine) return;
    let firstError: unknown;
    await Promise.all(
      sessions.map(async (session) => {
        const locked = () =>
          remoteProject ? isProjectPasswordLocked(cwd) : isProjectLocked(session.cwd);
        if (locked()) return;
        const checkOwner = () => {
          if (locked()) throw new Error("Project is locked.");
          if (
            remoteProject &&
            (!readMachineAvailability(cwd).available ||
              remoteProjectFor(cwd)?.projectId !== hostProject?.projectId)
          )
            throw new Error(t("Connect this project’s machine to load its sessions."));
        };
        const running =
          listedBusySessionIds.has(session.id) || listedApprovalSessionIds.has(session.id);
        try {
          if (remoteProject)
            await remoteLifecycle.change(lifecycleMachine, session.id, undo, running, checkOwner);
          else {
            const client = sessionLifecycleClient(lifecycleMachine, true, checkOwner);
            if (undo) setSessionLifecycle(await client.unsettle(session.id));
            else setSessionLifecycle(await client.settle(session.id, running));
          }
        } catch (cause) {
          if (firstError == null) firstError = cause;
        }
      }),
    );
    if (firstError != null) await reportFailure(firstError, { toast }).catch(() => {});
  };
  const canSettleProjectSession = (session: SessionSummary) =>
    Boolean(
      lifecycleMachine &&
      lifecycleViews &&
      !session.draft &&
      !session.archived &&
      !crewManagedIndex.has(session.id),
    );
  const projectSessionLifecycleState = (session: SessionSummary): SessionLifecycleState => {
    const view = lifecycleViews?.get(session.id);
    if (view?.state === "settling") return "settling";
    if (isSettledSession(view, session.lastActivityAt)) return "settled";
    return "active";
  };
  // A remote row keeps one command object while its state and label hold, so the memoized card
  // does not re-render on every sidebar render; `run` reaches the latest settle runner.
  const latestProjectSettle = useStableCallback(runProjectSettle);
  const [projectSettleCommands] = useState(
    () => new WeakMap<SessionSummary, SessionSettleCommand>(),
  );
  const projectSettleCommand = (session: SessionSummary): SessionSettleCommand | undefined => {
    if (!canSettleProjectSession(session)) return undefined;
    const state = projectSessionLifecycleState(session);
    const settled = state !== "active";
    const label =
      state === "settling" ? t("Cancel settle") : settled ? t("Un-settle") : t("Settle");
    const known = projectSettleCommands.get(session);
    if (known?.settled === settled && known.label === label) return known;
    const command = {
      settled,
      label,
      run: () => latestProjectSettle([session], settled),
    };
    projectSettleCommands.set(session, command);
    return command;
  };
  const globalRemoteView = (session: SessionSummary) => {
    const environmentId = parseRemotePath(session.cwd)?.environmentId;
    const machineId = environmentId && machineIdOfEnvironment(environmentId);
    const views = machineId ? remoteLifecycle.lists.get(machineId) : undefined;
    return views?.get(session.id) ?? views?.get(remoteBindings.sessionFor(session.id) ?? "");
  };
  const globalSessionLifecycleState = (session: SessionSummary): SessionLifecycleState => {
    const view = isRemoteProjectPath(session.cwd)
      ? globalRemoteView(session)
      : localLifecycle.views.get(session.id);
    if (view?.state === "settling") return "settling";
    if (isSettledSession(view, session.lastActivityAt)) return "settled";
    return "active";
  };
  const canSettleGlobalSession = (session: SessionSummary) => {
    if (session.draft || session.archived || crewManagedIndex.has(session.id)) return false;
    if (isRemoteProjectPath(session.cwd)) return true;
    return Boolean(localLifecycle.machineId && localLifecycle.autoSettle);
  };
  const isGlobalSessionSettled = (session: SessionSummary) =>
    isRemoteProjectPath(session.cwd)
      ? isSettledSession(globalRemoteView(session), session.lastActivityAt)
      : isSettled(session);
  const globalMenuSession = globalSessionMenu
    ? (lastSessionsOpen ? (lastSessionsData?.rows ?? []) : projectCopySessions.sessions).find(
        (row) =>
          row.id === globalSessionMenu.session.id &&
          sameProjectPath(row.cwd, globalSessionMenu.session.cwd),
      )
    : undefined;
  const globalSettle = useSessionSettleCommand(
    globalMenuSession ?? { id: "" },
    !!globalMenuSession &&
      (busySessionIds.has(globalMenuSession.id) || approvalSessionIds.has(globalMenuSession.id)),
  );
  const remoteMenuSession = !!globalMenuSession && isRemoteProjectPath(globalMenuSession.cwd);
  const remoteMenuView = remoteMenuSession ? globalRemoteView(globalMenuSession) : undefined;
  const remoteMenuUndo =
    remoteMenuSession &&
    (remoteMenuView?.state === "settling" ||
      isSettledSession(remoteMenuView, globalMenuSession.lastActivityAt));
  const onResolveGlobalRemoteTarget = (session: Pick<SessionSummary, "id" | "cwd">) => {
    const project = remoteSessionProjectAtKey(session.cwd);
    const machine = project && knownRemoteMachine(project.environmentId);
    const boundId = remoteSessionFor(session.id);
    const listed = lastSessionsRemoteRows?.find(
      (entry) =>
        entry.session.projectId === project?.projectId &&
        sameProjectPath(entry.project, session.cwd) &&
        (entry.session.id === session.id || entry.session.id === boundId),
    );
    const available = () =>
      !isProjectPasswordLocked(session.cwd) &&
      readMachineAvailability(session.cwd).available &&
      remoteSessionProjectAtKey(session.cwd)?.projectId === project?.projectId;
    if (!machine || !project || !listed?.fresh || !available())
      throw new Error(t("Connect this project’s machine to load its sessions."));
    const target = {
      cwd: session.cwd,
      machineId: machine.id,
      projectId: project.projectId,
      sessions: [listed.session],
    };
    return { target, listed: listed.session, available };
  };
  async function changeGlobalMetadata(
    session: SessionSummary,
    patch: Parameters<typeof remoteChange>[1],
  ) {
    const { target, listed } = onResolveGlobalRemoteTarget(session);
    await remoteChange(listed.id, patch, target, true);
  }
  const runGlobalSessionAction = async (
    session: SessionSummary,
    action: "archive" | "delete" | "settle",
    archiveOverride?: boolean,
    confirmed = false,
  ) => {
    const archived = archiveOverride ?? !session.archived;
    if (isProjectPasswordLocked(session.cwd) || crewManagedIndex.has(session.id)) return;
    if (isRemoteProjectPath(session.cwd)) {
      let remoteTarget: ReturnType<typeof onResolveGlobalRemoteTarget>;
      try {
        remoteTarget = onResolveGlobalRemoteTarget(session);
      } catch (error) {
        toast.show({
          tone: "warning",
          message: t("Could not complete this action."),
          detail: errorText(error),
        });
        return;
      }
      const { target, listed, available } = remoteTarget;
      if (action === "settle") {
        await remoteLifecycle
          .change(
            target.machineId,
            listed.id,
            remoteMenuUndo,
            listed.status === "running" || !!listed.needsInput,
            () => {
              if (!available())
                throw new Error(t("Connect this project’s machine to load its sessions."));
            },
          )
          .catch((cause: unknown) => reportFailure(cause, { toast }).catch(() => {}));
      } else if (action === "archive") await remoteChange(listed.id, { archived }, target);
      else if (listed.status === "running") {
        toast.show({ tone: "warning", message: t("1 running conversation was skipped.") });
      } else {
        await remoteDelete([listed.id], target, available, confirmed);
      }
      return;
    }
    if (action === "settle") {
      await globalSettle.run();
      return;
    }
    if (action === "delete") {
      const canDelete = () => {
        if (isProjectPasswordLocked(session.cwd)) return false;
        if (!busyIdsRef.current.has(session.id)) return true;
        toast.show({ tone: "warning", message: t("1 running conversation was skipped.") });
        return false;
      };
      if (!canDelete()) return;
      const canProceed =
        confirmed ||
        (await confirmSessionDelete({
          count: 1,
          title: sessionDisplayTitle(session.title, session.harness),
        }));
      if (!canProceed || !canDelete()) return;
    }
    const success =
      action === "archive"
        ? await onArchiveLocalSession?.(session.id, archived, session)
        : await onDeleteLocalSession?.(session.id, session);
    if (success !== false) {
      lastSessionsData?.refresh();
      setCopyRevision((revision) => revision + 1);
    }
  };
  // The shelf lists every computer's settled sessions: each action goes to the owning Host. Rows
  // whose computer cannot be reached now, or has not reported its settled marks in this run, are
  // left out of the action and of its counts.
  const onPlanShelfBatches = (sessions: readonly SessionSummary[]) =>
    planShelfBatches(sessions, {
      reachable: (session: SessionSummary) => {
        if (isCopyLocked(session.cwd) || crewManagedIndex.has(session.id)) return false;
        if (!marksReported(session)) return false;
        if (ownedHere(session, projectCopies))
          return !remoteProject || machineAvailability.available;
        if (!isRemoteProjectPath(session.cwd)) return true;
        try {
          return onResolveGlobalRemoteTarget(session).listed.id !== undefined;
        } catch {
          return false;
        }
      },
      running: (session: SessionSummary) => {
        if (ownedHere(session, projectCopies))
          return listedBusySessionIds.has(session.id) || listedApprovalSessionIds.has(session.id);
        if (!isRemoteProjectPath(session.cwd))
          return busyIdsRef.current.has(session.id) || approvalSessionIds.has(session.id);
        try {
          const { listed } = onResolveGlobalRemoteTarget(session);
          if (listed.status === "running") return true;
          return !!listed.needsInput;
        } catch {
          return false;
        }
      },
    });
  // Nothing to act on because no owner can be reached: say so instead of doing nothing.
  const reportUnreachableShelf = () =>
    toast.show({
      tone: "warning",
      message: t("Could not complete this action."),
      detail: t("Connect this project’s machine to load its sessions."),
    });
  const reportShelfFailures = async (outcomes: readonly ShelfOutcome[]) => {
    const failed = outcomes.find((outcome) => outcome.failure !== undefined);
    if (failed) await reportFailure(failed.failure, { toast }).catch(() => {});
  };
  const archiveShelf = async (sessions: readonly SessionSummary[]) => {
    const plan = onPlanShelfBatches(sessions);
    if (plan.batches.length === 0 && plan.unreachable > 0) return void reportUnreachableShelf();
    const outcomes = await runShelfBatches(plan.batches, async (batch) => {
      if (ownedHere({ cwd: batch.cwd }, projectCopies)) {
        onArchiveSessions?.(
          batch.sessions.map((session) => session.id),
          true,
        );
        return;
      }
      for (const session of batch.sessions) {
        if (isRemoteProjectPath(session.cwd))
          await changeGlobalMetadata(session, { archived: true });
        else if ((await onArchiveLocalSession?.(session.id, true, session)) === false) return;
      }
    });
    setCopyRevision((revision) => revision + 1);
    await reportShelfFailures(outcomes);
  };
  const deleteShelf = async (sessions: readonly SessionSummary[]) => {
    const plan = onPlanShelfBatches(sessions);
    if (plan.batches.length === 0 && plan.unreachable > 0) return void reportUnreachableShelf();
    if (plan.batches.length === 0) return;
    // Rows of the open copy alone keep the existing flow and its own confirmation.
    if (plan.batches.length === 1 && ownedHere({ cwd: plan.batches[0].cwd }, projectCopies)) {
      onDeleteSessions?.(plan.batches[0].sessions.map((session) => session.id));
      return;
    }
    const request = shelfDeleteRequest(plan, (path) => copyMachine(path).label);
    if (
      !(await confirmInApp({ ...request, fallbackText: `${request.title}\n\n${request.message}` }))
    )
      return;
    const outcomes = await runShelfBatches(plan.batches, async (batch) => {
      const ids = batch.sessions.map((session) => session.id);
      if (ownedHere({ cwd: batch.cwd }, projectCopies)) {
        if (remoteProject) await remoteDelete(ids, currentRemoteTarget, () => true, true);
        else
          for (const id of ids) {
            if (!onDeleteLocalSessionNow || !(await onDeleteLocalSessionNow(id, true))) return;
          }
      } else if (isRemoteProjectPath(batch.cwd)) {
        const first = onResolveGlobalRemoteTarget(batch.sessions[0]);
        const listed = batch.sessions.map((session) => onResolveGlobalRemoteTarget(session).listed);
        await remoteDelete(
          listed.map((entry) => entry.id),
          { ...first.target, sessions: listed },
          first.available,
          true,
        );
      } else {
        for (const id of ids) {
          if (!onDeleteLocalSessionNow || !(await onDeleteLocalSessionNow(id, true))) return;
        }
      }
    });
    lastSessionsData?.refresh();
    setCopyRevision((revision) => revision + 1);
    await reportShelfFailures(outcomes);
  };
  const [sessionDrop, setSessionDrop] = useState<SessionListDropTarget | null>(null);
  const [draggingSessionIds, setDraggingSessionIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const draggingFromFolder =
    draggingSessionIds.size > 0 &&
    [...draggingSessionIds].some((id) => Boolean(folderContaining(sessionFolders, id)));
  const [globalListPrefs, setGlobalListPrefs] = useState(globalSessionListPrefs.load);
  const globalListView = globalListPrefs.view;
  const updateGlobalListPrefs = (next: GlobalSessionListPrefs) => {
    setGlobalListPrefs(next);
    globalSessionListPrefs.save(next);
  };
  const setGlobalListView = (view: GlobalSessionListView) =>
    updateGlobalListPrefs({ ...globalListPrefs, view });
  const setGlobalScopedProjects = (scopedProjects: string[]) =>
    updateGlobalListPrefs({ ...globalListPrefs, scopedProjects });
  const [searchQuery, setSearchQuery] = useState("");
  const [sessionSearchExpanded, setSessionSearchExpanded] = useState(false);
  const sessionSearchRef = useRef<ExpandingSearchHandle>(null);
  const pendingFolderSessionIds = useRef(new Set<string>());
  const busyIdsRef = useRef(busySessionIds);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Confirmation dialogs recheck busy state after the render that started a delete.
  useLayoutEffect(() => {
    busyIdsRef.current = busySessionIds;
  }, [busySessionIds]);
  const [localActivity, setLocalActivity] = useState(() => ({
    busyIds: busySessionIds,
    focusedSessionId: activeSessionId,
    unseenIds: new Set<string>(),
  }));
  let localUnseenIds = localActivity.unseenIds;
  if (
    localActivity.busyIds !== busySessionIds ||
    localActivity.focusedSessionId !== activeSessionId
  ) {
    localUnseenIds = nextUnseenFinishedSessions({
      previousBusyIds: localActivity.busyIds,
      busyIds: busySessionIds,
      previousUnseenIds: localActivity.unseenIds,
      focusedSessionId: activeSessionId,
    });
    setLocalActivity({
      busyIds: busySessionIds,
      focusedSessionId: activeSessionId,
      unseenIds: localUnseenIds,
    });
  }
  const unseenFinishedIds = unseenFinishedIdsProp ?? localUnseenIds;
  // Revisits render straight from cache, so this is only ever true the first
  // time a project is opened.
  const pendingFirstLoad = remoteProject
    ? !remote.loaded &&
      !remote.failed &&
      projectSessions.length === 0 &&
      (!!remote.machine || !remote.machinesLoaded)
    : pending && sessions.length === 0;
  // A remote list comes over SSH and can take seconds: say so, unlike the
  // local one, which lands within a frame or two.
  const remoteLoading = remoteProject && pendingFirstLoad;
  const focusedWorktree = useWorktreeFocus(cwd);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Schedules an idle/timer preload of lazy sidebar panels while the sidebar is mounted.
  useEffect(() => {
    const warm = () => {
      void preloadSidebarSurfaces().catch(() => {});
    };
    if ("requestIdleCallback" in window) {
      const id = window.requestIdleCallback(warm, { timeout: 2_000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = setTimeout(warm, 500);
    return () => clearTimeout(id);
  }, []);
  const deferredSearchQuery = useDeferredValue(searchQuery);
  // Keep the minute clock active while Sessions is open so time filters, reminders and the
  // 3-day status lift window always receive a real wall-clock timestamp instead of `0`.
  const now = useMinuteNow(tab === "sessions");
  const [showSessionFolders, setShowSessionFolders] = useState(true);
  const { listedSessions, visibleSessions, reminderIds, sessionRows, onCrewManagedChange } =
    useSidebarSessionList({
      cwd,
      remoteProject,
      projectSessions,
      openSessions,
      copySessions: projectCopySessions.sessions,
      localCopyPath,
      holdsUnreadOwners: projectCopies.length > 0,
      sessionFolders: showSessionFolders ? sessionFolders : [],
      sessionFilters,
      isSettled,
      settledState,
      shelveSettled,
      now,
      liveBusyIds,
      liveApprovalIds,
      unseenFinishedIds,
      waitingIds: new Set(sessionWaits?.keys()),
      deferredSearchQuery,
      activeListedSessionId,
      draftAliasOf: remoteBindings.shellFor,
      reminders,
      reminderSessionsCollapsed,
      pinnedSessionsCollapsed,
      pinnedOrder: sessionOrder.pinned,
    });
  const sessionFiltersActive = hasActiveSessionFilters(
    lastSessionsOpen ? globalSessionFilters : sessionFilters,
    "all",
  );
  // Group unlocked projects by linked identity so multi-computer copies appear once in the scope picker.
  const globalScopeEntries = (() => {
    const byRow = new Map<string, { project: GlobalScopeProject; copies: string[] }>();
    for (const recent of visibleRecents) {
      const rowKey = projectKey(projectLinks.rowOf(recent.path));
      const existing = byRow.get(rowKey);
      const copyKey = projectKey(recent.path);
      if (!existing) {
        byRow.set(rowKey, {
          project: {
            key: rowKey,
            cwd: recent.path,
            label: projectDisplayNameFrom(recent.path, projectLabels),
          },
          copies: [copyKey],
        });
      } else {
        if (!existing.copies.includes(copyKey)) existing.copies.push(copyKey);
        if (isRemoteProjectPath(existing.project.cwd) && !isRemoteProjectPath(recent.path)) {
          existing.project = {
            ...existing.project,
            cwd: recent.path,
            label: projectDisplayNameFrom(recent.path, projectLabels),
          };
        }
      }
    }
    return byRow;
  })();
  const globalScopeProjects = [...globalScopeEntries.values()].map((entry) => entry.project);
  const activeScopedKeys = globalListPrefs.scopedProjects.filter(
    (key) => key === PROJECTLESS_GROUP_KEY || globalScopeEntries.has(key),
  );
  const filtersActive = sessionFiltersActive || (lastSessionsOpen && activeScopedKeys.length > 0);
  const expandedGlobalScopeKeys = (() => {
    const keys = new Set<string>();
    for (const key of activeScopedKeys) {
      if (key === PROJECTLESS_GROUP_KEY) {
        keys.add(PROJECTLESS_GROUP_KEY);
        continue;
      }
      const entry = globalScopeEntries.get(key);
      if (!entry) continue;
      keys.add(key);
      for (const copy of entry.copies) keys.add(copy);
    }
    return keys;
  })();
  const singleScopedProject =
    activeScopedKeys.length === 1 && activeScopedKeys[0] !== PROJECTLESS_GROUP_KEY
      ? (globalScopeEntries.get(activeScopedKeys[0])?.project ?? null)
      : null;
  const onGlobalActionFailure = (error: unknown) => {
    void reportFailure(error, { toast }).catch(() => {});
  };
  const crewManagedIndex = useCrewManagedIndex();
  const [newSessionProjectOpen, setNewSessionProjectOpen] = useState(false);
  const startGlobalNewSession = async () => {
    if (!onNewListedSession) return;
    if (
      singleScopedProject &&
      !isProjectLocked(singleScopedProject.cwd) &&
      !isProjectPasswordLocked(singleScopedProject.cwd)
    ) {
      await Promise.resolve(onNewListedSession(singleScopedProject.cwd)).catch(
        onGlobalActionFailure,
      );
      return;
    }
    setNewSessionProjectOpen(true);
  };
  const chooseNewSessionProject =
    onNewListedSession && (() => void startGlobalNewSession().catch(() => {}));
  const handledNewSessionRequestRef = useRef(newListedSessionRequest);
  const latestStartGlobalNewSession = useStableCallback(() => {
    void startGlobalNewSession().catch(() => {});
  });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- routes external New-session requests to the single scoped project or project picker once per request token
  useEffect(() => {
    if (newListedSessionRequest === handledNewSessionRequestRef.current) return;
    handledNewSessionRequestRef.current = newListedSessionRequest;
    if (newListedSessionRequest > 0) latestStartGlobalNewSession();
  }, [newListedSessionRequest, latestStartGlobalNewSession]);
  const [opening, setOpening] = useState<{ id: string } | null>(null);
  const [slowOpening, setSlowOpening] = useState<typeof opening>(null);
  if (opening && opening.id === activeListedSessionId) setOpening(null);
  const openingSessionId = opening && slowOpening === opening ? opening.id : null;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- show a pending row only when its own open outlasts the shared loading delay
  useEffect(() => {
    if (!opening) return;
    const timer = window.setTimeout(() => setSlowOpening(opening), LOADING_DELAY_MS);
    // A fire-and-forget opener can transfer focus to another window.
    const timeout = window.setTimeout(
      () => setOpening((current) => (current === opening ? null : current)),
      20_000,
    );
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(timeout);
    };
  }, [opening]);
  const searchNarrowed = Boolean(deferredSearchQuery.trim());
  const sessionListKey = JSON.stringify([
    lastSessionsOpen ? "last-sessions" : "project-sessions",
    // One project on several computers keeps its scroll whichever copy is open.
    lastSessionsOpen ? "all-projects" : projectCopies.length > 0 ? projectLinks.rowOf(cwd) : cwd,
    lastSessionsOpen
      ? "all-machines"
      : projectCopies.length > 0
        ? "linked-copies"
        : (remote.machine?.environmentId ?? (remoteProject ? "remote-offline" : "local")),
    listFilters.showArchived,
    listFilters.showSettled,
    listFilters.assistantManaged,
    listFilters.time,
    listFilters.hiddenHarnesses,
    listFilters.status,
    deferredSearchQuery,
    lastSessionsOpen ? globalListView : null,
  ]);
  const retainSessionsScroll = useRetainedScroll<HTMLDivElement>(sessionListKey, {
    ready: tab === "sessions",
  });
  const isGlobalSessionActive = (session: SessionSummary) =>
    sameProjectPath(session.cwd, cwd) &&
    (session.id === activeSessionId ||
      (isRemoteProjectPath(session.cwd) && session.id === activeRemoteId));
  const activeGlobalRow = lastSessionsOpen
    ? (lastSessionsData?.rows ?? []).find(isGlobalSessionActive)
    : undefined;
  const activeGlobalSessionId = lastSessionsOpen
    ? (activeGlobalRow?.id ?? activeRemoteId ?? activeSessionId ?? null)
    : null;
  const globalRank = useSessionRankSignals(
    lastSessionsOpen ? (lastSessionsData?.rows ?? []) : [],
    unseenFinishedIds,
    activeGlobalSessionId,
    remoteBindings.shellFor,
  );
  // Each row with its owner: keyboard stepping crosses computers, selection stays on this copy.
  const sessionNavigationItems = navigationItemsOf(sessionRows);
  const sessionNavigationIds = ownNavigationIds(sessionNavigationItems, projectCopies);
  const sessionNavigationKey = sessionNavigationIds.join("\0");
  const listDisplay = useSessionListDisplay();
  const sessionOrderKey = sessionNavigationItems
    .map((item) => `${item.cwd}\0${item.id}`)
    .join("\u0001");
  // The workspace keeps this order in a ref for keyboard navigation between
  // sessions: an external sync that has to follow the committed list.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Syncs the committed session order into the workspace's keyboard-navigation ref.
  useEffect(() => {
    onSessionNavigationOrder?.(sessionNavigationItems);
  }, [onSessionNavigationOrder, sessionOrderKey]);
  const globalUnscopedSessions = lastSessionsOpen
    ? filterSessionsByQuery(
        filterSessionsByStatus(
          filterSessionsByTime(
            filterSessionsByHarness(
              filterAssistantManagedSessions(
                filterSessionsByArchive(
                  (lastSessionsData?.rows ?? []).filter((row) =>
                    isListedConversation(row, globalSessionFilters.showBackground),
                  ),
                  globalSessionFilters.showArchived,
                  // The Settled filter lists only settled sessions; otherwise they go on the shelf.
                ).filter(
                  (session) => !globalSessionFilters.showSettled || isGlobalSessionSettled(session),
                ),
                globalSessionFilters.assistantManaged,
              ),
              globalSessionFilters.hiddenHarnesses,
            ),
            globalSessionFilters.time,
            now,
          ),
          globalSessionFilters.status,
          busySessionIds,
          approvalSessionIds,
          unseenFinishedIds,
        ),
        deferredSearchQuery,
      )
    : EMPTY_SESSIONS;
  const globalScopedSessions = lastSessionsOpen
    ? filterSessionsByProjectScope(globalUnscopedSessions, expandedGlobalScopeKeys)
    : EMPTY_SESSIONS;
  // Remote owners whose settled marks are unread wait before pouring history into All sessions.
  const globalVisibleSessions =
    lastSessionsOpen &&
    !globalSessionFilters.showSettled &&
    !globalSessionFilters.showArchived &&
    !deferredSearchQuery.trim()
      ? holdBackUnknownSettled(
          globalScopedSessions,
          settledState,
          (session) =>
            !isRemoteProjectPath(session.cwd) ||
            !!session.pinned ||
            !!session.draft ||
            isGlobalSessionActive(session) ||
            busySessionIds.has(session.id) ||
            approvalSessionIds.has(session.id) ||
            globalRank.doneIds.has(session.id) ||
            globalRank.draftIds.has(session.id) ||
            Boolean(sessionWaits?.has(session.id)),
        )
      : globalScopedSessions;
  const globalHasProjectless =
    lastSessionsOpen && (lastSessionsData?.rows ?? []).some((row) => isProjectlessCwd(row.cwd));
  const hiddenActiveProject = (() => {
    if (!lastSessionsOpen || !activeScopedKeys.length || !activeSessionId) return null;
    const activeCwd = activeGlobalRow?.cwd ?? cwd;
    if (!activeCwd) return null;
    if (isProjectlessCwd(activeCwd)) {
      return activeScopedKeys.includes(PROJECTLESS_GROUP_KEY)
        ? null
        : { key: PROJECTLESS_GROUP_KEY, label: t("Standalone chats") };
    }
    const rowKey = projectKey(projectLinks.rowOf(activeCwd));
    if (activeScopedKeys.includes(rowKey)) return null;
    const entry = globalScopeEntries.get(rowKey);
    return entry ? { key: entry.project.key, label: entry.project.label } : null;
  })();
  const globalStateOf = (session: SessionSummary) => {
    const hasLocalDraft = !!session.draft || globalRank.draftIds.has(session.id);
    return sessionRowStatusKind({
      issue: session.issue,
      interrupted: session.interrupted,
      needsApproval: approvalSessionIds.has(session.id),
      busy: busySessionIds.has(session.id),
      wait: sessionWaits?.get(session.id),
      opening: false,
      done: globalRank.doneIds.has(session.id),
      draft: hasLocalDraft,
    });
  };
  const activeSnoozedIds = new Set(
    reminders
      .filter((reminder) => reminder.firedAt === null && reminder.dueAt > now)
      .map((reminder) => reminder.sessionId),
  );
  const isGlobalSessionSnoozed = (session: SessionSummary) =>
    activeSnoozedIds.size > 0 &&
    activeSnoozedIds.has(reminderSessionId(session)) &&
    !busySessionIds.has(session.id) &&
    !approvalSessionIds.has(session.id) &&
    session.issue !== "failed" &&
    session.issue !== "usage-limited" &&
    !session.interrupted;
  const isGlobalSessionWorking = (session: SessionSummary) =>
    (busySessionIds.has(session.id) || Boolean(sessionWaits?.has(session.id))) &&
    !approvalSessionIds.has(session.id) &&
    session.issue !== "failed" &&
    session.issue !== "usage-limited" &&
    !session.interrupted;
  const compareGlobalActive = sessionStatusOrder(approvalSessionIds, busySessionIds, {
    doneIds: globalRank.doneIds,
    draftIds: globalRank.draftIds,
    waitingIds: new Set(sessionWaits?.keys()),
    now,
  });
  const narrowedByClientFilters =
    activeScopedKeys.length > 0 ||
    globalSessionFilters.hiddenHarnesses.length > 0 ||
    globalSessionFilters.assistantManaged ||
    globalSessionFilters.showBackground ||
    globalSessionFilters.showSettled ||
    Object.values(globalSessionFilters.status).some(Boolean);
  const scopedCatalogTotals = (() => {
    if (!lastSessionsData?.catalog) return undefined;
    const projects = lastSessionsData.catalog.projects.filter(
      (project) => !expandedGlobalScopeKeys.size || expandedGlobalScopeKeys.has(project.key),
    );
    return narrowedByClientFilters
      ? {
          projects: projects.map((project) => ({ ...project, count: 0 })),
          settledCount: 0,
        }
      : { ...lastSessionsData.catalog, projects };
  })();
  const globalSections = buildGlobalSessionSections(
    globalVisibleSessions,
    globalListView,
    globalStateOf,
    globalSessionFilters.showSettled ? undefined : isGlobalSessionSettled,
    // Filters the catalog cannot apply natively keep its project headers but count loaded rows.
    scopedCatalogTotals,
    {
      isWorking: isGlobalSessionWorking,
      isSnoozed: isGlobalSessionSnoozed,
      sortActive: compareGlobalActive,
      now,
    },
  );
  const globalPaging = lastSessionsData?.catalog;
  const globalHasMore =
    globalSessionFilters.showSettled &&
    globalPaging?.segment("settled").status !== "done" &&
    Boolean(globalPaging?.settledCount);
  const lastSessionsSetQuery = lastSessionsData?.setQuery;
  const lastSessionsArchived = globalSessionFilters.showArchived;
  const lastSessionsQuerySince = globalSessionQuerySince(globalSessionFilters.time, now);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- hands the time window and title search to the App-owned native history source, which pages and refreshes outside React
  useEffect(() => {
    if (!lastSessionsOpen) return;
    lastSessionsSetQuery?.({
      since: lastSessionsQuerySince,
      title: deferredSearchQuery,
      archived: lastSessionsArchived,
    });
  }, [
    lastSessionsOpen,
    lastSessionsSetQuery,
    lastSessionsQuerySince,
    deferredSearchQuery,
    lastSessionsArchived,
  ]);
  const isGlobalSectionCollapsed = (key: string) =>
    key === "settled" ? settledCollapsed : globalListPrefs.collapsed.includes(key);
  const toggleGlobalSection = (key: string) => {
    if (key === "settled") {
      setSettledCollapsed(!settledCollapsed);
      return;
    }
    const collapsed = globalListPrefs.collapsed.includes(key)
      ? globalListPrefs.collapsed.filter((item) => item !== key)
      : [...globalListPrefs.collapsed, key];
    updateGlobalListPrefs({ ...globalListPrefs, collapsed });
  };
  const globalNavigationIds = globalSectionNavigationKeys(
    globalSections,
    globalListView,
    isGlobalSectionCollapsed,
    searchNarrowed,
  );
  const visibleGlobalJumpSessions = lastSessionsOpen
    ? visibleGlobalSections(
        globalSections,
        globalListView,
        isGlobalSectionCollapsed,
        searchNarrowed,
      ).flatMap(({ shown }) => shown)
    : EMPTY_SESSIONS;
  const jumpHintsVisible = useSessionJumpHints(lastSessionsOpen && tab === "sessions", (index) => {
    const target = visibleGlobalJumpSessions[index];
    if (target) onSelectListedSession?.(target.id, target.cwd, { keepOpen: true });
  });
  const quickSettleGlobalSession = (session: SessionSummary) => {
    if (session.draft || session.archived || crewManagedIndex.has(session.id)) return;
    if (isProjectPasswordLocked(session.cwd)) return;
    if (isRemoteProjectPath(session.cwd)) {
      let remoteTarget: ReturnType<typeof onResolveGlobalRemoteTarget>;
      try {
        remoteTarget = onResolveGlobalRemoteTarget(session);
      } catch (error) {
        toast.show({
          tone: "warning",
          message: t("Could not complete this action."),
          detail: errorText(error),
        });
        return;
      }
      const { target, listed, available } = remoteTarget;
      const view = globalRemoteView(session);
      const undo = view?.state === "settling" || isSettledSession(view, session.lastActivityAt);
      void remoteLifecycle
        .change(
          target.machineId,
          listed.id,
          undo,
          listed.status === "running" || !!listed.needsInput,
          () => {
            if (!available())
              throw new Error(t("Connect this project’s machine to load its sessions."));
          },
        )
        .catch((cause: unknown) => reportFailure(cause, { toast }).catch(() => {}));
      return;
    }
    const settled = isGlobalSessionSettled(session);
    const running = busySessionIds.has(session.id) || approvalSessionIds.has(session.id);
    void toggleLocalSessionSettle({
      session,
      running,
      settled,
      machineId: localLifecycleMachine,
      t,
    }).catch(() => {});
  };
  const runGlobalSettle = async (sessions: readonly SessionSummary[], undo = false) => {
    let firstError: unknown;
    const recordError = (cause: unknown) => {
      if (firstError == null) firstError = cause;
    };
    await Promise.all(
      sessions.map(async (session) => {
        if (isProjectPasswordLocked(session.cwd) || crewManagedIndex.has(session.id)) return;
        if (isRemoteProjectPath(session.cwd)) {
          let remoteTarget: ReturnType<typeof onResolveGlobalRemoteTarget>;
          try {
            remoteTarget = onResolveGlobalRemoteTarget(session);
          } catch (error) {
            recordError(error);
            return;
          }
          const { target, listed, available } = remoteTarget;
          const running = listed.status === "running" || Boolean(listed.needsInput);
          await remoteLifecycle
            .change(target.machineId, listed.id, undo, running, () => {
              if (!available())
                throw new Error(t("Connect this project’s machine to load its sessions."));
            })
            .catch(recordError);
          return;
        }
        const running = busySessionIds.has(session.id) || approvalSessionIds.has(session.id);
        await toggleLocalSessionSettle({
          session,
          running,
          settled: undo,
          machineId: localLifecycleMachine,
          t,
        });
      }),
    );
    if (firstError != null) await reportFailure(firstError, { toast }).catch(() => {});
  };
  const selectionNavigationIds = lastSessionsOpen ? globalNavigationIds : sessionNavigationIds;
  const runGlobalDelete = useSingleFlight(onGlobalActionFailure);
  function deleteGlobalSelection(keys: readonly string[]) {
    const selected = globalSessionsForActionKeys(globalVisibleSessions, keys);
    if (!selected.length || selected.some((session) => crewManagedIndex.has(session.id))) return;
    runGlobalDelete(async () => {
      if (selected.length === 1) {
        await runGlobalSessionAction(selected[0], "delete");
        return;
      }
      const writable = selected.filter((session) => !isProjectPasswordLocked(session.cwd));
      const targets = writable.filter((session) => !busyIdsRef.current.has(session.id));
      const skippedRunning = writable.length - targets.length;
      if (!targets.length) {
        if (skippedRunning)
          toast.show({
            tone: "warning",
            message:
              skippedRunning === 1
                ? t("1 running conversation was skipped.")
                : t("{p0} running conversations were skipped.", { p0: skippedRunning }),
          });
        return;
      }
      const confirmed = await confirmSessionDelete({
        count: targets.length,
        title:
          targets.length === 1
            ? sessionDisplayTitle(targets[0].title, targets[0].harness)
            : undefined,
        skippedRunning,
      });
      if (!confirmed) return;
      for (const session of targets)
        await runGlobalSessionAction(session, "delete", undefined, true).catch(
          onGlobalActionFailure,
        );
    });
  }

  const selection = useSessionSelection({
    scope: tab === "sessions" ? (lastSessionsOpen ? "last-sessions" : cwd) : null,
    navigationIds: selectionNavigationIds,
    navigationKey: lastSessionsOpen ? globalNavigationIds.join("\0") : sessionNavigationKey,
    canDelete: Boolean(onDeleteSession || onDeleteSessions),
    onDeleteSelected: lastSessionsOpen ? deleteGlobalSelection : undefined,
    onDismissMenu: onDismissSessionMenu,
    bulkDelete: {
      cwd,
      sessions: projectSessions,
      remoteProject,
      remote,
      hostProject,
      runningSessionIds: new Set([...listedBusySessionIds, ...listedApprovalSessionIds]),
      onDeleteLocalSessionNow,
      onDeleteSessions,
      onRemoteSessionDeleted,
    },
  });
  const closeSessionMenu = () => {
    onDismissSessionMenu();
    selection.endContextMenu();
  };
  const {
    selectedSessionIds,
    selectionMode,
    contextSelection,
    selectedOrderedIds,
    showBulkBar,
    deleting,
    deleteProgress,
    deleteNoticeError,
    deleteNoticeSuccess,
    deleteNoticeCwd,
    bulkNotice,
    dismissBulkNotice,
    bulkDeleteSessions,
  } = selection;
  const { captureListMotion, insertMotion: sessionInsertMotion } = useSessionListMotion(
    sessionsScrollRef,
    cwd,
    listedSessions,
  );
  const sessionHarnesses = harnessesInSessions(
    lastSessionsOpen ? (lastSessionsData?.rows ?? []) : projectSessions,
  );
  const narrowedByUser = searchNarrowed || filtersActive || activeScopedKeys.length > 0;
  const sessionFoldersRef = useRef(sessionFolders);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Native pointer listeners read the latest committed folders during a drag.
  useLayoutEffect(() => {
    sessionFoldersRef.current = sessionFolders;
  }, [sessionFolders]);
  const showProjectRail = Boolean(onSelectProject && onOpenProject);
  // Settings own the full window and provide their own workspace back button.
  const railVisible = showProjectRail && projectRailOpen && !settingsOpen;
  // Keep the full rail mounted after its first reveal so reopening does not
  // recreate every project row and restart their Git-stat subscriptions.
  const [railMounted, setRailMounted] = useState(railVisible);
  if (railVisible && !railMounted) setRailMounted(true);
  const compactRailVisible = compactProjectRail && showProjectRail && !railVisible && !settingsOpen;
  const inProject = looksLikeProject(cwd);
  const showSidebarFooter = !projectRailOpen;
  const openAccountSettings =
    onOpenSettings && onSelectSettingsSection
      ? () => {
          onOpenSettings();
          onSelectSettingsSection("account");
        }
      : undefined;
  const sidebarAvailable =
    !searchActive &&
    !inboxActive &&
    !notesActive &&
    !serversActive &&
    !tasksActive &&
    !socialActive &&
    !settingsOpen &&
    (inProject || cwd === "~" || lastSessionsOpen);
  const sidebarVisible = open && sidebarAvailable;
  // With the sidebar collapsed beside the compact rail, its tab shortcuts
  // open the sidebar temporarily until the user clicks away.
  const {
    drawerVisible,
    drawerRendered,
    drawerClosing,
    drawerRef,
    setDrawerOpen,
    projectNavigationAnchor,
    setProjectNavigationAnchor,
    closeProjectNavigationThen,
  } = useCompactRailDrawer({ compactRailVisible, open, sidebarAvailable });
  const panelOpen = open || drawerVisible;
  const gitStatuses = useGitFileStatuses(gitRoot, panelOpen && tab === "files");
  const { changeStats, changeScope, changeScopeLabel, includesNestedRepositories } =
    useCheckoutChangeStats({
      gitRoot,
      repositoryPaths,
      focus: focusedWorktree,
      active: panelOpen && sidebarAvailable && inProject,
    });

  // Reset project-owned state before paint when switching projects. Initialization already
  // loaded the preferences for the first project.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps project-owned folder state in step with the selected project before paint
  useLayoutEffect(() => {
    if (sessionStateCwd.current === cwd) return;
    sessionStateCwd.current = cwd;
    setSessionFolders(loadSessionFolders(cwd));
    setSessionOrder(loadSessionOrder(cwd));
    setPinnedSessionsCollapsed(loadPinnedSessionsCollapsed(cwd));
    setReminderSessionsCollapsed(loadReminderSessionsCollapsed(cwd));
    setRenamingFolderId(null);
    setFolderMenu(null);
    setSessionDrop(null);
  }, [cwd]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Clears pending folder-assignment markers when switching to another project.
  useEffect(() => {
    pendingFolderSessionIds.current.clear();
  }, [cwd]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Subscribes to folder store updates for the active project while mounted.
  useEffect(
    () =>
      subscribeSessionFolders(cwd, () => {
        setSessionFolders(loadSessionFolders(cwd));
        setSessionOrder(loadSessionOrder(cwd));
      }),
    [cwd],
  );
  useSessionOrganizationSync(cwd, copyKey);
  function folderSaveFailed() {
    if (sessionStateCwd.current === cwd) {
      setSessionFolders(loadSessionFolders(cwd));
      setSessionOrder(loadSessionOrder(cwd));
    }
    toast.dismiss("session-folder-undo");
    toast.show({ tone: "warning", message: t("Could not save changes") });
  }
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Listens to cross-window localStorage updates for project folder and order preferences.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith("bycoda.sessionFolders"))
        setSessionFolders(loadSessionFolders(cwd));
      if (
        event.key === null ||
        event.key === "bycoda.sessionOrder" ||
        event.key.startsWith("bycoda.sessionFolders.host.") ||
        event.key.startsWith("bycoda.sessionFolders.display:")
      )
        setSessionOrder(loadSessionOrder(cwd));
      if (event.key === null || event.key === "bycoda.pinnedSessionsCollapsed")
        setPinnedSessionsCollapsed(loadPinnedSessionsCollapsed(cwd));
      if (event.key === null || event.key === "bycoda.reminderSessionsCollapsed")
        setReminderSessionsCollapsed(loadReminderSessionsCollapsed(cwd));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [cwd]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Migrates folder session IDs from shell IDs to Host IDs in persistent storage once remote listings settle.
  useEffect(() => {
    if (nativeLayout(cwd) || pending || status === "error") return;
    if (remoteProject && !remote.loaded) return;
    const known = new Set(projectSessions.map((session) => session.id));
    const completedFolderSessions = new Map<string, string>();
    for (const session of remoteProject ? [] : openSessions) known.add(session.id);
    if (activeListedSessionId) known.add(activeListedSessionId);
    if (remoteProject && activeSessionId) known.add(activeSessionId);
    if (remoteProject) {
      for (const folder of sessionFolders) {
        for (const shellId of folder.sessionIds) {
          const hostId = remoteSessionFor(shellId);
          if (hostId && known.has(hostId)) completedFolderSessions.set(shellId, hostId);
        }
      }
    }
    for (const id of pendingFolderSessionIds.current) {
      known.add(id);
      const hostId = remoteProject ? remoteSessionFor(id) : undefined;
      if (hostId && known.has(hostId)) {
        completedFolderSessions.set(id, hostId);
        pendingFolderSessionIds.current.delete(id);
        continue;
      }
      if (
        projectSessions.some((session) => session.id === id) ||
        openSessions.some((session) => session.id === id)
      ) {
        pendingFolderSessionIds.current.delete(id);
      }
    }
    // This effect reruns for every committed folder snapshot, so it reads the
    // current state directly and persists once, outside a state updater.
    const migrated = completedFolderSessions.size
      ? sessionFolders.map((folder) => ({
          ...folder,
          sessionIds: folder.sessionIds.map((id) => completedFolderSessions.get(id) ?? id),
        }))
      : sessionFolders;
    // Session history may be partial. Absence from this view does not prove
    // deletion, so retain unknown IDs until an explicit operation removes them.
    const next = migrated;
    if (next === sessionFolders) return;
    setSessionFolders(next);
    // StrictMode replays this effect with the same snapshot. Storage already holding
    // the pruned value means the write and its cross-window event already happened.
    if (JSON.stringify(loadSessionFolders(cwd)) === JSON.stringify(next)) return;
    void saveSessionFolders(cwd, next).catch(folderSaveFailed);
  }, [
    activeListedSessionId,
    activeSessionId,
    cwd,
    openSessions,
    pending,
    projectSessions,
    remoteProject,
    remote.loaded,
    sessionFolders,
    status,
  ]);

  // Search belongs to the sessions tab: leaving it drops the query.
  const [sessionsTabShown, setSessionsTabShown] = useState(tab === "sessions");
  if (sessionsTabShown !== (tab === "sessions")) {
    setSessionsTabShown(tab === "sessions");
    if (tab !== "sessions") setSearchQuery("");
  }

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Dismisses open context menus when the sidebar scroll container scrolls.
  useEffect(() => {
    if (!sessionMenu && !globalSessionMenu && !folderMenu) return;
    const onScroll = () => {
      closeSessionMenu();
      setFolderMenu(null);
    };
    const scrollParent = sessionsScrollRef.current ?? window;
    scrollParent.addEventListener("scroll", onScroll, true);
    return () => scrollParent.removeEventListener("scroll", onScroll, true);
  }, [sessionMenu, globalSessionMenu, folderMenu]);

  const commitSessionFolders = (next: SessionFolder[], order?: SessionOrder) => {
    const displayed = { folders: sessionFoldersRef.current, order: sessionOrder };
    sessionFoldersRef.current = next;
    setSessionFolders(next);
    if (order) setSessionOrder(order);
    void saveSessionFolders(cwd, next, order, displayed).catch(folderSaveFailed);
  };

  const showFolderUndoToast = (
    message: string,
    snapshot: {
      folders: SessionFolder[];
      order?: SessionOrder;
      pinRevert?: { ids: string[]; pinned: boolean };
    },
  ) => {
    const expected = layoutSignature(loadSessionFolders(cwd), loadSessionOrder(cwd));
    toast.show({
      id: "session-folder-undo",
      tone: "info",
      message,
      action: {
        label: t("Undo"),
        onClick: () => {
          if (
            sessionStateCwd.current !== cwd ||
            layoutSignature(loadSessionFolders(cwd), loadSessionOrder(cwd)) !== expected
          ) {
            folderSaveFailed();
            return;
          }
          captureListMotion();
          commitSessionFolders(snapshot.folders, snapshot.order);
          if (snapshot.pinRevert && snapshot.pinRevert.ids.length > 0) {
            pinSessions(snapshot.pinRevert.ids, snapshot.pinRevert.pinned);
          }
          toast.dismiss("session-folder-undo");
        },
      },
    });
  };

  const onSpringOpenFolder = (folderId: string) => {
    const current = sessionFoldersRef.current;
    const next = setFolderCollapsed(current, folderId, false);
    if (next !== current) commitSessionFolders(next);
  };

  const onNewInFolder = (folderId: string) => {
    const sessionId = onNew?.();
    if (!sessionId) return;
    setSearchQuery("");
    if (nativeLayout(cwd)) {
      try {
        onSpringOpenFolder(folderId);
        queueFolderDraft(cwd, sessionId, folderId);
      } catch {
        folderSaveFailed();
      }
      return;
    }
    pendingFolderSessionIds.current.add(sessionId);
    commitSessionFolders(
      setFolderCollapsed(
        addSessionToFolder(sessionFoldersRef.current, folderId, sessionId),
        folderId,
        false,
      ),
    );
  };

  const globalActionMenu = lastSessionsOpen && !!globalMenuSession;
  const globalMenuKeys = globalActionMenu
    ? orderedSessionActionIds(
        globalSessionKey(globalMenuSession),
        selectedSessionIds,
        globalNavigationIds,
      )
    : [];
  const menuSessionIds = sessionMenu
    ? orderedSessionActionIds(sessionMenu.sessionId, selectedSessionIds, sessionNavigationIds)
    : [];
  const menuSessions = globalActionMenu
    ? globalSessionsForActionKeys(globalVisibleSessions, globalMenuKeys)
    : sessionsForActionIds(listedSessions, menuSessionIds);
  const menuIdSet = new Set(
    globalActionMenu ? menuSessions.map((session) => session.id) : menuSessionIds,
  );
  const multipleMenuSessions = (globalActionMenu ? globalMenuKeys : menuSessionIds).length > 1;
  // The pull request the menu session's badge shows can be watched when it is open and unwatched;
  // the project's links read is the one the session rows already share.
  const menuLinkSession = !globalActionMenu && !multipleMenuSessions ? menuSessions[0] : undefined;
  const menuPullRequests = useProjectPullRequestSummaries(
    menuLinkSession?.cwd,
    menuLinkSession?.linkedWorkItem?.kind === "pr",
  );
  const menuPullRequest = menuLinkSession
    ? sessionBadgeItem({
        linkedWorkItem: menuLinkSession.linkedWorkItem,
        // Links name Host sessions; a remote tab reads the session it is bound to.
        pullRequests: menuPullRequests.get(
          remoteBindings.sessionFor(menuLinkSession.id) ?? menuLinkSession.id,
        ),
      })?.pullRequest
    : undefined;
  const watchablePullRequest =
    menuPullRequest && !menuPullRequest.watching && (menuPullRequest.state ?? "open") === "open"
      ? menuPullRequest
      : undefined;
  const menuTitlePending =
    !!menuSessions[0] && !!titleActions[globalSessionKey(menuSessions[0])]?.pending;
  // Conversations a live crew runs are archived, deleted and stopped from Crews only.
  const settleLabels = {
    settle: t("Settle"),
    unsettle: t("Un-settle"),
    cancelSettle: t("Cancel settle"),
  };
  const batchSettleCommands = (sessions: readonly SessionSummary[]) =>
    buildBatchSettleCommands(sessions, {
      canSettle: canSettleProjectSession,
      stateOf: projectSessionLifecycleState,
      run: runProjectSettle,
      labels: settleLabels,
    });
  const batchGlobalSettleCommands = (sessions: readonly SessionSummary[]) =>
    buildBatchSettleCommands(sessions, {
      canSettle: canSettleGlobalSession,
      stateOf: globalSessionLifecycleState,
      run: runGlobalSettle,
      labels: settleLabels,
    });
  const menuBatchSettle = multipleMenuSessions
    ? globalActionMenu
      ? batchGlobalSettleCommands(menuSessions)
      : batchSettleCommands(menuSessions)
    : {};
  const menuSingleSettle =
    !globalActionMenu && !multipleMenuSessions
      ? menuSessions[0] && projectSettleCommand(menuSessions[0])
      : undefined;
  const menuSingleSettleLabel = multipleMenuSessions
    ? undefined
    : globalActionMenu
      ? remoteMenuSession
        ? remoteMenuView?.state === "settling"
          ? t("Cancel settle")
          : remoteMenuUndo
            ? t("Un-settle")
            : t("Settle")
        : globalSettle.label
      : menuSingleSettle?.label;
  const menuCrewManaged = [...menuIdSet].some((id) => crewManagedIndex.has(id));
  const reminderRows = globalMenuSession && !globalActionMenu ? [globalMenuSession] : menuSessions;
  const menuReminderIds = new Set(reminderRows.map(reminderSessionId));
  const menuReminders = new Map<number, string[]>();
  for (const { sessionId, dueAt } of reminders) {
    if (!menuReminderIds.has(sessionId)) continue;
    const ids = menuReminders.get(dueAt) ?? [];
    ids.push(sessionId);
    menuReminders.set(dueAt, ids);
  }
  const menuReminderTimes = [...menuReminders.keys()];
  const allMenuSessionsPinned =
    menuSessions.length > 0 && menuSessions.every((session) => session.pinned);
  const allMenuSessionsArchived =
    menuSessions.length > 0 && menuSessions.every((session) => session.archived);
  const canRenameGlobal = (session: SessionSummary) =>
    (isRemoteProjectPath(session.cwd) || !!onRenameLocalSession) && !awaitsFirstSend(session);
  const canPinGlobal = (session: SessionSummary) =>
    // This computer's projectless conversations pin natively; another machine's do not yet.
    (session.cwd === "~" || !isProjectlessCwd(session.cwd)) &&
    (isRemoteProjectPath(session.cwd) || !!onPinLocalSession);
  const canLinkGlobal = remoteMenuSession || !!onSetLocalSessionLinkedWorkItem;
  const reminderMenuOpen = !!sessionMenu || !!globalMenuSession;
  const reminderSupportState = useRemindersSupport(reminderRows, reminderMenuOpen);
  const canRemind = reminderSupportState === "supported";
  const menuSessionFolder =
    menuSessionIds.length === 1 ? folderContaining(sessionFolders, menuSessionIds[0]) : undefined;
  const canRemoveMenuSessionsFromFolders = multipleMenuSessions
    ? sessionFolders.some((folder) => folder.sessionIds.some((id) => menuIdSet.has(id)))
    : !!menuSessionFolder;
  const organizable = canOrganizeSessions(cwd);
  const menuFolder = folderMenu
    ? sessionFolders.find((folder) => folder.id === folderMenu.folderId)
    : undefined;
  const folderMenuItems: ExplorerMenuItem[] = !folderMenu
    ? EMPTY_MENU_ITEMS
    : [
        ...(onNew
          ? [
              {
                kind: "item" as const,
                id: "new-session",
                label: t("New session"),
                icon: <NewSession className="icon-sm" strokeWidth={1.5} />,
              },
            ]
          : []),
        {
          kind: "item",
          id: "rename",
          label: t("Rename"),
          icon: <Pencil className="icon-sm" strokeWidth={1.5} />,
          shortcut: "F2",
        },
        ...(menuFolder?.parentId
          ? [
              {
                kind: "item" as const,
                id: "move-out",
                label: t("Move out of folder"),
                icon: <ArrowUp className="icon-sm" strokeWidth={1.5} />,
              },
            ]
          : menuFolder
            ? [
                {
                  kind: "item" as const,
                  id: "pin-folder",
                  label: menuFolder.pinned ? t("Unpin") : t("Pin"),
                  icon: menuFolder.pinned ? (
                    <PinOff className="icon-sm" strokeWidth={1.5} />
                  ) : (
                    <Pin className="icon-sm" strokeWidth={1.5} />
                  ),
                },
              ]
            : []),
        { kind: "sep" },
        {
          kind: "item",
          id: "ungroup",
          label: t("Ungroup"),
          icon: <Ungroup className="icon-sm" strokeWidth={1.5} />,
        },
      ];
  const reminderPresets = useSidebarReminderPresets(reminderMenuOpen);
  const reminderUnavailableDescription =
    reminderSupportState === "pending"
      ? t("Checking…")
      : reminderSupportState === "unsupported"
        ? t("Host update required")
        : reminderSupportState === "disconnected"
          ? t("Offline")
          : undefined;
  const reminderItem: ExplorerMenuItem = {
    kind: "item",
    id: "reminder",
    label: t("Remind me"),
    icon: <Clock className="icon-sm" strokeWidth={1.5} />,
    disabled: !onSetReminders || !canRemind,
    description: !canRemind ? reminderUnavailableDescription : undefined,
    submenu: reminderPresets,
  };
  const cancelReminderItems: ExplorerMenuItem[] =
    onCancelReminders && menuReminderTimes.length && canRemind
      ? [
          {
            kind: "item",
            id: "reminder:cancel",
            label: t("Cancel reminder"),
            icon: <BellOff className="icon-sm" strokeWidth={1.5} />,
            description:
              menuReminderTimes.length === 1
                ? formatReminderTimeWith(menuReminderTimes[0], format.formatDate)
                : "Multiple reminder times",
          },
          { kind: "sep" },
        ]
      : [];
  const singleSettleIcon = (label: string) =>
    label === settleLabels.cancelSettle ? (
      <X className="icon-sm" strokeWidth={1.5} />
    ) : label === settleLabels.unsettle ? (
      <Undo2 className="icon-sm" strokeWidth={1.5} />
    ) : (
      <CheckCheck className="icon-sm" strokeWidth={1.5} />
    );
  const sessionMenuItems: ExplorerMenuItem[] =
    !sessionMenu && !globalActionMenu
      ? EMPTY_MENU_ITEMS
      : [
          ...(multipleMenuSessions
            ? [
                ...(menuBatchSettle.settle
                  ? [
                      {
                        kind: "item" as const,
                        id: "settle",
                        label: menuBatchSettle.settle.label,
                        icon: <CheckCheck className="icon-sm" strokeWidth={1.5} />,
                      },
                    ]
                  : []),
                ...(menuBatchSettle.unsettle
                  ? [
                      {
                        kind: "item" as const,
                        id: "unsettle",
                        label: menuBatchSettle.unsettle.label,
                        icon: <Undo2 className="icon-sm" strokeWidth={1.5} />,
                      },
                    ]
                  : []),
              ]
            : menuSingleSettleLabel
              ? [
                  {
                    kind: "item" as const,
                    id: "settle",
                    label: menuSingleSettleLabel,
                    icon: singleSettleIcon(menuSingleSettleLabel),
                  },
                ]
              : []),
          ...cancelReminderItems,
          ...((
            globalActionMenu
              ? menuSessions.length > 0 && menuSessions.every(canPinGlobal)
              : onPinSession || onPinSessions
          )
            ? [
                {
                  kind: "item" as const,
                  id: "pin",
                  label: allMenuSessionsPinned ? t("Unpin") : t("Pin"),
                  icon: allMenuSessionsPinned ? (
                    <PinOff className="icon-sm" strokeWidth={1.5} />
                  ) : (
                    <Pin className="icon-sm" strokeWidth={1.5} />
                  ),
                },
              ]
            : []),
          ...(!globalActionMenu && multipleMenuSessions && onOpenSessionsSideBySide
            ? [
                {
                  kind: "item" as const,
                  id: "side-by-side",
                  disabled: menuSessions.length > SIDE_BY_SIDE_LIMIT,
                  description:
                    menuSessions.length > SIDE_BY_SIDE_LIMIT
                      ? t("Select at most {p0} sessions to open side by side.", {
                          p0: SIDE_BY_SIDE_LIMIT,
                        })
                      : undefined,
                  label: t("Open Side by Side"),
                  icon: <SplitSquare className="icon-sm" strokeWidth={1.5} />,
                },
              ]
            : []),
          ...(!multipleMenuSessions &&
          (globalActionMenu
            ? canRenameGlobal(globalMenuSession)
            : onRenameSession && !(menuSessions[0] && awaitsFirstSend(menuSessions[0])))
            ? [
                {
                  kind: "item" as const,
                  id: "rename",
                  disabled: menuTitlePending,
                  label: t("Rename"),
                  icon: <Pencil className="icon-sm" strokeWidth={1.5} />,
                  shortcut: "F2",
                },
              ]
            : []),
          ...(!multipleMenuSessions && onRegenerateSessionTitle
            ? [
                {
                  kind: "item" as const,
                  id: "regenerate-title",
                  label: t("Regenerate title"),
                  icon: <Sparkles className="icon-sm" strokeWidth={1.5} />,
                  disabled: menuTitlePending,
                },
              ]
            : []),
          ...(!multipleMenuSessions
            ? [
                {
                  kind: "item" as const,
                  id: "copy",
                  label: t("Copy"),
                  icon: <Copy className="icon-sm" strokeWidth={1.5} />,
                  submenu: [
                    {
                      kind: "item" as const,
                      id: "copy-harness-session-id",
                      label: t("Harness session ID"),
                      icon: <Bot className="icon-sm" strokeWidth={1.5} />,
                      disabled: !menuSessions[0]?.providerSessionId,
                    },
                    {
                      kind: "item" as const,
                      id: "copy-bycoda-session-id",
                      label: t("{p0} session ID", { p0: PRODUCT_IDENTITY.displayName }),
                      icon: <Copy className="icon-sm" strokeWidth={1.5} />,
                    },
                    ...(!(globalActionMenu ? remoteMenuSession : remoteProject)
                      ? [
                          {
                            kind: "item" as const,
                            id: "copy-session-link",
                            label: t("Copy session link"),
                            icon: <Link2 className="icon-sm" strokeWidth={1.5} />,
                            disabled: !!referenceCopy?.pending,
                            description:
                              referenceCopy?.id === "copy-session-link"
                                ? referenceCopy.pending
                                  ? t("Loading…")
                                  : (referenceCopy.error ??
                                    (referenceCopy.copied ? t("Copied") : undefined))
                                : undefined,
                          },
                          {
                            kind: "item" as const,
                            id: "copy-session-markdown",
                            label: t("Copy Markdown reference"),
                            icon: <FileScript className="icon-sm" strokeWidth={1.5} />,
                            disabled: !!referenceCopy?.pending,
                            description:
                              referenceCopy?.id === "copy-session-markdown"
                                ? referenceCopy.pending
                                  ? t("Loading…")
                                  : (referenceCopy.error ??
                                    (referenceCopy.copied ? t("Copied") : undefined))
                                : undefined,
                          },
                        ]
                      : []),
                  ],
                },
              ]
            : []),
          ...(!multipleMenuSessions &&
          (globalActionMenu ? canLinkGlobal : onSetSessionLinkedWorkItem)
            ? [
                {
                  kind: "item" as const,
                  id: "link-work-item",
                  label: menuSessions[0]?.linkedWorkItem
                    ? `${t("Edit GitHub link")}…`
                    : `${t("Link GitHub issue or PR")}…`,
                  icon: <Link2 className="icon-sm" strokeWidth={1.5} />,
                },
              ]
            : []),
          ...(watchablePullRequest
            ? [
                {
                  kind: "item" as const,
                  id: "watch-pull-request",
                  label: t("Watch pull request #{p0}", { p0: watchablePullRequest.number }),
                  description: t("Wake this chat when the checks finish"),
                  icon: <Eye className="icon-sm" strokeWidth={1.5} />,
                },
              ]
            : []),
          reminderItem,
          ...(!multipleMenuSessions && !selectionMode
            ? [
                {
                  kind: "item" as const,
                  id: "select",
                  label: t("Select"),
                  icon: <CheckList className="icon-sm" strokeWidth={1.5} />,
                },
              ]
            : []),
          ...(!globalActionMenu && organizable
            ? [
                { kind: "sep" as const },
                {
                  kind: "item" as const,
                  id: "folder-new",
                  label: t("New folder"),
                  icon: <FolderPlus className="icon-sm" strokeWidth={1.5} />,
                },
              ]
            : []),
          ...(!globalActionMenu && organizable && sessionFolders.length > 0
            ? [
                {
                  kind: "item" as const,
                  id: "folder-add",
                  label: t("Add to"),
                  icon: <FolderOpen className="icon-sm" strokeWidth={1.5} />,
                  submenuSearch: { placeholder: t("Search folders"), emptyLabel: t("No results") },
                  submenu: sessionFolders.map((folder) => {
                    const members = new Set(folder.sessionIds);
                    return {
                      kind: "item" as const,
                      id: `folder-add:${folder.id}`,
                      label: folder.name,
                      icon: <Folder className="icon-sm" strokeWidth={1.5} />,
                      checked:
                        menuIdSet.size > 0 &&
                        menuIdSet.size <= members.size &&
                        menuSessionIds.every((id) => members.has(id)),
                    };
                  }),
                },
              ]
            : []),
          ...(!globalActionMenu && organizable && canRemoveMenuSessionsFromFolders
            ? [
                {
                  kind: "item" as const,
                  id: "folder-remove",
                  label: multipleMenuSessions ? t("Remove from folders") : t("Remove from folder"),
                  icon: <Ungroup className="icon-sm" strokeWidth={1.5} />,
                },
              ]
            : []),
          ...(globalActionMenu ||
          onArchiveSession ||
          onArchiveSessions ||
          onDeleteSession ||
          onDeleteSessions
            ? [
                { kind: "sep" as const },
                ...(globalActionMenu || onArchiveSession || onArchiveSessions
                  ? [
                      {
                        kind: "item" as const,
                        id: "archive",
                        label: allMenuSessionsArchived ? t("Unarchive") : t("Archive"),
                        icon: allMenuSessionsArchived ? (
                          <RotateCcw className="icon-sm" strokeWidth={1.5} />
                        ) : (
                          <Archive className="icon-sm" strokeWidth={1.5} />
                        ),
                        disabled: menuCrewManaged,
                        title: menuCrewManaged ? t("Managed from Crews") : undefined,
                      },
                    ]
                  : []),
                ...(globalActionMenu || onDeleteSession || onDeleteSessions
                  ? [
                      {
                        kind: "item" as const,
                        id: "delete",
                        label: t("Delete"),
                        icon: <Trash2 className="icon-sm" strokeWidth={1.5} />,
                        shortcut: globalActionMenu ? undefined : "⌫",
                        danger: true,
                        disabled: menuCrewManaged,
                        title: menuCrewManaged ? t("Managed from Crews") : undefined,
                      },
                    ]
                  : []),
              ]
            : []),
        ];

  const onSessionContextMenu = (sessionId: string, e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    selection.beginContextMenu(sessionId);
    referenceCopyRequest.current++;
    setReferenceCopy(null);
    setFolderMenu(null);
    setSessionMenu({ x: e.clientX, y: e.clientY, sessionId });
  };

  const onFolderContextMenu = (folderId: string, e: ReactMouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setSessionMenu(null);
    setFolderMenu({ x: e.clientX, y: e.clientY, folderId });
  };
  // The header's `…` (and the context-menu key) open the same menu under the control.
  const openFolderMenuAt = (folderId: string, anchor: HTMLElement) => {
    if (folderMenu?.folderId === folderId) {
      setFolderMenu(null);
      return;
    }
    const rect = anchor.getBoundingClientRect();
    setSessionMenu(null);
    // Right-aligned to the action, like the filter menu; the menu keeps itself on screen.
    setFolderMenu({ x: Math.max(4, rect.right - 260), y: rect.bottom + 2, folderId });
  };

  const pickReminder = (id: string) => {
    if (!canRemind || reminderRows.some((row) => isProjectLocked(row.cwd))) return;
    if (id === "reminder:cancel") {
      for (const [dueAt, ids] of menuReminders) onCancelReminders?.(ids, dueAt);
      return;
    }
    const dueAt = reminderTime(id);
    if (dueAt == null) return;
    if (!globalActionMenu) {
      setReminderSessionsCollapsed(false);
      saveReminderSessionsCollapsed(cwd, false);
    }
    onSetReminders?.([...menuReminderIds], dueAt);
  };
  const onPickCopySessionMenu = (id: string) => {
    setGlobalSessionMenu(null);
    if (!globalMenuSession || isProjectPasswordLocked(globalMenuSession.cwd)) return;
    if (id.startsWith("reminder:")) return pickReminder(id);
    if (id === "settle" || id === "archive" || id === "delete")
      void runGlobalSessionAction(globalMenuSession, id).catch(() => {});
  };

  const onSessionMenuPick = (id: string) => {
    if (!sessionMenu && !globalActionMenu) return;
    if (globalActionMenu && menuSessions.some((session) => isProjectPasswordLocked(session.cwd))) {
      closeSessionMenu();
      return;
    }
    if (id === "settle") {
      closeSessionMenu();
      if (globalActionMenu && !multipleMenuSessions)
        void runGlobalSessionAction(globalMenuSession, "settle").catch(() => {});
      else if (multipleMenuSessions) void menuBatchSettle.settle?.run().catch(() => {});
      else void menuSingleSettle?.run().catch(() => {});
      return;
    }
    if (id === "unsettle") {
      closeSessionMenu();
      void menuBatchSettle.unsettle?.run().catch(() => {});
      return;
    }
    const sessionId = globalActionMenu ? globalMenuSession.id : sessionMenu!.sessionId;
    const sessionIds = globalActionMenu ? [...menuIdSet] : menuSessionIds;
    const providerSessionId = menuSessions[0]?.providerSessionId;
    const archived = allMenuSessionsArchived;
    const pinned = allMenuSessionsPinned;
    if (id === "copy-session-link" || id === "copy-session-markdown") {
      if (referenceCopy?.pending || (globalActionMenu ? remoteMenuSession : remoteProject)) return;
      const request = ++referenceCopyRequest.current;
      const session = menuSessions[0];
      if (!session) return;
      setReferenceCopy({ id, pending: true });
      void localReferenceForSession(session)
        .then(async (locator) => {
          if (request !== referenceCopyRequest.current) return;
          const fields = localSessionLinkFields(locator, session.title);
          await copyText(id === "copy-session-link" ? fields.link : fields.markdownReference);
          if (request === referenceCopyRequest.current)
            setReferenceCopy({ id, pending: false, copied: true });
        })
        .catch((error) => {
          console.warn("Session reference copy failed", error);
          if (request === referenceCopyRequest.current)
            setReferenceCopy({
              id,
              pending: false,
              error: t("Could not copy. Try again."),
            });
        });
      return;
    }
    closeSessionMenu();
    if (id === "select") {
      selection.startSelecting(globalActionMenu ? globalSessionKey(globalMenuSession) : sessionId);
      return;
    }
    if (id.startsWith("reminder:")) return pickReminder(id);
    if (id === "pin") {
      if (globalActionMenu) pinGlobalSessions(menuSessions, !pinned);
      else pinSessions(sessionIds, !pinned);
      return;
    }
    if (id === "side-by-side") {
      onOpenSessionsSideBySide?.(sessionIds);
      return;
    }
    if (id === "rename") {
      if (globalActionMenu) setRenamingGlobalKey(globalSessionKey(globalMenuSession));
      else setRenamingSessionId(sessionId);
      return;
    }
    if (id === "regenerate-title") {
      const session = globalActionMenu
        ? globalMenuSession
        : listedSessions.find((entry) => entry.id === sessionId);
      if (session) void regenerateTitle(session).catch(() => {});
      return;
    }
    if (id === "copy-harness-session-id" || id === "copy-bycoda-session-id") {
      const value = id === "copy-harness-session-id" ? providerSessionId : sessionId;
      if (value) {
        void copyText(value).catch(() => {
          setCopyIdFailure({ value });
        });
      }
      return;
    }
    if (id === "link-work-item") {
      if (menuSessions[0])
        setLinkingSession({ session: menuSessions[0], global: globalActionMenu });
      return;
    }
    if (id === "watch-pull-request") {
      if (menuLinkSession && watchablePullRequest && queryClient)
        void setPullRequestWatch(queryClient, {
          cwd: menuLinkSession.cwd,
          linkId: watchablePullRequest.linkId,
          watching: true,
        }).catch((error: unknown) =>
          onGlobalActionFailure(new Error(pullRequestErrorMessage(error))),
        );
      return;
    }
    if (globalActionMenu) {
      if (id === "archive") archiveGlobalSessions(menuSessions, !archived);
      if (id === "delete") deleteGlobalSelection(globalMenuKeys);
      return;
    }
    if (id.startsWith("folder-") && !organizable) return;
    if (id === "folder-new") {
      const before = sessionFolders;
      const { folders, id: createdId } = createFolderWithSessions(before, sessionIds);
      if (!createdId) return;
      const created = folders.find((entry) => entry.id === createdId);
      commitSessionFolders(folders);
      setRenamingFolderId(createdId);
      if (created)
        showFolderUndoToast(t("Created “{p0}”", { p0: created.name }), { folders: before });
      return;
    }
    if (id.startsWith("folder-add:")) {
      const folderId = id.slice("folder-add:".length);
      const before = sessionFolders;
      const folders = sessionIds.reduce(
        (current, id) => addSessionToFolder(current, folderId, id),
        before,
      );
      const next = setFolderCollapsed(folders, folderId, false);
      if (next === before) return;
      commitSessionFolders(next);
      const dest = next.find((entry) => entry.id === folderId);
      if (dest) showFolderUndoToast(t("Moved to “{p0}”", { p0: dest.name }), { folders: before });
      return;
    }
    if (id === "folder-remove") {
      const before = sessionFolders;
      const next = sessionIds.reduce((current, id) => removeSessionFromFolder(current, id), before);
      if (next === before) return;
      commitSessionFolders(next);
      showFolderUndoToast(t("Removed from folder"), { folders: before });
      return;
    }
    if (id === "archive") {
      archiveSessions(sessionIds, !archived);
      return;
    }
    if (id === "delete") {
      if (!remoteProject && !onDeleteLocalSessionNow && sessionIds.length === 1) {
        onDeleteSession?.(sessionIds[0]);
        return;
      }
      void bulkDeleteSessions(sessionIds);
    }
  };

  const archiveSessions = (sessionIds: readonly string[], archived: boolean) => {
    if (sessionIds.length > 1 && onArchiveSessions) {
      onArchiveSessions(sessionIds, archived);
    } else {
      for (const id of sessionIds) onArchiveSession?.(id, archived);
    }
  };

  const pinSessions = (sessionIds: readonly string[], pinned: boolean) => {
    if (sessionIds.length > 1 && onPinSessions) {
      onPinSessions(sessionIds, pinned);
    } else {
      for (const id of sessionIds) onPinSession?.(id, pinned);
    }
  };

  function pinGlobalSessions(sessions: SessionSummary[], pinned: boolean) {
    for (const session of sessions) {
      if (isProjectPasswordLocked(session.cwd)) continue;
      if (isRemoteProjectPath(session.cwd)) {
        void changeGlobalMetadata(session, { pinned }).catch(onGlobalActionFailure);
      } else {
        onPinLocalSession?.(session.id, pinned);
      }
    }
  }

  function archiveGlobalSessions(sessions: readonly SessionSummary[], archived: boolean) {
    for (const session of sessions)
      void runGlobalSessionAction(session, "archive", archived).catch(onGlobalActionFailure);
  }

  // The bar acts on the selection in list order, like the context menu.
  const selectedSessions = selectedSessionIds.size
    ? lastSessionsOpen
      ? globalVisibleSessions.filter((session) => selectedSessionIds.has(globalSessionKey(session)))
      : listedSessions.filter((session) => selectedSessionIds.has(session.id))
    : EMPTY_SESSIONS;
  const selectedCrewManaged = lastSessionsOpen
    ? selectedSessions.some(({ id }) => crewManagedIndex.has(id))
    : [...selectedSessionIds].some((id) => crewManagedIndex.has(id));
  const selectedBulkSettle =
    selectedSessions.length > 0 && !contextSelection
      ? lastSessionsOpen
        ? batchGlobalSettleCommands(selectedSessions)
        : batchSettleCommands(selectedSessions)
      : {};
  const selectedCardSettle = (session: SessionSummary): SessionSettleCommand | undefined => {
    if (selectedSessions.length <= 1 || contextSelection) return undefined;
    const key = lastSessionsOpen ? globalSessionKey(session) : session.id;
    if (!selectedSessionIds.has(key)) return undefined;
    const state = lastSessionsOpen
      ? globalSessionLifecycleState(session)
      : projectSessionLifecycleState(session);
    return state === "active"
      ? (selectedBulkSettle.settle ?? selectedBulkSettle.unsettle)
      : (selectedBulkSettle.unsettle ?? selectedBulkSettle.settle);
  };
  const allSelectedArchived =
    selectedSessions.length > 0 && selectedSessions.every((session) => session.archived);
  const allSelectedPinned =
    selectedSessions.length > 0 && selectedSessions.every((session) => session.pinned);
  const selectAllListedSessions = selection.selectAll;
  const clearSessionSelection = selection.clear;

  const onFolderMenuPick = (id: string) => {
    if (!folderMenu) return;
    const folderId = folderMenu.folderId;
    setFolderMenu(null);
    if (id === "new-session") {
      onNewInFolder(folderId);
      return;
    }
    if (id === "rename") {
      setRenamingFolderId(folderId);
      return;
    }
    if (id === "move-out") {
      const before = sessionFolders;
      const folder = before.find((entry) => entry.id === folderId);
      const next = moveFolderOut(before, folderId);
      if (next === before) return;
      commitSessionFolders(next);
      if (folder) showFolderUndoToast(t("Moved “{p0}”", { p0: folder.name }), { folders: before });
      return;
    }
    if (id === "pin-folder") {
      const before = sessionFolders;
      const folder = before.find((entry) => entry.id === folderId);
      if (!folder) return;
      const next = setFolderPinned(before, folderId, !folder.pinned);
      if (next === before) return;
      commitSessionFolders(next);
      showFolderUndoToast(t("Moved “{p0}”", { p0: folder.name }), { folders: before });
      return;
    }
    if (id === "ungroup") {
      const before = sessionFolders;
      const folder = before.find((entry) => entry.id === folderId);
      const next = dissolveFolder(before, folderId);
      if (next === before) return;
      commitSessionFolders(next);
      if (folder)
        showFolderUndoToast(t("Ungrouped “{p0}”", { p0: folder.name }), { folders: before });
    }
  };

  const summaryById = new Map(listedSessions.map((session) => [session.id, session]));
  const byRecency = (a: string, b: string) => {
    const left = summaryById.get(a);
    const right = summaryById.get(b);
    if (left && right) return compareSessionSummaries(left, right);
    return left ? -1 : right ? 1 : 0;
  };
  // A folder's rows as shown: by hand once arranged, by recency until then.
  const folderMemberIds = (folder: SessionFolder) =>
    folder.ordered ? folder.sessionIds : [...folder.sessionIds].sort(byRecency);
  // The whole list, including rows a filter or search hides right now.
  const orderListIds = (list: SessionOrderList) =>
    applySessionOrder(
      ungroupedSessions([...listedSessions].sort(compareSessionSummaries), sessionFolders).filter(
        (session) =>
          !reminderIds.has(reminderSessionId(session)) && !!session.pinned === (list === "pinned"),
      ),
      sessionOrder[list],
    ).map((session) => session.id);

  const onSessionListDrop = (draggedId: string, target: SessionListDropTarget) => {
    // A selected card carries the whole selection along.
    const dragged =
      selectedSessionIds.has(draggedId) && !contextSelection ? selectedOrderedIds : [draggedId];
    if ((target.kind === "insert" || target.kind === "session") && dragged.includes(target.id)) {
      return;
    }
    const beforeFolders = sessionFolders;
    const beforeOrder = sessionOrder;
    let folders = beforeFolders;
    let order = beforeOrder;
    let pinTo: boolean | null = null;
    let createdId = "";
    let undoMessage = "";
    if (target.kind === "session") {
      const host = folderContaining(beforeFolders, target.id);
      if (host && folderDepth(beforeFolders, host.id) >= MAX_FOLDER_DEPTH) {
        folders = arrangeFolderSessions(
          folders,
          host.id,
          moveIdsInOrder(folderMemberIds(host), dragged, target.id, "after"),
        );
      } else {
        const created = createFolderWithSessions(folders, [target.id, ...dragged], undefined, {
          parentId: host?.id,
          pinned: !host && !!summaryById.get(target.id)?.pinned,
        });
        folders = created.folders;
        createdId = created.id;
        const folder = folders.find((entry) => entry.id === createdId);
        if (folder) undoMessage = t("Created “{p0}”", { p0: folder.name });
      }
    } else if (target.kind === "folder") {
      const host = beforeFolders.find((folder) => folder.id === target.id);
      if (!host) return;
      folders = arrangeFolderSessions(folders, host.id, [
        ...folderMemberIds(host).filter((id) => !dragged.includes(id)),
        ...dragged,
      ]);
      if (!host.ordered) {
        folders = folders.map((folder) =>
          folder.id === host.id ? { ...folder, ordered: undefined } : folder,
        );
      }
      undoMessage = t("Moved to “{p0}”", { p0: host.name });
    } else if (target.kind === "pinned") {
      folders = removeSessionsFromFolders(folders, dragged);
      pinTo = true;
      undoMessage = t("Moved to “{p0}”", { p0: t("Pinned") });
    } else if (target.kind === "ungroup") {
      folders = removeSessionsFromFolders(folders, dragged);
      undoMessage = t("Removed from folder");
    } else {
      const host = folderContaining(beforeFolders, target.id);
      if (host) {
        folders = arrangeFolderSessions(
          folders,
          host.id,
          moveIdsInOrder(folderMemberIds(host), dragged, target.id, target.place),
        );
      } else {
        // Loose rows always sort by recency; only pins keep a hand-made order.
        pinTo = !!summaryById.get(target.id)?.pinned;
        folders = removeSessionsFromFolders(folders, dragged);
        const pinned = moveIdsInOrder(orderListIds("pinned"), dragged, target.id, target.place);
        if (pinTo) order = { ...order, pinned };
      }
    }
    const pinChanges =
      pinTo === null ? [] : dragged.filter((id) => !!summaryById.get(id)?.pinned !== pinTo);
    if (folders === beforeFolders && order === beforeOrder && pinChanges.length === 0) return;
    captureListMotion();
    if (folders !== beforeFolders || order !== beforeOrder)
      commitSessionFolders(folders, order !== beforeOrder ? order : undefined);
    if (pinChanges.length > 0) pinSessions(pinChanges, pinTo!);
    if (dragged.length > 1) clearSessionSelection();
    if (createdId) setRenamingFolderId(createdId);
    if (undoMessage) {
      showFolderUndoToast(undoMessage, {
        folders: beforeFolders,
        order: order !== beforeOrder ? beforeOrder : undefined,
        pinRevert: pinChanges.length > 0 ? { ids: pinChanges, pinned: !pinTo! } : undefined,
      });
    }
  };

  const onSessionDragStart = (sessionId: string): readonly string[] => {
    const ids =
      selectedSessionIds.has(sessionId) && !contextSelection && selectedOrderedIds.length > 0
        ? selectedOrderedIds
        : [sessionId];
    setDraggingSessionIds(new Set(ids));
    return ids;
  };

  const onSessionDragEnd = () => {
    setDraggingSessionIds((current) => (current.size === 0 ? current : new Set()));
  };

  const onBulkFolderPick = (target: SessionFolderTarget) => {
    if (!organizable || selectedOrderedIds.length === 0) return;
    const before = sessionFolders;
    if (target.kind === "existing") {
      const folders = selectedOrderedIds.reduce(
        (current, id) => addSessionToFolder(current, target.folderId, id),
        before,
      );
      const next = setFolderCollapsed(folders, target.folderId, false);
      if (next !== before) {
        captureListMotion();
        commitSessionFolders(next);
        const dest = next.find((entry) => entry.id === target.folderId);
        if (dest) showFolderUndoToast(t("Moved to “{p0}”", { p0: dest.name }), { folders: before });
      }
    } else {
      const name = target.name.trim();
      if (!name) return;
      const { folders: next, id: createdId } = createFolderWithSessions(
        before,
        selectedOrderedIds,
        name,
      );
      if (createdId) {
        captureListMotion();
        commitSessionFolders(next);
        setRenamingFolderId(createdId);
        showFolderUndoToast(t("Created “{p0}”", { p0: name }), { folders: before });
      }
    }
    clearSessionSelection();
  };

  const isSessionDrop = (kind: "folder" | "session", id: string) =>
    (sessionDrop?.kind === "folder" || sessionDrop?.kind === "session") &&
    sessionDrop.kind === kind &&
    sessionDrop.id === id;

  const onSessionCardSelect = (
    sessionId: string,
    event: {
      shiftKey: boolean;
      ctrlKey: boolean;
      metaKey: boolean;
      detail?: number;
    },
  ) => {
    setSessionMenu(null);
    if (selection.select(sessionId, event, sessionNavigationIds, activeListedSessionId)) return;
    setDrawerOpen(false);
    const request = sessionId !== activeListedSessionId ? { id: sessionId } : null;
    setOpening(request);
    // Following another project restores its remembered tab; keep this list in view.
    const target = tab === "sessions" ? summaryById.get(sessionId) : undefined;
    if (target) onTabChange("sessions", target.cwd);
    const pending = onSelectSession(sessionId, { keepOpen: (event.detail ?? 0) > 1 });
    if (pending) {
      const finish = () => setOpening((current) => (current === request ? null : current));
      void pending.then(finish, (error: unknown) => {
        finish();
        void reportFailure(error, { toast }).catch(() => {});
      });
    }
  };

  const onSessionCardDelete = (sessionId: string) => {
    if (selectedSessionIds.has(sessionId) && !contextSelection) {
      void bulkDeleteSessions(selectedOrderedIds);
      return;
    }
    if (!remoteProject && !onDeleteLocalSessionNow) {
      onDeleteSession?.(sessionId);
      return;
    }
    void bulkDeleteSessions([sessionId]);
  };

  // Holding a card starts selecting from it, like the menu's Select item.
  const onSessionCardLongPress = (sessionId: string) => {
    setSessionMenu(null);
    selection.longPress(sessionId);
  };

  const handlers = {
    onSessionCardSelect,
    onSessionCardLongPress,
    onOpenInboxItem,
    onPrefetchSession,
    onPlaceSessionOnPane,
    onPopOutSession,
    onSessionListDrop,
    onSpringOpenFolder,
    onSessionDragStart,
    onSessionDragEnd,
    onSessionContextMenu,
    onArchiveSession,
    setRenamingSessionId,
    onSessionCardDelete,
    onPinSession,
  };
  const cardHandlers = useRef(handlers);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Mounted memoized cards dispatch through the latest committed handlers.
  useLayoutEffect(() => {
    cardHandlers.current = handlers;
  }, [handlers]);
  // Keep action props stable so memoized cards can skip unrelated Sidebar updates.
  const [cardActions] = useState(() => ({
    select: (
      sessionId: string,
      event: {
        shiftKey: boolean;
        ctrlKey: boolean;
        metaKey: boolean;
        detail?: number;
      },
    ) => cardHandlers.current.onSessionCardSelect(sessionId, event),
    longPress: (sessionId: string) => cardHandlers.current.onSessionCardLongPress(sessionId),
    openWorkItem: (item: LinkedWorkItem, sessionId: string) =>
      cardHandlers.current.onOpenInboxItem?.(item, sessionId),
    prefetch: (sessionId: string) => cardHandlers.current.onPrefetchSession?.(sessionId),
    placeOnPane: (sessionId: string, targetId: string, edge: PaneEdge) =>
      cardHandlers.current.onPlaceSessionOnPane?.(sessionId, targetId, edge),
    popOut: (sessionId: string, position: WindowMovePosition) =>
      cardHandlers.current.onPopOutSession?.(sessionId, position),
    listDrop: (draggedId: string, target: SessionListDropTarget) =>
      cardHandlers.current.onSessionListDrop(draggedId, target),
    springOpenFolder: (folderId: string) => cardHandlers.current.onSpringOpenFolder(folderId),
    dragStart: (sessionId: string) => cardHandlers.current.onSessionDragStart(sessionId),
    dragEnd: () => cardHandlers.current.onSessionDragEnd(),
    contextMenu: (sessionId: string, e: ReactMouseEvent<HTMLDivElement>) =>
      cardHandlers.current.onSessionContextMenu(sessionId, e),
    pin: (sessionId: string, pinned: boolean) =>
      cardHandlers.current.onPinSession?.(sessionId, pinned),
    archive: (sessionId: string, archived: boolean) =>
      cardHandlers.current.onArchiveSession?.(sessionId, archived),
    rename: (sessionId: string) => cardHandlers.current.setRenamingSessionId(sessionId),
    delete: (sessionId: string) => cardHandlers.current.onSessionCardDelete(sessionId),
  }));

  const liveAgentsById = sessionRowDetails(
    rowAgents,
    remoteBindings.sessionFor,
    lastSessionsRemoteRows ?? EMPTY_RAIL_ROWS,
    remoteProject ? remote.sessions : [],
  );

  const renderTitleFeedback = (session: SessionSummary) => {
    const action = titleActions[globalSessionKey(session)];
    if (!action) return undefined;
    if (action.pending) {
      return (
        <Text size="caption" tone="secondary">
          {t("Regenerating title…")}
        </Text>
      );
    }
    return (
      <InlineError
        details={action.error ?? ""}
        onClick={(event) => event.stopPropagation()}
        retry={{
          label: t("Retry"),
          onRetry: () => {
            void regenerateTitle(session).catch(() => {});
          },
        }}
        secondaryAction={{
          label: t("Dismiss"),
          onClick: () => clearTitleAction(session),
        }}
      >
        {t("Could not regenerate title")}
      </InlineError>
    );
  };

  const renderSessionCard = (session: SessionSummary, inPinnedSection = false) => (
    <SessionCard
      session={session}
      renameEditor={
        renamingSessionId === session.id && onRenameSession ? (
          <SessionRenameRow
            session={session}
            onCommit={(title) => {
              const result = onRenameSession(session.id, title);
              if (result) return result.then(() => setRenamingSessionId(null));
              setRenamingSessionId(null);
            }}
            onCancel={() => setRenamingSessionId(null)}
          />
        ) : undefined
      }
      titleFeedback={renderTitleFeedback(session)}
      isActive={session.id === activeListedSessionId}
      isSelected={selectedSessionIds.has(session.id)}
      selectionMode={showBulkBar}
      busy={listedBusySessionIds.has(session.id)}
      wait={sessionWaits?.get(session.id)}
      startedAt={liveAgentsById.get(session.id)?.startedAt}
      opening={openingSessionId === session.id}
      done={unseenFinishedIds.has(session.id)}
      linkedUpdate={linkedSessionUpdateIds.has(session.id)}
      needsApproval={listedApprovalSessionIds.has(session.id)}
      inputKind={liveAgentsById.get(session.id)?.inputKind}
      dropTarget={isSessionDrop("session", session.id)}
      dropDwell={
        sessionDrop?.kind === "insert" && sessionDrop.id === session.id && !!sessionDrop.dwell
      }
      isBeingDragged={draggingSessionIds.has(session.id)}
      groupDelayMs={listDisplay.groupDelayMs}
      density={listDisplay.density}
      showModel={listDisplay.showModel}
      showBranch={listDisplay.showBranch}
      inPinnedSection={inPinnedSection}
      onPin={onPinSession ? cardActions.pin : undefined}
      onSelect={cardActions.select}
      onLongPress={cardActions.longPress}
      onOpenWorkItem={onOpenInboxItem && !remoteProject ? cardActions.openWorkItem : undefined}
      onPrefetch={onPrefetchSession ? cardActions.prefetch : undefined}
      onPlaceOnPane={onPlaceSessionOnPane ? cardActions.placeOnPane : undefined}
      onPopOut={onPopOutSession ? cardActions.popOut : undefined}
      onListDrop={
        cwd === "~" || reminderIds.has(reminderSessionId(session)) || searchNarrowed
          ? undefined
          : cardActions.listDrop
      }
      onListDropTargetChange={setSessionDrop}
      onSpringOpenFolder={cardActions.springOpenFolder}
      onDragStartIds={cardActions.dragStart}
      onDragEndIds={cardActions.dragEnd}
      onContextMenu={cardActions.contextMenu}
      settleable={!remoteProject}
      copyMachine={
        projectCopies.length > 0 && isRemoteProjectPath(session.cwd)
          ? copyCards.machine(session, copyMachine(session.cwd))
          : undefined
      }
      settleCommand={
        selectedCardSettle(session) ?? (remoteProject ? projectSettleCommand(session) : undefined)
      }
      onArchive={
        onArchiveSession && !crewManagedIndex.has(session.id) ? cardActions.archive : undefined
      }
      onRename={
        onRenameSession &&
        !awaitsFirstSend(session) &&
        !titleActions[globalSessionKey(session)]?.pending
          ? cardActions.rename
          : undefined
      }
      onDelete={
        onDeleteSession && !crewManagedIndex.has(session.id) ? cardActions.delete : undefined
      }
    />
  );

  const onFolderMove = (folderId: string, target: FolderMoveTarget) => {
    const before = sessionFolders;
    const folder = before.find((entry) => entry.id === folderId);
    const next = moveFolder(before, folderId, target);
    if (next === before) return;
    captureListMotion();
    commitSessionFolders(next);
    if (folder) showFolderUndoToast(t("Moved “{p0}”", { p0: folder.name }), { folders: before });
  };

  const { onStartFolderDrag, onSuppressFolderClick } = useSidebarFolderDrag(
    sessionFoldersRef,
    sessionsScrollRef,
    onFolderMove,
    onSpringOpenFolder,
  );

  const renderFolderHeader = (
    entry: FolderEntry,
    depth: number,
    virtual: SessionListVirtualProps,
    stripeAlt?: boolean,
  ): ReactNode => {
    const expanded = searchNarrowed || !entry.folder.collapsed;
    const folderBusy = entry.allSessions.some((session) => listedBusySessionIds.has(session.id));
    const folderDone = entry.allSessions.some((session) => unseenFinishedIds.has(session.id));
    const folderNeedsApproval = entry.allSessions.some((session) =>
      listedApprovalSessionIds.has(session.id),
    );
    return (
      <SessionFolderListHeader
        entry={entry}
        depth={depth}
        virtual={virtual}
        stripeAlt={stripeAlt}
        expanded={expanded}
        renaming={renamingFolderId === entry.folder.id}
        busy={folderBusy}
        done={folderDone}
        needsApproval={folderNeedsApproval}
        nameNode={<SessionSearchText text={entry.folder.name} />}
        menuOpen={folderMenu?.folderId === entry.folder.id}
        dropActive={isSessionDrop("folder", entry.folder.id)}
        onRenameCommit={(name) => {
          commitSessionFolders(renameFolder(sessionFolders, entry.folder.id, name));
          setRenamingFolderId(null);
        }}
        onRenameCancel={() => setRenamingFolderId(null)}
        onPointerDown={
          searchNarrowed ? undefined : (event) => onStartFolderDrag(entry.folder.id, event)
        }
        onToggle={() => {
          if (onSuppressFolderClick() || searchNarrowed) return;
          commitSessionFolders(
            setFolderCollapsed(sessionFolders, entry.folder.id, !entry.folder.collapsed),
          );
        }}
        onContextMenu={(event) => onFolderContextMenu(entry.folder.id, event)}
        onRename={() => setRenamingFolderId(entry.folder.id)}
        onNewSession={onNew ? () => onNewInFolder(entry.folder.id) : undefined}
        onOpenMenu={(anchor) => openFolderMenuAt(entry.folder.id, anchor)}
      />
    );
  };

  const [copyCards] = useState(() =>
    createCopyCardProps<
      ReactMouseEvent<HTMLDivElement>,
      { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; detail?: number }
    >(),
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Copy cards dispatch against the owning session and the latest committed actions.
  useLayoutEffect(() => {
    copyCards.setActions({
      contextMenu: (session, event) => {
        event.preventDefault();
        event.stopPropagation();
        closeSessionMenu();
        setGlobalSessionMenu({ x: event.clientX, y: event.clientY, session });
      },
      archive: (session, archived) => {
        void runGlobalSessionAction(session, "archive", archived).catch(() => {});
      },
      delete: (session) => {
        void runGlobalSessionAction(session, "delete").catch(() => {});
      },
      select: (session, id, event) => {
        onSelectListedSession?.(id, session.cwd, { keepOpen: (event.detail ?? 0) > 1 });
      },
    });
  }, [copyCards, closeSessionMenu, runGlobalSessionAction, onSelectListedSession]);

  const renderSessionListRow = (
    row: SessionListRow,
    virtual: SessionListVirtualProps,
  ): ReactNode => {
    if (row.kind === "folder")
      return renderFolderHeader(row.entry, row.depth, virtual, row.stripeAlt);
    if (row.kind === "session" && !ownedHere(row.session, projectCopies)) {
      // Another copy owns this session: it opens and acts on its own Host, in whatever place
      // of the list it holds (pins, folders and the shelf are one list for every copy).
      const session = row.session;
      const stale = projectCopySessions.stale.has(pathKey(session.cwd));
      const ownedRemotely = isRemoteProjectPath(session.cwd);
      return (
        <SessionListItem
          key={row.key}
          session={session}
          cwd={cwd}
          motion={sessionInsertMotion}
          virtual={virtual}
          depth={row.depth}
          folderId={row.folderId}
          groupSection={row.groupSection}
          stripeAlt={row.stripeAlt}
        >
          <div data-session-copy className={stale ? "opacity-60" : undefined}>
            <SessionCard
              session={session}
              isActive={false}
              isSelected={false}
              busy={
                ownedRemotely
                  ? projectCopySessions.busy.has(session.id)
                  : busySessionIds.has(session.id)
              }
              wait={sessionWaits?.get(session.id)}
              done={unseenFinishedIds.has(session.id)}
              linkedUpdate={linkedSessionUpdateIds.has(session.id)}
              needsApproval={
                ownedRemotely
                  ? projectCopySessions.needsInput.has(session.id)
                  : approvalSessionIds.has(session.id)
              }
              startedAt={liveAgentsById.get(session.id)?.startedAt}
              inputKind={liveAgentsById.get(session.id)?.inputKind}
              groupDelayMs={listDisplay.groupDelayMs}
              density={listDisplay.density}
              showModel={listDisplay.showModel}
              showBranch={listDisplay.showBranch}
              copyMachine={
                ownedRemotely ? copyCards.machine(session, copyMachine(session.cwd)) : undefined
              }
              settleable={!ownedRemotely}
              {...copyCards.handlers(session)}
            />
          </div>
        </SessionListItem>
      );
    }
    if (row.kind === "session") {
      return (
        <SessionListItem
          key={row.key}
          session={row.session}
          cwd={cwd}
          motion={sessionInsertMotion}
          virtual={virtual}
          depth={row.depth}
          folderId={row.folderId}
          groupSection={row.groupSection}
          stripeAlt={row.stripeAlt}
        >
          {renderSessionCard(row.session, row.section === "pinned" || row.section === "reminders")}
        </SessionListItem>
      );
    }
    return (
      <SessionGroupListRow
        entry={row.entry}
        virtual={virtual}
        expanded={searchNarrowed || !row.entry.collapsed}
        busyIds={liveBusyIds}
        doneIds={unseenFinishedIds}
        approvalIds={liveApprovalIds}
        reminderColor={REMINDERS_COLOR}
        renderName={(name) => <SessionSearchText text={name} />}
        onArchiveAll={
          row.entry.kind === "settled" && (onArchiveSessions || projectCopies.length > 0)
            ? () => void archiveShelf(row.entry.sessions)
            : onArchiveSessions && ((ids) => onArchiveSessions(ids, true))
        }
        onDeleteAll={
          row.entry.kind === "settled" && (onDeleteSessions || projectCopies.length > 0)
            ? () => void deleteShelf(row.entry.sessions)
            : onDeleteSessions
        }
        onToggle={() => {
          if (searchNarrowed) return;
          const collapsed = !row.entry.collapsed;
          if (row.entry.kind === "settled") setSettledCollapsed(collapsed);
          else if (row.entry.kind === "reminders") {
            setReminderSessionsCollapsed(collapsed);
            saveReminderSessionsCollapsed(cwd, collapsed);
          } else {
            setPinnedSessionsCollapsed(collapsed);
            savePinnedSessionsCollapsed(cwd, collapsed);
          }
        }}
      />
    );
  };
  // What keeps the open copy's own sessions from showing yet. A project on several computers keeps
  // its other copies' rows in view meanwhile: the state becomes a notice row above them.
  const ownListState = sessionsHidden
    ? "unavailable"
    : remoteProject &&
        projectSessions.length === 0 &&
        !["ready", "empty"].includes(remote.dataState.phase)
      ? "waiting"
      : pendingFirstLoad
        ? "loading"
        : remoteProject && remote.failed && projectSessions.length === 0
          ? "failed"
          : status === "error" && projectSessions.length === 0
            ? "error"
            : undefined;
  const otherCopiesShown = projectCopySessions.sessions.length > 0 && visibleSessions.length > 0;
  const renderOwnListState = (state: NonNullable<typeof ownListState>) => {
    switch (state) {
      case "unavailable":
        return <MachineUnavailable cwd={cwd} size="panel" />;
      case "waiting":
        return null;
      case "loading":
        return (
          <LoadingText inset="row" delay={false}>
            {remoteLoading
              ? remote.machine
                ? t("Loading sessions from {p0}…", { p0: remote.machine.name })
                : t("Connecting to this project’s machine…")
              : t("Loading sessions…")}
          </LoadingText>
        );
      case "failed":
        return (
          <Alert tone="danger">
            <p>
              {remote.machine
                ? t("Couldn’t reach {p0}. Trying again…", { p0: remote.machine.name })
                : t("Couldn’t load sessions")}
            </p>
            <Button
              variant="ghost"
              motion="none"
              type="button"
              onClick={refreshRemoteProjectSessions}
              className="mt-2"
            >
              {t("Retry")}
            </Button>
          </Alert>
        );
      case "error":
        return (
          <Alert tone="danger">
            <p>{t("Couldn’t load sessions")}</p>
            {onRetryHistory ? (
              <Button
                variant="ghost"
                motion="none"
                type="button"
                onClick={onRetryHistory}
                className="mt-2"
              >
                {t("Retry")}
              </Button>
            ) : null}
          </Alert>
        );
    }
  };
  const projectlessRemoteRows =
    !lastSessionsOpen && cwd === "~"
      ? filterSessionsByQuery(
          filterSessionsByStatus(
            filterSessionsByTime(
              filterSessionsByHarness(
                filterSessionsByArchive(standaloneRemoteSessions, sessionFilters.showArchived),
                sessionFilters.hiddenHarnesses,
              ),
              sessionFilters.time,
              now,
            ),
            sessionFilters.status,
            busySessionIds,
            approvalSessionIds,
            unseenFinishedIds,
          ),
          deferredSearchQuery,
        ).filter((session) => sessionFilters.showSettled === isGlobalSessionSettled(session))
      : [];
  const onSessionFiltersChange = (next: SessionSidebarFilters) => {
    setSessionFilters(next);
    saveSessionSidebarFilters(next);
  };

  // The session list's own tools sit in the Workspace header row: the inline search and one View
  // menu that holds bulk select and the filter and layout flyouts. The global search stays the
  // top-left Search.
  const showSessionTools = tab === "sessions" && (lastSessionsOpen || Boolean(cwd));
  if (!showSessionTools && sessionSearchExpanded) setSessionSearchExpanded(false);
  const filterOptions = useSessionFilterItems({
    harnesses: sessionHarnesses,
    local: !remoteProject,
    settled: lastSessionsOpen || !remoteProject || !!projectLifecycleViews,
    filters: lastSessionsOpen ? globalSessionFilters : sessionFilters,
    defaultFilters: lastSessionsOpen ? GLOBAL_SESSION_FILTERS : undefined,
    onChange: lastSessionsOpen ? setGlobalSessionFilters : onSessionFiltersChange,
  });
  const layoutOptions = useSessionLayoutItems({
    canImport: !remoteProject || lastSessionsOpen,
    organization: lastSessionsOpen
      ? { view: globalListView, onChange: setGlobalListView }
      : undefined,
  });
  const [organizeDialogOpen, setOrganizeDialogOpen] = useState(false);
  const canOrganizeWithAi =
    Boolean(onOrganizeWithAi) && (lastSessionsOpen || (Boolean(cwd) && cwd !== "~"));
  const organizeLabel = lastSessionsOpen
    ? t("Organize workspace with AI")
    : t("Organize sessions with AI");
  // All sessions combines its groupings; they come with the layout options.
  const viewGrouping: SidebarViewChoice | undefined =
    !lastSessionsOpen && organizable
      ? {
          label: t("Group by"),
          value: showSessionFolders ? "project" : "none",
          options: [
            { value: "project", label: t("Folders") },
            { value: "none", label: t("None") },
          ],
          onChange: (value) => setShowSessionFolders(value === "project"),
        }
      : undefined;
  const viewSort: SidebarViewChoice | undefined = lastSessionsOpen
    ? {
        label: t("Sort"),
        value: globalListView.sort,
        options: [
          { value: "newest", label: t("Newest first") },
          { value: "oldest", label: t("Oldest first") },
        ],
        onChange: (value) => void layoutOptions.pick(value),
      }
    : undefined;
  const viewActions: SidebarViewAction[] = [
    ...(canOrganizeWithAi
      ? [
          {
            id: "organize",
            label: organizeLabel,
            icon: <Sparkles className="icon-sm" strokeWidth={1.5} />,
          },
        ]
      : []),
    ...(!lastSessionsOpen && organizable
      ? [
          {
            id: "new-folder",
            label: t("New folder"),
            icon: <FolderPlus className="icon-sm" strokeWidth={1.5} />,
          },
        ]
      : []),
    ...(!lastSessionsOpen
      ? [
          {
            id: "select",
            label: selectionMode ? t("Stop selecting") : t("Select sessions"),
            icon: <CheckList className="icon-sm" strokeWidth={1.5} />,
            pressed: selectionMode,
          },
        ]
      : []),
    ...(!remoteProject || lastSessionsOpen
      ? [
          {
            id: "import",
            label: t("Import history"),
            icon: <Download className="icon-sm" strokeWidth={1.5} />,
          },
        ]
      : []),
  ];
  const onViewAction = (id: string) => {
    if (id === "organize") {
      setOrganizeDialogOpen(true);
      return;
    }
    if (id === "import") {
      layoutOptions.pick(id);
      return;
    }
    if (id === "new-folder") {
      if (!organizable) return;
      const before = sessionFolders;
      const { folders, id: createdId } = createEmptyFolder(before);
      const created = folders.find((entry) => entry.id === createdId);
      commitSessionFolders(folders);
      setShowSessionFolders(true);
      setRenamingFolderId(createdId);
      if (created)
        showFolderUndoToast(t("Created “{p0}”", { p0: created.name }), { folders: before });
      return;
    }
    if (id === "select") {
      if (selectionMode) clearSessionSelection();
      else {
        setSessionMenu(null);
        selection.enterMode();
      }
    }
  };
  const viewPanel = {
    filters: filterOptions,
    layout: layoutOptions,
    grouping: viewGrouping,
    sort: viewSort,
    projectScope: lastSessionsOpen
      ? {
          projects: globalScopeProjects,
          hasProjectless: globalHasProjectless,
          scopedProjects: activeScopedKeys,
          hiddenActiveProject,
          onChange: setGlobalScopedProjects,
        }
      : undefined,
  };
  const renderViewPanel =
    (leading: SidebarViewAction[] = []) =>
    (anchor: HTMLButtonElement, close: () => void) => (
      <SidebarViewPopover
        anchor={anchor}
        onClose={close}
        {...viewPanel}
        actions={[...leading, ...viewActions]}
        onAction={(id) => {
          if (id === "search") sessionSearchRef.current?.expand();
          else onViewAction(id);
        }}
      />
    );
  // A non-default filter or bulk selection keeps the View button marked, so a narrowed list never looks complete.
  const viewActive = selectionMode || filtersActive;
  const remoteWorkspaceStatus =
    remoteProject && !lastSessionsOpen ? (
      <SidebarRemoteWorkspaceStatus
        cwd={cwd}
        remote={remote}
        connectionIssueHandled={remoteConnectionIssue}
      />
    ) : null;
  const sessionToolbar = showSessionTools ? (
    <div
      data-session-selection-keep
      data-session-tools=""
      className="ms-auto flex min-w-fit flex-1 items-center justify-end"
      data-tauri-drag-region="false"
    >
      <div
        className="min-w-(--ui-control-height-compact) max-w-62 flex-1"
        style={
          sessionSearchExpanded
            ? { minWidth: "calc(var(--ui-control-height-compact) * 3)" }
            : undefined
        }
      >
        <SidebarSessionSearch
          ref={sessionSearchRef}
          onExpandedChange={setSessionSearchExpanded}
          query={searchQuery}
          onQueryChange={setSearchQuery}
        />
      </div>
      {!sessionSearchExpanded && (lastSessionsOpen || cwd !== "~") ? (
        <SessionOptions
          active={viewActive}
          filterLabel={filtersActive ? t("Filters active") : undefined}
          panel={renderViewPanel()}
        />
      ) : null}
    </div>
  ) : null;

  const { workspaceTabItems, workspaceTabMenu } = useSidebarTabs({
    workingSessionCount,
    changeStats,
    changeScope,
    changeScopeLabel,
    includesNestedRepositories,
    changesPath: lastSessionsOpen ? gitRoot : undefined,
    onTabChange,
  });

  // Back/Forward and the sidebar toggle live in the window title bar; this row holds the
  // location, the session list's own tools and New session.
  const workspaceHeader = () => {
    const switcher = !lastSessionsOpen && cwd && cwd !== "~";
    const createSession = lastSessionsOpen ? undefined : onNew;
    const projectless = !lastSessionsOpen && cwd === "~";
    const toolbarPanel = sessionToolbar
      ? renderViewPanel([
          {
            id: "search",
            label: t("Search sessions"),
            icon: <Search className="icon-sm" strokeWidth={1.5} />,
          },
        ])
      : null;
    const activeTools = viewActive || searchQuery.trim().length > 0;
    const sessionOptions =
      projectless && sessionToolbar ? (
        <SessionOptions
          active={activeTools}
          filterLabel={filtersActive ? t("Filters active") : undefined}
          panel={toolbarPanel!}
        />
      ) : undefined;
    return (
      <PaneHeader
        dragRegion
        compactStart={!!switcher}
        data-workspace-header
        className={styles.workspaceHeader}
        icon={lastSessionsOpen ? <MessageMultiple className="icon-sm" /> : undefined}
        titleAs={switcher ? "div" : "h2"}
        title={
          switcher ? (
            <div
              className="flex min-w-0 items-center gap-1"
              data-git-location={tab === "changes" && onSelectProject ? "" : undefined}
            >
              {remoteWorkspaceStatus}
              {tab === "changes" && onSelectProject ? (
                <SearchableProjectPickerWithMenu
                  cwd={cwd}
                  recents={visibleRecents}
                  busy={projectPathBusy(busyProjectPaths, cwd)}
                  onSelectProject={onSelectProject}
                  onOpenProject={onOpenProject}
                  onRemoveProject={onRemoveProject}
                  onOpenNotificationSettings={onOpenNotificationSettings}
                  className="min-w-0 flex-1"
                />
              ) : null}
              <SidebarWorkspaceSwitcher
                cwd={cwd}
                showProjectIdentity={!(tab === "changes" && onSelectProject)}
                tabStats={worktreeTabStats}
                onSelect={onSelectWorkspace}
                pending={workspaceSwitchPending}
                switchError={workspaceSwitchError}
              />
            </div>
          ) : lastSessionsOpen ? (
            t("All sessions")
          ) : projectless ? (
            t("Standalone chats")
          ) : (
            t("Workspace")
          )
        }
        primaryAction={
          createSession || chooseNewSessionProject ? (
            <WorkspaceNewSessionButton
              onNew={createSession}
              onChooseProject={chooseNewSessionProject}
            />
          ) : null
        }
        actions={sessionOptions}
        overflow={sessionOptions}
      >
        {projectless && sessionToolbar ? (
          <div className={styles.projectlessToolbar}>{sessionToolbar}</div>
        ) : sessionToolbar ? (
          <WorkspaceToolbar active={activeTools} menu={toolbarPanel}>
            {sessionToolbar}
          </WorkspaceToolbar>
        ) : null}
      </PaneHeader>
    );
  };

  const sidebarContent = (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Panel-scoped "/" and Ctrl/Cmd+F shortcut listener for focused descendants.
    <aside
      onPointerEnter={() => {
        void preloadSidebarSurfaces().catch(() => {});
      }}
      onFocusCapture={() => {
        void preloadSidebarSurfaces().catch(() => {});
      }}
      onKeyDown={(event) => {
        // "/" and Ctrl/Cmd+F open the session filter while focus is in the Sessions panel.
        if (!showSessionTools || event.defaultPrevented) return;
        const target = event.target instanceof Element ? event.target : null;
        if (
          target?.closest("input,textarea,select,[contenteditable],[role='dialog'],[role='menu']")
        )
          return;
        const find =
          (event.ctrlKey || event.metaKey) &&
          !event.altKey &&
          !event.shiftKey &&
          event.key.toLowerCase() === "f";
        const slash = event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey;
        if (!find && !slash) return;
        event.preventDefault();
        sessionSearchRef.current?.expand();
      }}
      ref={attachSidebarPane}
      data-side-pane="workspace"
      {...surfaceAttributes(
        { frame: "pane", edge: "right", variant: "workspace-panel" },
        `bycoda-sidebar body-glass sidebar-pane ${styles.pane} relative flex h-full min-h-0 shrink-0 flex-col pe-1.5`,
      )}
    >
      {railVisible ? (
        <>
          {workspaceHeader()}
          {cwd !== "~" || lastSessionsOpen ? (
            <WorkspaceTabList
              value={tab}
              {...surfaceAttributes(
                { frame: "pane", edge: "bottom" },
                "bycoda-workspace-tabs flex shrink-0 items-center gap-0",
              )}
            >
              {workspaceTabItems}
            </WorkspaceTabList>
          ) : null}
        </>
      ) : (
        <>
          {compactRailVisible ? workspaceHeader() : null}
          {(lastSessionsOpen || cwd === "~" || (remoteProject && !onSelectProject)) &&
          !compactRailVisible ? (
            workspaceHeader()
          ) : onSelectProject && !compactRailVisible ? (
            <SidebarProjectPicker
              cwd={cwd}
              remoteStatus={remoteWorkspaceStatus}
              onSelectWorkspace={onSelectWorkspace}
              worktreeTabStats={worktreeTabStats}
              workspaceSwitchPending={workspaceSwitchPending}
              workspaceSwitchError={workspaceSwitchError}
              recents={visibleRecents}
              busy={projectPathBusy(busyProjectPaths, cwd)}
              onSelectProject={onSelectProject}
              onOpenProject={onOpenProject}
              onRemoveProject={onRemoveProject}
              onNew={onNew}
              onChooseNewSessionProject={chooseNewSessionProject}
              onOpenInbox={onOpenInbox}
              onOpenNotificationSettings={onOpenNotificationSettings}
              onOpenNotes={notesEnabled ? onOpenNotes : undefined}
              onOpenServers={onOpenServers}
              serversActive={serversActive}
              onOpenTasks={onOpenTasks}
              inboxActive={inboxActive}
              notesActive={notesActive}
              tasksActive={tasksActive}
              socialActive={socialActive}
              assistantActive={assistantActive}
              inboxUnseen={inboxUnseen}
            />
          ) : null}
          <WorkspaceTabList
            value={tab}
            {...surfaceAttributes(
              { frame: "pane", edge: "bottom" },
              "bycoda-workspace-tabs flex shrink-0 items-center gap-0 overflow-visible",
            )}
          >
            {workspaceTabItems}
          </WorkspaceTabList>
        </>
      )}
      <>
        <div
          className={`flex min-h-0 flex-1 flex-col overflow-hidden ${
            tab === "files" ? "" : "hidden"
          }`}
        >
          {cwd && cwd !== "~" ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <FileTree
                key={gitRoot}
                cwd={gitRoot}
                rootLabel={explorerRootLabel}
                onOpenFile={onOpenFile}
                onOpenTerminal={remoteProject ? undefined : onOpenTerminal}
                onFileMoved={onFileMoved}
                onFileDeleted={onFileDeleted}
                onSearch={onOpenFilesSearch}
                onCloseSearch={closeFilesSearch}
                search={
                  filesSearchOpen ? (
                    <ProjectSearch
                      cwd={gitRoot}
                      focusToken={searchFocusToken}
                      showHeader={false}
                      onOpenFile={onOpenFile}
                      onClose={closeFilesSearch}
                    />
                  ) : undefined
                }
                gitStatuses={gitStatuses}
                visible={tab === "files"}
              />
            </div>
          ) : filesSearchOpen ? (
            <ProjectSearch
              cwd={gitRoot}
              focusToken={searchFocusToken}
              onOpenFile={onOpenFile}
              onClose={closeFilesSearch}
            />
          ) : (
            <EmptyState context="list" size="inline" description={t("No project folder")} />
          )}
        </div>
        {/* The tools live in the Workspace header row; without that row they get their own slim one. */}
        {sessionToolbar &&
        cwd !== "~" &&
        !railVisible &&
        !compactRailVisible &&
        (!remoteProject || onSelectProject) ? (
          <PaneHeader actions={sessionToolbar} />
        ) : null}
        {tab === "sessions" && (lastSessionsOpen || (cwd && cwd !== "~")) && showBulkBar ? (
          <SessionBulkBar
            selectedCount={selectedSessionIds.size}
            totalSelectable={selectionNavigationIds.length}
            deleting={deleting}
            crewManaged={selectedCrewManaged}
            canMoveToFolder={!lastSessionsOpen && organizable}
            folders={sessionFolders}
            onPickFolder={onBulkFolderPick}
            canOpenSideBySide={
              !lastSessionsOpen &&
              Boolean(onOpenSessionsSideBySide) &&
              selectedOrderedIds.length > 1
            }
            onOpenSideBySide={() => {
              onOpenSessionsSideBySide?.(selectedOrderedIds);
              clearSessionSelection();
            }}
            canPin={
              lastSessionsOpen
                ? selectedSessions.every(canPinGlobal)
                : Boolean(onPinSession || onPinSessions)
            }
            allPinned={allSelectedPinned}
            onTogglePin={() => {
              if (lastSessionsOpen) pinGlobalSessions(selectedSessions, !allSelectedPinned);
              else pinSessions(selectedOrderedIds, !allSelectedPinned);
            }}
            settleCommands={selectedBulkSettle}
            canArchive={Boolean(lastSessionsOpen || onArchiveSession || onArchiveSessions)}
            allArchived={allSelectedArchived}
            onToggleArchive={() => {
              if (lastSessionsOpen) archiveGlobalSessions(selectedSessions, !allSelectedArchived);
              else archiveSessions(selectedOrderedIds, !allSelectedArchived);
            }}
            canDelete={Boolean(lastSessionsOpen || onDeleteSession || onDeleteSessions)}
            onDelete={() => {
              if (lastSessionsOpen) deleteGlobalSelection(selectedOrderedIds);
              else void bulkDeleteSessions(selectedOrderedIds);
            }}
            onSelectAll={selectAllListedSessions}
            onClear={clearSessionSelection}
          />
        ) : null}
        <SessionDeletionNotice
          cwd={cwd}
          bulk={
            tab === "sessions" && deleteNoticeCwd === cwd
              ? {
                  progress: deleteProgress?.cwd === cwd ? deleteProgress : null,
                  message: bulkNotice,
                  error: deleteNoticeError,
                  success: deleteNoticeSuccess,
                  onDismiss: dismissBulkNotice,
                }
              : undefined
          }
        />
        {tab === "sessions" && remoteProject && !lastSessionsOpen && !sessionsHidden ? (
          sessionsStale && sessionsFailure ? (
            <RemoteLoadError cwd={cwd} failure={sessionsFailure} stale compact />
          ) : !remote.machine && remote.dataState.error && remoteConnectionIssue ? (
            <RemoteLoadError cwd={cwd} failure={classifyRemoteError(remote.dataState.error)} />
          ) : remote.dataState.phase === "error" || remote.dataState.phase === "stale" ? (
            <RemoteDataStatus
              cwd={cwd}
              state={remote.dataState}
              connectionIssueHandled={remoteConnectionIssue}
              label={
                remote.machine
                  ? t("sessions from {p0}", { p0: remote.machine.name })
                  : t("sessions")
              }
              onRefresh={remote.refresh}
              disabled={!remote.machine && !remote.dataState.error}
            />
          ) : null
        ) : null}
        <layoutMotion.div
          layoutScroll
          ref={(el) => {
            sessionsLock(el);
            retainSessionsScroll(el);
            sessionsScrollRef.current = el;
          }}
          data-session-list-panel
          className={`sidebar-session-scroll min-h-0 flex-1 overflow-y-auto overscroll-none ${
            tab === "sessions" ? "" : "hidden"
          }`}
        >
          {lastSessionsOpen ? (
            <SessionSearchQueryContext.Provider value={deferredSearchQuery}>
              {lastSessionsData &&
              !lastSessionsData.rows.length &&
              (lastSessionsData.loading ||
                lastSessionsData.error ||
                lastSessionsData.remoteHistoryLimited) ? (
                <CollectionFooter
                  empty
                  loading={lastSessionsData.loading}
                  error={lastSessionsData.error && t("Couldn’t load sessions")}
                  onRetry={lastSessionsData.refresh}
                  partial={
                    lastSessionsData.remoteHistoryLimited
                      ? t("Remote sessions shown from available history")
                      : undefined
                  }
                />
              ) : (
                (() => {
                  return globalSections.length || globalHasMore ? (
                    <GlobalSessionListWindow
                      sections={globalSections}
                      scrollRef={sessionsScrollRef}
                      isActive={isGlobalSessionActive}
                      view={globalListView}
                      isCollapsed={isGlobalSectionCollapsed}
                      expandCollapsed={searchNarrowed}
                      onToggleCollapsed={toggleGlobalSection}
                      busyIds={busySessionIds}
                      doneIds={unseenFinishedIds}
                      approvalIds={approvalSessionIds}
                      stateOf={globalStateOf}
                      paging={globalPaging}
                      onlySettled={globalSessionFilters.showSettled}
                      settledCount={scopedCatalogTotals?.settledCount}
                      jumpHintsVisible={jumpHintsVisible}
                      onNewProjectSession={
                        onNewListedSession
                          ? (projectPath) => {
                              void Promise.resolve(onNewListedSession(projectPath)).catch(
                                onGlobalActionFailure,
                              );
                            }
                          : undefined
                      }
                      onArchiveSettled={(settled) => archiveGlobalSessions(settled, true)}
                      onDeleteSettled={(settled) =>
                        deleteGlobalSelection(settled.map(globalSessionKey))
                      }
                      renderSession={(
                        session,
                        active,
                        inPinnedSection,
                        projectGrouped,
                        jumpHint,
                        placement,
                      ) => (
                        <SessionCard
                          session={session}
                          inPinnedSection={inPinnedSection}
                          sectioned={placement.sectioned}
                          doneAsDot={placement.doneAsDot}
                          sectionPeek={placement.peek}
                          sectionState={placement.headerState}
                          jumpHint={jumpHint}
                          onMiddleClick={() => quickSettleGlobalSession(session)}
                          renameEditor={
                            renamingGlobalKey === globalSessionKey(session) ? (
                              <SessionRenameRow
                                session={session}
                                onCommit={async (title) => {
                                  if (isProjectPasswordLocked(session.cwd))
                                    throw new Error(t("This project is no longer available."));
                                  if (isRemoteProjectPath(session.cwd))
                                    await changeGlobalMetadata(session, { title });
                                  else await onRenameLocalSession?.(session.id, title, session.cwd);
                                  lastSessionsData?.refresh();
                                  setRenamingGlobalKey(null);
                                }}
                                onCancel={() => setRenamingGlobalKey(null)}
                              />
                            ) : undefined
                          }
                          titleFeedback={renderTitleFeedback(session)}
                          isActive={active}
                          isSelected={selectedSessionIds.has(globalSessionKey(session))}
                          selectionMode={showBulkBar}
                          onLongPress={() => {
                            // oxlint-disable-next-line react-hooks-js/refs -- Long press closes the menu and invalidates pending copy only after a user gesture.
                            closeSessionMenu();
                            selection.longPress(globalSessionKey(session));
                          }}
                          onRename={
                            canRenameGlobal(session) &&
                            !titleActions[globalSessionKey(session)]?.pending
                              ? () => setRenamingGlobalKey(globalSessionKey(session))
                              : undefined
                          }
                          busy={busySessionIds.has(session.id)}
                          wait={sessionWaits?.get(session.id)}
                          done={unseenFinishedIds.has(session.id)}
                          linkedUpdate={linkedSessionUpdateIds.has(session.id)}
                          needsApproval={approvalSessionIds.has(session.id)}
                          startedAt={liveAgentsById.get(session.id)?.startedAt}
                          inputKind={liveAgentsById.get(session.id)?.inputKind}
                          groupDelayMs={listDisplay.groupDelayMs}
                          density={placement.peek ? "compact" : listDisplay.density}
                          showModel={listDisplay.showModel}
                          showBranch={listDisplay.showBranch}
                          showProjectAppearance
                          projectGrouped={projectGrouped}
                          remoteMachineName={projectlessMachineName(session.cwd)}
                          settleable={!isRemoteProjectPath(session.cwd)}
                          settleCommand={selectedCardSettle(session)}
                          onContextMenu={(_, event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            closeSessionMenu();
                            setFolderMenu(null);
                            selection.beginContextMenu(globalSessionKey(session));
                            setGlobalSessionMenu({ x: event.clientX, y: event.clientY, session });
                          }}
                          onArchive={(_, archived) => {
                            void runGlobalSessionAction(session, "archive", archived).catch(
                              () => {},
                            );
                          }}
                          onDelete={() => {
                            void runGlobalSessionAction(session, "delete").catch(() => {});
                          }}
                          onSelect={(id, event) => {
                            if (
                              selection.select(
                                globalSessionKey(session),
                                event,
                                globalNavigationIds,
                                activeGlobalRow ? globalSessionKey(activeGlobalRow) : undefined,
                              )
                            )
                              return;
                            return onSelectListedSession?.(id, session.cwd, {
                              keepOpen: (event.detail ?? 0) > 1,
                            });
                          }}
                        />
                      )}
                    />
                  ) : (
                    <EmptyState
                      context="list"
                      size="inline"
                      kind={narrowedByUser ? "filtered" : undefined}
                      description={
                        narrowedByUser || lastSessionsData?.rows.length
                          ? t("No matching sessions")
                          : t("No sessions")
                      }
                      extra={
                        filtersActive ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            motion="none"
                            type="button"
                            onClick={() => {
                              setGlobalSessionFilters(GLOBAL_SESSION_FILTERS);
                              setGlobalScopedProjects([]);
                            }}
                          >
                            {t("Clear filters")}
                          </Button>
                        ) : undefined
                      }
                    />
                  );
                })()
              )}
              {lastSessionsData?.rows.length ? (
                <CollectionFooter
                  loading={lastSessionsData.loading}
                  error={lastSessionsData.error && t("Couldn’t load sessions")}
                  onRetry={lastSessionsData.refresh}
                  partial={
                    lastSessionsData.remoteHistoryLimited
                      ? t("Remote sessions shown from available history")
                      : null
                  }
                />
              ) : null}
            </SessionSearchQueryContext.Provider>
          ) : !cwd ? (
            <EmptyState context="list" size="inline" description={t("No project folder")} />
          ) : (
            <SessionSearchQueryContext.Provider value={deferredSearchQuery}>
              <div className={sessionsStale ? "opacity-60" : undefined}>
                {/* Tells this list which conversations a live crew manages, and shows the project's unfinished Crew work with its work dialog. */}
                {onOpenCrewSession && inProject && !sessionsHidden && (
                  <CrewSidebar
                    key={cwd}
                    cwd={cwd}
                    query={searchQuery}
                    onOpen={onOpenCrewSession}
                    onManagedChange={onCrewManagedChange}
                  />
                )}
                {/* Loading and errors precede empty results, so an unfinished
                  request never claims this project has no conversations. */}
                {ownListState &&
                !(ownListState === "unavailable"
                  ? otherCopiesShown
                  : visibleSessions.length > 0 || projectlessRemoteRows.length > 0) ? (
                  renderOwnListState(ownListState)
                ) : visibleSessions.length === 0 && projectlessRemoteRows.length === 0 ? (
                  // A narrowed-down result is a transient answer to what the user
                  // just typed, so it stays compact. Only the genuine
                  // "this project has nothing in it" case earns the illustration.
                  narrowedByUser ? (
                    (() => {
                      const clearFilters =
                        filtersActive && listedSessions.length > 0 ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            motion="none"
                            type="button"
                            onClick={() => onSessionFiltersChange(DEFAULT_SESSION_SIDEBAR_FILTERS)}
                          >
                            {t("Clear filters (")}
                            {listedSessions.length}{" "}
                            {listedSessions.length === 1 ? t("session") : t("sessions")}{" "}
                            {t("hidden)")}
                          </Button>
                        ) : null;
                      return searchNarrowed ? (
                        <SessionsNoMatch
                          query={searchQuery.trim()}
                          onSearchAll={
                            onSearchConversations || onSearch
                              ? () => {
                                  if (onSearchConversations)
                                    onSearchConversations(searchQuery.trim());
                                  else onSearch?.();
                                }
                              : undefined
                          }
                          onClear={() => setSearchQuery("")}
                        >
                          {clearFilters}
                        </SessionsNoMatch>
                      ) : (
                        <EmptyState
                          context="list"
                          size="inline"
                          kind="filtered"
                          description={t("No sessions match these filters")}
                          extra={clearFilters}
                        />
                      );
                    })()
                  ) : null
                ) : (
                  <>
                    {ownListState && renderOwnListState(ownListState)}
                    <SessionListWindow
                      rows={sessionRows}
                      scrollRef={sessionsScrollRef}
                      activeKey={activeListedSessionId ?? null}
                      renderRow={renderSessionListRow}
                    />
                    {draggingFromFolder && !lastSessionsOpen && organizable ? (
                      <div data-session-ungroup-zone="">
                        <FolderTree className="icon-xs shrink-0" strokeWidth={1.5} />
                        <Text as="span" size="caption" tone="inherit">
                          {t("Drop here to remove from folder")}
                        </Text>
                      </div>
                    ) : null}
                    {projectlessRemoteRows.map((session) => (
                      <SessionCard
                        key={`${session.cwd}:${session.id}`}
                        session={session}
                        isActive={session.id === activeRemoteId}
                        isSelected={false}
                        busy={busySessionIds.has(session.id)}
                        wait={sessionWaits?.get(session.id)}
                        startedAt={liveAgentsById.get(session.id)?.startedAt}
                        inputKind={liveAgentsById.get(session.id)?.inputKind}
                        done={unseenFinishedIds.has(session.id)}
                        linkedUpdate={linkedSessionUpdateIds.has(session.id)}
                        needsApproval={approvalSessionIds.has(session.id)}
                        groupDelayMs={listDisplay.groupDelayMs}
                        density={listDisplay.density}
                        showModel={listDisplay.showModel}
                        showBranch={false}
                        remoteMachineName={projectlessMachineName(session.cwd)}
                        onSelect={(id, event) => {
                          onSelectRemoteSession?.(session.cwd, id, {
                            preview: (event.detail ?? 0) < 2,
                          });
                        }}
                        onArchive={(_, archived) => {
                          void runGlobalSessionAction(session, "archive", archived).catch(() => {});
                        }}
                        onDelete={() => {
                          void runGlobalSessionAction(session, "delete").catch(() => {});
                        }}
                      />
                    ))}
                  </>
                )}
              </div>
            </SessionSearchQueryContext.Provider>
          )}
        </layoutMotion.div>
        {tab === "changes" ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <PullRequestOpenContext.Provider value={openSourceControlPullRequest}>
              <SourceControlPullRequestSessions
                cwd={cwd}
                sessions={projectSessions}
                busyIds={liveBusyIds}
                approvalIds={liveApprovalIds}
                waitingIds={sessionWaits}
                onOpenSession={(id) => void onSelectSession(id)}
                onRepairChecks={remoteProject ? undefined : onRepairChecks}
              >
                <SourceControl
                  cwd={gitRoot}
                  sessionCwd={remoteProject ? undefined : sessionGitCwd}
                  repositoryPaths={repositoryPaths}
                  onOpenRepository={onOpenRepository}
                  enabled={panelOpen}
                  textHarness={textHarness}
                  selectedPath={selectedDiffPath}
                  selectedKind={selectedDiffKind}
                  selectedSha={selectedCommitSha}
                  onOpenFile={
                    onOpenDiff ?? ((path) => onOpenFile(path, undefined, { exact: true }))
                  }
                  onOpenInEditor={(path, pin) => onOpenFile(path, undefined, { exact: true, pin })}
                  onOpenAllChanges={onOpenAllChanges ?? (() => {})}
                  onOpenCommit={onOpenCommit ?? (() => {})}
                />
              </SourceControlPullRequestSessions>
            </PullRequestOpenContext.Provider>
          </div>
        ) : null}
        {showSidebarFooter ? (
          <>
            {/* The live-session summary is its own band: a thin divider and a surface step
                set it apart from the scrolling list above, whatever the tab. */}
            <div
              data-live-agents-band
              // The All sessions list already shows every session's state.
              hidden={lastSessionsOpen}
              {...surfaceAttributes(
                { frame: "pane", edge: "top" },
                "mt-1 shrink-0 px-2 pt-2 empty:hidden",
              )}
            >
              <ProjectCloneRail />
              <LiveAgentsPreview
                agents={liveAgents}
                activeSessionId={activeSessionId}
                onSelect={onSelectAgent}
                bottomSpacing={compactRailVisible}
                collapsible
              />
            </div>
            {compactProjectRail ? (
              <>
                {sidebarVisible && !compactRailVisible ? (
                  <SidebarUsageSlot
                    place="pane"
                    className="flex shrink-0 items-center px-2 pb-1 empty:hidden"
                  />
                ) : null}
              </>
            ) : (
              <SidebarAccountFooter
                notificationTriggerRef={sidebarVisible ? notificationTriggerRef : undefined}
                onOpenSettings={onOpenSettings}
                onOpenAccountSettings={openAccountSettings}
              />
            )}
          </>
        ) : null}
      </>
      {sessionMenu ? (
        <ExplorerMenu
          x={sessionMenu.x}
          y={sessionMenu.y}
          items={sessionMenuItems}
          ariaLabel={
            multipleMenuSessions
              ? `${menuSessionIds.length} selected session actions`
              : "Session actions"
          }
          onPick={onSessionMenuPick}
          onClose={closeSessionMenu}
        />
      ) : null}
      {globalSessionMenu && globalMenuSession ? (
        <ExplorerMenu
          x={globalSessionMenu.x}
          y={globalSessionMenu.y}
          ariaLabel={
            globalActionMenu && multipleMenuSessions
              ? `${menuSessions.length} selected session actions`
              : "Session actions"
          }
          items={
            globalActionMenu
              ? sessionMenuItems
              : (() => {
                  const settleLabel = remoteMenuSession
                    ? remoteMenuView?.state === "settling"
                      ? t("Cancel settle")
                      : remoteMenuUndo
                        ? t("Un-settle")
                        : t("Settle")
                    : globalSettle.label;
                  return [
                    ...cancelReminderItems,
                    {
                      kind: "item" as const,
                      id: "settle",
                      label: settleLabel,
                      icon: singleSettleIcon(settleLabel),
                    },
                    reminderItem,
                    {
                      kind: "item" as const,
                      id: "archive",
                      label: globalMenuSession.archived ? t("Unarchive") : t("Archive"),
                      icon: globalMenuSession.archived ? (
                        <RotateCcw className="icon-sm" strokeWidth={1.5} />
                      ) : (
                        <Archive className="icon-sm" strokeWidth={1.5} />
                      ),
                    },
                    {
                      kind: "item" as const,
                      id: "delete",
                      label: t("Delete"),
                      icon: <Trash2 className="icon-sm" strokeWidth={1.5} />,
                      danger: true,
                    },
                  ];
                })()
          }
          onClose={closeSessionMenu}
          onPick={globalActionMenu ? onSessionMenuPick : onPickCopySessionMenu}
        />
      ) : null}
      {workspaceTabMenu}
      {folderMenu ? (
        <ExplorerMenu
          x={folderMenu.x}
          y={folderMenu.y}
          items={folderMenuItems}
          ariaLabel={t("Folder actions")}
          width={300}
          header={
            menuFolder ? (
              <SessionFolderAppearanceMenu
                key={menuFolder.id}
                folder={menuFolder}
                onColor={(value) =>
                  commitSessionFolders(
                    setFolderColor(sessionFoldersRef.current, menuFolder.id, value),
                  )
                }
                onCustomColor={(value) =>
                  commitSessionFolders(
                    setFolderCustomColor(sessionFoldersRef.current, menuFolder.id, value),
                  )
                }
                onIcon={(value) =>
                  commitSessionFolders(
                    setFolderIcon(sessionFoldersRef.current, menuFolder.id, value),
                  )
                }
                onBackground={(value) =>
                  commitSessionFolders(
                    setFolderBackground(sessionFoldersRef.current, menuFolder.id, value),
                  )
                }
              />
            ) : undefined
          }
          onPick={onFolderMenuPick}
          onClose={() => setFolderMenu(null)}
        />
      ) : null}
      {organizeDialogOpen && onOrganizeWithAi ? (
        <OrganizeWithAiDialog
          scope={lastSessionsOpen ? "workspace" : "project"}
          projectName={
            !lastSessionsOpen && cwd && cwd !== "~"
              ? projectDisplayNameFrom(cwd, projectLabels)
              : undefined
          }
          projectCwd={!lastSessionsOpen && cwd && cwd !== "~" ? cwd : undefined}
          onConfirm={(request) => {
            setOrganizeDialogOpen(false);
            onOrganizeWithAi(request);
          }}
          onClose={() => setOrganizeDialogOpen(false)}
        />
      ) : null}
      {newSessionProjectOpen && onNewListedSession ? (
        <NewSessionProjectDialog
          projects={visibleRecents}
          currentProject={cwd}
          onPick={onNewListedSession}
          onClose={() => setNewSessionProjectOpen(false)}
        />
      ) : null}
      {linkingSession ? (
        <LinkSessionWorkItemDialog
          cwd={linkingSession.session.cwd}
          initial={linkingSession.session.linkedWorkItem}
          sessionTitle={sessionDisplayTitle(
            linkingSession.session.title,
            linkingSession.session.harness,
          )}
          onSave={(item) => {
            const { session, global } = linkingSession;
            if (!global) {
              const pending = onSetSessionLinkedWorkItem?.(session.id, item);
              if (pending) void pending.catch(onGlobalActionFailure);
            } else if (!isProjectPasswordLocked(session.cwd)) {
              if (isRemoteProjectPath(session.cwd))
                void changeGlobalMetadata(session, { linkedWorkItem: item ?? null }).catch(
                  onGlobalActionFailure,
                );
              else {
                const pending = onSetLocalSessionLinkedWorkItem?.(session.id, item);
                if (pending)
                  void pending.then(() => lastSessionsData?.refresh()).catch(onGlobalActionFailure);
                else lastSessionsData?.refresh();
              }
            }
            setLinkingSession(null);
          }}
          onClose={() => setLinkingSession(null)}
        />
      ) : null}
      {copyIdFailure ? (
        <Modal title={t("Session ID")} size="sm" onClose={() => setCopyIdFailure(null)}>
          <div className="flex flex-col gap-3">
            <TextField
              label={t("Session ID")}
              hideLabel
              autoFocus
              value={copyIdFailure.value}
              readOnly
              onFocus={(event) => event.currentTarget.select()}
            />
            {copyIdFailure.error ? (
              <InlineError details={copyIdFailure.error}>
                {t("Could not copy the session ID")}
              </InlineError>
            ) : null}
            <Button
              loading={copyIdRetrying}
              onClick={() => {
                if (copyIdRetrying) return;
                const value = copyIdFailure.value;
                setCopyIdRetrying(true);
                void copyText(value)
                  .then(
                    () => setCopyIdFailure(null),
                    (error) => setCopyIdFailure({ value, error: errorText(error) }),
                  )
                  .finally(() => setCopyIdRetrying(false));
              }}
            >
              {t("Copy")}
            </Button>
          </div>
        </Modal>
      ) : null}
      {/* useDragResize owns the drag (Escape cancels), keys and double-click reset through sashProps. */}
      <Sash
        {...sashProps}
        label={t("Resize sidebar")}
        appearance="hidden"
        className="absolute inset-y-0 end-0"
      />
    </aside>
  );

  return (
    <div
      className={`relative flex h-full shrink-0 ${
        railVisible || compactRailVisible || sidebarVisible ? "" : "hidden"
      }`}
    >
      {compactRailVisible ? (
        <CompactProjectRail
          notificationTriggerRef={notificationTriggerRef}
          onOpenLastSessions={onOpenLastSessions}
          lastSessionsOpen={lastSessionsOpen}
          onPreviewSession={onPreviewSession}
          recoveryControl={recoveryControl}
          cwd={cwd}
          workingSessions={workingSessionsRail}
          hasWaitingProjects={hasWaitingProjects}
          recents={visibleRecents}
          tabShown={open}
          inboxUnseen={inboxUnseen}
          onSelectProject={onSelectProject}
          onOpenProjectNavigation={
            onOpenProject ? (anchor) => setProjectNavigationAnchor(anchor) : undefined
          }
          projectNavigationOpen={Boolean(projectNavigationAnchor)}
          onOpenWorkspace={() => {
            if (!sidebarAvailable || lastSessionsOpen) onShowWorkspace?.();
            if (!open) setDrawerOpen(!drawerVisible);
          }}
          searchActive={searchActive}
          onOpenInbox={onOpenInbox}
          inboxActive={inboxActive}
          onOpenNotificationSettings={onOpenNotificationSettings}
          onOpenNotes={notesEnabled ? onOpenNotes : undefined}
          onOpenServers={onOpenServers}
          serversActive={serversActive}
          notesActive={notesActive}
          onOpenTasks={onOpenTasks}
          tasksActive={tasksActive}
          socialActive={socialActive}
          assistantActive={assistantActive}
          onOpenSettings={onOpenSettings}
          onOpenAccountSettings={openAccountSettings}
          onLeaveActive={onGoBack}
          recentSessions={recentSessions}
          activeSessionId={activeSessionId}
          onSelectAgent={onSelectAgent}
        />
      ) : null}
      {railMounted && onSelectProject && onOpenProject ? (
        <ProjectRail
          notificationTriggerRef={railVisible ? notificationTriggerRef : undefined}
          onOpenNoProject={onOpenNoProject}
          onOpenLastSessions={onOpenLastSessions}
          lastSessionsOpen={lastSessionsOpen}
          onSelectListedSession={onSelectListedSession}
          onPreviewSession={onPreviewSession}
          onOpenCrewSession={onOpenCrewSession}
          onRenameProjectFolder={onRenameProjectFolder}
          recoveryControl={recoveryControl}
          visible={railVisible}
          cwd={cwd}
          recents={recents}
          inboxUnseen={inboxUnseen}
          busyPaths={busyProjectPaths}
          waitingPaths={waitingProjectPaths}
          liveAgents={liveAgents}
          activeSessionId={activeSessionId}
          onSelectAgent={onSelectAgent}
          recentSessions={recentSessions}
          searchActive={searchActive}
          onOpenInbox={onOpenInbox}
          inboxActive={inboxActive}
          notesEnabled={notesEnabled}
          onOpenNotes={onOpenNotes}
          onOpenServers={onOpenServers}
          serversActive={serversActive}
          notesActive={notesActive}
          onOpenTasks={onOpenTasks}
          tasksActive={tasksActive}
          socialActive={socialActive}
          assistantActive={assistantActive}
          onCollapse={compactProjectRail ? onToggleProjectRail : undefined}
          onSelectProject={onSelectProject}
          onOpenProject={onOpenProject}
          onOpenSyncedProject={onOpenSyncedProject}
          onRemoveProject={onRemoveProject}
          settingsOpen={settingsOpen}
          settingsDialogOpen={settingsDialogOpen}
          settingsSection={settingsSection}
          onOpenSettings={onOpenSettings}
          onOpenNotificationSettings={onOpenNotificationSettings}
          onSelectSettingsSection={onSelectSettingsSection}
          onCloseSettings={onCloseSettings}
        />
      ) : null}
      {compactRailVisible && projectNavigationAnchor && onSelectProject && onOpenProject ? (
        <Popover
          anchor={projectNavigationAnchor}
          side="right"
          align="start"
          size="lg"
          maxHeight={760}
          onDismiss={() => setProjectNavigationAnchor(null)}
          kind="dialog"
          aria-label={t("Projects and groups")}
          data-project-navigation-flyout
          // The popover bounds its own height to the room left in the window. The ledger is
          // the one scroll owner, so the nested rail has to be allowed to shrink to fit.
          className="flex min-h-0 flex-col [&>nav]:min-h-0 [&>nav]:w-full! [&>nav]:max-w-full [&>nav]:flex-1 [&>nav]:shrink"
        >
          <ProjectsFlyoutChrome
            railVisible={railVisible}
            onNewProject={() => {
              setProjectNavigationAnchor(null);
              void onOpenProject();
            }}
            onExpand={() => {
              setProjectNavigationAnchor(null);
              onToggleProjectRail?.();
            }}
          >
            {(projectFilter) => (
              <ProjectRail
                onOpenNoProject={
                  onOpenNoProject &&
                  (() => {
                    setProjectNavigationAnchor(null);
                    onOpenNoProject();
                  })
                }
                visible
                presentation="navigator"
                projectFilter={projectFilter}
                resizable={false}
                cwd={cwd}
                recents={recents}
                onSelectProject={(path) => {
                  setProjectNavigationAnchor(null);
                  onSelectProject(path);
                }}
                onOpenProject={() => {
                  setProjectNavigationAnchor(null);
                  return onOpenProject();
                }}
                onOpenSyncedProject={onOpenSyncedProject}
                onRemoveProject={onRemoveProject}
                onRenameProjectFolder={onRenameProjectFolder}
                onOpenCrewSession={
                  onOpenCrewSession
                    ? (target) => {
                        setProjectNavigationAnchor(null);
                        return onOpenCrewSession(target);
                      }
                    : undefined
                }
                onPreviewSession={
                  onPreviewSession
                    ? (id, options) => {
                        setProjectNavigationAnchor(null);
                        onPreviewSession(id, options);
                      }
                    : undefined
                }
                onSelectAgent={
                  onSelectAgent
                    ? (id) => {
                        setProjectNavigationAnchor(null);
                        onSelectAgent(id);
                      }
                    : undefined
                }
                activeSessionId={activeSessionId}
                liveAgents={liveAgents}
                // The sidebar below the rail already shows the canonical live summary; the
                // popup only repeats it when no sidebar surface is on screen.
                showLiveAgents={!(sidebarVisible || drawerRendered)}
                recentSessions={recentSessions}
                busyPaths={busyProjectPaths}
                waitingPaths={waitingProjectPaths}
                onOpenSettings={closeProjectNavigationThen(onOpenSettings)}
                onSelectSettingsSection={onSelectSettingsSection}
                onOpenNotificationSettings={onOpenNotificationSettings}
                notesEnabled={notesEnabled}
                onOpenInbox={closeProjectNavigationThen(onOpenInbox)}
                onOpenNotes={closeProjectNavigationThen(onOpenNotes)}
                onOpenServers={closeProjectNavigationThen(onOpenServers)}
                onOpenTasks={closeProjectNavigationThen(onOpenTasks)}
              />
            )}
          </ProjectsFlyoutChrome>
        </Popover>
      ) : null}
      {sidebarVisible ? sidebarContent : null}
      {drawerRendered ? (
        // Pinned to the right edge, so the sidebar slides in as the width grows. Below
        // MAIN_PANE_MIN_WIDTH + compact rail + SESSION_SIDEBAR_WIDTH_MIN (596px) it floats
        // over the workspace instead of squeezing it.
        <div
          ref={drawerRef}
          data-sidebar-drawer={drawerClosing ? "closing" : "open"}
          inert={drawerClosing || undefined}
          className={`flex shrink-0 justify-end overflow-hidden max-[596px]:absolute max-[596px]:inset-y-0 max-[596px]:start-[calc(var(--ui-space-12)+var(--ui-space-2))] max-[596px]:z-(--layer-pane-sheet) ${
            drawerClosing ? "pointer-events-none" : ""
          }`}
        >
          {sidebarContent}
        </div>
      ) : null}
    </div>
  );
}

// oxlint-disable-next-line bycoda/compiler-owns-memo -- equal parent props still run the Sidebar body with the compiler alone
export const Sidebar = memo(SidebarComponent);

/**
 * Header and project search for the compact Projects flyout. The canonical list below is the
 * only place a project is chosen; search narrows that list instead of opening a second picker.
 */
function ProjectsFlyoutChrome({
  railVisible,
  onNewProject,
  onExpand,
  children,
}: {
  railVisible: boolean;
  onNewProject: () => void;
  onExpand: () => void;
  children: (projectFilter: string) => ReactNode;
}) {
  const t = useT();
  const [filter, setFilter] = useState("");
  return (
    <>
      <div className="flex shrink-0 flex-col gap-1.5 px-2 pb-1.5 pt-2">
        <div className="flex items-center gap-1 ps-1">
          <Text
            as="span"
            truncate
            size="body"
            tone="inherit"
            weight="medium"
            className="min-w-0 flex-1"
          >
            {t("Projects and groups")}
          </Text>
          <Button
            variant="ghost"
            motion="none"
            iconOnly
            label={t("New project")}
            onClick={onNewProject}
          >
            <Plus className="icon-md" aria-hidden />
          </Button>
          <Button
            variant="ghost"
            motion="none"
            iconOnly
            label={t("Toggle sidebar")}
            pressed={railVisible}
            onClick={onExpand}
          >
            <PanelLeft className="icon-md" aria-hidden />
          </Button>
        </div>
        <SearchInputGroup appearance="field" className="min-w-0">
          <Search className="icon-xs shrink-0" />
          <SearchInput
            focusOwner="group"
            type="text"
            value={filter}
            placeholder={t("Search projects…")}
            aria-label={t("Search projects")}
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            onChange={(event) => setFilter(event.target.value)}
            className="w-full min-w-0"
          />
        </SearchInputGroup>
      </div>
      {children(filter)}
    </>
  );
}

/** Project picker whose rows open the shared project context menu. */
function SearchableProjectPickerWithMenu({
  onRemoveProject,
  onOpenNotificationSettings,
  ...pickerProps
}: Omit<
  ComponentProps<typeof SearchableProjectPicker>,
  "onProjectContextMenu" | "projectMenuActive"
> & {
  onRemoveProject?: Props["onRemoveProject"];
  onOpenNotificationSettings?: (projectPath?: string) => void;
}) {
  useLocale();
  const projectMenu = useProjectMenu({
    onRemoveProject,
    onOpenNotificationSettings,
  });
  return (
    <>
      <SearchableProjectPicker
        {...pickerProps}
        onProjectContextMenu={projectMenu.open}
        projectMenuActive={projectMenu.isActive}
      />
      {projectMenu.element}
    </>
  );
}

function SidebarProjectPicker({
  cwd,
  remoteStatus,
  onSelectWorkspace,
  worktreeTabStats,
  workspaceSwitchPending,
  workspaceSwitchError,
  recents,
  busy,
  onSelectProject,
  onOpenProject,
  onRemoveProject,
  onNew,
  onChooseNewSessionProject,
  onOpenInbox,
  onOpenNotificationSettings,
  onOpenNotes,
  onOpenServers,
  onOpenTasks,
  inboxActive = false,
  notesActive = false,
  serversActive = false,
  tasksActive = false,
  socialActive = false,
  assistantActive = false,
  inboxUnseen = false,
}: {
  cwd: string;
  remoteStatus?: ReactNode;
  onSelectWorkspace?: Props["onSelectWorkspace"];
  worktreeTabStats?: Props["worktreeTabStats"];
  workspaceSwitchPending?: boolean;
  workspaceSwitchError?: string;
  recents: RecentProject[];
  busy: boolean;
  onSelectProject: (path: string) => void;
  onOpenProject?: Props["onOpenProject"];
  onRemoveProject?: Props["onRemoveProject"];
  onNew?: () => string | void;
  onChooseNewSessionProject?: () => void;
  onOpenInbox?: () => void;
  onOpenNotificationSettings?: (projectPath?: string) => void;
  onOpenNotes?: () => void;
  onOpenServers?: () => void;
  onOpenTasks?: () => void;
  inboxActive?: boolean;
  notesActive?: boolean;
  serversActive?: boolean;
  tasksActive?: boolean;
  socialActive?: boolean;
  assistantActive?: boolean;
  inboxUnseen?: boolean;
}) {
  const [inboxMenu, setInboxMenu] = useState<{ x: number; y: number } | null>(null);
  const inboxTrigger = useRef<HTMLElement | null>(null);
  const tools = useSidebarTools({
    cwd,
    inboxUnseen,
    inboxActive,
    notesActive,
    serversActive,
    tasksActive,
    socialActive,
    assistantActive,
    onOpenInbox,
    onOpenNotes,
    onOpenServers,
    onOpenTasks,
    onOpenInboxMenu: (x, y) => {
      inboxTrigger.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setInboxMenu({ x, y });
    },
  });
  return (
    <PaneHeader
      dragRegion
      className="sidebar-project-picker"
      data-workspace-header={remoteStatus ? true : undefined}
      trailing={
        onNew ? (
          <WorkspaceNewSessionButton onNew={onNew} onChooseProject={onChooseNewSessionProject} />
        ) : null
      }
      actions={<SidebarToolRow tools={tools} />}
    >
      {remoteStatus}
      <SearchableProjectPickerWithMenu
        cwd={cwd}
        recents={recents}
        busy={busy}
        onSelectProject={onSelectProject}
        onOpenProject={onOpenProject}
        onRemoveProject={onRemoveProject}
        onOpenNotificationSettings={onOpenNotificationSettings}
      />
      <SidebarWorkspaceSwitcher
        cwd={cwd}
        showProjectIdentity={false}
        tabStats={worktreeTabStats}
        onSelect={onSelectWorkspace}
        pending={workspaceSwitchPending}
        switchError={workspaceSwitchError}
      />
      {inboxMenu ? (
        <InboxNotificationMenu
          {...inboxMenu}
          projectPaths={railProjectKeys(recents, cwd)}
          onOpenSettings={onOpenNotificationSettings}
          onClose={() => {
            setInboxMenu(null);
            inboxTrigger.current?.focus();
          }}
        />
      ) : null}
    </PaneHeader>
  );
}

function CompactProjectRail({
  notificationTriggerRef,
  onOpenLastSessions,
  lastSessionsOpen,
  recoveryControl,
  cwd,
  workingSessions,
  hasWaitingProjects,
  recents,
  tabShown,
  inboxUnseen,
  onOpenProjectNavigation,
  projectNavigationOpen,
  onOpenWorkspace,
  searchActive,
  onOpenInbox,
  inboxActive,
  onOpenNotificationSettings,
  onOpenNotes,
  onOpenServers,
  notesActive,
  serversActive = false,
  onOpenTasks,
  tasksActive,
  socialActive,
  assistantActive = false,
  onOpenSettings,
  onOpenAccountSettings,
  onLeaveActive,
}: {
  onOpenLastSessions?: () => void;
  lastSessionsOpen?: boolean;
  cwd: string;
  /** The working count on the Workspace action, and the localized total it stands for. */
  workingSessions?: { badge: ReactNode; label: string };
  hasWaitingProjects: boolean;
  recoveryControl?: ReactNode;
  notificationTriggerRef?: (element: HTMLSpanElement | null) => void;
  recents: RecentProject[];
  tabShown: boolean;
  inboxUnseen: boolean;
  onSelectProject?: (path: string) => void;
  onOpenProjectNavigation?: (anchor: HTMLElement) => void;
  projectNavigationOpen?: boolean;
  onOpenWorkspace: () => void;
  searchActive: boolean;
  onOpenInbox?: () => void;
  inboxActive: boolean;
  onOpenNotificationSettings?: (projectPath?: string) => void;
  onOpenNotes?: () => void;
  onOpenServers?: () => void;
  notesActive: boolean;
  serversActive?: boolean;
  onOpenTasks?: () => void;
  tasksActive: boolean;
  socialActive: boolean;
  assistantActive?: boolean;
  onOpenSettings?: () => void;
  onOpenAccountSettings?: () => void;
  onLeaveActive?: () => void;
  recentSessions?: RecentSessionsSource;
  activeSessionId?: string;
  onSelectAgent?: (sessionId: string) => void;
  onPreviewSession?: (sessionId: string, options?: { keepOpen?: boolean }) => void;
}) {
  const t = useT();
  const [inboxMenu, setInboxMenu] = useState<{ x: number; y: number } | null>(null);
  const inboxTrigger = useRef<HTMLElement | null>(null);
  const action = (active: boolean, open?: () => void) =>
    active && onLeaveActive ? onLeaveActive : open;
  const workspaceActive =
    !searchActive &&
    !inboxActive &&
    !notesActive &&
    !serversActive &&
    !tasksActive &&
    !socialActive &&
    !assistantActive;
  const tools = useSidebarTools({
    cwd,
    inboxUnseen,
    inboxActive,
    notesActive,
    serversActive,
    tasksActive,
    socialActive,
    assistantActive,
    onOpenInbox,
    onOpenNotes,
    onOpenServers,
    onOpenTasks,
    onOpenInboxMenu: (x, y) => {
      inboxTrigger.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setInboxMenu({ x, y });
    },
  });

  return (
    <nav
      aria-label={t("Project shortcuts")}
      data-compact-project-rail
      className="sidebar-glass relative flex h-full w-14 shrink-0 flex-col items-center"
    >
      <Divider
        decorative
        orientation="vertical"
        data-compact-rail-divider
        className="pointer-events-none absolute bottom-0 right-0 top-0"
      />
      <div
        data-compact-rail-actions
        className="flex min-h-0 w-full flex-col items-center gap-1.5 overflow-y-auto px-1 py-1.5"
      >
        {tools.map((tool) => (
          <CompactRailAction
            key={tool.id}
            label={tool.dot ? t("Inbox, new items") : tool.label}
            command={tool.command}
            icon={tool.icon}
            active={tool.active}
            dot={Boolean(tool.dot)}
            disabledReason={tool.disabledReason}
            onClick={tool.id === "social" ? tool.onSelect : action(tool.active, tool.onSelect)}
            onIntent={tool.onIntent}
            onOpenContextMenu={tool.onOpenContextMenu}
          />
        ))}
        {/* Match the full sidebar's order: tools, then work sections. */}
        <Divider decorative inset="sm" className="shrink-0" />
        {onOpenProjectNavigation ? (
          <CompactRailAction
            label={t("Projects and groups")}
            icon={FolderTree}
            active={projectNavigationOpen}
            badge={
              hasWaitingProjects ? (
                <Clock aria-hidden className="icon-xs text-(--color-active)" strokeWidth={1.5} />
              ) : undefined
            }
            badgeLabel={hasWaitingProjects ? t("Waiting") : undefined}
            popup
            onClick={onOpenProjectNavigation}
          />
        ) : null}
        {onOpenLastSessions ? (
          <CompactRailAction
            label={t("All sessions")}
            icon={MessageMultiple}
            active={lastSessionsOpen}
            onClick={onOpenLastSessions}
          />
        ) : null}
        {/* Always present so the rail does not jump; selected while the workspace is on screen.
            Last sessions fills the same pane, so the workspace is not on screen then. */}
        <CompactRailAction
          label={t("Workspace")}
          icon={Chatting}
          active={tabShown && workspaceActive && !lastSessionsOpen}
          badge={workingSessions?.badge}
          badgeLabel={workingSessions?.label}
          onClick={onOpenWorkspace}
        />
      </div>
      <div className="min-h-2 flex-1" />
      <SidebarAccountFooter
        compact
        notificationTriggerRef={notificationTriggerRef}
        recoveryControl={recoveryControl}
        onOpenSettings={onOpenSettings}
        onOpenAccountSettings={onOpenAccountSettings}
      />
      {inboxMenu ? (
        <InboxNotificationMenu
          {...inboxMenu}
          projectPaths={railProjectKeys(recents, cwd)}
          onOpenSettings={onOpenNotificationSettings}
          onClose={() => {
            setInboxMenu(null);
            inboxTrigger.current?.focus();
          }}
        />
      ) : null}
    </nav>
  );
}

function CompactRailAction({
  onIntent,
  label,
  command,
  disabledReason,
  icon: Icon,
  active = false,
  dot = false,
  badge,
  badgeLabel,
  popup = false,
  onClick,
  onOpenContextMenu,
  ref,
}: {
  label: string;
  command?: string;
  disabledReason?: string;
  icon: typeof PanelLeft;
  active?: boolean;
  dot?: boolean;
  /** A CountBadge pinned to the icon corner; it is hidden from assistive technology. */
  badge?: ReactNode;
  /** What the badge counts, announced live and read as the button's description. */
  badgeLabel?: string;
  /** Opens a dialog anchored to the button: `active` means open, not pressed. */
  popup?: boolean;
  onClick?: (anchor: HTMLButtonElement) => void;
  onIntent?: () => void;
  onOpenContextMenu?: (x: number, y: number) => void;
  ref?: Ref<HTMLButtonElement>;
}) {
  useLocale();
  const shortcut = useKeybindingShortcut(command ?? "");
  const badgeLabelId = useId();
  const sharedProps = {
    variant: "ghost" as const,
    motion: "none" as const,
    ref,
    type: "button" as const,
    "aria-label": label,
    "aria-describedby": badgeLabel ? badgeLabelId : undefined,
    ...(popup
      ? { "aria-haspopup": "dialog" as const, "aria-expanded": active, selected: active }
      : { "aria-pressed": active }),
    disabled: !onClick,
    onPointerEnter: onIntent,
    onFocus: onIntent,
    onClick: onClick
      ? (event: ReactMouseEvent<HTMLButtonElement>) => onClick(event.currentTarget)
      : undefined,
    onContextMenu: onOpenContextMenu
      ? (event: ReactMouseEvent<HTMLButtonElement>) => {
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.focus();
          onOpenContextMenu(event.clientX, event.clientY);
        }
      : undefined,
    onKeyDown: onOpenContextMenu
      ? (event: ReactKeyboardEvent<HTMLButtonElement>) => {
          if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.focus();
          const rect = event.currentTarget.getBoundingClientRect();
          onOpenContextMenu(rect.right, rect.top);
        }
      : undefined,
  };
  const marks = (
    <>
      {dot ? <StatusDot label={label} aria-hidden className="absolute right-1 top-1" /> : null}
      {badgeLabel ? (
        <span id={badgeLabelId} className="sr-only">
          <LiveText text={badgeLabel} />
        </span>
      ) : null}
    </>
  );
  // The rail shows no text, so the name is the hover/focus hint, with the shortcut when bound.
  return (
    <Button
      {...sharedProps}
      iconOnly
      label={label}
      tooltip={label}
      disabledReason={disabledReason}
      shortcut={shortcut || undefined}
      tooltipSide="right"
      badge={badge ?? undefined}
      className="relative shrink-0"
    >
      <Icon
        className={`icon-sm ${dot ? "compact-rail-icon-with-dot" : ""}`}
        strokeWidth={1.5}
        aria-hidden
      />
      {marks}
    </Button>
  );
}

function WorkspaceNewSessionButton({
  onNew,
  onChooseProject,
}: {
  onNew?: () => void;
  onChooseProject?: () => void;
}) {
  const t = useT();
  const shortcut = useKeybindingShortcut("Tab: New");
  const label = t("New session");
  const actions = onChooseProject
    ? // The lone action opens the project chooser, so the arrow runs it in one click.
      [
        {
          id: "project",
          label: t("Choose project"),
          popup: "dialog" as const,
          onSelect: onChooseProject,
        },
      ]
    : [];
  if (onNew && actions.length > 0)
    return (
      <SplitButton
        label={label}
        menuLabel={t("Session actions")}
        collapseLabel="container"
        tone="accent"
        motion="none"
        variant="ghost"
        divided
        size="sm"
        startIcon={<NewSession className="icon-sm" />}
        onClick={onNew}
        onContextMenu={
          onChooseProject &&
          ((event) => {
            event.preventDefault();
            onChooseProject();
          })
        }
        shortcut={shortcut || undefined}
        data-session-selection-keep
        data-usage-guide="new-session"
        actions={actions}
      />
    );
  return (
    <Button
      aria-haspopup={!onNew && onChooseProject ? "dialog" : undefined}
      collapseLabel="container"
      shortcut={shortcut || undefined}
      motion="none"
      variant="ghost"
      size="sm"
      tone="accent"
      startIcon={<NewSession className="icon-sm" />}
      onClick={onNew ?? onChooseProject}
      data-session-selection-keep
      data-usage-guide="new-session"
    >
      {label}
    </Button>
  );
}

function SessionOptions({
  active,
  filterLabel,
  panel,
}: {
  active: boolean;
  filterLabel?: string;
  panel: (anchor: HTMLButtonElement, close: () => void) => ReactNode;
}) {
  const t = useT();
  const label = t("View");
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  return (
    <>
      <Button
        variant="ghost"
        motion="none"
        iconOnly
        label={label}
        selected={anchor !== null || active}
        badge={filterLabel ? <StatusDot data-session-filter-indicator="" /> : undefined}
        aria-description={filterLabel}
        aria-haspopup="dialog"
        aria-expanded={anchor !== null}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => setAnchor(anchor ? null : event.currentTarget)}
        data-session-selection-keep
        data-session-view-trigger=""
      >
        <SlidersHorizontal className="icon-sm" strokeWidth={1.5} />
      </Button>
      {anchor ? panel(anchor, () => setAnchor(null)) : null}
    </>
  );
}

type FolderEntry = Extract<SessionListEntry, { kind: "folder" }>;

const SPRING_OPEN_FOLDER_DELAY_MS = 450;
const LOOSE_GROUP_DWELL_MS = 180;

function sameDropTarget(a: SessionListDropTarget | null, b: SessionListDropTarget | null): boolean {
  if (!a || !b) return a === b;
  if (a.kind !== b.kind) return false;
  if (a.kind === "pinned" || a.kind === "ungroup") return true;
  if (a.kind === "insert" && b.kind === "insert") {
    return (
      a.id === b.id && a.place === b.place && !!a.dwell === !!b.dwell && !!a.noLine === !!b.noLine
    );
  }
  return (a as { id: string }).id === (b as { id: string }).id;
}

/** The short action shown inline on the compact drag chip. */
function dropTargetLabel(target: SessionListDropTarget): string | undefined {
  switch (target.kind) {
    case "session":
      return t("Release to group");
    case "pinned":
      return t("Release to pin");
    case "folder":
      return t("Release to add to the folder");
    case "ungroup":
      return t("Remove from folder");
    case "insert":
      return undefined;
  }
}

/**
 * Marks the one row a dragged session would land on, in the shared drop-indicator vocabulary:
 * a crisp insertion line for reorderable inserts, a clean inset ring for grouping, folders,
 * pinned, or the ungroup drop zone.
 */
function markSessionListTarget(target: SessionListDropTarget | null) {
  if (!target) {
    clearDropIndicator();
    return;
  }
  if (target.kind === "insert") {
    if (target.noLine) {
      clearDropIndicator();
      return;
    }
    const card = [...document.querySelectorAll<HTMLElement>("[data-session-card]")].find(
      (el) => el.dataset.sessionCard === target.id,
    );
    setDropIndicator(card ?? null, target.place);
    return;
  }
  if (target.kind === "session") {
    const card = [...document.querySelectorAll<HTMLElement>("[data-session-card]")].find(
      (el) => el.dataset.sessionCard === target.id,
    );
    setDropIndicator(card ?? null, "group");
    return;
  }
  if (target.kind === "ungroup") {
    setDropIndicator(document.querySelector<HTMLElement>("[data-session-ungroup-zone]"), "inside");
    return;
  }
  const scope =
    target.kind === "folder"
      ? [...document.querySelectorAll<HTMLElement>("[data-session-folder]")].find(
          (el) => el.dataset.sessionFolder === target.id,
        )
      : document.querySelector<HTMLElement>("[data-pinned-sessions]");
  setDropIndicator(scope?.querySelector<HTMLElement>("[data-folder-row]") ?? null, "inside");
}

const SESSION_PREFETCH_DELAY_MS = 120;
/** Rows created this recently slide in; older ones are just being listed. */

/** The inline filter text, so rows can highlight what matched without threading a prop through every group. */
const SessionSearchQueryContext = createContext("");
/** Plain text with the characters the inline session filter matched accented. */
function SessionSearchText({ text }: { text: string }) {
  const query = useContext(SessionSearchQueryContext);
  const hit = query.trim() ? fuzzyMatch(query, text) : null;
  return <MatchText text={text} positions={hit?.positions ?? []} active={hit !== null} />;
}

/** How long a still press takes to start selecting. */
const LONG_PRESS_MS = 450;

// Rows are built inside SessionListWindow's render callback, which the compiler does not memoize,
// so without this every visible card re-runs whenever the row renderer changes.
// oxlint-disable-next-line bycoda/compiler-owns-memo -- rows come from a render callback the compiler does not memoize
const SessionCard = memo(function SessionCard({
  remoteMachineName,
  copyMachine,
  showProjectAppearance = false,
  projectGrouped = false,
  session,
  isActive,
  isSelected,
  selectionMode = false,
  busy,
  wait,
  opening = false,
  startedAt,
  done,
  linkedUpdate,
  needsApproval,
  inputKind,
  dropTarget,
  dropDwell = false,
  isBeingDragged = false,
  groupDelayMs,
  density,
  showModel,
  showBranch,
  inPinnedSection = false,
  sectioned = false,
  doneAsDot = false,
  sectionPeek = false,
  sectionState,
  onPin,
  onSelect,
  onLongPress,
  onOpenWorkItem,
  onPrefetch,
  onPlaceOnPane,
  onPopOut,
  onListDrop,
  onListDropTargetChange,
  onSpringOpenFolder,
  onDragStartIds,
  onDragEndIds,
  onContextMenu,
  settleable = false,
  settleCommand,
  onArchive,
  onRename,
  onDelete,
  renameEditor,
  titleFeedback,
  jumpHint,
  onMiddleClick,
}: {
  remoteMachineName?: string;
  /** The machine of a session that belongs to another copy of this project: icon and tooltip only. */
  copyMachine?: { label: string; local: boolean };
  showProjectAppearance?: boolean;
  projectGrouped?: boolean;
  session: SessionSummary;
  isActive: boolean;
  isSelected: boolean;
  selectionMode?: boolean;
  busy: boolean;
  /** Set when the agent yielded and background work or delegated children still run. */
  wait?: SessionWait | null;
  startedAt?: number;
  /** Clicked and still loading before it opens. */
  opening?: boolean;
  done: boolean;
  linkedUpdate: boolean;
  needsApproval: boolean;
  inputKind?: LiveAgent["inputKind"];
  /** Ready to group with the dragged session. */
  dropTarget?: boolean;
  /** The dragged session rests on this card, counting down to grouping. */
  dropDwell?: boolean;
  /** Whether this card is part of an active single or multi-selection drag. */
  isBeingDragged?: boolean;
  groupDelayMs: number;
  density: SessionListDensity;
  showModel: boolean;
  showBranch: boolean;
  /** Listed directly under the Pinned header, which already says it is pinned. */
  inPinnedSection?: boolean;
  /** In a status or date section: the row drops its second time, computer mark and earlier
   *  providers. Its details still list them. */
  sectioned?: boolean;
  /** Grouped by date: finished shows as a dot beside the time. */
  doneAsDot?: boolean;
  /** The one session a collapsed section keeps in view: project, title and time only. */
  sectionPeek?: boolean;
  /** The state the section header names, so the row does not repeat it. */
  sectionState?: SessionRowStatusKind;
  onPin?: (sessionId: string, pinned: boolean) => void;
  onSelect: (
    sessionId: string,
    event: {
      shiftKey: boolean;
      ctrlKey: boolean;
      metaKey: boolean;
      detail?: number;
    },
  ) => void;
  /** Held without moving: start selecting from this card. */
  onLongPress?: (sessionId: string) => void;
  onOpenWorkItem?: (item: LinkedWorkItem, sessionId: string) => void;
  onPrefetch?: (sessionId: string) => void;
  onPlaceOnPane?: (sessionId: string, targetId: string, edge: PaneEdge) => void;
  onPopOut?: (sessionId: string, position: WindowMovePosition) => void;
  onListDrop?: (draggedId: string, target: SessionListDropTarget) => void;
  onListDropTargetChange?: (target: SessionListDropTarget | null) => void;
  onSpringOpenFolder?: (folderId: string) => void;
  onDragStartIds?: (sessionId: string) => readonly string[];
  onDragEndIds?: () => void;
  onContextMenu?: (sessionId: string, e: ReactMouseEvent<HTMLDivElement>) => void;
  /** A session of this computer's Host: offers Settle / Un-settle. */
  settleable?: boolean;
  settleCommand?: SessionSettleCommand;
  onArchive?: (sessionId: string, archived: boolean) => void;
  onRename?: (sessionId: string) => void;
  onDelete?: (sessionId: string) => void;
  renameEditor?: ReactNode;
  titleFeedback?: ReactNode;
  /** `1`–`9` keyboard jump hint shown while Alt is held in All sessions. */
  jumpHint?: number;
  /** Middle-click quick action (Settle / Un-settle in All sessions). */
  onMiddleClick?: () => void;
}) {
  const t = useT();
  const projectless = !!projectlessMachineSession(session.cwd);
  const compact = density === "compact";
  const detailed = density === "detailed";
  // "All sessions" names the row's project unless a project group header already does.
  const projectNamed = showProjectAppearance && !projectGrouped;
  const projectLine = projectNamed && !compact;
  const noProject = isProjectlessCwd(session.cwd);
  const project = useSessionProjectAppearance(
    projectless ? "~" : session.cwd,
    projectLine ? "md" : "xs",
  );
  const projectLabel = noProject ? t("Standalone chats") : project.name;
  const projectIcon = noProject ? (
    <StandaloneChat className={projectLine ? "icon-md" : "icon-xs"} />
  ) : (
    project.icon
  );
  const appearance = useSessionAppearance(session.id, session.cwd);
  const providerHistory = sessionProviderHistory(session);
  const format = useFormat();
  const skipClickUntil = useRef(0);
  const skipNextClick = useRef(false);
  const cancelSessionDrag = useRef<(() => void) | null>(null);
  const cancelLongPress = useRef<(() => void) | null>(null);
  const detailTimer = useRef<number | null>(null);
  const releaseDetailWatch = useRef<(() => void) | null>(null);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Cleans up drag, long-press, detail timer and detail watch resources on unmount.
  useEffect(
    () => () => {
      cancelSessionDrag.current?.();
      cancelLongPress.current?.();
      if (detailTimer.current != null) window.clearTimeout(detailTimer.current);
      releaseDetailWatch.current?.();
    },
    [],
  );
  const [pressing, setPressing] = useState(false);
  const prefetchTimer = useRef<number | null>(null);
  const detailRootRef = useRef<HTMLDivElement>(null);
  const detailId = useId();
  const [detailOpen, setDetailOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  // The card is a hover preview: the pointer can cross into it and wheel scrolls its list.
  const orchestrationHover = useHoverCard({
    side: "right",
    align: "end",
    size: "sm",
    maxHeight: 320,
    flow: "scroll",
    variant: "preview",
    "aria-label": t("Subagents"),
  });
  const orchestration = session.orchestration;
  // Links name Host sessions; a remote tab's row reads the session it is bound to.
  const remoteBindings = useRemoteSessionBindings();
  const linkSessionId = remoteBindings.sessionFor(session.id) ?? session.id;
  const boundShellId = isRemoteProjectPath(session.cwd)
    ? remoteBindings.shellFor(session.id)
    : undefined;
  // A saved draft, or text typed into this computer's composer and left unsent.
  const localComposerDraft = useUnsentComposerDraft(session.id, !isActive, boundShellId);
  // The Host stamps a pull request `linkedWorkItem` on every session with links, so only projects
  // with links read them; all rows of a project share one project-wide read.
  const projectPullRequests = useProjectPullRequestSummaries(
    session.cwd,
    session.linkedWorkItem?.kind === "pr",
  );
  const draft = !!session.draft || (!isActive && localComposerDraft);
  const orchestrationExpanded = !!orchestration && (isActive || isSelected || busy);
  const orchestrationDone =
    orchestration?.tasks.filter((task) => task.status === "completed").length ?? 0;
  const title = sessionDisplayTitle(session.title, session.harness);
  const gitLabel = session.worktreeRemoved
    ? t("Worktree unavailable")
    : formatGitLabel(session.repo, session.branch);
  const activityAt = session.lastActivityAt ?? session.updatedAt;
  const lastActivity = format.formatDate(activityAt, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const today = useToday();
  const showTime = detailed && new Date(activityAt).toDateString() === today?.toDateString();
  const activityText =
    !showTime || session.workedMs !== undefined ? null : projectNamed ? (
      <SessionShortActivityDate at={activityAt} />
    ) : (
      lastActivity
    );
  const worktree = !!session.worktreeCwd && !session.worktreeRemoved;
  // Standard rows name the branch only; detailed rows add the repository only when it
  // differs from the project already named above the title (owner 2026-11-04: the
  // "bycoda/" prefix repeated the project). The detail card keeps the full label.
  const repoRepeatsProject =
    !!session.repo && session.repo.toLowerCase() === project.name.toLowerCase();
  const branchText =
    session.worktreeRemoved || (density === "detailed" && !repoRepeatsProject)
      ? gitLabel
      : session.branch || gitLabel;
  const statusKind = sessionRowStatusKind({
    issue: session.issue,
    interrupted: session.interrupted,
    needsApproval,
    busy,
    wait,
    opening,
    done,
    draft,
  });
  const working = statusKind === "working" || statusKind === "waiting";
  const idle = statusKind === "idle";
  // A question is more precise than the "Needs approval" header, so its row keeps the word.
  const statusNamed =
    statusKind === sectionState &&
    !(statusKind === "input" && (orchestration || inputKind === "question"));
  const rowPath = (worktree && session.worktreeCwd) || session.cwd;
  const detailPath = parseRemotePath(rowPath)?.hostPath ?? rowPath;
  const status = (
    <SessionRowStatus
      kind={statusKind}
      named={statusNamed}
      doneAsDot={doneAsDot}
      startedAt={startedAt}
      wait={wait}
      needsInputLabel={
        orchestration
          ? t("Needs input")
          : inputKind === "question"
            ? t("Question")
            : t("Need approval")
      }
      time={<RelativeSessionTime at={activityAt} />}
    />
  );

  const linkedWorkItem = session.linkedWorkItem;
  // The user's link, or the newest pull request the Host links to this session (an agent's too),
  // with its state and checks from the project's links.
  const badge = sessionBadgeItem({
    linkedWorkItem,
    pullRequests: projectPullRequests.get(linkSessionId),
  });
  const linkedUpdateDot = linkedUpdate ? (
    <Tooltip
      label={
        linkedWorkItem?.kind === "pr"
          ? t("Linked PR updated since this session")
          : t("Linked issue updated since this session")
      }
    >
      <StatusDot label={t("Linked work item updated")} />
    </Tooltip>
  ) : null;
  const badgeItem = badge?.item;
  const badgeStatus = badge ? prSessionBadgeLabel(badge.pullRequest, t, format.formatNumber) : "";
  const workItemBadge = badgeItem ? (
    <Button
      variant="ghost"
      motion="none"
      type="button"
      data-no-drag
      data-tauri-drag-region="false"
      tooltip={
        badgeItem.kind === "pr"
          ? t("Open PR #{p1} beside this session ({p2}-click for GitHub)", {
              p1: badgeItem.number,
              p2: MOD,
            })
          : t("Open issue #{p1} beside this session ({p2}-click for GitHub)", {
              p1: badgeItem.number,
              p2: MOD,
            })
      }
      aria-label={
        badgeItem.kind === "pr"
          ? `${t("Open PR #{p1}", { p1: badgeItem.number })}${badgeStatus ? `, ${badgeStatus}` : ""}`
          : t("Open issue #{p1}", {
              p1: badgeItem.number,
            })
      }
      onMouseEnter={() => {
        if (onOpenWorkItem) prefetchGithubWorkItem(session.cwd, badgeItem);
      }}
      onFocus={() => {
        if (onOpenWorkItem) prefetchGithubWorkItem(session.cwd, badgeItem);
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (event.metaKey || event.ctrlKey) {
          void openExternal(badgeItem.url).catch(() => undefined);
          return;
        }
        if (onOpenWorkItem) onOpenWorkItem(badgeItem, session.id);
        else void openExternal(badgeItem.url).catch(() => undefined);
      }}
      onAuxClick={(event) => {
        if (event.button !== 1) return;
        event.preventDefault();
        event.stopPropagation();
        void openExternal(badgeItem.url).catch(() => undefined);
      }}
      className="flex shrink-0 items-center gap-0.5 tabular-nums"
    >
      {badgeItem.kind === "pr" ? (
        <PrSessionBadge number={badgeItem.number} pullRequest={badge?.pullRequest} />
      ) : (
        <>
          <CircleDot className="icon-xs" strokeWidth={1.5} />
          <span>#{badgeItem.number}</span>
        </>
      )}
    </Button>
  ) : null;

  const onKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.target !== e.currentTarget) return;
    if (onContextMenu && (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))) {
      e.preventDefault();
      const rect = e.currentTarget.getBoundingClientRect();
      e.currentTarget.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: rect.left,
          clientY: rect.bottom,
        }),
      );
      return;
    }
    if (e.key === "Escape" && detailOpen) hideDetail();
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onSelect(session.id, e);
      return;
    }
    if (e.key === "F2" && onRename) {
      e.preventDefault();
      onRename(session.id);
      return;
    }
    if ((e.key === "Delete" || e.key === "Backspace") && onDelete) {
      e.preventDefault();
      onDelete(session.id);
    }
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    // Warm the transcript during the press. Opening stays on click so a
    // drag-to-pane gesture does not switch conversations.
    if (prefetchTimer.current != null) {
      window.clearTimeout(prefetchTimer.current);
      prefetchTimer.current = null;
    }
    onPrefetch?.(session.id);
    hideDetail();
    startLongPress(event);
    // Modifier clicks toggle or extend multi-selection; never hijack them into a drag.
    if (event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!onPlaceOnPane && !onListDrop && !onPopOut) return;
    cancelSessionDrag.current?.();
    const handle = event.currentTarget;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    let active = false;
    let lastX = startX;
    let lastY = startY;
    let screenX = event.screenX;
    let screenY = event.screenY;
    let lastList: SessionListDropTarget | null = null;
    let overSelf = false;
    let activeDragSet: ReadonlySet<string> = new Set([session.id]);
    // Runs on time, not movement: a pointer held still sends no events.
    let dwell: { id: string; ready: boolean; timer: number } | null = null;
    let spring: { id: string; timer: number; el: HTMLElement | null } | null = null;
    let springRefreshRaf: number | null = null;
    // Compact floating chip that follows the pointer, and live slot shift for reorderable edges.
    let preview: ReturnType<typeof createDragChip> | null = null;
    let gap: ReturnType<typeof createListGap> | null = null;
    let zones: ReturnType<typeof snapshotSessionList> | null = null;
    const scroller = handle.closest<HTMLElement>(".sidebar-session-scroll");
    handle.setPointerCapture(pointerId);
    const restoreSelection = suppressTextSelection();

    const setListTarget = (next: SessionListDropTarget | null) => {
      if (sameDropTarget(lastList, next)) return;
      lastList = next;
      markSessionListTarget(next);
      onListDropTargetChange?.(next);
      // Open a live reorder slot only on genuine reorderable edges (Pinned or inside a folder);
      // grouping, loose rows, folders and pinning keep rows rock-steady.
      if (next?.kind === "insert" && !next.dwell && !next.noLine) {
        const item = zones?.cardElement(next.id)?.closest("li");
        gap?.open(item ?? null, next.place);
      } else {
        gap?.open(null);
      }
    };
    const clearDwell = () => {
      if (dwell) window.clearTimeout(dwell.timer);
      dwell = null;
    };
    const clearSpring = () => {
      if (spring) {
        window.clearTimeout(spring.timer);
        spring.el?.removeAttribute("data-folder-spring-open");
        spring = null;
      }
      if (springRefreshRaf != null) {
        window.cancelAnimationFrame(springRefreshRaf);
        springRefreshRaf = null;
      }
    };
    const listTargetAt = (x: number, y: number): SessionListDropTarget | null => {
      const hit = onListDrop ? (zones?.hit(x, y, activeDragSet) ?? null) : null;
      overSelf = hit?.kind === "self";
      if (hit?.kind === "folder" && hit.collapsed && onSpringOpenFolder) {
        if (spring?.id !== hit.id) {
          clearSpring();
          const folderId = hit.id;
          const folderEl = [
            ...(scroller?.querySelectorAll<HTMLElement>("[data-session-folder]") ?? []),
          ].find((el) => el.dataset.sessionFolder === folderId);
          const rowEl = folderEl?.querySelector<HTMLElement>("[data-folder-row]") ?? null;
          rowEl?.setAttribute("data-folder-spring-open", "");
          const timer = window.setTimeout(() => {
            if (spring?.id !== folderId) return;
            clearSpring();
            onSpringOpenFolder(folderId);
            springRefreshRaf = window.requestAnimationFrame(() => {
              springRefreshRaf = null;
              zones = snapshotSessionList(scroller);
            });
          }, SPRING_OPEN_FOLDER_DELAY_MS);
          spring = { id: folderId, timer, el: rowEl };
        }
      } else {
        clearSpring();
      }
      if (hit?.kind !== "card" || !hit.middle) clearDwell();
      if (!hit || hit.kind === "self") return null;
      if (hit.kind === "folder") return { kind: "folder", id: hit.id };
      if (hit.kind !== "card") return hit;
      if (!hit.middle) return { kind: "insert", id: hit.id, place: hit.place };
      const delayMs = hit.reorderable ? groupDelayMs : Math.min(groupDelayMs, LOOSE_GROUP_DWELL_MS);
      if (dwell?.id !== hit.id) {
        clearDwell();
        const id = hit.id;
        const timer = window.setTimeout(() => {
          if (dwell?.id !== id) return;
          dwell.ready = true;
          setListTarget({ kind: "session", id });
          showFeedback();
        }, delayMs);
        dwell = { id, ready: false, timer };
      }
      return dwell.ready
        ? { kind: "session", id: hit.id }
        : {
            kind: "insert",
            id: hit.id,
            place: hit.place,
            dwell: true,
            noLine: !hit.reorderable,
          };
    };

    const showFeedback = () => {
      if (!preview) return;
      const point = { clientX: lastX, clientY: lastY };
      if (onPopOut && isPointerOutsideWindow(lastX, lastY, window.innerWidth, window.innerHeight)) {
        preview.move(point, {
          action: "window",
          label: busy ? t("Move after response finishes") : undefined,
        });
      } else if (lastList) {
        preview.move(point, { label: dropTargetLabel(lastList) });
      } else if (overSelf) {
        preview.move(point);
      } else if (!onPlaceOnPane) {
        preview.move(point, { action: "blocked" });
      } else {
        const over = paneDropFromPoint(lastX, lastY);
        if (!over || over.id === session.id) preview.move(point, { action: "blocked" });
        else preview.move(point, { label: t("Place {p0}", { p0: paneEdgeLabel(over.edge, t) }) });
      }
    };

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      lastX = ev.clientX;
      lastY = ev.clientY;
      screenX = ev.screenX;
      screenY = ev.screenY;
      if (!active) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
        cancelLongPress.current?.();
        active = true;
        const dragIds = onDragStartIds ? onDragStartIds(session.id) : [session.id];
        activeDragSet = new Set(dragIds);
        zones = snapshotSessionList(scroller);
        preview = createDragChip(
          { title, kind: "session", count: dragIds.length },
          { clientX: ev.clientX, clientY: ev.clientY },
        );
        const item = handle.closest("li");
        if (item && dragIds.length === 1) gap = createListGap(item);
        if (scroller) scroller.style.overflowAnchor = "none";
        setDragging(true);
        setGrabbing(true);
        if (onPlaceOnPane) {
          setExternalPaneDrop({
            fromId: session.id,
            overId: null,
            edge: "left",
          });
        }
      }
      setListTarget(listTargetAt(ev.clientX, ev.clientY));
      showFeedback();
      if (
        onPopOut &&
        isPointerOutsideWindow(ev.clientX, ev.clientY, window.innerWidth, window.innerHeight)
      ) {
        setExternalPaneDrop(null);
        return;
      }
      if (lastList) {
        setExternalPaneDrop(null);
        return;
      }
      if (!onPlaceOnPane) return;
      const over = paneDropFromPoint(ev.clientX, ev.clientY);
      if (!over || over.id === session.id) {
        setExternalPaneDrop({
          fromId: session.id,
          overId: over?.id === session.id ? session.id : null,
          edge: over?.edge ?? "left",
        });
        return;
      }
      setExternalPaneDrop({
        fromId: session.id,
        overId: over.id,
        edge: over.edge,
      });
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      onMove(ev);
      finish(true);
    };
    const onCancel = () => finish(false);
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      finish(false);
    };

    const releaseList = () => {
      gap?.release();
      gap = null;
      if (scroller) scroller.style.removeProperty("overflow-anchor");
    };
    const endPreview = () => {
      preview?.dispose();
      preview = null;
      releaseList();
    };

    function finish(commit: boolean) {
      const listOver = lastList;
      clearDwell();
      clearSpring();
      cancelSessionDrag.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onCancel);
      restoreSelection();
      setDragging(false);
      onDragEndIds?.();
      setGrabbing(false);
      setExternalPaneDrop(null);
      setListTarget(null);
      try {
        handle.releasePointerCapture(pointerId);
      } catch {
        /* already released */
      }
      if (!active) return;
      skipClickUntil.current = performance.now() + 400;
      if (
        commit &&
        onPopOut &&
        isPointerOutsideWindow(lastX, lastY, window.innerWidth, window.innerHeight)
      ) {
        endPreview();
        onPopOut(session.id, {
          ...popOutPosition(screenX, screenY),
          clientX: lastX,
          clientY: lastY,
        });
        return;
      }
      if (commit && listOver && onListDrop) {
        endPreview();
        onListDrop(session.id, listOver);
        return;
      }
      if (commit) {
        const over = paneDropFromPoint(lastX, lastY);
        if (over && over.id !== session.id) {
          endPreview();
          onPlaceOnPane?.(session.id, over.id, over.edge);
          return;
        }
      }
      endPreview();
    }

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey);
    // Losing the window mid-drag ends it without a drop, like Escape.
    window.addEventListener("blur", onCancel);
    cancelSessionDrag.current = onCancel;
  };

  // A still press of LONG_PRESS_MS selects the card. Moving first is a drag,
  // releasing first is a click; either cancels it.
  function startLongPress(event: ReactPointerEvent<HTMLDivElement>) {
    cancelLongPress.current?.();
    skipNextClick.current = false;
    if (!onLongPress || selectionMode || event.shiftKey || event.ctrlKey || event.metaKey) return;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    const timer = window.setTimeout(() => {
      stop();
      skipNextClick.current = true;
      cancelSessionDrag.current?.();
      onLongPress(session.id);
    }, LONG_PRESS_MS);
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) >= 5) stop();
    };
    const onEnd = (ev: PointerEvent) => {
      if (ev.pointerId === pointerId) stop();
    };
    function stop() {
      window.clearTimeout(timer);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      cancelLongPress.current = null;
      setPressing(false);
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
    cancelLongPress.current = stop;
    setPressing(true);
  }

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Clears any pending hover-prefetch timer on unmount or session change.
  useEffect(
    () => () => {
      if (prefetchTimer.current != null) {
        window.clearTimeout(prefetchTimer.current);
        prefetchTimer.current = null;
      }
    },
    [onPrefetch, session.id],
  );

  const schedulePrefetch = () => {
    if (!onPrefetch || prefetchTimer.current != null) return;
    prefetchTimer.current = window.setTimeout(() => {
      prefetchTimer.current = null;
      onPrefetch(session.id);
    }, SESSION_PREFETCH_DELAY_MS);
  };

  const cancelScheduledPrefetch = () => {
    if (prefetchTimer.current == null) return;
    window.clearTimeout(prefetchTimer.current);
    prefetchTimer.current = null;
  };

  // Keyboard focus opened the detail; the anchored card follows its row while focus stays.
  const detailFromFocus = useRef(false);
  const hideDetail = () => {
    releaseDetailWatch.current?.();
    releaseDetailWatch.current = null;
    if (detailTimer.current != null) {
      window.clearTimeout(detailTimer.current);
      detailTimer.current = null;
    }
    detailFromFocus.current = false;
    setDetailOpen(false);
  };
  const watchDetail = () => {
    if (releaseDetailWatch.current) return;
    const root = detailRootRef.current;
    if (!root) return;
    const doc = root.ownerDocument;
    const view = doc.defaultView;
    if (!view) return;
    // Scrolling can move or clip a row without delivering pointerleave. Cancel
    // the pending open too, so a delayed card cannot appear after the row moved.
    // Focusing a partly hidden row scrolls it into view; that scroll must not close the
    // detail the focus just opened.
    const onScroll = (event: Event) => {
      if (detailFromFocus.current && root.contains(doc.activeElement)) return;
      const target = event.target;
      if (target === doc || (target instanceof Node && target.contains(root))) hideDetail();
    };
    doc.addEventListener("scroll", onScroll, true);
    view.addEventListener("resize", hideDetail);
    view.addEventListener("blur", hideDetail);
    releaseDetailWatch.current = () => {
      doc.removeEventListener("scroll", onScroll, true);
      view.removeEventListener("resize", hideDetail);
      view.removeEventListener("blur", hideDetail);
    };
  };
  const scheduleDetail = () => {
    if (detailTimer.current != null || selectionMode || orchestration) return;
    watchDetail();
    detailTimer.current = window.setTimeout(() => {
      detailTimer.current = null;
      setDetailOpen(true);
    }, TOOLTIP_DELAY_MS);
  };
  const detailVisible = detailOpen && !dragging && !pressing && !selectionMode && !orchestration;

  const archiveLabel = session.archived ? t("Unarchive") : t("Archive");
  // Expanding an orchestration card must not move its existing header. Keep
  // the collapsed top inset and give only the new detail area extra room at
  // the bottom.
  const cardPadding = {
    inline: "lg",
    top: compact ? "xs" : "sm",
    bottom: orchestrationExpanded ? "lg" : compact ? "xs" : "sm",
  } as const;

  const remoteSession = isRemoteProjectPath(session.cwd);
  const remoteLabel = copyMachine?.label || remoteMachineName || t("On another machine");
  const MachineIcon = copyMachine?.local ? Laptop : Server;
  const machineMark =
    remoteSession || copyMachine ? (
      <Text
        role="img"
        aria-label={remoteLabel}
        size="caption"
        tone="muted"
        className="flex shrink-0"
      >
        <MachineIcon className="icon-xs shrink-0" strokeWidth={1.5} aria-hidden="true" />
      </Text>
    ) : null;
  const rowMachineMark = sectioned || sectionPeek ? null : machineMark;
  const providerMarks =
    showModel && !sectionPeek ? (
      <span data-session-row-model className="flex shrink-0">
        {/* A one-line row leads with the current provider only; its details list the earlier ones. */}
        <SessionProviderMarks
          history={providerHistory}
          maximum={compact || sectioned ? 1 : detailed ? 6 : 4}
        />
      </span>
    ) : null;
  const BranchIcon = worktree ? FolderTree : GitBranch;
  const branchLabel =
    showBranch && !compact && branchText ? (
      <Text
        data-session-row-branch
        size="caption"
        tone="muted"
        // Beside the date of an "All sessions" row the branch gives way first, but keeps room
        // for a short name such as "main". The large shrink factor avoids early date truncation.
        className={`session-row-branch flex items-center gap-1 ${projectLine ? "min-w-14 shrink-[9999]" : "min-w-0"}`}
      >
        <span className="sr-only">{worktree ? t("Worktree") : t("Branch")}</span>
        <BranchIcon className="icon-xs shrink-0" strokeWidth={1.5} aria-hidden="true" />
        <Text as="span" truncate size="inherit" tone="inherit">
          <SessionSearchText text={branchText} />
        </Text>
      </Text>
    ) : null;
  const pinAction = () =>
    onPin ? (
      <InlineAction
        reveal="interaction"
        label={session.pinned ? t("Unpin") : t("Pin")}
        aria-pressed={!!session.pinned}
        motion="none"
        data-no-drag
        data-tauri-drag-region="false"
        onClick={(event) => {
          event.stopPropagation();
          onPin(session.id, !session.pinned);
        }}
      >
        {compact && session.pinned ? (
          <PinOff className="icon-sm" strokeWidth={1.5} />
        ) : (
          <Pin className="icon-sm" strokeWidth={1.5} />
        )}
      </InlineAction>
    ) : null;
  // Only the idle timestamp can yield. In compact rows, trailing badges share its line.
  const trailingActionCount = [onPin, settleable || settleCommand, onArchive, onDelete].filter(
    Boolean,
  ).length;
  const timeYields =
    trailingActionCount > 0 &&
    (idle || (statusNamed && !working)) &&
    (!compact || (!badgeItem && !session.automationId && !orchestration));
  const statusSlot = (
    <span className="flex shrink-0 items-center gap-1.5">
      {linkedUpdateDot}
      {timeYields ? (
        <span
          data-session-time-yield=""
          {...actionContentAttributes(
            { phase: "rest", hide: "screen-reader" },
            "flex shrink-0 justify-end",
          )}
        >
          {status}
        </span>
      ) : (
        status
      )}
    </span>
  );
  const rowCommands = (
    <span
      data-session-row-actions
      data-action-slot="collapse"
      className="relative flex shrink-0 items-center gap-1"
    >
      {pinAction()}
      {settleCommand ? (
        <SessionSettleButton command={settleCommand} title={title} />
      ) : settleable ? (
        <SessionSettleAction session={session} title={title} running={busy || needsApproval} />
      ) : null}
      {onArchive ? (
        <InlineAction
          label={`${archiveLabel} ${title}`}
          tooltip={archiveLabel}
          tooltipDetails={[title]}
          motion="none"
          type="button"
          data-no-drag
          data-tauri-drag-region="false"
          aria-label={`${archiveLabel} ${title}`}
          onClick={() => {
            onArchive(session.id, !session.archived);
          }}
        >
          <Archive className="icon-sm shrink-0" strokeWidth={1.5} />
        </InlineAction>
      ) : null}
      {onDelete ? (
        <InlineAction
          label={t("Delete {p0}", { p0: title })}
          tooltip={t("Delete")}
          tooltipDetails={[title]}
          tone="danger"
          motion="none"
          type="button"
          data-no-drag
          data-tauri-drag-region="false"
          aria-label={t("Delete {p0}", { p0: title })}
          onClick={() => {
            onDelete(session.id);
          }}
        >
          <Trash2 className="icon-sm shrink-0" strokeWidth={1.5} />
        </InlineAction>
      ) : null}
    </span>
  );
  const actions = (
    <span className="relative flex shrink-0 items-center gap-0">
      {workItemBadge}
      {session.automationId ? (
        <Tooltip details={[t("Started by an automation")]}>
          <Text
            data-automation-icon
            role="img"
            aria-label={t("Started by an automation")}
            size="inherit"
            tone="warning"
            className="grid size-5 -mr-1 shrink-0 place-items-center"
          >
            <Zap className="icon-xs" strokeWidth={1.5} />
          </Text>
        </Tooltip>
      ) : null}
      {orchestration ? (
        <div className="relative shrink-0">
          <InlineAction
            reveal="always"
            label={
              orchestration.tasks.length === 1
                ? t("Orchestrator, {p0} subagent, {p2} done", {
                    p0: orchestration.tasks.length,
                    p2: orchestrationDone,
                  })
                : t("Orchestrator, {p0} subagents, {p2} done", {
                    p0: orchestration.tasks.length,
                    p2: orchestrationDone,
                  })
            }
            motion="none"
            type="button"
            data-no-drag
            data-tauri-drag-region="false"
            data-orchestration-icon
            title=""
            aria-label={
              orchestration.tasks.length === 1
                ? t("Orchestrator, {p0} subagent, {p2} done", {
                    p0: orchestration.tasks.length,
                    p2: orchestrationDone,
                  })
                : t("Orchestrator, {p0} subagents, {p2} done", {
                    p0: orchestration.tasks.length,
                    p2: orchestrationDone,
                  })
            }
            {...orchestrationHover.trigger}
            onClick={(event) => {
              orchestrationHover.close();
              onSelect(session.id, event);
            }}
          >
            <Share className="icon-xs" />
          </InlineAction>
        </div>
      ) : null}
    </span>
  );
  // Reserve space for actions, but let larger text/status content grow in flow.
  const metaLine = (children: ReactNode) => (
    <span className="relative flex min-h-5 min-w-0 items-center gap-1.5">{children}</span>
  );
  const hasLeftMeta = Boolean(branchLabel || rowMachineMark || appearance.value?.tag);
  const activityLabel =
    projectLine && detailed && activityText && !sectioned ? (
      <Text data-session-row-activity size="caption" tone="muted" className="shrink-0 tabular-nums">
        {activityText}
      </Text>
    ) : null;
  const pressMotion = pressing
    ? motionAttributes({ transition: "colors", duration: "ambient", easing: "linear" })
    : undefined;

  return (
    <div ref={detailRootRef} className="group relative">
      <ActionHost
        selected={isSelected || isActive}
        padding={cardPadding}
        // A one-line row is one control tall and follows the interface density.
        controlMinHeight={compact ? "control" : undefined}
        hoverReveal
        ground={appearance.ground ?? (showProjectAppearance ? project.backgroundColor : undefined)}
        data-session-card={session.id}
        data-session-density={density}
        data-orchestration-card={orchestration ? "true" : undefined}
        data-session-selected={isSelected ? "true" : undefined}
        data-tauri-drag-region="false"
        onPointerDown={onPointerDown}
        onDragStart={(event) => event.preventDefault()}
        onPointerEnter={() => {
          schedulePrefetch();
          scheduleDetail();
        }}
        onPointerLeave={() => {
          cancelScheduledPrefetch();
          hideDetail();
        }}
        onClick={(event) => {
          if (renameEditor) return;
          if (skipNextClick.current) {
            skipNextClick.current = false;
            return;
          }
          if (performance.now() < skipClickUntil.current) return;
          onSelect(session.id, event);
        }}
        onContextMenu={onContextMenu ? (event) => onContextMenu(session.id, event) : undefined}
        tone={dropTarget || isSelected || pressing || isActive ? "primary" : "secondary"}
        {...pressMotion}
        pressed={pressing}
        interactionTone="primary"
        {...surfaceAttributes(
          { frame: "transparent", radius: "row" },
          `relative flex w-full ${onPlaceOnPane || onListDrop || onPopOut ? "cursor-grab" : "cursor-default"} select-none touch-none flex-col items-stretch justify-center gap-0 text-left ${dragging || isBeingDragged ? "opacity-35" : ""} ${pressMotion?.className ?? ""}`,
        )}
      >
        {/* The landing mark (line, group frame) is drawn on this card by setDropIndicator. */}
        {/* Actions sit beside the row's button, never inside it. */}
        <div className="flex min-w-0 flex-col ps-[var(--session-row-indent,0px)]">
          {projectLine ? (
            <Text
              data-session-row-project
              size="caption"
              tone="muted"
              className="relative flex min-h-5 min-w-0 items-center gap-1.5"
            >
              <span data-session-project-mark className="flex shrink-0">
                {projectIcon}
              </span>
              <Text size="inherit" tone="inherit" truncate className="min-w-0 flex-1">
                <SessionSearchText text={projectLabel} />
              </Text>
              <span className="flex shrink-0 items-center">
                {rowCommands}
                {statusSlot}
              </span>
            </Text>
          ) : null}
          <span
            data-session-row-header
            className="relative flex min-h-5 min-w-0 items-center gap-1.5"
          >
            {renameEditor ?? (
              <Button
                variant="item"
                motion="none"
                data-action-primary
                controlHeight="content"
                padding={{ inline: "none", block: "none" }}
                tabIndex={0}
                aria-current={isActive ? "true" : undefined}
                aria-pressed={isSelected}
                aria-describedby={detailVisible ? detailId : undefined}
                data-session-select={session.id}
                onKeyDown={onKeyDown}
                // Only keyboard focus lands here (mouse presses blur it), so focus opens the details.
                onFocus={(event) => {
                  if (event.target === event.currentTarget && !orchestration && !selectionMode) {
                    detailFromFocus.current = true;
                    watchDetail();
                    setDetailOpen(true);
                  }
                }}
                onBlur={hideDetail}
                onMouseDown={(event) => {
                  if (event.button === 1 && onMiddleClick) {
                    event.preventDefault();
                    return;
                  }
                  if (event.button !== 0) return;
                  // Shift-click can trigger :focus-visible. Mouse selection should
                  // only highlight the card; Tab can still focus this button.
                  event.preventDefault();
                  // Clear prior focus too, so shortcuts cannot target another card.
                  const focused = event.currentTarget.ownerDocument.activeElement;
                  if (focused instanceof HTMLElement) focused.blur();
                }}
                onAuxClick={(event) => {
                  if (event.button !== 1 || !onMiddleClick) return;
                  event.preventDefault();
                  event.stopPropagation();
                  onMiddleClick();
                }}
                {...surfaceAttributes(
                  { frame: "none", radius: "sm" },
                  "flex min-w-0 flex-1 items-center gap-1.5",
                )}
              >
                {jumpHint !== undefined ? (
                  <ShortcutKbd data-session-jump-hint={jumpHint} className="shrink-0">
                    {jumpHint}
                  </ShortcutKbd>
                ) : null}
                {selectionMode ? (
                  <CheckboxMark
                    checked={isSelected}
                    size="sm"
                    data-session-checkbox={isSelected ? "checked" : "unchecked"}
                    className="shrink-0"
                  />
                ) : null}
                {session.pinned && !inPinnedSection ? (
                  <Pin className="icon-xs shrink-0" tone="secondary" strokeWidth={1.5} />
                ) : null}
                <SessionAppearanceMark
                  id={session.id}
                  logo={appearance.value?.logo}
                  icon={appearance.value?.icon}
                  color={appearance.color}
                  active={working}
                />
                {compact && projectNamed && !appearance.value?.logo && !appearance.value?.icon ? (
                  <span data-session-project-mark className="flex shrink-0">
                    {projectIcon}
                  </span>
                ) : null}
                {compact ? providerMarks : null}
                <ClampText
                  as="span"
                  lines={1}
                  expandable={false}
                  size="secondary"
                  tone={
                    isActive ||
                    isSelected ||
                    (!idle && !working && statusKind !== "opening" && statusKind !== "draft")
                      ? "primary"
                      : "secondary"
                  }
                  // Only the active/selected row or a row needing attention earns bold weight;
                  // resting unselected rows stay calm so the list scans effortlessly.
                  weight={
                    isActive || isSelected
                      ? "semibold"
                      : !idle && !working && statusKind !== "opening" && statusKind !== "draft"
                        ? "medium"
                        : "regular"
                  }
                  leading="snug"
                  className="min-w-0 flex-1"
                >
                  <SessionSearchText text={title} />
                </ClampText>
                {compact && appearance.value?.tag ? (
                  <SessionAppearanceTag tag={appearance.value.tag} />
                ) : null}
                <AssistantManagedBadge
                  management={session.managedBy}
                  compact
                  local={!remoteSession}
                />
                <BackgroundSessionMark owner={session.backgroundOwner} />
                <StartedSessionMark startedBy={session.startedBy} cwd={session.cwd} />
                {compact ? rowMachineMark : null}
              </Button>
            )}
            {compact ? actions : null}
            {projectLine ? null : (
              <span className="flex shrink-0 items-center">
                {rowCommands}
                {statusSlot}
              </span>
            )}
          </span>
          {!compact
            ? metaLine(
                <>
                  {branchLabel}
                  {rowMachineMark}
                  {appearance.value?.tag ? (
                    <SessionAppearanceTag tag={appearance.value.tag} />
                  ) : null}
                  {!hasLeftMeta ? activityLabel : null}
                  <span className="min-w-0 flex-1" />
                  {actions}
                  {hasLeftMeta ? activityLabel : null}
                  {detailed && !projectLine ? null : providerMarks}
                </>,
              )
            : null}
          {detailed && !projectLine && (activityText || providerMarks) ? (
            <span
              data-session-row-activity={activityText ? true : undefined}
              className="flex min-h-5 min-w-0 items-center justify-between gap-1.5"
            >
              {activityText ? (
                <Text size="caption" tone="muted" className="min-w-0">
                  {activityText}
                </Text>
              ) : (
                <span />
              )}
              {providerMarks}
            </span>
          ) : null}
          {titleFeedback ? (
            <div data-no-drag className="mt-1 min-w-0">
              {titleFeedback}
            </div>
          ) : null}
          {orchestrationExpanded ? (
            <OrchestrationSidebarAgents leadId={session.id} summary={orchestration!} />
          ) : null}
        </div>
        {/* Last child: later DOM order paints over the row content without a z-index. */}
        {dropTarget ? (
          <span aria-hidden data-session-dwell="ready" data-session-group-cue="">
            <FolderPlus className="icon-xs shrink-0" strokeWidth={2} />
            <span>{t("Group")}</span>
          </span>
        ) : dropDwell ? (
          <span
            aria-hidden
            data-session-dwell="waiting"
            style={{ "--session-dwell-ms": `${groupDelayMs}ms` } as CSSProperties}
            // Progress only: the compact drag chip owns the instruction, so the row never repeats it.
            {...surfaceAttributes(
              { radius: "pill" },
              "pointer-events-none absolute right-1.5 top-1/2 grid -translate-y-1/2 place-items-center bg-(--ui-surface-raised) p-0.5",
            )}
          >
            <svg viewBox="0 0 16 16" className="session-row-dwell-ring size-3.5 -rotate-90">
              <circle
                cx="8"
                cy="8"
                r="6"
                className="fill-none stroke-(--ui-surface-pressed)"
                strokeWidth="2.5"
              />
              <circle
                cx="8"
                cy="8"
                r="6"
                pathLength={100}
                className="session-row-dwell-progress fill-none stroke-accent"
                strokeWidth="2.5"
                strokeLinecap="round"
              />
            </svg>
          </span>
        ) : null}
      </ActionHost>
      {detailVisible ? (
        <Popover
          anchor={detailRootRef}
          side="right"
          align="start"
          {...detailTooltipFrame}
          maxHeight={400}
          role="tooltip"
          id={detailId}
          restoreFocus={false}
        >
          <Text
            as="p"
            size="secondary"
            tone="primary"
            weight="medium"
            className="min-w-0 break-words"
          >
            {title}
          </Text>
          <DescriptionList size="sm" className="mt-2">
            {compact && projectNamed ? (
              <DescriptionItem term={t("Project")}>{projectLabel}</DescriptionItem>
            ) : null}
            {machineMark ? (
              <DescriptionItem term={t("Computer")}>{remoteLabel}</DescriptionItem>
            ) : null}
            {compact && branchText ? (
              <DescriptionItem term={worktree ? t("Worktree") : t("Branch")}>
                {gitLabel}
              </DescriptionItem>
            ) : null}
            <DescriptionItem term={t("Last activity")}>{lastActivity}</DescriptionItem>
            {!projectless && detailPath ? (
              <DescriptionItem term={t("Working directory")}>
                <Text
                  as="span"
                  size="inherit"
                  tone="inherit"
                  className="min-w-0 break-words"
                  dir="auto"
                >
                  {detailPath}
                </Text>
              </DescriptionItem>
            ) : null}
          </DescriptionList>
          <SessionDetailTimes
            session={session}
            runningSince={statusKind === "working" ? startedAt : undefined}
          />
          {showModel ? (
            <SessionProviderTimeline
              history={providerHistory}
              sessionHarness={session.harness}
              sessionModel={session.model}
            />
          ) : null}
        </Popover>
      ) : null}
      {orchestration
        ? orchestrationHover.card(
            <>
              <div className="flex items-center justify-between gap-3">
                <Text as="span" weight="medium" tone="primary">
                  {t("Subagents")}
                </Text>
                <Text size="caption" tone="secondary" className="shrink-0 tabular-nums">
                  {t("{p0} done", { p0: `${orchestrationDone}/${orchestration.tasks.length}` })}
                </Text>
              </div>
              <div className="mt-1.5 flex flex-col gap-0.5">
                {orchestration.tasks.map((task) => {
                  const labelCode = orchestrationTaskLabelCode(task, orchestration);
                  const label = orchestrationTaskLabelTextWith(labelCode, t);
                  return (
                    <div
                      key={task.sessionId}
                      {...surfaceAttributes(
                        { radius: "row" },
                        "flex min-w-0 items-center gap-1.5 px-1 py-1",
                      )}
                    >
                      <HarnessIcon harness={task.harness} />
                      <Text as="span" truncate className="min-w-0 flex-1">
                        {task.title}
                      </Text>
                      <Text
                        size="caption"
                        tone={
                          task.needsInput ||
                          task.status === "failed" ||
                          task.status === "blocked" ||
                          task.status === "interrupted"
                            ? "warning"
                            : labelCode === "working"
                              ? "accent"
                              : task.status === "completed"
                                ? "success"
                                : "secondary"
                        }
                        className="shrink-0"
                      >
                        {label}
                      </Text>
                    </div>
                  );
                })}
              </div>
              {showModel ? (
                <SessionProviderTimeline
                  history={providerHistory}
                  sessionHarness={session.harness}
                  sessionModel={session.model}
                />
              ) : null}
            </>,
          )
        : null}
    </div>
  );
});

function SessionRenameRow({
  session,
  onCommit,
  onCancel,
}: {
  session: SessionSummary;
  onCommit: (title: string) => void | Promise<void>;
  onCancel: () => void;
}) {
  const t = useT();
  const inputRef = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [value, setValue] = useState(() => sessionDisplayTitle(session.title, session.harness));

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Returns DOM focus to the rename input when a rename attempt fails.
  useEffect(() => {
    if (error && !saving) inputRef.current?.focus();
  }, [error, saving]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Focuses and selects the rename input DOM node on mount.
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, []);

  const finish = (success: boolean) => {
    if (finished.current) return;
    if (success) {
      const trimmed = value.trim();
      if (!trimmed) {
        onCancel();
        return;
      }
      finished.current = true;
      setError(null);
      const failed = (reason: unknown) => {
        finished.current = false;
        setSaving(false);
        setError(errorText(reason));
        inputRef.current?.focus();
      };
      try {
        const result = onCommit(trimmed);
        if (result) {
          setSaving(true);
          void result.catch(failed);
        }
      } catch (reason) {
        failed(reason);
      }
      return;
    }
    finished.current = true;
    onCancel();
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      finish(true);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      finish(false);
    }
  };

  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- Pointer isolation wrapper only; the TextField inside owns keyboard input.
    <div
      data-session-rename
      data-no-drag
      className="flex min-w-0 flex-1 flex-col"
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
    >
      <TextField
        fieldClassName="min-w-0 flex-1"
        hideLabel
        fieldVariant="compact"
        label={t("Name")}
        ref={inputRef}
        value={value}
        disabled={saving}
        onChange={(e) => setValue(e.target.value)}
        onBlur={(event) => {
          if (
            !error &&
            !event.currentTarget.closest("[data-session-rename]")?.contains(event.relatedTarget)
          )
            finish(true);
        }}
        onKeyDown={onKeyDown}
        leading="snug"
        className="w-full"
      />
      {error ? <InlineError details={error}>{t("Could not rename session")}</InlineError> : null}
    </div>
  );
}
