import { modelDisplayName } from "../../sessions/public/modelDisplayName";
import { pathKey, projectName } from "../../../shared/lib/paths";
import type {
  UsageAccountKind,
  UsageActorKind,
  UsageLedgerRollupRow,
  UsageLedgerSessionRow,
} from "../../../shared/model/host-contracts/usage-ledger";
import {
  rowCost,
  usageModelId,
  type AccountUsage,
  type UsageMachine,
  type UsagePricing,
  type UsageRow,
} from "../../providers/model/providerUsage";

export type { UsageAccountKind, UsageActorKind };

export type UsageMetric =
  | "cost"
  | "tokens"
  | "input"
  | "output"
  | "cacheRead"
  | "cacheWrite"
  | "duration";
export type UsageDimension =
  | "provider"
  | "account"
  | "accountKind"
  | "actorKind"
  | "model"
  | "project"
  | "machine";
export type UsageResolution = "15m" | "hour" | "day" | "week";
export type UsageWindow = { start: number; end: number };
export type UsageFilters = Record<UsageDimension | "group", string[]>;
export const emptyUsageFilters = (): UsageFilters => ({
  provider: [],
  account: [],
  accountKind: [],
  actorKind: [],
  model: [],
  project: [],
  machine: [],
  group: [],
});
/** This computer in the `machine` dimension. The label is an English constant `usageLabel` translates. */
export const LOCAL_USAGE_MACHINE = { id: "local", label: "This machine" } as const;

const ACCOUNT_KIND_LABELS: Record<UsageAccountKind, string> = {
  personal: "Personal",
  work: "Work",
  shared: "Shared",
};

const ACTOR_KIND_LABELS: Record<UsageActorKind, string> = {
  main: "Main",
  provider_subagent: "Provider subagent",
  delegated: "Delegated",
  crew: "Crew",
  task: "Task",
  automation: "Automation",
};

/** Human-readable label for a provider account kind (`Personal`, `Work`, or `Shared`). */
export function accountKindLabel(kind: UsageAccountKind): string {
  return ACCOUNT_KIND_LABELS[kind];
}

/** Human-readable label for an execution actor kind. */
export function actorKindLabel(kind: UsageActorKind): string {
  return ACTOR_KIND_LABELS[kind];
}

export type UsageValues = Record<UsageMetric, number>;
export const zeroUsage = (): UsageValues => ({
  cost: 0,
  tokens: 0,
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  duration: 0,
});
export type UsageSample = UsageValues & {
  source: "logs" | "duration";
  at: number;
  provider: string;
  account: string;
  accountLabel: string;
  accountKind?: UsageAccountKind;
  accountKindLabel?: string;
  actorKind?: UsageActorKind;
  actorKindLabel?: string;
  model: string;
  project: string;
  projectLabel: string;
  group: string;
  groupLabel: string;
  machine: string;
  machineLabel: string;
  priced: boolean;
};
export type UsageTurn = {
  sessionId: string;
  title: string;
  project: string;
  provider: string;
  accountId: string | null;
  model: string;
  startedAt: number;
  durationMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
};
export type UsageTurnReport = { turns: UsageTurn[]; truncated: boolean };
export type UsageBucket = UsageValues & {
  key: string;
  start: number;
  end: number;
  series: Record<string, UsageValues>;
};
export type UsageBreakdown = UsageValues & {
  key: string;
  label: string;
  /** Provider the first sample of a model row came from; the icon of the model. */
  provider?: string;
  unpricedTokens: number;
  logSamples: number;
  timedSamples: number;
};

/** True when a breakdown row carries any recorded tokens, duration, or samples in the period. */
export function hasBreakdownActivity(row: UsageBreakdown): boolean {
  return (
    row.tokens > 0 || row.duration > 0 || row.cost > 0 || row.logSamples > 0 || row.timedSamples > 0
  );
}

/**
 * True when `metric` is measured for `row`, rather than missing because the provider only recorded
 * duration (no metered tokens) or all of its metered tokens came from unpriced models.
 */
