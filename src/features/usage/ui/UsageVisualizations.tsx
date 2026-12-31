import { MetaLine } from "../../../shared/ui/MetaLine";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { dateTimeFormat, formatDate, formatNumber, t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Heading } from "../../../shared/ui/Heading";
import {
  ActivityHeatmap,
  BarChart,
  DonutChart,
  HeatScale,
  LineChart,
} from "../../../shared/ui/Charts";
import { ChevronLeft, ChevronRight } from "../../../shared/ui/icons";
import { Select } from "../../../shared/ui/Select";
import { Checkbox } from "../../../shared/ui/Checkbox";
import {
  automaticResolution,
  breakdownMetricAvailable,
  bucketStart,
  effectiveResolution,
  hasBreakdownActivity,
  usageBreakdown,
  usageBuckets,
  usageTotals,
  type UsageBucket,
  type UsageBreakdown,
  type UsageDimension,
  type UsageMetric,
  type UsageResolution,
  type UsageSample,
  type UsageWindow,
} from "../model/usageAnalytics";
import { usageChartColor } from "../model/usageColors";
import { useUsageChartKind } from "../model/usageChartKinds";
import { trendSeriesValues } from "../model/usageChartSeries";
import { UsageChartKindControl } from "./UsageChartKindControl";
import { hourCellState } from "../model/hourCell";
import {
  UsageProviderIdentity,
  providerFromAccountKey,
  usageLabel,
  usageProviderLabel,
} from "./UsageProviderIdentity";
import { ModelLabel } from "../../sessions/public/ModelLabel";
import "./UsageVisualizations.css";
import {
  formatBucket,
  formatMetric,
  formatMetricTick,
  formatUsagePercent,
  formatUsageWindow,
  metricName,
  missingMetricLabel,
  ContinuousUsageTable,
} from "./UsageCharts";

type Colors = ReadonlyMap<string, string>;
const NO_COLORS: Colors = new Map();
/** The bar chart adds a readout header above its plot; its plot is shorter by that much so switching chart type keeps the panel height. */
const BAR_HEADER_HEIGHT = 92;
const TREND_LINE_HEIGHT = 250;
const TREND_BAR_HEIGHT = TREND_LINE_HEIGHT - BAR_HEADER_HEIGHT;
const HOURLY_BAR_HEIGHT = 190;
const HOURLY_LINE_HEIGHT = HOURLY_BAR_HEIGHT + BAR_HEADER_HEIGHT;
/** A chart series name with its icon: the provider's, or the model's when the series are models. */
const SERIES_DASH = { solid: undefined, dash: "5 3", dot: "1.5 3" } as const;
/** Legend line sample in the series colour and stroke pattern, so the key survives without colour. */
function SeriesSwatch({ color, pattern }: { color: string; pattern: keyof typeof SERIES_DASH }) {
  return (
    <svg
      className="usage-series-swatch"
      width="18"
      height="8"
      viewBox="0 0 18 8"
      aria-hidden="true"
    >
      <line
        x1="1"
        y1="4"
        x2="17"
        y2="4"
        stroke={color}
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeDasharray={SERIES_DASH[pattern]}
      />
    </svg>
  );
}
/** Stacked-bar key: a filled square in the series colour with the bar's surface pattern, so it differs by more than colour. */
const BAR_PATTERNS = ["solid", "diagonal", "dots", "cross"] as const;
function BarSwatch({ color, index }: { color: string; index: number }) {
  const pattern = BAR_PATTERNS[index % BAR_PATTERNS.length];
  return (
    <svg
      className="usage-series-swatch"
      width="12"
      height="12"
      viewBox="0 0 12 12"
      aria-hidden="true"
    >
      <rect width="12" height="12" rx="2" fill={color} />
      <g className="usage-bar-swatch-mark">
        {(pattern === "diagonal" || pattern === "cross") && (
          <path d="M-1 5 L5 -1 M-1 11 L11 -1 M5 13 L13 5 M11 13 L13 11" fill="none" />
        )}
        {pattern === "cross" && <path d="M13 1 L1 13 M7 -1 L-1 7 M13 7 L7 13" fill="none" />}
        {pattern === "dots" && (
          <>
            <circle cx="3" cy="3" r="1" stroke="none" />
            <circle cx="9" cy="3" r="1" stroke="none" />
            <circle cx="3" cy="9" r="1" stroke="none" />
            <circle cx="9" cy="9" r="1" stroke="none" />
          </>
        )}
      </g>
    </svg>
  );
}
function SeriesIdentity({ item, dimension }: { item: UsageBreakdown; dimension?: UsageDimension }) {
  const label = usageProviderLabel(usageLabel(item.label));
  if (dimension === "model")
    return <ModelLabel model={item.key} harness={item.provider} name={label} />;
  // Account series keep their provider's icon, so equal account names on two providers stay apart.
  return (
    <UsageProviderIdentity
      provider={dimension === "account" ? providerFromAccountKey(item.key) : item.key}
      label={label}
    />
  );
}

/** One provider account's share of an hour, interval or the whole period. */
export type UsageContributor = {
  key: string;
  provider: string;
  label: string;
  value: number;
  machine?: string;
  machineLabel?: string;
};

/** Adds a sample to its account's contribution. */
function addContributor(target: Map<string, UsageContributor>, sample: UsageSample, value: number) {
  const entry = target.get(sample.account);
  if (entry) entry.value += value;
  else
    target.set(sample.account, {
      key: sample.account,
      provider: sample.provider,
      label: sample.accountLabel,
      value,
      machine: sample.machine,
      machineLabel: sample.machineLabel,
    });
}

