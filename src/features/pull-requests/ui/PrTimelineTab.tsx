import type { ReactNode } from "react";
import { formatNumber, useT } from "../../../shared/i18n";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { Text } from "../../../shared/ui/Text";

export type TimelineOrder = "newest" | "oldest";

type Props = {
  /** Conversation comments and commits; null while the activity is still unknown. */
  counts: { comments: number; commits: number } | null;
  order: TimelineOrder;
  onOrderChange: (order: TimelineOrder) => void;
  /** The activity rail itself, rendered by the owner in `order`. */
  children: ReactNode;
};

/**
 * The pull request's whole history on its own tab: comment and commit counters, a Newest/Oldest
 * order, and the owner's activity rail below.
 */
export function PrTimelineTab({ counts, order, onOrderChange, children }: Props) {
  const t = useT();
  return (
    <div className="flex min-w-0 flex-col gap-3" data-pr-timeline>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        {counts ? (
          <Text
            size="caption"
            tone="secondary"
            className="me-auto tabular-nums"
            data-pr-timeline-counts
          >
            {counts.comments === 1
              ? t("{p0} comment", { p0: formatNumber(counts.comments) })
              : t("{p0} comments", { p0: formatNumber(counts.comments) })}
            {" · "}
            {counts.commits === 1
              ? t("{p0} commit", { p0: formatNumber(counts.commits) })
              : t("{p0} commits", { p0: formatNumber(counts.commits) })}
          </Text>
        ) : (
          <span className="me-auto" />
        )}
        <SegmentedControl
          label={t("Timeline order")}
          selectionRole="radio"
          value={order}
          onValueChange={(next) => onOrderChange(next === "oldest" ? "oldest" : "newest")}
          options={[
            { value: "newest", label: t("Newest first") },
            { value: "oldest", label: t("Oldest first") },
          ]}
        />
      </div>
      {children}
    </div>
  );
}
