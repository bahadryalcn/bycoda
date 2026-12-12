import { useState, type ReactNode } from "react";
import { useT } from "../../../shared/i18n";
import type { RemoteMachine } from "../../connections";
import { Button } from "../../../shared/ui/Button";
import { ChevronRight } from "../../../shared/ui/icons";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { WorkFilter } from "../public/WorkFilter";
import { Surface } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { sprintStateLabel } from "../model/statusLabels";
import { sprintProjectKey, type HostSprint } from "../model/hostSprints";
import { sprintDateRange } from "./sprintDateRange";
import { SprintStatusBadge } from "./SprintStatusBadge";
import "./sprints.css";

const STATES = ["active", "planned", "completed", "archived"] as const;

/** Current planning and past sprints share the same list controls and stay distinct by state. */
export function SprintList({
  rows,
  accessible,
  onSelect,
  machines = [],
  createAction,
}: {
  createAction?: ReactNode;
  rows: readonly (HostSprint & {
    catalogKey?: string;
    serverName?: string;
    unavailable?: boolean;
  })[];
  machines?: readonly RemoteMachine[];
  accessible: ReadonlySet<string>;
  onSelect: (id: string) => void;
}) {
  const t = useT();
  const [chosen, setChosen] = useState("all");
  const present = STATES.filter((state) => rows.some((sprint) => sprint.state === state));
  const filtering = present.length > 1;
  // A state that no sprint has any more falls back to All.
  const stateFilter = present.find((state) => state === chosen) ?? "all";
  const visibleStates = stateFilter === "all" ? present : [stateFilter];
  const columns = [
    visibleStates.filter((state) => state === "active" || state === "planned"),
    visibleStates.filter((state) => state === "completed" || state === "archived"),
  ].filter((states) => states.length > 0);
  // Server and machine names only tell rows apart when several machines are involved.
  const manyServers = machines.length > 1;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {filtering ? (
          <section aria-label={t("Sprint status")} className="flex flex-wrap items-center gap-1">
            <WorkFilter
              label={t("All")}
              count={rows.length}
              selected={stateFilter === "all"}
              onSelect={() => setChosen("all")}
            />
            {present.map((state) => (
              <WorkFilter
                key={state}
                label={sprintStateLabel(state)}
                tone={state === "active" ? "accent" : state === "completed" ? "success" : "muted"}
                count={rows.filter((row) => row.state === state).length}
                selected={stateFilter === state}
                onSelect={() => setChosen(state === stateFilter ? "all" : state)}
              />
            ))}
          </section>
        ) : null}
        {createAction ? <div className="ms-auto">{createAction}</div> : null}
      </div>
      <div className="sprint-collection-layout">
        {columns.map((states) => (
          <div key={states[0]} className="sprint-collection-column">
            {states.map((state) => {
              const sprints = rows.filter((sprint) => sprint.state === state);
              if (state === "completed" || state === "archived") {
                sprints.sort(
                  (a, b) => (b.completedAt ?? b.updatedAt) - (a.completedAt ?? a.updatedAt),
                );
              }
              return (
                <section key={state} aria-label={sprintStateLabel(state)} className="sprint-group">
                  {stateFilter === "all" ? (
                    <SectionLabel>
                      <SprintStatusBadge state={state} />
                    </SectionLabel>
                  ) : null}
                  <Surface
                    as="ul"
                    frame="card"
                    radius="card"
                    padding="none"
                    dividers="pane"
                    className="sprint-collection"
                  >
                    {sprints.map((sprint) => {
                      const id = sprint.catalogKey ?? sprint.id;
                      const names = sprint.projects
                        .filter((project) => accessible.has(sprintProjectKey(project)))
                        .map((project) => project.name);
                      const projects =
                        names.length > 2 || new Set(names).size < names.length
                          ? t("{p0} projects", { p0: names.length })
                          : names.join(", ");
                      const server =
                        sprint.serverName && (manyServers || sprint.unavailable)
                          ? `${sprint.serverName}${sprint.unavailable ? ` (${t("Offline")})` : ""}`
                          : "";
                      const dates = sprintDateRange(sprint, t);
                      const scope = [projects, server].filter(Boolean).join(" · ");
                      return (
                        <li key={id}>
                          <Button
                            variant="item"
                            align="start"
                            controlHeight="auto"
                            controlMinHeight="large"
                            padding={{ inline: "xl", block: "sm" }}
                            fullWidth
                            disabled={sprint.unavailable}
                            disabledReason={t("Reconnect or update the selected planning Host.")}
                            endIcon={<ChevronRight className="icon-sm" aria-hidden />}
                            onClick={() => onSelect(id)}
                          >
                            <span className="sprint-catalog-record">
                              <Text as="span" size="secondary" tone="primary" truncate>
                                {sprint.name}
                              </Text>
                              <span className="sprint-catalog-meta">
                                {dates ? (
                                  <Text as="span" tone="muted" size="caption" truncate>
                                    {dates}
                                  </Text>
                                ) : null}
                                {scope ? (
                                  <Text as="span" tone="muted" size="caption" truncate>
                                    {scope}
                                  </Text>
                                ) : null}
                              </span>
                            </span>
                          </Button>
                        </li>
                      );
                    })}
                  </Surface>
                </section>
              );
            })}
          </div>
        ))}
      </div>
    </>
  );
}
