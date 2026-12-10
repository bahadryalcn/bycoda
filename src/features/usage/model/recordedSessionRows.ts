import { HARNESSES, HARNESS_TITLE } from "../../../shared/model/harnessIdentity";
import type { UsageSessionMetrics, UsageSessionTreeNode, sessionUsage } from "./usageAnalytics";

/**
 * Session titles are stored as "<harness> · <title>". The icon already names the provider, so the
 * prefix is removed from the label. The prefix comes from the session's own harness, while the row
 * provider is the first recorded turn's harness, so a known prefix also decides the provider.
 */
export function splitSessionTitle(
  title: string,
  provider: string,
): { label: string; provider: string } {
  const separator = title.indexOf(" · ");
  if (separator <= 0) return { label: title, provider };
  const prefix = title.slice(0, separator).trim().toLowerCase();
  const harness = HARNESSES.find(
    (id) => id === prefix || HARNESS_TITLE[id].toLowerCase() === prefix,
  );
  if (!harness) return { label: title, provider };
  const label = title.slice(separator + 3).trim();
  return { label: label || title, provider: harness };
}

function nullableMetrics(metrics: UsageSessionMetrics) {
  return {
    duration: metrics.timedTurns ? metrics.duration : null,
    cost: metrics.meteredTurns > metrics.unpricedTurns ? metrics.cost : null,
    tokens: metrics.meteredTurns ? metrics.tokens : null,
    input: metrics.meteredTurns ? metrics.input : null,
    output: metrics.meteredTurns ? metrics.output : null,
    cacheRead: metrics.meteredTurns ? metrics.cacheRead : null,
    cacheWrite: metrics.meteredTurns ? metrics.cacheWrite : null,
  };
}

/** Preserve missing measurements as unavailable in the continuous session table. */
export function recordedSessionRows(rows: ReturnType<typeof sessionUsage>) {
  return rows.map((row) => {
    const { label, provider } = splitSessionTitle(row.title || row.key, row.provider);
    return {
      ...row,
      provider,
      label,
      ...nullableMetrics(row),
    };
  });
}

export type RecordedSessionTreeRow = Omit<UsageSessionTreeNode, "children"> & {
  label: string;
  duration: number | null;
  cost: number | null;
  tokens: number | null;
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  ownDisplay: ReturnType<typeof nullableMetrics>;
  children: RecordedSessionTreeRow[];
};

/** Formats a Parent -> Subagent tree for display while preserving missing measurements as null. */
export function recordedSessionTreeRows(
  nodes: readonly UsageSessionTreeNode[],
): RecordedSessionTreeRow[] {
  return nodes.map((node) => {
    const { label, provider } = splitSessionTitle(node.title || node.key, node.provider);
    return {
      ...node,
      provider,
      label: node.subagentLabel || label,
      ...nullableMetrics(node.total),
      ownDisplay: nullableMetrics(node.own),
      children: recordedSessionTreeRows(node.children),
    };
  });
}
