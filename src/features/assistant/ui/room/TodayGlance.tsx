import { createContext, type ReactNode } from "react";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { Text } from "../../../../shared/ui/Text";
import { StatRow, StatTile } from "../../../../shared/ui/StatTile";
import type {
  AssistantActivity,
  AssistantJob,
} from "../../../../shared/model/host-contracts/assistant";
import { formatDate, formatNumber, t } from "../../../../shared/i18n";
import { useMinuteNow } from "../../../../shared/hooks/useMinuteNow";
import { DonutChart, LineChart } from "../../../../shared/ui/Charts";
import { Heading } from "../../../../shared/ui/Heading";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { statusLabel } from "./assistantRoomHelpers";
import {
  activityPerDay,
  assistantJobCounts,
  jobStatusCounts,
  updatesSince,
  type AssistantJobListFilter,
} from "./todayGlanceData";
import styles from "./TodayTab.module.css";

const CHART_HEIGHT = 120;

export type TodayJobFilter = "all" | "waiting" | "working" | "done";

export const TodayJobFilterContext = createContext<{
  statusFilter: TodayJobFilter;
  onStatusFilter: (next: TodayJobFilter) => void;
} | null>(null);

function ChartBlock({
  title,
  caption,
  children,
}: {
  title: string;
  caption?: string;
  children: ReactNode;
}) {
  return (
    <div className={styles.chart}>
      <Heading size="item" level={3} className={styles.chartTitle}>
        {title}
      </Heading>
      {caption && (
        <Text as="p" size="caption" tone="muted" leading="inherit">
          {caption}
        </Text>
      )}
      <div className={styles.chartBody}>{children}</div>
    </div>
  );
}

/**
 * Full-width top Control Room KPI strip for Today: Waiting for you, Working, Done today and Updates today.
 */
export function TodayKpiRow({
  jobs,
  activity,
  pendingQuestions = 0,
  tokensToday = 0,
  activeFilter,
  onSelectFilter,
  onOpenJobs,
  onOpenHistory,
}: {
  jobs: ReadonlyArray<AssistantJob>;
  activity: ReadonlyArray<AssistantActivity>;
  pendingQuestions?: number;
  tokensToday?: number;
  activeFilter?: TodayJobFilter;
  onSelectFilter?: (filter: TodayJobFilter) => void;
  /** Legacy callback when inline filter control is not supplied. */
  onOpenJobs?: (status: AssistantJobListFilter) => void;
  onOpenHistory?: () => void;
}) {
  const now = useMinuteNow();
  const dayStart = new Date(now).setHours(0, 0, 0, 0);
  const counts = assistantJobCounts(jobs, dayStart);
  const waitingTotal = counts.waiting + pendingQuestions;

  const filterAction = (target: Exclude<TodayJobFilter, "all">, legacy: AssistantJobListFilter) =>
    onSelectFilter
      ? () => onSelectFilter(activeFilter === target ? "all" : target)
      : onOpenJobs
        ? () => onOpenJobs(legacy)
        : undefined;

  return (
    <div className={styles.kpiStrip}>
      <StatRow label={t("Today at a glance")}>
        <StatTile
          value={formatNumber(waitingTotal)}
          label={t("Waiting for you")}
          selected={onSelectFilter ? activeFilter === "waiting" : undefined}
          onOpen={filterAction("waiting", "waiting")}
        />
        <StatTile
          value={formatNumber(counts.working)}
          label={t("Working")}
          selected={onSelectFilter ? activeFilter === "working" : undefined}
          onOpen={filterAction("working", "working")}
        />
        <StatTile
          value={formatNumber(counts.doneToday)}
          label={t("Done today")}
          selected={onSelectFilter ? activeFilter === "done" : undefined}
          onOpen={filterAction("done", "doneToday")}
        />
        <StatTile
          value={formatNumber(updatesSince(activity, dayStart))}
          label={t("Updates today")}
          onOpen={onOpenHistory}
        >
          {tokensToday > 0 && (
            <Text size="caption" tone="muted" leading="inherit">
              {t("{p0} tokens today", { p0: formatNumber(tokensToday) })}
            </Text>
          )}
        </StatTile>
      </StatRow>
    </div>
  );
}

