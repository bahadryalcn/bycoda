import { formatDate, t, useFormat, useLocale } from "../../../shared/i18n";
import { LineChart, type LineChartDatum, type LineChartSeries } from "../../../shared/ui/Charts";
import type { AutomationRun } from "../model/automations";
import { buildAutomationRunTrend } from "../model/automationTrend";

/**
 * 7-day local calendar run trend rendered from the full run history (before list slicing).
 * Plots total runs as a filled area series and adds a dashed problems series when failures
 * or needs-input runs occurred during the window.
 */
export function AutomationTrend({ runs, now }: { runs: readonly AutomationRun[]; now?: number }) {
  useLocale();
  const { formatNumber } = useFormat();
  const trend = buildAutomationRunTrend(runs, { now });
  if (trend.totalRuns === 0) return null;

  const data: LineChartDatum[] = trend.days.map((day) => ({
    key: day.key,
    label: formatDate(day.dayStart, { weekday: "short", month: "short", day: "numeric" }),
    axisLabel: formatDate(day.dayStart, { month: "short", day: "numeric" }),
    values: {
      runs: day.runs,
      ...(trend.hasProblems ? { problems: day.problems } : {}),
    },
  }));

  const series: LineChartSeries[] = [
    {
      key: "runs",
      label: t("Runs"),
      color: "var(--ui-tone-accent-fg)",
      area: true,
    },
    ...(trend.hasProblems
      ? [
          {
            key: "problems",
            label: t("Problems"),
            color: "var(--ui-tone-danger-fg)",
            dashed: true,
            area: false,
          },
        ]
      : []),
  ];

  return (
    <div className="automation-trend px-3 pt-3 pb-1" data-automation-trend="">
      <LineChart
        label={t("Runs over the last 7 days")}
        data={data}
        series={series}
        height={120}
        formatValue={(value) => formatNumber(value)}
        formatTick={(value) => formatNumber(value)}
        legend={trend.hasProblems}
      />
    </div>
  );
}