/** Compact "provider, account value" list of the leading contributors, with the remainder counted. */
export function ContributorBreakdown({
  contributors,
  metric,
  limit = 4,
}: {
  contributors: Iterable<UsageContributor>;
  metric: UsageMetric;
  limit?: number;
}) {
  const positive = [...contributors].filter((entry) => entry.value > 0);
  if (!positive.length) return null;
  // Disambiguate colliding account labels across machines, then merge identical same-machine labels.
  const baseDisplay = (entry: UsageContributor) =>
    `${usageProviderLabel(entry.provider)}, ${usageLabel(entry.label)}`;
  const machinesByDisplay = new Map<string, Set<string>>();
  for (const entry of positive) {
    const name = baseDisplay(entry);
    const machines = machinesByDisplay.get(name) ?? new Set<string>();
    machines.add(entry.machine ?? "");
    machinesByDisplay.set(name, machines);
  }
  const merged = new Map<string, UsageContributor & { displayLabel: string }>();
  for (const entry of positive) {
    const name = baseDisplay(entry);
    const distinctMachines = (machinesByDisplay.get(name)?.size ?? 0) > 1;
    const translatedLabel = usageLabel(entry.label);
    const translatedMachine = entry.machineLabel ? usageLabel(entry.machineLabel) : "";
    const displayLabel =
      distinctMachines && translatedMachine && !translatedLabel.startsWith(`${translatedMachine}, `)
        ? `${usageProviderLabel(entry.provider)}, ${translatedMachine}, ${translatedLabel}`
        : name;
    const existing = merged.get(displayLabel);
    if (existing) existing.value += entry.value;
    else merged.set(displayLabel, { ...entry, displayLabel });
  }
  const sorted = [...merged.values()].sort((a, b) => b.value - a.value);
  return (
    <span className="flex min-w-0 flex-wrap gap-x-3 gap-y-1">
      {sorted.slice(0, limit).map((entry) => (
        <span key={entry.displayLabel} className="inline-flex min-w-0 items-center gap-1">
          <UsageProviderIdentity provider={entry.provider} label={entry.displayLabel} />
          <Text as="strong" size="inherit" tone="primary" weight="medium">
            {formatMetric(entry.value, metric)}
          </Text>
        </span>
      ))}
      {sorted.length > limit ? (
        <Text as="span" size="inherit" tone="muted" leading="inherit">
          {t("+{p0} records", { p0: formatNumber(sorted.length - limit) })}
        </Text>
      ) : null}
    </span>
  );
}

type TimeGroup = "none" | "provider" | "account" | "accountKind" | "actorKind";
const timeGroupKey = (sample: UsageSample, group: Exclude<TimeGroup, "none">): string =>
  group === "accountKind"
    ? (sample.accountKind ?? "personal")
    : group === "actorKind"
      ? (sample.actorKind ?? "main")
      : sample[group];

export function UsageTrend({
  controls,
  buckets,
  series: allSeries,
  metric,
  resolution,
  percent,
  onSelect,
  colors,
  dimension,
}: {
  controls?: React.ReactNode;
  buckets: UsageBucket[];
  series: UsageBreakdown[];
  metric: UsageMetric;
  resolution: UsageResolution;
  percent: boolean;
  onSelect: (window: UsageWindow) => void;
  colors: Colors;
  /** What the series are; models get the model icon in the legend. */
  dimension?: UsageDimension;
}) {
  const locale = useLocale();
  const [kind, setKind] = useUsageChartKind("trend");
  const [active, setActive] = useState<string | null>(null);
  const [singleSeries, setSingleSeries] = useState<ReadonlySet<string> | null>(null);
  const [hiddenSeries, setHiddenSeries] = useState<string[]>([]);
  // The shared Disclosure keeps closed bodies mounted, so the table is only built while open.
  const [tableOpen, setTableOpen] = useState(false);
  // Series without any value in the interval only add flat lines and $0 tooltip rows.
  const series = useMemo(() => allSeries.filter((entry) => entry[metric] > 0), [allSeries, metric]);
  const unplotted = useMemo(
    () =>
      allSeries.filter(
        (entry) => hasBreakdownActivity(entry) && !breakdownMetricAvailable(entry, metric),
      ),
    [allSeries, metric],
  );
  const emptyChartLabel =
    unplotted.length > 0
      ? `${metricName(metric)}: ${missingMetricLabel(unplotted[0]!, metric)}`
      : t("No usage recorded in this period.");
  const point = buckets.find((bucket) => bucket.key === active);
  const format = (value: number) =>
    percent ? formatUsagePercent(value) : formatMetric(value, metric);
  const data = useMemo(() => {
    const perBucket = trendSeriesValues(
      buckets,
      series.map((s) => s.key),
      metric,
      { percent, cumulative: kind === "cumulative" },
    );
    return buckets.map((bucket, index) => ({
      key: bucket.key,
      label: formatBucket(bucket.start, resolution),
      axisLabel:
        index % Math.max(1, Math.ceil(buckets.length / 6)) === 0
          ? dateTimeFormat(
              locale,
              resolution === "hour" || resolution === "15m"
                ? { hour: "2-digit", minute: "2-digit", hour12: false }
                : { month: "short", day: "numeric" },
            ).format(bucket.start)
          : undefined,
      values: perBucket[index]!,
    }));
  }, [buckets, series, resolution, percent, metric, locale, kind]);
  const stacked = kind === "stacked-bar";
  // Hidden series keep their lane (and pattern) but draw nothing and leave the total.
  const barData = data.map((datum) => {
    const values = series.map((s) => (hiddenSeries.includes(s.key) ? 0 : datum.values[s.key]!));
    return {
      key: datum.key,
      label: datum.label,
      axisLabel: datum.axisLabel,
      value: values.reduce((sum, value) => sum + value, 0),
      values,
    };
  });
  const subtitle =
    kind === "cumulative" ? `${metricName(metric)}, ${t("Cumulative")}` : metricName(metric);
  return (
    <section
      {...surfaceAttributes(
        { frame: "card", edge: "all", radius: "card", variant: "card" },
        "usage-panel usage-trend",
      )}
      data-usage-chart="trend"
    >
      <div className="usage-section-heading">
        <div>
          <Heading size="item" level={3}>
            {t("Usage over time")}
          </Heading>
          <Text as="p" size="caption" tone="muted" leading="inherit" className="usage-muted">
            {subtitle}
          </Text>
        </div>
        <div className="usage-controls">
          {controls}
          <UsageChartKindControl panel="trend" kind={kind} onChange={setKind} />
        </div>
      </div>
      {dimension === "provider" && unplotted.length > 0 && (
        <Text as="p" size="caption" tone="muted" className="usage-muted">
          {unplotted
            .map((item) => `${usageProviderLabel(item.key)}: ${missingMetricLabel(item, metric)}`)
            .join(", ")}
        </Text>
      )}
      {buckets.length === 1 ? (
        <div className="usage-single-period">
          <Text as="p" size="caption" tone="muted" leading="inherit" className="usage-muted">
            {formatUsageWindow(buckets[0])}
          </Text>
          {series.map((item) => (
            <p key={item.key}>
              <Checkbox
                className="min-w-0 items-center"
                label={<SeriesIdentity item={item} dimension={dimension} />}
                checked={singleSeries === null || singleSeries.has(item.key)}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  setSingleSeries((previous) => {
                    const next = new Set(previous ?? series.map((entry) => entry.key));
                    if (checked) next.add(item.key);
                    else next.delete(item.key);
                    return next;
                  });
                }}
              />
              <strong hidden={singleSeries !== null && !singleSeries.has(item.key)}>
                {format(data[0]?.values[item.key] ?? 0)}
              </strong>
            </p>
          ))}
        </div>
      ) : (
        <>
          <div className="usage-provider-legend">
            {series.map((item, index) => (
              <Button
                key={item.key}
                variant="ghost"
                size="sm"
                aria-pressed={!hiddenSeries.includes(item.key)}
                textTone={hiddenSeries.includes(item.key) ? "muted" : undefined}
                onClick={() =>
                  setHiddenSeries((hidden) =>
                    hidden.includes(item.key)
                      ? hidden.filter((key) => key !== item.key)
                      : [...hidden, item.key],
                  )
                }
              >
                {stacked ? (
                  <BarSwatch color={usageChartColor(colors, item.key)} index={index} />
                ) : (
                  <SeriesSwatch
                    color={usageChartColor(colors, item.key)}
                    pattern={(["solid", "dash", "dot"] as const)[index % 3]}
                  />
                )}
                <SeriesIdentity item={item} dimension={dimension} />
              </Button>
            ))}
          </div>
          {/* Clicking (or Enter on) the hovered or focused point selects its interval. */}
          {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Enter handler for the chart's own focusable points; pointer click on the active point. */}
          <div
            onClick={() => {
              if (point) onSelect({ start: point.start, end: point.end });
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || !point) return;
              event.preventDefault();
              onSelect({ start: point.start, end: point.end });
            }}
          >
            {stacked ? (
              <BarChart
                label={`${t("Usage over time")}, ${metricName(metric)}`}
                period={`${formatBucket(buckets[0].start, resolution)} – ${formatBucket(buckets[buckets.length - 1].end, resolution)}`}
                data={series.length ? barData : []}
                stacked
                legend={false}
                seriesLabels={series.map((s) => usageProviderLabel(usageLabel(s.label)))}
                seriesColors={series.map((s) => usageChartColor(colors, s.key))}
                height={TREND_BAR_HEIGHT}
                formatValue={format}
                formatTick={
                  percent ? formatUsagePercent : (value) => formatMetricTick(value, metric)
                }
                averageLabel={t("Average per interval")}
                valueLabel={metricName(metric)}
                onActiveChange={(datum) => setActive(datum?.key ?? null)}
              />
            ) : (
              <LineChart
                label={
                  kind === "cumulative"
                    ? `${t("Usage over time")}, ${t("Cumulative")}`
                    : t("Usage over time")
                }
                data={series.length ? data : []}
                emptyLabel={emptyChartLabel}
                selectSeriesLabel={t("Choose a series to show")}
                series={series.map((s, index) => ({
                  key: s.key,
                  label: usageProviderLabel(usageLabel(s.label)),
                  color: usageChartColor(colors, s.key),
                  // Area fills each series with a translucent tint of its own colour.
                  area: kind === "area",
                  // Series differ by stroke pattern as well as colour (solid, dash, dot).
                  pattern: (["solid", "dash", "dot"] as const)[index % 3],
                }))}
                height={TREND_LINE_HEIGHT}
                curve="linear"
                legend={false}
                hiddenSeries={hiddenSeries}
                onHiddenSeriesChange={setHiddenSeries}
                formatValue={format}
                formatTick={
                  percent ? formatUsagePercent : (value) => formatMetricTick(value, metric)
                }
                // The chart reports null when the pointer leaves, focus leaves or the data changes; clear the selection with it.
                onActiveChange={(_, datum) => setActive(datum?.key ?? null)}
              />
            )}
          </div>
        </>
      )}
      <Disclosure
        size="sm"
        summary={t("Show as table")}
        open={tableOpen}
        onOpenChange={setTableOpen}
      >
        {tableOpen ? (
          <Text as="div" leading="inherit">
            <ContinuousUsageTable
              caption={t("Usage over time")}
              rows={buckets.map((b) => ({ ...b, label: formatBucket(b.start, resolution) }))}
              metric={metric}
            />
          </Text>
        ) : null}
      </Disclosure>
    </section>
  );
}

