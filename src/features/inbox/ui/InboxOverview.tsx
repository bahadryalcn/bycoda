import type { CSSProperties } from "react";
import { t } from "../../../shared/i18n";
import { StatRow, StatTile } from "../../../shared/ui/StatTile";
import type { JumpEntry } from "../model/inboxQuickJump";
import { InboxQuickJump } from "./InboxQuickJump";

export type InboxMetric = JumpEntry & { count: number };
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
    <div className="flex shrink-0 items-center gap-1 px-2">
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
                />
              ))}
            </StatRow>
          </div>
        ) : null}
      </div>
      {jumpEnabled ? (
        <InboxQuickJump entries={[...sources, ...actions, ...metrics, ...records]} />
      ) : null}
    </div>
  );
}
