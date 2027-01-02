import { useQueryClient } from "@tanstack/react-query";
import { useDeferredValue, useEffect, useEffectEvent, useRef, useState } from "react";
import { useQueryVisible } from "../../../shared/hooks/useQueryVisible";
import { useRetainedState } from "../../../shared/hooks/useRetainedState";
import { t, useLocale } from "../../../shared/i18n";
import { projectKey, projectName } from "../../../shared/lib/paths";
import { SESSION_WORK_CAPABILITY } from "../../../shared/model/host-contracts/work-draft";
import { InlineMessage } from "../../../shared/ui/InlineError";
import { Button } from "../../../shared/ui/Button";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { FailureState } from "../../../shared/ui/FailureState";
import { useConnectionErrorShownCentrally } from "../../../shared/ui/connectionErrorGate";
import { ArrowLeft, Search, WandSparkles, Plus } from "../../../shared/ui/icons";
import { Surface, surfaceAttributes } from "../../../shared/ui/Surface";
import { Skeleton, SkeletonBar } from "../../../shared/ui/Skeleton";
import { Text } from "../../../shared/ui/Text";
import { useConfirm } from "../../../shared/ui/ConfirmDialog";
import type { RemoteMachine } from "../../connections/model/protocol";
import { HostModelSource } from "../../connections/ui/HostModelSource";
import { presentRemoteError } from "../../connections/public/remoteFailure";
import { useLockSnapshot } from "../../group-lock/hooks/useGroupLock";
import { isProjectLockedIn } from "../../group-lock/public/lockState";
import { looksLikeProject, type RecentProject } from "../../projects/model/recents";
import type { QuickLaunch } from "../../quick-composer/model/quickComposer";
import type { BackgroundSessionTarget } from "../../tasks/model/backgroundSession";
import {
  useWorkflowsConnectionHeader,
  WorkConnectionNotice,
} from "../../tasks/public/WorkConnectionNotice";
import { WorkStart } from "../../tasks/public/WorkStart";
import { loadTabGroupLabels, resolveTabGroupLabel } from "../../workspace/model/tabGroups";
import { useAutomationActions } from "../hooks/useAutomationActions";
import { useAutomationDraftStart } from "../hooks/useAutomationDraftStart";
import { useAutomationHistory } from "../hooks/useAutomationHistory";
import { useHostAutomations } from "../hooks/useHostAutomations";
import { assistantAutomationSelection } from "../model/assistantAutomationSelection";
import { automationKey, automationSelection } from "../model/automationKey";
import { draftFromAutomation, type Automation, type AutomationDraft } from "../model/automations";
import { backgroundMachineFor } from "../model/hostAutomationClient";
import { HOST_AUTOMATION_DECISION_GUARD } from "../model/hostAutomations";
import { AutomationAssistant } from "./AutomationAssistant";
import { AutomationEditor } from "./AutomationEditor";
import { HostRepeatDetail } from "./HostRepeatDetail";
import { AutomationFilter } from "./AutomationFilter";
import { AutomationList } from "./AutomationList";
import { useHostCapabilities } from "./useHostCapabilities";
import { useWorkflowsShownStewards } from "./workflowsStewardsContext";
import "./automations.css";

import { buildAutomationOverview } from "../model/automationOverview";
import { useAutomationQuickJump } from "../hooks/useAutomationQuickJump";
import { AutomationOverview } from "./AutomationOverview";
import { AutomationCommandDialog } from "./AutomationCommandDialog";
import { AutomationInspector } from "./AutomationInspector";

export type AutomationEpicRevealTarget = {
  machineId: string;
  environmentId?: string;
  projectId?: string;
  cwd: string;
  epicId: string;
};

