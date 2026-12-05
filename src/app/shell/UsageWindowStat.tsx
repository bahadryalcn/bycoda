import { useFormat, useT } from "../../shared/i18n";
import { UsageMeter } from "../../shared/ui/UsageMeter";
import { useShowRemainingUsage } from "../../features/settings/model/displayPrefs";
import {
  clampUsedPercent,
  formatUsagePercentWith,
  formatWindowLabel,
  rateLimitWindowTooltipWith,
  type RateLimitWindow,
} from "../../features/providers/model/rateLimits";

export function UsageWindowStat({ window, now }: { window: RateLimitWindow; now: number }) {
  const t = useT();
  const format = useFormat();
  const showRemaining = useShowRemainingUsage();
  const pct = clampUsedPercent(window.usedPercent);
  const shown = showRemaining ? 100 - pct : pct;
  const label = formatWindowLabel(window.windowMinutes);
  const valueText = rateLimitWindowTooltipWith(window, now, showRemaining, t, format);
  const tone = pct >= 90 ? "danger" : pct >= 80 ? "warning" : "accent";
  return (
    <UsageMeter
      compact
      showLegend={false}
      showRemaining={showRemaining}
      label={label}
      inlineValue={formatUsagePercentWith(shown, format)}
      valueText={valueText}
      className="w-12 shrink-0"
      segments={[{ id: "used", label: t("used"), value: pct }]}
      limit={100}
      unit="%"
      decimals={0}
      tone={tone}
    />
  );
}
