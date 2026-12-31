import { MetaLine } from "../../../shared/ui/MetaLine";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { Text } from "../../../shared/ui/Text";
import { useId, useMemo, useState, type ReactNode } from "react";
import {
  ActivitySources,
  activityBars,
  formatActiveMinutes,
  localDay,
  useActivityOverview,
} from "../../activity";
import { formatDate, t, useLocale } from "../../../shared/i18n";
import { formatDuration } from "../../../shared/i18n/format";
import { Alert } from "../../../shared/ui/Alert";
import { Button } from "../../../shared/ui/Button";
import { BarChart, DonutChart, type BarChartDatum } from "../../../shared/ui/Charts";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { InfoPopover } from "../../../shared/ui/InfoPopover";
import { RefreshCw } from "../../../shared/ui/icons";
import { Skeleton, SkeletonBar } from "../../../shared/ui/Skeleton";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { SortableDataTable } from "../../../shared/ui/SortableDataTable";
import { Surface } from "../../../shared/ui/Surface";
import { formatUsageCost } from "../../providers/public/providerUsage";
import { useTodayData } from "../hooks/useTodayData";
import type { TodayData, TodayPeriod, TodayTotals } from "../model/todayAggregate";
import { SummaryPanel } from "./TodaySummaryPanel";
import styles from "./today.module.css";
import { Motion } from "../../../shared/ui/Motion";

const cost = (totals: Pick<TodayTotals, "cost" | "unpricedTokens">) =>
  `${totals.unpricedTokens > 0 ? "≥ " : ""}${formatUsageCost(totals.cost)}`;
const runMinutes = (ms: number) => ms / 60_000;
/** Whole minutes for figures and charts; a run shorter than a minute keeps its seconds. */
const run = (ms: number) => (ms < 60_000 ? formatDuration(ms) : formatActiveMinutes(ms / 60_000));
const range = (from: Date, to: Date) =>
  `${formatDate(from, { month: "short", day: "numeric" })} - ${formatDate(to, { month: "short", day: "numeric", year: "numeric" })}`;

/** Clock time of the last complete read; the date is added once it is not the day the figures are for. */
const updatedLabel = (at: number, figuresAt: number) =>
  formatDate(
    at,
    new Date(at).toDateString() === new Date(figuresAt).toDateString()
      ? { hour: "numeric", minute: "2-digit" }
      : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" },
  );

function Stat({
  label,
  value,
  hint,
  info,
}: {
  label: string;
  value: ReactNode;
  /** Status line under the value. */
  hint?: ReactNode;
  /** Detail behind an info icon beside the label. */
  info?: ReactNode;
}) {
  return (
    <Surface variant="page" padding="md">
      <div className={styles.stat}>
        <Text
          size="caption"
          tone="secondary"
          leading="inherit"
          className="flex min-h-(--ui-control-height-sm) items-center gap-1"
        >
          {label}
          {info ? <InfoPopover label={label}>{info}</InfoPopover> : null}
        </Text>
        <Text
          as="strong"
          size="title"
          tone="inherit"
          weight="medium"
          leading="tight"
          className="tabular-nums"
        >
          {value}
        </Text>
        {hint ? (
          <Text size="caption" tone="muted" leading="inherit">
            {hint}
          </Text>
        ) : null}
      </div>
    </Surface>
  );
}

/**
 * Sessions touched, agent run time, active time and cost for today or this week on this computer:
 * figures, run time by project and by day, and the project table. "Summarize" is the only action
 * that leaves it, and only on click.
 */
