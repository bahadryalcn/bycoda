import { AddProjectButton, AddProjectSplitButton } from "./AddProjectButton";
import { actionContentAttributes } from "../../shared/ui/ActionHost";
import { Divider } from "../../shared/ui/Divider";
import { Text } from "../../shared/ui/Text";
import { EmptyState } from "../../shared/ui/EmptyState";
import { Badge } from "../../shared/ui/Badge";
import { StatusDot } from "../../shared/ui/StatusDot";
import { InlineError } from "../../shared/ui/InlineError";
import { toast } from "../../shared/ui/ToastRegion";
import { ErrorDetails } from "../../shared/ui/ErrorDetails";
import { errorText } from "../../shared/lib/errors";
import { withRoomPrivacyMutation } from "../../features/group-lock/model/roomPrivacyProjection";
import { Checkbox } from "../../shared/ui/Checkbox";
import { Button } from "../../shared/ui/Button";
import { ActionHost, InlineAction } from "../../shared/ui/ActionHost";
import { Tooltip } from "../../shared/ui/Tooltip";
import { DescriptionItem, DescriptionList } from "../../shared/ui/DescriptionList";
import { WorkingIndicator } from "../../shared/ui/WorkingIndicator";
import { Sash } from "../../shared/ui/Sash";
import { useFormat, useLocale, useT } from "../../shared/i18n";
import { observeResize } from "../../shared/lib/observeResize";
import {
  ProjectMultiSelect,
  useProjectMultiSelect,
} from "../../features/projects/ui/ProjectMultiSelect";
import {
  moveSelectedProjects,
  selectProjectRange,
} from "../../features/projects/model/projectSelection";
import {
  AlertCircle,
  BellOff,
  Check,
  CheckCheck,
  CheckList,
  FolderPlus,
  FolderTree,
  GitBranch,
  Link as LinkIcon,
  Lock,
  LockOpen,
  MoreHorizontal,
  StandaloneChat,
  Pin,
  PinOff,
  CircleAlert,
  Clock,
  FileDiff,
  Server,
  Trash2,
  X,
} from "../../shared/ui/icons";
import {
  Fragment,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useProjectLogoPath } from "./useProjectLogoPath";
import { useRailBackground } from "./useRailBackground";
import { useRemoteProject } from "../../features/connections/public/useRemoteProject";
import { useMuteStatuses } from "./useMuteStatuses";
import { useStableCallback } from "../../shared/hooks/useStableCallback";
import { useDragResize } from "../../shared/hooks/useDragResize";
import { useLockOverscroll } from "../../shared/hooks/useLockOverscroll";
import {
  useProjectDiffStats,
  useProjectsDiffStats,
} from "../../features/source-control/hooks/useProjectDiffStats";
import { useAnimatedReorder } from "../../shared/hooks/useAnimatedReorder";
import {
  COLLAPSE_DURATION_MS,
  useCollapsibleHeight,
} from "../../shared/hooks/useCollapsibleHeight";
import { useTabGroupLogos } from "../../features/projects/hooks/useTabGroupLogos";
import { useProjectGroupMembers } from "../../features/projects/hooks/useProjectGroupMembers";
import {
  loadProjectRailWidth,
  PROJECT_RAIL_WIDTH_DEFAULT,
  PROJECT_RAIL_WIDTH_MAX,
  PROJECT_RAIL_WIDTH_MIN,
  saveProjectRailWidth,
} from "../../features/settings/model/appearance";
import { basename } from "../../platform/tauri/fs";
import { DiffStat } from "../../shared/ui/DiffStat";
import { pathKey, projectKey, projectName } from "../../shared/lib/paths";
import {
  collectRailProjects,
  loadPinnedProjects,
  projectRailSections,
  sameProjectPath,
  savePinnedProjects,
  syncProjectRailOrder,
  toggleProjectPin,
  type RecentProject,
} from "../../features/projects/model/recents";
import { useProjectLinks } from "../../features/projects/hooks/useProjectLinks";
import { remotePath } from "../../features/connections/model/remoteProjects";
import { foldLinkedProjects } from "../../features/projects/model/projectRepositories";
import {
  railBackgroundColor,
  resolveExplicitTabGroupColor,
  resolveTabGroupLabel,
} from "../../features/workspace/model/tabGroups";
import {
  changeProjectGroupMembers,
  ProjectGroupRefusal,
  projectGroupExplicitColor,
  projectGroupIdForPath,
  projectGroupParentId,
  projectGroupWorkspaceRoot,
  projectGroupWorkspaceRootKeys,
  addListedWorkspaceRoots,
  reorderProjectGroups,
  updateProjectGroup,
  type ProjectGroup,
} from "../../features/projects/model/projectGroups";
import type { LiveAgent } from "../../features/sessions/model/liveAgents";
import {
  LiveAgentsPreview,
  liveActivityCounts,
  liveActivityStatus,
  orderLiveActivity,
} from "../../features/sessions/ui/LiveAgentsPreview";
import { TerminalSpinner } from "../../features/sessions/ui/TerminalSpinner";
import { ProjectLogoIcon } from "../../features/projects/ui/ProjectLogoIcon";
import { ProjectMascot } from "../../features/projects/ui/ProjectMascot";
import { SidebarToolRow, useSidebarTools } from "./SidebarTools";
import { ProjectCloneRail } from "../../features/connections/ui/ProjectCloneRow";
import {
  dismissRemoteProjects,
  type RemoteOnlyProject,
  remoteOnlyProjectPath,
} from "../../features/sync/model/syncProjects";
import { useProjectIdForPath } from "../../features/sync/hooks/useProjectIdForPath";
import { publishMonogramRailOrder } from "../../features/projects/model/projectMonogram";
import { railMonogramPeers } from "../../features/projects/model/projectMonogramRailOrder";
import { ExplorerMenu } from "../../features/files/ui/ExplorerMenu";
import {
  remoteOnlyProjectHint,
  remoteOpenMatchIn,
  useRemoteOpenTargets,
} from "../../features/sync/model/syncRemoteProjects";
import { LastSessionsSection, type RecentSessionsSource } from "./LastSessionsSection";
import { SidebarAccountFooter } from "./SidebarAccountFooter";
import type { SettingsSectionId } from "../../features/settings/model/settings";
import { InboxNotificationMenu } from "./sidebarSurfaces";
import { useProjectNotificationPreferences } from "../../features/notifications/hooks/useProjectNotificationPreferences";
import { useNotificationProjects } from "../../features/notifications/hooks/useNotificationProjects";
import {
  useRemoteMachineOnline,
  useRemoteMachines,
} from "../../features/connections/model/connections";
import { machineLabel } from "../../features/connections/model/machineIdentity";
import { connectionIndicator } from "../../features/connections/model/remoteConnection";
import { useRemoteConnection } from "../../features/connections/model/useRemoteConnection";
import { useProjectMenu, type ProjectMenuMove } from "./useProjectMenu";
import { sidePaneMaxWidth } from "./sidePaneWidth";
import { GroupGitPopover } from "../../features/projects/ui/GroupGitPopover";
import {
  projectGitChange,
  projectGitChangeSpoken,
  projectGitCountLabel,
  projectGitDetailBucket,
  type ProjectGitChange,
} from "../../features/projects/ui/projectGitChange";
import {
  duplicateProjectNames,
  isDuplicateProjectName,
  parentFolderLabel,
} from "../../features/projects/ui/projectIdentity";
import "./projectRailRow.css";
import {
  OPEN_PROJECT_CHANGES_EVENT,
  summarizeGroupGit,
} from "../../features/projects/model/groupGit";
import { useLinkedGroupStatus } from "../../features/projects/model/linkedWorkspace";
import { useGroupLock } from "../../features/group-lock/hooks/useGroupLock";
import { getGroupLockView } from "../../features/group-lock/public/projectLock";
import { isProjectLockedIn } from "../../features/group-lock/model/lockState";
import type { RailSectionId } from "../../features/projects/model/railSections";
import { CrewRailSection } from "../../features/crews/ui/CrewRailSection";
import type { BackgroundSessionTarget } from "../../features/tasks/model/backgroundSession";
import {
  RAIL_DRAG_HANDLE,
  RAIL_SECTION_BLOCK,
  RailSectionHeader,
  SectionMenuButton,
  useRailSections,
  type RailSectionDrag,
} from "./useRailSections";
import { commitProjectRailOrder, useProjectRailData } from "./useProjectRailData";
import { useRetainedWhileClosing } from "./useRetainedWhileClosing";
import { useProjectRailFolderDrop } from "./useProjectRailFolderDrop";
import { Surface, surfaceAttributes } from "../../shared/ui/Surface";

const GLOBAL_RAIL_SECTIONS = new Set<RailSectionId>(["last-sessions", "no-project"]);

/**
 * The wide rail is never dragged into a crushed layout: its minimum keeps the labelled layout
 * (this also clears the macOS window buttons and panel toggle). A pointer drag released this
 * far below it hands over to the compact rail (the Ctrl+B layout) instead.
 */
const railMin = PROJECT_RAIL_WIDTH_MIN;
const RAIL_COLLAPSE_MARGIN = 40;

// Containers narrower than PROJECT_RAIL_COMPACT_WIDTH (140px) go icon-only (the navigator
// popup can be that narrow; the resizable pane never is). That is a container query on
// `@container/rail`, so it follows a drag with no re-render.
// Tailwind needs the classes written out: spell it `@max-[140px]/rail:`.
// Below PROJECT_RAIL_NARROW_WIDTH (200px) shortcut hints drop: `@max-[200px]/rail:`.

type Props = {
  onRenameProjectFolder?: (path: string, name: string) => Promise<void>;
  recoveryControl?: ReactNode;
  notificationTriggerRef?: (element: HTMLSpanElement | null) => void;
  visible?: boolean;
  resizable?: boolean;
  /** Navigator embeds the same project/group ledger without application chrome. */
  presentation?: "panel" | "navigator";
  /**
   * Narrows the listed projects and groups by name or path. Only the list shown changes: the
   * saved order, pins, group membership and project data are never filtered.
   */
  projectFilter?: string;
  cwd: string;
  recents: RecentProject[];
  inboxUnseen?: boolean;
  busyPaths?: Iterable<string>;
  /** Projects whose chats wait on delegated tasks or a wake source. */
  waitingPaths?: Iterable<string>;
  searchActive?: boolean;
  onOpenInbox?: () => void;
  inboxActive?: boolean;
  notesEnabled?: boolean;
  onOpenNotes?: () => void;
  notesActive?: boolean;
  onOpenTasks?: () => void;
  /** The Work tool is shown, on any of its tabs. */
  tasksActive?: boolean;
  socialActive?: boolean;
  assistantActive?: boolean;
  onOpenServers?: () => void;
  serversActive?: boolean;
  /** Called when a drag ends far below the minimum width; omit to only clamp at the minimum. */
  onCollapse?: () => void;
  onSelectProject: (path: string) => void;
  onOpenNoProject?: () => void;
  /** Opens the folder picker and resolves to the folders the owner picked. */
  onOpenProject: () => void | Promise<readonly string[]>;
  /** Lets the user pick this machine's folder for a project only another machine has. */
  onOpenSyncedProject?: (projectId: string, name: string) => void | Promise<void>;
  onRemoveProject?: (path: string, options: { purgeData: boolean }) => void | Promise<void>;
  liveAgents?: LiveAgent[];
  /**
   * The layout owner decides whether this rail shows the live-agent summary. The compact
   * Projects popup turns it off while the sidebar already shows the canonical summary.
   */
  showLiveAgents?: boolean;
  activeSessionId?: string;
  onSelectAgent?: (sessionId: string) => void;
  onPreviewSession?: (sessionId: string, options?: { keepOpen?: boolean }) => void;
  /** Opens a crew's coordinator; the Crews section needs it to open running crews. */
  onOpenCrewSession?: (target: BackgroundSessionTarget) => void | Promise<void>;
  recentSessions?: RecentSessionsSource;
  onOpenLastSessions?: () => void;
  lastSessionsOpen?: boolean;
  onSelectListedSession?: (
    sessionId: string,
    cwd: string,
    options?: { keepOpen?: boolean },
  ) => void;
  settingsOpen?: boolean;
  /** Settings dialog is open over the rail: selects the Settings tool without hiding rail chrome. */
  settingsDialogOpen?: boolean;
  settingsSection?: SettingsSectionId;
  onOpenSettings?: () => void;
  onOpenNotificationSettings?: (projectPath?: string) => void;
  onSelectSettingsSection?: (section: SettingsSectionId) => void;
  onCloseSettings?: () => void;
};

