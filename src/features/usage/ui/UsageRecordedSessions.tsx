import { MetaLine } from "../../../shared/ui/MetaLine";
import type { ComponentProps } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Heading } from "../../../shared/ui/Heading";
import { InfoTooltip } from "../../../shared/ui/InfoPopover";
import { recordedSessionRows } from "../model/recordedSessionRows";
import type { UsageMetric, UsageSessionTreeNode, sessionUsage } from "../model/usageAnalytics";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { ContinuousUsageTable } from "./UsageCharts";
import { UsageSessionTree } from "./UsageSessionTree";
import { UsageProviderIdentity } from "./UsageProviderIdentity";

/** Recorded-turn sessions; kept apart from provider-log totals by design. */
export function UsageRecordedSessions({
  unavailable,
  stateKey,
  sessionRows,
  turnRows,
  selectedSession,
  onSelectSession,
  metric = "duration",
  sessionTree,
}: {
  unavailable: boolean;
  stateKey: string;
  /** Ledger sessions as a Parent -> Subagent tree; replaces the turn-based table when present. */
  sessionTree?: UsageSessionTreeNode[];
  sessionRows: ReturnType<typeof sessionUsage>;
  turnRows: ComponentProps<typeof ContinuousUsageTable>["rows"];
  selectedSession: string | null;
  onSelectSession: (key: string | null) => void;
  /** The page's selected metric; sessions fall back to agent time when no session has it. */
  metric?: UsageMetric;
}) {
  useLocale();
  // A failed read of the session logs is reported once, in the notice above the results.
  if (unavailable) return null;
  if (sessionTree) {
    const treeMetric =
      metric !== "duration" && sessionTree.some((node) => node.total[metric] > 0)
        ? metric
        : "duration";
    return (
      <section className="usage-sessions">
        <div className="usage-section-heading">
          <div className="flex items-center gap-1">
            <Heading size="item" level={3}>
              {t("Recorded sessions")}
            </Heading>
            <InfoTooltip label={t("Recorded sessions")}>
              {t(
                "Sessions and their subagents come from the Host usage ledger. A parent's totals include its subagents; own agent time excludes them.",
              )}
            </InfoTooltip>
          </div>
        </div>
        {sessionTree.length ? (
          <UsageSessionTree nodes={sessionTree} metric={treeMetric} />
        ) : (
          <EmptyState
            size="inline"
            kind="empty"
            className="usage-muted"
            description={t("No records")}
          />
        )}
      </section>
    );
  }
  const rows = recordedSessionRows(sessionRows);
  const tableMetric =
    metric !== "duration" && rows.some((row) => row[metric] != null) ? metric : "duration";
  return (
    <section className="usage-sessions">
      <ContinuousUsageTable
        stateKey={`${stateKey}:${tableMetric}`}
        caption={t("Recorded sessions")}
        metric={tableMetric}
        rows={rows}
        onSelect={onSelectSession}
        heading={
          <>
            <Heading size="item" level={3}>
              {t("Recorded sessions")}
            </Heading>
            <InfoTooltip label={t("Recorded sessions")}>
              {t(
                "Session tokens come from recorded turn metrics. Only whole turns inside the interval are included; these values are not added to provider-log totals.",
              )}
            </InfoTooltip>
          </>
        }
        actions={
          selectedSession ? (
            <Button variant="ghost" size="sm" onClick={() => onSelectSession(null)}>
              {t("All sessions")}
            </Button>
          ) : null
        }
      />
      {selectedSession &&
        sessionRows.map((row) => (
          <MetaLine
            key={row.key}
            items={[
              row.title,
              <UsageProviderIdentity key="provider" provider={row.provider} />,
              `${row.timedTurns}/${row.turns} ${t("turns with duration")}`,
              `${row.meteredTurns}/${row.turns} ${t("turns with tokens")}`,
              `${row.unpricedTurns} ${t("unpriced turns")}`,
            ]}
          />
        ))}
      {selectedSession && (
        <ContinuousUsageTable caption={t("Recorded turns")} rows={turnRows} metric={tableMetric} />
      )}
    </section>
  );
}
