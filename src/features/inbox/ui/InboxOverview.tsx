import type { CSSProperties } from "react";
import { t } from "../../../shared/i18n";
import { StatRow, StatTile } from "../../../shared/ui/StatTile";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import type { JumpEntry } from "../model/inboxQuickJump";
import { InboxQuickJump } from "./InboxQuickJump";

/** `selected` marks the figure whose list is shown; leave it unset where figures are not filters. */
export type InboxMetric = JumpEntry & { count: number; selected?: boolean };
export function InboxOverview({
  metrics,
  sources,
  records,
  actions = [],
  jumpEnabled = true,
}: {
  metrics: InboxMetric[];
  sources: JumpEntry[];
  records: JumpEntry[];
  actions?: JumpEntry[];
  jumpEnabled?: boolean;
}) {
  return (
    <div className="flex shrink-0 items-stretch px-2 @min-[56rem]/inbox:px-4">
      <div className="min-w-0 flex-1 overflow-x-auto">
        {metrics.length ? (
          <div style={{ minInlineSize: `${metrics.length * 9}rem` } as CSSProperties}>
            <StatRow label={t("Loaded items")}>
              {metrics.map((metric) => (
                <StatTile
                  key={metric.id}
                  label={metric.label}
                  value={metric.count}
                  onOpen={metric.open}
                  selected={metric.selected}
                />
              ))}
            </StatRow>
          </div>
        ) : null}
      </div>
      {jumpEnabled ? (
        // The stat row's hairlines run on under the shortcut, so the band reads as one row.
        <div
          {...surfaceAttributes(
            { frame: metrics.length ? "pane" : undefined, edge: "block" },
            "flex shrink-0 items-center",
          )}
        >
          <InboxQuickJump entries={[...sources, ...actions, ...metrics, ...records]} />
        </div>
      ) : null}
    </div>
  );
}
