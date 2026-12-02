import { useState } from "react";
import { useT } from "../../../shared/i18n";
import type { RemoteMachine } from "../../connections";
import { Button } from "../../../shared/ui/Button";
import { ChevronRight } from "../../../shared/ui/icons";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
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
}: {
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
      {filtering ? (
        <SegmentedControl
          className="sprint-state-filter"
          label={t("Sprint status")}
          value={stateFilter}
          onValueChange={setChosen}
          options={[
            { value: "all", label: t("All") },
            ...present.map((value) => ({ value, label: sprintStateLabel(value) })),
          ]}
        />
      ) : null}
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
                  <SectionLabel count={sprints.length}>
                    <SprintStatusBadge state={state} />
                  </SectionLabel>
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
                              <Text as="span" size="secondary" weight="medium" truncate>
                                {sprint.name}
                              </Text>
                              <span className="sprint-catalog-meta">
                                {dates ? (
                                  <Text as="span" tone="secondary" size="caption" truncate>
                                    {dates}
                                  </Text>
                                ) : null}
                                {scope ? (
                                  <Text as="span" tone="secondary" size="caption" truncate>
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
