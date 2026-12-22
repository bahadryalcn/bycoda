import { useState, type KeyboardEvent } from "react";
import { formatNumber, t, useLocale } from "../../../shared/i18n";
import { Text } from "../../../shared/ui/Text";
import { Tooltip } from "../../../shared/ui/Tooltip";
import {
  TreeRow,
  TreeRowIcon,
  TreeRowLabel,
  TreeRowToggle,
  TreeRowTrailing,
} from "../../../shared/ui/TreeRow";
import {
  TOP_SESSION_LIMIT,
  recordedSessionTreeRows,
  sessionAccountParts,
  topRecordedSessionTreeRows,
  type RecordedSessionTreeRow,
} from "../model/recordedSessionRows";
import type { UsageMetric, UsageSessionTreeNode } from "../model/usageAnalytics";
import { formatMetric, metricName } from "./UsageCharts";
import { UsageProviderIdentity, usageAccountLabel, usageLabel } from "./UsageProviderIdentity";

/** Shared width of the right-aligned metric columns, so every row lines up; narrower in a narrow
 *  pane so the session title keeps readable room. */
const METRIC_COLUMN = "w-20 shrink-0 text-end @max-[30rem]:w-16";
const CLI_ID =
  /^(?:rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-)?[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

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
  const [active, setActive] = useState<string | null>(null);
  const rows = recordedSessionTreeRows(nodes);
  const shown = visibleRows(topRecordedSessionTreeRows(rows, metric), expanded);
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
      <div className="flex w-full min-w-0 items-center justify-end gap-2 px-2" aria-hidden="true">
        {(["duration", "tokens", "cost"] as const).map((key) => (
          <Text key={key} size="caption" tone="muted" className={METRIC_COLUMN}>
            {metricName(key)}
          </Text>
        ))}
      </div>
      <div role="tree" aria-label={t("Recorded sessions")} className="grid w-full min-w-0">
        {shown.map(({ row, depth }, index) => {
          const label = CLI_ID.test(row.label)
            ? `${usageLabel(row.projectLabel)} · ${row.label.slice(-6)}`
            : row.label;
          const count = subagentCount(row);
          const open = expanded.has(row.key);
          const ownDuration =
            row.children.length && row.ownDisplay.duration != null ? row.ownDisplay.duration : null;
          const subagents =
            count === 0
              ? null
              : count === 1
                ? t("1 subagent")
                : t("{p0} subagents", { p0: formatNumber(count) });
          // Quiet details: the role names only subagents (a main session is the default), and an
          // account shows once, without raw ids or a repeated kind.
          const parts = sessionAccountParts(row);
          const role =
            depth > 0 || row.actorKind !== "main" ? usageLabel(row.actorKindLabel) : null;
          const account = parts.account ? usageAccountLabel(parts.account) : null;
          const kind = parts.kind ? usageLabel(parts.kind) : null;
          const details = [role, account, kind].filter(Boolean).join(" · ");
          // The row reads as one sentence: the metric cells carry no visible column names.
          const name = [
            label,
            details,
            subagents,
            `${metricName("duration")} ${metricText(row.duration, "duration")}`,
            ownDuration != null
              ? t("own {p0}", { p0: formatMetric(ownDuration, "duration") })
              : null,
            `${metricName("tokens")} ${metricText(row.tokens, "tokens")}`,
            `${metricName("cost")} ${metricText(row.cost, "cost")}`,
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
              <TreeRowLabel title={row.label}>{label}</TreeRowLabel>
              <TreeRowTrailing className="min-w-0 max-w-[75%]">
                {details && details !== t("Default account") ? (
                  <Text
                    as="span"
                    size="caption"
                    tone="muted"
                    leading="inherit"
                    className="min-w-0"
                    truncate
                  >
                    {details}
                  </Text>
                ) : null}
                {subagents ? (
                  <Text
                    as="span"
                    size="caption"
                    tone="muted"
                    leading="inherit"
                    className="shrink-0"
                    truncate
                  >
                    {subagents}
                  </Text>
                ) : null}
                <Text
                  as="span"
                  size="caption"
                  tone="secondary"
                  leading="inherit"
                  className={METRIC_COLUMN}
                  truncate
                >
                  {ownDuration != null ? (
                    <Tooltip label={t("own {p0}", { p0: formatMetric(ownDuration, "duration") })}>
                      <span>{metricText(row.duration, "duration")}</span>
                    </Tooltip>
                  ) : (
                    metricText(row.duration, "duration")
                  )}
                </Text>
                <Text
                  as="span"
                  size="caption"
                  tone="muted"
                  leading="inherit"
                  className={METRIC_COLUMN}
                  truncate
                >
                  {metricText(row.tokens, "tokens")}
                </Text>
                <Text
                  as="span"
                  size="caption"
                  tone={row.cost == null ? "muted" : "primary"}
                  leading="inherit"
                  className={METRIC_COLUMN}
                  truncate
                >
                  {metricText(row.cost, "cost")}
                </Text>
              </TreeRowTrailing>
            </TreeRow>
          );
        })}
      </div>
      {rows.length > TOP_SESSION_LIMIT ? (
        <Text as="p" size="caption" tone="muted">
          {t("Top {p0}", { p0: formatNumber(TOP_SESSION_LIMIT) })}
        </Text>
      ) : null}
    </div>
  );
}
