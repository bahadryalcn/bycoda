import { useId, useState } from "react";
import { Surface, surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import type { AssistantActivity } from "../../../shared/model/host-contracts/assistant";
import { dateTimeFormat, formatDate, formatNumber, t, useLocale } from "../../../shared/i18n";
import { useMinuteNow } from "../../../shared/hooks/useMinuteNow";
import { ActionHost, InlineAction } from "../../../shared/ui/ActionHost";
import { Badge } from "../../../shared/ui/Badge";
import { LineChart, type LineChartDatum, type LineChartSeries } from "../../../shared/ui/Charts";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { SubTabs } from "../../../shared/ui/SubTabs";
import { Timestamp } from "../../../shared/ui/Timestamp";
import { Briefcase, ExternalLink } from "../../../shared/ui/icons";
import { activityPerDay } from "./room/todayGlanceData";
import styles from "./AssistantHistory.module.css";

/** The translated label of an activity kind; call it while rendering. */
export function assistantActivityLabel(kind: string): string {
  switch (kind) {
    case "action.started":
      return t("Started");
    case "action.completed":
      return t("Completed");
    case "action.submitted":
      return t("Submitted");
    case "action.accepted":
      return t("Accepted");
    case "action.unknown":
      return t("Outcome unknown");
    case "action.failed":
      return t("Failed");
    case "action.refused":
      return t("Refused");
    case "action.cancelled":
      return t("Cancelled");
    case "action.pending":
      return t("Pending");
    case "action.running":
      return t("Running");
    case "action.waiting":
      return t("Waiting");
    case "budget.exhausted":
      return t("Budget exhausted");
    case "chief.woke":
      return t("Status reviewed");
    case "conversation.replied":
      return t("Conversation reply");
    case "job.received":
      return t("Job received");
    case "job.replanned":
      return t("Job replanned");
    case "job.started":
      return t("Job started");
    case "job.unknown":
      return t("Dispatch status unknown");
    case "job.pause":
      return t("Job paused");
    case "job.resume":
      return t("Job resumed");
    case "job.stop":
      return t("Job stopped");
    case "memory.saved":
      return t("Memory saved");
    case "profile.updated":
      return t("Settings updated");
    case "task.started":
      return t("Task started");
    case "job.waiting":
      return t("Waiting for you");
    case "job.stalled":
      return t("Stalled");
    case "job.problem":
      return t("Job problem");
    default:
      return t("Activity");
  }
}
export type HistoryCategory = "all" | "problems" | "jobs" | "actions" | "conversations";

/** Problems keep the danger tone and populate the Problems tab; every other kind stays neutral. */
const PROBLEM_KINDS = new Set([
  "job.problem",
  "job.unknown",
  "job.stalled",
  "action.failed",
  "action.unknown",
  "action.refused",
  "budget.exhausted",
]);

export function isHistoryProblem(kind: string): boolean {
  return PROBLEM_KINDS.has(kind);
}

export function matchesHistoryCategory(kind: string, category: HistoryCategory): boolean {
  if (category === "all") return true;
  if (category === "problems") return isHistoryProblem(kind);
  if (category === "jobs")
    return kind.startsWith("job.") || kind === "task.started" || kind === "chief.woke";
  if (category === "actions") return kind.startsWith("action.");
  if (category === "conversations")
    return (
      kind.startsWith("conversation.") || kind === "memory.saved" || kind === "profile.updated"
    );
  return true;
}

const TREND_HEIGHT = 120;

export function AssistantHistory({
  entries,
  filtered,
  onOpenSession,
  onJob,
  trendEntries,
  showCategories = false,
  category,
  onCategoryChange,
  onReset,
}: {
  entries: AssistantActivity[];
  filtered: boolean;
  onOpenSession?: (id: string, environmentId?: string) => void | Promise<void>;
  onJob: (id: string) => void;
  /** Unfiltered activity feed for the 7-day trend card; shown whenever non-empty. */
  trendEntries?: readonly AssistantActivity[];
  /** Show inline category SubTabs above the timeline. */
  showCategories?: boolean;
  /** Controlled category tab; omit to let AssistantHistory manage tab selection. */
  category?: HistoryCategory;
  onCategoryChange?: (category: HistoryCategory) => void;
  /** Reset handler for filtered empty states. */
  onReset?: () => void;
}) {
  // Subscribing re-renders the labels when the app language changes.
  const locale = useLocale();
  const [ownCategory, setOwnCategory] = useState<HistoryCategory>("all");
  const trendHeadingId = useId();
  const listId = useId();
  const activeCategory = category ?? ownCategory;
  const selectCategory = (next: HistoryCategory) => {
    if (category === undefined) setOwnCategory(next);
    onCategoryChange?.(next);
  };
  const showTrend = Boolean(trendEntries && trendEntries.length > 0);
  const now = useMinuteNow(showTrend);
  const problemCount = entries.filter((entry) => isHistoryProblem(entry.kind)).length;
  const visibleEntries = showCategories
    ? entries.filter((entry) => matchesHistoryCategory(entry.kind, activeCategory))
    : entries;
  const isFiltered = filtered || (showCategories && activeCategory !== "all");
  const showCategoryStrip = showCategories && (entries.length > 0 || isFiltered || showTrend);

  const totalDays = showTrend ? activityPerDay(trendEntries!, now, 7) : [];
  const problemDays = showTrend
    ? activityPerDay(
        trendEntries!.filter((entry) => isHistoryProblem(entry.kind)),
        now,
        7,
      )
    : [];
  const hasRecentProblems = problemDays.some((day) => day.count > 0);
  const trendData: LineChartDatum[] = totalDays.map((day, index) => ({
    key: day.key,
    label: formatDate(day.start, { weekday: "long", month: "short", day: "numeric" }),
    axisLabel: formatDate(day.start, { weekday: "short" }),
    values: {
      total: day.count,
      ...(hasRecentProblems ? { problems: problemDays[index]?.count ?? 0 } : {}),
    },
  }));
  const trendSeries: LineChartSeries[] = [
    { key: "total", label: t("Activity"), area: true },
    ...(hasRecentProblems
      ? [{ key: "problems", label: t("Problems"), dashed: true, area: false }]
      : []),
  ];

  const groups = new Map<string, AssistantActivity[]>();
  // Calendar identity stays independent of the translated date label.
  for (const entry of [...visibleEntries].sort((left, right) => right.createdAt - left.createdAt)) {
    const date = new Date(entry.createdAt);
    const key = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
    const group = groups.get(key) ?? [];
    group.push(entry);
    groups.set(key, group);
  }
  const canReset = isFiltered && Boolean(onReset || activeCategory !== "all");
  return (
    <div className={styles.history}>
      {showTrend && (
        <Surface
          as="section"
          variant="card"
          frame="card"
          radius="card"
          padding="md"
          aria-labelledby={trendHeadingId}
        >
          <div className={styles.trendBody}>
            <div className={styles.trendHead}>
              <SectionLabel as="h3" labelId={trendHeadingId}>
                {t("Recent activity")}
              </SectionLabel>
              <Text size="caption" tone="muted" leading="inherit">
                {t("Last 7 days")}
              </Text>
            </div>
            <LineChart
              label={t("Updates per day")}
              data={trendData}
              series={trendSeries}
              height={TREND_HEIGHT}
              formatValue={(value) => formatNumber(value, { maximumFractionDigits: 0 })}
              formatTick={(value) => formatNumber(value, { maximumFractionDigits: 0 })}
            />
          </div>
        </Surface>
      )}
      {showCategoryStrip && (
        <div className={styles.categories}>
          <SubTabs
            label={t("History categories")}
            value={activeCategory}
            onValueChange={selectCategory}
            controls={listId}
            wrap
            items={[
              { value: "all", label: t("All") },
              {
                value: "problems",
                label: t("Problems"),
                count: problemCount > 0 ? problemCount : null,
                countLabel: problemCount > 0 ? t("{p0} problems", { p0: problemCount }) : undefined,
              },
              { value: "jobs", label: t("Jobs") },
              { value: "actions", label: t("Actions") },
              { value: "conversations", label: t("Conversations") },
            ]}
          />
        </div>
      )}
      <div id={listId} className={styles.list}>
        {!visibleEntries.length ? (
          <EmptyState
            context="panel"
            kind={isFiltered ? "filtered" : "empty"}
            title={isFiltered ? t("No results") : t("No activity yet")}
            description={
              isFiltered
                ? t("Try a different search or clear the filters.")
                : t("What the assistant does is recorded here.")
            }
            resetLabel={t("Clear filters")}
            onReset={
              canReset
                ? () => {
                    selectCategory("all");
                    onReset?.();
                  }
                : undefined
            }
          />
        ) : null}
        {[...groups].map(([key, events]) => (
          <section className={styles.day} key={key} aria-labelledby={`history-day-${key}`}>
            <SectionLabel as="h3" labelId={`history-day-${key}`} count={events.length}>
              {dateTimeFormat(locale, {
                weekday: "long",
                day: "numeric",
                month: "long",
                // The current year is understood; older days name it.
                year:
                  new Date(events[0].createdAt).getFullYear() === new Date().getFullYear()
                    ? undefined
                    : "numeric",
              }).format(new Date(events[0].createdAt))}
            </SectionLabel>
            <ol className={styles.events}>
              {events.map((entry) => (
                <ActionHost
                  as="li"
                  {...surfaceAttributes({ separator: "pane-block" }, styles.event)}
                  key={entry.id}
                  hoverReveal
                >
                  <Timestamp
                    className={styles.time}
                    format="time"
                    value={entry.createdAt}
                    size="caption"
                    tone="secondary"
                    leading="inherit"
                  />
                  <Text
                    as="p"
                    size="secondary"
                    tone="inherit"
                    leading="normal"
                    className={styles.summary}
                  >
                    {entry.operation
                      ? `${entry.operation.tool} · ${entry.operation.target}`
                      : entry.summary}
                  </Text>
                  {/* The summary already says what happened; only problems earn a kind badge. */}
                  {isHistoryProblem(entry.kind) && (
                    <Badge size="xs" className={styles.kind} tone="danger">
                      {assistantActivityLabel(entry.kind)}
                    </Badge>
                  )}
                  {(entry.jobId || (entry.sessionId && onOpenSession)) && (
                    <div className={styles.actions}>
                      {entry.jobId && (
                        <InlineAction label={t("Job")} onClick={() => onJob(entry.jobId!)}>
                          <Briefcase className="icon-sm" />
                        </InlineAction>
                      )}
                      {entry.sessionId && onOpenSession && (
                        <InlineAction
                          label={t("Open session")}
                          onClick={() => onOpenSession(entry.sessionId!)}
                        >
                          <ExternalLink className="icon-sm" />
                        </InlineAction>
                      )}
                    </div>
                  )}
                </ActionHost>
              ))}
            </ol>
          </section>
        ))}
      </div>
    </div>
  );
}
