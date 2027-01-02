import { hasActiveOverlay } from "../../../../shared/ui/overlay";
import { shouldTriggerCrewsJumpShortcut, type CrewJumpAction } from "../../model/crewJump";
import { computeCrewOverview, type CrewsStatusFilter } from "../../model/crewOverview";
import { CrewsCommandDialog } from "./CrewsCommandDialog";
import { useTeamFilters, useMemberFilters } from "./useCrewsFilters";
import { Text } from "../../../../shared/ui/Text";
import { surfaceAttributes } from "../../../../shared/ui/Surface";
import { useEffect, useState, type ReactNode } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Bot, ListBullet, Plus } from "../../../../shared/ui/icons";
import { PaneHeader, type PaneHeaderProps } from "../../../../shared/ui/PaneHeader";
import { TabList, TabPanel, Tabs, type TabItem } from "../../../../shared/ui/Tabs";
import { isProjectLockedIn } from "../../../group-lock/public/lockState";
import { useLockSnapshot } from "../../../group-lock/public/useGroupLock";
import { openWorkBoardAt } from "../../../tasks/public/workBoard";
import { useProjectCrews } from "../../model/crewClient";
import { consumeCrewsPageRequest, usePendingCrewsPageRequest } from "../../model/crewsPage";
import { CrewDialogHost } from "../CrewDialogHost";
import type { CrewDialog } from "../crewMenuItems";
import { CrewLibrary } from "../CrewLibrary";
import { CrewManagementDialog } from "../CrewSessions";
import type { OpenCrewSession } from "../CrewWorkManager";
import { CrewsActive } from "./CrewsActive";
import { CrewsLoadState } from "./CrewsLoadState";
import { CrewsTeams } from "./CrewsTeams";
import { useCrewsPageScope } from "./useCrewsPageScope";
import { crewMachineLabel } from "../../model/crewActionError";
import { SearchableSelect } from "../../../../shared/ui/SearchableSelect";
import { WorkConnectionNotice } from "../../../tasks/public/WorkConnectionNotice";

type CrewsTab = "teams" | "members";

/** The page's tabs in order; a new tab is one entry here plus its branch in `CrewsPage`. */
function crewsTabs(overview?: ReturnType<typeof computeCrewOverview>): TabItem<CrewsTab>[] {
  return [
    { value: "teams", label: t("Teams"), count: overview?.teams || undefined },
    { value: "members", label: t("Members"), count: overview?.members || undefined },
  ];
}

export type CrewsPageProps = {
  cwd: string;
  /** When embedded inside Workflows, Workflows owns the top PaneHeader. */
  embedded?: boolean;
  /** Window chrome supplied by the app shell. */
  chromeInset?: PaneHeaderProps["chromeInset"];
  leading?: ReactNode;
  trailing?: ReactNode;
  /** The workspace tool tabs; they take the title's place, as in the other tools. */
  navigation?: ReactNode;
  onOpenSession?: OpenCrewSession;
  renderCoordinator?: (target: import("../../../tasks").BackgroundSessionTarget) => ReactNode;
};

