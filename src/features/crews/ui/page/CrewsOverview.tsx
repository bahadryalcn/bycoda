import { formatNumber, t, useLocale } from "../../../../shared/i18n";
import { StatRow, StatTile } from "../../../../shared/ui/StatTile";
import type { CrewOverview, CrewsStatusFilter } from "../../model/crewOverview";

export type CrewsOverviewProps = {
  overview: CrewOverview;
  activeTab: "teams" | "members";
  statusFilter: CrewsStatusFilter;
  onSelectTeams: () => void;
  onSelectMembers: () => void;
  onSelectOngoing: () => void;
  onSelectAttention: () => void;
};

/** Full-width 4-tile Control Room KPI strip above the Crews tabs. */
export function CrewsOverview({
  overview,
  activeTab,
  statusFilter,
  onSelectTeams,
  onSelectMembers,
  onSelectOngoing,
  onSelectAttention,
}: CrewsOverviewProps) {
  useLocale();
  return (
    <div className="w-full min-w-0 shrink-0" data-crews-overview="">
      <StatRow label={t("Crews overview")}>
        <StatTile
          label={t("Teams")}
          value={formatNumber(overview.teams)}
          selected={activeTab === "teams" && statusFilter === "all"}
          onOpen={onSelectTeams}
        />
        <StatTile
          label={t("Members")}
          value={formatNumber(overview.members)}
          selected={activeTab === "members"}
          onOpen={onSelectMembers}
        />
        <StatTile
          label={t("Ongoing work")}
          value={formatNumber(overview.ongoingCount)}
          selected={activeTab === "teams" && statusFilter === "ongoing"}
          onOpen={onSelectOngoing}
        />
        <StatTile
          label={t("Needs attention")}
          value={formatNumber(overview.attentionCount)}
          selected={activeTab === "teams" && statusFilter === "attention"}
          onOpen={onSelectAttention}
        />
      </StatRow>
    </div>
  );
}