export function breakdownMetricAvailable(row: UsageBreakdown, metric: UsageMetric): boolean {
  if (metric === "duration") return row.duration > 0 || row.timedSamples > 0;
  if (row.logSamples === 0 && row[metric] === 0) return false;
  if (metric === "cost" && row.unpricedTokens > 0 && row.unpricedTokens === row.tokens) {
    return false;
  }
  return true;
}
export type UsageSessionRow = UsageValues & {
  key: string;
  title: string;
  project: string;
  provider: string;
  turns: number;
  timedTurns: number;
  meteredTurns: number;
  unpricedTurns: number;
};

export type UsageSessionMetrics = UsageValues & {
  turns: number;
  timedTurns: number;
  meteredTurns: number;
  unpricedTurns: number;
};

export type UsageSessionTreeNode = {
  key: string;
  sessionId: string;
  parentSessionId: string | null;
  title: string;
  subagentLabel: string | null;
  project: string;
  projectLabel: string;
  group: string;
  groupLabel: string;
  provider: string;
  account: string;
  accountLabel: string;
  accountKind: UsageAccountKind;
  accountKindLabel: string;
  actorKind: UsageActorKind;
  actorKindLabel: string;
  model: string;
  machine: string;
  machineLabel: string;
  startedAt: number;
  lastActivityAt: number;
  /** True when `parentSessionId` is set but the parent session is absent from the filtered tree. */
  orphaned: boolean;
  own: UsageSessionMetrics;
  total: UsageSessionMetrics;
  children: UsageSessionTreeNode[];
};

export function usageSamples(
  usage: readonly AccountUsage[],
  pricing: UsagePricing,
  groupFor: (path: string) => { id: string; name: string } | null,
): UsageSample[] {
  return usage.flatMap(({ account, rows, machine = LOCAL_USAGE_MACHINE }) => {
    const isLocal = machine.id === LOCAL_USAGE_MACHINE.id;
    const accountKey =
      isLocal || account.id.startsWith(`${machine.id}/`)
        ? `${account.provider}:${account.id}`
        : `${account.provider}:${machine.id}/${account.id}`;
    const accountLabel =
      isLocal || account.label.startsWith(`${machine.label}, `)
        ? account.label
        : `${machine.label}, ${account.label}`;
    const kind: UsageAccountKind = account.kind ?? "personal";
    return rows.map((row) => {
      const group = groupFor(row.project);
      const cost = rowCost(row, pricing);
      return {
        ...zeroUsage(),
        source: "logs" as const,
        at: row.slot * 1000,
        provider: account.provider,
        account: accountKey,
        accountLabel,
        accountKind: kind,
        accountKindLabel: accountKindLabel(kind),
        actorKind: "main" as const,
        actorKindLabel: actorKindLabel("main"),
        model: usageModelId(row.model),
        project: row.project ? pathKey(row.project) : "",
        projectLabel: row.project ? projectName(row.project) : "Unknown folder",
        group: group?.id ?? "",
        groupLabel: group?.name ?? "Not in a group",
        machine: machine.id,
        machineLabel: machine.label,
        input: row.input,
        output: row.output,
        cacheRead: row.cacheRead,
        cacheWrite: row.cacheWrite5m + row.cacheWrite1h,
        tokens: row.input + row.output + row.cacheRead + row.cacheWrite5m + row.cacheWrite1h,
        cost: cost ?? 0,
        priced: cost !== null,
      };
    });
  });
}

function ledgerAccountKeyAndLabel(
  provider: string,
  accountId: string,
  accountLabel: string,
  machine: UsageMachine,
): { account: string; accountLabel: string } {
  const isLocal = machine.id === LOCAL_USAGE_MACHINE.id;
  // The Host names an unnamed default profile in its own words; the page has one name for it.
  const unnamed = accountId === "default" && /^(?:Host default|Default)?$/.test(accountLabel);
  const baseLabel = unnamed ? "Default account" : accountLabel || accountId;
  return {
    account: isLocal ? `${provider}:${accountId}` : `${provider}:${machine.id}/${accountId}`,
    accountLabel: isLocal ? baseLabel : `${machine.label}, ${baseLabel}`,
  };
}

