import { useT, useFormat } from "../../../shared/i18n";
import { Select } from "../../../shared/ui/Select";
import type { BoardSteward } from "../model/stewardClient";

const states = ["enabled", "running", "failed", "skipped"] as const;
export type StewardFilter = "all" | (typeof states)[number];
export function matchesSteward(
  steward: Pick<BoardSteward, "enabled" | "lastRunStatus">,
  filter: StewardFilter,
) {
  return (
    filter === "all" || (filter === "enabled" ? steward.enabled : steward.lastRunStatus === filter)
  );
}
export function StewardSummary({
  stewards,
  filter,
  onFilter,
}: {
  stewards: readonly BoardSteward[];
  filter: StewardFilter;
  onFilter: (value: StewardFilter) => void;
}) {
  const t = useT();
  const { formatNumber } = useFormat();
  const labels = {
    enabled: t("Enabled"),
    running: t("Running"),
    failed: t("Failed"),
    skipped: t("Skipped"),
  };
  const items = states.map((value) => {
    const count = stewards.filter((row) => matchesSteward(row, value)).length;
    const label = labels[value];
    return { value, label: count ? `${label} (${formatNumber(count)})` : label };
  });
  return (
    <Select
      hideLabel
      controlWidth="compact"
      label={t("Status")}
      value={filter}
      onValueChange={(value) => onFilter(value as StewardFilter)}
      options={[{ value: "all", label: t("All statuses") }, ...items]}
    />
  );
}
