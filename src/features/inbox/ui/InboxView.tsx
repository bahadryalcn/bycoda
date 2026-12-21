import { useMinuteNow } from "../../../shared/hooks/useMinuteNow";
import { useGroupLock } from "../../group-lock/public/useGroupLock";
import { isProjectLockedIn } from "../../group-lock/public/lockState";
import { InboxOverview, type InboxMetric } from "./InboxOverview";
import { InboxBoardInspector } from "./InboxBoardInspector";
import { InboxTriageTabs } from "./InboxTriageTabs";
import { useInboxTriage, type InboxTriage } from "../model/inboxTriage";
import type { JumpEntry } from "../model/inboxQuickJump";
import { InlineMessage } from "../../../shared/ui/InlineError";
import { InboxCollectionStatus } from "./InboxCollectionStatus";
import { InboxListSkeleton } from "./InboxLoadingSkeletons";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { Alert } from "../../../shared/ui/Alert";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { RemoteActivityNotices } from "../../sessions/public/RemoteActivityNotices";
import {
  defaultGithubHiddenProjects,
  githubLocalRepositoryOptions,
  isGithubProjectSelected,
} from "../model/inboxRepositoryFilters";
import { ContinuousList } from "../../../shared/ui/ContinuousList";
import { CountBadge } from "../../../shared/ui/CountBadge";
import { FilterTrigger } from "../../../shared/ui/FilterTrigger";
import { Button } from "../../../shared/ui/Button";
import "./InboxView.css";
import { ButtonGroup } from "../../../shared/ui/ButtonGroup";
import { DropdownMenu } from "../../../shared/ui/DropdownMenu";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { FailureState } from "../../../shared/ui/FailureState";
import { PaneHeader } from "../../../shared/ui/PaneHeader";
import { InboxGithubListControls, type InboxListLayout } from "./InboxGithubListControls";
import { Sash } from "../../../shared/ui/Sash";
import { useQueryVisible } from "../../../shared/hooks/useQueryVisible";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { SearchInput, SearchInputGroup } from "../../../shared/ui/SearchInput";
import { ToolNavigation, ToolNavigationContext } from "../../../app/shell/ToolNavigation";
import { filterCodeHostScopes, useCodeHostScopes } from "../model/codeHostScopes";
import { subscribeInboxItemRequests, takeInboxItemRequest } from "../model/inboxItemRequest";
import { t, useLocale } from "../../../shared/i18n";
import { useInboxCollection } from "../hooks/useInboxCollection";
import { useProviderConnections } from "../hooks/useProviderConnections";
import { useInboxProviderScopes } from "../hooks/useInboxProviderScopes";
import { useInboxSourceSelection } from "../hooks/useInboxSourceSelection";
import { useLinkedTarget, useLinkedTargetItem } from "../hooks/useLinkedTarget";
import { visibleInboxItems } from "../model/inboxVisibleItems";
import { shouldHandleGlobalEscape } from "../../../shared/ui/overlay";
import {
  ChevronsUpDown,
  ChevronLeft,
  CheckCheck,
  Inbox,
  ListBullet,
  ListFilter,
  SquareKanban,
  RefreshCw,
  Search,
} from "../../../shared/ui/icons";
import {
  useCallback,
  useContext,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { InboxFiltersMenu } from "./InboxFiltersMenu";
import { InboxConnectMenu } from "./InboxConnectMenu";
import { JiraBoardView } from "./JiraBoardView";
import type { JiraBoardIssue } from "../model/jiraBoard";
import { WORKSPACE_REFRESH_EVENT } from "../../../app/shell/WorkspaceControls";
import { OverlayNav } from "../../../app/shell/TitleBar";
import { WindowControls } from "../../../app/shell/WindowControls";
import { useDragResize } from "../../../shared/hooks/useDragResize";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { useTabGroupLogos } from "../../projects/public/useTabGroupLogos";
import { releaseGithubReadBlock } from "../model/githubReadGate";
import {
  inboxItemKey,
  inboxProjectsForRail,
  type InboxItem,
  type InboxQuery,
} from "../model/githubTasks";
import {
  connectableInboxSources,
  DEFAULT_GITHUB_STATUS_FILTER,
  effectiveInboxStatus,
  hasActiveInboxFilters,
  jiraActiveFilterCount,
  loadInboxConnections,
  linearProjectOptions,
  inboxFetchState,
  loadInboxFilters,
  pruneInboxFilters,
  sameInboxStatusFilter,
  saveInboxFilters,
  saveInboxConnections,
  DEFAULT_INBOX_FILTERS,
  visibleInboxSources,
  INBOX_SOURCE_LABELS,
  isTrackerSource,
  type ConnectableInboxSource,
  type InboxFilters,
  type InboxSource,
} from "../model/inboxFilters";
import { pathKey, projectKey } from "../../../shared/lib/paths";
import { useRetainedState } from "../../../shared/hooks/useRetainedState";
import { IS_MAC } from "../../../platform/tauri/platform";
import { type RecentProject } from "../../projects/model/recents";
import { type LinkedWorkItem } from "../../sessions/model/session";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import {
  linkedWorkItemInboxKey,
  relatedSessionsForInboxItem,
} from "../../sessions/model/sessionWorkItem";
import {
  inboxHasUnseenItems,
  inboxSeenStatus,
  markInboxItemSeen,
  markInboxItemsSeen,
  retryInboxSeenStorage,
  useInboxSeenTick,
} from "../model/inboxSeen";
import { saveHiddenLinearTeamIds } from "../model/linear";
import { saveHiddenJiraProjectIds } from "../model/jira";
import { InboxDiscussionPanel, type InboxSessionPortal } from "./InboxDiscussionPanel";
import { inboxAskKey } from "../model/inboxAsk";
import { InboxDetailBody } from "./InboxDetailBody";
import { InboxSourceRow } from "./InboxSourceRow";
import {
  enabledMessagingProviders,
  isMessagingProviderEnabled,
  MessagesPanel,
  messagingSources,
  messagingSourceLabel,
  type MessageInboxScope,
  openMessagingSettings,
  useMessagingAccounts,
  type MessagingProvider,
} from "../../messaging";
import {
  isInboxProviderEnabled,
  useExperimentalFeatures,
} from "../../settings/public/experimentalFeatures";
import { inboxProjectOptions, CiRepairProps } from "./InboxPresentation";
import { InboxCard } from "./InboxCard";
export { LinkedWorkItemPanel } from "./LinkedWorkItemPanel";
export { InboxDetail, inboxShowsFullFileDiff } from "./InboxDetail";
export { inboxStatusMark } from "./InboxPresentation";

const MIN_WIDTH = 240;

const MAX_WIDTH = 420;

const DEFAULT_WIDTH = 320;

let rememberedWidth = DEFAULT_WIDTH;

type Props = {
  pullRequestsOnly?: boolean;
  onOpenProject?: () => void | Promise<unknown>;
  onAsk: (item: InboxItem) => Promise<string>;
  onAskRestart: (item: InboxItem) => Promise<string>;
  onAskMount: (portal: InboxSessionPortal | null) => void;
  cwd: string;
  recents: RecentProject[];
  besideRail?: boolean;
  compactRail?: boolean;
  onClose?: () => void;
  onToggleSidebar?: () => void;
  onStart?: (item: InboxItem, body?: string) => void | Promise<void>;
  repairSessions?: CiRepairProps["repairSessions"];
  onRepairChecks?: CiRepairProps["onRepairChecks"];
  sessions?: readonly SessionSummary[];
  onOpenSession?: (sessionId: string) => void | Promise<void>;
  /** Session-card destination to reveal after the Inbox list loads. */
  target?: LinkedWorkItem | null;
  /** Opens Settings on the card where the given source is connected. */
  onOpenIntegrations: (source: ConnectableInboxSource) => void;
};

export function InboxView({
  pullRequestsOnly = false,
  onOpenProject,
  onAsk,
  onAskRestart,
  onAskMount,
  cwd,
  recents,
  besideRail = false,
  compactRail = false,
  onClose,
  onToggleSidebar,
  onStart,
  repairSessions,
  onRepairChecks,
  sessions = [],
  onOpenSession,
  target = null,
  onOpenIntegrations,
}: Props) {
  useLocale();
  useExperimentalFeatures();
  const enabledMessaging = enabledMessagingProviders();
  // Inside the workspace the tool switcher takes the title place.
  const toolNavigation = useContext(ToolNavigationContext)?.active != null;
  const [discussionOpen, setDiscussionOpen] = useState(false);
  const viewStateKey = `inbox:${pullRequestsOnly ? "pull-requests" : "all"}:${projectKey(cwd)}`;
  const listLock = useLockOverscroll<HTMLDivElement>();
  const listScrollRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const logos = useTabGroupLogos();

  const [retainedSearch, setRetainedSearch] = useRetainedState(`${viewStateKey}:search`, "");
  const queryVisible = useQueryVisible();
  const [refreshAction, setRefreshAction] = useState<"toolbar" | "retry" | null>(null);
  const refreshActionRef = useRef<"toolbar" | "retry" | null>(null);
  const [readStatusError, setReadStatusError] = useState<"save" | "partial" | null>(null);
  const [failedReadItem, setFailedReadItem] = useState<InboxItem | null>(null);
  const seenSaveGeneration = useRef(0);
  const [refresh, setRefresh] = useState(0);
  const requestRefresh = (action: "toolbar" | "retry", retryFailedOnly = false) => {
    if (refreshActionRef.current) return;
    // Both actions are explicit: a pause GitHub did not time may be probed again. A reset time
    // GitHub stated still holds, so the read fails at once with that time and spends no request.
    if (source === "github") releaseGithubReadBlock();
    refreshActionRef.current = action;
    collection.setRetryFailedOnly(retryFailedOnly);
    setRefreshAction(action);
    setRefresh((value) => value + 1);
  };
  const [detailOpen, setDetailOpen] = useState(false);
  const [githubListKind, setGithubListKind] = useRetainedState<"issue" | "pr">(
    `${viewStateKey}:github-kind`,
    () => {
      const { hiddenKinds } = loadInboxFilters();
      return hiddenKinds.includes("issue") && !hiddenKinds.includes("pr") ? "pr" : "issue";
    },
  );
  const [listLayout, setListLayout] = useRetainedState<InboxListLayout>(
    `inbox:${projectKey(cwd)}:github-list-layout`,
    "compact",
  );
  const [splitView, setSplitView] = useRetainedState(
    `inbox:${projectKey(cwd)}:github-split-view`,
    true,
  );
  const [jiraView, setJiraView] = useRetainedState<"list" | "board">(
    `${viewStateKey}:jira-view`,
    "list",
  );
  const [boardIssue, setBoardIssue] = useState<JiraBoardIssue | null>(null);
  const [boardFilterItems, setBoardFilterItems] = useState<JiraBoardIssue[]>([]);
  const boardIssueOrigin = useRef<HTMLElement | null>(null);
  const closeBoardIssue = () => {
    setBoardIssue(null);
    requestAnimationFrame(() => {
      if (boardIssueOrigin.current?.isConnected) boardIssueOrigin.current.focus();
    });
  };
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- listens for the workspace refresh event while Inbox is mounted
  useEffect(() => {
    const reload = () => setRefresh((value) => value + 1);
    window.addEventListener(WORKSPACE_REFRESH_EVENT, reload);
    return () => window.removeEventListener(WORKSPACE_REFRESH_EVENT, reload);
  }, []);
  // Provider status reads (mount and provider-change events) are generation
  // guarded in useProviderConnections: opening Settings unmounts this view, so a
  // token set there lands on the way back in, and only the newest read writes
  // the last-known copy used to seed the next mount.
  const { connections } = useProviderConnections(loadInboxConnections, saveInboxConnections);
  const { source, selectSource, revealSource } = useInboxSourceSelection({
    pullRequestsOnly,
    connections,
  });
  const {
    linearScope,
    linearHiddenTeamIds,
    linearTeams,
    jiraScope,
    jiraHiddenProjectIds,
    jiraProjects,
    jiraAutomaticSync,
  } = useInboxProviderScopes({
    source,
    onScopeChange: () => setRefresh((value) => value + 1),
  });
  const messaging = useMessagingAccounts(!pullRequestsOnly && enabledMessaging.length > 0);
  const [messagingChosen, setMessagingChosen] = useRetainedState<MessagingProvider | null>(
    `${viewStateKey}:messaging`,
    null,
  );
  const linked = useLinkedTarget({
    target,
    onReveal: () => {
      setMessagingChosen(null);
      revealSource("github");
      setDetailOpen(true);
    },
  });
  const { targetSelectionKey } = linked;
  const githubKind =
    source === "github" && !pullRequestsOnly
      ? linked.pinnedKey && target
        ? target.kind
        : githubListKind
      : null;
  const searchInput = linked.searchPinned ? "" : retainedSearch;
  const deferredSearch = useDeferredValue(searchInput);
  const [sourceKey, setSourceKey] = useRetainedState<string | null>(
    `${viewStateKey}:${source}:selected`,
    null,
  );
  const [githubPrKey, setGithubPrKey] = useRetainedState<string | null>(
    `${viewStateKey}:github:pr:selected`,
    null,
  );
  const [githubIssueKey, setGithubIssueKey] = useRetainedState<string | null>(
    `${viewStateKey}:github:issue:selected`,
    null,
  );
  const [retainedKey, setSelectedKey] =
    githubKind === "pr"
      ? [githubPrKey, setGithubPrKey]
      : githubKind === "issue"
        ? [githubIssueKey, setGithubIssueKey]
        : [sourceKey, setSourceKey];
  // The selection stays the user's own choice; a linked target only pins it.
  const selectedKey = linked.pinnedKey ?? retainedKey;
  /** Hands the pinned target over to the user's retained selection and search. */
  const releaseTarget = () => {
    if (!linked.pinnedKey) return;
    setSelectedKey(linked.pinnedKey);
    if (githubKind) setGithubListKind(githubKind);
    setRetainedSearch("");
    linked.releaseTarget();
  };
  const setSearchInput = (value: string) => {
    releaseTarget();
    setRetainedSearch(value);
  };
  const [filters, setFilters] = useState(() => {
    const saved = loadInboxFilters();
    return pullRequestsOnly
      ? { ...saved, hiddenKinds: saved.hiddenKinds.filter((kind) => kind !== "pr") }
      : saved;
  });
  const sortButtonRef = useRef<HTMLButtonElement>(null);
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [prSort, setPrSort] = useRetainedState(`${viewStateKey}:pr-sort`, "updated");
  const codeScopes = useCodeHostScopes(source, refresh);
  const [connectMenuOpen, setConnectMenuOpen] = useState(false);
  const connectButtonRef = useRef<HTMLButtonElement | null>(null);
  const [filterMenu, setFilterMenu] = useState<HTMLButtonElement | null>(null);
  const filterButtonRef = useRef<HTMLButtonElement | null>(null);

  const projects = useMemo(() => inboxProjectsForRail(recents, cwd), [cwd, recents]);
  const projectOptions = useMemo(() => inboxProjectOptions(projects, logos), [logos, projects]);
  const isGithubSource = source === "github";
  const prunedFilters = useMemo(
    () =>
      pruneInboxFilters(
        isGithubSource ? { ...filters, hiddenKinds: [] } : filters,
        projects.map((project) => project.path),
      ),
    [filters, projects, isGithubSource],
  );
  // Before the user picks GitHub repositories explicitly, select 1 local repository by default.
  const githubRepoChoices = githubLocalRepositoryOptions(projects);
  const projectKeys = useMemo(
    () => new Set(projects.map((project) => pathKey(project.path))),
    [projects],
  );
  const defaultGithubScope =
    isGithubSource &&
    !prunedFilters.githubProjectsCustomized &&
    !prunedFilters.hiddenProjects.some(
      (path) => path.startsWith("github:") || projectKeys.has(pathKey(path)),
    );
  const defaultGithubHidden = defaultGithubScope
    ? defaultGithubHiddenProjects(projects, githubRepoChoices)
    : [];
  const activeFilters = useMemo(
    () =>
      defaultGithubScope && defaultGithubHidden.length > 0
        ? {
            ...prunedFilters,
            hiddenProjects: [...prunedFilters.hiddenProjects, ...defaultGithubHidden],
          }
        : prunedFilters,
    [prunedFilters, defaultGithubScope, defaultGithubHidden],
  );
  const collectionProjects = useMemo(
    () =>
      isGithubSource
        ? projects.filter((project) =>
            isGithubProjectSelected(project.path, activeFilters.hiddenProjects),
          )
        : projects,
    [isGithubSource, projects, activeFilters.hiddenProjects],
  );
  const listScope = `${viewStateKey}:${JSON.stringify([source, githubKind, activeFilters, jiraScope, linearScope])}`;
  const filtersForBadge = defaultGithubScope
    ? { ...activeFilters, hiddenProjects: [] }
    : activeFilters;
  const filtersActive =
    codeScopes.hidden.length > 0 ||
    hasActiveInboxFilters(filtersForBadge, source, linearHiddenTeamIds, jiraHiddenProjectIds);
  // One count per narrowed dimension (assignment, scope, kind, time, status); the same
  // dimensions the filter menu's own "Clear filters" resets.
  const effectiveStatus = effectiveInboxStatus(activeFilters, source);
  const statusFiltered = isTrackerSource(source)
    ? effectiveStatus.open || effectiveStatus.closed
    : isGithubSource
      ? !sameInboxStatusFilter(effectiveStatus, DEFAULT_GITHUB_STATUS_FILTER)
      : Object.values(effectiveStatus).some(Boolean);
  const filterCount =
    (source === "jira" ? jiraActiveFilterCount(activeFilters) : 0) +
    (activeFilters.assignedToMe ? 1 : 0) +
    (source === "linear" && linearHiddenTeamIds.length > 0 ? 1 : 0) +
    (source === "jira" && jiraHiddenProjectIds.length > 0 ? 1 : 0) +
    ((source === "linear"
      ? activeFilters.hiddenLinearProjects.length
      : source === "jira"
        ? 0
        : defaultGithubScope
          ? 0
          : activeFilters.hiddenProjects.filter(
              (path) => source === "github" || !path.startsWith("github:"),
            ).length) > 0
      ? 1
      : 0) +
    (codeScopes.hidden.length > 0 ? 1 : 0) +
    (!isTrackerSource(source) && activeFilters.hiddenKinds.length > 0 ? 1 : 0) +
    (activeFilters.time !== "all" ? 1 : 0) +
    (statusFiltered ? 1 : 0);
  const resetFilters = () => {
    onFiltersChange(DEFAULT_INBOX_FILTERS);
    if (source === "linear" && linearHiddenTeamIds.length > 0) saveHiddenLinearTeamIds([]);
    if (source === "jira" && jiraHiddenProjectIds.length > 0) saveHiddenJiraProjectIds([]);
    if (codeScopes.hidden.length > 0) codeScopes.save([]);
  };
  // Search, filters and mark-as-read only mean something once there is something to narrow or mark.
  const [quick, setQuick] = useRetainedState<InboxTriage>(viewStateKey + ":github:quick", "all");
  const narrowed =
    (isGithubSource && quick !== "all") || filtersActive || searchInput.trim().length > 0;
  const needsLocalProject =
    source === "github" ||
    ((source === "gitlab" || source === "azuredevops") && !activeFilters.assignedToMe);
  const resetNarrowing = () => {
    if (isGithubSource) setQuick("all");
    resetFilters();
    setSearchInput("");
  };
  const fetchState = inboxFetchState(activeFilters, source);
  const fetchQuery = useMemo<InboxQuery>(
    () => ({
      assignedToMe: activeFilters.assignedToMe,
      jiraAssignees: source === "jira" ? activeFilters.jiraAssignees : undefined,
      jiraUnassigned: source === "jira" ? activeFilters.jiraUnassigned : undefined,
      jiraStatuses: source === "jira" ? activeFilters.jiraStatuses : undefined,
      state: fetchState,
      search: "",
      githubKinds: source !== "github" ? [] : pullRequestsOnly ? ["pr"] : undefined,
      linearHiddenTeamIds: linearScope ?? undefined,
      jiraHiddenProjectIds: jiraScope ?? undefined,
      jiraEnabled: source === "jira" && jiraView === "list",
    }),
    [
      activeFilters.assignedToMe,
      activeFilters.jiraAssignees,
      activeFilters.jiraUnassigned,
      activeFilters.jiraStatuses,
      pullRequestsOnly,
      source,
      jiraView,
      fetchState,
      linearScope,
      jiraScope,
    ],
  );

  const resize = useDragResize({
    min: MIN_WIDTH,
    max: () => Math.min(MAX_WIDTH, Math.round(window.innerWidth * 0.5)),
    defaultWidth: DEFAULT_WIDTH,
    initial: rememberedWidth,
    onCommit: (width) => {
      rememberedWidth = width;
    },
  });

  const visibleSources = visibleInboxSources(connections).filter(
    (source) => !pullRequestsOnly || !isTrackerSource(source),
  );
  const connectableSources = connectableInboxSources(connections);
  const sourceAvailable = visibleSources.includes(source);
  const noSourcesConnected = visibleSources.length === 0;
  const messagingTabs = messagingSources(messaging.accounts).filter((provider) =>
    isMessagingProviderEnabled(provider),
  );
  const messagingSource =
    messagingTabs.find((provider) => provider === messagingChosen) ??
    (noSourcesConnected ? (messagingTabs[0] ?? null) : null);
  const connectableMessaging =
    !pullRequestsOnly && messaging.loaded
      ? enabledMessaging.filter((provider) => !messagingTabs.includes(provider))
      : [];
  const connectable = connectableSources.length > 0 || connectableMessaging.length > 0;
  const boardDetailOpen =
    boardIssue !== null && !messagingSource && source === "jira" && jiraView === "board";

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- attaches the window Escape handler for the currently open Inbox surfaces
  useEffect(() => {
    // Jira drag cancellation and controls that consume Escape run first. An
    // unhandled Escape in an editable field still belongs to that field.
    const onKey = (event: KeyboardEvent) => {
      if (!shouldHandleGlobalEscape(event)) return;
      if (
        event.target instanceof Element &&
        event.target.closest(
          "input, textarea, select, [contenteditable]:not([contenteditable=false])",
        )
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      if (filterMenu) {
        setFilterMenu(null);
        return;
      }
      if (connectMenuOpen) {
        setConnectMenuOpen(false);
        return;
      }
      if (boardDetailOpen) {
        closeBoardIssue();
        return;
      }
      onCloseRef.current?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [boardDetailOpen, connectMenuOpen, filterMenu]);

  const collection = useInboxCollection({
    projects: collectionProjects,
    fetchQuery,
    enabled: queryVisible,
    automaticRefresh: !(source === "jira" && !jiraAutomaticSync),
    refresh,
    onRefreshSettled: () => {
      refreshActionRef.current = null;
      setRefreshAction(null);
    },
  });
  const { items, providerErrors } = collection;
  const loading = collection.loading || collection.pendingProviders.includes(source);
  const showCollectionTools = sourceAvailable;
  const linearProjects = linearProjectOptions(items);

  const { targetItem, patchTargetItem } = useLinkedTargetItem({ target, cwd, items });

  const sessionCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const session of sessions)
      if (session.linkedWorkItem) {
        const key = linkedWorkItemInboxKey(session.linkedWorkItem);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    return counts;
  }, [sessions]);
  const openRequestedItem = useStableCallback(() => {
    if (pullRequestsOnly) return;
    const item = takeInboxItemRequest();
    if (!item || !isInboxProviderEnabled(item.provider)) return;
    setMessagingChosen(null);
    selectSource(item.provider);
    setSearchInput(item.identifier || String(item.number));
    if (item.provider === "github" && (item.kind === "issue" || item.kind === "pr")) {
      setGithubListKind(item.kind);
      (item.kind === "pr" ? setGithubPrKey : setGithubIssueKey)(inboxItemKey(item));
    } else {
      setSelectedKey(inboxItemKey(item));
    }
    setDetailOpen(true);
  });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- store listener for chat work-item chips; a request sent before mount waits in the store.
  useEffect(() => {
    openRequestedItem();
    return subscribeInboxItemRequests(openRequestedItem);
  }, [openRequestedItem]);
  const selectItem = useStableCallback((item: InboxItem) => {
    const key = inboxItemKey(item);
    const generation = ++seenSaveGeneration.current;
    releaseTarget();
    setSelectedKey(key);
    setDetailOpen(true);
    const applyResult = (saved: boolean) => {
      if (seenSaveGeneration.current !== generation) return;
      setFailedReadItem(saved ? null : item);
      setReadStatusError(saved ? null : "save");
    };
    const result = markInboxItemSeen({ key, updatedAt: item.updatedAt });
    if (typeof result === "boolean") applyResult(result);
    else void result.then(applyResult).catch(() => applyResult(false));
  });
  const {
    provider: codeScopesProvider,
    scopes: codeScopesLoaded,
    hidden: codeScopesHidden,
  } = codeScopes;
  const filterNow = useMinuteNow(activeFilters.time !== "all");
  const listedItems = visibleInboxItems({
    items,
    pullRequestsOnly,
    githubKind,
    prSort,
    filters: activeFilters,
    search: deferredSearch,
    source,
    sourceAvailable,
    codeScopes: {
      provider: codeScopesProvider,
      scopes: codeScopesLoaded,
      hidden: codeScopesHidden,
    },
    target: linked.pinnedKey ? target : null,
    targetItem,
    now: filterNow,
  });

  useInboxSeenTick();
  const privacy = useGroupLock();
  const authorized = (item: InboxItem) =>
    privacy.storageAvailable !== false &&
    (!item.projectPath || !isProjectLockedIn(privacy.lock, item.projectPath));
  const scopedItems = visibleInboxItems({
    items: messagingSource ? [] : items.filter(authorized),
    pullRequestsOnly,
    githubKind: null,
    prSort,
    filters: activeFilters,
    search: searchInput,
    source,
    sourceAvailable,
    codeScopes: {
      provider: codeScopesProvider,
      scopes: codeScopesLoaded,
      hidden: codeScopesHidden,
    },
    target: null,
    targetItem: null,
    now: filterNow,
  });
  const { groups, unreadReady } = useInboxTriage(
    isGithubSource && !messagingSource ? listedItems.filter(authorized) : [],
  );
  const visibleItems = isGithubSource && !linked.pinnedKey ? groups[quick] : listedItems;
  const seenStorageStatus = inboxSeenStatus();
  const sourceEntries = sourceAvailable
    ? items
        .filter((item) => item.provider === source)
        .map((item) => ({ key: inboxItemKey(item), updatedAt: item.updatedAt }))
    : [];
  const sourceHasUnseen = inboxHasUnseenItems(sourceEntries);

  const sourceError = providerErrors[source] ?? null;
  // Full pages mean older items may not be loaded; the list reads have no total.
  const sourceLimited = collection.limited?.includes(source) ?? false;

  // Local filters cannot retarget an open public-comment composer. Resolve the
  // selected identity from allowed loaded data before considering a default.
  const allowedItems = sourceAvailable
    ? filterCodeHostScopes(
        items.filter(
          (item) => item.provider === source && (!githubKind || item.kind === githubKind),
        ),
        codeScopes.provider,
        codeScopes.scopes,
        codeScopes.hidden,
      )
    : [];
  const selectedByKey =
    allowedItems.find((item) => inboxItemKey(item) === selectedKey) ??
    visibleItems.find((item) => inboxItemKey(item) === selectedKey);
  const waitingForTarget = !!targetSelectionKey && selectedKey === targetSelectionKey;
  const selected =
    selectedByKey ?? (waitingForTarget || selectedKey ? null : visibleItems[0]) ?? null;
  const { updateItem } = collection;
  const updateInboxItem = useCallback(
    (next: InboxItem) => {
      updateItem(next);
      patchTargetItem(next);
    },
    [updateItem, patchTargetItem],
  );
  const setListScrollRef = useCallback(
    (element: HTMLDivElement | null) => {
      listLock(element);
      listScrollRef.current = element;
    },
    [listLock],
  );

  const onFiltersChange = (next: InboxFilters) => {
    const cleaned =
      defaultGithubScope && !next.githubProjectsCustomized
        ? { ...next, hiddenProjects: prunedFilters.hiddenProjects }
        : next;
    const pruned = pruneInboxFilters(
      source === "github" ? { ...cleaned, hiddenKinds: filters.hiddenKinds } : cleaned,
      projects.map((project) => project.path),
    );
    setFilters(pruned);
    if (!pullRequestsOnly) saveInboxFilters(pruned);
  };

  const onSourceChange = (next: InboxSource) => {
    setFilterMenu(null);
    setDetailOpen(false);
    releaseTarget();
    if (!githubKind) setSelectedKey(null);
    setBoardIssue(null);
    setMessagingChosen(null);
    selectSource(next);
  };

  const filterName = t("Filter inbox");
  const filterLabel = filtersActive ? t("Filter inbox (filters active)") : filterName;
  const toggleFilterMenu = (event: ReactMouseEvent<HTMLButtonElement>) =>
    setFilterMenu(filterMenu ? null : event.currentTarget);
  const filterTrigger =
    source === "jira" ? (
      <FilterTrigger
        label={filterLabel}
        activeCount={filterCount}
        onReset={resetFilters}
        aria-expanded={!!filterMenu}
        aria-haspopup="dialog"
        className="shrink-0"
        onClick={toggleFilterMenu}
      />
    ) : (
      <Button
        ref={filterButtonRef}
        className="shrink-0"
        data-filter-trigger=""
        data-filter-active={filtersActive ? "" : undefined}
        iconOnly
        variant="ghost"
        label={filterCount > 0 ? `${filterName} (${filterCount})` : filterLabel}
        selected={filtersActive}
        aria-expanded={!!filterMenu}
        aria-haspopup="dialog"
        onClick={toggleFilterMenu}
        badge={filterCount > 0 ? <CountBadge count={filterCount} tone="accent" /> : undefined}
      >
        <ListFilter className="icon-sm" strokeWidth={1.5} />
      </Button>
    );

  const sources: JumpEntry[] = [
    ...visibleSources.map((option) => ({
      id: option,
      label: INBOX_SOURCE_LABELS[option],
      open: () => onSourceChange(option),
    })),
    ...messagingTabs.map((option) => ({
      id: option,
      label: messagingSourceLabel(option),
      open: () => setMessagingChosen(option),
    })),
  ];
  const sourceRow = (count?: number) => (
    <InboxSourceRow
      count={count}
      sources={visibleSources}
      source={source}
      messagingSources={messagingTabs}
      messagingSource={messagingSource}
      onSelect={onSourceChange}
      onSelectMessaging={setMessagingChosen}
      connectable={connectable}
      connectOpen={connectMenuOpen}
      connectButtonRef={connectButtonRef}
      onToggleConnect={() => setConnectMenuOpen((open) => !open)}
    />
  );

  function changeKind(kind: "issue" | "pr") {
    releaseTarget();
    setGithubListKind(kind);
    setDetailOpen(false);
    setDiscussionOpen(false);
    setQuick("all");
  }
  function changeQuick(value: InboxTriage) {
    releaseTarget();
    setQuick(value);
    setDetailOpen(false);
  }
  const listReady =
    sourceAvailable &&
    !loading &&
    !providerErrors[source] &&
    !messagingSource &&
    !(source === "jira" && jiraView === "board");
  const metrics: InboxMetric[] = !listReady
    ? []
    : isGithubSource
      ? [
          ...(githubKind
            ? [
                {
                  id: "issues",
                  label: t("Issues"),
                  count: scopedItems.filter((item) => item.kind === "issue").length,
                  open: () => changeKind("issue"),
                },
              ]
            : []),
          {
            id: "pulls",
            label: t("Pull requests"),
            count: scopedItems.filter((item) => item.kind === "pr").length,
            open: () => (githubKind ? changeKind("pr") : changeQuick("all")),
          },
          ...(unreadReady
            ? [
                {
                  id: "unread",
                  label: t("Unread"),
                  count: groups.unread.length,
                  open: () => changeQuick("unread"),
                },
              ]
            : []),
        ]
      : [
          {
            id: "items",
            label: t("Loaded items"),
            count: scopedItems.length,
            open: () => setDetailOpen(false),
          },
        ];
  const visibleSet = new Set(visibleItems);
  const listRecords =
    listReady && searchInput === deferredSearch
      ? scopedItems
          .filter((item) => (!githubKind || item.kind === githubKind) && visibleSet.has(item))
          .map((item) => ({
            id: inboxItemKey(item),
            label: [item.repo, item.identifier || "#" + item.number, item.title].join(" · "),
            open: () => selectItem(item),
          }))
      : [];
  const listActions: JumpEntry[] = !sourceAvailable
    ? []
    : source === "jira"
      ? [{ id: "board", label: t("Board"), open: () => setJiraView("board") }]
      : [
          {
            id: "filter",
            label: filterName,
            open: () => {
              setDetailOpen(false);
              setFilterMenu(filterButtonRef.current);
            },
          },
          ...(isGithubSource
            ? [
                { id: "assigned", label: t("Assigned"), open: () => changeQuick("assigned") },
                { id: "open", label: t("Open"), open: () => changeQuick("open") },
                { id: "all", label: t("All"), open: () => changeQuick("all") },
              ]
            : []),
        ];
  const renderMessages = ({ count, unread, showAll, showUnread, records }: MessageInboxScope) => (
    <InboxOverview
      sources={sources}
      records={records}
      metrics={[
        ...(count === undefined
          ? []
          : [{ id: "conversations", label: t("Conversations"), count, open: showAll }]),
        ...(unread === undefined
          ? []
          : [{ id: "unread", label: t("Unread"), count: unread, open: showUnread }]),
      ]}
    />
  );
  const openBoardIssue = (issue: JiraBoardIssue) => {
    boardIssueOrigin.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setBoardIssue(issue);
  };
  const toolbarActions = (
    <ButtonGroup
      aria-label={source === "jira" ? t("Jira view") : t("Inbox")}
      className="ms-auto shrink-0"
      onKeyDown={(event) => {
        if (source !== "jira" || !(event.target as HTMLElement).matches("button[data-value]"))
          return;
        const next =
          event.key === "Home"
            ? "list"
            : event.key === "End"
              ? "board"
              : ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)
                ? jiraView === "list"
                  ? "board"
                  : "list"
                : null;
        if (!next) return;
        event.preventDefault();
        event.stopPropagation();
        setJiraView(next);
        event.currentTarget
          .querySelector<HTMLButtonElement>(`button[data-value="${next}"]`)
          ?.focus();
      }}
    >
      {source === "jira" ? (
        <>
          <Button
            iconOnly
            label={t("List")}
            variant="ghost"
            pressed={jiraView === "list"}
            data-value="list"
            tabIndex={jiraView === "list" ? 0 : -1}
            onClick={() => setJiraView("list")}
          >
            <ListBullet className="icon-sm" strokeWidth={1.5} />
          </Button>
          <Button
            iconOnly
            label={t("Board")}
            variant="ghost"
            pressed={jiraView === "board"}
            data-value="board"
            tabIndex={jiraView === "board" ? 0 : -1}
            onClick={() => setJiraView("board")}
          >
            <SquareKanban className="icon-sm" strokeWidth={1.5} aria-hidden="true" />
          </Button>
        </>
      ) : null}
      {showCollectionTools || source === "jira" ? (
        <Button
          iconOnly
          label={t("Mark loaded {p0} items as read", { p0: INBOX_SOURCE_LABELS[source] })}
          variant="ghost"
          type="button"
          disabled={!sourceHasUnseen}
          disabledReason={t("Everything here is already read.")}
          onClick={() => {
            setFailedReadItem(null);
            const generation = ++seenSaveGeneration.current;
            const applyResult = (saved: boolean) => {
              if (seenSaveGeneration.current === generation)
                setReadStatusError(saved ? null : "partial");
            };
            const result = markInboxItemsSeen(sourceEntries);
            if (typeof result === "boolean") applyResult(result);
            else void result.then(applyResult).catch(() => applyResult(false));
          }}
          className="shrink-0"
        >
          <CheckCheck className="icon-sm" strokeWidth={1.5} />
        </Button>
      ) : null}
      {source === "jira" && jiraView === "board" ? null : (
        <Button
          iconOnly
          label={t("Refresh")}
          variant="ghost"
          type="button"
          loading={refreshAction === "toolbar"}
          disabled={refreshAction === "retry"}
          disabledReason={t("Retrying…")}
          onClick={() => requestRefresh("toolbar")}
          className="shrink-0"
        >
          <RefreshCw className="icon-sm" strokeWidth={1.5} />
        </Button>
      )}
    </ButtonGroup>
  );

  const list = (
    <div
      ref={resize.setPaneRef}
      {...surfaceAttributes(
        { variant: "card", frame: "card", radius: "card" },
        "inbox-list-panel relative flex h-full min-h-0 shrink-0 flex-col py-2",
      )}
    >
      {sourceRow(listReady ? scopedItems.length : undefined)}
      {sourceAvailable && source === "github" ? (
        <InboxGithubListControls
          kind={githubKind}
          layout={listLayout}
          onLayoutChange={setListLayout}
          splitView={splitView}
          onSplitViewChange={(value) => {
            setSplitView(value);
            setDetailOpen(false);
          }}
          onKindChange={changeKind}
        />
      ) : null}
      {sourceAvailable && isGithubSource ? (
        <InboxTriageTabs
          unreadReady={unreadReady}
          groups={groups}
          value={quick}
          onChange={changeQuick}
        />
      ) : null}
      {noSourcesConnected ? null : (
        <div className="inbox-collection-toolbar flex shrink-0 flex-wrap items-center gap-2 px-2 py-1.5">
          {showCollectionTools ? (
            <div className="inbox-collection-search flex min-w-0 flex-1 items-center gap-1">
              <SearchInputGroup appearance="field" className="min-w-0 flex-1">
                <Search tone="secondary" className="pointer-events-none icon-xs shrink-0" />
                <SearchInput
                  focusOwner="group"
                  value={searchInput}
                  onChange={(event) => setSearchInput(event.target.value)}
                  placeholder={
                    githubKind === "pr" || pullRequestsOnly
                      ? t("Filter loaded items")
                      : t("Filter issues")
                  }
                  aria-label={t("Filter loaded items")}
                  spellCheck={false}
                  autoComplete="off"
                />
              </SearchInputGroup>
              {pullRequestsOnly || githubKind ? (
                <>
                  <Button
                    iconOnly
                    ref={sortButtonRef}
                    label={githubKind === "issue" ? t("Sort") : t("Sort pull requests")}
                    variant="ghost"
                    type="button"
                    aria-haspopup="menu"
                    aria-expanded={sortMenuOpen}
                    onClick={() => setSortMenuOpen((open) => !open)}
                  >
                    <ChevronsUpDown className="icon-sm" strokeWidth={1.5} />
                  </Button>
                  {sortMenuOpen ? (
                    <DropdownMenu
                      anchor={sortButtonRef}
                      label={githubKind === "issue" ? t("Sort") : t("Sort pull requests")}
                      returnFocusRef={sortButtonRef}
                      onClose={() => setSortMenuOpen(false)}
                      items={[
                        {
                          kind: "item",
                          id: "updated",
                          label: t("Recently updated"),
                          checked: prSort !== "title",
                          selectionRole: "radio",
                        },
                        {
                          kind: "item",
                          id: "title",
                          label: t("Title"),
                          checked: prSort === "title",
                          selectionRole: "radio",
                        },
                      ]}
                      onPick={(id) => {
                        setPrSort(id);
                        setSortMenuOpen(false);
                      }}
                    />
                  ) : null}
                </>
              ) : null}
              {filterTrigger}
            </div>
          ) : null}
          {toolbarActions}
        </div>
      )}
      {readStatusError ? (
        <Alert tone="danger">
          {readStatusError === "save"
            ? t("Could not save read status. Please try again.")
            : t("Some read status updates may have saved. Retry to complete.")}
          {failedReadItem ? (
            <Button
              data-inbox-read-retry
              variant="secondary"
              onClick={() => selectItem(failedReadItem)}
            >
              {t("Retry")}
            </Button>
          ) : null}
        </Alert>
      ) : null}
      {!readStatusError && seenStorageStatus.state === "error" ? (
        <InlineMessage
          tone="warning"
          action={{ label: t("Retry"), onClick: retryInboxSeenStorage }}
        >
          {t("Inbox read status is unavailable. Unread indicators may be incomplete.")}
        </InlineMessage>
      ) : null}
      {sourceError && visibleItems.length > 0 ? (
        <ErrorNotice
          title={t("Could not load.")}
          detail={sourceError}
          retry={{
            onRetry: () => requestRefresh("retry", source === "github"),
            pending: refreshAction === "retry",
            disabled: refreshAction === "toolbar",
          }}
        />
      ) : null}
      <div ref={setListScrollRef} className="min-h-0 flex-1 overflow-hidden flex flex-col">
        {noSourcesConnected ? (
          <EmptyState
            context="panel"
            illustration="connect-computer"
            title={t("No inbox source connected")}
            description={
              pullRequestsOnly
                ? t("Connect GitHub, GitLab or Azure DevOps to view pull requests.")
                : t("Add a connection to start using the Inbox.")
            }
            action={
              connectableSources.length > 0
                ? { label: t("Connect an inbox source"), onClick: () => setConnectMenuOpen(true) }
                : undefined
            }
          />
        ) : sourceError && visibleItems.length === 0 ? (
          <FailureState
            context="panel"
            illustration="load-failed"
            title={t("Could not load.")}
            error={sourceError}
            onRetry={() => requestRefresh("retry", source === "github")}
            retrying={refreshAction === "retry"}
          />
        ) : loading && visibleItems.length === 0 ? (
          <InboxListSkeleton
            label={t("Loading issues…")}
            comfortable={source === "github" && listLayout === "comfortable"}
          />
        ) : visibleItems.length === 0 &&
          !(source === "jira" && collection.jiraContinuation.hasMore) ? (
          !pullRequestsOnly &&
          !isTrackerSource(source) &&
          projects.length === 0 &&
          !(source !== "github" && activeFilters.assignedToMe) ? (
            <EmptyState
              kind="empty"
              context="panel"
              illustration="no-projects"
              title={t("No project open")}
              description={t("Open a project to fill the inbox")}
              action={
                onOpenProject
                  ? { label: t("Add project"), onClick: () => void onOpenProject() }
                  : undefined
              }
            />
          ) : pullRequestsOnly && needsLocalProject && projects.length === 0 ? (
            <EmptyState
              kind="empty"
              context="panel"
              illustration="no-projects"
              title={t("No project open")}
              description={t("Add a project to see its repository's pull requests.")}
              action={
                onOpenProject
                  ? { label: t("Add project"), onClick: () => void onOpenProject() }
                  : undefined
              }
            />
          ) : narrowed ? (
            <EmptyState
              kind="filtered"
              context="panel"
              illustration="search-empty"
              description={t("No loaded items match these filters.")}
              onReset={resetNarrowing}
              resetLabel={t("Clear filters")}
            />
          ) : (
            <EmptyState
              kind="empty"
              context="panel"
              illustration="success"
              title={t("All clear")}
              description={t("No items to show.")}
              action={
                isGithubSource && defaultGithubScope && defaultGithubHidden.length > 0
                  ? {
                      label: t("Filter inbox"),
                      onClick: () => {
                        if (filterButtonRef.current) setFilterMenu(filterButtonRef.current);
                      },
                    }
                  : undefined
              }
            />
          )
        ) : (
          <ContinuousList
            loadOnScroll={source === "jira"}
            hasMore={source === "jira" && collection.jiraContinuation.hasMore}
            loading={source === "jira" && collection.jiraContinuation.loading}
            error={source === "jira" ? collection.jiraContinuation.error : null}
            onLoadMore={collection.jiraContinuation.loadMore}
            onRetry={collection.jiraContinuation.loadMore}
            fill
            className="p-1.5 overscroll-none"
            label={
              githubKind === "issue"
                ? t("Issues")
                : githubKind === "pr"
                  ? t("Pull requests")
                  : t("Inbox")
            }
            items={visibleItems}
            stateKey={`inbox:${listScope}`}
            itemKey={inboxItemKey}
            requiredKey={selected ? inboxItemKey(selected) : null}
            estimateSize={source === "github" && listLayout === "comfortable" ? 76 : 48}
            renderItem={(item) => {
              const key = inboxItemKey(item);
              const relatedSessionCount = sessionCounts.get(key) ?? 0;
              return (
                <div role="listitem">
                  <InboxCard
                    item={item}
                    active={selected != null && key === inboxItemKey(selected)}
                    relatedSessionCount={relatedSessionCount}
                    onSelect={selectItem}
                    comfortable={source === "github" && listLayout === "comfortable"}
                  />
                </div>
              );
            }}
          />
        )}
      </div>
      {noSourcesConnected || visibleItems.length === 0 ? null : (
        <InboxCollectionStatus
          count={visibleItems.length}
          total={source === "jira" && !narrowed ? collection.jiraContinuation.total : undefined}
          limited={sourceLimited}
          partial={!!sourceError}
        />
      )}
      <Sash
        {...resize.sashProps}
        appearance="hidden"
        label={t("Resize inbox list")}
        className="inbox-list-sash absolute inset-y-0 end-0"
      />
    </div>
  );

  const filtersPortal = filterMenu ? (
    <InboxFiltersMenu
      items={source === "jira" && jiraView === "board" ? boardFilterItems : items}
      codeHostProjects={codeScopes.scopes?.projects}
      hiddenCodeHostProjects={codeScopes.hidden}
      codeHostError={codeScopes.error}
      codeHostIncomplete={codeScopes.scopes?.incomplete ?? null}
      onCodeHostProjectsChange={codeScopes.save}
      anchor={filterMenu}
      projects={source === "github" ? githubLocalRepositoryOptions(projects) : projectOptions}
      linearProjects={linearProjects}
      linearTeams={linearTeams}
      hiddenLinearTeamIds={linearHiddenTeamIds}
      jiraProjects={jiraProjects}
      hiddenJiraProjectIds={jiraHiddenProjectIds}
      source={source}
      filters={activeFilters}
      defaultGithubScope={defaultGithubScope}
      onClearQuickFilter={isGithubSource && quick !== "all" ? () => setQuick("all") : undefined}
      onChange={onFiltersChange}
      onLinearTeamsChange={saveHiddenLinearTeamIds}
      onJiraProjectsChange={saveHiddenJiraProjectIds}
      onClose={() => setFilterMenu(null)}
    />
  ) : null;

  const connectPortal =
    connectMenuOpen && connectable ? (
      <InboxConnectMenu
        anchor={connectButtonRef}
        sources={connectableSources}
        messagingSources={connectableMessaging}
        onConnect={onOpenIntegrations}
        onConnectMessaging={openMessagingSettings}
        onClose={() => setConnectMenuOpen(false)}
      />
    ) : null;

  return (
    <Text
      as="div"
      size="inherit"
      tone="neutral"
      role="region"
      aria-label={t("Inbox")}
      data-app-inbox
      className="bycoda-inbox flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <PaneHeader
        chromeInset={besideRail ? (compactRail ? "compact" : false) : true}
        dragRegion
        leading={
          besideRail ? null : <OverlayNav onBack={onClose} onToggleSidebar={onToggleSidebar} />
        }
        icon={toolNavigation ? undefined : <Inbox strokeWidth={1.5} />}
        title={toolNavigation ? undefined : pullRequestsOnly ? t("Pull Requests") : t("Inbox")}
        trailing={IS_MAC ? null : <WindowControls />}
        className={toolNavigation ? "items-stretch" : undefined}
      >
        {toolNavigation ? <ToolNavigation /> : null}
      </PaneHeader>
      <RemoteActivityNotices inbox />
      {!messagingSource && !(source === "jira" && jiraView === "board") ? (
        <InboxOverview
          sources={sources}
          metrics={metrics}
          records={listRecords}
          actions={listActions}
          jumpEnabled={!pullRequestsOnly}
        />
      ) : null}
      {messagingSource ? (
        <MessagesPanel
          accounts={messaging.accounts}
          provider={messagingSource}
          sourceRow={sourceRow}
          renderOverview={renderMessages}
        />
      ) : source === "jira" && jiraView === "board" ? (
        <JiraBoardView
          revision={refresh}
          filters={activeFilters}
          filterTrigger={filterTrigger}
          canSummarize={authorized}
          selectedIssueId={boardIssue?.id}
          onSelect={openBoardIssue}
          onScopeChanged={() => setBoardIssue(null)}
          onChanged={() => setRefresh((value) => value + 1)}
          onIssuesLoaded={(issues) => {
            setBoardFilterItems(issues);
            setBoardIssue((old) =>
              old ? (issues.find((issue) => issue.id === old.id) ?? old) : null,
            );
          }}
          renderWorkspace={(view, boardRecords, boardMetrics) => (
            <>
              <InboxOverview
                sources={sources}
                metrics={boardMetrics}
                actions={[{ id: "list", label: t("List"), open: () => setJiraView("list") }]}
                records={boardRecords.map((issue) => ({
                  id: issue.id,
                  label: issue.identifier + " · " + issue.title,
                  open: () => openBoardIssue(issue),
                }))}
              />
              <div
                {...surfaceAttributes(
                  { variant: "page" },
                  "inbox-board-band flex shrink-0 flex-wrap items-center",
                )}
              >
                <div className="min-w-0 max-w-sm flex-1 basis-72">
                  {sourceRow(boardRecords.length)}
                </div>
                {toolbarActions}
              </div>
              <div
                className="inbox-jira-layout flex min-h-0 min-w-0 flex-1"
                data-detail-open={!!boardIssue}
              >
                {view}
                {boardIssue ? (
                  <InboxBoardInspector label={boardIssue.identifier}>
                    <Button
                      variant="ghost"
                      type="button"
                      className="jira-board-detail-close"
                      autoFocus
                      onClick={closeBoardIssue}
                    >
                      <ChevronLeft className="icon-sm" aria-hidden="true" />
                      {t("Close issue details")}
                    </Button>
                    <InboxDetailBody
                      item={boardIssue}
                      cwd={cwd}
                      projects={projectOptions}
                      revision={refresh}
                      relatedSessions={relatedSessionsForInboxItem(boardIssue, sessions)}
                      onStart={onStart}
                      repairSessions={repairSessions}
                      onRepairChecks={onRepairChecks}
                      onOpenSession={onOpenSession}
                      onJiraStatusChange={(status) => {
                        setBoardIssue((current) =>
                          current?.id === boardIssue.id ? { ...current, ...status } : current,
                        );
                        setRefresh((value) => value + 1);
                      }}
                    />
                  </InboxBoardInspector>
                ) : null}
              </div>
            </>
          )}
        />
      ) : (
        <div
          className="inbox-list-detail flex min-h-0 min-w-0 flex-1 p-2 @min-[56rem]/inbox:p-4"
          data-detail-open={detailOpen}
          data-list-only={source === "github" && !splitView}
        >
          {list}
          <div className="inbox-detail-pane flex min-h-0 min-w-0 flex-1 flex-col">
            <div
              {...surfaceAttributes(
                { frame: "pane", edge: "bottom" },
                "inbox-detail-back shrink-0 px-2 py-1",
              )}
            >
              <Button variant="ghost" onClick={() => setDetailOpen(false)}>
                <ChevronLeft className="icon-sm" aria-hidden="true" />
                {t("Back")}
              </Button>
            </div>
            <div className="relative flex min-h-0 min-w-0 flex-1">
              <div className="min-h-0 min-w-0 flex-1">
                <InboxDetailBody
                  item={selected}
                  cwd={cwd}
                  projects={projectOptions}
                  revision={refresh}
                  relatedSessions={selected ? relatedSessionsForInboxItem(selected, sessions) : []}
                  onDiscuss={() => setDiscussionOpen(true)}
                  onStart={onStart}
                  repairSessions={repairSessions}
                  onRepairChecks={onRepairChecks}
                  onOpenSession={onOpenSession}
                  onItemChange={updateInboxItem}
                  onJiraStatusChange={
                    selected
                      ? (status) => {
                          updateInboxItem({
                            ...selected,
                            state: status.state,
                            stateType: status.stateType,
                          });
                          setRefresh((value) => value + 1);
                        }
                      : undefined
                  }
                />
              </div>
              {discussionOpen && selected ? (
                <InboxDiscussionPanel
                  onOpen={onAsk}
                  onRestart={onAskRestart}
                  onMount={onAskMount}
                  key={inboxAskKey(selected)}
                  item={selected}
                  onClose={() => setDiscussionOpen(false)}
                />
              ) : null}
            </div>
          </div>
        </div>
      )}
      {filtersPortal}
      {connectPortal}
    </Text>
  );
}