type Props = {
  revealAutomation?: import("../../assistant/model/assistantAutomationReveal").AssistantAutomationReveal;
  cwd?: string;
  recents: RecentProject[];
  onLaunchAssistant?: (launch: QuickLaunch, deliveryId: string) => Promise<unknown>;
  onOpenTask?: (
    target: import("../../tasks/model/taskReveal").TaskRevealTarget,
  ) => void | Promise<void>;
  onOpenEpic?: (target: AutomationEpicRevealTarget) => void | Promise<void>;
  onOpenSession: (sessionId: string) => void | Promise<void>;
  /** Opens a session a machine's host ran for a background automation. */
  onOpenBackgroundSession: (target: BackgroundSessionTarget) => void | Promise<void>;
};

/** The automation list and editor shown in Work. */
export function AutomationsView({
  revealAutomation,
  cwd,
  recents,
  onLaunchAssistant,
  onOpenSession,
  onOpenBackgroundSession,
  onOpenTask,
  onOpenEpic,
}: Props) {
  useLocale();
  return (
    <Text
      as="div"
      size="inherit"
      tone="neutral"
      role="region"
      aria-label={t("Automations")}
      data-app-automations
      className="flex min-h-0 min-w-0 flex-1 flex-col [container-type:inline-size] [container-name:automations]"
    >
      <AutomationsContent
        revealAutomation={revealAutomation}
        cwd={cwd}
        recents={recents}
        onOpenSession={onOpenSession}
        onOpenBackgroundSession={onOpenBackgroundSession}
        onOpenTask={onOpenTask}
        onOpenEpic={onOpenEpic}
        onLaunchAssistant={onLaunchAssistant}
      />
    </Text>
  );
}

