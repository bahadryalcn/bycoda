import { useState } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { Badge } from "../../../../shared/ui/Badge";
import { Button } from "../../../../shared/ui/Button";
import { ChevronRight } from "../../../../shared/ui/icons";
import { Text } from "../../../../shared/ui/Text";
import { WorkingIndicator } from "../../../../shared/ui/WorkingIndicator";
import type { CrewRunView } from "../../model/crewClient";
import { runNeedsAttention } from "../../model/crewOverview";
import {
  crewAttentionLabel,
  crewExecutionLabel,
  crewExecutionState,
  crewHasRunningWork,
  crewOpenAttention,
} from "../../model/crewPresentation";
import { crewRunTitle } from "../../model/crewRoster";
import { attentionTone, executionTone } from "../CrewWorkState";

const MAX_COLLAPSED_RUNS = 3;

function sortRunsForPicker(runs: readonly CrewRunView[]): CrewRunView[] {
  return [...runs].sort(
    (a, b) =>
      Number(runNeedsAttention(b)) - Number(runNeedsAttention(a)) ||
      (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
  );
}

/** Selectable inline run picker for teams with multiple active runs. */
export function CrewsRunList({
  runs,
  onOpenRun,
}: {
  runs: readonly CrewRunView[];
  onOpenRun: (run: CrewRunView) => void;
}) {
  useLocale();
  const [expanded, setExpanded] = useState(false);
  const ordered = sortRunsForPicker(runs);
  const collapsible = ordered.length > MAX_COLLAPSED_RUNS + 1;
  const visible = collapsible && !expanded ? ordered.slice(0, MAX_COLLAPSED_RUNS) : ordered;

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Text size="caption" tone="muted">
        {t("{p0} ongoing", { p0: runs.length })}
      </Text>
      <ul aria-label={t("Ongoing work")} className="flex min-w-0 flex-col gap-0.5">
        {visible.map((run) => {
          const title = crewRunTitle(run);
          const attention = crewOpenAttention(run);
          const execution = crewExecutionState(run);
          const running = run.status !== "finished" && crewHasRunningWork(run);
          const badgeTone = attention
            ? attentionTone(attention)
            : run.error?.trim()
              ? "danger"
              : executionTone(execution);
          const badgeLabel = attention
            ? crewAttentionLabel(attention)
            : crewExecutionLabel(execution);
          return (
            <li key={run.id} className="min-w-0">
              <Button
                align="start"
                variant="item"
                size="sm"
                motion="none"
                className="w-full min-w-0"
                trailing={<ChevronRight className="icon-sm shrink-0" />}
                tooltip={title}
                tooltipWhen="overflow"
                onClick={() => onOpenRun(run)}
              >
                <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
                  <Text size="inherit" tone="inherit" truncate className="min-w-0 flex-1">
                    {title}
                  </Text>
                  <Badge
                    size="xs"
                    tone={badgeTone}
                    icon={running && !attention ? <WorkingIndicator size="xs" /> : undefined}
                    className="shrink-0"
                  >
                    {badgeLabel}
                  </Badge>
                </span>
              </Button>
            </li>
          );
        })}
      </ul>
      {collapsible ? (
        <div className="flex justify-start">
          <Button variant="ghost" size="xs" onClick={() => setExpanded((current) => !current)}>
            {expanded
              ? t("Show less")
              : t("Show {p0} more", { p0: ordered.length - MAX_COLLAPSED_RUNS })}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
