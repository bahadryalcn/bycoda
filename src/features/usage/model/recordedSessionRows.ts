import { HARNESSES, HARNESS_TITLE } from "../../../shared/model/harnessIdentity";
import type {
  UsageMetric,
  UsageSessionMetrics,
  UsageSessionTreeNode,
  sessionUsage,
} from "./usageAnalytics";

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

/** Sessions listed in Usage; a long window can hold thousands, and only the heaviest matter. */
export const TOP_SESSION_LIMIT = 50;

/** The highest-usage top-level sessions first (selected metric, then agent time, then tokens). */
export function topRecordedSessionTreeRows(
  rows: readonly RecordedSessionTreeRow[],
  metric: UsageMetric,
  limit = TOP_SESSION_LIMIT,
): RecordedSessionTreeRow[] {
  const value = (row: RecordedSessionTreeRow, key: UsageMetric) => row[key] ?? -1;
  const byUsage = (a: RecordedSessionTreeRow, b: RecordedSessionTreeRow) =>
    value(b, metric) - value(a, metric) ||
    value(b, "duration") - value(a, "duration") ||
    value(b, "tokens") - value(a, "tokens");
  const sorted = (list: readonly RecordedSessionTreeRow[]): RecordedSessionTreeRow[] =>
    [...list].sort(byUsage).map((row) => ({ ...row, children: sorted(row.children) }));
  return sorted(rows).slice(0, limit);
}

/** Raw ids ("account-<uuid>", a bare UUID) are not names a person chose. */
const RAW_ACCOUNT_ID =
  /^(?:account[-_:])?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{4,12}[0-9a-f-]*$/i;

/**
 * Quiet account text for a row: the owner-chosen account name and the account kind, each once.
 * A raw id is dropped, and the default "Personal" kind or a kind repeating the name adds nothing.
 */
export function sessionAccountParts(
  row: Pick<RecordedSessionTreeRow, "accountLabel" | "accountKind" | "accountKindLabel">,
): { account: string | null; kind: string | null } {
  const name = row.accountLabel.trim();
  const account = name && !RAW_ACCOUNT_ID.test(name) ? name : null;
  const kind =
    row.accountKind === "personal" || row.accountKindLabel.toLowerCase() === account?.toLowerCase()
      ? null
      : row.accountKindLabel;
  return { account, kind };
}