export function TodayView() {
  const locale = useLocale();
  const titleId = useId();
  const [period, setPeriod] = useState<TodayPeriod>("today");
  const { data, loadedPeriod, pricing, loading, refreshing, failed, updatedAt, reload } =
    useTodayData(period);
  const overview = useActivityOverview();
  const { summary: activity, failed: activityFailed } = overview;
  const [activityReading, setActivityReading] = useState(false);
  // One button for both reads; each keeps its own failure beside its figures.
  const refresh = () => {
    reload();
    setActivityReading(true);
    overview
      .reload()
      .catch(() => undefined) // -- the overview already records the failed read.
      .finally(() => setActivityReading(false));
  };
  // Every figure beside the loaded data follows the period it was loaded for, not the selected one.
  const activeMinutes = activity
    ? loadedPeriod === "today"
      ? activity.today
      : activity.week
    : null;
  const empty =
    !!data && data.totals.sessions === 0 && data.totals.cost === 0 && data.totals.runMs === 0;
  const activeStat = (
    <Stat
      label={t("Active time")}
      value={activeMinutes == null ? "—" : formatActiveMinutes(activeMinutes)}
      info={
        activity ? (
          <MetaLine
            items={[
              t("This month {p0}", { p0: formatActiveMinutes(activity.month) }),
              t("This year {p0}", { p0: formatActiveMinutes(activity.year) }),
            ]}
          />
        ) : null
      }
      hint={!activity && activityFailed ? t("Active time is unavailable right now.") : null}
    />
  );
  return (
    <section aria-labelledby={titleId} className={styles.root}>
      <div className={styles.header}>
        <SectionLabel labelId={titleId}>{t("Activity")}</SectionLabel>
        <div className={styles.controls}>
          {updatedAt && data ? (
            <Text
              size="caption"
              tone="muted"
              leading="inherit"
              className={`${styles.updated} tabular-nums`}
            >
              {t("Updated")} {updatedLabel(updatedAt, data.window.end)}
            </Text>
          ) : null}
          <SegmentedControl
            label={t("Period")}
            value={period}
            onValueChange={(value) => setPeriod(value as TodayPeriod)}
            options={[
              { value: "today", label: t("Today") },
              { value: "week", label: t("This week") },
            ]}
          />
          <Button
            variant="ghost"
            iconOnly
            label={t("Refresh")}
            disabled={loading || refreshing || activityReading}
            disabledReason={t("Wait for the current operation to finish")}
            loading={(loading || refreshing || activityReading) && Boolean(data)}
            onClick={refresh}
          >
            <RefreshCw aria-hidden className="icon-sm" strokeWidth={1.5} />
          </Button>
        </div>
      </div>
      {failed ? (
        <Alert tone="warning">
          {t(
            "Some usage or model prices could not be read. Figures may be incomplete or use older prices.",
          )}
        </Alert>
      ) : null}
      {!data ? (
        <Skeleton
          label={t("Loading activity")}
          placeholder={
            <div className={styles.body}>
              <div className={styles.stats}>
                {Array.from({ length: 4 }, (_, index) => (
                  <Surface key={index} variant="page" padding="md">
                    <div className={styles.stat}>
                      <SkeletonBar width="60%" />
                      <SkeletonBar width="40%" height="1.5rem" />
                    </div>
                  </Surface>
                ))}
              </div>
              <div className={styles.charts}>
                <SkeletonBar height="120px" />
                <SkeletonBar height="120px" />
              </div>
            </div>
          }
        />
      ) : empty ? (
        <div className={styles.body}>
          <div className={styles.stats}>{activeStat}</div>
          <ActivitySources overview={overview} />
          {/* A failed read is explained by the alert above; it must not read as "no activity". */}
          {failed ? null : (
            <EmptyState
              context="panel"
              kind="empty"
              illustration="no-data"
              description={
                loadedPeriod === "today"
                  ? t("No agent activity recorded today.")
                  : t("No agent activity recorded this week.")
              }
            />
          )}
        </div>
      ) : (
        <Motion
          transition="opacity"
          duration="standard"
          className={loadedPeriod !== period ? "opacity-55" : undefined}
          aria-busy={refreshing}
        >
          <div className={styles.body}>
            <div className={styles.stats}>
              <Stat label={t("Sessions")} value={data.totals.sessions} />
              <Stat label={t("Agent run time")} value={run(data.totals.runMs)} />
              {activeStat}
              <Stat
                label={t("Cost")}
                value={cost(data.totals)}
                info={t("API-equivalent, not billed")}
              />
            </div>
            <ActivitySources overview={overview} />
            <TodayCharts
              data={data}
              activity={activity ? activityBars(activity) : null}
              activityFailed={activityFailed}
            />
            <ProjectTable data={data} />
          </div>
        </Motion>
      )}
      {data ? (
        <div className={styles.summary}>
          <SummaryPanel
            data={data}
            pricing={pricing}
            activeMinutes={activeMinutes}
            language={locale}
          />
        </div>
      ) : null}
    </section>
  );
}