function ChartsDisclosure({
  jobs,
  activity,
  defaultOpen,
}: {
  jobs: ReadonlyArray<AssistantJob>;
  activity: ReadonlyArray<AssistantActivity>;
  defaultOpen: boolean;
}) {
  const now = useMinuteNow();
  const days = activityPerDay(activity, now);
  const slices = jobStatusCounts(jobs);
  const hasActivity = days.some((day) => day.count > 0);
  return (
    <Disclosure
      summary={t("Charts")}
      defaultOpen={defaultOpen}
      variant="row"
      textSize="secondary"
      tone="secondary"
    >
      <div className={styles.charts}>
        <ChartBlock title={t("Recent activity")} caption={t("Last 7 days")}>
          {hasActivity ? (
            <LineChart
              label={t("Updates per day")}
              height={CHART_HEIGHT}
              curve="smooth"
              legend={false}
              formatValue={(value) => formatNumber(value, { maximumFractionDigits: 1 })}
              formatTick={(value) => formatNumber(value, { maximumFractionDigits: 0 })}
              series={[{ key: "updates", label: t("Updates"), area: true }]}
              data={days.map((day) => ({
                key: day.key,
                label: formatDate(day.start, { weekday: "long", month: "short", day: "numeric" }),
                axisLabel: formatDate(day.start, { weekday: "short" }),
                values: { updates: day.count },
              }))}
            />
          ) : (
            <EmptyState
              size="inline"
              kind="empty"
              description={t("No updates in the last 7 days")}
            />
          )}
        </ChartBlock>
        <ChartBlock title={t("Jobs by status")}>
          {slices.length ? (
            <DonutChart
              label={t("Jobs by status")}
              size={120}
              thickness={14}
              data={slices.map((slice) => ({
                key: slice.status,
                label: statusLabel(slice.status),
                value: slice.count,
              }))}
            />
          ) : (
            <EmptyState size="inline" kind="empty" description={t("No jobs yet")} />
          )}
        </ChartBlock>
      </div>
    </Disclosure>
  );
}

/**
 * Right-column charts for Today: a smooth seven-day activity area line chart and a jobs-by-status donut.
 */
export function TodayGlanceCharts({
  jobs,
  activity,
  defaultOpen = true,
}: {
  jobs: ReadonlyArray<AssistantJob>;
  activity: ReadonlyArray<AssistantActivity>;
  defaultOpen?: boolean;
}) {
  return (
    <section className={styles.glance} aria-label={t("Charts")}>
      <ChartsDisclosure jobs={jobs} activity={activity} defaultOpen={defaultOpen} />
    </section>
  );
}

/**
 * "Today at a glance": stat tiles, a seven-day activity area line chart and a jobs-by-status donut.
 * `jobs` are the visible jobs; the activity feed is bounded, so the chart is titled "Recent activity".
 */
export function TodayGlance({
  jobs,
  activity,
  pendingQuestions = 0,
  tokensToday = 0,
  activeFilter,
  onSelectFilter,
  onOpenJobs,
  onOpenHistory,
}: {
  jobs: ReadonlyArray<AssistantJob>;
  activity: ReadonlyArray<AssistantActivity>;
  pendingQuestions?: number;
  tokensToday?: number;
  activeFilter?: TodayJobFilter;
  onSelectFilter?: (filter: TodayJobFilter) => void;
  /** Opens the jobs behind the selected tile. */
  onOpenJobs?: (status: AssistantJobListFilter) => void;
  onOpenHistory?: () => void;
}) {
  return (
    <section className={styles.glance}>
      <SectionLabel as="h2">{t("Today at a glance")}</SectionLabel>
      <TodayKpiRow
        jobs={jobs}
        activity={activity}
        pendingQuestions={pendingQuestions}
        tokensToday={tokensToday}
        activeFilter={activeFilter}
        onSelectFilter={onSelectFilter}
        onOpenJobs={onOpenJobs}
        onOpenHistory={onOpenHistory}
      />
      <ChartsDisclosure jobs={jobs} activity={activity} defaultOpen={false} />
    </section>
  );
}