export function UsageShare({
  rows,
  connected = [],
  metric,
  colors,
  onSelect,
  activeKey,
  onClear,
}: {
  rows: UsageBreakdown[];
  /** Providers set up on this computer; those without usage in the period are named under the list. */
  connected?: readonly string[];
  metric: UsageMetric;
  colors: Colors;
  onSelect: (key: string) => void;
  /** The provider the page is filtered to; keeps the donut slice pinned in sync with the filter. */
  activeKey?: string | null;
  /** Called when the pinned slice is clicked again. */
  onClear?: () => void;
}) {
  useLocale();
  const [kind, setKind] = useUsageChartKind("share");
  const totals = usageTotals(rows);
  const shown = rows.filter(hasBreakdownActivity);
  const idle = connected.filter((id) => !shown.some((row) => row.key === id));
  return (
    <section
      {...surfaceAttributes(
        { frame: "card", edge: "all", radius: "card", variant: "card" },
        "usage-panel usage-share",
      )}
      data-usage-chart="share"
    >
      <div className="usage-section-heading">
        <Heading size="item" level={4}>
          {t("By provider")}
        </Heading>
        <div className="usage-controls">
          <UsageChartKindControl panel="share" kind={kind} onChange={setKind} />
        </div>
      </div>
      {kind === "donut" ? (
        <DonutChart
          label={t("By provider")}
          data={rows
            .filter((row) => row[metric] > 0)
            .map((row) => ({
              key: row.key,
              label: usageProviderLabel(usageLabel(row.label)),
              value: row[metric],
              color: usageChartColor(colors, row.key),
            }))}
          size={158}
          thickness={19}
          formatValue={(value) => formatMetric(value, metric)}
          groupBelow={0}
          legendAction="select"
          legend={false}
          activeKey={activeKey}
          onActiveChange={(key) => {
            if (key !== null) onSelect(key);
            else onClear?.();
          }}
        />
      ) : null}
      <div
        className="usage-provider-shares"
        data-kind={kind}
        role={kind === "bar" ? "group" : undefined}
        aria-label={kind === "bar" ? t("By provider") : undefined}
      >
        {shown.map((row) => {
          const available = breakdownMetricAvailable(row, metric);
          const share =
            available && totals[metric] > 0 ? (row[metric] / totals[metric]) * 100 : null;
          return (
            <div key={row.key} className="usage-share-row">
              <Button
                variant="item"
                align="start"
                fullWidth
                pressed={activeKey === row.key}
                onClick={() => onSelect(row.key)}
                trailing={
                  <span className="usage-share-values">
                    <Text
                      as="span"
                      size="caption"
                      tone={available ? "primary" : "muted"}
                      weight="medium"
                      leading="inherit"
                    >
                      {!available
                        ? missingMetricLabel(row, metric)
                        : `${metric === "cost" && row.unpricedTokens > 0 ? "≥ " : ""}${formatMetric(row[metric], metric)}`}
                    </Text>
                    {share !== null && (
                      <Text
                        as="span"
                        size="caption"
                        tone="muted"
                        leading="inherit"
                        className="usage-share-percent"
                      >
                        {formatUsagePercent(share)}
                      </Text>
                    )}
                  </span>
                }
              >
                <span className="flex min-w-0 items-center gap-2">
                  <svg
                    className="flex-none"
                    width="10"
                    height="10"
                    viewBox="0 0 10 10"
                    aria-hidden="true"
                  >
                    <circle cx="5" cy="5" r="5" fill={usageChartColor(colors, row.key)} />
                  </svg>
                  <UsageProviderIdentity provider={row.key} />
                </span>
              </Button>
              {kind === "bar" ? (
                <span className="usage-rank-track" aria-hidden="true">
                  <span
                    {...surfaceAttributes({ variant: "user-color" })}
                    style={
                      {
                        "--usage-rank-share": `${share ?? 0}%`,
                        "--surface-user-color": usageChartColor(colors, row.key),
                      } as CSSProperties
                    }
                  />
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
      {idle.length > 0 && (
        <div className="usage-idle-providers">
          <Text as="p" size="caption" tone="muted" leading="inherit">
            {t("No usage recorded in this period.")}
          </Text>
          {idle.map((id) => (
            <Text key={id} as="span" size="caption" tone="secondary" leading="inherit">
              <UsageProviderIdentity provider={id} />
            </Text>
          ))}
        </div>
      )}
    </section>
  );
}

export function Contribution({
  rows,
  metric,
  title,
  onSelect,
  colors,
  total: fullTotal,
}: {
  rows: (UsageBreakdown & { providers?: string[] })[];
  metric: UsageMetric;
  title: string;
  onSelect: (key: string) => void;
  colors: Colors;
  /** Total of the unfiltered list, so a search narrows the rows without rescaling their shares. */
  total?: number;
}) {
  useLocale();
  const [expanded, setExpanded] = useState(false);
  // Shares are against the whole list, so rows revealed below keep the same percentages.
  const total = fullTotal ?? usageTotals(rows)[metric];
  const renderRow = (row: (typeof rows)[number]) => {
    const available = breakdownMetricAvailable(row, metric);
    const share = available && total > 0 ? (row[metric] / total) * 100 : null;
    return (
      <div className="usage-contribution" key={row.key}>
        <Button
          variant="link"
          truncate
          tooltip={usageLabel(row.label)}
          onClick={() => onSelect(row.key)}
        >
          {row.providers?.map((provider) => (
            <UsageProviderIdentity key={provider} provider={provider} label="" />
          ))}
          {usageLabel(row.label)}
        </Button>
        <Text size="caption" tone={available ? "primary" : "muted"} leading="inherit">
          {!available
            ? missingMetricLabel(row, metric)
            : `${metric === "cost" && row.unpricedTokens > 0 ? "≥ " : ""}${formatMetric(row[metric], metric)}`}{" "}
          <Text as="small" size="inherit" tone="muted">
            {share === null ? "—" : formatUsagePercent(share)}
          </Text>
        </Text>
        <div className="usage-rank-track" aria-hidden="true">
          <span
            {...surfaceAttributes({ variant: "user-color" })}
            style={
              {
                "--usage-rank-share": `${share ?? 0}%`,
                "--surface-user-color": usageChartColor(colors, row.key),
              } as CSSProperties
            }
          />
        </div>
      </div>
    );
  };
  return (
    <section
      {...surfaceAttributes(
        { frame: "card", edge: "all", radius: "card", variant: "card" },
        "usage-panel",
      )}
    >
      <div className="usage-section-heading">
        <Heading size="item" level={4}>
          {title}
        </Heading>
      </div>
      <div className="usage-contributions">{rows.slice(0, 5).map(renderRow)}</div>
      {!rows.length && (
        <EmptyState
          size="inline"
          kind="empty"
          className="usage-muted"
          description={t("No records")}
        />
      )}
      {rows.length > 5 && (
        <Disclosure
          size="sm"
          summary={t("Show all")}
          count={rows.length}
          open={expanded}
          onOpenChange={setExpanded}
        >
          {/* Rows past the first five mount only while open, so long tails stay cheap. */}
          {expanded && (
            <div className="usage-contributions usage-contributions-scroll">
              {rows.slice(5).map(renderRow)}
            </div>
          )}
        </Disclosure>
      )}
    </section>
  );
}

const dayKey = (at: number) => {
  const date = new Date(at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};
const addDays = (at: number, days: number) => {
  const date = new Date(at);
  date.setDate(date.getDate() + days);
  return date.getTime();
};
// An hour cell is unselectable when its local hour lies entirely outside the usage window.
export const isHourOutside = (day: number, hour: number, window: UsageWindow) => {
  const start = new Date(day);
  start.setHours(hour);
  const end = new Date(day);
  end.setHours(hour + 1);
  return end.getTime() <= window.start || start.getTime() >= window.end;
};
// Walks from a cell in the arrow direction and returns the first selectable cell on the way,
// or the origin when none exists before the grid edge. Never wraps and never lands on a
// disabled cell, because disabled buttons cannot receive focus.
export function nextSelectableCell(
  from: { row: number; column: number },
  rowStep: number,
  columnStep: number,
  size: { rows: number; columns: number },
  isSelectable: (row: number, column: number) => boolean,
) {
  let row = from.row + rowStep;
  let column = from.column + columnStep;
  while (row >= 0 && row < size.rows && column >= 0 && column < size.columns) {
    if (isSelectable(row, column)) return { row, column };
    row += rowStep;
    column += columnStep;
  }
  return from;
}

const weekdayLabel = (at: number) =>
  formatDate(at, { month: "short", day: "numeric", weekday: "short" });
const dateRange = (from: string, to: string) => (from === to ? from : `${from} – ${to}`);

type HourEntries = ReadonlyMap<string, { sample: UsageSample; value: number }>;

// Hour-cell tooltip body. Cells only pass this element as a tooltip line, so the sort and the
// ModelLabel rows are built when the shared Tooltip renders it (open), not for all 168 cells on
// every grid render. Every model/project entry stays in the data; the list is capped at six rows
// with an explicit "+N records" remainder.
export function HourDetails({
  entries,
  metric,
}: {
  entries: HourEntries | undefined;
  metric: UsageMetric;
}) {
  const sorted = [...(entries?.values() ?? [])].sort((a, b) => b.value - a.value);
  if (!sorted.length) return <>{t("No usage recorded in this period.")}</>;
  const accounts = new Map<string, UsageContributor>();
  for (const { sample, value } of sorted) addContributor(accounts, sample, value);
  return (
    <span className="usage-hour-details">
      <ContributorBreakdown contributors={accounts.values()} metric={metric} />
      {sorted.slice(0, 6).map(({ sample, value }) => (
        <span
          key={JSON.stringify([
            sample.provider,
            sample.account,
            sample.model,
            sample.project,
            sample.priced,
          ])}
          className="usage-hour-detail"
        >
          <ModelLabel model={sample.model} harness={sample.provider} />
          <span>{usageLabel(sample.projectLabel)}</span>
          <strong>
            {metric === "cost" && !sample.priced ? t("Unavailable") : formatMetric(value, metric)}
          </strong>
        </span>
      ))}
      {sorted.length > 6 ? (
        <span>{t("+{p0} records", { p0: formatNumber(sorted.length - 6) })}</span>
      ) : null}
    </span>
  );
}

export function TimeDistribution({
  controls,
  samples,
  metric,
  onSelect,
  onClear,
  window,
  colors,
}: {
  controls?: React.ReactNode;
  samples: UsageSample[];
  metric: UsageMetric;
  onSelect: (window: UsageWindow) => void;
  /** Optional parent reset callback when clearing a day/hour drilldown. */
  onClear?: () => void;
  window: UsageWindow;
  /** Provider and account colours; other groups take a stable derived colour. */
  colors?: Colors;
}) {
  const locale = useLocale();
  const [hourlyKind, setHourlyKind] = useUsageChartKind("hourly");
  const [weekOffset, setWeekOffset] = useState(0);
  // Week paging and drilldown history sync synchronously when the parent window changes.
  const [pagedWindow, setPagedWindow] = useState(window);
  const [drilldownStack, setDrilldownStack] = useState<
    { previous: UsageWindow; selected: UsageWindow }[]
  >([]);
  const [pendingTransition, setPendingTransition] = useState<
    | { kind: "push"; previous: UsageWindow; selected: UsageWindow }
    | {
        kind: "pop";
        target: UsageWindow;
        remaining: { previous: UsageWindow; selected: UsageWindow }[];
      }
    | null
  >(null);
  if (pagedWindow.start !== window.start || pagedWindow.end !== window.end) {
    setPagedWindow(window);
    setWeekOffset(0);
    setPendingTransition(null);
    if (
      pendingTransition?.kind === "push" &&
      pendingTransition.selected.start === window.start &&
      pendingTransition.selected.end === window.end
    ) {
      setDrilldownStack([
        ...drilldownStack,
        { previous: pendingTransition.previous, selected: pendingTransition.selected },
      ]);
    } else if (
      pendingTransition?.kind === "pop" &&
      pendingTransition.target.start === window.start &&
      pendingTransition.target.end === window.end
    ) {
      setDrilldownStack(pendingTransition.remaining);
    } else {
      setDrilldownStack([]);
    }
  }
  const isDrilldownActive =
    drilldownStack.length > 0 || (onClear != null && window.end - window.start < 86_400_000);
  const popDrilldown = () => {
    const top = drilldownStack[drilldownStack.length - 1];
    if (!top) {
      onClear?.();
      return;
    }
    const remaining = drilldownStack.slice(0, -1);
    setPendingTransition({ kind: "pop", target: top.previous, remaining });
    if (onClear && remaining.length === 0) onClear();
    else onSelect(top.previous);
  };
  const resetDrilldown = () => {
    const rootWindow = drilldownStack[0]?.previous;
    if (!rootWindow) {
      onClear?.();
      return;
    }
    setPendingTransition({ kind: "pop", target: rootWindow, remaining: [] });
    if (onClear) onClear();
    else onSelect(rootWindow);
  };
  const drillIntoWindow = (next: UsageWindow) => {
    if (drilldownStack.length > 0 && next.start === window.start && next.end === window.end) {
      popDrilldown();
      return;
    }
    setPendingTransition({ kind: "push", previous: window, selected: next });
    onSelect(next);
  };
  const [chosenMode, setChosenMode] = useState<"clock" | UsageResolution | null>(null);
  // Hours of the day compare days; less than one day shows its own course instead.
  const underOneDay = window.end - window.start < 86_400_000;
  const intervalMode = chosenMode ?? (underOneDay ? automaticResolution(window) : "clock");
  const [groupBy, setGroupBy] = useState<TimeGroup>("none");
  // The hovered or focused bar; its provider and account breakdown shows under the chart.
  const [activeBar, setActiveBar] = useState<string | null>(null);
  const hourGrid = useRef<HTMLDivElement>(null);
  const focusedHour = useRef("0:0");
  const startDay = bucketStart(window.start, "day");
  const endDay = bucketStart(window.end - 1, "day");
  const weekStarts: number[] = [];
  for (let date = endDay; date >= startDay; date = addDays(date, -7))
    weekStarts.unshift(Math.max(startDay, addDays(date, -6)));
  const page = Math.max(0, weekStarts.length - 1 - Math.min(weekOffset, weekStarts.length - 1));
  const from = weekStarts[page] ?? startDay;
  const dates = Array.from({ length: 7 }, (_, day) => addDays(from, day)).filter(
    (at) => at <= endDay && (page === weekStarts.length - 1 || at < weekStarts[page + 1]),
  );
  const { hours, cells, daily, details, unpricedHours } = useMemo(() => {
    const hours = Array.from({ length: 24 }, (_, hour) => ({
      key: String(hour),
      label: `${String(hour).padStart(2, "0")}:00`,
      axisLabel: hour % 3 === 0 ? `${String(hour).padStart(2, "0")}:00` : undefined,
      value: 0,
      groups: {} as Record<string, number>,
      contributors: new Map<string, UsageContributor>(),
    }));
    const cells = new Map<string, number>();
    const daily = new Map<string, number>();
    const details = new Map<string, Map<string, { sample: UsageSample; value: number }>>();
    // Hours holding tokens without a price: their cost is unknown, not zero.
    const unpricedHours = new Set<string>();
    for (const sample of samples) {
      const hour = new Date(sample.at).getHours();
      const day = dayKey(sample.at);
      hours[hour].value += sample[metric];
      if (groupBy !== "none") {
        const group = timeGroupKey(sample, groupBy);
        hours[hour].groups[group] = (hours[hour].groups[group] ?? 0) + sample[metric];
      }
      if (sample[metric] > 0) addContributor(hours[hour].contributors, sample, sample[metric]);
      cells.set(`${day}:${hour}`, (cells.get(`${day}:${hour}`) ?? 0) + sample[metric]);
      daily.set(day, (daily.get(day) ?? 0) + sample[metric]);
      if (metric === "cost" && !sample.priced && sample.tokens > 0)
        unpricedHours.add(`${day}:${hour}`);
      if (sample[metric] > 0 || (metric === "cost" && !sample.priced && sample.tokens > 0)) {
        const key = `${day}:${hour}`;
        const entries = details.get(key) ?? new Map();
        const identity = JSON.stringify([
          sample.provider,
          sample.account,
          sample.model,
          sample.project,
          sample.priced,
        ]);
        const entry = entries.get(identity);
        entries.set(identity, { sample, value: (entry?.value ?? 0) + sample[metric] });
        details.set(key, entries);
      }
    }
    return { hours, cells, daily, details, unpricedHours };
  }, [samples, metric, groupBy]);
  // Every group with a value, largest first; the stacked bars and the line series follow this order.
  const groupSeries = useMemo(
    () =>
      groupBy === "none"
        ? []
        : usageBreakdown(samples, groupBy, metric).filter((row) => row[metric] > 0),
    [samples, groupBy, metric],
  );
  const periodContributors = useMemo(() => {
    const result = new Map<string, UsageContributor>();
    for (const sample of samples)
      if (sample[metric] > 0) addContributor(result, sample, sample[metric]);
    return result;
  }, [samples, metric]);
  const maximum = Math.max(0, ...cells.values());
  const chronologicalResolution = effectiveResolution(
    window,
    intervalMode === "clock" ? "hour" : intervalMode,
  );
  const intervalBars = useMemo(() => {
    // Account buckets carry every account's share of each interval; the grouped buckets the stacks.
    const byAccount = usageBuckets(samples, window, chronologicalResolution, "account", metric);
    const accountLabels = new Map(byAccount.series.map((entry) => [entry.key, entry.label]));
    const accountMachines = new Map<string, { machine: string; machineLabel: string }>();
    for (const sample of samples) {
      if (!accountMachines.has(sample.account)) {
        accountMachines.set(sample.account, {
          machine: sample.machine,
          machineLabel: sample.machineLabel,
        });
      }
    }
    const grouped =
      groupBy === "none"
        ? null
        : usageBuckets(samples, window, chronologicalResolution, groupBy, metric).buckets;
    return byAccount.buckets.map((bucket, index, all) => ({
      key: bucket.key,
      label: formatBucket(bucket.start, chronologicalResolution),
      axisLabel:
        index % Math.max(1, Math.ceil(all.length / 6)) === 0
          ? dateTimeFormat(locale, {
              month: "short",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
              hour12: false,
            }).format(bucket.start)
          : undefined,
      value: bucket[metric],
      groups: Object.fromEntries(
        Object.entries(grouped?.[index]?.series ?? {}).map(([key, values]) => [
          key,
          values[metric],
        ]),
      ),
      contributors: new Map(
        Object.entries(bucket.series).map(([key, values]) => [
          key,
          {
            key,
            provider: providerFromAccountKey(key),
            label: accountLabels.get(key) ?? key,
            value: values[metric],
            machine: accountMachines.get(key)?.machine,
            machineLabel: accountMachines.get(key)?.machineLabel,
          },
        ]),
      ),
    }));
  }, [samples, window, chronologicalResolution, metric, locale, groupBy]);
  const resolutionOptions = (["15m", "hour", "day", "week"] as const).map((value) => ({
    value,
    label: { "15m": t("15 minutes"), hour: t("Hourly"), day: t("Daily"), week: t("Weekly") }[value],
    // A long period is drawn at a coarser step; offer only the steps that are really drawn.
    disabled: effectiveResolution(window, value) !== value,
    disabledReason: t("Too many intervals for this period; pick a coarser step."),
  }));
  const defaultHour = `${new Date(Math.max(from, window.start)).getHours()}:0`;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Repair the DOM tab stop when the displayed week or selectable range changes.
  useLayoutEffect(() => {
    const grid = hourGrid.current;
    if (!grid) return;
    const enabledHour = (key: string) =>
      grid.querySelector<HTMLButtonElement>(
        `[data-usage-hour="${key}"]:not([disabled]):not([aria-disabled="true"])`,
      );
    const target = enabledHour(focusedHour.current) ?? enabledHour(defaultHour);
    for (const cell of grid.querySelectorAll<HTMLButtonElement>(
      '[data-usage-hour][tabindex="0"]',
    )) {
      if (cell !== target) cell.tabIndex = -1;
    }
    if (target) target.tabIndex = 0;
  }, [defaultHour, from, dates.length, window.start, window.end]);
  const dateLabel = (at: number) => formatDate(at, { month: "short", day: "numeric" });
  // Hours the period does not reach are not zero usage and must not lower the average.
  const hourlyData =
    intervalMode !== "clock"
      ? intervalBars
      : underOneDay
        ? hours.filter((_, hour) =>
            [startDay, endDay].some((day) => !isHourOutside(day, hour, window)),
          )
        : hours;
  const grouped = groupBy !== "none" && groupSeries.length > 0;
  const groupColor = (key: string) => usageChartColor(colors ?? NO_COLORS, key);
  const groupName = (item: UsageBreakdown) => usageProviderLabel(usageLabel(item.label));
  const activeDatum = hourlyData.find((datum) => datum.key === activeBar);
  const hourlyAverage = hourlyData.length
    ? hourlyData.reduce((sum, datum) => sum + datum.value, 0) / hourlyData.length
    : 0;
  const hourlyAverageLabel =
    intervalMode === "clock" ? t("Average per hour of day") : t("Average per interval");
  const hourlyChartLabel = `${intervalMode === "clock" ? t("Hour of day") : t("Usage over time")}, ${metricName(metric)}`;
  const calendarDays = [];
  for (let date = Math.max(startDay, addDays(endDay, -89)); date <= endDay; date = addDays(date, 1))
    calendarDays.push({ date: dayKey(date), count: daily.get(dayKey(date)) ?? 0 });
  return (
    <div className="usage-time-layout">
      <div className="usage-time-secondary">
        <section
          {...surfaceAttributes(
            { frame: "card", edge: "all", radius: "card", variant: "card" },
            "usage-panel usage-hourly-chart",
          )}
          data-usage-chart="hourly"
        >
          <div className="usage-section-heading">
            <div>
              {/* The grouping select beside it names the bars, so the title does not repeat it. */}
              <Heading size="item" level={3}>
                {t("Time analysis")}
              </Heading>
              <Text as="p" size="caption" tone="muted" leading="inherit" className="usage-muted">
                {hourlyKind === "line"
                  ? `${hourlyAverageLabel} ${formatMetric(hourlyAverage, metric)}`
                  : null}
              </Text>
            </div>
            <div className="usage-controls">
              {controls}
              <Select
                hideLabel
                label={t("Time grouping")}
                value={intervalMode === "clock" ? "clock" : chronologicalResolution}
                onValueChange={(value) => setChosenMode(value as "clock" | UsageResolution)}
                options={[{ value: "clock", label: t("Hour of day") }, ...resolutionOptions]}
              />
              <Select
                hideLabel
                label={t("Group by")}
                value={groupBy}
                onValueChange={(value) => setGroupBy(value as TimeGroup)}
                options={[
                  { value: "none", label: t("No grouping") },
                  { value: "provider", label: t("Provider") },
                  { value: "account", label: t("Account") },
                  { value: "accountKind", label: t("Account type") },
                  { value: "actorKind", label: t("Agent role") },
                ]}
              />
              <UsageChartKindControl panel="hourly" kind={hourlyKind} onChange={setHourlyKind} />
            </div>
          </div>
          {grouped ? (
            <div className="usage-provider-legend">
              {groupSeries.map((item, index) => (
                <span key={item.key} className="inline-flex min-w-0 items-center gap-1 px-1">
                  {hourlyKind === "line" ? (
                    <SeriesSwatch
                      color={groupColor(item.key)}
                      pattern={(["solid", "dash", "dot"] as const)[index % 3]}
                    />
                  ) : (
                    <BarSwatch color={groupColor(item.key)} index={index} />
                  )}
                  {groupBy === "accountKind" || groupBy === "actorKind" ? (
                    <Text as="span" size="caption" tone="inherit" leading="inherit">
                      {usageLabel(item.label)}
                    </Text>
                  ) : (
                    <SeriesIdentity item={item} dimension={groupBy} />
                  )}
                </span>
              ))}
            </div>
          ) : null}
          {hourlyKind === "line" ? (
            <LineChart
              label={hourlyChartLabel}
              data={hourlyData.map((datum) => ({
                key: datum.key,
                label: datum.label,
                axisLabel: datum.axisLabel,
                values: grouped
                  ? Object.fromEntries(
                      groupSeries.map((item) => [item.key, datum.groups[item.key] ?? 0]),
                    )
                  : { value: datum.value },
              }))}
              series={
                grouped
                  ? groupSeries.map((item, index) => ({
                      key: item.key,
                      label: groupName(item),
                      color: groupColor(item.key),
                      pattern: (["solid", "dash", "dot"] as const)[index % 3],
                    }))
                  : [
                      {
                        key: "value",
                        label: metricName(metric),
                        color: "var(--accent)",
                        area: true,
                      },
                    ]
              }
              height={HOURLY_LINE_HEIGHT}
              curve="linear"
              legend={false}
              formatValue={(value) => formatMetric(value, metric)}
              formatTick={(value) => formatMetricTick(value, metric)}
              onActiveChange={(_, datum) => setActiveBar(datum?.key ?? null)}
            />
          ) : (
            <BarChart
              label={hourlyChartLabel}
              period={
                underOneDay
                  ? formatUsageWindow(window)
                  : dateRange(dateLabel(window.start), dateLabel(window.end - 1))
              }
              data={hourlyData.map((datum) => ({
                key: datum.key,
                label: datum.label,
                axisLabel: datum.axisLabel,
                value: datum.value,
                ...(grouped
                  ? { values: groupSeries.map((item) => datum.groups[item.key] ?? 0) }
                  : {}),
              }))}
              {...(grouped
                ? {
                    stacked: true,
                    legend: false,
                    seriesLabels: groupSeries.map(groupName),
                    seriesColors: groupSeries.map((item) => groupColor(item.key)),
                  }
                : {})}
              height={HOURLY_BAR_HEIGHT}
              formatValue={(value) => formatMetric(value, metric)}
              formatTick={(value) => formatMetricTick(value, metric)}
              averageLabel={hourlyAverageLabel}
              valueLabel={metricName(metric)}
              onActiveChange={(datum) => setActiveBar(datum?.key ?? null)}
            />
          )}
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            <Text as="b" size="caption" tone="primary" weight="medium" leading="inherit">
              {activeDatum ? activeDatum.label : t("Whole period")}
            </Text>
            <Text as="span" size="caption" tone="secondary" leading="inherit">
              <ContributorBreakdown
                contributors={(activeDatum?.contributors ?? periodContributors).values()}
                metric={metric}
              />
            </Text>
          </div>
        </section>
        {calendarDays.length >= 56 && (
          <section
            {...surfaceAttributes(
              { frame: "card", edge: "all", radius: "card", variant: "card" },
              "usage-panel",
            )}
            data-usage-chart="calendar"
          >
            <div className="usage-section-heading">
              <Heading size="item" level={3}>
                {t("Daily activity")}
              </Heading>
              <Text as="span" size="caption" tone="muted" leading="inherit">
                {t("Latest 90 days within the selected interval")}
              </Text>
            </div>
            <ActivityHeatmap
              days={calendarDays}
              thresholds={(() => {
                const maximum = Math.max(0, ...calendarDays.map((day) => day.count));
                return [maximum * 0.25, maximum * 0.5, maximum * 0.75];
              })()}
              label={t("Daily activity")}
              period={`${calendarDays[0].date} – ${calendarDays[calendarDays.length - 1].date}`}
              unit={{ one: "", other: "" }}
              formatValue={(value) => formatMetric(value, metric)}
              onSelectDate={(date) => {
                const start = new Date(`${date}T00:00:00`).getTime();
                drillIntoWindow({
                  start: Math.max(start, window.start),
                  end: Math.min(addDays(start, 1), window.end),
                });
              }}
            />
          </section>
        )}
      </div>
      <section
        {...surfaceAttributes(
          { frame: "card", edge: "all", radius: "card", variant: "card" },
          "usage-panel usage-week-panel",
        )}
        data-usage-chart="week"
      >
        <div className="usage-section-heading">
          <div>
            <Heading size="item" level={3}>
              {t("Day and hour activity")}
            </Heading>
            <Text as="p" size="caption" tone="muted" leading="inherit" className="usage-muted">
              <MetaLine
                items={[
                  weekStarts.length > 1 &&
                    t("Week {p0} of {p1}", {
                      p0: formatNumber(page + 1),
                      p1: formatNumber(weekStarts.length),
                    }),
                  metricName(metric),
                ]}
              />
            </Text>
          </div>
          <div className="usage-controls">
            {isDrilldownActive && (
              <Button
                variant="ghost"
                size="sm"
                startIcon={<ChevronLeft className="icon-sm" />}
                onClick={resetDrilldown}
              >
                {t("Back to all days")}
              </Button>
            )}
            <div className="usage-week-nav">
              <Button
                variant="ghost"
                iconOnly
                label={t("Previous week")}
                disabled={page === 0}
                disabledReason={t("This is the first week of the period.")}
                onClick={() => setWeekOffset((value) => value + 1)}
              >
                <ChevronLeft className="icon-sm" />
              </Button>
              <Text as="span" size="caption" tone="muted" leading="inherit">
                {dateRange(weekdayLabel(from), weekdayLabel(dates[dates.length - 1]))}
              </Text>
              <Button
                variant="ghost"
                iconOnly
                label={t("Next week")}
                disabled={page === weekStarts.length - 1}
                disabledReason={t("This is the last week of the period.")}
                onClick={() => setWeekOffset((value) => Math.max(0, value - 1))}
              >
                <ChevronRight className="icon-sm" />
              </Button>
            </div>
          </div>
        </div>
        <HeatScale className="mt-2" />
        <div
          className={[
            "usage-week-grid",
            dates.length === 1
              ? "max-w-xs"
              : dates.length === 2
                ? "max-w-md"
                : dates.length === 3
                  ? "max-w-xl"
                  : "",
          ]
            .filter(Boolean)
            .join(" ")}
          ref={hourGrid}
          role="grid"
          aria-label={t("Day and hour activity")}
          onFocus={(event) => {
            const cell = event.target;
            if (!(cell instanceof HTMLButtonElement) || !cell.dataset.usageHour) return;
            const previous = event.currentTarget.querySelector<HTMLButtonElement>(
              '[data-usage-hour][tabindex="0"]',
            );
            if (previous && previous !== cell) previous.tabIndex = -1;
            cell.tabIndex = 0;
            focusedHour.current = cell.dataset.usageHour;
          }}
          style={
            {
              "--usage-week-columns": dates.length,
            } as CSSProperties
          }
        >
          <div role="row" className="usage-week-row">
            <Text size="caption" tone="muted" leading="inherit" role="columnheader">
              {t("Time")}
            </Text>
            {dates.map((date) => (
              <Text
                size="caption"
                tone="muted"
                leading="inherit"
                key={date}
                role="columnheader"
                aria-label={formatDate(date, { weekday: "long", day: "numeric", month: "long" })}
              >
                <Text as="b" size="inherit" tone="primary" weight="medium">
                  {formatDate(date, { weekday: "short" })}
                </Text>
                <span aria-hidden="true">
                  {new Date(date).getDate() === 1 || date === dates[0]
                    ? formatDate(date, { day: "numeric", month: "short" })
                    : formatDate(date, { day: "numeric" })}
                </span>
              </Text>
            ))}
          </div>
          {hours.map((hour, rowIndex) => (
            <div role="row" className="usage-week-row" key={hour.key}>
              <Text size="caption" tone="muted" leading="inherit" role="rowheader">
                {hour.label}
              </Text>
              {dates.map((day, columnIndex) => {
                const amount = cells.get(`${dayKey(day)}:${rowIndex}`) ?? 0;
                const start = new Date(day);
                start.setHours(rowIndex);
                const end = new Date(day);
                end.setHours(rowIndex + 1);
                const key = `${rowIndex}:${columnIndex}`;
                const outside = isHourOutside(day, rowIndex, window);
                const cellStart = Math.max(start.getTime(), window.start);
                const cellEnd = Math.min(end.getTime(), window.end);
                const isSelectedCell =
                  isDrilldownActive &&
                  !outside &&
                  cellStart === window.start &&
                  cellEnd === window.end;
                const state = hourCellState({
                  amount,
                  outside,
                  unpriced: unpricedHours.has(`${dayKey(day)}:${rowIndex}`),
                });
                const level =
                  state === "outside" || state === "unavailable" || amount === 0
                    ? 0
                    : amount / maximum <= 0.25
                      ? 1
                      : amount / maximum <= 0.5
                        ? 2
                        : amount / maximum <= 0.75
                          ? 3
                          : 4;
                const when = formatBucket(start.getTime(), "hour");
                const reading =
                  state === "outside"
                    ? t("Outside the selected period.")
                    : state === "unavailable"
                      ? t("Unavailable")
                      : `${state === "partial" ? "≥ " : ""}${formatMetric(amount, metric)}`;
                return (
                  <Button
                    role="gridcell"
                    key={day}
                    variant="item"
                    motion="none"
                    className="usage-hour-cell"
                    selected={isSelectedCell}
                    aria-selected={isSelectedCell || undefined}
                    textTone={
                      state === "unavailable" || state === "outside"
                        ? "muted"
                        : level === 4
                          ? "on-solid"
                          : level === 1
                            ? "secondary"
                            : "primary"
                    }
                    disabled={outside}
                    disabledReason={t("Outside the selected period.")}
                    tabIndex={defaultHour === key ? 0 : -1}
                    data-usage-hour={key}
                    data-state={state}
                    data-level={level}
                    aria-label={`${when}: ${reading}${outside ? "" : `. ${isSelectedCell ? t("Clear selection") : t("Select to filter to this hour.")}`}`}
                    tooltip={`${when}: ${reading}`}
                    tooltipWide
                    tooltipDetails={[
                      <HourDetails
                        key="details"
                        entries={details.get(`${dayKey(day)}:${rowIndex}`)}
                        metric={metric}
                      />,
                    ]}
                    onClick={() =>
                      isSelectedCell
                        ? popDrilldown()
                        : drillIntoWindow({ start: cellStart, end: cellEnd })
                    }
                    onKeyDown={(event) => {
                      // Home/End jump along the row; with Ctrl they jump along the column.
                      const edge = event.ctrlKey || event.metaKey;
                      const rows = hours.length;
                      const columns = dates.length;
                      const move: Record<
                        string,
                        { from: { row: number; column: number }; step: [number, number] }
                      > = {
                        ArrowLeft: { from: { row: rowIndex, column: columnIndex }, step: [0, -1] },
                        ArrowRight: { from: { row: rowIndex, column: columnIndex }, step: [0, 1] },
                        ArrowUp: { from: { row: rowIndex, column: columnIndex }, step: [-1, 0] },
                        ArrowDown: { from: { row: rowIndex, column: columnIndex }, step: [1, 0] },
                        Home: edge
                          ? { from: { row: -1, column: columnIndex }, step: [1, 0] }
                          : { from: { row: rowIndex, column: -1 }, step: [0, 1] },
                        End: edge
                          ? { from: { row: rows, column: columnIndex }, step: [-1, 0] }
                          : { from: { row: rowIndex, column: columns }, step: [0, -1] },
                      };
                      const action = move[event.key];
                      if (!action) return;
                      event.preventDefault();
                      const next = nextSelectableCell(
                        action.from,
                        action.step[0],
                        action.step[1],
                        { rows, columns },
                        (row, column) => !isHourOutside(dates[column], row, window),
                      );
                      if (next === action.from) return;
                      const grid = event.currentTarget.closest('[role="grid"]');
                      const target = grid?.querySelector<HTMLButtonElement>(
                        `[data-usage-hour="${next.row}:${next.column}"]`,
                      );
                      target?.focus();
                    }}
                  >
                    <Text size="caption" tone="inherit" leading="inherit" aria-hidden>
                      {state === "unavailable"
                        ? "—"
                        : amount > 0
                          ? formatMetricTick(amount, metric)
                          : ""}
                    </Text>
                  </Button>
                );
              })}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
