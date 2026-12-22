import { t, useFormat } from "../../../shared/i18n";
import { StatRow, StatTile } from "../../../shared/ui/StatTile";
import type { skillOverview } from "../model/skillOverview";
export function SkillsOverview({
  overview,
  selected,
  onOpen,
  pending = false,
}: {
  /** This computer's list has not been read, so skill counts are unknown rather than zero. */
  pending?: boolean;
  overview: ReturnType<typeof skillOverview>;
  selected: string;
  onOpen: (key: "enabled" | "off" | "groups" | "machines") => void;
}) {
  const { formatNumber } = useFormat();
  return (
    <StatRow label={t("Skills")}>
      {(
        [
          ["enabled", t("Enabled")],
          ["off", t("Off")],
          ["groups", t("Groups")],
          ["machines", t("Remote machines")],
        ] as const
      ).map(([key, label]) => (
        <StatTile
          key={key}
          label={label}
          value={
            pending && (key === "enabled" || key === "off") ? "–" : formatNumber(overview[key])
          }
          selected={selected === key}
          onOpen={() => onOpen(key)}
        />
      ))}
    </StatRow>
  );
}