export function ProjectRail({
  onRenameProjectFolder,
  recoveryControl,
  notificationTriggerRef,
  visible = true,
  resizable = true,
  presentation = "panel",
  projectFilter = "",
  cwd: activeCwd,
  recents: allRecents,
  inboxUnseen = false,
  busyPaths,
  waitingPaths,
  searchActive = false,
  onOpenInbox,
  inboxActive = false,
  notesEnabled = true,
  onOpenNotes,
  notesActive = false,
  onOpenTasks,
  tasksActive = false,
  socialActive = false,
  assistantActive = false,
  onOpenServers,
  serversActive = false,
  onCollapse,
  onSelectProject,
  onOpenNoProject,
  onOpenProject,
  onOpenSyncedProject,
  onRemoveProject,
  liveAgents = [],
  showLiveAgents = true,
  activeSessionId,
  onSelectAgent,
  onPreviewSession,
  onOpenCrewSession,
  recentSessions,
  onOpenLastSessions,
  lastSessionsOpen = false,
  onSelectListedSession,
  settingsOpen = false,
  onOpenSettings,
  onOpenNotificationSettings,
  onSelectSettingsSection,
  onCloseSettings,
}: Props) {
  const openAccountSettings =
    onOpenSettings && onSelectSettingsSection
      ? () => {
          onOpenSettings();
          onSelectSettingsSection("account");
        }
      : undefined;
  const t = useT();
  const navigator = presentation === "navigator";
  // Read once: the saved width is localStorage, which the compiler cannot see change.
  const [initialRailWidth] = useState(loadProjectRailWidth);
  const [compactFooter, setCompactFooter] = useState(false);
  const commitRailWidth = (width: number) => saveProjectRailWidth(width);
  const resize = useDragResize({
    min: railMin,
    max: () => sidePaneMaxWidth("rail", PROJECT_RAIL_WIDTH_MAX, 0.35, railMin),
    defaultWidth: PROJECT_RAIL_WIDTH_DEFAULT,
    initial: initialRailWidth,
    onCommit: commitRailWidth,
    collapseBelow: railMin - RAIL_COLLAPSE_MARGIN,
    onCollapse,
  });
  // Destructured: the compiler treats a direct `.setPaneRef` read as a ref access during render.
  const { setPaneRef: attachRailPane } = resize;
  const railElRef = useRef<HTMLElement | null>(null);
  useProjectRailFolderDrop({ railRef: railElRef, enabled: visible && !navigator });
  const {
    railOrder,
    pinnedPaths,
    groupLabels,
    groupColors,
    groupMascots,
    groupCustomColors,
    projectGroups,
    projectGroupAssignments,
    remoteOnly,
    unopenedWorkspaceRoots,
  } = useProjectRailData();
  // The group the failed add targeted keeps Retry pointed at it; Dismiss clears it.
  const [groupMutationError, setGroupMutationError] = useState<{
    groupId: string;
    text: string;
    details?: string;
  } | null>(null);
  // One repository on several machines is one row: the other copies fold into it,
  // and the row is the active one while any of its copies is open.
  const links = useProjectLinks(allRecents);
  const recents = foldLinkedProjects(allRecents, links);
  const cwd = links.rowOf(activeCwd);
  const activeCopy = sameProjectPath(cwd, activeCwd) ? "" : activeCwd;
  const [lastSessionsShown, setLastSessionsShown] = useState(false);
  const [crewsShown, setCrewsShown] = useState(false);
  const [inboxMenu, setInboxMenu] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // Focus after flyout placement; active/first-row focus enables paging. Closing restores trigger focus.
  useEffect(() => {
    if (!navigator || !visible) return;
    let frame = 0;
    let attempts = 0;
    const focusRow = () => {
      const list = scrollRef.current;
      const flyout = list?.closest("[data-project-navigation-flyout]");
      if (!list || !flyout) return;
      const active = document.activeElement;
      if (active && active !== flyout && flyout.contains(active)) return;
      const target =
        list.querySelector<HTMLElement>("[data-project-path] button[aria-current]") ??
        list.querySelector<HTMLElement>("[data-project-path] button");
      target?.focus();
      attempts += 1;
      if (document.activeElement !== target && attempts < 12)
        frame = requestAnimationFrame(focusRow);
    };
    frame = requestAnimationFrame(focusRow);
    return () => cancelAnimationFrame(frame);
  }, [navigator, visible]);
  // Scroll mounted rows into view without expanding collapsed groups.
  const revealProject = (path: string) => {
    requestAnimationFrame(() => {
      const root = scrollRef.current;
      // Never move the list under a drag-reorder in progress.
      if (!root || root.querySelector("[data-dragging]")) return;
      for (const row of root.querySelectorAll<HTMLElement>("[data-project-path]")) {
        if (!sameProjectPath(row.dataset.projectPath ?? "", path)) continue;
        const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        row.scrollIntoView({
          block: "nearest",
          behavior: reduce ? "auto" : "smooth",
        });
        return;
      }
    });
  };
  // Only the picked folders are filed, not projects that sync or an import adds meanwhile.
  // Cancelling changes nothing. A picker, open or group failure shows the same inline error.
  const handleAddProjectToGroup = (groupId: string) => {
    setGroupMutationError(null);
    void (async () => {
      const picked = (await onOpenProject()) ?? [];
      if (picked.length === 0) return;
      await withRoomPrivacyMutation(() => {
        changeProjectGroupMembers(groupId, picked, getGroupLockView().lock);
        updateProjectGroup(groupId, (current) => ({ ...current, collapsed: false }));
      });
      revealProject(picked[picked.length - 1]);
    })().catch((error: unknown) => {
      const refused = error instanceof ProjectGroupRefusal;
      const text = refused
        ? error.message
        : t("Could not add projects to the group. Please try again.");
      // The compact rail's popup closes when the folder picker opens.
      // oxlint-disable-next-line bycoda/no-raw-error-text -- ProjectGroupRefusal carries our own translated sentence; every other error shows the translated fallback
      if (navigator) toast.show({ tone: "danger", title: text });
      else
        setGroupMutationError({
          groupId,
          text,
          ...(refused ? {} : { details: errorText(error) }),
        });
    });
  };
  // Keyed by `pathKey` once per render so each row's busy check is a Set lookup, not a scan.
  const busy = new Set<string>();
  for (const path of busyPaths ?? []) busy.add(pathKey(path));
  const allProjects = useMemo(() => collectRailProjects(recents, cwd), [cwd, recents]);
  const projectMenu = useProjectMenu({
    onRenameProjectFolder,
    onRemoveProject,
    projectPaths: [...allProjects.values()].map((project) => project.path),
    activeProject: cwd,
    isProjectBusy: (path) => isBusyPath(path, busy),
    onOpenNotificationSettings,
    onAddProjectToGroup: handleAddProjectToGroup,
    onOpen: () => setInboxMenu(null),
  });
  useEffect(() => {
    if (visible) return;
    projectMenu.dismiss();
    setInboxMenu(null);
  }, [visible]);
  const notificationPreferences = useProjectNotificationPreferences();
  // Projects in a locked group stay in `allProjects` so their saved order and
  // pins survive, but nothing below lists them while the group is locked.
  const { lock, concealedGroupIds: hiddenGroupIds } = useGroupLock();
  const waiting = new Set(
    Array.from(waitingPaths ?? [])
      .filter((path) => !isProjectLockedIn(lock, path))
      .map((path) => pathKey(links.rowOf(path))),
  );
  const railProjectKeys = new Set(
    [...allProjects.keys()].filter((key) => !lock.lockedProjectKeys.has(key)),
  );
  const visibleLiveAgents = liveAgents.filter((agent) => !isProjectLockedIn(lock, agent.cwd));
  const notificationProjects = useNotificationProjects([...allProjects.keys()]);
  // Display names need not be unique; rows that would read the same get a short folder hint.
  const nameCollisions = duplicateProjectNames(
    [...allProjects.values()].map((project) => ({
      path: project.path,
      name: resolveTabGroupLabel(projectKey(project.path), groupLabels, basename(project.path)),
    })),
    sameProjectPath,
  );
  const menuTrigger = useRef<HTMLElement | null>(null);
  const sidebarTools = useSidebarTools({
    cwd: activeCwd,
    inboxUnseen,
    inboxActive,
    notesActive,
    serversActive,
    tasksActive,
    socialActive,
    assistantActive,
    onOpenInbox,
    onOpenServers,
    onOpenNotes: notesEnabled ? onOpenNotes : undefined,
    onOpenTasks,
    onOpenInboxMenu: (x, y) => {
      menuTrigger.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      projectMenu.close();
      setInboxMenu({ x, y });
    },
  });
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  const groupLogos = useTabGroupLogos();
  const muteStatuses = useMuteStatuses(notificationProjects.projects, notificationPreferences);
  const sections = useMemo(
    () => projectRailSections(recents, cwd, railOrder, pinnedPaths),
    [cwd, pinnedPaths, railOrder, recents],
  );
  const workspaceRootKeys = useMemo(
    () => projectGroupWorkspaceRootKeys(projectGroups),
    [projectGroups],
  );
  const filterQuery = projectFilter.trim().toLocaleLowerCase();
  const projectMatches = useCallback(
    (path: string) =>
      !filterQuery ||
      [
        resolveTabGroupLabel(projectKey(path), groupLabels, projectName(path)),
        projectName(path),
        path,
      ]
        .join("\n")
        .toLocaleLowerCase()
        .includes(filterQuery),
    [filterQuery, groupLabels],
  );
  const pinnedProjects = sections.pinned.filter(
    (item) =>
      !isProjectLockedIn(lock, item.path) &&
      !workspaceRootKeys.has(pathKey(item.path)) &&
      !projectGroupIdForPath(item.path, projectGroupAssignments) &&
      projectMatches(item.path),
  );
  const groupedProjectSections = useMemo(() => {
    const byGroup = new Map<string, RecentProject[]>(projectGroups.map((group) => [group.id, []]));
    const ungrouped: RecentProject[] = [];
    const remoteByGroup = new Map<string, RemoteOnlyProject[]>();
    const ungroupedRemote: RemoteOnlyProject[] = [];
    // A group whose own name matches keeps all of its projects visible.
    const groupNameMatches = (groupId: string | undefined) =>
      Boolean(filterQuery) &&
      Boolean(groupId) &&
      (projectGroups.find((group) => group.id === groupId)?.name ?? "")
        .toLocaleLowerCase()
        .includes(filterQuery);
    for (const project of sections.projects) {
      if (isProjectLockedIn(lock, project.path)) continue;
      if (workspaceRootKeys.has(pathKey(project.path))) continue;
      const groupId = projectGroupIdForPath(project.path, projectGroupAssignments);
      if (!projectMatches(project.path) && !groupNameMatches(groupId)) continue;
      const items = groupId ? byGroup.get(groupId) : undefined;
      if (items) items.push(project);
      else ungrouped.push(project);
    }
    const workspaceByRootId = new Map(
      projectGroups.flatMap((group) =>
        group.syncedWorkspace ? [[group.syncedWorkspace.rootProjectId, group.id] as const] : [],
      ),
    );
    for (const project of remoteOnly) {
      if (isProjectLockedIn(lock, remoteOnlyProjectPath(project))) continue;
      const groupId = workspaceByRootId.get(project.projectId) ?? project.groupId;
      if (!projectMatches(project.path) && !groupNameMatches(groupId)) continue;
      if (!groupId || !byGroup.has(groupId)) {
        ungroupedRemote.push(project);
        continue;
      }
      const entries = remoteByGroup.get(groupId);
      if (entries) entries.push(project);
      else remoteByGroup.set(groupId, [project]);
    }
    addListedWorkspaceRoots(
      projectGroups,
      sections,
      byGroup,
      (project, groupId) =>
        !isProjectLockedIn(lock, project.path) &&
        (projectMatches(project.path) || groupNameMatches(groupId)),
    );
    const workspaceItemsOf = (groupId: string) =>
      [...sections.pinned, ...sections.projects].filter(
        (project) =>
          projectGroupIdForPath(project.path, projectGroupAssignments) === groupId &&
          !workspaceRootKeys.has(pathKey(project.path)) &&
          !isProjectLockedIn(lock, project.path) &&
          (projectMatches(project.path) || groupNameMatches(groupId)),
      );
    // While filtering, keep a group that matched itself or holds a match, plus its parents.
    const keptGroupIds = new Set<string>();
    if (filterQuery) {
      const parentOf = new Map(
        projectGroups.map((group) => [
          group.id,
          projectGroupParentId(group, projectGroups, projectGroupAssignments),
        ]),
      );
      for (const group of projectGroups) {
        if (
          !groupNameMatches(group.id) &&
          (byGroup.get(group.id)?.length ?? 0) === 0 &&
          !remoteByGroup.has(group.id) &&
          workspaceItemsOf(group.id).length === 0
        )
          continue;
        for (
          let id: string | undefined = group.id;
          id && !keptGroupIds.has(id);
          id = parentOf.get(id) ?? undefined
        )
          keptGroupIds.add(id);
      }
    }
    return {
      ungrouped,
      ungroupedRemote,
      grouped: projectGroups
        .filter((group) => !hiddenGroupIds.has(group.id))
        .filter((group) => !filterQuery || keptGroupIds.has(group.id))
        .map((group) => ({
          group,
          parentId: projectGroupParentId(group, projectGroups, projectGroupAssignments),
          locked: lock.lockedGroupIds.has(group.id),
          items: lock.lockedGroupIds.has(group.id) ? [] : (byGroup.get(group.id) ?? []),
          remoteItems: lock.lockedGroupIds.has(group.id) ? [] : (remoteByGroup.get(group.id) ?? []),
          workspaceItems: lock.lockedGroupIds.has(group.id) ? [] : workspaceItemsOf(group.id),
        })),
    };
  }, [
    filterQuery,
    lock,
    hiddenGroupIds,
    projectGroupAssignments,
    projectGroups,
    projectMatches,
    remoteOnly,
    sections,
    workspaceRootKeys,
  ]);
  const projectIdForMonograms = useProjectIdForPath();
  const monogramRailPeers = railMonogramPeers({
    pinned: pinnedProjects,
    groups: groupedProjectSections.grouped,
    ungrouped: groupedProjectSections.ungrouped,
    projectPeer: (path) => ({
      name: resolveTabGroupLabel(projectKey(path), groupLabels, basename(path)),
      color: resolveExplicitTabGroupColor(projectKey(path), groupColors, groupCustomColors),
    }),
    groupPeer: (group) => ({ name: group.name, color: projectGroupExplicitColor(group) }),
    projectIdForPath: projectIdForMonograms,
  });
  // Publishing skips an unchanged order, so running after every render stays cheap.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps the monogram store in step with the order this rail shows
  useEffect(() => {
    publishMonogramRailOrder(monogramRailPeers);
  });
  useEffect(() => {
    // Compute from the committed order, then persist once outside the updater.
    const synced = syncProjectRailOrder(railOrder, allProjects);
    if (synced.join("\0") === railOrder.join("\0")) return;
    commitProjectRailOrder(synced);
  }, [allProjects, railOrder]);
  useEffect(() => {
    // Saving announces the change, which reloads `pinnedPaths`. Grouped projects are never pinned.
    const pinned = loadPinnedProjects();
    const next = pinned.filter(
      (p) => allProjects.has(pathKey(p)) && !projectGroupIdForPath(p, projectGroupAssignments),
    );
    if (next.length !== pinned.length) savePinnedProjects(next);
  }, [allProjects, projectGroupAssignments]);
  // Follow the active project. Adding a project makes it the active one, so a
  // new row (it lands in "Projects", below every group) is brought into view
  // too. Keyed on the project, so scrolling by hand is left alone.
  useEffect(() => {
    if (!visible || !cwd) return;
    revealProject(cwd);
  }, [cwd, visible]);
  const closeProjectMenu = useStableCallback(projectMenu.close);
  useEffect(() => {
    if (!projectMenu.isOpen) return;
    const onScroll = () => closeProjectMenu();
    // The column scrolls instead of the ledger in a short window; a capture listener on it sees both.
    const scrollParent = scrollRef.current?.parentElement ?? scrollRef.current ?? window;
    scrollParent.addEventListener("scroll", onScroll, true);
    return () => scrollParent.removeEventListener("scroll", onScroll, true);
  }, [projectMenu.isOpen, closeProjectMenu]);
  const reorderSubset = (fullOrder: string[], subsetOrder: string[], subsetPaths: Set<string>) => {
    const next: string[] = [];
    let subsetIndex = 0;
    for (const path of fullOrder) {
      if (!subsetPaths.has(path)) {
        next.push(path);
        continue;
      }
      if (subsetIndex < subsetOrder.length) {
        next.push(subsetOrder[subsetIndex++]);
      }
    }
    return next;
  };

  const onReorderPinned = (ids: string[]) => {
    const subset = new Set(pinnedProjects.map((item) => item.path));
    const next = reorderSubset(railOrder, ids, subset);
    commitProjectRailOrder(next);
  };

  const onReorderProjects = (ids: string[]) => {
    const subset = new Set(ids);
    const next = reorderSubset(railOrder, ids, subset);
    commitProjectRailOrder(next);
  };

  const pinnedIds = pinnedProjects.map((item) => item.path);
  const projectIds = groupedProjectSections.ungrouped.map((item) => item.path);
  // Spoken name of a project row: its label, never the row's stats and badges.
  const projectSpokenName = (path: string) =>
    resolveTabGroupLabel(projectKey(path), groupLabels, basename(path));
  const pinnedSortable = useAnimatedReorder(pinnedIds, onReorderPinned, "y", undefined, {
    label: projectSpokenName,
  });
  const projectSortable = useAnimatedReorder(projectIds, onReorderProjects, "y", undefined, {
    label: projectSpokenName,
  });
  // Menu "Move up/down" for the row's own list (pinned or ungrouped projects).
  const rowMove = (path: string): ProjectMenuMove | undefined => {
    const list = pinnedIds.includes(path)
      ? { ids: pinnedIds, sortable: pinnedSortable }
      : projectIds.includes(path)
        ? { ids: projectIds, sortable: projectSortable }
        : undefined;
    if (!list || list.ids.length < 2) return undefined;
    const index = list.ids.indexOf(path);
    return {
      up: index > 0 ? () => list.sortable.moveBy(path, -1) : undefined,
      down: index < list.ids.length - 1 ? () => list.sortable.moveBy(path, 1) : undefined,
    };
  };
  const onProjectContextMenu = (
    path: string,
    event: MouseEvent<HTMLElement>,
    onSelectForBulk?: () => void,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    // Focus returns to the project button, not its row, when the menu closes.
    const trigger =
      event.currentTarget.querySelector<HTMLButtonElement>("button") ?? event.currentTarget;
    trigger.focus();
    projectMenu.open(path, event.clientX, event.clientY, trigger, onSelectForBulk, rowMove(path));
  };
  // A group moves as a block: while one is dragged every group shows only its
  // header (the saved collapsed state is untouched), so the blocks stay one size.
  const commitGroupOrder = useCallback((ids: readonly string[]) => reorderProjectGroups(ids), []);
  const groupSortable = useAnimatedReorder(
    projectGroups
      .filter((group) => !projectGroupParentId(group, projectGroups, projectGroupAssignments))
      .map((group) => group.id),
    commitGroupOrder,
    "y",
    undefined,
    {
      foldOnDrag: true,
      label: (id) => projectGroups.find((group) => group.id === id)?.name ?? t("Group"),
    },
  );
  const shownSections = new Set<RailSectionId>(["projects"]);
  const showNoProject =
    onOpenNoProject && t("Standalone chats").toLocaleLowerCase().includes(filterQuery);
  if (showNoProject) shownSections.add("no-project");
  if (lastSessionsShown) shownSections.add("last-sessions");
  if (crewsShown) shownSections.add("crews");
  if (pinnedProjects.length > 0) shownSections.add("pinned");
  const rail = useRailSections(shownSections);
  const selectionBuckets = {
    pinned: pinnedIds,
    groups: groupedProjectSections.grouped
      .filter(({ locked }) => !locked)
      .map(({ items }) => items.map((item) => item.path)),
    projects: projectIds,
  };
  const selectionPaths = [
    ...new Map(
      rail.order
        .flatMap((id) =>
          id === "pinned"
            ? pinnedIds
            : id === "projects"
              ? [...selectionBuckets.groups.flat(), ...projectIds]
              : [],
        )
        .filter(
          (path) =>
            path !== "~" &&
            !hiddenGroupIds.has(projectGroupIdForPath(path, projectGroupAssignments) ?? "") &&
            !isProjectLockedIn(lock, path),
        )
        .map((path) => [pathKey(path), path]),
    ).values(),
  ];
  const moveSelection = (selected: ReadonlySet<string>, step: -1 | 1) =>
    moveSelectedProjects(
      railOrder,
      [pinnedIds, ...selectionBuckets.groups, projectIds],
      selected,
      step,
    );
  const searchOrPageActive =
    lastSessionsOpen ||
    searchActive ||
    inboxActive ||
    notesActive ||
    tasksActive ||
    socialActive ||
    assistantActive ||
    serversActive;
  // A group is working (or waiting) when any project in it, its workspace root or a nested
  // workspace is.
  const groupHas = (groupId: string, paths: ReadonlySet<string>): boolean => {
    const entry = groupedProjectSections.grouped.find((item) => item.group.id === groupId);
    if (!entry || entry.locked) return false;
    const root = projectGroupWorkspaceRoot(entry.group);
    return (
      (!!root && isBusyPath(root, paths)) ||
      [...entry.items, ...entry.workspaceItems].some((item) => isBusyPath(item.path, paths)) ||
      entry.remoteItems.some((item) => syncedProjectHasActivity(item, paths)) ||
      groupedProjectSections.grouped.some(
        (child) => child.parentId === groupId && groupHas(child.group.id, paths),
      )
    );
  };
  const groupWorking = (groupId: string) => groupHas(groupId, busy);
  const renderProjectGroup = (
    {
      group,
      items,
      remoteItems,
      workspaceItems,
      locked,
    }: (typeof groupedProjectSections.grouped)[number],
    sortableGroups: SortableHandle = groupSortable,
    stripeAlt = false,
  ): ReactNode => (
    <ProjectGroupSection
      key={group.id}
      group={group}
      stripeAlt={stripeAlt}
      items={items}
      remoteItems={remoteItems}
      onOpenSynced={onOpenSyncedProject}
      unopenedRoot={unopenedWorkspaceRoots[group.id]}
      workspaceItems={workspaceItems}
      working={groupWorking(group.id)}
      waiting={groupHas(group.id, waiting)}
      locked={locked}
      sortableGroups={sortableGroups}
      muteStatuses={muteStatuses}
      nameCollisions={nameCollisions}
      focusHint={!navigator}
      cwd={cwd}
      busy={busy}
      statsEnabled={visible}
      searchActive={searchOrPageActive}
      onSelect={onSelectProject}
      onContextMenu={onProjectContextMenu}
      onOpenMenu={(path, x, y, onSelectForBulk) =>
        projectMenu.open(path, x, y, undefined, onSelectForBulk, rowMove(path))
      }
      onReorder={onReorderProjects}
      onToggleCollapsed={() => {
        if (locked) {
          projectMenu.requestUnlock(group.id);
          return;
        }
        updateProjectGroup(group.id, (current) => ({
          ...current,
          collapsed: !current.collapsed,
        }));
      }}
      onToggleLock={() => projectMenu.toggleGroupLock(group.id)}
      onOpenGroupMenu={(x, y, onOpenGitOverview) =>
        projectMenu.openGroupMenu(
          group.id,
          x,
          y,
          {
            up: () => sortableGroups.moveBy(group.id, -1),
            down: () => sortableGroups.moveBy(group.id, 1),
          },
          onOpenGitOverview,
        )
      }
      groupLabels={groupLabels}
      groupColors={groupColors}
      groupCustomColors={groupCustomColors}
      groupLogos={groupLogos}
      groupMascots={groupMascots}
      workspaceIds={groupedProjectSections.grouped
        .filter((entry) => entry.parentId === group.id)
        .map((entry) => entry.group.id)}
    >
      {(id, membersSortable, memberStripeAlt) => {
        const entry = groupedProjectSections.grouped.find((item) => item.group.id === id);
        return entry ? renderProjectGroup(entry, membersSortable, memberStripeAlt) : null;
      }}
    </ProjectGroupSection>
  );
  // Destructured: the compiler treats a direct `.setRef` read as a ref access during render.
  const {
    setRef: setNoProjectSectionRef,
    headerProps: { onKeyDown: onNoProjectKeyDown, ...noProjectHeaderProps },
    openMenu: openNoProjectSectionMenu,
  } = rail.drag("no-project");
  const hasAnyProject =
    allProjects.size > 0 ||
    groupedProjectSections.ungroupedRemote.length > 0 ||
    groupedProjectSections.grouped.length > 0;
  const noProjectSelected = cwd === "~" && !lastSessionsOpen && !searchOrPageActive;
  const sectionNodes: Record<RailSectionId, ReactNode> = {
    "last-sessions": recentSessions ? (
      <div className="shrink-0 @max-[140px]/rail:hidden">
        <LastSessionsSection
          source={recentSessions}
          onOpenLastSessions={onOpenLastSessions}
          lastSessionsOpen={lastSessionsOpen}
          projectKeys={railProjectKeys}
          enabled={visible}
          activeSessionId={activeSessionId}
          searchActive={searchOrPageActive}
          onOpenSession={
            onSelectListedSession ??
            ((id, _cwd, options) => (onPreviewSession ?? onSelectAgent)?.(id, options))
          }
          onOpenProject={onSelectProject}
          drag={rail.drag("last-sessions")}
          onShownChange={setLastSessionsShown}
          groupLabels={groupLabels}
          groupColors={groupColors}
          groupCustomColors={groupCustomColors}
          groupLogos={groupLogos}
          groupMascots={groupMascots}
        />
      </div>
    ) : null,
    "no-project": showNoProject ? (
      <ActionHost
        ref={setNoProjectSectionRef}
        {...noProjectHeaderProps}
        selected={noProjectSelected}
        tone={noProjectSelected ? "primary" : "secondary"}
        interactionTone="primary"
        className={`${RAIL_SECTION_BLOCK} ${RAIL_DRAG_HANDLE}`}
        data-collapsed=""
        data-rail-section-header=""
      >
        <Button
          variant="item"
          size="sm"
          textTone="inherit"
          motion="none"
          type="button"
          aria-label={t("Standalone chats")}
          aria-current={noProjectSelected ? "page" : undefined}
          aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
          data-rail-section-primary=""
          onClick={onOpenNoProject}
          onKeyDown={onNoProjectKeyDown}
          className="min-w-0 flex-1 @max-[140px]/rail:justify-center"
        >
          <StandaloneChat className="icon-md shrink-0" aria-hidden="true" />
          <Text
            size="secondary"
            tone="inherit"
            weight="medium"
            truncate
            className="@max-[140px]/rail:hidden"
          >
            {t("Standalone chats")}
          </Text>
        </Button>
        <span className="contents @max-[140px]/rail:hidden">
          <SectionMenuButton label={t("Standalone chats")} onOpen={openNoProjectSectionMenu} />
        </span>
      </ActionHost>
    ) : null,
    pinned:
      pinnedProjects.length > 0 ? (
        <ProjectSection
          label={t("Pinned")}
          collapsed={rail.collapsed.pinned}
          onToggleCollapsed={() => rail.toggleCollapsed("pinned")}
          items={pinnedProjects}
          muteStatuses={muteStatuses}
          nameCollisions={nameCollisions}
          focusHint={!navigator}
          cwd={cwd}
          busy={busy}
          statsEnabled={visible}
          sortable={pinnedSortable}
          drag={rail.drag("pinned")}
          pinned
          searchActive={searchOrPageActive}
          onSelect={onSelectProject}
          onTogglePin={toggleProjectPin}
          onContextMenu={onProjectContextMenu}
          onOpenMenu={(path, x, y, onSelectForBulk) =>
            projectMenu.open(path, x, y, undefined, onSelectForBulk, rowMove(path))
          }
          groupLabels={groupLabels}
          groupColors={groupColors}
          groupCustomColors={groupCustomColors}
          groupLogos={groupLogos}
          groupMascots={groupMascots}
        />
      ) : null,
    crews:
      onOpenCrewSession && cwd && cwd !== "~" ? (
        <CrewRailSection
          key={activeCwd}
          cwd={activeCwd}
          drag={rail.drag("crews")}
          collapsed={rail.collapsed.crews}
          onToggleCollapsed={() => rail.toggleCollapsed("crews")}
          onShownChange={setCrewsShown}
          onOpenSession={onOpenCrewSession}
        />
      ) : null,
    projects: (
      <ProjectSection
        label={t("Projects")}
        collapsed={rail.collapsed.projects}
        onToggleCollapsed={() => rail.toggleCollapsed("projects")}
        groups={(() => {
          const topLevelGroups = groupedProjectSections.grouped.filter((entry) => !entry.parentId);
          return topLevelGroups.length > 0
            ? topLevelGroups.map((entry, index) =>
                renderProjectGroup(entry, groupSortable, index % 2 === 1),
              )
            : undefined;
        })()}
        groupItemCount={groupedProjectSections.grouped.reduce(
          (total, entry) => total + entry.items.length + entry.remoteItems.length,
          0,
        )}
        groupsWaiting={groupedProjectSections.grouped.some(
          (entry) =>
            entry.items.some((item) => waiting.has(pathKey(item.path))) ||
            entry.remoteItems.some((item) => syncedProjectHasActivity(item, waiting)),
        )}
        onAddGroup={(x, y) => projectMenu.createGroup(x, y)}
        items={groupedProjectSections.ungrouped}
        muteStatuses={muteStatuses}
        nameCollisions={nameCollisions}
        focusHint={!navigator}
        emptyLabel={
          filterQuery &&
          pinnedProjects.length === 0 &&
          groupedProjectSections.ungrouped.length === 0 &&
          groupedProjectSections.ungroupedRemote.length === 0 &&
          groupedProjectSections.grouped.length === 0
            ? t("No projects found")
            : undefined
        }
        showEmptyStarter={!filterQuery && !hasAnyProject}
        onAdd={onOpenProject}
        remoteOnly={groupedProjectSections.ungroupedRemote}
        onOpenSynced={onOpenSyncedProject}
        cwd={cwd}
        busy={busy}
        statsEnabled={visible}
        sortable={projectSortable}
        drag={rail.drag("projects")}
        pinned={false}
        searchActive={searchOrPageActive}
        onSelect={onSelectProject}
        onTogglePin={toggleProjectPin}
        onContextMenu={onProjectContextMenu}
        onOpenMenu={(path, x, y, onSelectForBulk) =>
          projectMenu.open(path, x, y, undefined, onSelectForBulk, rowMove(path))
        }
        groupLabels={groupLabels}
        groupColors={groupColors}
        groupCustomColors={groupCustomColors}
        groupLogos={groupLogos}
        groupMascots={groupMascots}
      />
    ),
  };
  const renderedSectionIds = rail.order.filter((id) => sectionNodes[id] != null);
  const liveStatus = showLiveAgents ? (
    <>
      <ProjectCloneRail />
      {/* The status block is inset 7px (bycoda.css), the same column as the tools above. */}
      <div className="shrink-0 @max-[140px]/rail:hidden">
        <LiveAgentsPreview
          agents={visibleLiveAgents}
          activeSessionId={activeSessionId}
          onSelect={onSelectAgent}
          collapsible
          groupLabels={groupLabels}
          groupColors={groupColors}
          groupCustomColors={groupCustomColors}
          groupMascots={groupMascots}
        />
      </div>
      <CompactLiveAgents
        agents={visibleLiveAgents}
        activeSessionId={activeSessionId}
        onSelect={onSelectAgent}
        groupLabels={groupLabels}
        groupColors={groupColors}
        groupCustomColors={groupCustomColors}
        groupMascots={groupMascots}
      />
    </>
  ) : null;
  const nav = (
    <nav
      ref={(el) => {
        railElRef.current = el;
        attachRailPane(el);
      }}
      data-side-pane="rail"
      data-external-drop-owner=""
      data-usage-guide="project-navigation"
      aria-label={t("Projects")}
      {...surfaceAttributes(
        { frame: "pane", edge: "right" },
        `bycoda-project-rail sidebar-glass relative shrink-0 flex-col pe-1.5 ${visible ? "flex" : "hidden"}`,
      )}
    >
      {groupMutationError && (
        <InlineError
          details={groupMutationError.details}
          retry={{ onRetry: () => handleAddProjectToGroup(groupMutationError.groupId) }}
          secondaryAction={{ label: t("Dismiss"), onClick: () => setGroupMutationError(null) }}
        >
          {groupMutationError.text}
        </InlineError>
      )}
      {/* Project lists scroll beneath their headers. Keep the outer column scrollable
        when tools and notices alone exceed the window height. */}
      <div
        className={`flex min-h-0 flex-1 flex-col ${
          navigator
            ? "@container/rail"
            : "[container:rail/size] overflow-y-auto overflow-x-hidden overscroll-none"
        }`}
      >
        {settingsOpen && !navigator ? (
          <Button
            variant="ghost"
            motion="none"
            type="button"
            className="bycoda-settings-return"
            onClick={() => onCloseSettings?.()}
          >
            {t("Back to workspace")}
          </Button>
        ) : (
          <>
            {!navigator ? (
              <>
                <nav
                  aria-label={t("Workspace tools")}
                  data-usage-guide="rail-tools"
                  className="bycoda-rail-tools shrink-0"
                >
                  <SidebarToolRow tools={sidebarTools} fill />
                </nav>
              </>
            ) : null}
            <ProjectMultiSelect
              paths={selectionPaths}
              activePath={searchOrPageActive ? null : cwd}
              rangePaths={() =>
                Array.from(
                  scrollRef.current?.querySelectorAll<HTMLElement>("[data-project-path]") ?? [],
                )
                  .filter((row) => !row.closest("[hidden],[inert]"))
                  .map((row) => row.dataset.projectPath!)
              }
              groups={projectGroups.filter(
                (group) => !hiddenGroupIds.has(group.id) && !lock.lockedGroupIds.has(group.id),
              )}
              busy={(path) => isBusyPath(path, busy)}
              canMove={(selected, step) =>
                moveSelection(selected, step).some((path, index) => path !== railOrder[index])
              }
              onMove={(selected, step) => {
                const next = moveSelection(selected, step);
                commitProjectRailOrder(next);
              }}
              onRemove={
                onRemoveProject
                  ? async (paths) => {
                      // Delete the active project last so its fallback is outside the selection.
                      const ordered = [...paths].sort(
                        (a, b) => Number(sameProjectPath(a, cwd)) - Number(sameProjectPath(b, cwd)),
                      );
                      for (const path of ordered) await onRemoveProject(path, { purgeData: true });
                    }
                  : undefined
              }
            >
              <div
                ref={(el) => {
                  lockOverscroll(el);
                  scrollRef.current = el;
                }}
                className={`@max-[140px]/rail:[--control-padding-inline:0px] @max-[140px]/rail:[--control-padding-start:0px] @max-[140px]/rail:[--control-padding-end:0px] bycoda-project-ledger flex flex-1 flex-col overflow-y-auto overscroll-none pb-2 ${navigator ? "min-h-0" : "min-h-32"}`}
              >
                {renderedSectionIds.map((id, index) => {
                  const nextId = renderedSectionIds[index + 1];
                  const showSectionDivider =
                    nextId !== undefined &&
                    GLOBAL_RAIL_SECTIONS.has(id) &&
                    !GLOBAL_RAIL_SECTIONS.has(nextId);
                  return (
                    <Fragment key={id}>
                      {sectionNodes[id]}
                      {showSectionDivider ? (
                        <Divider
                          decorative
                          inset="sm"
                          className="my-1 shrink-0 @max-[140px]/rail:hidden"
                        />
                      ) : null}
                    </Fragment>
                  );
                })}
                {rail.collapsed.projects && !filterQuery && !hasAnyProject ? (
                  <div data-project-collapsed-add="" className="px-2 pt-1 @max-[140px]/rail:hidden">
                    <AddProjectSplitButton onOpenFolder={onOpenProject} prominent />
                  </div>
                ) : null}
                {navigator ? <div className="bycoda-rail-status">{liveStatus}</div> : null}
              </div>
            </ProjectMultiSelect>
            {navigator ? null : <div className="bycoda-rail-status shrink-0">{liveStatus}</div>}
          </>
        )}
      </div>
      {!navigator && !settingsOpen ? (
        <nav
          ref={(element) =>
            element && notificationTriggerRef
              ? observeResize(element, ({ contentRect }) =>
                  setCompactFooter(contentRect.width <= 140),
                )
              : undefined
          }
          aria-label={t("Account")}
          className="bycoda-rail-tools bycoda-rail-tools--footer @container/rail shrink-0"
        >
          <div className="@max-[140px]/rail:hidden">
            <SidebarAccountFooter
              notificationTriggerRef={compactFooter ? undefined : notificationTriggerRef}
              recoveryControl={recoveryControl}
              onOpenSettings={onOpenSettings}
              onOpenAccountSettings={openAccountSettings}
            />
          </div>
          <div className="hidden @max-[140px]/rail:block">
            <SidebarAccountFooter
              compact
              notificationTriggerRef={compactFooter ? notificationTriggerRef : undefined}
              recoveryControl={recoveryControl}
              onOpenSettings={onOpenSettings}
              onOpenAccountSettings={openAccountSettings}
            />
          </div>
        </nav>
      ) : null}
      {visible ? projectMenu.element : null}
      {visible ? rail.element : null}
      {visible && inboxMenu ? (
        <InboxNotificationMenu
          {...inboxMenu}
          projectPaths={[...railProjectKeys]}
          onOpenSettings={onOpenNotificationSettings}
          onClose={() => {
            setInboxMenu(null);
            menuTrigger.current?.focus();
          }}
        />
      ) : null}
      {resizable && !navigator ? (
        <Sash
          {...resize.sashProps}
          label={t("Resize project sidebar")}
          appearance="hidden"
          className="absolute inset-y-0 end-0"
        />
      ) : null}
    </nav>
  );
  return (
    <ActiveCopyContext.Provider value={activeCopy}>
      <WaitingProjectsContext.Provider value={waiting}>{nav}</WaitingProjectsContext.Provider>
    </ActiveCopyContext.Provider>
  );
}

