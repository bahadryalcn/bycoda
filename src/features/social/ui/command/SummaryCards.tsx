import { formatNumber, t } from "../../../../shared/i18n";
import { Meter } from "../../../../shared/ui/Meter";
import { StatRow, StatTile } from "../../../../shared/ui/StatTile";
import type { AiSummary } from "../../model/socialActions";
import type { SocialScreenProps } from "../shell/screens";
import { summaryCards } from "./commandModel";

export type SummaryCardsProps = {
  summary?: AiSummary;
  /** Upcoming scheduled post count from the Control Room snapshot; falls back to summary.pending. */
  scheduledCount?: number;
  /** Unread unified inbox count when loaded; falls back to summary.newPeople when absent. */
  unreadCount?: number;
  /** True when the unread inbox page has more items beyond the fetched limit. */
  unreadHasMore?: boolean;
  /** Total items needing attention (approvals + NEEDS_HUMAN + account requests + unhealthy accounts). */
  attentionCount?: number;
  /** When supplied, renders the clickable 4-tile Control Room StatRow. */
  onNavigate?: SocialScreenProps["onNavigate"];
  /** Optional handler for opening the Needs attention tile (e.g. scrolling to WaitingForYou). */
  onOpenAttention?: () => void;
};

/** Four KPIs: legacy static summary row without `onNavigate`, or clickable Control Room tiles. */
export function SummaryCards({
  summary,
  scheduledCount,
  unreadCount,
  unreadHasMore = false,
  attentionCount,
  onNavigate,
  onOpenAttention,
}: SummaryCardsProps) {
  if (!onNavigate) {
    return (
      <StatRow label={t("Summary")}>
        {summaryCards(summary).map((card) => (
          <StatTile key={card.key} label={card.label} value={card.value}>
            {card.key === "reply" && card.percent !== undefined ? (
              <Meter label={card.label} value={card.percent} tone="accent" />
            ) : null}
          </StatTile>
        ))}
      </StatRow>
    );
  }

  const scheduledValue =
    scheduledCount !== undefined
      ? formatNumber(scheduledCount)
      : summary
        ? formatNumber(summary.pending)
        : "—";
  const sentTodayValue = summary ? formatNumber(summary.sentToday) : "—";
  const showUnread = unreadCount !== undefined;
  const thirdLabel = showUnread ? t("Unread") : t("New people");
  const thirdValue = showUnread
    ? unreadHasMore
      ? `${formatNumber(unreadCount)}+`
      : formatNumber(unreadCount)
    : summary
      ? formatNumber(summary.newPeople)
      : "—";
  const showAttention = attentionCount !== undefined && attentionCount > 0;
  const replyPercent = summary
    ? Math.max(0, Math.min(100, Math.round(summary.replyRate * 100)))
    : undefined;
  const replyValue = summary
    ? formatNumber(summary.replyRate, { style: "percent", maximumFractionDigits: 0 })
    : "—";

  return (
    <StatRow label={t("Summary")}>
      <StatTile
        label={t("Scheduled")}
        value={scheduledValue}
        onOpen={() => onNavigate("content")}
      />
      <StatTile
        label={t("Sent today")}
        value={sentTodayValue}
        onOpen={() => onNavigate("analytics")}
      />
      <StatTile
        label={thirdLabel}
        value={thirdValue}
        onOpen={() => onNavigate(showUnread ? "inbox" : "audience")}
      />
      {showAttention ? (
        <StatTile
          label={t("Needs attention")}
          value={formatNumber(attentionCount)}
          onOpen={onOpenAttention ?? (() => onNavigate("accounts", { filter: "attention" }))}
        />
      ) : (
        <StatTile label={t("Reply rate")} value={replyValue} onOpen={() => onNavigate("inbox")}>
          {replyPercent !== undefined ? (
            <Meter label={t("Reply rate")} value={replyPercent} tone="accent" />
          ) : null}
        </StatTile>
      )}
    </StatRow>
  );
}
