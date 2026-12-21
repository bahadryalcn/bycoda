import type { useTeamFilters } from "./useCrewsFilters";
import { useState, type Dispatch, type SetStateAction } from "react";
import { t } from "../../../../shared/i18n";
import { EmptyState } from "../../../../shared/ui/EmptyState";

import { WorkStart } from "../../../tasks/public/WorkStart";
import { InlineError } from "../../../../shared/ui/InlineError";
import { LayoutGrid, ListBullet } from "../../../../shared/ui/icons";
import { SearchInput } from "../../../../shared/ui/SearchInput";
import { SegmentedControl } from "../../../../shared/ui/SegmentedControl";
import { surfaceAttributes } from "../../../../shared/ui/Surface";
import type { ProjectCrews, CrewRunView } from "../../model/crewClient";
import {
  runNeedsAttention,
  type CrewsStatusFilter,
  type CrewsTeamsLayout,
} from "../../model/crewOverview";
import { activeCrewRuns } from "../../model/crewRoster";
import type { OpenCrewSession } from "../CrewWorkManager";
import { crewMenuDialog, type CrewDialog } from "../crewMenuItems";
import { CrewTeamItem } from "./CrewTeamItem";
import { presentRemoteError } from "../../../connections/public/remoteFailure";

/** Saved teams with name and live-state filters independent of the chosen layout. */
export function CrewsTeams({
  cwd,
  data,
  filters,
  onCreate,
  setDialog,
  onOpenRun,
  onOpenSession,
}: {
  cwd: string;
  data: ProjectCrews;
  filters: ReturnType<typeof useTeamFilters>;
  onCreate: () => void;
  setDialog: Dispatch<SetStateAction<CrewDialog | null>>;
  onOpenRun: (run: CrewRunView) => void;
  onOpenSession?: OpenCrewSession;
}) {
  const { layout, setLayout, query, setQuery, status, setStatus } = filters;
  const [error, setError] = useState("");
  const needle = query.trim().toLocaleLowerCase();
  const crews = data.definitions
    .filter((crew) => crew.name.toLocaleLowerCase().includes(needle))
    .map((crew) => ({ crew, runs: activeCrewRuns(data.runs, crew.id) }))
    .filter(({ runs }) => {
      switch (status) {
        case "attention":
          return runs.some(runNeedsAttention);
        case "ongoing":
          return runs.length > 0;
        case "idle":
          return runs.length === 0;
        default:
          return true;
      }
    });
  const openCoordinator = (run: CrewRunView) => {
    const sessionId = run.coordinatorSessionId;
    if (!sessionId || !onOpenSession) return;
    setError("");
    Promise.resolve(
      onOpenSession({ cwd, machineId: data.machine.id, projectId: data.project.id, sessionId }),
    ).catch((reason: unknown) => setError(presentRemoteError(reason, { explicit: true })));
  };
  if (!data.definitions.length)
    return (
      <WorkStart
        kind="crew"
        label={t("New crew")}
        description={t("A crew is a team of members that works on a task together.")}
        onClick={onCreate}
      />
    );
  return (
    <div className="flex min-h-0 flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SearchInput
          appearance="field"
          containerClassName="min-w-0 max-w-96 basis-36 flex-1"
          aria-label={t("Filter crews")}
          placeholder={t("Filter crews")}
          clearable
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <SegmentedControl
            label={t("Status")}
            size="sm"
            value={status}
            onValueChange={(value) => setStatus(value as CrewsStatusFilter)}
            options={[
              { value: "all", label: t("All") },
              { value: "attention", label: t("Needs attention") },
              { value: "ongoing", label: t("Ongoing") },
              { value: "idle", label: t("Idle") },
            ]}
          />
          <SegmentedControl
            label={t("Crew layout")}
            value={layout}
            onValueChange={(value) => setLayout(value as CrewsTeamsLayout)}
            options={[
              { value: "cards", label: t("Cards"), icon: <LayoutGrid className="icon-sm" /> },
              { value: "list", label: t("List"), icon: <ListBullet className="icon-sm" /> },
            ]}
          />
        </div>
      </div>
      {error ? <InlineError details={error} /> : null}
      {crews.length === 0 ? (
        <EmptyState
          context="panel"
          kind="filtered"
          title={t("No matching crews")}
          onReset={() => {
            setQuery("");
            setStatus("all");
          }}
        />
      ) : (
        <ul
          aria-label={t("Crews")}
          {...(layout === "cards"
            ? { className: "grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-3" }
            : surfaceAttributes(
                { frame: "card", radius: "card", dividers: "card" },
                "flex flex-col",
              ))}
        >
          {crews.map(({ crew, runs }) => (
            <CrewTeamItem
              key={crew.id}
              crew={crew}
              runs={runs}
              layout={layout}
              deleteSupported={data.deleteSupported}
              canOpenCoordinator={!!onOpenSession}
              startDisabledReason={
                data.taskExecutionSupported
                  ? undefined
                  : t("This host does not support crew work yet.")
              }
              onStart={() => setDialog({ kind: "start", definitionId: crew.id })}
              onOpenRun={onOpenRun}
              onPick={(id, single) => {
                if (id === "open" && single) openCoordinator(single);
                else {
                  const next = crewMenuDialog(id, crew);
                  if (next) setDialog(next);
                }
              }}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