type SortableHandle = ReturnType<typeof useAnimatedReorder>;

function ProjectSection({
  label,
  collapsed = false,
  onToggleCollapsed,
  items,
  muteStatuses,
  nameCollisions,
  focusHint,
  groups,
  groupItemCount = 0,
  groupsWaiting = false,
  onAddGroup,
  emptyLabel,
  showEmptyStarter = false,
  onAdd,
  remoteOnly,
  onOpenSynced,
  cwd,
  busy,
  statsEnabled,
  sortable,
  drag,
  pinned,
  searchActive,
  onSelect,
  onTogglePin,
  onContextMenu,
  onOpenMenu,
  groupLabels,
  groupColors,
  groupCustomColors,
  groupLogos,
  groupMascots,
}: {
  label: string;
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  items: RecentProject[];
  muteStatuses: ReadonlyMap<string, string | null>;
  nameCollisions: ReadonlySet<string>;
  /** Rows show their full detail in the shared keyboard-focus hint (not inside the Projects flyout). */
  focusHint: boolean;
  groups?: ReactNode;
  groupItemCount?: number;
  groupsWaiting?: boolean;
  onAddGroup?: (x: number, y: number) => void;
  emptyLabel?: string;
  showEmptyStarter?: boolean;
  onAdd?: () => void;
  remoteOnly?: readonly RemoteOnlyProject[];
  onOpenSynced?: (projectId: string, name: string) => void | Promise<void>;
  cwd: string;
  busy: Set<string>;
  statsEnabled: boolean;
  sortable: SortableHandle;
  /** Moves the whole section; its body hides while any section is dragged. */
  drag: RailSectionDrag;
  pinned: boolean;
  searchActive: boolean;
  onSelect: (path: string) => void;
  onTogglePin: (path: string) => void;
  onContextMenu: (
    path: string,
    event: MouseEvent<HTMLElement>,
    onSelectForBulk?: () => void,
  ) => void;
  onOpenMenu: (path: string, x: number, y: number, onSelectForBulk?: () => void) => void;
  groupLabels: Record<string, string>;
  groupColors: Record<string, number>;
  groupCustomColors: Record<string, string>;
  groupLogos: ReturnType<typeof useTabGroupLogos>;
  groupMascots: Record<string, string>;
}) {
  useLocale();
  const t = useT();
  const { setRef } = drag;
  const waiting = useContext(WaitingProjectsContext);
  const itemCount = items.length + (remoteOnly?.length ?? 0) + groupItemCount;
  const headerWaiting =
    collapsed &&
    (groupsWaiting ||
      items.some((item) => waiting.has(pathKey(item.path))) ||
      remoteOnly?.some((item) => syncedProjectHasActivity(item, waiting)));
  return (
    <div
      ref={setRef}
      className={`${RAIL_SECTION_BLOCK} flex flex-col ${collapsed ? "" : "min-h-20 shrink!"}`}
      data-collapsed={collapsed || undefined}
    >
      <ProjectSectionHeader
        label={label}
        count={collapsed ? itemCount : undefined}
        onAdd={onAdd}
        onAddGroup={onAddGroup}
        drag={drag}
        collapsed={collapsed}
        waiting={headerWaiting}
        onToggleCollapsed={onToggleCollapsed}
      />
      <div
        hidden={collapsed}
        data-reorder-fold-body
        className={`min-h-0 flex-col gap-0.5 overflow-y-auto overscroll-contain [&>*]:shrink-0 ${collapsed ? "hidden" : "flex"}`}
      >
        {showEmptyStarter && onAdd ? (
          <Surface
            variant="page"
            frame="pane"
            borderStyle="dashed"
            radius="row"
            padding="none"
            data-project-empty-starter=""
            className="mx-1 mt-1 min-w-0 overflow-hidden @max-[140px]/rail:hidden"
          >
            <EmptyState
              context="list"
              inset="none"
              kind="empty"
              title={t("No projects yet")}
              description={t("Open a folder or drop one here to start working with your code.")}
              showDescription
              extra={<AddProjectSplitButton onOpenFolder={onAdd} prominent />}
            />
          </Surface>
        ) : items.length === 0 && !groups && emptyLabel ? (
          <EmptyState size="inline" context="list" description={emptyLabel} />
        ) : null}
        {groups}
        {items.map((item, index) => (
          <ProjectCard
            key={item.path}
            item={item}
            stripeAlt={index % 2 === 1}
            stripeKind="project"
            muteStatus={muteStatuses.get(pathKey(item.path)) ?? undefined}
            nameCollisions={nameCollisions}
            focusHint={focusHint}
            selected={!searchActive && sameProjectPath(item.path, cwd)}
            busy={isBusyPath(item.path, busy)}
            statsEnabled={statsEnabled}
            pinned={pinned}
            sortable={sortable}
            onSelect={onSelect}
            onTogglePin={onTogglePin}
            onContextMenu={onContextMenu}
            onOpenMenu={onOpenMenu}
            groupLabels={groupLabels}
            groupColors={groupColors}
            groupCustomColors={groupCustomColors}
            groupLogos={groupLogos}
            groupMascots={groupMascots}
          />
        ))}
        {onOpenSynced && remoteOnly ? (
          <RemoteProjectSuggestions projects={remoteOnly} onOpen={onOpenSynced} />
        ) : null}
      </div>
    </div>
  );
}

