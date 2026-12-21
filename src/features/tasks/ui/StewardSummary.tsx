import { useT, useFormat } from "../../../shared/i18n";
import { StatRow, StatTile } from "../../../shared/ui/StatTile";
import { SubTabs } from "../../../shared/ui/SubTabs";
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
  const items = states.map((value) => ({ value, label: labels[value] }));
  return (
    <>
      <StatRow label={t("Stewards")}>
        {items.map(({ value, label }) => (
          <StatTile
            key={value}
            label={label}
            value={formatNumber(stewards.filter((row) => matchesSteward(row, value)).length)}
          />
        ))}
      </StatRow>
      <SubTabs<StewardFilter>
        wrap
        label={t("Status")}
        value={filter}
        onValueChange={onFilter}
        items={[{ value: "all", label: t("All") }, ...items]}
      />
    </>
  );
}
