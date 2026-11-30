// Statistics and the printed table. A metric that could not be measured is null with a reason; nothing
// is estimated. The first repeat is a warm-up and is dropped; invalid repeats are listed, never hidden.

export type MetricValue = number | null;
export type Repeat = {
  index: number;
  warmup: boolean;
  valid: boolean;
  invalidReasons: string[];
  values: Record<string, MetricValue>;
  nullReasons: Record<string, string>;
  /** Everything the page and CDP returned, unflattened. */
  raw: Record<string, unknown>;
};
export type Summary = {
  n: number;
  median: number | null;
  min: number | null;
  max: number | null;
  range: number | null;
  rangePercentOfMedian: number | null;
  noisy: boolean;
  /** The values behind it, in repeat order (warm-up and invalid repeats excluded). */
  values: number[];
};

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function summarize(values: number[]): Summary {
  const mid = median(values);
  if (mid === null)
    return {
      n: 0,
      median: null,
      min: null,
      max: null,
      range: null,
      rangePercentOfMedian: null,
      noisy: false,
      values,
    };
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min;
  const percent = mid !== 0 ? (100 * range) / Math.abs(mid) : range === 0 ? 0 : null;
  // Noisy: the range is more than 15 % of the median (any spread around a median of zero counts).
  const noisy = mid !== 0 ? range > 0.15 * Math.abs(mid) : range > 0;
  return {
    n: values.length,
    median: mid,
    min,
    max,
    range,
    rangePercentOfMedian: percent,
    noisy,
    values,
  };
}

export function aggregate(repeats: Repeat[]) {
  const counted = repeats.filter((repeat) => !repeat.warmup && repeat.valid);
  const names = new Set<string>();
  for (const repeat of repeats) for (const name of Object.keys(repeat.values)) names.add(name);
  const metrics: Record<string, Summary & { nullReason?: string }> = {};
  for (const name of [...names].sort()) {
    const values = counted
      .map((repeat) => repeat.values[name])
      .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
    const reason = repeats.find((repeat) => repeat.nullReasons[name])?.nullReasons[name];
    metrics[name] = {
      ...summarize(values),
      ...(values.length === 0 && reason ? { nullReason: reason } : {}),
    };
  }
  return { countedRepeats: counted.length, metrics };
}

const KEY_ROWS: [string, string][] = [
  ["loaf.count", "LoAF n"],
  ["loaf.totalMs", "LoAF ms"],
  ["loaf.maxMs", "LoAF max"],
  ["longTask.blockingMs", "LT block"],
  ["frame.p95Ms", "frame p95"],
  ["frame.maxMs", "frame max"],
  ["frame.dropped", "dropped"],
  ["delta.toFrameP50Ms", "d>frame p50"],
  ["delta.toFrameP95Ms", "d>frame p95"],
  ["cpu.busyPercent", "busy %"],
  ["heap.afterMB", "heap MB"],
  ["dom.nodesAfter", "nodes"],
];

const cell = (value: number | null | undefined, digits = 1) =>
  value === null || value === undefined
    ? "-"
    : Number.isInteger(value)
      ? String(value)
      : value.toFixed(digits);

/** A short table: one line per scenario, medians with a `*` for noisy and `!` for an invalid run. */
export function printTable(
  rows: {
    scenario: string;
    status: string;
    countedRepeats: number;
    metrics: Record<string, Summary>;
  }[],
  heading: string,
) {
  const header = ["scenario", "status", "n", ...KEY_ROWS.map(([, label]) => label)];
  const lines = rows.map((row) => [
    row.scenario,
    row.status,
    String(row.countedRepeats),
    ...KEY_ROWS.map(([name]) => {
      const summary = row.metrics[name];
      return `${cell(summary?.median)}${summary?.noisy ? "*" : ""}`;
    }),
  ]);
  const widths = header.map((title, index) =>
    Math.max(title.length, ...lines.map((line) => line[index]!.length)),
  );
  const format = (line: string[]) =>
    line.map((value, index) => value.padEnd(widths[index]!)).join("  ");
  console.log(`\n${heading}`);
  console.log(format(header));
  for (const line of lines) console.log(format(line));
  console.log("(* noisy: range over 15 % of the median; medians of the counted repeats)");
}