function RemoteProjectSuggestions({
  projects,
  onOpen,
}: {
  projects: readonly RemoteOnlyProject[];
  onOpen: (projectId: string, name: string) => void | Promise<void>;
}) {
  const t = useT();
  const [stored, setStored] = useState<Set<string>>(() => new Set());
  const anchor = useRef<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; ids: string[] } | null>(null);
  const order = projects.map((project) => project.projectId);
  const chosen = order.filter((id) => stored.has(pathKey(id)));
  const active = chosen.length > 0;
  const clear = () => {
    setStored(new Set());
    anchor.current = null;
    setMenu(null);
  };
  const toggle = (id: string, range: boolean) => {
    const previousAnchor = anchor.current;
    setStored((current) =>
      selectProjectRange(
        order,
        !active && previousAnchor != null && order.includes(previousAnchor)
          ? new Set([pathKey(previousAnchor)])
          : current,
        previousAnchor,
        id,
        range,
      ),
    );
    if (!range || anchor.current == null) anchor.current = id;
  };
  return (
    <>
      {projects.map((project) => (
        <RemoteProjectSuggestion
          key={project.projectId}
          project={project}
          selected={stored.has(pathKey(project.projectId))}
          onOpen={(id, name) => {
            anchor.current = id;
            return onOpen(id, name);
          }}
          onClick={(event) => {
            if (!active && !event.ctrlKey && !event.metaKey && !event.shiftKey) return false;
            toggle(project.projectId, event.shiftKey);
            return true;
          }}
          onMenu={(x, y) =>
            setMenu({
              x,
              y,
              ids: stored.has(pathKey(project.projectId)) ? chosen : [project.projectId],
            })
          }
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              clear();
            } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
              event.preventDefault();
              setStored(new Set(order.map(pathKey)));
            }
          }}
        />
      ))}
      {menu ? (
        <ExplorerMenu
          x={menu.x}
          y={menu.y}
          items={[
            {
              kind: "item",
              id: "select",
              label: t("Select"),
              icon: <CheckList className="icon-sm" strokeWidth={1.5} />,
            },
            {
              kind: "item",
              id: "all",
              label: t("Select all"),
              icon: <CheckCheck className="icon-sm" strokeWidth={1.5} />,
            },
            {
              kind: "item",
              id: "clear",
              label: t("Clear selection"),
              icon: <X className="icon-sm" strokeWidth={1.5} />,
              disabled: !active,
            },
            { kind: "sep" },
            {
              kind: "item",
              id: "remove",
              label: t("Remove"),
              icon: <Trash2 className="icon-sm" strokeWidth={1.5} />,
              description: t("Remove from this desktop only"),
            },
          ]}
          onClose={() => setMenu(null)}
          onPick={(id) => {
            if (id === "remove") {
              dismissRemoteProjects(menu.ids);
              const removed = new Set(menu.ids.map(pathKey));
              setStored((current) => new Set([...current].filter((key) => !removed.has(key))));
              if (anchor.current != null && removed.has(pathKey(anchor.current)))
                anchor.current = null;
            } else if (id === "all") setStored(new Set(order.map(pathKey)));
            else if (id === "clear") clear();
            else if (id === "select") {
              setStored((current) => new Set([...current, ...menu.ids.map(pathKey)]));
              anchor.current = menu.ids[0];
            }
            setMenu(null);
          }}
        />
      ) : null}
    </>
  );
}

