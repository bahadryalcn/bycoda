import { useT } from "../../../shared/i18n";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import type { AutomationOverviewCounts, AutomationStatusFilter } from "../model/automationOverview";

export function AutomationOverview({
  counts,
  statusFilter,
  onStatusChange,
}: {
  counts: AutomationOverviewCounts;
  statusFilter: AutomationStatusFilter;
  onStatusChange: (status: AutomationStatusFilter) => void;
}) {
  const t = useT();
  return (
    <div className="automation-overview shrink-0 px-3 pt-2" data-automation-overview="">
      <SegmentedControl
        label={t("Status")}
        value={statusFilter}
        onValueChange={(value) => onStatusChange(value as AutomationStatusFilter)}
        options={[
          { value: "all", label: t("All"), count: counts.all || null },
          { value: "active", label: t("Active"), count: counts.active || null },
          { value: "paused", label: t("Paused"), count: counts.paused || null },
          { value: "attention", label: t("Needs attention"), count: counts.needsAttention || null },
        ]}
      />
    </div>
  );
}
