import { useFormat, useT } from "../../../shared/i18n";
import { LineChart } from "../../../shared/ui/Charts";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { extractViewerTrend, type LiveStatusEvent } from "../model/liveActivity";

/** Viewer count trend over time; hides quietly until at least two viewer samples exist. */
export function LiveViewerTrend({ events }: { events: readonly LiveStatusEvent[] }) {
  const t = useT();
  const { formatDate, formatNumber } = useFormat();
  const points = extractViewerTrend(events);
  if (points.length < 2) return null;

  const middleIndex = Math.floor(points.length / 2);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <SectionLabel as="h4">{t("Viewer trend")}</SectionLabel>
      <LineChart
        label={t("Viewer trend")}
        curve="smooth"
        legend={false}
        formatValue={(value) => formatNumber(value, { maximumFractionDigits: 0 })}
        formatTick={(value) => formatNumber(value, { maximumFractionDigits: 0 })}
        series={[{ key: "viewers", label: t("Viewers"), area: true }]}
        data={points.map((point, index) => ({
          key: point.key,
          label: formatDate(point.at, { timeStyle: "medium" }),
          axisLabel:
            index === 0 || index === points.length - 1 || index === middleIndex
              ? formatDate(point.at, { timeStyle: "short" })
              : undefined,
          values: { viewers: point.viewers },
        }))}
      />
    </div>
  );
}