function RemoteProjectSuggestion({
  project,
  onOpen,
  selected,
  onClick,
  onMenu,
  onKeyDown,
}: {
  project: RemoteOnlyProject;
  onOpen: (projectId: string, name: string) => void | Promise<void>;
  selected: boolean;
  onClick: (event: MouseEvent<HTMLButtonElement>) => boolean;
  onMenu: (x: number, y: number) => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}) {
  const t = useT();
  const waiting = syncedProjectHasActivity(project, useContext(WaitingProjectsContext));
  const openTargets = useRemoteOpenTargets();
  const match = remoteOpenMatchIn(project, openTargets);
  const openLabel = match
    ? t("{p0}, on {p1}. Open there", { p0: project.name, p1: match.target.name })
    : t("{p0}, on a machine that is not connected", { p0: project.name });
  return (
    <>
      <Button
        variant="item"
        size="sm"
        pressed={selected}
        type="button"
        data-remote-project-id={project.projectId}
        data-multi-selected={selected || undefined}
        tooltip={project.name}
        tooltipDetails={[remoteOnlyProjectHint(project, match, t), waiting && t("Waiting")]}
        tooltipSide="right"
        tooltipWide
        aria-label={waiting ? t("{p0}, {p1}", { p0: openLabel, p1: t("Waiting") }) : openLabel}
        onClick={(event) => {
          if (!onClick(event)) void onOpen(project.projectId, project.name);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onMenu(event.clientX, event.clientY);
        }}
        onKeyDown={(event) => {
          onKeyDown(event);
          if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
          event.preventDefault();
          const rect = event.currentTarget.getBoundingClientRect();
          onMenu(rect.left, rect.bottom);
        }}
        padding={{ start: "xl" }}
        {...surfaceAttributes(
          { frame: "none" },
          "flex min-w-0 select-none items-center gap-2 text-left @max-[140px]/rail:justify-center",
        )}
      >
        <span className="project-rail-leading shrink-0">
          {selected ? (
            <Check className="icon-md" strokeWidth={1.5} />
          ) : (
            <LinkIcon className="icon-md" strokeWidth={1.5} />
          )}
        </span>
        <Text
          as="span"
          truncate
          size="secondary"
          tone="inherit"
          weight="medium"
          leading="tight"
          className={nameClassName}
        >
          {project.name}
        </Text>
        {waiting ? <ProjectWaitingMark /> : null}
      </Button>
    </>
  );
}

function ProjectSectionHeader({
  label,
  count,
  drag,
  collapsed = false,
  waiting = false,
  onToggleCollapsed,
  onAdd,
  onAddGroup,
  className,
}: {
  label: string;
  count?: number;
  drag: RailSectionDrag;
  collapsed?: boolean;
  waiting?: boolean;
  onToggleCollapsed?: () => void;
  onAdd?: () => void;
  onAddGroup?: (x: number, y: number) => void;
  className?: string;
}) {
  const t = useT();
  return (
    <RailSectionHeader
      label={label}
      drag={drag}
      collapsed={collapsed}
      onToggleCollapsed={onToggleCollapsed}
      className={className}
      actions={
        <>
          {waiting ? <ProjectWaitingMark /> : null}
          {count !== undefined ? (
            <Badge
              variant="count"
              size="xs"
              aria-hidden="true"
              className="shrink-0 @max-[140px]/rail:hidden"
            >
              {count}
            </Badge>
          ) : null}
          {onAddGroup ? (
            <InlineAction
              reveal="always"
              label={t("New project group")}
              motion="none"
              type="button"
              data-no-drag
              aria-label={t("New project group")}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                onAddGroup(rect.left, rect.bottom);
              }}
              className="shrink-0"
            >
              <FolderPlus className="icon-sm" strokeWidth={1.5} />
            </InlineAction>
          ) : null}
          {onAdd ? <AddProjectButton onOpenFolder={onAdd} /> : null}
        </>
      }
    />
  );
}

