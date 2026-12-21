import { useEffect, useRef, useState, type Ref } from "react";
import { StatRow, StatTile } from "../../../shared/ui/StatTile";
import { useFormat, useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Popover } from "../../../shared/ui/Popover";
import type { StatusDotProps } from "../../../shared/ui/StatusDot";
import { WorkFilter } from "../public/WorkFilter";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { Gauge } from "../../../shared/ui/icons";
import { DAILY_SUMMARY_OPEN_EVENT, takeSummaryPanelRequest } from "../model/dailySummaryClient";
import { formatAgentMinutes } from "../model/hostSettings";
import type { MachineLimits } from "../model/settingsClient";
import type { BoardTask } from "../model/taskClient";
import { taskGroupLabel, type GroupableEpic } from "../model/taskGroups";
import { epicMatchesState, matchesTaskCount, type TaskCountFilter } from "./TasksViewFilter";

const countTones = {
  needsYou: "warning",
  blocked: "danger",
  suggestions: "info",
  running: "accent",
  todo: "muted",
  doneToday: "success",
} satisfies Record<TaskCountFilter, StatusDotProps["tone"]>;
const countFilters = Object.keys(countTones) as TaskCountFilter[];

/** Both live and pending notification requests reveal the counts. */
export function useTaskCountsRequest(onOpen: () => void) {
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Listen for daily summary notifications, including requests queued before mount.
  useEffect(() => {
    const openRequested = () => {
      if (takeSummaryPanelRequest()) onOpen();
    };
    openRequested();
    window.addEventListener(DAILY_SUMMARY_OPEN_EVENT, openRequested);
    return () => window.removeEventListener(DAILY_SUMMARY_OPEN_EVENT, openRequested);
  }, [onOpen]);
}

export function taskFilterCounts(
  tasks: readonly BoardTask[],
  epics: readonly GroupableEpic[],
  now: number,
) {
  return new Map(
    countFilters.map((filter) => [
      filter,
      tasks.filter((task) => matchesTaskCount(task, filter, now)).length +
        epics.filter((epic) => epicMatchesState(epic, "all", filter)).length,
    ]),
  );
}

export function TaskCountChips({
  counts,
  selected,
  onSelect,
  incomplete,
  limits,
  missingUsage,
  focusRef,
}: {
  counts: ReadonlyMap<TaskCountFilter, number>;
  selected: TaskCountFilter | null;
  onSelect: (filter: TaskCountFilter) => void;
  incomplete: boolean;
  limits: readonly MachineLimits[];
  missingUsage: readonly string[];
  focusRef: Ref<HTMLElement>;
}) {
  const t = useT();
  const { formatNumber } = useFormat();
  const chip = (filter: TaskCountFilter) => {
    const count = counts.get(filter) ?? 0;

    const label =
      filter === "doneToday"
        ? t("Done today")
        : filter === "suggestions"
          ? t("New suggestions")
          : taskGroupLabel(filter);
    if (filter !== "suggestions" && filter !== "todo")
      return (
        <StatTile
          key={filter}
          label={label}
          value={formatNumber(count)}
          selected={filter === selected}
          onOpen={() => onSelect(filter)}
        />
      );
    // Secondary chips stay hidden at zero unless actively selected.
    if (!count && filter !== selected) return null;
    return (
      <WorkFilter
        key={filter}
        label={label}
        count={count}
        tone={countTones[filter]}
        selected={filter === selected}
        onSelect={() => onSelect(filter)}
      />
    );
  };
  return (
    <section
      ref={focusRef}
      tabIndex={-1}
      aria-label={t("Task counts")}
      {...surfaceAttributes({ frame: "pane", edge: "block-end" }, "task-count-chips")}
    >
      <div className="min-w-0 flex-auto">
        <StatRow label={t("Work items")}>
          {chip("needsYou")}
          {chip("blocked")}
          {chip("running")}
          {chip("doneToday")}
        </StatRow>
      </div>
      <div className="task-count-statuses">
        {chip("suggestions")}
        {chip("todo")}
      </div>
      <TaskAgentTime limits={limits} missingUsage={missingUsage} />
      {incomplete ? (
        <Text size="caption" tone="secondary">
          {t("Task counts may be incomplete.")}
        </Text>
      ) : null}
    </section>
  );
}

function TaskAgentTime({
  limits,
  missingUsage,
}: {
  limits: readonly MachineLimits[];
  missingUsage: readonly string[];
}) {
  const t = useT();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const current = limits.filter((entry) => !entry.stale);
  const minutes = current.reduce((sum, entry) => sum + entry.usedMinutes, 0);
  const partial = Boolean(missingUsage.length || limits.some((entry) => entry.stale));
  const amount = current.length
    ? partial
      ? t("{p0} (incomplete)", { p0: formatAgentMinutes(minutes) })
      : formatAgentMinutes(minutes)
    : t("Unavailable");
  const label = t("Agent time today");
  // Nothing measured and nothing missing: no chip until there is time to show.
  if (!minutes && !partial) return null;
  return (
    <>
      <Button
        ref={trigger}
        variant="chip"
        size="sm"
        startIcon={<Gauge className="icon-sm" />}
        trailing={amount}
        aria-label={`${label} · ${amount}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {label}
      </Button>
      {open ? (
        <Popover
          anchor={trigger}
          kind="dialog"
          aria-label={label}
          width={320}
          flow="scroll"
          variant="panel"
          onDismiss={() => setOpen(false)}
        >
          <ul className="task-usage-list">
            {limits.map((entry) => (
              <li key={entry.machineId}>
                <Text as="span" wrap="anywhere">
                  {entry.machineName}
                </Text>
                <Text as="span" tone="muted" size="caption">
                  {entry.stale ? t("Unavailable") : formatAgentMinutes(entry.usedMinutes)}
                </Text>
              </li>
            ))}
            {missingUsage.map((name) => (
              <li key={name}>
                <Text as="span" wrap="anywhere">
                  {name}
                </Text>
                <Text as="span" tone="muted" size="caption">
                  {t("Unavailable")}
                </Text>
              </li>
            ))}
          </ul>
          {limits.length === 0 && missingUsage.length === 0 ? (
            <Text as="p" size="caption" tone="secondary">
              {t("Agent time is unavailable.")}
            </Text>
          ) : null}
        </Popover>
      ) : null}
    </>
  );
}