/** Converts Host SQLite 15-minute ledger rollups into unified `UsageSample` items carrying tokens, cost, and duration. */
export function ledgerRollupSamples(
  rollups: readonly UsageLedgerRollupRow[],
  pricing: UsagePricing,
  groupFor: (path: string) => { id: string; name: string } | null,
  machine: UsageMachine = LOCAL_USAGE_MACHINE,
): UsageSample[] {
  return rollups.map((row) => {
    const group = groupFor(row.project);
    const cacheWrite = row.cacheWrite5m + row.cacheWrite1h;
    const tokens = row.input + row.output + row.cacheRead + cacheWrite;
    const cost = rowCost(
      {
        slot: row.slot,
        model: row.model,
        project: row.project,
        input: row.input,
        output: row.output,
        cacheRead: row.cacheRead,
        cacheWrite5m: row.cacheWrite5m,
        cacheWrite1h: row.cacheWrite1h,
      },
      pricing,
    );
    const source: UsageSample["source"] = row.meteredTurns > 0 || tokens > 0 ? "logs" : "duration";
    const accountKind: UsageAccountKind = row.accountKind ?? "personal";
    const actorKind: UsageActorKind = row.actorKind ?? "main";
    const identity = ledgerAccountKeyAndLabel(
      row.provider,
      row.accountId,
      row.accountLabel,
      machine,
    );
    return {
      ...zeroUsage(),
      source,
      at: row.slot * 1000,
      provider: row.provider,
      account: identity.account,
      accountLabel: identity.accountLabel,
      accountKind,
      accountKindLabel: accountKindLabel(accountKind),
      actorKind,
      actorKindLabel: actorKindLabel(actorKind),
      model: usageModelId(row.model),
      project: row.project ? pathKey(row.project) : "",
      projectLabel: row.project ? projectName(row.project) : "Unknown folder",
      group: group?.id ?? "",
      groupLabel: group?.name ?? "Not in a group",
      machine: machine.id,
      machineLabel: machine.label,
      input: row.input,
      output: row.output,
      cacheRead: row.cacheRead,
      cacheWrite,
      tokens,
      cost: cost ?? 0,
      duration: row.durationMs,
      priced: source === "duration" || tokens === 0 ? true : cost !== null,
    };
  });
}

function sampleDimensionKey(
  sample: Pick<
    UsageSample,
    "provider" | "account" | "accountKind" | "actorKind" | "model" | "project" | "group" | "machine"
  >,
  key: keyof UsageFilters,
): string {
  if (key === "accountKind") return sample.accountKind ?? "personal";
  if (key === "actorKind") return sample.actorKind ?? "main";
  return sample[key];
}

export function matchesUsage(
  sample: Pick<
    UsageSample,
    "provider" | "account" | "accountKind" | "actorKind" | "model" | "project" | "group" | "machine"
  >,
  filters: UsageFilters,
): boolean {
  return (Object.keys(filters) as (keyof UsageFilters)[]).every(
    (key) => !filters[key].length || filters[key].includes(sampleDimensionKey(sample, key)),
  );
}

export function filterUsage(
  samples: readonly UsageSample[],
  filters: UsageFilters,
  window: UsageWindow,
): UsageSample[] {
  return samples.filter(
    (s) => s.at >= window.start && s.at < window.end && matchesUsage(s, filters),
  );
}

export function addUsage(target: UsageValues, source: UsageValues) {
  for (const key of Object.keys(zeroKeys) as UsageMetric[]) target[key] += source[key];
}
const zeroKeys = zeroUsage();

export function usageTotals(samples: readonly UsageValues[]): UsageValues {
  const total = zeroUsage();
  for (const sample of samples) addUsage(total, sample);
  return total;
}

