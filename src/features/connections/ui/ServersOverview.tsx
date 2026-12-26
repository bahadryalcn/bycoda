import { useT } from "../../../shared/i18n";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import type { OverviewFilter, serverOverview } from "../model/serverOverview";

export function ServersOverview({
  counts,
  filter,
  onChange,
}: {
  counts: ReturnType<typeof serverOverview>["counts"];
  filter: OverviewFilter;
  onChange: (value: OverviewFilter) => void;
}) {
  const t = useT();
  return (
    <div className="shrink-0 px-4">
      {/* ui-drift-ignore: segmented-options -- All and four fixed server filters share one row and collapse to Select when narrow. */}
      <SegmentedControl
        label={t("Server filter")}
        value={filter}
        onValueChange={(value) => onChange(value as OverviewFilter)}
        options={[
          { value: "all", label: t("All"), count: counts.all || null },
          { value: "ssh", label: t("SSH"), count: counts.ssh || null },
          { value: "online", label: t("Online"), count: counts.online || null },
          { value: "unreachable", label: t("Unreachable"), count: counts.unreachable || null },
          { value: "running", label: t("Forwards"), count: counts.running || null },
        ]}
      />
    </div>
  );
}