function AutomationsContent({
  revealAutomation,
  cwd,
  recents,
  onOpenSession,
  onOpenBackgroundSession,
  onOpenTask,
  onOpenEpic,
  onLaunchAssistant,
}: Pick<
  Props,
  | "revealAutomation"
  | "cwd"
  | "recents"
  | "onOpenSession"
  | "onOpenBackgroundSession"
  | "onOpenTask"
  | "onOpenEpic"
  | "onLaunchAssistant"
>) {
  useLocale();
  const queryClient = useQueryClient();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const queryVisible = useQueryVisible();
  const { headerNoticeOwned } = useWorkflowsConnectionHeader();
  const shownStewardIds = useWorkflowsShownStewards();
  // Automations aimed at a project in a locked group are not listed.
  const lock = useLockSnapshot();
  // Automations that machines' hosts run on their own, this computer's included.
  const host = useHostAutomations(queryVisible);
  const { machines, machineIssues, automations: hostAutomations, refresh: refreshHost } = host;
  const viewStateKey = `automations:${cwd ? projectKey(cwd) : "global"}`;
  const [storedSelectedId, setSelectedId] = useRetainedState<string | null>(
    `${viewStateKey}:selected`,
    null,
  );
  const [query, setQuery] = useRetainedState(`${viewStateKey}:query`, "");
  const [storedStatus, setStatusFilter] = useRetainedState(`${viewStateKey}:status`, "all");
  const [projectFilter, setProjectFilter] = useRetainedState(`${viewStateKey}:project`, "all");
  const [assistantOpen, setAssistantOpen] = useState(false);
  const deferredQuery = useDeferredValue(query);
  const [draft, setDraft] = useRetainedState<AutomationDraft | null>(`${viewStateKey}:draft`, null);
  const [compactListOpen, setCompactListOpen] = useState(() => !draft);
  const [groupLabels] = useState(loadTabGroupLabels);
  const visibleHostAutomations = shownStewardIds.size
    ? hostAutomations.filter((row) => {
        if (row.hostTemplate?.kind !== "project-scan" || !row.host) return true;
        const stewardKey = `${row.host.machineId}:${row.hostTemplate.sourceStewardId}`;
        if (!shownStewardIds.has(stewardKey)) return true;
        const key = automationKey(row);
        return key === storedSelectedId || revealAutomation?.id === row.id;
      })
    : hostAutomations;
  const {
    unlocked: automations,
    counts,
    visible,
    statusFilter,
  } = buildAutomationOverview(visibleHostAutomations, {
    lock,
    query: deferredQuery,
    projectFilter,
    statusFilter: storedStatus,
    groupLabels,
  });
  const hasMachineIssues = machineIssues.length > 0;
  const loading = !automations.length && !host.loaded && !host.error && !hasMachineIssues;
  const paused = loading && !queryVisible && !host.fetching;
  const projects = new Map(
    automations.map(({ cwd }) => [
      projectKey(cwd),
      cwd ? resolveTabGroupLabel(projectKey(cwd), groupLabels, projectName(cwd)) : t("General"),
    ]),
  );

  // An orphaned edit (its automation left the list) is kept as a new automation.
  const { selectedId, orphaned: orphanDraft } = automationSelection(
    automations,
    storedSelectedId,
    draft,
    host.loaded,
  );
  const history = useAutomationHistory({
    selectedId,
    target: automations.find((entry) => automationKey(entry) === selectedId),
    enabled: queryVisible,
  });

  const selected = automations.find((entry) => automationKey(entry) === selectedId) ?? null;

  const {
    saving,
    savingRef,
    running,
    stoppingRunId,
    deleting,
    toggling,
    actionError,
    actionErrorTitle,
    setActionError,
    onSave,
    onRun,
    onStopRun,
    onDecide,
    onDelete,
    onToggle,
    confirmDiscard,
  } = useAutomationActions({
    machines,
    confirmSaved: host.confirmSaved,
    confirmDeleted: host.confirmDeleted,
    refreshHost,
    onRefreshRuns: () => void queryClient.invalidateQueries({ queryKey: ["automations", "runs"] }),
    onInvalidateStewards: () => void queryClient.invalidateQueries({ queryKey: ["task-board"] }),
    selected,
    selectedId,
    runs: history.runs,
    errorStamp: host.automations
      .map(
        (row) =>
          `${automationKey(row)}:${row.updatedAt}:${row.enabled ? 1 : 0}:${row.lastRunStatus ?? ""}:${row.host?.stale ? 1 : 0}`,
      )
      .join("|"),
    confirm,
    setDraft,
    setSelectedId,
  });
  const { beginBlank } = useAutomationDraftStart({
    cwd,
    recents,
    selected,
    savingRef,
    setDraft,
  });
  // Collection failures block first use; one offline machine only makes its own data unknown.
  // The central connection notice already explains machines that did not answer.
  const unreachableShownCentrally = useConnectionErrorShownCentrally(host.unreachableDetail);
  const readFailed = !!host.error;
  const error = actionError;

  const editorDraft =
    draft && orphanDraft
      ? { ...draft, id: undefined }
      : (draft ?? (selected ? draftFromAutomation(selected) : null));
  const machine = editorDraft ? editorMachine(machines, selected, editorDraft) : undefined;
  // A saved project Host automation is edited in the work composer; recipes and General (room)
  // automations keep the automation editor until the composer holds steps and no project.
  const composerEdit =
    !draft &&
    !!editorDraft?.id &&
    editorDraft.runInBackground &&
    looksLikeProject(editorDraft.cwd) &&
    !editorDraft.workRecipe;
  const deleteDisabled =
    saving ||
    !!deleting ||
    (!!editorDraft?.id && selectedId === running) ||
    selected?.lastRunStatus === "running" ||
    selected?.lastRunStatus === "pending" ||
    history.runs.some((run) => run.status === "running" || run.status === "pending");
  const taskOpener = (target: Automation | null) =>
    target?.host && onOpenTask
      ? async (taskId: string) => {
          try {
            await onOpenTask({
              machineId: target.host!.machineId,
              environmentId: target.host!.environmentId,
              projectId: target.host!.projectId,
              cwd: target.cwd,
              taskId,
            });
          } catch (reason) {
            setActionError(
              presentRemoteError(reason, { explicit: true }),
              t("Could not open the task."),
            );
          }
        }
      : undefined;
  const epicOpener = (target: Automation | null) =>
    target?.host && onOpenEpic
      ? async (epicId: string) => {
          try {
            await onOpenEpic({
              machineId: target.host!.machineId,
              environmentId: target.host!.environmentId,
              projectId: target.host!.projectId,
              cwd: target.cwd,
              epicId,
            });
          } catch (reason) {
            setActionError(
              presentRemoteError(reason, { explicit: true }),
              t("Could not open the epic."),
            );
          }
        }
      : undefined;
  const openSessionFor = async (target: Automation | null, sessionId: string) => {
    try {
      if (target?.host)
        await onOpenBackgroundSession({
          machineId: target.host.machineId,
          cwd: target.cwd,
          projectId: target.host.projectId,
          sessionId,
        });
      else await onOpenSession(sessionId);
    } catch (reason: unknown) {
      setActionError(
        presentRemoteError(reason, { explicit: true }),
        t("Could not open this session."),
      );
    }
  };
  const openRunTask = taskOpener(selected);
  const openRunEpic = epicOpener(selected);
  const openRunSession = (sessionId: string) =>
    openSessionFor(editorDraft?.id ? selected : null, sessionId);
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const inspected = hostAutomations.find((row) => automationKey(row) === inspectedId);
  const selectedMachine = selected?.host
    ? machines.find((entry) => entry.id === selected.host!.machineId)
    : undefined;
  const selectedCaps = useHostCapabilities(selectedMachine);
  const selectedKnownCaps =
    (selected?.host ? host.capabilitiesByMachine.get(selected.host.machineId) : undefined) ??
    selectedCaps.data;
  const selectedCanStopRun = Boolean(
    selected?.host && !selected.host.stale && selectedKnownCaps?.includes(SESSION_WORK_CAPABILITY),
  );
  const selectedDecisionGuarded = Boolean(
    selectedKnownCaps?.includes(HOST_AUTOMATION_DECISION_GUARD),
  );
  const inspectedMachine = inspected?.host
    ? machines.find((entry) => entry.id === inspected.host!.machineId)
    : undefined;
  const inspectedCaps = useHostCapabilities(inspectedMachine);
  const inspectedKnownCaps =
    (inspected?.host ? host.capabilitiesByMachine.get(inspected.host.machineId) : undefined) ??
    inspectedCaps.data;
  const inspectedCanStopRun = Boolean(
    inspected?.host &&
    !inspected.host.stale &&
    inspectedKnownCaps?.includes(SESSION_WORK_CAPABILITY),
  );
  const [commandOpen, setCommandOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  useAutomationQuickJump({
    containerRef,
    open: commandOpen,
    enabled: queryVisible && automations.length > 0,
    onToggle: setCommandOpen,
  });
  const hasAutomations = automations.length > 0;
  const showList = (!paused && loading) || hasAutomations;
  const filtered = !!query.trim() || statusFilter !== "all" || projectFilter !== "all";
  const clearFilters = () => {
    setQuery("");
    setStatusFilter("all");
    setProjectFilter("all");
  };
  const [revealStatus, setRevealStatus] = useState<"" | "draft" | "filter" | "unavailable">("");
  // A Host repeat open in the work composer is an unsaved draft too.
  const [repeatEditingId, setRepeatEditingId] = useState<string | null>(null);
  const repeatEditing = selectedId !== null && repeatEditingId === selectedId;
  const holdsDraft = draft != null || (repeatEditing && composerEdit);
  async function openAutomation(automation: Automation, edit: boolean) {
    if (savingRef.current || (holdsDraft && !(await confirmDiscard()))) return;
    setDraft(null);
    setSelectedId(automationKey(automation));
    setRepeatEditingId(edit ? automationKey(automation) : null);
    setCompactListOpen(false);
  }
  const revealAttempt = useRef<number | undefined>(undefined);
  const revealDone = useRef<number | undefined>(undefined);
  function applyReveal(resetFilters = false, refreshMissing = true) {
    if (!revealAutomation || revealDone.current === revealAutomation.token) return;
    if (holdsDraft || savingRef.current) {
      setRevealStatus("draft");
      return;
    }
    const target = assistantAutomationSelection(
      revealAutomation,
      automations,
      (path) =>
        recents.some((project) => projectKey(project.path) === projectKey(path)) &&
        !isProjectLockedIn(lock, path),
    );
    if (!target) {
      setRevealStatus("unavailable");
      if (refreshMissing && queryVisible) void refreshHost();
      return;
    }
    const clearForTarget = resetFilters || revealAutomation.resetFilters;
    if (!clearForTarget && !visible.some((row) => automationKey(row) === automationKey(target))) {
      setRevealStatus("filter");
      return;
    }
    if (clearForTarget) clearFilters();
    setRepeatEditingId(null);
    setSelectedId(automationKey(target));
    setCompactListOpen(false);
    revealDone.current = revealAutomation.token;
    setRevealStatus("");
  }
  const revealToken = revealAutomation?.token;
  const syncReveal = useEffectEvent((refreshMissing: boolean) =>
    applyReveal(false, refreshMissing),
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Reconcile assistant navigation with Host rows and project access without replaying on draft edits.
  useEffect(() => {
    if (revealToken === undefined || !host.loaded || revealDone.current === revealToken) return;
    const refreshMissing = revealAttempt.current !== revealToken;
    revealAttempt.current = revealToken;
    syncReveal(refreshMissing);
  }, [revealToken, host.loaded, hostAutomations, lock, recents]);

  const beginNew = async () => {
    if (savingRef.current || (holdsDraft && !(await confirmDiscard()))) return;
    setRepeatEditingId(null);
    beginBlank();
    setCompactListOpen(false);
  };
  const showListControls = hasAutomations && (!compactListOpen || holdsDraft);
  const showFilter = hasAutomations;
  const creating = editorDraft != null && !editorDraft.id;
  const assistantAction = onLaunchAssistant ? (
    <Button
      type="button"
      variant="ghost"
      aria-label={t("AI assistant")}
      aria-haspopup="dialog"
      startIcon={<WandSparkles className="icon-sm" strokeWidth={1.5} />}
      onClick={() => setAssistantOpen(true)}
    >
      <span className="automation-wide-only">{t("AI assistant")}</span>
    </Button>
  ) : null;
  // A new draft is already the editor; with no automations the empty page offers the start.
  const showCreate = hasAutomations && !creating;
  const headerAssistant = creating ? null : assistantAction;
  const showHeader = hasAutomations || showListControls;
  const allMachinesUnavailable = !hasAutomations && machines.length === 0 && hasMachineIssues;
  const inlineConnectionNotice =
    hasMachineIssues && !unreachableShownCentrally ? (
      <WorkConnectionNotice
        className="shrink-0 px-2 py-1"
        variant="inline"
        subject="automations"
        machines={machineIssues}
        onRetry={queryVisible ? () => void refreshHost(true) : undefined}
        retrying={host.fetching}
      />
    ) : null;
  const showTopConnectionNotice = !headerNoticeOwned && (hasAutomations || machines.length > 0);
  const errorOwnedByModal = (creating && Boolean(editorDraft)) || (repeatEditing && composerEdit);

  return (
    <Text
      as="div"
      size="inherit"
      tone="neutral"
      className="automation-layout flex min-h-0 min-w-0 flex-1 flex-col"
      data-list-open={(hasAutomations && compactListOpen) || undefined}
    >
      {confirmDialog}
      {commandOpen && (
        <AutomationCommandDialog
          automations={automations}
          groupLabels={groupLabels}
          counts={counts}
          statusFilter={statusFilter}
          onSelectAutomation={(row) => void openAutomation(row, false)}
          onSelectStatus={(status) => {
            setStatusFilter(status);
            setCompactListOpen(true);
          }}
          onNewAutomation={() => void beginNew()}
          onClose={() => setCommandOpen(false)}
        />
      )}
      {inspected && (
        <AutomationInspector
          key={inspectedId}
          automation={inspected}
          projectLabel={projects.get(projectKey(inspected.cwd)) ?? ""}
          isSelected={inspectedId === selectedId}
          selectedRuns={history.runs}
          selectedRunsLoading={history.loading}
          selectedRunsError={history.error}
          onRefreshSelectedRuns={history.refresh}
          queryVisible={queryVisible}
          running={running === inspectedId}
          disabled={
            saving ||
            !!running ||
            deleting === inspectedId ||
            toggling.has(automationKey(inspected))
          }
          hasDraft={holdsDraft && inspectedId === selectedId}
          canStopRun={inspectedCanStopRun}
          stoppingRunId={stoppingRunId}
          onClose={() => setInspectedId(null)}
          onRun={(row) => void onRun(row)}
          onStopRun={(row, runId) => void onStopRun(row, runId)}
          onEdit={(row) => {
            setInspectedId(null);
            void openAutomation(row, true);
          }}
          onOpenSession={openSessionFor}
          onOpenTask={onOpenTask && inspected.host ? (row, id) => taskOpener(row)?.(id) : undefined}
          onOpenEpic={onOpenEpic && inspected.host ? (row, id) => epicOpener(row)?.(id) : undefined}
        />
      )}
      {revealStatus && revealAutomation && (
        <InlineMessage
          tone="warning"
          inset="row"
          action={{
            label: revealStatus === "filter" ? t("Reset filters") : t("Retry"),
            onClick: () => applyReveal(revealStatus === "filter"),
            disabled: saving || holdsDraft,
            disabledReason: holdsDraft
              ? t(
                  "Keep or close your current automation draft before opening the requested automation.",
                )
              : undefined,
            pending: saving,
          }}
          secondaryAction={{
            label: t("Dismiss"),
            onClick: () => {
              revealDone.current = revealAutomation.token;
              setRevealStatus("");
            },
          }}
        >
          {revealStatus === "draft"
            ? t(
                "Keep or close your current automation draft before opening the requested automation.",
              )
            : revealStatus === "filter"
              ? t("The requested automation is hidden by your filters.")
              : t("The linked automation is unavailable on its original computer.")}
        </InlineMessage>
      )}
      {assistantOpen && onLaunchAssistant ? (
        <AutomationAssistant
          cwd={cwd}
          recents={recents}
          stateKey={`${viewStateKey}:assistant`}
          onClose={() => setAssistantOpen(false)}
          onLaunch={onLaunchAssistant}
        />
      ) : null}
      {showHeader ? (
        <div
          {...surfaceAttributes(
            { frame: "pane", edge: "block-end" },
            "automation-page-header flex shrink-0 flex-wrap items-center gap-2 px-3 py-2",
          )}
        >
          {showListControls ? (
            <div className="automation-compact-navigation">
              <Button
                variant="ghost"
                aria-label={compactListOpen ? undefined : t("Show automation list")}
                startIcon={compactListOpen ? undefined : <ArrowLeft className="icon-sm" />}
                onClick={() => setCompactListOpen((open) => !open)}
              >
                {compactListOpen ? t("Details") : t("Automations")}
              </Button>
            </div>
          ) : null}
          {showFilter ? (
            <div className="automation-list-filter">
              <AutomationFilter
                query={query}
                status={statusFilter}
                project={projectFilter}
                projects={projects}
                onQueryChange={setQuery}
                onProjectChange={setProjectFilter}
                onReset={revealAutomation && revealStatus === "filter" ? undefined : clearFilters}
              />
            </div>
          ) : null}
          <span className="flex-1" />
          {hasAutomations && (
            <Button
              variant="chip"
              aria-haspopup="dialog"
              startIcon={<Search className="icon-sm" />}
              onClick={() => setCommandOpen(true)}
            >
              {t("Search")}
            </Button>
          )}
          {headerAssistant}
          {showCreate ? (
            <Button
              variant="primary"
              aria-label={t("New automation")}
              startIcon={<Plus className="icon-sm" strokeWidth={1.5} />}
              onClick={() => void beginNew()}
            >
              {t("New automation")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {showTopConnectionNotice ? inlineConnectionNotice : null}
      {hasAutomations && (
        <AutomationOverview
          counts={counts}
          statusFilter={statusFilter}
          onStatusChange={setStatusFilter}
        />
      )}
      <div ref={containerRef} className="automation-body flex min-h-0 min-w-0 flex-1">
        {showList ? (
          <AutomationList
            automations={visible}
            loading={loading}
            filtered={filtered}
            selectedId={draft && !draft.id ? null : selectedId}
            groupLabels={groupLabels}
            isPending={(automation) =>
              toggling.has(automationKey(automation)) || deleting === automationKey(automation)
            }
            isDisabled={(automation) => saving || running === automationKey(automation)}
            runningId={running}
            dirtyId={draft?.id ? selectedId : null}
            onInspect={(row) => setInspectedId(automationKey(row))}
            onSelect={(automation) => void openAutomation(automation, false)}
            onEdit={(automation) => void openAutomation(automation, true)}
            onToggle={(automation, enabled) => void onToggle(automation, enabled)}
            onRun={(automation) => void onRun(automation)}
          />
        ) : null}

        <main className="automation-workspace flex min-h-0 min-w-0 flex-1 flex-col">
          {error && !errorOwnedByModal ? (
            <ErrorNotice
              className="mx-3 mt-1 mb-2 shrink-0"
              title={actionErrorTitle ?? t("Automation action failed.")}
              detail={error}
            />
          ) : null}
          {paused && !editorDraft ? (
            <EmptyState
              title={t("Automations")}
              description={t("Focus this window to load automations.")}
              showDescription
              illustration="chat-empty"
            />
          ) : loading && !editorDraft ? (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <div className="automation-content automation-editor">
                <Skeleton
                  label={t("Loading…")}
                  placeholder={
                    <div className="grid w-full gap-3">
                      <SkeletonBar width="42%" height="1.5rem" />
                      <Surface variant="card" frame="card" radius="card" padding="md">
                        <div className="grid gap-2.5">
                          <SkeletonBar width="88%" />
                          <SkeletonBar width="74%" />
                          <SkeletonBar width="60%" />
                          <SkeletonBar width="46%" />
                        </div>
                      </Surface>
                      <div className="flex flex-wrap gap-2">
                        <SkeletonBar
                          shape="pill"
                          width="6rem"
                          height="var(--ui-control-height-compact)"
                        />
                        <SkeletonBar
                          shape="pill"
                          width="7.5rem"
                          height="var(--ui-control-height-compact)"
                        />
                        <SkeletonBar
                          shape="pill"
                          width="5.5rem"
                          height="var(--ui-control-height-compact)"
                        />
                      </div>
                      <div className="mt-2 grid gap-2">
                        <SkeletonBar width="6rem" height="0.75rem" />
                        <Surface variant="card" padding="none">
                          <div {...surfaceAttributes({ dividers: "pane" })}>
                            {[0, 1].map((row) => (
                              <div
                                key={row}
                                className="grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto_auto] items-center gap-3 px-3 py-2.5"
                              >
                                <SkeletonBar width={row ? "58%" : "68%"} />
                                <SkeletonBar width={row ? "62%" : "52%"} />
                                <SkeletonBar shape="pill" width="4rem" height="1.125rem" />
                                <SkeletonBar width="2.25rem" />
                              </div>
                            ))}
                          </div>
                        </Surface>
                      </div>
                    </div>
                  }
                />
              </div>
            </div>
          ) : editorDraft && composerEdit ? (
            <HostRepeatDetail
              key={selectedId}
              editing={repeatEditing}
              onEditingChange={(editing) => setRepeatEditingId(editing ? selectedId : null)}
              draft={editorDraft}
              automation={selected}
              projectLabel={projects.get(projectKey(editorDraft.cwd))}
              machines={[...machines]}
              recents={[...recents]}
              runs={history.runs}
              historyLoading={history.loading}
              historyError={history.error}
              onRefreshHistory={history.refresh}
              saving={saving}
              running={selectedId === running}
              deleting={deleting === selectedId}
              deleteDisabled={deleteDisabled}
              saveError={error}
              canStopRun={selectedCanStopRun}
              decisionGuarded={selectedDecisionGuarded}
              stoppingRunId={stoppingRunId}
              onSave={(next) => onSave(undefined, next)}
              onRun={selected ? () => void onRun(selected) : undefined}
              onStopRun={selected ? (runId) => void onStopRun(selected, runId) : undefined}
              onDecide={
                selected
                  ? (runId, approve, stepId) => onDecide(selected, runId, approve, stepId)
                  : undefined
              }
              onDelete={selected ? () => void onDelete(selected) : undefined}
              onOpenTask={openRunTask}
              onOpenEpic={openRunEpic}
              onOpenSession={openRunSession}
            />
          ) : editorDraft ? (
            <HostModelSource
              local={false}
              machine={machine}
              cwd={editorDraft.cwd}
              model={editorDraft.model}
              values={editorDraft.modelSettings}
            >
              <AutomationEditor
                key={editorDraft.id ? selectedId : "new"}
                // A draft with a usable machine is not affected by another one being away.
                connectionNotice={creating && !machine ? inlineConnectionNotice : null}
                error={error}
                errorTitle={actionErrorTitle}
                assistantAction={creating ? assistantAction : null}
                machines={machines}
                unavailableMachines={machineIssues}
                machine={machine}
                draft={editorDraft}
                recents={recents}
                runs={editorDraft.id ? history.runs : []}
                historyLoading={!!editorDraft.id && history.loading}
                historyError={history.error}
                onRefreshHistory={history.refresh}
                saving={saving}
                running={!!editorDraft.id && selectedId === running}
                deleting={!!editorDraft.id && deleting === selectedId}
                stale={Boolean(editorDraft.id && selected?.host?.stale)}
                deleteDisabled={deleteDisabled}
                dirty={draft != null}
                decisionGuarded={selectedDecisionGuarded}
                stoppingRunId={stoppingRunId}
                onChange={(nextDraft) => void (!savingRef.current && setDraft(nextDraft))}
                onClose={() => {
                  if (savingRef.current) return;
                  setDraft(null);
                }}
                onSubmit={(event) => onSave(event, editorDraft)}
                onRun={selected && editorDraft.id ? () => void onRun(selected) : undefined}
                onStopRun={
                  selected && editorDraft.id
                    ? (runId) => void onStopRun(selected, runId)
                    : undefined
                }
                onDecide={
                  selected && editorDraft.id
                    ? (runId, approve, stepId) => onDecide(selected, runId, approve, stepId)
                    : undefined
                }
                onDelete={selected && editorDraft.id ? () => void onDelete(selected) : undefined}
                onOpenTask={openRunTask}
                onOpenEpic={openRunEpic}
                onOpenSession={openRunSession}
              />
            </HostModelSource>
          ) : readFailed && !hasAutomations ? (
            <FailureState
              title={t("Automations unavailable")}
              illustration="unreachable"
              error={host.error}
              onRetry={queryVisible ? () => void refreshHost(true) : undefined}
              retrying={host.fetching}
            />
          ) : allMachinesUnavailable ? (
            <WorkConnectionNotice
              variant="panel"
              subject="automations"
              machines={machineIssues}
              onRetry={queryVisible ? () => void refreshHost(true) : undefined}
              retrying={host.fetching}
            />
          ) : (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-y-auto px-3 py-4">
              <div className="flex flex-col items-center gap-2">
                <WorkStart
                  kind="repeat"
                  label={t("New automation")}
                  description={t("Run work on a schedule or after an event.")}
                  onClick={() => void beginNew()}
                />
                {assistantAction}
              </div>
            </div>
          )}
        </main>
      </div>
    </Text>
  );
}

/** The machine whose Host stores and runs the draft: the saved one, else the project's. */
function editorMachine(
  machines: readonly RemoteMachine[],
  selected: Automation | null,
  draft: AutomationDraft,
): RemoteMachine | undefined {
  return selected?.host && draft.id
    ? machines.find((entry) => entry.id === selected.host!.machineId)
    : (machines.find((entry) => entry.id === draft.hostMachineId) ??
        backgroundMachineFor(machines, draft.cwd));
}
