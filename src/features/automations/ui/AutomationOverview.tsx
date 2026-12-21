import { t, useFormat, useLocale } from "../../../shared/i18n";
import { StatRow, StatTile } from "../../../shared/ui/StatTile";
import type { AutomationOverviewCounts, AutomationStatusFilter } from "../model/automationOverview";

/**
 * Four-tile Control Room KPI strip above the Automations workspace split.
 * Clicking a tile filters the list by status (or returns to All when clicked again).
 */
export function AutomationOverview({
  counts,
  statusFilter,
  onStatusChange,
}: {
  counts: AutomationOverviewCounts;
  statusFilter: AutomationStatusFilter;
  onStatusChange: (status: AutomationStatusFilter) => void;
}) {
  useLocale();
  const { formatNumber } = useFormat();
  const toggleStatus = (next: Exclude<AutomationStatusFilter, "all">) =>
    onStatusChange(statusFilter === next ? "all" : next);

  return (
    <div className="automation-overview shrink-0 px-3 pt-2" data-automation-overview="">
      <StatRow label={t("Overview")}>
        <StatTile
          label={t("All")}
          value={formatNumber(counts.all)}
          selected={statusFilter === "all"}
          onOpen={() => onStatusChange("all")}
        />
        <StatTile
          label={t("Active")}
          value={formatNumber(counts.active)}
          selected={statusFilter === "active"}
          onOpen={() => toggleStatus("active")}
        />
        <StatTile
          label={t("Paused")}
          value={formatNumber(counts.paused)}
          selected={statusFilter === "paused"}
          onOpen={() => toggleStatus("paused")}
        />
        <StatTile
          label={t("Needs attention")}
          value={formatNumber(counts.needsAttention)}
          selected={statusFilter === "attention"}
          onOpen={() => toggleStatus("attention")}
        />
      </StatRow>
    </div>
  );
}