export function usageBreakdown(
  samples: readonly UsageSample[],
  dimension: UsageDimension,
  metric: UsageMetric,
): UsageBreakdown[] {
  const rows = new Map<string, UsageBreakdown>();
  const accountMeta =
    dimension === "account" ? new Map<string, { machine: string; machineLabel: string }>() : null;
  for (const sample of samples) {
    const key = sampleDimensionKey(sample, dimension);
    const label =
      dimension === "account"
        ? sample.accountLabel
        : dimension === "accountKind"
          ? (sample.accountKindLabel ?? accountKindLabel(key as UsageAccountKind))
          : dimension === "actorKind"
            ? (sample.actorKindLabel ?? actorKindLabel(key as UsageActorKind))
            : dimension === "machine"
              ? sample.machineLabel
              : dimension === "project"
                ? sample.projectLabel
                : dimension === "model"
                  ? modelDisplayName(key, sample.provider)
                  : key;
    const row = rows.get(key) ?? {
      ...zeroUsage(),
      key,
      label,
      ...(dimension === "model" ? { provider: sample.provider } : {}),
      unpricedTokens: 0,
      logSamples: 0,
      timedSamples: 0,
    };
    if (accountMeta && !accountMeta.has(key)) {
      accountMeta.set(key, { machine: sample.machine, machineLabel: sample.machineLabel });
    }
    addUsage(row, sample);
    if (sample.source === "logs") row.logSamples++;
    if (sample.duration > 0 || sample.source === "duration") row.timedSamples++;
    if (!sample.priced) row.unpricedTokens += sample.tokens;
    rows.set(key, row);
  }
  const result = [...rows.values()];
  if (accountMeta && result.length > 1) {
    const machinesByLabel = new Map<string, Set<string>>();
    for (const row of result) {
      const machines = machinesByLabel.get(row.label) ?? new Set<string>();
      machines.add(accountMeta.get(row.key)?.machine ?? "");
      machinesByLabel.set(row.label, machines);
    }
    for (const row of result) {
      const meta = accountMeta.get(row.key);
      if (
        (machinesByLabel.get(row.label)?.size ?? 0) > 1 &&
        meta?.machineLabel &&
        !row.label.startsWith(`${meta.machineLabel}, `)
      ) {
        row.label = `${meta.machineLabel}, ${row.label}`;
      }
    }
    const countsByLabel = new Map<string, number>();
    for (const row of result) countsByLabel.set(row.label, (countsByLabel.get(row.label) ?? 0) + 1);
    for (const row of result) {
      if ((countsByLabel.get(row.label) ?? 0) > 1) {
        const separator = row.key.indexOf(":");
        const accountId = separator < 0 ? row.key : row.key.slice(separator + 1);
        if (accountId) row.label = `${row.label} (${accountId})`;
      }
    }
  }
  return result.sort((a, b) => b[metric] - a[metric] || a.label.localeCompare(b.label));
}

export function bucketStart(timestamp: number, resolution: UsageResolution): number {
  const date = new Date(timestamp);
  if (resolution === "15m") return Math.floor(timestamp / 900_000) * 900_000;
  if (resolution === "hour") {
    const start =
      timestamp - date.getMinutes() * 60_000 - date.getSeconds() * 1000 - date.getMilliseconds();
    // A partial repeated hour starts at the offset transition, not at an
    // invented local hour boundary before it (for example Lord Howe's 01:30).
    return new Date(start).getTimezoneOffset() === date.getTimezoneOffset()
      ? start
      : offsetTransition(start, timestamp);
  }
  date.setHours(0, 0, 0, 0);
  if (resolution === "week") date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  return date.getTime();
}