/** The aggregate emits "Unknown folder" as an English constant; real project names pass through. */
const todayLabel = (label: string) => (label === "Unknown folder" ? t("Unknown folder") : label);

/** Run time by project as a ring; run time by day (week) or active minutes of the last 7 days. */
function TodayCharts({
  data,
  activity,
  activityFailed,
}: {
  data: TodayData;
  activity: BarChartDatum[] | null;
  activityFailed: boolean;
}) {
  const projects = data.projects
    .filter((project) => project.runMs > 0)
    .map((project) => ({
      key: project.key,
      label: todayLabel(project.label),
      value: project.runMs,
    }));
  const days = useMemo(
    () =>
      data.days.map((day) => ({
        key: day.key,
        label: formatDate(new Date(day.start), { weekday: "long", month: "short", day: "numeric" }),
        axisLabel: formatDate(new Date(day.start), { weekday: "short" }),
        value: runMinutes(day.runMs),
      })),
    [data.days],
  );
  const week = data.period === "week";
  const bars = week ? days : activity;
  return (
    <div className={styles.charts}>
      <Surface variant="page" padding="md">
        <div className={styles.chart}>
          <SectionLabel>{t("Agent run time by project")}</SectionLabel>
          {projects.length ? (
            <DonutChart
              data={projects}
              label={t("Agent run time by project")}
              formatValue={run}
              totalLabel={t("Total")}
              size={148}
              maxSegments={6}
            />
          ) : (
            <EmptyState size="inline" description={t("No recorded run time")} />
          )}
        </div>
      </Surface>
      <Surface variant="page" padding="md">
        <div className={styles.chart}>
          <TodayBars
            bars={bars}
            failed={!week && activityFailed}
            agentPeriod={
              week ? range(new Date(data.window.start), new Date(data.window.end)) : undefined
            }
          />
        </div>
      </Surface>
    </div>
  );
}

/** Keep the active-time history visible even before this computer has agent runs. */
function TodayBars({
  bars,
  agentPeriod,
  failed,
}: {
  bars: BarChartDatum[] | null;
  agentPeriod?: string;
  failed: boolean;
}) {
  return (
    <>
      <SectionLabel>
        {agentPeriod ? t("Agent run time by day") : t("Active time, last 7 days")}
      </SectionLabel>
      {bars?.length ? (
        <BarChart
          data={bars}
          label={agentPeriod ? t("Agent run time by day") : t("Active minutes")}
          period={
            agentPeriod ?? range(localDay(bars[0]!.key), localDay(bars[bars.length - 1]!.key))
          }
          formatValue={formatActiveMinutes}
          height={120}
        />
      ) : failed || bars ? (
        <EmptyState
          size="inline"
          description={failed ? t("Active time is unavailable right now.") : t("No activity yet")}
        />
      ) : (
        <Skeleton label={t("Loading active time")} placeholder={<SkeletonBar height="120px" />} />
      )}
    </>
  );
}

/** One sortable row per project: sessions, run time and cost. Empty figures read "—". */
function ProjectTable({ data }: { data: TodayData }) {
  const rows = data.projects.map((project) => ({ ...project }));
  return (
    <SortableDataTable
      caption={t("By project")}
      rowKey="key"
      rows={rows}
      defaultSort={{ key: "runMs", direction: "desc" }}
      columns={[
        {
          key: "label",
          label: t("Project"),
          sortable: true,
          render: (_, row) => (
            <Tooltip label={row.path || undefined} asChild>
              <span>{todayLabel(row.label)}</span>
            </Tooltip>
          ),
        },
        {
          key: "sessions",
          label: t("Sessions"),
          sortable: true,
          numeric: true,
          hideBelow: "sm",
          render: (value) => (Number(value) ? String(value) : "—"),
        },
        {
          key: "runMs",
          label: t("Agent run time"),
          sortable: true,
          numeric: true,
          render: (value) => (Number(value) ? run(Number(value)) : "—"),
        },
        {
          key: "cost",
          label: t("Cost"),
          sortable: true,
          numeric: true,
          render: (_, row) => cost(row),
        },
      ]}
    />
  );
}
