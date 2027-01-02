import { useRef, useState } from "react";
import { Button } from "../../../shared/ui/Button";
import { Plus } from "../../../shared/ui/icons";
import { WorkStart } from "../public/WorkStart";
import {
  WorkConnectionNotice,
  useWorkflowsConnectionHeader,
  type WorkMachineIssueInput,
} from "../public/WorkConnectionNotice";
import { useT } from "../../../shared/i18n";
import { InlineError } from "../../../shared/ui/InlineError";
import { Skeleton } from "../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { useGracedFailure } from "../../connections/public/transientFailure";
import { isLocalSyncMachine } from "../../connections/public/localSync";
import type { SprintBoardController } from "../model/sprintClient";
import { sprintProjectKey, type HostSprint, type SprintProjectRef } from "../model/hostSprints";
import {
  useSprintCatalog,
  sprintCatalogKey,
  type SprintCatalogSource,
} from "../model/useSprintCatalog";
import { SprintList } from "./SprintList";

/** A shared list with original ownership retained for every subsequent action. */
export function SprintCatalog({
  board,
  projects,
  projectKey,
  environmentId,
  unavailableMachines = [],
  onSelect,
  create,
}: {
  create: { onClick: () => void; disabled: boolean; disabledReason: string };
  board: SprintBoardController;
  projects: readonly SprintProjectRef[];
  projectKey?: string;
  environmentId?: string;
  unavailableMachines?: readonly WorkMachineIssueInput[];
  onSelect: (id: string, sprint?: HostSprint) => void;
}) {
  const t = useT();
  const { headerNoticeOwned, onRetry: retryWorkflows } = useWorkflowsConnectionHeader();
  const [retryingBoard, setRetryingBoard] = useState(false);
  const boardRetryGate = useRef(false);
  const retryBoard = () => {
    if (boardRetryGate.current) return;
    boardRetryGate.current = true;
    setRetryingBoard(true);
    void board
      .refresh()
      .catch(() => undefined)
      .finally(() => {
        boardRetryGate.current = false;
        setRetryingBoard(false);
      });
  };
  const owner =
    board.coordinator && !board.error && (board.supported || board.loading)
      ? board.coordinator
      : undefined;
  const catalog = useSprintCatalog(board.machines, owner?.environmentId);
  const accessible = new Set(projects.map(sprintProjectKey));
  const sources: SprintCatalogSource[] = [...catalog.sources];
  if (owner && board.supported) {
    sources.push({
      machine: owner,
      sprints: board.sprints,
      failed: false,
      error: null,
    });
  }
  const rows = sources
    .sort(
      (a, b) =>
        Number(isLocalSyncMachine(b.machine)) - Number(isLocalSyncMachine(a.machine)) ||
        a.machine.name.localeCompare(b.machine.name),
    )
    .flatMap((source) =>
      source.sprints
        .filter((sprint) =>
          sprint.projects.some(
            (project) =>
              accessible.has(sprintProjectKey(project)) &&
              (!projectKey || sprintProjectKey(project) === projectKey) &&
              (!environmentId || project.environmentId === environmentId),
          ),
        )
        .map((sprint) => ({
          ...sprint,
          catalogKey: sprintCatalogKey(source.machine, sprint),
          serverName: isLocalSyncMachine(source.machine) ? t("This computer") : source.machine.name,
          serverEnvironmentId: source.machine.environmentId,
          unavailable: source.failed,
        })),
    );
  const failures = sources.filter(
    (source) => source.failed && (!environmentId || source.machine.environmentId === environmentId),
  );
  const silentFailures = failures.filter((source) => !source.error);
  const gracedSilent = useGracedFailure({
    error: silentFailures[0]?.failure,
    scope: environmentId ?? "all",
  });
  const scopedUnavailable = unavailableMachines.filter(
    (entry) => !environmentId || entry.environmentId === environmentId,
  );
  const missingCoordinator = Boolean(
    board.coordinatorEnvironmentId &&
    !board.coordinator &&
    (!environmentId || board.coordinatorEnvironmentId === environmentId),
  );
  const connectedMachines = sources
    .filter(
      (source) =>
        !source.failed && (!environmentId || source.machine.environmentId === environmentId),
    )
    .map((source) => source.machine.name);

  // Merge all in-scope connection issues once per environment so no machine is reported twice.
  const connectionIssues: WorkMachineIssueInput[] = [];
  const seenIssueEnvs = new Set<string>();
  const addIssue = (entry: WorkMachineIssueInput) => {
    const key = entry.environmentId ?? entry.machineId ?? entry.machineName;
    if (seenIssueEnvs.has(key)) return;
    seenIssueEnvs.add(key);
    connectionIssues.push(entry);
  };
  for (const entry of scopedUnavailable) addIssue(entry);
  if (missingCoordinator) {
    addIssue({
      machineName: t("Selected planning server"),
      environmentId: board.coordinatorEnvironmentId,
    });
  }
  for (const source of failures) {
    if (!source.error && !source.outdated && !gracedSilent.visibleError) continue;
    addIssue({
      machineName: source.machine.name,
      environmentId: source.machine.environmentId,
      machineId: source.machine.id,
      failure: source.failure ?? (source.error ? new Error(source.error) : undefined),
      outdated: source.outdated,
      hasCachedData: source.sprints.length > 0,
    });
  }
  if (board.error && (!environmentId || board.coordinatorEnvironmentId === environmentId)) {
    addIssue({
      machineName: board.coordinator?.name ?? t("Selected planning server"),
      environmentId: board.coordinatorEnvironmentId || undefined,
      machineId: board.coordinator?.id,
      failure: new Error(board.error),
    });
  }

  const fallbackServer = missingCoordinator
    ? board.machines.find((machine) => machine.environmentId !== board.coordinatorEnvironmentId)
    : undefined;
  const fallbackAction = fallbackServer
    ? {
        label: t("Use {p0}", { p0: fallbackServer.name }),
        onClick: () => board.setCoordinatorEnvironmentId(fallbackServer.environmentId),
      }
    : undefined;
  const retryAll = () => {
    retryWorkflows?.();
    retryBoard();
    for (const source of failures) {
      if (source.refetch) void source.refetch().catch(() => undefined);
    }
  };
  const retryingAny =
    retryingBoard || board.loading || failures.some((source) => Boolean(source.isFetching));

  const loading = catalog.loading || board.initialLoading;
  const readable = !failures.length && !board.error && board.supported && !connectionIssues.length;

  // All in-scope machines unavailable, or the remembered planning coordinator cannot be reached.
  if (
    !rows.length &&
    !loading &&
    connectionIssues.length > 0 &&
    (!connectedMachines.length || missingCoordinator)
  ) {
    return (
      <WorkConnectionNotice
        variant="panel"
        subject="sprints"
        machines={connectionIssues}
        onRetry={retryAll}
        retrying={retryingAny}
        secondaryAction={fallbackAction}
      />
    );
  }

  if (!rows.length && !loading && board.supported && !projectKey && !environmentId) {
    return (
      <WorkStart
        kind="sprint"
        label={t("New sprint")}
        description={t("Group tasks by date and track progress.")}
        {...create}
      />
    );
  }

  const createAction = (
    <Button
      variant="primary"
      startIcon={<Plus className="icon-xs" />}
      aria-haspopup="dialog"
      {...create}
    >
      {t("New sprint")}
    </Button>
  );
  const showGracedSilentInline =
    Boolean(gracedSilent.visibleError) && silentFailures.length > 0 && !headerNoticeOwned;
  return (
    <>
      {!rows.length ? <div className="flex justify-end">{createAction}</div> : null}
      {rows.length ? (
        <SprintList
          createAction={createAction}
          rows={rows}
          accessible={accessible}
          machines={board.machines}
          onSelect={(key) => {
            const selected = rows.find((row) => row.catalogKey === key);
            if (!selected || selected.unavailable) return;
            board.setCoordinatorEnvironmentId(selected.serverEnvironmentId);
            onSelect(selected.id, selected);
          }}
        />
      ) : loading ? (
        <Skeleton
          label={t("Loading sprints…")}
          placeholder={
            <div className="sprint-collection-layout">
              <SkeletonList rows={2} heading framed lines={2} seed={1} />
              <SkeletonList rows={2} heading framed lines={2} seed={2} />
            </div>
          }
        />
      ) : readable || (connectedMachines.length > 0 && !missingCoordinator) ? (
        <EmptyState size="inline" description={t("No sprints match these filters.")} />
      ) : null}
      {failures.map((source) => {
        if (!source.error) return null;
        const deduplicatedCoordinator =
          Boolean(board.error) && source.machine.environmentId === board.coordinatorEnvironmentId;
        const pending =
          Boolean(source.isFetching) ||
          (deduplicatedCoordinator && (retryingBoard || board.loading));
        return (
          <InlineError
            key={source.machine.environmentId}
            details={`${source.machine.name}: ${source.error}`}
            retry={{
              onRetry: () => {
                if (source.refetch) void source.refetch().catch(() => undefined);
                if (deduplicatedCoordinator) retryBoard();
              },
              pending,
            }}
          />
        );
      })}
      {showGracedSilentInline ? (
        <WorkConnectionNotice
          variant="inline"
          subject="sprints"
          machines={silentFailures.map((source) => ({
            machineName: source.machine.name,
            environmentId: source.machine.environmentId,
            machineId: source.machine.id,
            failure: source.failure,
            hasCachedData: source.sprints.length > 0,
          }))}
          onRetry={retryAll}
          retrying={retryingAny}
        />
      ) : null}
      {/* The planning server's own read error shows here unless its catalog read already failed. */}
      {board.error &&
      !failures.some(
        (source) => source.error && source.machine.environmentId === board.coordinatorEnvironmentId,
      ) ? (
        <InlineError
          details={board.error}
          retry={{
            onRetry: retryBoard,
            pending: retryingBoard || board.loading,
          }}
        />
      ) : null}
    </>
  );
}