export function nextBucket(timestamp: number, resolution: UsageResolution): number {
  if (resolution === "15m") return timestamp + 900_000;
  if (resolution === "hour") {
    const date = new Date(timestamp);
    const end =
      timestamp +
      (60 - date.getMinutes()) * 60_000 -
      date.getSeconds() * 1000 -
      date.getMilliseconds();
    return new Date(end - 1).getTimezoneOffset() === date.getTimezoneOffset()
      ? end
      : offsetTransition(timestamp, end - 1);
  }
  const date = new Date(timestamp);
  date.setDate(date.getDate() + (resolution === "week" ? 7 : 1));
  return date.getTime();
}

/** First instant with a new UTC offset, within an interval crossing a transition. */
function offsetTransition(start: number, end: number): number {
  const offset = new Date(start).getTimezoneOffset();
  while (end - start > 1) {
    const middle = Math.floor((start + end) / 2);
    if (new Date(middle).getTimezoneOffset() === offset) start = middle;
    else end = middle;
  }
  return end;
}

/** Keep the entire selected interval while bounding the chart DOM. */
export function effectiveResolution(
  window: UsageWindow,
  requested: UsageResolution,
): UsageResolution {
  const order: UsageResolution[] = ["15m", "hour", "day", "week"];
  const widths = { "15m": 900_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000 };
  return (
    order
      .slice(order.indexOf(requested))
      .find((r) => (window.end - window.start) / widths[r] <= 180) ?? "week"
  );
}

/** Step that shows a shape in the interval: a short one must not collapse into a single day. */
export function automaticResolution(window: UsageWindow): UsageResolution {
  const hours = (window.end - window.start) / 3_600_000;
  return hours <= 6 ? "15m" : hours <= 72 ? "hour" : hours <= 120 * 24 ? "day" : "week";
}

export function usageBuckets(
  samples: readonly UsageSample[],
  window: UsageWindow,
  resolution: UsageResolution,
  dimension: UsageDimension,
  metric: UsageMetric,
  maxSeries = Number.POSITIVE_INFINITY,
): { buckets: UsageBucket[]; series: UsageBreakdown[] } {
  const ranked = usageBreakdown(samples, dimension, metric);
  const capped = Number.isFinite(maxSeries) && maxSeries >= 0 && ranked.length > maxSeries;
  const series = capped ? ranked.slice(0, maxSeries) : [...ranked];
  if (capped)
    series.push({
      ...usageTotals(ranked.slice(maxSeries)),
      key: "__other",
      label: "Other",
      unpricedTokens: ranked.slice(maxSeries).reduce((n, r) => n + r.unpricedTokens, 0),
      logSamples: ranked.slice(maxSeries).reduce((n, r) => n + r.logSamples, 0),
      timedSamples: ranked.slice(maxSeries).reduce((n, r) => n + r.timedSamples, 0),
    });
  const keys = new Set(series.map((s) => s.key));
  const buckets: UsageBucket[] = [];
  const byStart = new Map<number, UsageBucket>();
  const approximateWidth =
    resolution === "week"
      ? 604_800_000
      : resolution === "day"
        ? 86_400_000
        : resolution === "hour"
          ? 3_600_000
          : 900_000;
  const stride = Math.max(1, Math.ceil((window.end - window.start) / approximateWidth / 180));
  let index = 0;
  for (
    let start = bucketStart(window.start, resolution);
    start < window.end;
    start = nextBucket(start, resolution)
  ) {
    const row = {
      ...zeroUsage(),
      key: String(start),
      // The first and last buckets cover only the part the interval holds.
      start: Math.max(start, window.start),
      end: Math.min(nextBucket(start, resolution), window.end),
      series: {},
    };
    if (index++ % stride === 0) buckets.push(row);
    const target = buckets[buckets.length - 1];
    target.end = row.end;
    byStart.set(start, target);
  }
  for (const sample of samples) {
    const row = byStart.get(bucketStart(sample.at, resolution));
    if (!row || sample.at < window.start || sample.at >= window.end) continue;
    const dimKey = sampleDimensionKey(sample, dimension);
    const key = keys.has(dimKey) ? dimKey : "__other";
    addUsage(row, sample);
    addUsage((row.series[key] ??= zeroUsage()), sample);
  }
  return { buckets, series };
}

