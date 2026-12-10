import { useState, type KeyboardEvent } from "react";
import { formatNumber, t, useLocale } from "../../../shared/i18n";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { Text } from "../../../shared/ui/Text";
import {
  TreeRow,
  TreeRowIcon,
  TreeRowLabel,
  TreeRowToggle,
  TreeRowTrailing,
} from "../../../shared/ui/TreeRow";
import { recordedSessionTreeRows, type RecordedSessionTreeRow } from "../model/recordedSessionRows";
import type { UsageMetric, UsageSessionTreeNode } from "../model/usageAnalytics";
import { formatMetric, formatUsagePercent, metricName } from "./UsageCharts";
import { UsageProviderIdentity, usageAccountLabel, usageLabel } from "./UsageProviderIdentity";

/** Roots shown before "Show all"; a long window can hold thousands of sessions. */
const VISIBLE_ROOTS = 50;

type VisibleRow = { row: RecordedSessionTreeRow; depth: number; parent: string | null };

function visibleRows(
  rows: readonly RecordedSessionTreeRow[],
  expanded: ReadonlySet<string>,
  depth = 0,
  parent: string | null = null,
): VisibleRow[] {
  return rows.flatMap((row) => [
    { row, depth, parent },
    ...(expanded.has(row.key) ? visibleRows(row.children, expanded, depth + 1, row.key) : []),
  ]);
}

const subagentCount = (row: RecordedSessionTreeRow): number =>
  row.children.reduce((count, child) => count + 1 + subagentCount(child), 0);

const metricText = (value: number | null, metric: UsageMetric) =>
  value == null ? "—" : formatMetric(value, metric);

/**
 * Ledger sessions as an expandable Parent -> Subagent tree. A parent row shows totals that include
 * every subagent; its own share is named beside agent time.
 */
export function UsageSessionTree({
  nodes,
  metric,
}: {
  nodes: readonly UsageSessionTreeNode[];
  metric: UsageMetric;
}) {
  useLocale();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [showAll, setShowAll] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const rows = recordedSessionTreeRows(nodes);
  const roots = showAll ? rows : rows.slice(0, VISIBLE_ROOTS);
  const shown = visibleRows(roots, expanded);
  const shareTotal = rows.reduce((sum, row) => sum + (row[metric] ?? 0), 0);
  const tabStop = shown.some(({ row }) => row.key === active)
    ? active
    : (shown[0]?.row.key ?? null);
  const toggle = (key: string, open: boolean) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (open) next.add(key);
      else next.delete(key);
      return next;
    });
  const focusRow = (tree: Element | null, key: string) =>
    tree?.querySelector<HTMLElement>(`[data-usage-session="${CSS.escape(key)}"]`)?.focus();
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const { row, parent } = shown[index]!;
    const tree = event.currentTarget.closest('[role="tree"]');
    const open = expanded.has(row.key);
    let target: string | null = null;
    if (event.key === "ArrowDown") target = shown[index + 1]?.row.key ?? null;
    else if (event.key === "ArrowUp") target = shown[index - 1]?.row.key ?? null;
    else if (event.key === "Home") target = shown[0]?.row.key ?? null;
    else if (event.key === "End") target = shown[shown.length - 1]?.row.key ?? null;
    else if (event.key === "ArrowRight" && row.children.length) {
      if (open) target = row.children[0]!.key;
      else toggle(row.key, true);
    } else if (event.key === "ArrowLeft") {
      if (open) toggle(row.key, false);
      else target = parent;
    } else return;
    event.preventDefault();
    if (target) focusRow(tree, target);
  };
  return (
    <div className="grid min-w-0 justify-items-start gap-2">
      <div role="tree" aria-label={t("Recorded sessions")} className="grid w-full min-w-0">
        {shown.map(({ row, depth }, index) => {
          const count = subagentCount(row);
          const open = expanded.has(row.key);
          const ownDuration =
            row.children.length && row.ownDisplay.duration != null ? row.ownDisplay.duration : null;
          const share =
            depth > 0
              ? null
              : shareTotal
                ? formatUsagePercent(((row[metric] ?? 0) / shareTotal) * 100)
                : "—";
          const subagents =
            count === 0
              ? null
              : count === 1
                ? t("1 subagent")
                : t("{p0} subagents", { p0: formatNumber(count) });
          // The row reads as one sentence: the metric cells carry no visible column names.
          const name = [
            row.label,
            usageLabel(row.actorKindLabel),
            `${usageAccountLabel(row.accountLabel)} (${usageLabel(row.accountKindLabel)})`,
            subagents,
            `${metricName("duration")} ${metricText(row.duration, "duration")}`,
            ownDuration != null
              ? t("own {p0}", { p0: formatMetric(ownDuration, "duration") })
              : null,
            `${metricName("tokens")} ${metricText(row.tokens, "tokens")}`,
            `${metricName("cost")} ${metricText(row.cost, "cost")}`,
            share != null ? `${t("Share")} ${share}` : null,
          ]
            .filter(Boolean)
            .join(", ");
          return (
            <TreeRow
              key={row.key}
              depth={depth}
              aria-label={name}
              tabStop={row.key === tabStop}
              data-usage-session={row.key}
              aria-expanded={row.children.length ? open : undefined}
              onFocus={() => setActive(row.key)}
              onClick={() => {
                if (row.children.length) toggle(row.key, !open);
              }}
              onKeyDown={(event) => onKeyDown(event, index)}
            >
              <TreeRowToggle expanded={row.children.length ? open : undefined} />
              <TreeRowIcon>
                <UsageProviderIdentity provider={row.provider} label="" />
              </TreeRowIcon>
              <TreeRowLabel title={row.label}>{row.label}</TreeRowLabel>
              <TreeRowTrailing className="flex min-w-0 max-w-[70%] items-center gap-2">
                <Badge size="xs">{usageLabel(row.actorKindLabel)}</Badge>
                <Text as="span" size="caption" tone="secondary" leading="inherit" truncate>
                  {usageAccountLabel(row.accountLabel)}
                </Text>
                <Badge size="xs">{usageLabel(row.accountKindLabel)}</Badge>
                {subagents ? <Badge size="xs">{subagents}</Badge> : null}
                <Text as="span" size="caption" tone="primary" leading="inherit">
                  {metricText(row.duration, "duration")}
                  {ownDuration != null ? (
                    <Text as="span" size="inherit" tone="secondary">
                      {" "}
                      {t("own {p0}", { p0: formatMetric(ownDuration, "duration") })}
                    </Text>
                  ) : null}
                </Text>
                <Text as="span" size="caption" tone="primary" leading="inherit">
                  {metricText(row.tokens, "tokens")}
                </Text>
                <Text as="span" size="caption" tone="primary" leading="inherit">
                  {metricText(row.cost, "cost")}
                </Text>
                {share != null ? (
                  <Text as="span" size="caption" tone="secondary" leading="inherit">
                    {share}
                  </Text>
                ) : null}
              </TreeRowTrailing>
            </TreeRow>
          );
        })}
      </div>
      {!showAll && rows.length > VISIBLE_ROOTS ? (
        <Button variant="ghost" size="sm" onClick={() => setShowAll(true)}>
          {t("Show {p0} more", { p0: formatNumber(rows.length - VISIBLE_ROOTS) })}
        </Button>
      ) : null}
    </div>
  );
}
