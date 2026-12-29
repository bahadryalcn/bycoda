import { useRef, useState } from "react";
import { Button } from "../../../shared/ui/Button";
import { Plus } from "../../../shared/ui/icons";
import { WorkStart } from "../public/WorkStart";
import { useT } from "../../../shared/i18n";
import { InlineError } from "../../../shared/ui/InlineError";
import { Skeleton } from "../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { EmptyState } from "../../../shared/ui/EmptyState";
import type { SprintBoardController } from "../model/sprintClient";
import { sprintProjectKey, type SprintProjectRef } from "../model/hostSprints";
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
  onSelect,
  create,
}: {
  create: { onClick: () => void; disabled: boolean; disabledReason: string };
  board: SprintBoardController;
  projects: readonly SprintProjectRef[];
  projectKey?: string;
  environmentId?: string;
  onSelect: (id: string) => void;
}) {
  const t = useT();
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
    .sort((a, b) => a.machine.name.localeCompare(b.machine.name))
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
          serverName: source.machine.name,
          serverEnvironmentId: source.machine.environmentId,
          unavailable: source.failed,
        })),
    );
  const failures = sources.filter(
    (source) => source.failed && (!environmentId || source.machine.environmentId === environmentId),
  );
  const loading = catalog.loading || board.initialLoading;
  const readable = !failures.length && !board.error && board.supported;
  if (!rows.length && !loading && readable && !projectKey && !environmentId) {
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
            onSelect(selected.id);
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
      ) : readable ? (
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