function ProjectGroupSection({
  group,
  children,
  workspaceIds = [],
  items,
  remoteItems,
  onOpenSynced,
  unopenedRoot,
  workspaceItems,
  working,
  waiting,
  muteStatuses,
  nameCollisions,
  focusHint,
  cwd,
  busy,
  statsEnabled,
  searchActive,
  onSelect,
  onContextMenu,
  onOpenMenu,
  onReorder,
  onToggleCollapsed,
  onToggleLock,
  onOpenGroupMenu,
  locked,
  sortableGroups,
  groupLabels,
  groupColors,
  groupCustomColors,
  groupLogos,
  groupMascots,
  stripeAlt,
}: {
  group: ProjectGroup;
  /** Shown open because the active project is inside, whatever the saved collapsed state. */
  /** Renders one nested workspace; it reorders with the group's projects in one list. */
  children?: (id: string, sortable: SortableHandle, stripeAlt: boolean) => ReactNode;
  stripeAlt?: boolean;
  workspaceIds?: string[];
  /** Locked groups get no items: only the name and the padlock show. */
  locked: boolean;
  /** Orders the groups; the header is the drag handle. */
  sortableGroups: SortableHandle;
  items: RecentProject[];
  remoteItems: RemoteOnlyProject[];
  onOpenSynced?: (projectId: string, name: string) => void | Promise<void>;
  /** A synced workspace's root folder while it is not on this rail; the header opens it. */
  unopenedRoot?: RemoteOnlyProject;
  workspaceItems: RecentProject[];
  /** An agent works somewhere inside; the collapsed header carries the working decoration. */
  working: boolean;
  /** A chat inside waits on delegated tasks or a wake source. */
  waiting: boolean;
  muteStatuses: ReadonlyMap<string, string | null>;
  nameCollisions: ReadonlySet<string>;
  /** Rows show their full detail in the shared keyboard-focus hint (not inside the Projects flyout). */
  focusHint: boolean;
  cwd: string;
  busy: Set<string>;
  statsEnabled: boolean;
  searchActive: boolean;
  onSelect: (path: string) => void;
  onContextMenu: (
    path: string,
    event: MouseEvent<HTMLElement>,
    onSelectForBulk?: () => void,
  ) => void;
  onOpenMenu: (path: string, x: number, y: number, onSelectForBulk?: () => void) => void;
  onReorder: (ids: string[]) => void;
  onToggleCollapsed: () => void;
  onToggleLock: () => void;
  onOpenGroupMenu: (x: number, y: number, onOpenGitOverview?: () => void) => void;
  groupLabels: Record<string, string>;
  groupColors: Record<string, number>;
  groupCustomColors: Record<string, string>;
  groupLogos: ReturnType<typeof useTabGroupLogos>;
  groupMascots: Record<string, string>;
}) {
  const t = useT();
  const headerBackground = useRailBackground(group.id, "header");
  const bodyBackground = useRailBackground(group.id, "body");
  const projectIdForPath = useProjectIdForPath();
  const { members, sortable } = useProjectGroupMembers(
    group,
    items.map((item) => item.path),
    workspaceIds,
    onReorder,
    (path) => resolveTabGroupLabel(projectKey(path), groupLabels, basename(path)),
    projectIdForPath,
  );
  const itemByPath = new Map(items.map((item) => [item.path, item]));
  const memberCount = items.length + workspaceIds.length + remoteItems.length;
  const countLabel =
    memberCount === 1
      ? t("{p0} project", { p0: memberCount })
      : t("{p0} projects", { p0: memberCount });
  const expanded = !group.collapsed && !locked;
  const collapsed = !expanded;
  // Open, the working rows show it themselves; collapsed, the header stands in for them.
  const headerWorking = collapsed && working;
  const headerWaiting = collapsed && waiting;
  const headerLabel = headerWorking
    ? t("{p0}, {p1}, working", { p0: group.name, p1: countLabel })
    : headerWaiting
      ? t("{p0}, {p1}, waiting", { p0: group.name, p1: countLabel })
      : t("{p0}, {p1}", { p0: group.name, p1: countLabel });
  // While any group is dragged, every group shows only its header: the reorder hook marks the
  // blocks and the stylesheet hides `data-reorder-fold-body`, with no re-render.
  const showBody = expanded;
  const { viewportRef, contentRef, settledOpen } = useCollapsibleHeight(showBody, locked);
  // Keep rows alive for the closing transition, then release their subscriptions.
  const [retainedBody, releaseRetainedBody] = useRetainedWhileClosing(
    expanded,
    COLLAPSE_DURATION_MS + 100,
  );
  const renderBody = !locked && retainedBody;
  const linkStatus = useLinkedGroupStatus(group.id);
  const workspaceRoot = projectGroupWorkspaceRoot(group);
  const openTargets = useRemoteOpenTargets();
  const unopenedMatch = unopenedRoot && remoteOpenMatchIn(unopenedRoot, openTargets);
  const headerRoot = workspaceRoot
    ? { detail: workspaceRoot, open: () => onSelect(workspaceRoot) }
    : unopenedRoot && unopenedMatch && onOpenSynced
      ? {
          detail: remoteOnlyProjectHint(unopenedRoot, unopenedMatch, t),
          open: () => void onOpenSynced(unopenedRoot.projectId, group.name),
        }
      : null;
  const workspaceSelected = !!workspaceRoot && !searchActive && sameProjectPath(workspaceRoot, cwd);
  const projectPaths = items.map((item) => item.path);
  // Share card stats, but wait until opening settles before starting subscriptions.
  const groupStats = useProjectsDiffStats(projectPaths, statsEnabled && settledOpen);
  const gitSummary = summarizeGroupGit(
    projectPaths.map((_, index) => ({ files: groupStats[index]?.files ?? null })),
  );
  const [overviewOpen, setOverviewOpen] = useState(false);
  const gitAnchor = useRef<HTMLButtonElement>(null);
  const groupOptionsAnchor = useRef<HTMLButtonElement>(null);
  const [overviewFromMenu, setOverviewFromMenu] = useState(false);
  const gitTitle =
    gitSummary.known > 0
      ? t("Changed projects: {p0}/{p1}", { p0: gitSummary.dirty, p1: gitSummary.total })
      : t("Git overview");
  const openGitOverview = (fromMenu = false) => {
    if (workspaceRoot)
      window.dispatchEvent(new CustomEvent(OPEN_PROJECT_CHANGES_EVENT, { detail: workspaceRoot }));
    else {
      setOverviewFromMenu(fromMenu);
      setOverviewOpen(true);
    }
  };
  const openMenu = (target: HTMLElement, x?: number, y?: number) => {
    const rect = target.getBoundingClientRect();
    onOpenGroupMenu(
      x ?? rect.left,
      y ?? rect.bottom,
      !locked && (projectPaths.length > 0 || !!workspaceRoot)
        ? () => openGitOverview(true)
        : undefined,
    );
  };

  return (
    <div
      ref={(el) => sortableGroups.setItemRef(group.id, el)}
      {...surfaceAttributes(
        { radius: "row" },
        `reorder-item rail-reorder-block project-group-section shrink-0 overflow-hidden ${
          showBody ? "mb-1.5" : ""
        }`,
      )}
      data-project-group={group.id}
      data-workspace-root={workspaceRoot ?? undefined}
      role="group"
      aria-label={group.name}
    >
      <ActionHost
        controlHeight="compact"
        padding={{ inline: "md" }}
        selected={workspaceSelected}
        hoverReveal
        tone={workspaceSelected || showBody ? "primary" : "muted"}
        interactionTone="primary"
        data-group-row
        data-row-stripe={stripeAlt ? "group" : undefined}
        data-project-working={headerWorking || undefined}
        data-project-waiting={headerWaiting || undefined}
        data-group-overview-open={overviewOpen || undefined}
        interactionOpen={overviewOpen}
        {...surfaceAttributes(
          { radius: "row" },
          `project-reorder-item group relative flex items-stretch @max-[140px]/rail:mx-auto @max-[140px]/rail:w-9 ${RAIL_DRAG_HANDLE}`,
        )}
        ground={railBackgroundColor(headerBackground)}
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          if ((event.target as HTMLElement | null)?.closest("[data-no-drag]")) {
            return;
          }
          sortableGroups.onItemPointerDown(group.id, event);
        }}
        // The click that ends a drag must not expand, collapse or unlock.
        onClickCapture={(event) => {
          if (!sortableGroups.consumeClick()) return;
          event.preventDefault();
          event.stopPropagation();
        }}
        onClick={(event) => {
          if ((event.target as HTMLElement).closest("button, [data-no-drag]")) return;
          onToggleCollapsed();
        }}
        // Alt+Up / Alt+Down moves the group among its siblings, announced like a drag.
        onKeyDown={(event) => {
          sortableGroups.onItemKeyDown(group.id, event);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          event.currentTarget.querySelector<HTMLButtonElement>("button")?.focus();
          openMenu(event.currentTarget, event.clientX, event.clientY);
        }}
      >
        <Button
          iconOnly
          label={locked ? t("{p0}, locked", { p0: group.name }) : `${group.name}, ${countLabel}`}
          variant="ghost"
          motion="none"
          type="button"
          expanded={expanded}
          restingIcon={
            <ProjectMascot
              project={group.name}
              color={projectGroupExplicitColor(group)}
              className="size-5"
              active={headerWorking}
            />
          }
          aria-label={
            locked
              ? t("{p0}, locked", { p0: group.name })
              : headerWorking && headerWaiting
                ? t("{p0}, {p1}", { p0: headerLabel, p1: t("Waiting") })
                : headerLabel
          }
          tooltip={group.name}
          tooltipDetails={[
            locked ? t("Locked") : countLabel,
            headerWorking && t("Working"),
            headerWaiting && t("Waiting"),
          ]}
          onClick={onToggleCollapsed}
          size="xs"
          className="shrink-0 @max-[140px]/rail:flex-1"
        />
        {/* The name keeps a readable minimum while hover reveals the group actions beside it. */}
        <div
          data-group-labels
          className="flex min-w-0 flex-1 items-center gap-1.5 @max-[140px]/rail:hidden"
        >
          {headerRoot && !locked ? (
            <Button
              variant="ghost"
              selected={workspaceSelected}
              data-action-primary
              motion="none"
              type="button"
              aria-label={t("Open {p0}", { p0: group.name })}
              aria-current={workspaceSelected ? "page" : undefined}
              tooltip={group.name}
              tooltipDetails={[headerRoot.detail]}
              tooltipWide
              // The name is part of the drag handle; the click that ends a drag is swallowed above.
              onClick={headerRoot.open}
              size="sm"
              padding={{ start: "xs" }}
              {...surfaceAttributes({ frame: "none" }, "min-w-8 flex-1 justify-start text-left")}
            >
              <Text
                as="span"
                truncate
                size="secondary"
                tone="inherit"
                weight="medium"
                leading="tight"
                className={nameClassName}
              >
                {group.name}
              </Text>
            </Button>
          ) : (
            <Text
              as="span"
              truncate
              size="secondary"
              tone="inherit"
              weight="medium"
              leading="tight"
              className={`${nameClassName} ps-1`}
            >
              {group.name}
            </Text>
          )}
          {headerWorking ? (
            <span
              data-project-working-indicator
              role="img"
              aria-label={t("Working")}
              className="shrink-0"
            >
              <TerminalSpinner />
            </span>
          ) : null}
          {headerWaiting ? <ProjectWaitingMark /> : null}
          {group.workspaceFile && !locked && !linkStatus ? (
            <Tooltip label={t("Linked to {p0}", { p0: group.workspaceFile })}>
              <Text
                role="img"
                aria-label={t("Workspace")}
                data-group-workspace-mark
                size="inherit"
                tone="secondary"
                {...actionContentAttributes(
                  { phase: "always" },
                  "grid size-4 shrink-0 place-items-center @max-[140px]/rail:hidden",
                )}
              >
                <FolderTree className="icon-xs" strokeWidth={1.5} aria-hidden="true" />
              </Text>
            </Tooltip>
          ) : null}
          {group.workspaceFile && !locked && linkStatus ? (
            <Tooltip
              label={t("{p0}\nThe group was left as it is.", { p0: linkStatus.message })}
              wide
            >
              <Text
                role="img"
                aria-label={t("Linked workspace file problem: {p0}", { p0: linkStatus.message })}
                size="inherit"
                tone="warning"
                className="grid size-4 shrink-0 place-items-center @max-[140px]/rail:hidden"
              >
                <AlertCircle className="icon-xs" strokeWidth={1.5} aria-hidden="true" />
              </Text>
            </Tooltip>
          ) : null}
        </div>
        {/* Status shares the trailing column with hover actions. */}
        {gitSummary.dirty > 0 ? (
          <Tooltip label={gitTitle}>
            <Badge
              variant="count"
              size="xs"
              data-group-git
              {...actionContentAttributes(
                { phase: "rest" },
                "my-auto shrink-0 @max-[140px]/rail:hidden",
              )}
            >
              {gitSummary.dirty}
            </Badge>
          </Tooltip>
        ) : null}
        <div
          data-group-actions
          {...actionContentAttributes(
            { phase: "interaction", display: "flex" },
            "my-auto shrink-0 items-center gap-0.5 @max-[140px]/rail:hidden!",
          )}
        >
          <div data-action-slot="collapse" className="flex items-center gap-0.5">
            {projectPaths.length > 0 || (workspaceRoot && !locked) ? (
              <InlineAction
                label={t("{p0} git overview, {p1}", { p0: group.name, p1: gitTitle })}
                tooltip={gitTitle}
                ref={gitAnchor}
                motion="none"
                type="button"
                data-no-drag
                aria-label={t("{p0} git overview, {p1}", { p0: group.name, p1: gitTitle })}
                aria-haspopup={workspaceRoot ? undefined : "dialog"}
                aria-expanded={workspaceRoot ? undefined : overviewOpen}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  if (overviewOpen) setOverviewOpen(false);
                  else openGitOverview();
                }}
                className="shrink-0"
              >
                <GitBranch className="icon-xs" strokeWidth={1.5} />
              </InlineAction>
            ) : null}
            <InlineAction
              label={
                locked ? t("Unlock {p0}", { p0: group.name }) : t("Lock {p0}", { p0: group.name })
              }
              tooltip={locked ? t("Unlock…") : t("Lock group")}
              tooltipDetails={[group.name]}
              motion="none"
              type="button"
              data-no-drag
              aria-label={
                locked ? t("Unlock {p0}", { p0: group.name }) : t("Lock {p0}", { p0: group.name })
              }
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                onToggleLock();
              }}
              className="shrink-0"
            >
              {locked ? (
                <Lock className="icon-sm" strokeWidth={1.5} />
              ) : (
                <LockOpen className="icon-sm" strokeWidth={1.5} />
              )}
            </InlineAction>
          </div>
          <InlineAction
            ref={groupOptionsAnchor}
            label={t("{p0} group options", { p0: group.name })}
            tooltip={t("Group options")}
            tooltipDetails={[group.name]}
            motion="none"
            type="button"
            data-no-drag
            aria-label={t("{p0} group options", { p0: group.name })}
            aria-haspopup="menu"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              openMenu(event.currentTarget);
            }}
            className="shrink-0"
          >
            <MoreHorizontal className="icon-md" strokeWidth={1.5} />
          </InlineAction>
        </div>
        {overviewOpen && !locked && !workspaceRoot ? (
          <GroupGitPopover
            anchor={overviewFromMenu ? groupOptionsAnchor : gitAnchor}
            name={group.name}
            paths={workspaceItems.map((item) => item.path)}
            onSelect={(path) => {
              setOverviewOpen(false);
              window.dispatchEvent(new CustomEvent(OPEN_PROJECT_CHANGES_EVENT, { detail: path }));
            }}
            onDismiss={() => setOverviewOpen(false)}
          />
        ) : null}
      </ActionHost>
      <div
        ref={viewportRef}
        className="project-group-body"
        data-open={showBody}
        data-reorder-fold-body
        aria-hidden={!showBody}
        inert={!showBody}
        onTransitionEnd={(event) => {
          if (
            event.target === event.currentTarget &&
            event.propertyName === "height" &&
            !expanded
          ) {
            releaseRetainedBody();
          }
        }}
      >
        <div ref={contentRef} className="project-group-body-clip">
          {renderBody ? (
            <div
              data-project-group-items
              // Members sit indented under the header, on a guide line below its chevron.
              {...surfaceAttributes(
                { variant: "user-color" },
                "relative flex flex-col gap-0 p-1 ps-5 @max-[140px]/rail:ps-1",
              )}
              style={
                {
                  "--surface-user-color": railBackgroundColor(bodyBackground),
                } as React.CSSProperties
              }
            >
              <Divider
                orientation="vertical"
                decorative
                className="pointer-events-none absolute inset-y-1 start-5 @max-[140px]/rail:hidden"
              />
              {members.map(({ kind, id }, index) => {
                const item = itemByPath.get(id);
                const memberStripeAlt = index % 2 === 1;
                if (kind === "group" || !item) return children?.(id, sortable, memberStripeAlt);
                return (
                  <ProjectCard
                    key={item.path}
                    item={item}
                    stripeAlt={memberStripeAlt}
                    stripeKind="group"
                    muteStatus={muteStatuses.get(pathKey(item.path)) ?? undefined}
                    nameCollisions={nameCollisions}
                    focusHint={focusHint}
                    selected={!searchActive && sameProjectPath(item.path, cwd)}
                    busy={isBusyPath(item.path, busy)}
                    statsEnabled={statsEnabled && settledOpen}
                    sortable={sortable}
                    onSelect={onSelect}
                    onContextMenu={onContextMenu}
                    onOpenMenu={onOpenMenu}
                    groupLabels={groupLabels}
                    groupColors={groupColors}
                    groupCustomColors={groupCustomColors}
                    groupLogos={groupLogos}
                    groupMascots={groupMascots}
                  />
                );
              })}
              {onOpenSynced && remoteItems.length > 0 ? (
                <RemoteProjectSuggestions projects={remoteItems} onOpen={onOpenSynced} />
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

const nameClassName = "min-w-0 flex-1 @max-[140px]/rail:hidden";

/** The open copy of the selected row when it is not the row's own path, else "". */
const ActiveCopyContext = createContext("");

/** The waiting counterpart of the working spinner, the same clock the title bar tabs show. */
function ProjectWaitingMark() {
  const t = useT();
  return (
    <span data-project-waiting-indicator role="img" aria-label={t("Waiting")} className="shrink-0">
      <Clock aria-hidden className="icon-sm text-(--color-active)" strokeWidth={1.5} />
    </span>
  );
}

/** Waiting project row keys, including folded copies. */
const WaitingProjectsContext = createContext<ReadonlySet<string>>(new Set());

function syncedProjectHasActivity(project: RemoteOnlyProject, paths: ReadonlySet<string>) {
  return Boolean(
    project.hostEnvironmentId &&
    paths.has(pathKey(remotePath(project.hostEnvironmentId, project.path))),
  );
}

function ProjectCard({
  item,
  muteStatus,
  selected,
  busy,
  statsEnabled,
  pinned,
  sortable,
  onSelect,
  onTogglePin,
  onContextMenu,
  onOpenMenu,
  groupLabels,
  groupColors,
  groupCustomColors,
  groupLogos,
  groupMascots,
  nameCollisions,
  focusHint,
  stripeAlt,
  stripeKind = "project",
}: {
  item: RecentProject;
  muteStatus?: string;
  selected: boolean;
  busy: boolean;
  statsEnabled: boolean;
  /** Group members leave both out: only ungrouped projects can be pinned. */
  pinned?: boolean;
  sortable: SortableHandle;
  onSelect: (path: string) => void;
  onTogglePin?: (path: string) => void;
  onContextMenu: (
    path: string,
    event: MouseEvent<HTMLElement>,
    onSelectForBulk?: () => void,
  ) => void;
  onOpenMenu: (path: string, x: number, y: number, onSelectForBulk?: () => void) => void;
  groupLabels: Record<string, string>;
  groupColors: Record<string, number>;
  groupCustomColors: Record<string, string>;
  groupLogos: ReturnType<typeof useTabGroupLogos>;
  groupMascots: Record<string, string>;
  /** Display names several rail projects share; such a row adds its parent folder as context. */
  nameCollisions: ReadonlySet<string>;
  /** Rows show their full detail in the shared keyboard-focus hint (not inside the Projects flyout). */
  focusHint: boolean;
  /** Alternating stripe parity within its rail section or group. */
  stripeAlt?: boolean;
  /** Controls which striping toggle applies: ungrouped/pinned projects or group members. */
  stripeKind?: "project" | "group";
}) {
  const t = useT();
  const multi = useProjectMultiSelect();
  const format = useFormat();
  const multiSelected = multi?.selected.has(pathKey(item.path)) ?? false;
  const fallbackName = basename(item.path);
  const key = projectKey(item.path);
  const name = resolveTabGroupLabel(key, groupLabels, fallbackName);
  const headerBackground = useRailBackground(key, "header");
  const logoPath = useProjectLogoPath(key, groupLogos, groupMascots);
  const explicitColor = resolveExplicitTabGroupColor(key, groupColors, groupCustomColors);
  // A row open on another machine's copy shows that machine and its checkout.
  const activeCopy = useContext(ActiveCopyContext);
  const waitingProjects = useContext(WaitingProjectsContext);
  const waiting = waitingProjects.has(pathKey(item.path));
  const shownPath = selected && activeCopy ? activeCopy : item.path;
  const diffEnabled = statsEnabled && Boolean(item.path) && item.path !== "~";
  const stats = useProjectDiffStats(shownPath, diffEnabled, selected);
  // No read (or a failed one) is `null`, never "clean"; a clean tree shows nothing either.
  const change = projectGitChange(stats, format.formatNumber);
  const remote = useRemoteProject(shownPath);
  const { machines } = useRemoteMachines(!!remote);
  const machine = remote
    ? machines.find((entry) => entry.environmentId === remote.environmentId)
    : undefined;
  // Keeps the machine checked while its row is on screen; the shared
  // connection status below is what the row shows.
  useRemoteMachineOnline(machine?.id);
  const remoteConnection = useRemoteConnection(shownPath);
  const indicator = connectionIndicator(remoteConnection, remoteConnection.reconnecting);
  // A short translated status is the accessible name; the raw error text stays visible in the tooltip only.
  const connectionStatus = !remote
    ? ""
    : !machine
      ? t("Machine not connected on this computer")
      : remoteConnection.reconnecting
        ? t("Reconnecting")
        : indicator.tone === "connected"
          ? t("Connected")
          : indicator.tone === "connecting"
            ? t("Connecting")
            : t("Not connected");
  const connectionDetail =
    remote && machine && (indicator.tone === "down" || remoteConnection.status === "outdated-host")
      ? (remoteConnection.error ?? "")
      : "";
  const connectionTone =
    indicator.tone === "connected"
      ? "success"
      : indicator.tone === "connecting"
        ? "warning"
        : "danger";
  const hostLabel = machine ? machineLabel(machines, machine) : "";
  const context =
    !remote && isDuplicateProjectName(nameCollisions, name) ? parentFolderLabel(item.path) : "";
  let changeFilesLabel = "";
  if (change && change.files > 0) {
    const p0 = format.formatNumber(change.files, { maximumFractionDigits: 0 });
    changeFilesLabel = change.files === 1 ? t("{p0} file", { p0 }) : t("{p0} files", { p0 });
  }
  const cardAriaLabel = [
    machine
      ? t("{p0} on {p1}", { p0: name, p1: hostLabel })
      : context
        ? `${name} (${context})`
        : name,
    busy && t("Working"),
    waiting && t("Waiting"),
    change ? projectGitChangeSpoken(change, t, format.formatNumber) : "",
    muteStatus,
  ]
    .filter(Boolean)
    .join(", ");
  // The wide "+a -d" needs room: the compact indicator replaces it once the row itself is narrower than
  // this bucket (see projectRailRow.css). Fixed items sharing the row make the detail need more.
  const detailBucket = change
    ? projectGitDetailBucket(change, (remote ? 1 : 0) + (muteStatus ? 1 : 0))
    : null;

  return (
    <ActionHost
      controlHeight="compact"
      padding={{ inline: "md" }}
      ref={(el) => sortable.setItemRef(item.path, el)}
      selected={selected || multiSelected}
      hoverReveal
      tone={selected || multiSelected ? "primary" : "muted"}
      interactionTone="primary"
      data-project-path={item.path}
      ground={railBackgroundColor(headerBackground)}
      data-project-working={busy || undefined}
      data-project-waiting={waiting || undefined}
      data-multi-selected={multiSelected || undefined}
      data-project-row=""
      data-row-stripe={stripeAlt ? stripeKind : undefined}
      {...surfaceAttributes(
        { radius: "row" },
        "reorder-item project-reorder-item group relative flex cursor-default touch-none items-stretch @max-[140px]/rail:mx-auto @max-[140px]/rail:w-9",
      )}
      onPointerDown={(event) => {
        if (multi?.active || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.button !== 0) return;
        if ((event.target as HTMLElement | null)?.closest("[data-no-drag]")) {
          return;
        }
        sortable.onItemPointerDown(item.path, event);
      }}
      onClick={(event) => {
        if ((event.target as HTMLElement | null)?.closest("[data-no-drag]")) {
          return;
        }
        if (sortable.consumeClick()) return;
        if (multi && (multi.active || event.ctrlKey || event.metaKey || event.shiftKey)) {
          multi.toggle(item.path, event.shiftKey, event.ctrlKey || event.metaKey || event.shiftKey);
          return;
        }
        multi?.rememberAnchor(item.path);
        onSelect(item.path);
      }}
      onContextMenu={(event) => {
        if (multi?.active && multiSelected) {
          event.preventDefault();
          event.stopPropagation();
          multi.openActions(event.currentTarget, { x: event.clientX, y: event.clientY });
        } else
          onContextMenu(
            item.path,
            event,
            multi && item.path !== "~" ? () => multi.toggle(item.path) : undefined,
          );
      }}
      onKeyDown={(event) => {
        // Alt+Arrow moves the row without dragging; bulk selection has its own move actions.
        if (
          !multi?.active &&
          !(event.target as HTMLElement | null)?.closest("[data-no-drag]") &&
          sortable.onItemKeyDown(item.path, event)
        )
          return;
        if (multi?.active && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
          event.preventDefault();
          multi.selectAll();
          return;
        }
        if (event.key === "Escape" && multi?.active) {
          event.preventDefault();
          multi.clear();
          return;
        }
        if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
        event.preventDefault();
        event.stopPropagation();
        const rect = event.currentTarget.getBoundingClientRect();
        if (multi?.active && multiSelected) multi.openActions(event.currentTarget);
        else
          onOpenMenu(
            item.path,
            rect.left,
            rect.bottom,
            multi && item.path !== "~" ? () => multi.toggle(item.path) : undefined,
          );
      }}
    >
      {multi?.active ? (
        <span className="my-auto shrink-0 me-2">
          <Checkbox
            data-no-drag
            checked={multiSelected}
            aria-label={t("Select {p0}", { p0: name })}
            onClick={(event) => {
              event.stopPropagation();
              multi.toggle(item.path, event.shiftKey);
            }}
            onChange={() => {}}
          />
        </span>
      ) : null}
      <Button
        data-project-primary
        variant="item"
        type="button"
        tooltip={name}
        tooltipDetails={[
          <DescriptionList key="location" hideTerms size="sm" className="mt-1.5 gap-y-2">
            <DescriptionItem
              term={remote ? t("Machine") : t("Folder")}
              icon={
                remote ? (
                  <Server
                    className="icon-xs shrink-0 self-start mt-0.5"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                ) : (
                  <FolderTree className="icon-xs shrink-0 self-start mt-0.5" aria-hidden="true" />
                )
              }
            >
              {remote ? (
                <>
                  <Text size="inherit" tone="primary" className="min-w-0 wrap-anywhere">
                    {hostLabel || t("another machine")}
                  </Text>
                  <Text
                    size="caption"
                    tone="muted"
                    className="col-start-2 min-w-0 wrap-anywhere"
                    dir="auto"
                  >
                    {remote.cwd}
                  </Text>
                </>
              ) : (
                <Text size="inherit" tone="secondary" className="min-w-0 wrap-anywhere" dir="auto">
                  {item.path}
                </Text>
              )}
            </DescriptionItem>
            {change ? (
              <DescriptionItem
                term={t("Changes")}
                icon={
                  <GitBranch className="icon-xs shrink-0 self-start mt-0.5" aria-hidden="true" />
                }
              >
                <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 tabular-nums">
                  {changeFilesLabel ? (
                    <Text size="inherit" tone="secondary" className="whitespace-nowrap">
                      {t("{p0} uncommitted", { p0: changeFilesLabel })}
                    </Text>
                  ) : null}
                  {change.hasLines ? (
                    <DiffStat
                      additions={change.additions}
                      deletions={change.deletions}
                      weight="medium"
                      className="whitespace-nowrap"
                    />
                  ) : null}
                  {!changeFilesLabel && change.hasLines ? (
                    <Text size="inherit" tone="secondary" className="whitespace-nowrap">
                      {t("uncommitted changes")}
                    </Text>
                  ) : null}
                </span>
              </DescriptionItem>
            ) : null}
            {muteStatus ? (
              <DescriptionItem
                term={t("Notifications")}
                icon={<BellOff className="icon-xs shrink-0 self-start mt-0.5" aria-hidden="true" />}
              >
                {muteStatus}
              </DescriptionItem>
            ) : null}
          </DescriptionList>,
          connectionDetail && (
            <Text
              key="connection-detail"
              as="div"
              size="caption"
              tone="secondary"
              leading="snug"
              className="mt-1 wrap-anywhere"
            >
              <ErrorDetails title={connectionStatus} detail={connectionDetail} />
            </Text>
          ),
          (connectionStatus || busy || waiting) && (
            <div
              key="status"
              {...surfaceAttributes(
                { frame: "pane", edge: "top" },
                "mt-2 flex flex-wrap items-center gap-2 pt-2",
              )}
            >
              {connectionStatus ? (
                <Badge size="sm" tone={connectionTone} appearance="subtle">
                  {connectionStatus}
                </Badge>
              ) : null}
              {busy ? (
                <Badge size="sm" tone="accent" appearance="subtle">
                  <WorkingIndicator />
                  {t("Working")}
                </Badge>
              ) : null}
              {waiting ? (
                <Badge size="sm" tone="accent" appearance="subtle">
                  <Clock aria-hidden className="icon-sm" strokeWidth={1.5} />
                  {t("Waiting")}
                </Badge>
              ) : null}
            </div>
          ),
        ]}
        tooltipVariant="detail"
        tooltipSide="right"
        // The flyout focuses a row as it opens; a focus hint there would pop over the list. Button
        // skips its focus hint when the handler prevents the event's default.
        onFocus={focusHint ? undefined : (event) => event.preventDefault()}
        aria-label={cardAriaLabel}
        aria-current={selected ? "true" : undefined}
        padding={{ start: "xs", end: "none" }}
        reserveEndAction={!change ? "interaction" : undefined}
        {...surfaceAttributes(
          { frame: "none" },
          "project-card-primary flex min-w-0 flex-1 cursor-default items-center gap-2 text-left @max-[140px]/rail:justify-center",
        )}
      >
        <div className="project-rail-leading shrink-0">
          <div className="relative">
            <div
              data-project-pinnable={!multi?.active && !!onTogglePin ? "" : undefined}
              {...actionContentAttributes(
                { phase: !multi?.active && !!onTogglePin ? "rest" : "always", hide: "opacity" },
                "project-card-logo grid size-4 shrink-0 place-items-center @max-[140px]/rail:opacity-100!",
              )}
            >
              {logoPath && !busy ? (
                <ProjectLogoIcon
                  path={logoPath}
                  className="size-5 rounded-sm"
                  imageClassName="size-5"
                />
              ) : (
                <ProjectMascot
                  project={name}
                  color={explicitColor}
                  className="size-5"
                  active={busy}
                />
              )}
            </div>
            {/* The connection dot is anchored to the icon, so it keeps one place in every row and in the narrow rail. */}
            {/* It fades with the logo so the hover Pin action covers a clean icon slot. */}
            {remote ? (
              <span
                {...actionContentAttributes(
                  { phase: !multi?.active && !!onTogglePin ? "rest" : "always", hide: "opacity" },
                  "absolute -end-0.5 -bottom-0.5 flex @max-[140px]/rail:opacity-100!",
                )}
              >
                <StatusDot label={connectionStatus} tone={connectionTone} />
              </span>
            ) : null}
            {change ? (
              // Anchor the compact Git change dot to the icon box so it stays attached at any narrow width.
              <span className="pointer-events-none absolute -end-1 -top-1 hidden @max-[140px]/rail:flex">
                <StatusDot label={t("Changes")} aria-hidden />
              </span>
            ) : null}
          </div>
        </div>
        <Text
          as="span"
          truncate
          size="secondary"
          tone="inherit"
          weight={selected ? "medium" : "regular"}
          data-project-name=""
          leading="tight"
          className={nameClassName}
        >
          {name}
        </Text>
        {/* Status marks follow the name, at the row's end like the group header's. */}
        {busy ? (
          <span
            data-project-working-indicator
            role="img"
            aria-label={t("Working")}
            className="shrink-0 @max-[140px]/rail:hidden"
          >
            <TerminalSpinner />
          </span>
        ) : null}
        {waiting ? <ProjectWaitingMark /> : null}
        <span className="ms-auto flex min-w-0 shrink-0 items-center gap-1 @max-[140px]/rail:hidden">
          {muteStatus ? (
            <Text
              role="img"
              aria-label={muteStatus}
              size="inherit"
              tone="warning"
              className="grid size-4 shrink-0 place-items-center @max-[140px]/rail:hidden"
            >
              <BellOff className="icon-sm" strokeWidth={1.5} aria-hidden="true" />
            </Text>
          ) : null}
          {change ? (
            <span
              {...actionContentAttributes(
                { phase: "rest", hide: "opacity" },
                "project-card-stats shrink-0 @max-[140px]/rail:hidden!",
              )}
              data-project-git=""
              data-git-bucket={detailBucket ?? undefined}
            >
              <ProjectGitChangeMark change={change} />
            </span>
          ) : null}
        </span>
      </Button>
      {!multi?.active ? (
        <>
          <InlineAction
            data-project-options
            label={t("Project options")}
            tooltipDetails={[name]}
            motion="none"
            type="button"
            data-no-drag
            aria-label={t("Project options")}
            aria-haspopup="menu"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              onOpenMenu(
                item.path,
                event.detail === 0 ? rect.left : event.clientX,
                event.detail === 0 ? rect.bottom : event.clientY,
                multi && item.path !== "~" ? () => multi.toggle(item.path) : undefined,
              );
            }}
            className="absolute end-2 [inset-block-start:50%] -translate-y-1/2 @max-[140px]/rail:hidden!"
          >
            <MoreHorizontal className="icon-md" strokeWidth={1.5} />
          </InlineAction>
          {onTogglePin ? (
            <InlineAction
              data-project-pin
              label={pinned ? t("Unpin project") : t("Pin project")}
              tooltipDetails={[name]}
              motion="none"
              type="button"
              data-no-drag
              data-usage-guide="group-pin"
              aria-label={pinned ? t("Unpin project") : t("Pin project")}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                onTogglePin(item.path);
              }}
              className="absolute start-2.5 [inset-block-start:50%] -translate-y-1/2 @max-[140px]/rail:hidden!"
            >
              {pinned ? (
                <PinOff className="icon-sm" strokeWidth={1.5} />
              ) : (
                <Pin className="icon-sm" strokeWidth={1.5} />
              )}
            </InlineAction>
          ) : null}
        </>
      ) : null}
    </ActionHost>
  );
}

