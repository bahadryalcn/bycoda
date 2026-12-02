import { useState, type Dispatch, type SetStateAction } from "react";
import { t } from "../../../../shared/i18n";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { InlineError } from "../../../../shared/ui/InlineError";
import { LayoutGrid, ListBullet } from "../../../../shared/ui/icons";
import { SearchInput } from "../../../../shared/ui/SearchInput";
import { SegmentedControl } from "../../../../shared/ui/SegmentedControl";
import { Select } from "../../../../shared/ui/Select";
import { surfaceAttributes } from "../../../../shared/ui/Surface";
import type { ProjectCrews, CrewRunView } from "../../model/crewClient";
import { crewRunAttention } from "../../model/crewPresentation";
import { activeCrewRuns } from "../../model/crewRoster";
import type { OpenCrewSession } from "../CrewWorkManager";
import { crewMenuDialog, type CrewDialog } from "../crewMenuItems";
import { CrewTeamItem } from "./CrewTeamItem";
import { presentRemoteError } from "../../../connections/public/remoteFailure";

type Layout = "cards" | "list";

/** Saved teams with name and live-state filters independent of the chosen layout. */
export function CrewsTeams({
  cwd,
  data,
  setDialog,
  onOpenRun,
  onOpenSession,
}: {
  cwd: string;
  data: ProjectCrews;
  setDialog: Dispatch<SetStateAction<CrewDialog | null>>;
  onOpenRun: (run: CrewRunView) => void;
  onOpenSession?: OpenCrewSession;
}) {
  const [layout, setLayout] = useState<Layout>("cards");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [error, setError] = useState("");
  const needle = query.trim().toLocaleLowerCase();
  const crews = data.definitions
    .filter((crew) => crew.name.toLocaleLowerCase().includes(needle))
    .map((crew) => ({ crew, runs: activeCrewRuns(data.runs, crew.id) }))
    .filter(({ runs }) => {
      if (status === "attention") return runs.some((run) => crewRunAttention(run) !== null);
      if (status === "active") return runs.length > 0;
      if (status === "idle") return runs.length === 0;
      return true;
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
      <EmptyState
        context="page"
        kind="empty"
        illustration="no-team"
        title={t("No crews yet")}
        description={t("A crew is a team of members that works on a task together.")}
        action={{
          label: t("Create your first crew"),
          onClick: () => setDialog({ kind: "edit", createScope: "project" }),
        }}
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
          <Select
            label={t("Status")}
            value={status}
            options={[
              { value: "all", label: t("All statuses") },
              { value: "attention", label: t("Needs attention") },
              { value: "active", label: t("Active") },
              { value: "idle", label: t("Idle") },
            ]}
            onValueChange={setStatus}
            controlWidth="compact"
            hideLabel
          />
          <SegmentedControl
            label={t("Crew layout")}
            value={layout}
            onValueChange={(value) => setLayout(value as Layout)}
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