export function turnDimensions(
  turn: UsageTurn,
  groupFor: (path: string) => { id: string; name: string } | null,
) {
  const group = groupFor(turn.project);
  return {
    provider: turn.provider,
    account: `${turn.provider}:${turn.accountId || "default"}`,
    accountKind: "personal" as UsageAccountKind,
    actorKind: "main" as UsageActorKind,
    model: usageModelId(turn.model),
    project: turn.project ? pathKey(turn.project) : "",
    group: group?.id ?? "",
    // Recorded turns are this computer's own session store.
    machine: LOCAL_USAGE_MACHINE.id,
  };
}

/** Converts provider turn counters into disjoint token buckets. */
export function meteredTurnUsage(turn: UsageTurn, pricing: UsagePricing) {
  const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } = turn;
  const cacheRead = cacheReadTokens ?? 0;
  const cacheWrite = cacheWriteTokens ?? 0;
  if (
    inputTokens == null ||
    outputTokens == null ||
    ![inputTokens, outputTokens, cacheRead, cacheWrite].every((n) => Number.isFinite(n) && n >= 0)
  )
    return null;
  const input = Math.max(0, inputTokens - (turn.provider === "codex" ? cacheRead : 0));
  const usage: UsageRow = {
    slot: turn.startedAt / 1000,
    model: turn.model,
    project: turn.project,
    input,
    output: outputTokens,
    cacheRead,
    cacheWrite5m: cacheWrite,
    cacheWrite1h: 0,
  };
  // Turn metrics do not retain Claude cache-write TTL.
  const cost =
    (turn.provider === "antigravity" && cacheReadTokens == null) ||
    (turn.provider === "claude" && cacheWrite > 0)
      ? null
      : rowCost(usage, pricing);
  return { input, output: outputTokens, cacheRead, cacheWrite, cost };
}

/** Runtime uses measured finished intervals only. Missing/live durations are not guessed. */
export function durationSamples(
  turns: readonly UsageTurn[],
  window: UsageWindow,
  filters: UsageFilters,
  groupFor: (path: string) => { id: string; name: string } | null,
): UsageSample[] {
  const samples: UsageSample[] = [];
  for (const turn of turns) {
    const dims = turnDimensions(turn, groupFor);
    if (!matchesUsage(dims, filters) || turn.durationMs == null || turn.durationMs < 0) continue;
    const end = Math.min(window.end, turn.startedAt + turn.durationMs);
    for (let start = Math.max(window.start, turn.startedAt); start < end;) {
      const next = Math.min(end, (Math.floor(start / 900_000) + 1) * 900_000);
      samples.push({
        ...zeroUsage(),
        source: "duration",
        ...dims,
        at: start,
        accountLabel: turn.accountId || "Default account",
        accountKindLabel: accountKindLabel(dims.accountKind),
        actorKindLabel: actorKindLabel(dims.actorKind),
        projectLabel: projectName(turn.project),
        groupLabel: groupFor(turn.project)?.name ?? "Not in a group",
        machineLabel: LOCAL_USAGE_MACHINE.label,
        priced: true,
        duration: next - start,
      });
      start = next;
    }
  }
  return samples;
}