/** The live-agent list as one mascot per agent, for the icon-only rail. */
function CompactLiveAgents({
  agents,
  activeSessionId,
  onSelect,
  groupLabels,
  groupColors,
  groupCustomColors,
}: {
  agents: LiveAgent[];
  activeSessionId?: string;
  onSelect?: (sessionId: string) => void;
  groupLabels: Record<string, string>;
  groupColors: Record<string, number>;
  groupCustomColors: Record<string, string>;
  groupMascots: Record<string, string>;
}) {
  const t = useT();
  const format = useFormat();
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const rows = orderLiveActivity(agents);
  if (rows.length === 0) return null;
  const counts = liveActivityCounts(rows, t, format.formatNumber);
  return (
    <section
      aria-label={t("Activity")}
      className="hidden shrink-0 flex-col items-center gap-0 px-2 pb-1 @max-[140px]/rail:flex"
    >
      <Button
        variant="ghost"
        iconOnly
        label={t("Activity")}
        tooltip={t("Activity")}
        tooltipDetails={counts.map(({ label }) => label)}
        tooltipSide="right"
        expanded={expanded}
        aria-controls={listId}
        onClick={() => setExpanded((value) => !value)}
      >
        {counts.some(
          ({ state }) =>
            state === "question" ||
            state === "approval" ||
            state === "input" ||
            state === "retrying" ||
            state === "failed",
        ) ? (
          <CircleAlert aria-hidden className="icon-sm" tone="warning" strokeWidth={1.5} />
        ) : (
          <Clock aria-hidden className="icon-sm" strokeWidth={1.5} />
        )}
      </Button>
      <div
        id={listId}
        hidden={!expanded}
        className="max-h-[min(14rem,30vh)] w-full overflow-y-auto overscroll-none"
      >
        {rows.map((agent) => {
          const seed = projectName(agent.cwd);
          const key = projectKey(agent.cwd);
          const project = resolveTabGroupLabel(key, groupLabels, seed);
          const explicitColor = resolveExplicitTabGroupColor(key, groupColors, groupCustomColors);
          const { state, label: activity, tone } = liveActivityStatus(agent, t);
          const parts = [agent.title, project, activity].filter(Boolean);
          return (
            <Button
              key={agent.id}
              variant="ghost"
              motion="none"
              iconOnly
              label={parts.join(", ")}
              size="sm"
              selected={agent.id === activeSessionId}
              type="button"
              tooltip={agent.title}
              tooltipDetails={[project, activity]}
              tooltipSide="right"
              tooltipWide
              aria-label={parts.join(", ")}
              aria-current={agent.id === activeSessionId ? "true" : undefined}
              onClick={() => onSelect?.(agent.id)}
              className="relative grid w-full shrink-0 place-items-center"
            >
              <ProjectMascot
                project={project}
                color={explicitColor}
                className="size-4"
                active={state === "working"}
              />
              {tone === "warning" || tone === "danger" || tone === "success" ? (
                <StatusDot
                  label={activity}
                  tone={tone}
                  aria-hidden
                  className="absolute right-1.5 top-1.5"
                />
              ) : null}
            </Button>
          );
        })}
      </div>
    </section>
  );
}