/** Full-page Crews: saved teams and the member library; their work lives on the Work board. */
export function CrewsPage({
  cwd: openedCwd,
  embedded = false,
  chromeInset,
  leading,
  trailing,
  navigation,
  onOpenSession,
  renderCoordinator,
}: CrewsPageProps) {
  useLocale();
  const lock = useLockSnapshot();
  const scope = useCrewsPageScope(openedCwd);
  const cwd = scope.cwd;
  const locked = isProjectLockedIn(lock, cwd);
  const state = useProjectCrews(cwd, !locked);
  const overview = state.data && !locked ? computeCrewOverview(state.data) : undefined;
  const teams = useTeamFilters();
  const members = useMemberFilters();
  const [search, setSearch] = useState(false);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Bind the page shortcut only while Crews owns the window.
  useEffect(() => {
    if (embedded || locked) return;
    const keydown = (event: KeyboardEvent) => {
      if (
        event.repeat ||
        !shouldTriggerCrewsJumpShortcut(event, {
          dialogOpen: search,
          hasActiveModal: hasActiveOverlay(),
        })
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      setSearch(!search);
    };
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  }, [embedded, locked, search]);
  const [picked, setPicked] = useState<CrewsTab | null>(null);
  // The run a landing request asked for, shown in the work dialog over the page.
  const [run, setRun] = useState<{ cwd?: string; definitionId?: string; runId: string } | null>(
    null,
  );

  // A run link without a project belongs to the opened project, not to the machine shown here.
  const runCwd = run?.cwd ?? openedCwd;
  const runLocked = !!run && isProjectLockedIn(lock, runCwd);
  const linkedRunCwd = !runLocked && runCwd !== cwd ? runCwd : "";
  const linkedRunState = useProjectCrews(linkedRunCwd, !!linkedRunCwd);
  const [newMemberOpen, setNewMemberOpen] = useState(false);
  const request = usePendingCrewsPageRequest();
  // A landing request is applied while rendering, once per nonce; the store is cleared after commit.
  const [appliedNonce, setAppliedNonce] = useState<number | null>(null);
  if (request && request.nonce !== appliedNonce) {
    setAppliedNonce(request.nonce);
    if (request.tab) setPicked(request.tab);
    if (request.runId) {
      setRun(
        isProjectLockedIn(lock, request.cwd ?? openedCwd)
          ? null
          : { cwd: request.cwd, definitionId: request.definitionId, runId: request.runId },
      );
    }
  } else if (runLocked) {
    setRun(null);
  }
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Clear the external navigation request after its destination commits.
  useEffect(() => {
    if (request) consumeCrewsPageRequest(request);
  }, [request]);
  const noProject = !cwd || cwd === "~";
  const tab: CrewsTab = picked ?? "teams";
  const [dialog, setDialog] = useState<CrewDialog | null>(null);
  const showTeams = (status: CrewsStatusFilter, query = "") => {
    setPicked("teams");
    teams.setStatus(status);
    teams.setQuery(query);
    const orphan =
      status === "attention" && !overview?.teamsWithAttention
        ? overview?.firstAttentionRun
        : status === "ongoing" && !overview?.teamsWithOngoing
          ? overview?.firstOngoingRun
          : undefined;
    if (orphan) setRun({ cwd, definitionId: orphan.definition.id, runId: orphan.id });
  };
  const jump = (action: CrewJumpAction) => {
    if (action.kind === "team") showTeams("all", action.name);
    else if (action.kind === "member") {
      setPicked("members");
      members.setQuery(action.name);
      members.setGroup("");
      members.setMembership("all");
    } else if (action.kind === "run")
      setRun({ cwd, definitionId: action.definitionId, runId: action.runId });
    else if (action.id === "view-work") openWorkBoardAt({ source: "crew" });
    else if (action.id === "new-member") {
      setPicked("members");
      setNewMemberOpen(true);
    } else setDialog({ kind: "edit", createScope: "project" });
  };
  const known = state.data
    ? { machineId: state.data.machine.id, projectId: state.data.project.id, cwd }
    : undefined;
  const empty =
    state.data && !(tab === "members" ? state.data.agents : state.data.definitions).length;
  const header =
    tab === "members"
      ? {
          label: t("New member"),
          disabled: !state.data,
          reason: t("Wait for the crews to load first."),
          onClick: () => setNewMemberOpen(true),
        }
      : {
          label: t("New crew"),
          disabled: !state.data,
          reason: t("Wait for the crews to load first."),
          onClick: () => setDialog({ kind: "edit", createScope: "project" }),
        };
  const actions = (
    <>
      <Button
        variant="chip"
        shortcut={embedded ? undefined : "Mod+K"}
        aria-haspopup="dialog"
        onClick={() => setSearch(true)}
      >
        {t("Quick jump")}
      </Button>
      <Button
        variant="secondary"
        startIcon={<ListBullet className="icon-sm" />}
        onClick={() => openWorkBoardAt({ source: "crew" })}
      >
        {t("View team work")}
      </Button>
      {!empty ? (
        <Button
          variant="primary"
          startIcon={<Plus className="icon-sm" />}
          disabled={header.disabled}
          disabledReason={header.disabled ? header.reason : undefined}
          onClick={header.onClick}
        >
          {header.label}
        </Button>
      ) : null}
    </>
  );
  if (locked) return null;
  return (
    <Text
      data-app-crews
      as="div"
      size="inherit"
      tone="primary"
      {...surfaceAttributes({ variant: "canvas" }, "flex min-h-0 min-w-0 flex-1 flex-col")}
    >
      <Tabs value={tab} onValueChange={setPicked} panels="shared">
        {embedded ? null : (
          <PaneHeader
            dragRegion
            chromeInset={chromeInset}
            className="select-none"
            leading={leading}
            icon={navigation ? undefined : <Bot className="icon-sm" />}
            title={navigation ? undefined : t("Crews")}
            actions={actions}
            trailing={trailing}
          >
            {navigation}
          </PaneHeader>
        )}
        <div
          {...surfaceAttributes(
            { frame: "pane", edge: "bottom" },
            embedded
              ? "flex flex-wrap items-center justify-between gap-2 px-3 py-1.5"
              : "px-3 py-1.5",
          )}
        >
          <TabList label={t("Crews sections")} items={crewsTabs(overview)} />
          {state.data || scope.machines.length > 1 ? (
            <div className="flex min-w-0 items-center gap-2">
              {scope.machines.length > 1 ? (
                <SearchableSelect
                  hideLabel
                  label={t("Machine")}
                  value={scope.machineId ?? ""}
                  options={scope.machines.map((machine) => ({
                    value: machine.id,
                    label: crewMachineLabel(machine),
                  }))}
                  onChange={scope.choose}
                />
              ) : null}
              {state.data ? (
                <Text size="secondary" tone="secondary" truncate className="min-w-0">
                  {state.data.project.name}
                </Text>
              ) : null}
            </div>
          ) : null}
          {embedded ? <div className="flex items-center gap-2">{actions}</div> : null}
        </div>
        <TabPanel className="flex min-h-0 w-full max-w-336 flex-1 flex-col self-center overflow-y-auto">
          {tab === "teams" ? <CrewsActive known={known} onOpenSession={onOpenSession} /> : null}
          {scope.failure && scope.machine ? (
            <WorkConnectionNotice
              variant="panel"
              subject="crews"
              machines={[
                {
                  machineName: crewMachineLabel(scope.machine),
                  machineId: scope.machine.id,
                  environmentId: scope.machine.environmentId,
                  failure: scope.failure,
                },
              ]}
              onRetry={scope.retry}
              retrying={scope.retrying}
            />
          ) : (
            <CrewsLoadState state={state} noProject={noProject && !scope.pending} variant={tab}>
              {(data) =>
                tab === "teams" ? (
                  <CrewsTeams
                    filters={teams}
                    overview={overview}
                    onStatus={(status) => showTeams(status, teams.query)}
                    cwd={cwd}
                    data={data}
                    onCreate={header.onClick}
                    setDialog={setDialog}
                    onOpenRun={(selected) =>
                      setRun({ cwd, definitionId: selected.definition.id, runId: selected.id })
                    }
                    onOpenSession={onOpenSession}
                  />
                ) : (
                  <div className={empty ? "flex flex-1 flex-col" : "settings-topics flex-1 p-4"}>
                    <CrewLibrary
                      filters={members}
                      cwd={cwd}
                      state={state}
                      data={data}
                      newMemberOpen={newMemberOpen}
                      onNewMember={header.onClick}
                      onNewMemberClose={() => setNewMemberOpen(false)}
                    />
                  </div>
                )
              }
            </CrewsLoadState>
          )}
        </TabPanel>
      </Tabs>
      {search ? (
        <CrewsCommandDialog
          cwd={cwd}
          lock={lock}
          data={state.data}
          onSelect={jump}
          onClose={() => setSearch(false)}
        />
      ) : null}
      <CrewDialogHost cwd={cwd} state={state} dialog={dialog} setDialog={setDialog} />
      {run && !runLocked ? (
        <CrewManagementDialog
          presentation="sheet"
          key={`${runCwd}:${run.runId}`}
          cwd={runCwd}
          state={linkedRunCwd ? linkedRunState : state}
          definitionId={run.definitionId}
          initialRunId={run.runId}
          renderCoordinator={renderCoordinator}
          onOpen={
            onOpenSession
              ? (target) => {
                  // The opened session replaces this page; the dialog must not stay over it.
                  setRun(null);
                  return onOpenSession(target);
                }
              : undefined
          }
          onClose={() => setRun(null)}
        />
      ) : null}
    </Text>
  );
}