export function sessionUsage(
  turns: readonly UsageTurn[],
  window: UsageWindow,
  filters: UsageFilters,
  pricing: UsagePricing,
  groupFor: (path: string) => { id: string; name: string } | null,
): UsageSessionRow[] {
  const sessions = new Map<string, UsageSessionRow>();
  for (const turn of turns) {
    const end = turn.startedAt + (turn.durationMs ?? 0);
    if (
      turn.startedAt >= window.end ||
      (end <= window.start && turn.startedAt < window.start) ||
      !matchesUsage(turnDimensions(turn, groupFor), filters)
    )
      continue;
    const row = sessions.get(turn.sessionId) ?? {
      ...zeroUsage(),
      key: turn.sessionId,
      title: turn.title,
      project: turn.project,
      provider: turn.provider,
      turns: 0,
      timedTurns: 0,
      meteredTurns: 0,
      unpricedTurns: 0,
    };
    row.turns++;
    if (turn.durationMs != null && Number.isFinite(turn.durationMs) && turn.durationMs >= 0) {
      row.timedTurns++;
      row.duration += Math.max(
        0,
        Math.min(end, window.end) - Math.max(turn.startedAt, window.start),
      );
    }
    // Turn token totals have no intra-turn attribution: include only whole turns.
    if (
      turn.durationMs != null &&
      turn.durationMs >= 0 &&
      turn.startedAt >= window.start &&
      end <= window.end
    ) {
      const usage = meteredTurnUsage(turn, pricing);
      if (usage) {
        row.meteredTurns++;
        row.input += usage.input;
        row.output += usage.output;
        row.cacheRead += usage.cacheRead;
        row.cacheWrite += usage.cacheWrite;
        row.tokens += usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
        row.cost += usage.cost ?? 0;
        if (usage.cost === null) row.unpricedTurns++;
      }
    }
    sessions.set(turn.sessionId, row);
  }
  return [...sessions.values()].sort((a, b) => b.duration - a.duration || b.tokens - a.tokens);
}

function addSessionMetrics(target: UsageSessionMetrics, source: UsageSessionMetrics) {
  addUsage(target, source);
  target.turns += source.turns;
  target.timedTurns += source.timedTurns;
  target.meteredTurns += source.meteredTurns;
  target.unpricedTurns += source.unpricedTurns;
}

/**
 * Groups ledger sessions into a Parent -> Subagent tree and computes both `own` and `total`
 * (own + descendants) metrics for each node. Orphaned child sessions whose parent is outside the
 * window or filtered out become top-level nodes keeping their `actorKind` and `orphaned: true`.
 */
