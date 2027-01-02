import { useEffect, useRef, useState, type Ref } from "react";
import { useFormat, useT } from "../../../shared/i18n";
import { Badge } from "../../../shared/ui/Badge";
import { Select } from "../../../shared/ui/Select";
import { Button } from "../../../shared/ui/Button";
import { Popover } from "../../../shared/ui/Popover";
import { Text } from "../../../shared/ui/Text";
import { Gauge } from "../../../shared/ui/icons";
import { DAILY_SUMMARY_OPEN_EVENT, takeSummaryPanelRequest } from "../model/dailySummaryClient";
import { formatAgentMinutes } from "../model/hostSettings";
import type { MachineLimits } from "../model/settingsClient";
import type { BoardTask } from "../model/taskClient";
import { taskGroupLabel, type GroupableEpic } from "../model/taskGroups";
import { epicMatchesState, matchesTaskCount, type TaskCountFilter } from "./TasksViewFilter";

const countFilters: TaskCountFilter[] = [
  "needsYou",
  "blocked",
  "running",
  "todo",
  "doneToday",
  "suggestions",
];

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

export function TaskStatusFilter({
  counts,
  selected,
  onSelect,
  incomplete,
  limits,
  missingUsage,
  unreachableUsage = [],
  focusRef,
}: {
  counts: ReadonlyMap<TaskCountFilter, number>;
  selected: string;
  onSelect: (status: string, filter: TaskCountFilter | null) => void;
  incomplete: boolean;
  limits: readonly MachineLimits[];
  /** Reachable machines whose daily agent-time read failed independently. */
  missingUsage: readonly string[];
  /** Unreachable machines already explained by the connection notice; only mark nonzero time incomplete. */
  unreachableUsage?: readonly string[];
  focusRef: Ref<HTMLElement>;
}) {
  const t = useT();
  const { formatNumber } = useFormat();
  const needsYou = counts.get("needsYou") ?? 0;
  const options = countFilters.map((filter) => {
    const count = counts.get(filter);
    const label =
      filter === "doneToday"
        ? t("Done today")
        : filter === "suggestions"
          ? t("New suggestions")
          : taskGroupLabel(filter);
    return { value: filter, label: count ? `${label} (${formatNumber(count)})` : label };
  });
  return (
    <section
      ref={focusRef}
      tabIndex={-1}
      aria-label={t("Task counts")}
      className="task-count-statuses"
    >
      {needsYou > 0 && selected !== "needsYou" ? (
        <Badge tone="warning" size="sm">
          {taskGroupLabel("needsYou")} {formatNumber(needsYou)}
        </Badge>
      ) : null}
      <Select
        hideLabel
        controlWidth="compact"
        label={t("Status")}
        value={selected}
        options={[
          { value: "all", label: t("All statuses") },
          ...options,
          { value: "column:todo", label: t("To do only") },
          { value: "queued", label: t("Queued") },
          { value: "column:running", label: t("Running including requests for input") },
          { value: "verifying", label: t("Verifying") },
          { value: "review", label: t("Review") },
          { value: "done", label: t("Done") },
        ]}
        onValueChange={(value) => {
          const group = countFilters.find((filter) => filter === value);
          onSelect(group ? "all" : value.replace(/^column:/, ""), group ?? null);
        }}
      />
      <TaskAgentTime
        limits={limits}
        missingUsage={missingUsage}
        unreachableUsage={unreachableUsage}
      />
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
  unreachableUsage,
}: {
  limits: readonly MachineLimits[];
  missingUsage: readonly string[];
  unreachableUsage: readonly string[];
}) {
  const t = useT();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const current = limits.filter((entry) => !entry.stale);
  const minutes = current.reduce((sum, entry) => sum + entry.usedMinutes, 0);
  const independentMissing = missingUsage.length > 0;
  const partial = Boolean(
    independentMissing || unreachableUsage.length > 0 || limits.some((entry) => entry.stale),
  );
  const allMissing = [...new Set([...missingUsage, ...unreachableUsage])];
  const amount = current.length
    ? partial
      ? t("{p0} (incomplete)", { p0: formatAgentMinutes(minutes) })
      : formatAgentMinutes(minutes)
    : t("Unavailable");
  const label = t("Agent time today");
  // Hide when measured time is 0m unless a reachable machine's limit read failed independently;
  // whole-machine outages are already surfaced by the connection notice.
  if (!minutes && !independentMissing) return null;
  return (
    <>
      <Button
        ref={trigger}
        variant="chip"
        size="sm"
        startIcon={<Gauge className="icon-sm" />}
        trailing={amount}
        aria-label={`${label}, ${amount}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {label}
      </Button>
      {open ? (
        <Popover
          anchor={trigger}
          align="end"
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
            {allMissing.map((name) => (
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
          {limits.length === 0 && allMissing.length === 0 ? (
            <Text as="p" size="caption" tone="secondary">
              {t("Agent time is unavailable.")}
            </Text>
          ) : null}
        </Popover>
      ) : null}
    </>
  );
}
