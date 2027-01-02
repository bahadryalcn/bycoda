import { TaskQuickJump, useBoardJump } from "./TaskQuickJump";
import { errorText } from "../../../shared/lib/errors";
import { findRevealedTask } from "../model/taskReveal";
import { useQueryClient } from "@tanstack/react-query";
import { SPRINT_CATALOG_QUERY_KEY, type SprintCatalogSource } from "../model/useSprintCatalog";
import { openModelsSettings } from "../../settings/public/modelsSettingsLink";
import { Text } from "../../../shared/ui/Text";
import "./tasks.css";
import "./tasks-shell.css";
import { Alert } from "../../../shared/ui/Alert";
import { ScrollArea } from "../../../shared/ui/ScrollArea";
import { useTaskBoardQueries } from "../model/useTaskBoardQueries";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { projectDisplayNameFrom, useProjectLabels } from "../../projects/public/projectNames";
import {
  ToolNavigation,
  ToolNavigationContext,
  ToolPanel,
} from "../../../app/shell/ToolNavigation";
import { PaneHeader } from "../../../shared/ui/PaneHeader";
import { WorkspaceReview } from "../../workspaces/ui/WorkspaceReview";
import { workspaceRequest } from "../../workspaces/public/workspaceClient";
import { taskWorkspaceState } from "../../workspaces/public/taskWorkspaceState";
import type { ManagedWorkspace } from "../../workspaces/model/contracts";
import { isWorkspaceValid, useWorkspaceChecks } from "./TaskWorkspacePicker";
import { TaskBulkToolbar } from "./TaskBulkToolbar";
import { TaskList } from "./TaskList";
import { isLocalSyncMachine } from "../../connections/public/localSync";
import { useSprintBoard } from "../model/sprintClient";
import {
  canAssignEpicToSprint,
  hasEligibleOpenSprint,
  sprintProjectKey,
  sprintTaskKey,
  type HostSprint,
} from "../model/hostSprints";
import { initialTaskProjectScope, taskProjectIdentity } from "../model/taskBoardScope";
import { SprintEpicControl } from "./SprintEpicControl";
import { SprintManagement } from "./SprintManagement";
import { SprintPlanningControls } from "./SprintPlanningControls";
import {
  WorkflowsConnectionProvider,
  describeWorkMachineIssue,
  type WorkConnectionSubject,
  type WorkMachineIssueInput,
} from "../public/WorkConnectionNotice";
import type { WorkComposerDraft } from "../model/workComposerDraft";
import { bulkTaskKey } from "../model/taskBulkActions";
import {
  type BoardTask,
  newTaskDraft,
  readTaskNotes,
  recheckTaskReview,
  finishTaskWithFindings,
  recordTaskEvaluation,
  resolveTaskNote,
  retargetTask,
  startTask,
  type TaskDraft,
} from "../model/taskClient";
import { taskClientErrors } from "../model/taskClientErrors";
import type { TaskWorkspace } from "../model/taskWorkspace";
import { taskColumn, type TaskColumn, type TaskStatus } from "../model/hostTasks";
import { formatNumber, t, useLocale, useT } from "../../../shared/i18n";
import { InlineMessage } from "../../../shared/ui/InlineError";
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { DashboardSquare } from "../../../shared/ui/icons";
import { unreadReviewNotes } from "../model/taskReviewNotes";
import { OverlayNav } from "../../../app/shell/TitleBar";
import { WindowControls } from "../../../app/shell/WindowControls";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { backgroundMachineFor } from "../../automations/model/hostAutomationClient";
import { TaskSessionSheet } from "./TaskSessionSheet";
import { useLocalHostState } from "../../connections/public/localHostService";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import { presentRemoteError } from "../../connections/public/remoteFailure";
import { useLockSnapshot } from "../../group-lock/hooks/useGroupLock";
import { isProjectLockedIn } from "../../group-lock/public/lockState";
import { IS_MAC } from "../../../platform/tauri/platform";
import { looksLikeProject, type RecentProject } from "../../projects/public/recents";
import {
  defaultSessionChoice,
  firstEnabledHarness,
  modelsFor,
  preferredModelId,
} from "../../sessions/public/models";
import { projectKey } from "../../../shared/lib/paths";
import { useRetainedState } from "../../../shared/hooks/useRetainedState";
import { useRetainedScroll } from "../../../shared/hooks/useRetainedScroll";
import { epicKey, type BoardEpic } from "../model/epicClient";
import { declineProposal } from "../model/stewardClient";
import { dailyLimitNotice } from "../model/settingsClient";
import {
  type BackgroundSessionTarget,
  taskBackgroundSessionTarget,
  taskSessionIds,
} from "../model/backgroundSession";
import {
  type PlanningRecovery,
  useBoardDataState,
  useTaskBoardOperations,
  taskBoardTechnicalDetails,
} from "./useTaskBoardOperations";
import { TaskBoardColumns } from "./TaskBoardColumns";
import { TaskDetail } from "./TaskDetail";
import {
  TaskToolbar,
  normalizeTaskSection,
  projectScopeOptions,
  type RetainedTaskSection,
  type TaskSection,
} from "./TaskToolbar";
import { TaskDeliveryDialog, TaskMetricsDialog } from "./TasksViewDialogs";
import { useHelperFailures } from "../model/taskHelpers";
import {
  taskAutomationTarget,
  taskCrewRunTarget,
  type AutomationOpenTarget,
} from "../model/taskLinks";
import { openCrewsPageAt } from "../../crews/public/crewsPage";
import { RepeatRecipeDialog } from "../../automations/public/RepeatRecipeDialog";
import { WorkflowsStewardsProvider } from "../../automations/public/automations";
import { EpicEditDialog, TasksViewDraftDialog } from "./TasksViewDraftDialog";
import { resolveTaskMachineId } from "./useTaskTargetMachine";
import { TasksViewEmpty } from "./TasksViewEmpty";
import {
  epicMatchesState,
  epicTasksOutsideSprint,
  scopeEpics,
  sprintProjectRecents,
  useFilteredTasks,
  type TaskCountFilter,
} from "./TasksViewFilter";
import { crewAssignments, epicTasks } from "../model/taskRelatedWork";
import { consumeWorkBoardRequest, usePendingWorkBoardRequest } from "../model/workBoardRequest";
import { sprintIntentFailureText } from "../model/sprintIntent";
import { useProjectCrews } from "../../crews/public/CrewTaskPicker";
import { workCrewId } from "../../../shared/model/host-contracts/work-executor";
import { Skeleton, SkeletonBar } from "../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { Surface, surfaceAttributes } from "../../../shared/ui/Surface";
import { Modal } from "../../../shared/ui/Modal";
import { useBoardIndexes, useTaskContexts } from "./TasksViewIndexes";
import { useTaskMutations } from "./TasksViewMutations";
import { TasksViewRecovery } from "./TasksViewRecovery";
import { ALL_EPICS, EpicItem, EpicSessionsDialog, useTaskEpics } from "./TaskEpics";
import { StewardsSection, useTaskStewards } from "./TaskStewards";
import { TaskStatusFilter, taskFilterCounts, useTaskCountsRequest } from "./TaskSummaryPanel";

const EMPTY_EPIC_KEYS: ReadonlySet<string> = new Set();

type Props = {
  /** Reveals the automation that started a task on the Automations tab. */
  onOpenAutomation?: (target: AutomationOpenTarget) => void;
  /** The workspace owns the Automations tab's launch handlers. */
  repeats?: ReactNode;
  /** Whether Automations is shown. The workspace routes it for deep links and Back. */
  repeatsOpen?: boolean;
  onRepeatsChange?: (open: boolean) => void;
  /** The workspace owns the Crews tab's session launch and coordinator handlers. */
  crews?: ReactNode;
  /** Whether Crews is shown. The workspace routes it for deep links, rail clicks and Back. */
  crewsOpen?: boolean;
  onCrewsChange?: (open: boolean) => void;
  taskReveal?: import("../model/taskReveal").TaskRevealTarget & { token: number };
  epicReveal?: { machineId: string; epicId: string; token: number };
  besideRail?: boolean;
  compactRail?: boolean;
  cwd?: string;
  recents: RecentProject[];
  onClose: () => void;
  onToggleSidebar?: () => void;
  /** Opens the session a task ran in, on whichever machine ran it. */
  onOpenBackgroundSession: (target: BackgroundSessionTarget) => void | Promise<void>;
};

export function TasksView({
  besideRail = false,
  compactRail = false,
  cwd,
  recents,
  onClose,
  onToggleSidebar,
  onOpenBackgroundSession,
  epicReveal,
  taskReveal,
  onOpenAutomation,
  repeats,
  repeatsOpen,
  onRepeatsChange,
  crews,
  crewsOpen,
  onCrewsChange,
}: Props) {
  "use memo";
  const t = useT();
  // Inside a tool window the tool switcher replaces the plain title.
  const toolNavigation = useContext(ToolNavigationContext);
  const navigating = Boolean(toolNavigation?.active);
  return (
    <Text
      as="div"
      tone="neutral"
      size="inherit"
      role="region"
      aria-label={t("Workflows")}
      data-app-tasks
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <PaneHeader
        dragRegion
        chromeInset={!besideRail ? true : compactRail ? "compact" : false}
        leading={
          besideRail ? null : <OverlayNav onBack={onClose} onToggleSidebar={onToggleSidebar} />
        }
        icon={navigating ? undefined : <DashboardSquare strokeWidth={1.5} />}
        title={navigating ? undefined : t("Workflows")}
        trailing={IS_MAC ? null : <WindowControls />}
      >
        {navigating ? <ToolNavigation /> : null}
      </PaneHeader>
      <TasksContent
        cwd={cwd}
        recents={recents}
        onOpenBackgroundSession={onOpenBackgroundSession}
        epicReveal={epicReveal}
        taskReveal={taskReveal}
        onOpenAutomation={onOpenAutomation}
        repeats={repeats}
        repeatsOpen={repeatsOpen}
        onRepeatsChange={onRepeatsChange}
        crews={crews}
        crewsOpen={crewsOpen}
        onCrewsChange={onCrewsChange}
      />
    </Text>
  );
}