export function buildSessionTree(
  sessions: readonly UsageLedgerSessionRow[],
  filters: UsageFilters,
  pricing: UsagePricing,
  groupFor: (path: string) => { id: string; name: string } | null,
  machine: UsageMachine = LOCAL_USAGE_MACHINE,
): UsageSessionTreeNode[] {
  const isLocal = machine.id === LOCAL_USAGE_MACHINE.id;
  const nodesById = new Map<string, UsageSessionTreeNode>();
  const parentLink = new Map<string, string | null>();

  for (const row of sessions) {
    const group = groupFor(row.project);
    const project = row.project ? pathKey(row.project) : "";
    const identity = ledgerAccountKeyAndLabel(
      row.provider,
      row.accountId,
      row.accountLabel,
      machine,
    );
    const accountKind: UsageAccountKind = row.accountKind ?? "personal";
    const actorKind: UsageActorKind = row.actorKind ?? "main";
    const dims = {
      provider: row.provider,
      account: identity.account,
      accountKind,
      actorKind,
      model: usageModelId(row.model),
      project,
      group: group?.id ?? "",
      machine: machine.id,
    };
    if (!matchesUsage(dims, filters)) continue;

    const cacheWrite = row.cacheWrite5m + row.cacheWrite1h;
    const tokens = row.input + row.output + row.cacheRead + cacheWrite;
    const cost = rowCost(
      {
        slot: Math.floor(row.startedAt / 1000),
        model: row.model,
        project: row.project,
        input: row.input,
        output: row.output,
        cacheRead: row.cacheRead,
        cacheWrite5m: row.cacheWrite5m,
        cacheWrite1h: row.cacheWrite1h,
      },
      pricing,
    );
    const own: UsageSessionMetrics = {
      cost: cost ?? 0,
      tokens,
      input: row.input,
      output: row.output,
      cacheRead: row.cacheRead,
      cacheWrite,
      duration: row.durationMs,
      turns: row.turns,
      timedTurns: row.timedTurns,
      meteredTurns: row.meteredTurns,
      unpricedTurns:
        cost === null && (row.meteredTurns > 0 || tokens > 0) ? Math.max(1, row.meteredTurns) : 0,
    };

    const existing = nodesById.get(row.sessionId);
    if (existing) {
      addSessionMetrics(existing.own, own);
      existing.startedAt = Math.min(existing.startedAt, row.startedAt);
      existing.lastActivityAt = Math.max(existing.lastActivityAt, row.lastActivityAt);
      continue;
    }

    nodesById.set(row.sessionId, {
      key: isLocal ? row.sessionId : `${machine.id}/${row.sessionId}`,
      sessionId: row.sessionId,
      parentSessionId: row.parentSessionId,
      title: row.title,
      subagentLabel: row.subagentLabel,
      project,
      projectLabel: row.project ? projectName(row.project) : "Unknown folder",
      group: group?.id ?? "",
      groupLabel: group?.name ?? "Not in a group",
      provider: row.provider,
      account: identity.account,
      accountLabel: identity.accountLabel,
      accountKind,
      accountKindLabel: accountKindLabel(accountKind),
      actorKind,
      actorKindLabel: actorKindLabel(actorKind),
      model: usageModelId(row.model),
      machine: machine.id,
      machineLabel: machine.label,
      startedAt: row.startedAt,
      lastActivityAt: row.lastActivityAt,
      orphaned: false,
      own,
      total: { ...own },
      children: [],
    });
    parentLink.set(row.sessionId, row.parentSessionId);
  }

  const createsCycle = (childId: string, parentId: string): boolean => {
    let cursor: string | null | undefined = parentId;
    const seen = new Set<string>([childId]);
    while (cursor) {
      if (seen.has(cursor)) return true;
      seen.add(cursor);
      cursor = parentLink.get(cursor);
    }
    return false;
  };

  const roots: UsageSessionTreeNode[] = [];
  for (const node of nodesById.values()) {
    const parentId = node.parentSessionId;
    const parent =
      parentId && parentId !== node.sessionId && !createsCycle(node.sessionId, parentId)
        ? nodesById.get(parentId)
        : undefined;
    if (parent) {
      parent.children.push(node);
    } else {
      node.orphaned = Boolean(parentId);
      roots.push(node);
    }
  }

  const compareNodes = (a: UsageSessionTreeNode, b: UsageSessionTreeNode) =>
    b.total.duration - a.total.duration ||
    b.total.tokens - a.total.tokens ||
    b.total.cost - a.total.cost ||
    b.startedAt - a.startedAt;

  const finalize = (node: UsageSessionTreeNode): UsageSessionTreeNode => {
    node.children = node.children.map(finalize).sort(compareNodes);
    const total: UsageSessionMetrics = { ...node.own };
    for (const child of node.children) addSessionMetrics(total, child.total);
    node.total = total;
    return node;
  };

  return roots.map(finalize).sort(compareNodes);
}

export function previousUsageWindow(window: UsageWindow): UsageWindow {
  return { start: window.start - (window.end - window.start), end: window.start };
}

export function usageCsv(rows: readonly UsageBreakdown[]): string {
  const cell = (value: string | number) =>
    `"${String(value)
      .replace(/^(?:\s*[=+@-]|[\t\r\n])/, "'$&")
      .replace(/"/g, '""')}"`;
  return [
    [
      "Name",
      "Estimated USD",
      "Uncached input",
      "Output",
      "Cache read",
      "Cache write",
      "Total tokens",
      "Agent milliseconds",
      "Unpriced tokens",
    ],
    ...rows.map((r) => [
      r.label,
      r.logSamples && r.unpricedTokens < r.tokens ? r.cost : "",
      r.logSamples ? r.input : "",
      r.logSamples ? r.output : "",
      r.logSamples ? r.cacheRead : "",
      r.logSamples ? r.cacheWrite : "",
      r.logSamples ? r.tokens : "",
      r.timedSamples ? r.duration : "",
      r.unpricedTokens,
    ]),
  ]
    .map((row) => row.map(cell).join(","))
    .join("\r\n");
}