/** `busy` holds `pathKey`s, so this equals `sameProjectPath` against each busy path. */
function isBusyPath(path: string, busy: ReadonlySet<string>): boolean {
  return busy.has(pathKey(path));
}

/**
 * The row's Git change mark. Both forms are decorative: the row button's accessible name and tooltip carry
 * the full files and lines. The wide form shows "+a -d" (only when line counts exist); the compact form is
 * the shared Changes icon with the changed-file count, which is its own measure and never a line count.
 * CSS switches between them by the row's width (projectRailRow.css).
 */
function ProjectGitChangeMark({ change }: { change: ProjectGitChange }) {
  return (
    <>
      {change.hasLines ? (
        <DiffStat
          data-git-detail=""
          aria-hidden="true"
          additions={change.additions}
          deletions={change.deletions}
          size="caption"
        />
      ) : null}
      <Text
        data-git-compact=""
        aria-hidden="true"
        size="inherit"
        tone="secondary"
        className="items-center gap-0.5"
      >
        <FileDiff className="icon-xs shrink-0" strokeWidth={1.5} />
        {change.files > 0 ? (
          <Badge data-git-count="" variant="count" size="xs">
            {projectGitCountLabel(change.files)}
          </Badge>
        ) : null}
      </Text>
    </>
  );
}
