import { Button } from "../../../shared/ui/Button";
import { t } from "../../../shared/i18n";
import { StatRow, StatTile } from "../../../shared/ui/StatTile";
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
  const tiles = [
    { value: "ssh", label: t("Saved SSH") },
    { value: "online", label: t("Online Hosts") },
    { value: "unreachable", label: t("Unreachable Hosts") },
    { value: "running", label: t("Running forwards") },
  ] as const;
  return (
    <div className="flex shrink-0 flex-col gap-2 px-4">
      <StatRow label={t("Server overview")}>
        {tiles.map(({ value, label }) => (
          <StatTile
            key={value}
            label={label}
            value={counts[value] ?? t("Unavailable")}
            selected={filter === value}
            onOpen={() => onChange(filter === value ? "all" : value)}
          />
        ))}
      </StatRow>
      <div className="flex min-w-0 items-center gap-2">
        <Button variant="chip" pressed={filter === "all"} onClick={() => onChange("all")}>
          {t("All servers")}
        </Button>
        <SegmentedControl
          label={t("Server filter")}
          value={filter}
          onValueChange={(value) => onChange(value as OverviewFilter)}
          options={[
            { value: "ssh", label: t("SSH") },
            { value: "online", label: t("Online") },
            { value: "unreachable", label: t("Unreachable") },
            { value: "running", label: t("Forwards") },
          ]}
        />
      </div>
    </div>
  );
}