function TasksContent({
  cwd,
  recents,
  onOpenBackgroundSession,
  epicReveal,
  taskReveal,
  onOpenAutomation,
  repeats,
  repeatsOpen,
  onRepeatsChange,
  crews,
  crewsOpen,
  onCrewsChange,
}: Pick<
  Props,
  | "cwd"
  | "recents"
  | "onOpenBackgroundSession"
  | "epicReveal"
  | "taskReveal"
  | "onOpenAutomation"
  | "repeats"
  | "repeatsOpen"
  | "onRepeatsChange"
  | "crews"
  | "crewsOpen"
  | "onCrewsChange"
>) {
  useLocale();
  // Tasks for a project in a locked group are not shown.
  const viewStateKey = `tasks:${cwd ? projectKey(cwd) : "global"}`;
  const lock = useLockSnapshot();
  const [projectFilter, setProjectFilter] = useState("all");
  const [retainedSection, setRetainedSection] = useRetainedState<RetainedTaskSection>(
    `${viewStateKey}:section`,
    "backlog",
  );
  // Without a workspace route (tests, fixtures) the tabs are local.
  const [localRepeats, setLocalRepeats] = useState(false);
  const repeatsActive = repeatsOpen ?? localRepeats;
  const showRepeats = useStableCallback((open: boolean) =>
    (onRepeatsChange ?? setLocalRepeats)(open),
  );
  const [localCrews, setLocalCrews] = useState(false);
  const crewsActive = crewsOpen ?? localCrews;
  const showCrews = useStableCallback((open: boolean) => (onCrewsChange ?? setLocalCrews)(open));
  const setSection = useStableCallback((value: RetainedTaskSection) => {
    if (repeatsActive) showRepeats(false);
    if (crewsActive) showCrews(false);
    setRetainedSection(value);
  });
  const section: TaskSection = crewsActive
    ? "crews"
    : repeatsActive
      ? "repeats"
      : normalizeTaskSection(retainedSection);
  const selectSection = (value: TaskSection) => {
    if (value === "repeats") {
      if (crewsActive) showCrews(false);
      return showRepeats(true);
    }
    if (value === "crews") {
      if (repeatsActive) showRepeats(false);
      return showCrews(true);
    }
    setSection(value);
  };
  // The board query owns every confirmed collection. A mutation writes the
  // host's answer back through the put/remove functions, so a later poll cannot
  // roll it back; only drafts and selections below are local state.
  const {
    board,
    refresh: refreshQueries,
    putTask,
    putTasks,
    removeTask,
    putEpic,
    removeEpic,
    putSteward,
    removeSteward,
  } = useTaskBoardQueries(projectFilter, { planningCatalog: true, stewardCatalog: repeatsActive });
  const ops = useTaskBoardOperations(refreshQueries);
  const {
    error,
    errorDetails,
    errorMachineId,
    setError,
    reportError,
    saving,
    acting,
    act,
    refresh,
    confirmDialog,
  } = ops;
  // Background polls refresh silently; the spinner belongs to the first read and
  // to a refresh the user asked for.
  const [manualRefresh, setManualRefresh] = useState(false);
  const [awaitingRetryResult, setAwaitingRetryResult] = useState(false);
  const [retryFeedback, setRetryFeedback] = useState<string>();
  const refreshInFlight = useRef(false);
  const queryClient = useQueryClient();
  const retryBoard = () => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    setManualRefresh(true);
    setRetryFeedback(undefined);
    setAwaitingRetryResult(true);
    void Promise.all([
      refreshQueries(true),
      ...(section === "sprints"
        ? [
            sprintBoard.refresh(),
            queryClient.invalidateQueries({ queryKey: SPRINT_CATALOG_QUERY_KEY }),
          ]
        : []),
      ...(section === "repeats"
        ? [queryClient.invalidateQueries({ queryKey: ["automations", "hosts"] })]
        : []),
      ...(section === "crews"
        ? [
            queryClient.invalidateQueries({ queryKey: ["host-crews"] }),
            queryClient.invalidateQueries({ queryKey: ["host-crew-active"] }),
          ]
        : []),
    ])
      .catch((reason: unknown) => reportError(reason))
      .finally(() => {
        refreshInFlight.current = false;
        setManualRefresh(false);
      });
  };
  const { boardDataState, verifiedAt, now } = useBoardDataState(board, projectFilter);
  if (awaitingRetryResult && !manualRefresh && !board.pending) {
    setAwaitingRetryResult(false);
    if (board.machineIssues.length > 0) {
      const names = board.machineIssues.map((entry) => entry.machineName).join(", ");
      setRetryFeedback(t("Still couldn’t connect to {p0}.", { p0: names }));
    } else if (board.error) {
      setRetryFeedback(t("Refresh finished, but the issue remains."));
    } else {
      setRetryFeedback(undefined);
    }
  } else if (retryFeedback && board.machineIssues.length === 0 && !board.error) {
    setRetryFeedback(undefined);
  }
  // Machines whose host keeps a task board, this computer's included.
  const machines = board.machines;
  const inventory = queryClient.getQueryData<typeof machines>(["task-board", "inventory"]);
  const machineOptions = inventory ?? machines;
  // Machines whose tasks are missing: offline, or with an older host.
  const missingNotice = board.notice;
  const localHost = useLocalHostState();
  // The ones whose host also keeps manual to-do items.
  const todoCapable = board.todoCapable;
  // Machines whose host carries out epics and runs project stewards.
  const epicCapable = board.epicCapable;
  const stewardCapable = board.stewardCapable;
  const storedTasks = board.tasks;
  const limits = board.limits;
  const loading = board.pending && !board.hasTaskAnswer && !board.taskError;
  const [sessionPreview, setSessionPreview] = useState<BackgroundSessionTarget | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [bulkSelection, setBulkSelection] = useState(new Set<string>());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [listView, setListView] = useRetainedState(`${viewStateKey}:list`, true);
  const [searchQuery, setSearchQuery] = useRetainedState(`${viewStateKey}:search`, "");
  const [statusFilter, setStatusFilter] = useRetainedState(`${viewStateKey}:status`, "all");
  const [countFilter, setCountFilter] = useRetainedState<TaskCountFilter | null>(
    `${viewStateKey}:count`,
    null,
  );
  const [machineFilter, setMachineFilter] = useRetainedState(`${viewStateKey}:machine`, "all");
  const [sprintFilter, setSprintFilter] = useRetainedState(`${viewStateKey}:sprint`, "");
  const [sourceFilter, setSourceFilter] = useRetainedState(`${viewStateKey}:source`, "all");
  const [crewFilter, setCrewFilter] = useRetainedState(`${viewStateKey}:crew`, "all");
  const [epicFilter, setEpicFilter] = useRetainedState(`${viewStateKey}:epic`, ALL_EPICS);
  const resetBoardFilters = useStableCallback(
    (overrides?: { source?: string; crew?: string; epic?: string }) => {
      setProjectFilter("all");
      setSearchQuery("");
      setStatusFilter("all");
      setCountFilter(null);
      setMachineFilter("all");
      setSprintFilter("");
      setSourceFilter(overrides?.source ?? "all");
      setCrewFilter(overrides?.crew ?? "all");
      setEpicFilter(overrides?.epic ?? ALL_EPICS);
      setSection("backlog");
    },
  );
  const boardRequest = usePendingWorkBoardRequest();
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Applies a Crews, assistant or chat link (a source, crew or epic filter, or a task) once per request; the filters live in retained stores, so they are set after commit.
  useEffect(() => {
    if (!boardRequest) return;
    if (boardRequest.automation && onOpenAutomation) {
      consumeWorkBoardRequest(boardRequest);
      onOpenAutomation(boardRequest.automation);
      return;
    }
    resetBoardFilters({
      source: boardRequest.source,
      crew: boardRequest.crewId,
      epic: boardRequest.epic
        ? epicKey(boardRequest.epic.machineId, boardRequest.epic.epicId)
        : undefined,
    });
    setSelectedKey(
      boardRequest.task ? `${boardRequest.task.machineId}:${boardRequest.task.taskId}` : null,
    );
    consumeWorkBoardRequest(boardRequest);
  }, [boardRequest, onOpenAutomation, resetBoardFilters]);
  const discoveredProjects = board.projects;
  // Unsaved create drafts (and their creation receipts) survive dismissal (Escape/backdrop/X);
  // explicit Cancel or a confirmed save clears them.
  const [retainedCreateDraft, setRetainedCreateDraft] = useRetainedState<WorkComposerDraft | null>(
    `${viewStateKey}:create-draft`,
    null,
  );
  const [draft, setDraftState] = useState<TaskDraft | WorkComposerDraft | null>(null);
  // Typing writes here, not to the retained state, so a keystroke never re-renders the board.
  const openCreateDraft = useRef<WorkComposerDraft | null>(null);
  const keepCreateDraft = useStableCallback(() => {
    if (openCreateDraft.current) setRetainedCreateDraft(openCreateDraft.current);
    openCreateDraft.current = null;
  });
  const dropCreateDraft = () => {
    openCreateDraft.current = null;
    setRetainedCreateDraft(null);
  };
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- hands the open form's draft to the retained store when the view unmounts
  useEffect(() => keepCreateDraft, [keepCreateDraft]);
  const setDraft = useStableCallback((next: TaskDraft | WorkComposerDraft | null) => {
    if (next === null) {
      dropCreateDraft();
      setDraftState(null);
      return;
    }
    setDraftState(next);
  });
  // New epic and "Plan this" open the composer on Plan first; a task edit ignores it.
  const [creationChoice, setCreationChoice] = useState<"task" | "plan" | "repeat">("task");
  const [deliveryTask, setDeliveryTask] = useState<BoardTask | null>(null);
  const [repeatTask, setRepeatTask] = useState<BoardTask | null>(null);
  const [sprintTask, setSprintTask] = useState<BoardTask | null>(null);
  const [sprintEpic, setSprintEpic] = useState<{ epic: BoardEpic; environmentId: string } | null>(
    null,
  );
  const [workspaceReview, setWorkspaceReview] = useState<{
    workspace: ManagedWorkspace;
    cwd: string;
  } | null>(null);
  const [deliveryWorkspace, setDeliveryWorkspace] = useState<TaskWorkspace>();
  const [deliveryBusy, setDeliveryBusy] = useState(false);
  const [deliveryChecks, patchDeliveryChecks] = useWorkspaceChecks();
  const deliveryValid = isWorkspaceValid(deliveryWorkspace, deliveryChecks);
  const [compactColumn, setCompactColumn] = useRetainedState<TaskColumn | "all">(
    `${viewStateKey}:column`,
    "all",
  );
  const [planningRecovery, setPlanningRecovery] = useState<PlanningRecovery[]>([]);
  const [retryingPlanning, setRetryingPlanning] = useState<string | null>(null);
  const openingSessionRequests = useRef(new Set<string>());
  const [openingSessions, setOpeningSessions] = useState(new Set<string>());
  const groupLabels = useProjectLabels();
  const boardLock = useLockOverscroll<HTMLDivElement>();
  const boardScroll = useRetainedScroll<HTMLDivElement>(
    `${viewStateKey}:${epicFilter}:${compactColumn}`,
    { ready: !loading },
  );
  const boardRef = useCallback(
    (node: HTMLDivElement | null) => {
      boardLock(node);
      boardScroll(node);
    },
    [boardLock, boardScroll],
  );
  const [metricsOpen, setMetricsOpen] = useState(false);

  const visibleTasks = useMemo(
    () => storedTasks.filter((task) => !isProjectLockedIn(lock, task.cwd)),
    [lock, storedTasks],
  );
  const projectScopes = useMemo(() => {
    const entries = new Map(
      discoveredProjects
        .filter((project) => !isProjectLockedIn(lock, project.cwd))
        .map((project) => [project.key, project]),
    );
    for (const task of visibleTasks) {
      const machine = machines.find((entry) => entry.id === task.machineId);
      if (!machine?.environmentId) continue;
      const key = taskProjectIdentity(machine.environmentId, task.projectId);
      if (!entries.has(key))
        entries.set(key, {
          key,
          environmentId: machine.environmentId,
          projectId: task.projectId,
          machineId: machine.id,
          machineName: task.machineName,
          cwd: task.cwd,
          name: projectDisplayNameFrom(task.cwd, groupLabels),
        });
    }
    return [...entries.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [discoveredProjects, visibleTasks, machines, lock, groupLabels]);
  const sprintProjects = useMemo(
    () =>
      projectScopes.map(({ environmentId, projectId, cwd, name }) => ({
        environmentId,
        projectId,
        cwd,
        name,
      })),
    [projectScopes],
  );
  const sprintBoard = useSprintBoard(
    board.planningMachines,
    visibleTasks,
    sprintProjects,
    async (machine, data) => {
      const queryKey = [
        ...SPRINT_CATALOG_QUERY_KEY,
        machine.id,
        machine.environmentId,
        machine.endpoint,
      ];
      await queryClient.cancelQueries({ queryKey, exact: true }, { revert: false });
      queryClient.setQueryData(queryKey, {
        machine,
        sprints: data.sprints,
        failed: false,
        error: null,
      });
    },
  );
  const accessibleSprints = useMemo(
    () =>
      sprintBoard.sprints.filter((sprint) =>
        sprint.projects.some((project) =>
          sprintProjects.some((allowed) => sprintProjectKey(allowed) === sprintProjectKey(project)),
        ),
      ),
    [sprintBoard.sprints, sprintProjects],
  );
  const accessibleSprintBoard = { ...sprintBoard, sprints: accessibleSprints };
  const thisComputerFirstForSprints = useStableCallback(() => {
    const local = board.planningMachines.find(isLocalSyncMachine);
    if (local && sprintBoard.coordinatorEnvironmentId !== local.environmentId)
      sprintBoard.setCoordinatorEnvironmentId(local.environmentId);
  });
  const sprintListOpen = section === "sprints" && !sprintFilter;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Returning to the sprint list goes back to this computer's planning board; a server picked there afterwards stays.
  useEffect(() => {
    if (sprintListOpen) thisComputerFirstForSprints();
  }, [sprintListOpen, thisComputerFirstForSprints]);
  const selectedSprint = accessibleSprints.find((sprint) => sprint.id === sprintFilter);
  const currentSprint = section === "sprints" ? selectedSprint : undefined;
  const selectedProject = projectScopes.find(
    (project) =>
      project.key === projectFilter ||
      (projectFilter.startsWith("path:") && projectKey(project.cwd) === projectFilter.slice(5)),
  );
  const scopedCwd =
    selectedProject?.cwd ??
    (cwd && projectFilter === initialTaskProjectScope(cwd) ? cwd : undefined);
  const machineDefaultCwd =
    machineFilter === "all"
      ? undefined
      : projectScopes.find(
          (project) =>
            project.machineId === machineFilter &&
            (!currentSprint ||
              currentSprint.projects.some((member) => sprintProjectKey(member) === project.key)),
        )?.cwd;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keep the retained sprint selection compatible with the active project.
  useEffect(() => {
    // A chosen project must not retain an incompatible sprint selection.
    if (
      selectedSprint &&
      selectedProject &&
      !selectedSprint.projects.some((project) => sprintProjectKey(project) === selectedProject.key)
    )
      setSprintFilter("");
  }, [selectedSprint, selectedProject?.key, setSprintFilter]);
  const addPlanningRecovery = (item: PlanningRecovery) =>
    setPlanningRecovery((items) => [...items, item]);
  const epics = useTaskEpics({
    ops,
    scope: {
      projectFilter,
      lock,
      machines,
      machineId: machineFilter === "all" ? undefined : machineFilter,
    },
    stored: board.epics,
    putEpic,
    removeEpic,
    filter: epicFilter,
    setFilter: setEpicFilter,
    openSession: setSessionPreview,
  });
  const epicList = epics.epics;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Apply external epic navigation to retained board filters.
  useEffect(() => {
    if (!epicReveal) return;
    resetBoardFilters({ epic: epicKey(epicReveal.machineId, epicReveal.epicId) });
  }, [epicReveal, resetBoardFilters]);
  const [handledTaskReveal, setHandledTaskReveal] = useState<number>();
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Resolves an external automation-history navigation request when its exact Host task arrives, once per request token.
  useEffect(() => {
    if (!taskReveal || handledTaskReveal === taskReveal.token) return;
    resetBoardFilters();
    const task = findRevealedTask(taskReveal, machines, storedTasks);
    if (!task || isProjectLockedIn(lock, task.cwd)) return;
    setHandledTaskReveal(taskReveal.token);
    setSelectedKey(`${task.machineId}:${task.id}`);
  }, [taskReveal, machines, storedTasks, lock, handledTaskReveal, resetBoardFilters]);
  const stewards = useTaskStewards({
    ops,
    scope: { cwd, recents, lock, selectedProject },
    stored: board.stewards,
    capable: stewardCapable,
    putSteward,
    removeSteward,
  });
  const showBacklog = useStableCallback(() => {
    setSection("backlog");
    setSprintFilter("");
  });
  const countsRef = useRef<HTMLElement>(null);
  const [focusCounts, setFocusCounts] = useState(false);
  const revealCounts = useStableCallback(() => {
    showBacklog();
    setFocusCounts(true);
  });
  useTaskCountsRequest(revealCounts);
  // A notification changes panes first, then moves focus to the mounted counts.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Focus the counts region after daily summary navigation completes.
  useEffect(() => {
    if (!focusCounts || section !== "backlog" || loading || !countsRef.current) return;
    countsRef.current.focus();
    setFocusCounts(false);
  }, [focusCounts, section, loading]);
  const {
    taskRef: planningTaskRef,
    planning: sprintPlanning,
    intentFailures: sprintIntentFailures,
  } = sprintBoard;
  // One identity per planning state, so the memoized board columns skip unrelated renders.
  const planningLabel = useMemo(
    () => (task: BoardTask) => {
      const ref = planningTaskRef(task);
      const key = ref ? sprintTaskKey(ref) : undefined;
      const plan = key ? sprintPlanning.get(key) : undefined;
      const sprint = accessibleSprints.find((entry) => entry.id === plan?.sprintId);
      // A board card names a failed sprint intent too; the list row adds its retry.
      const failure = listView || selectMode || !key ? undefined : sprintIntentFailures.get(key);
      if (failure && !plan) return sprintIntentFailureText(failure.reason);
      return [
        sprint?.name,
        plan?.storyPoints != null ? t("{p0} points", { p0: plan.storyPoints }) : null,
      ]
        .filter(Boolean)
        .join(", ");
    },
    [
      planningTaskRef,
      sprintPlanning,
      sprintIntentFailures,
      accessibleSprints,
      listView,
      selectMode,
    ],
  );
  const selectSprint = (id: string, knownSprint?: HostSprint) => {
    const sprint = knownSprint ?? accessibleSprints.find((entry) => entry.id === id);
    const environment = machineOptions.find(
      (machine) => machine.id === machineFilter,
    )?.environmentId;
    setSprintFilter(id);
    if (
      sprint &&
      environment &&
      !sprint.projects.some((project) => project.environmentId === environment)
    )
      setMachineFilter("all");
    if (
      sprint &&
      (!selectedProject ||
        !sprint.projects.some((project) => sprintProjectKey(project) === selectedProject.key))
    )
      setProjectFilter("all");
  };
  const dailyNotice =
    dailyLimitNotice(limits.filter((entry) => !entry.stale)) ??
    (board.limitErrors.length ? t("Daily agent time is unavailable.") : null);
  // The epics listed as parent rows: the board's scope, then its state filter and chips. Their
  // tasks open under them; a task whose epic is not listed is a row of its own.
  const matchingEpics = scopeEpics(epicList, {
    tasks: visibleTasks,
    epicFilter,
    sourceFilter,
    crewFilter,
    searchQuery,
    contexts: sprintBoard.contexts,
    machines,
    sprintBoard,
    accessibleSprints,
    sprintFilter,
  });
  const scopedEpics = matchingEpics.filter((epic) =>
    epicMatchesState(epic, statusFilter, countFilter),
  );
  const outsideSprint = currentSprint
    ? epicTasksOutsideSprint(currentSprint, scopedEpics, visibleTasks, sprintBoard)
    : 0;
  const epicTitles = useMemo(
    () => new Map(epicList.map((epic) => [epicKey(epic.machineId, epic.id), epic.title])),
    [epicList],
  );
  const listedKeys = JSON.stringify(scopedEpics.map((epic) => epicKey(epic.machineId, epic.id)));
  const rowEpics = useMemo(() => new Set(JSON.parse(listedKeys) as string[]), [listedKeys]);
  const { scoped, tasks } = useFilteredTasks({
    epicKeys: selectMode ? EMPTY_EPIC_KEYS : rowEpics,
    visibleTasks,
    epicFilter,
    statusFilter,
    countFilter,
    machineFilter,
    projectFilter,
    sourceFilter,
    crewFilter,
    searchQuery,
    machines,
    sprintBoard,
    accessibleSprints,
    sprintFilter,
    now,
  });
  // Bulk selection is for tasks; while it is on, epics step out of the list.
  const listedEpics = useMemo(
    () =>
      selectMode ? [] : epicList.filter((epic) => rowEpics.has(epicKey(epic.machineId, epic.id))),
    [selectMode, epicList, rowEpics],
  );
  const epicSprintProps = (epic: BoardEpic) => {
    const envId = machines.find((machine) => machine.id === epic.machineId)?.environmentId;
    if (!envId) return {};
    const context = sprintBoard.contexts.find(
      (entry) => entry.environmentId === envId && entry.epicId === epic.id,
    );
    const currentSprintId = context?.sprintId ?? null;
    const sprintName = currentSprintId
      ? accessibleSprints.find((sprint) => sprint.id === currentSprintId)?.name
      : undefined;
    const onSprint =
      sprintBoard.supported &&
      !epic.stale &&
      canAssignEpicToSprint(accessibleSprints, envId, currentSprintId)
        ? () => setSprintEpic({ epic, environmentId: envId })
        : undefined;
    return { sprintName, onSprint };
  };
  // Stable, so a memoized board column re-renders for its own props only.
  const renderEpicCard = useStableCallback((epic: BoardEpic) => (
    <EpicItem
      epic={epic}
      epics={epics}
      tasks={storedTasks}
      acting={acting}
      {...epicSprintProps(epic)}
      onOpenTask={(task) => openCard(`${task.machineId}:${task.id}`)}
    />
  ));
  // A sprint the Host could not add a task to, on the task's row, until it lands or is planned.
  const [retryingIntent, setRetryingIntent] = useState<string | null>(null);
  const intentFailure = (task: BoardTask) => {
    const ref = sprintBoard.taskRef(task);
    if (!ref) return undefined;
    const key = sprintTaskKey(ref);
    if (sprintPlanning.has(key)) return undefined;
    return sprintBoard.intentFailures.get(key);
  };
  const sprintNotice = (task: BoardTask) => {
    const failure = intentFailure(task);
    if (!failure) return undefined;
    const key = `${task.machineId}:${task.id}`;
    return {
      message: sprintIntentFailureText(failure.reason),
      retrying: retryingIntent === key,
      onRetry: () => {
        if (retryingIntent) return;
        setRetryingIntent(key);
        sprintBoard
          .plan(task, failure.sprintId)
          .then(() => setError(null))
          .catch((reason: unknown) => setError(presentRemoteError(reason, { explicit: true })))
          .finally(() => setRetryingIntent(null));
      },
    };
  };
  // Team names for the filter: the project's crews, then any crew a listed task runs with.
  const boardCrewIds = [
    ...new Set(
      [...visibleTasks, ...epicList].flatMap((work) => {
        const id = workCrewId(work);
        return id ? [id] : [];
      }),
    ),
  ];
  const crewNames = useProjectCrews(
    scopedCwd ?? cwd ?? "",
    boardCrewIds.length > 0 || crewFilter !== "all",
  ).data?.definitions;
  const crewOptions = boardCrewIds.map((id) => ({
    id,
    name: crewNames?.find((crew) => crew.id === id)?.name ?? id,
  }));
  const isSprintCatalog = section === "sprints" && !currentSprint;
  const activeFilterCount =
    Number(epicFilter !== ALL_EPICS) +
    Number(statusFilter !== "all" || countFilter !== null) +
    Number(section !== "sprints" && sprintFilter !== "") +
    Number(machineFilter !== "all") +
    Number(projectFilter !== "all") +
    Number(sourceFilter !== "all") +
    Number(crewFilter !== "all");
  // Filter popover badge counts only controls that live inside the popover for the active tab.
  const popoverFilterCount = isSprintCatalog
    ? Number(machineFilter !== "all") + Number(projectFilter !== "all")
    : Number(epicFilter !== ALL_EPICS) +
      Number(section !== "sprints" && sprintFilter !== "") +
      Number(machineFilter !== "all") +
      Number(projectFilter !== "all") +
      Number(sourceFilter !== "all") +
      Number(crewFilter !== "all");
  // Changing scope drops hidden selections; select-all never means hidden tasks.
  // Adjusted during render when the visible set changes (the list itself is rebuilt often).
  // Rebuilt only when the filtered list itself changes, not on every render or poll tick.
  const visibleSignature = useMemo(() => JSON.stringify(tasks.map(bulkTaskKey)), [tasks]);
  const [bulkScope, setBulkScope] = useState(visibleSignature);
  if (bulkScope !== visibleSignature) {
    setBulkScope(visibleSignature);
    const visible = new Set(tasks.map(bulkTaskKey));
    const next = new Set([...bulkSelection].filter((key) => visible.has(key)));
    if (next.size !== bulkSelection.size) setBulkSelection(next);
  }
  const newReviewNotes = tasks.reduce(
    (count, task) => count + unreadReviewNotes(task.reviewNotes),
    0,
  );

  /** All entry points open the same editable draft. Plan this keeps the source machine. */
  const beginCreate = (intent?: {
    kind: "plan" | "repeat";
    seed?: { title: string; prompt: string; cwd: string; machineId: string };
  }) => {
    const seed = intent?.seed;
    if (
      !seed &&
      retainedCreateDraft &&
      (retainedCreateDraft.title.trim() ||
        retainedCreateDraft.prompt.trim() ||
        Boolean(retainedCreateDraft.attachments?.length) ||
        Boolean(retainedCreateDraft.creation?.attempted))
    ) {
      setError(null);
      setDraftState(retainedCreateDraft);
      return;
    }
    if (!seed && projectFilter !== "all" && (!scopedCwd || isProjectLockedIn(lock, scopedCwd))) {
      setError(taskClientErrors.machine());
      return;
    }
    const preferredMachine = machineFilter === "all" ? undefined : machineFilter;
    const project =
      seed?.cwd ??
      scopedCwd ??
      machineDefaultCwd ??
      (currentSprint
        ? ""
        : cwd && looksLikeProject(cwd) && !parseRemotePath(cwd) && !isProjectLockedIn(lock, cwd)
          ? cwd
          : (recents.find(
              (entry) =>
                looksLikeProject(entry.path) &&
                !parseRemotePath(entry.path) &&
                !isProjectLockedIn(lock, entry.path),
            )?.path ?? "~"));
    const preferred = defaultSessionChoice(project);
    const harness = firstEnabledHarness(project, preferred.harness);
    const model =
      (preferred.harness === harness ? preferred.model : undefined) ??
      modelsFor(harness)[0]?.id ??
      preferredModelId(harness);
    setError(null);
    setCreationChoice(intent?.kind ?? "task");
    setDraftState({
      ...newTaskDraft(project, harness, model),
      ...(seed ? { title: seed.title, prompt: seed.prompt } : {}),
      machineId:
        seed?.machineId ??
        selectedProject?.machineId ??
        preferredMachine ??
        backgroundMachineFor(machines, project)?.id,
    });
  };

  const { actOnTask, onMove, onTaskDrop, onSave, onDelete, onEdit, onSaveDetails } =
    useTaskMutations({
      ops,
      put: { task: putTask, tasks: putTasks, remove: removeTask },
      machines,
      displayedTasks: tasks,
      setDraft,
      currentSprint,
      sprintBoard,
      addPlanningRecovery,
    });
  const onOpenSession = async (task: BoardTask, sessionId: string) => {
    const key = JSON.stringify([task.machineId, sessionId]);
    if (openingSessionRequests.current.has(key)) return;
    openingSessionRequests.current.add(key);
    setOpeningSessions(new Set(openingSessionRequests.current));
    try {
      setSessionPreview(taskBackgroundSessionTarget(task, sessionId));
    } catch (reason: unknown) {
      setError(errorText(reason));
    } finally {
      openingSessionRequests.current.delete(key);
      setOpeningSessions(new Set(openingSessionRequests.current));
    }
  };

  const boardIndexes = useBoardIndexes(storedTasks, tasks);
  const helperFailures = useHelperFailures(storedTasks);
  const taskContexts = useTaskContexts(
    storedTasks,
    boardIndexes.machineTasks,
    groupLabels,
    epicTitles,
    helperFailures,
  );
  // Follows the memoized context map, so the board columns' memo holds between data changes.
  const taskContext = useMemo(
    () => (task: BoardTask) => taskContexts.get(task.machineId + ":" + task.id)!,
    [taskContexts],
  );
  // The detail lists helpers itself; the card flag is the board's.
  const detailContext = (task: BoardTask) => {
    const { helperFailure: _, ...context } = taskContext(task);
    return context;
  };
  const actionsFor = (task: BoardTask) => {
    const sessions = taskSessionIds(task);
    const peers =
      task.workspaceControlsSupported && ["todo", "queued"].includes(task.status)
        ? (boardIndexes.peers.get(task.machineId + ":" + taskColumn(task.status)) ?? [])
        : [];
    const index = peers.findIndex((item) => item.id === task.id);
    const isOpeningSession = (sessionId: string) =>
      openingSessions.has(JSON.stringify([task.machineId, sessionId]));
    return {
      busy: acting != null,
      pending: acting === JSON.stringify([task.machineId, task.id]),
      onSaveEvaluation:
        task.evaluationSupported === false
          ? undefined
          : async (evaluation: {
              accepted: boolean;
              reviewMinutes: number;
              corrections: number;
            }) => {
              const saved = await recordTaskEvaluation(task, evaluation);
              putTask(saved);
            },
      onRecheckReview: () => void actOnTask(task, () => recheckTaskReview(task)),
      onFinishWithFindings: () => void actOnTask(task, () => finishTaskWithFindings(task)),
      onMove: (to: TaskStatus) => onMove(task, to),
      onReviewWorkspace: async () => {
        const workspaceId = taskWorkspaceState(task).workspaceId;
        if (!workspaceId)
          throw new Error(t("Update bycoda Host to review and approve this task's delivery."));
        const workspace = await workspaceRequest(
          "workspaces.get",
          { workspaceId },
          { cwd: task.cwd },
        );
        if (!workspace) throw new Error(t("Workspace not found"));
        setWorkspaceReview({ workspace, cwd: task.cwd });
      },
      onStart: () => {
        if (!task.stale) void actOnTask(task, () => startTask(task));
      },
      onEarlier:
        !task.stale && index > 0
          ? () => void onTaskDrop(task, taskColumn(task.status), peers[index - 1])
          : undefined,
      onLater:
        !task.stale && index >= 0 && index < peers.length - 1
          ? () => void onTaskDrop(task, taskColumn(task.status), peers[index + 2])
          : undefined,
      onDelivery: () => {
        if (task.stale) return;
        setDeliveryTask(task);
        setDeliveryWorkspace({ checkoutCwd: task.deliveryCwd, baseBranch: task.baseBranch });
      },
      onPauseMerge: () => {
        if (!task.stale) void actOnTask(task, () => retargetTask(task, undefined, false));
      },
      onEdit: () => {
        if (!task.stale) onEdit(task);
      },
      onRepeat: task.status === "done" && !task.stale ? () => setRepeatTask(task) : undefined,
      onAddToSprint: (() => {
        const ref = sprintBoard.taskRef(task);
        return !task.stale &&
          sprintBoard.supported &&
          ref &&
          hasEligibleOpenSprint(accessibleSprints, ref)
          ? () => setSprintTask(task)
          : undefined;
      })(),
      // An epic's task and a crew assignment already belong to a plan.
      onPlan:
        !task.epicId &&
        !task.crewRunId &&
        !task.stale &&
        epicCapable.some((machine) => machine.id === task.machineId)
          ? () =>
              beginCreate({
                kind: "plan",
                seed: {
                  title: task.title,
                  prompt: task.request ?? task.prompt,
                  cwd: task.cwd,
                  machineId: task.machineId,
                },
              })
          : undefined,
      onDelete: () => onDelete(task),
      onDecline: () =>
        void act(
          task,
          () => declineProposal(task),
          () => removeTask(task),
        ),
      onOpenSession: sessions.worker ? () => void onOpenSession(task, sessions.worker!) : undefined,
      openingWorkerSession: Boolean(sessions.worker && isOpeningSession(sessions.worker)),
      onOpenReviewSession: sessions.review
        ? () => void onOpenSession(task, sessions.review!)
        : undefined,
      openingReviewSession: Boolean(sessions.review && isOpeningSession(sessions.review)),
      isOpeningSession,
      onReadNotes: (ids: string[]) => void actOnTask(task, () => readTaskNotes(task, ids)),
      onResolveNote: (id: string, resolved: boolean) =>
        void actOnTask(task, () => resolveTaskNote(task, id, resolved)),
      onOpenReview: (sessionId: string) => void onOpenSession(task, sessionId),
    };
  };
  const cardActions = useStableCallback(actionsFor);
  const openCard = useStableCallback((key: string) => setSelectedKey(key));
  // A task opened from its epic or crew task is not a row of the filtered list.
  const selected = selectedKey
    ? visibleTasks.find((task) => `${task.machineId}:${task.id}` === selectedKey)
    : undefined;
  // A task that is gone from the board takes its panel with it.
  if (selectedKey && !loading && !selected) setSelectedKey(null);

  const workMachineId = machineFilter !== "all" ? machineFilter : selectedProject?.machineId;
  const workMachine = (inventory ?? machines).find((machine) => machine.id === workMachineId);
  const hostStopped =
    localHost === "stopped" &&
    (workMachine
      ? isLocalSyncMachine(workMachine)
      : projectFilter === "all" || Boolean(scopedCwd && !parseRemotePath(scopedCwd)));
  const actionError = draft || epics.editing || deliveryTask ? null : error;
  const actionMachine = machineOptions.find((machine) => machine.id === errorMachineId);
  const actionMessage =
    actionError && actionMachine
      ? `${isLocalSyncMachine(actionMachine) ? t("This computer") : actionMachine.name}, ${actionError}`
      : actionError;
  const boardIssue = missingNotice || boardDataState.error;
  const machineNameMap = new Map(
    machineOptions.map((machine) => [
      machine.id,
      isLocalSyncMachine(machine) ? t("This computer") : machine.name,
    ]),
  );
  const diagnostic = boardIssue
    ? taskBoardTechnicalDetails(queryClient, selectedProject?.machineId, machineNameMap)
    : null;
  const affectedMachines = diagnostic?.machineIds
    .map((id) => machineNameMap.get(id))
    .filter(Boolean)
    .join(", ");
  const sectionSubject: WorkConnectionSubject =
    section === "sprints"
      ? "sprints"
      : section === "repeats"
        ? "automations"
        : section === "crews"
          ? "crews"
          : "tasks";
  const problemMachines: WorkMachineIssueInput[] = [
    ...board.machineIssues,
    ...(hostStopped &&
    !board.machineIssues.some(
      (entry) =>
        entry.localHostStopped ||
        (entry.machineId &&
          machineOptions.some(
            (machine) => machine.id === entry.machineId && isLocalSyncMachine(machine),
          )),
    )
      ? [{ machineName: t("This computer"), localHostStopped: true }]
      : []),
  ];
  const problemMessage =
    (boardIssue
      ? (missingNotice ??
        (affectedMachines
          ? t("Some task data could not be refreshed on {p0}.", { p0: affectedMachines })
          : t("Some task data could not be refreshed.")))
      : null) ??
    (hostStopped ? t("The host on this computer is not running.") : null) ??
    actionMessage ??
    (!loading && !board.hasTaskAnswer && !machines.length
      ? t("Connect a machine with a task board to see tasks here.")
      : null);
  const technicalDetails = problemMessage
    ? [
        actionError ? (errorDetails ?? actionError) : null,
        boardIssue ? diagnostic?.details || boardDataState.error : null,
      ]
        .filter(Boolean)
        .join("\n\n")
    : null;
  // Filtering to an unreachable server whose tasks are unknown is an unavailable scope, not empty.
  const filteredUnavailableMachines =
    machineFilter !== "all" &&
    !board.answeredMachineIds.includes(machineFilter) &&
    tasks.length === 0 &&
    listedEpics.length === 0
      ? problemMachines.filter((entry) => entry.machineId === machineFilter)
      : [];
  // Optional reads or another machine failing cannot erase a verified empty board.
  const unreadable = filteredUnavailableMachines.length
    ? t("Tasks could not be read.")
    : !board.hasTaskAnswer
      ? board.taskError
        ? t("Tasks could not be read.")
        : machines.length === 0
          ? t("Connect a machine with a task board to see tasks here.")
          : null
      : null;
  const unavailableMachines = filteredUnavailableMachines.length
    ? filteredUnavailableMachines
    : unreadable && problemMachines.length
      ? problemMachines
      : undefined;
  const narrowed = Boolean(searchQuery.trim()) || activeFilterCount > 0;
  const resetPopoverFilters = () => {
    setMachineFilter("all");
    setProjectFilter("all");
    if (isSprintCatalog) return;
    setCountFilter(null);
    if (section !== "sprints") setSprintFilter("");
    setSourceFilter("all");
    setCrewFilter("all");
    setEpicFilter(ALL_EPICS);
    setStatusFilter("all");
  };
  const resetTaskFilters = () => {
    resetPopoverFilters();
    setSearchQuery("");
  };
  const hasTasks = visibleTasks.length > 0;
  const showOnboarding =
    section === "backlog" &&
    !loading &&
    !hasTasks &&
    epicList.length === 0 &&
    !narrowed &&
    !unreadable;
  const showTaskArea = section === "backlog" || Boolean(currentSprint);
  const scopeLabel = selectedProject
    ? selectedProject.name
    : machineFilter !== "all"
      ? machineNameMap.get(machineFilter)
      : undefined;
  const jump = useBoardJump((section === "backlog" || section === "sprints") && !bulkBusy);
  const visibleEpics = useMemo(
    () =>
      board.epics.filter(
        (epic) => !epic.projects.some((project) => isProjectLockedIn(lock, project.cwd)),
      ),
    [board.epics, lock],
  );
  const jumpSprints = (() => {
    const entries = new Map<
      string,
      { id: string; name: string; environmentId?: string; meta?: string }
    >();
    const multiServer = machineOptions.length > 1;
    const serverNameFor = (environmentId?: string) => {
      if (!multiServer || !environmentId) return undefined;
      const match = machineOptions.find((machine) => machine.environmentId === environmentId);
      return match ? (isLocalSyncMachine(match) ? t("This computer") : match.name) : undefined;
    };
    const addSprint = (sprint: HostSprint, environmentId?: string) => {
      if (
        !sprint.projects.some((project) =>
          sprintProjects.some((allowed) => sprintProjectKey(allowed) === sprintProjectKey(project)),
        )
      )
        return;
      const key = `${environmentId ?? ""}:${sprint.id}`;
      if (!entries.has(key)) {
        entries.set(key, {
          id: sprint.id,
          name: sprint.name,
          environmentId,
          meta: serverNameFor(environmentId),
        });
      }
    };
    for (const sprint of accessibleSprints) {
      addSprint(sprint, sprintBoard.coordinatorEnvironmentId);
    }
    for (const query of queryClient
      .getQueryCache()
      .findAll({ queryKey: SPRINT_CATALOG_QUERY_KEY })) {
      const source = query.state.data as SprintCatalogSource | undefined;
      if (!source?.sprints) continue;
      for (const sprint of source.sprints) {
        addSprint(sprint, source.machine.environmentId);
      }
    }
    return [...entries.values()];
  })();
  const browseSuggestions = (steward: (typeof stewards.stewards)[number]) => {
    resetTaskFilters();
    const machine = machineOptions.find((entry) => entry.id === steward.machineId);
    setProjectFilter(
      machine?.environmentId
        ? taskProjectIdentity(machine.environmentId, steward.projectId)
        : initialTaskProjectScope(steward.cwd),
    );
    setMachineFilter(steward.machineId);
    setSourceFilter("steward");
    setSelectedKey(null);
    setSection("backlog");
  };
  const filterCounts =
    showTaskArea && !loading ? taskFilterCounts(scoped, matchingEpics, now) : undefined;
  // A machine the owner switched off is not a problem while another one answers.
  const onlySwitchedOff =
    board.hasTaskAnswer &&
    problemMachines.length > 0 &&
    problemMachines.every((entry) => describeWorkMachineIssue(entry).reason === "turned-off") &&
    !board.limitErrors.length &&
    !actionMessage;
  // An unreadable pane explains the outage itself; everywhere else the toolbar chip is the one place.
  const paneOwnsProblem =
    Boolean(unreadable) &&
    Boolean(filterCounts) &&
    !tasks.length &&
    !listedEpics.length &&
    !hostStopped &&
    !technicalDetails &&
    !actionMessage;
  const inUsageScope = (id: string) => !workMachineId || id === workMachineId;
  const scopedLimits = limits.filter((entry) => inUsageScope(entry.machineId));
  const usageMachines = (projectFilter === "all" ? (inventory ?? machines) : machines).filter(
    (machine) => inUsageScope(machine.id),
  );
  // Independent limit read errors on reachable machines always surface; unreachable machines only
  // mark nonzero measured time as incomplete (never "0m (incomplete)").
  const missingUsage = [
    ...new Set(
      board.limitErrors
        .filter(
          (entry) =>
            inUsageScope(entry.machineId) &&
            !scopedLimits.some((limit) => limit.machineId === entry.machineId && !limit.stale),
        )
        .map((entry) => entry.machineName),
    ),
  ];
  const unreachableUsage = [
    ...new Set(
      usageMachines
        .filter(
          (machine) =>
            !scopedLimits.some((entry) => entry.machineId === machine.id && !entry.stale) &&
            !board.limitErrors.some((entry) => entry.machineId === machine.id),
        )
        .map((machine) => (isLocalSyncMachine(machine) ? t("This computer") : machine.name)),
    ),
  ];
  const retryPlanning = async (item: PlanningRecovery) => {
    if (retryingPlanning) return;
    setRetryingPlanning(item.id);
    try {
      if (item.task) await sprintBoard.plan(item.task, item.sprintId);
      else if (item.epic)
        await sprintBoard.setEpicContext(item.epic.environmentId, item.epic.epicId, item.sprintId);
      setPlanningRecovery((items) => items.filter((entry) => entry.id !== item.id));
    } catch (reason) {
      setPlanningRecovery((items) =>
        items.map((entry) =>
          entry.id === item.id
            ? { ...entry, reason: presentRemoteError(reason, { explicit: true }) }
            : entry,
        ),
      );
    } finally {
      setRetryingPlanning(null);
    }
  };
  const toggleSelectMode = () => {
    setSelectMode((value) => !value);
    setBulkSelection(new Set());
  };
  const creationBusy = saving || draft != null;
  const unavailableScope = projectFilter !== "all" && !scopedCwd;
  const createDisabled = creationBusy || unavailableScope;
  const epicDisabled =
    createDisabled || !board.composeCapable.some((machine) => inUsageScope(machine.id));
  const newEpic = () => beginCreate({ kind: "plan" });
  const newRepeat =
    !currentSprint && board.composeCapable.some((machine) => inUsageScope(machine.id))
      ? () => beginCreate({ kind: "repeat" })
      : undefined;
  // A plan made while a sprint is shown lands in it on the sprint Host's next ingest; a task is
  // planned into it after its save, and a repeat never targets a sprint (K12).
  const sprintIntent =
    currentSprint && sprintBoard.supported && sprintBoard.coordinatorEnvironmentId
      ? { environmentId: sprintBoard.coordinatorEnvironmentId, sprintId: currentSprint.id }
      : undefined;
  const emptyTasks = (
    <TasksViewEmpty
      unreadable={unreadable}
      unavailableMachines={unavailableMachines}
      retrying={manualRefresh}
      hasVisibleTasks={visibleTasks.length > 0}
      narrowed={narrowed}
      onboarding={showOnboarding}
      createDisabled={createDisabled}
      epicDisabled={epicDisabled}
      onRetry={retryBoard}
      onReset={resetTaskFilters}
      onCreate={() => beginCreate()}
      onCreateEpic={newEpic}
      onCreateRepeat={newRepeat}
      emptySprint={
        section === "sprints" &&
        Boolean(currentSprint) &&
        !searchQuery.trim() &&
        statusFilter === "all" &&
        !countFilter &&
        machineFilter === "all" &&
        epicFilter === ALL_EPICS
      }
      onBacklog={showBacklog}
      onSprints={() => setSection("sprints")}
    />
  );

  return (
    <WorkflowsConnectionProvider headerNoticeOwned onRetry={retryBoard}>
      <Text
        as="div"
        tone="neutral"
        size="inherit"
        className="bycoda-tasks flex min-h-0 min-w-0 flex-1 flex-col"
      >
        {taskReveal && handledTaskReveal !== taskReveal.token ? (
          <Alert tone={board.pending ? "info" : "warning"}>
            {board.pending
              ? t("Loading task…")
              : t("This task is unavailable on its original machine and project.")}
          </Alert>
        ) : null}
        {jump.open && (section === "backlog" || section === "sprints") ? (
          <TaskQuickJump
            tasks={visibleTasks}
            epics={visibleEpics}
            sprints={jumpSprints}
            stewards={stewards.stewards}
            onClose={() => jump.setOpen(false)}
            onTask={(key) => {
              resetTaskFilters();
              setSection("backlog");
              openCard(key);
            }}
            onEpic={(key) => {
              resetTaskFilters();
              setSelectedKey(null);
              setSelectMode(false);
              setBulkSelection(new Set());
              setSection("backlog");
              setEpicFilter(key);
            }}
            onSprint={(id, envId) => {
              resetTaskFilters();
              setSelectedKey(null);
              if (envId && envId !== sprintBoard.coordinatorEnvironmentId)
                sprintBoard.setCoordinatorEnvironmentId(envId);
              setSprintFilter(id);
              setSection("sprints");
            }}
            onSteward={browseSuggestions}
          />
        ) : null}
        <TaskToolbar
          statusControl={
            filterCounts ? (
              <TaskStatusFilter
                counts={filterCounts}
                selected={
                  countFilter ??
                  (statusFilter === "todo" || statusFilter === "running"
                    ? `column:${statusFilter}`
                    : statusFilter)
                }
                onSelect={(status, filter) => {
                  setStatusFilter(status);
                  setCompactColumn("all");
                  setCountFilter(filter);
                }}
                incomplete={!boardIssue && scoped.some((task) => task.stale)}
                limits={scopedLimits}
                missingUsage={missingUsage}
                unreachableUsage={unreachableUsage}
                focusRef={countsRef}
              />
            ) : null
          }
          jumpRef={jump.trigger}
          onJump={() => {
            if (!bulkBusy) jump.setOpen(true);
          }}
          section={section}
          addSteward={
            stewardCapable.length
              ? { disabled: stewards.draft !== null, onCreate: stewards.begin }
              : undefined
          }
          onSection={selectSection}
          search={{
            visible: showTaskArea && (hasTasks || Boolean(searchQuery)),
            value: searchQuery,
            onChange: setSearchQuery,
          }}
          view={{
            visible: !showOnboarding && showTaskArea && !selectMode && (loading || !unreadable),
            list: listView,
            onList: setListView,
          }}
          newReviewNotes={newReviewNotes}
          scopeLabel={section !== "repeats" && section !== "crews" ? scopeLabel : undefined}
          filters={{
            visible:
              section !== "repeats" &&
              section !== "crews" &&
              (popoverFilterCount > 0 ||
                (!isSprintCatalog &&
                  (epicList.length > 0 || hasTasks || accessibleSprints.length > 0)) ||
                projectScopes.length > 1 ||
                machineOptions.length > 1),
            values: {
              project: projectFilter,
              status: showTaskArea ? undefined : statusFilter,
              machine: machineFilter,
              epic: epicFilter,
              sprint: sprintFilter,
              source: sourceFilter,
              crew: crewFilter,
            },
            showTaskFilters: !isSprintCatalog,
            showSprintFilter: section !== "sprints",
            crews: crewOptions,
            onSource: setSourceFilter,
            onCrew: setCrewFilter,
            activeCount: popoverFilterCount,
            machines: machineOptions,
            projects: projectScopeOptions({
              t,
              projectLabels: groupLabels,
              projectFilter,
              selectedProject,
              projectScopes,
              currentSprint,
              cwd,
            }),
            epics: epicList,
            sprints: accessibleSprints,
            onProject: (value) => {
              const project = projectScopes.find((entry) => entry.key === value);
              if (project && machineFilter !== "all" && project.machineId !== machineFilter)
                setMachineFilter("all");
              setProjectFilter(value);
            },
            onStatus: (value) => {
              setCountFilter(null);
              setStatusFilter(value);
            },
            onMachine: (value) => {
              setMachineFilter(value);
              if (
                value !== "all" &&
                projectFilter !== "all" &&
                selectedProject?.machineId !== value
              )
                setProjectFilter("all");
              const environment = machineOptions.find(
                (machine) => machine.id === value,
              )?.environmentId;
              if (
                selectedSprint &&
                environment &&
                !selectedSprint.projects.some((project) => project.environmentId === environment)
              )
                setSprintFilter("");
            },
            onEpic: setEpicFilter,
            onSprint: selectSprint,
            onReset: resetPopoverFilters,
          }}
          select={{
            visible: showTaskArea && visibleTasks.length > 0 && !selectMode,
            active: selectMode,
            disabled: bulkBusy,
            onToggle: toggleSelectMode,
          }}
          menu={{
            onPick: (id) => {
              if (id === "metrics") setMetricsOpen(true);
            },
          }}
          phase={boardDataState.phase}
          problem={
            problemMessage && !paneOwnsProblem && !onlySwitchedOff
              ? {
                  label:
                    boardIssue || hostStopped || !actionError
                      ? t("Connection issue")
                      : section === "repeats"
                        ? t("Steward action failed")
                        : t("Task action failed"),
                  message: problemMessage,
                  actionMessage: boardIssue ? actionMessage : null,
                  machines: problemMachines,
                  subject: sectionSubject,
                  details: technicalDetails,
                  updatedAt: boardDataState.updatedAt,
                  verifiedAt,
                  hostStopped,
                  retrying: manualRefresh,
                  retryFeedback,
                  onRetry: retryBoard,
                }
              : null
          }
          create={{
            visible: !showOnboarding && showTaskArea && (!unreadable || loading),
            disabled: createDisabled,
            onCreate: () => beginCreate(),
          }}
          epic={{ disabled: epicDisabled, onCreate: newEpic }}
          onCreateRepeat={newRepeat}
        />
        <TasksViewRecovery
          items={planningRecovery}
          retrying={retryingPlanning}
          onRetry={(item) => void retryPlanning(item)}
        />
        {selectMode && showTaskArea ? (
          <>
            <TaskBulkToolbar
              tasks={tasks}
              selected={bulkSelection}
              onSelect={setBulkSelection}
              disabled={acting !== null}
              onBusy={setBulkBusy}
              onUpdated={putTask}
              onDeleted={removeTask}
              onFinish={toggleSelectMode}
              onError={setError}
            />
            <SprintPlanningControls
              layout="bar"
              board={accessibleSprintBoard}
              tasks={tasks.filter((task) => bulkSelection.has(bulkTaskKey(task)))}
              disabled={bulkBusy || acting !== null}
            />
          </>
        ) : null}
        {confirmDialog}
        {metricsOpen ? (
          <TaskMetricsDialog tasks={tasks} onClose={() => setMetricsOpen(false)} />
        ) : null}
        {sessionPreview ? (
          <TaskSessionSheet
            key={`${sessionPreview.machineId}:${sessionPreview.sessionId}`}
            target={sessionPreview}
            onClose={() => setSessionPreview(null)}
            onOpen={onOpenBackgroundSession}
          />
        ) : null}
        {dailyNotice ? (
          <Alert
            tone="warning"
            className="mx-3 mt-3 shrink-0"
            action={{ label: t("Manage models"), onClick: () => openModelsSettings("order") }}
          >
            {dailyNotice}
          </Alert>
        ) : null}
        {draft ? (
          <TasksViewDraftDialog
            draft={draft}
            // Work made while a sprint is shown goes into it, so only its projects are offered.
            recents={draft.id ? recents : sprintProjectRecents(recents, currentSprint)}
            machines={machines}
            unavailableMachines={problemMachines}
            todoCapable={todoCapable}
            saving={saving}
            notice={error}
            sprintName={currentSprint?.name}
            sprintIntent={sprintIntent}
            choice={
              draft.id || creationChoice === "task"
                ? undefined
                : creationChoice === "repeat"
                  ? { when: "repeat" }
                  : { shape: "plan" }
            }
            onClose={() => {
              keepCreateDraft();
              setDraftState(null);
            }}
            onCancel={() => {
              if (!draft.id) dropCreateDraft();
              setDraftState(null);
            }}
            onDraftChange={(next) => {
              if (!next.id) openCreateDraft.current = next;
            }}
            onSave={(mode, saved) => onSave(mode, saved)}
            onComposed={(result, composed) => {
              dropCreateDraft();
              setDraftState(null);
              setError(null);
              refresh().catch(reportError);
              if (result.kind === "automation") {
                if (result.automationTarget && onOpenAutomation)
                  onOpenAutomation({ ...result.automationTarget, resetFilters: true });
                else showRepeats(true);
                return;
              }
              const machineId = resolveTaskMachineId(machines, composed.cwd, composed.machineId);
              if (result.kind === "goal" && machineId) {
                const targetMachine = machines.find((entry) => entry.id === machineId);
                if (currentSprint && sprintBoard.supported && targetMachine?.environmentId) {
                  void sprintBoard
                    .setEpicContext(targetMachine.environmentId, result.id, currentSprint.id)
                    .catch((reason: unknown) =>
                      addPlanningRecovery({
                        id: `epic:${machineId}:${result.id}`,
                        title: composed.title || composed.prompt.slice(0, 60),
                        sprintId: currentSprint.id,
                        reason: presentRemoteError(reason, { explicit: true }),
                        epic: { environmentId: targetMachine.environmentId, epicId: result.id },
                      }),
                    );
                }
                setSection("backlog");
                setEpicFilter(epicKey(machineId, result.id));
              }
            }}
          />
        ) : null}
        {epics.editing ? (
          <EpicEditDialog
            key={epicKey(epics.editing.machineId, epics.editing.id)}
            epics={epics}
            recents={recents}
            machines={machines}
            saving={saving}
          />
        ) : null}
        {workspaceReview ? (
          <WorkspaceReview
            workspace={workspaceReview.workspace}
            context={{ cwd: workspaceReview.cwd }}
            onClose={() => setWorkspaceReview(null)}
            onWorkspaceChange={(workspace) => {
              setWorkspaceReview((current) => (current ? { ...current, workspace } : null));
              void refresh().catch((reason) => reportError(reason));
            }}
          />
        ) : null}
        {repeatTask ? (
          <RepeatRecipeDialog task={repeatTask} onClose={() => setRepeatTask(null)} />
        ) : null}
        {sprintTask ? (
          <Modal title={t("Add to sprint")} size="sm" onClose={() => setSprintTask(null)}>
            <SprintPlanningControls board={accessibleSprintBoard} tasks={[sprintTask]} />
          </Modal>
        ) : null}
        {sprintEpic ? (
          <Modal title={t("Add to sprint")} size="sm" onClose={() => setSprintEpic(null)}>
            <SprintEpicControl
              board={accessibleSprintBoard}
              environmentId={sprintEpic.environmentId}
              epicId={sprintEpic.epic.id}
              onSaved={() => setSprintEpic(null)}
            />
          </Modal>
        ) : null}
        {deliveryTask ? (
          <TaskDeliveryDialog
            task={deliveryTask}
            machine={machines.find((machine) => machine.id === deliveryTask.machineId)}
            workspace={deliveryWorkspace}
            acting={Boolean(acting)}
            busy={deliveryBusy}
            valid={deliveryValid}
            notice={error}
            onChange={setDeliveryWorkspace}
            onBusyChange={setDeliveryBusy}
            onChecksChange={patchDeliveryChecks}
            onClose={() => setDeliveryTask(null)}
            onSave={() =>
              void act(
                deliveryTask,
                () => retargetTask(deliveryTask, deliveryWorkspace),
                (saved) => {
                  putTask(saved);
                  setDeliveryTask(null);
                },
              )
            }
          />
        ) : null}
        {/* Retained while hidden, so an open automation draft survives a tab switch. */}
        <ToolPanel active={section === "repeats"}>
          <StewardsSection
            stewards={stewards}
            capable={stewardCapable}
            recents={recents}
            saving={saving}
            acting={acting}
            now={now}
            onBrowseSuggestions={browseSuggestions}
          />
          <WorkflowsStewardsProvider
            shownStewardIds={
              new Set(stewards.stewards.map((steward) => `${steward.machineId}:${steward.id}`))
            }
          >
            {repeats}
          </WorkflowsStewardsProvider>
        </ToolPanel>
        <ToolPanel active={section === "crews"}>{crews}</ToolPanel>
        {currentSprint && outsideSprint > 0 ? (
          <InlineMessage tone="warning">
            {t("Epic tasks outside this sprint's projects stay in the backlog: {p0}", {
              p0: formatNumber(outsideSprint),
            })}
          </InlineMessage>
        ) : null}
        {section === "sprints" ? (
          <SprintManagement
            board={accessibleSprintBoard}
            projects={sprintProjects}
            selectedId={sprintFilter}
            onSelect={(id, sprint) => {
              selectSprint(id, sprint);
              setSection("sprints");
            }}
            projectKey={selectedProject?.key}
            environmentId={
              machineOptions.find((machine) => machine.id === machineFilter)?.environmentId
            }
            unavailableMachines={problemMachines}
          />
        ) : null}
        {showTaskArea ? (
          <div className="@container/task-area task-board-area flex min-h-0 min-w-0 flex-1 overflow-hidden">
            <EpicSessionsDialog epics={epics} tasks={visibleTasks} onOpenSession={onOpenSession} />
            {!loading && (listView || selectMode) && (tasks.length || listedEpics.length) ? (
              <div
                ref={boardRef}
                className={`flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-4${selected ? " @max-[640px]/task-area:hidden" : ""}`}
              >
                <TaskList
                  selectedFilter={countFilter}
                  stateKey={`${viewStateKey}:list:${projectFilter}:${sprintFilter}:${section}:${statusFilter}:${countFilter ?? ""}`}
                  tasks={tasks}
                  epics={listedEpics}
                  epicTasks={(epic) => epicTasks(epic, visibleTasks)}
                  renderEpic={(epic, state) => (
                    <EpicItem
                      layout="row"
                      {...state}
                      epic={epic}
                      epics={epics}
                      tasks={storedTasks}
                      acting={acting}
                      {...epicSprintProps(epic)}
                      onOpenTask={(task) => openCard(`${task.machineId}:${task.id}`)}
                    />
                  )}
                  sprintNotice={sprintNotice}
                  selection={selectMode}
                  selected={bulkSelection}
                  activeKey={selectedKey}
                  disabled={bulkBusy}
                  planningLabel={planningLabel}
                  actionsFor={cardActions}
                  now={now}
                  onToggle={(task, checked) =>
                    setBulkSelection((current) => {
                      const next = new Set(current);
                      if (checked) next.add(bulkTaskKey(task));
                      else next.delete(bulkTaskKey(task));
                      return next;
                    })
                  }
                  onOpen={(task) => openCard(`${task.machineId}:${task.id}`)}
                  onRetry={(task) => onMove(task, "queued")}
                />
              </div>
            ) : (
              <ScrollArea
                ref={boardRef}
                axis="both"
                scrollbar="always"
                gutter="stable"
                className={`min-h-0 min-w-0 flex-1 overscroll-none p-4${selected ? " @max-[640px]/task-area:hidden" : ""}${
                  loading || (tasks.length === 0 && listedEpics.length === 0)
                    ? " flex flex-col"
                    : ""
                }`}
              >
                {loading ? (
                  listView || selectMode ? (
                    <SkeletonList
                      rows={6}
                      groups={2}
                      heading
                      leading="icon"
                      trailing="text"
                      label={t("Loading tasks")}
                    />
                  ) : (
                    <Skeleton
                      label={t("Loading tasks")}
                      className="h-full"
                      placeholder={
                        <div className="task-board-columns">
                          {[2, 3, 2, 1].map((cardCount, laneIndex) => (
                            <section
                              key={laneIndex}
                              data-compact-selected={laneIndex === 0 ? "" : undefined}
                              {...surfaceAttributes(
                                { radius: "card" },
                                "bycoda-task-column flex min-h-0 min-w-0 flex-col",
                              )}
                            >
                              <div
                                {...surfaceAttributes(
                                  { frame: "pane", edge: "block-end" },
                                  "task-lane-heading flex shrink-0 items-center gap-2 px-3 py-2.5",
                                )}
                              >
                                <SkeletonBar shape="pill" width="0.5rem" height="0.5rem" />
                                <SkeletonBar width="5rem" height="0.75rem" />
                              </div>
                              <ul>
                                {Array.from({ length: cardCount }, (_, cardIndex) => (
                                  <li key={cardIndex}>
                                    <Surface
                                      variant="canvas"
                                      frame="card"
                                      radius="card"
                                      padding="sm"
                                    >
                                      <div className="grid gap-2">
                                        <SkeletonBar width="78%" height="0.75rem" />
                                        <SkeletonBar width="54%" height="0.625rem" />
                                      </div>
                                    </Surface>
                                  </li>
                                ))}
                              </ul>
                            </section>
                          ))}
                        </div>
                      }
                    />
                  )
                ) : listView || selectMode ? (
                  emptyTasks
                ) : (
                  <TaskBoardColumns
                    tasks={tasks}
                    visibleTasks={tasks}
                    columns={boardIndexes.columns}
                    orders={boardIndexes.orders}
                    compactColumn={compactColumn}
                    onCompactColumnChange={setCompactColumn}
                    now={now}
                    acting={acting}
                    bulkBusy={bulkBusy}
                    selectedKey={selectedKey}
                    openingSessions={openingSessions}
                    taskContext={taskContext}
                    planningLabel={planningLabel}
                    actionsFor={cardActions}
                    onOpen={openCard}
                    onTaskDrop={onTaskDrop}
                    empty={emptyTasks}
                    epics={listedEpics}
                    renderEpic={renderEpicCard}
                  />
                )}
              </ScrollArea>
            )}
            {selected ? (
              <TaskDetail
                key={`${selected.machineId}:${selected.id}`}
                task={selected}
                now={now}
                {...detailContext(selected)}
                onOpenAutomation={
                  onOpenAutomation && taskAutomationTarget(selected, machines)
                    ? () => onOpenAutomation(taskAutomationTarget(selected, machines)!)
                    : undefined
                }
                onOpenCrewRun={
                  taskCrewRunTarget(selected, machines)
                    ? () => openCrewsPageAt(taskCrewRunTarget(selected, machines)!)
                    : undefined
                }
                {...actionsFor(selected)}
                onClose={() => setSelectedKey(null)}
                onSaveDetails={(title, prompt) => onSaveDetails(selected, title, prompt)}
                planning={
                  <SprintPlanningControls
                    board={accessibleSprintBoard}
                    tasks={[selected]}
                    onOpenSprint={(id) => {
                      resetTaskFilters();
                      setSprintFilter(id);
                      setSelectedKey(null);
                      setSection("sprints");
                    }}
                  />
                }
                assignments={crewAssignments(selected, storedTasks)}
                onOpenTask={(task) => openCard(`${task.machineId}:${task.id}`)}
              />
            ) : null}
          </div>
        ) : null}
      </Text>
    </WorkflowsConnectionProvider>
  );
}
