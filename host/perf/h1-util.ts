import { performance } from "node:perf_hooks";

/** Bump when a scenario, metric definition or the result layout changes. */
export const HARNESS_VERSION = "h1-1";

export const nowMs = (): number => performance.now();
export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

/** mulberry32: a small seeded generator; the same seed always yields the same sequence. */
export function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = [
  "alpha",
  "beta",
  "gamma",
  "delta",
  "stream",
  "render",
  "commit",
  "socket",
  "queue",
  "agent",
  "parser",
  "cursor",
  "window",
  "buffer",
  "signal",
  "reduce",
];

/** A deterministic text fragment of `min`..`max` characters (a realistic token size). */
export function tokenText(rng: () => number, min = 4, max = 12): string {
  const length = min + Math.floor(rng() * (max - min + 1));
  let text = "";
  while (text.length < length) text += (text ? " " : "") + WORDS[Math.floor(rng() * WORDS.length)];
  return text.slice(0, length);
}

export const wordAt = (rng: () => number): string => WORDS[Math.floor(rng() * WORDS.length)]!;

export function percentile(sorted: readonly number[], p: number): number {
  if (!sorted.length) return Number.NaN;
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[rank]!;
}

export type Dist = { count: number; mean: number; p50: number; p95: number; max: number };

/** Exact distribution of raw samples (milliseconds unless stated); null when empty. */
export function distribution(values: readonly number[]): Dist | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  return {
    count: sorted.length,
    mean: sum / sorted.length,
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    max: sorted[sorted.length - 1]!,
  };
}

export const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return Number.NaN;
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

/** Least-squares slope of y over x; null with fewer than 3 points. */
export function slope(points: readonly { x: number; y: number }[]): number | null {
  if (points.length < 3) return null;
  const n = points.length;
  const mx = points.reduce((a, p) => a + p.x, 0) / n;
  const my = points.reduce((a, p) => a + p.y, 0) / n;
  let num = 0;
  let den = 0;
  for (const p of points) {
    num += (p.x - mx) * (p.y - my);
    den += (p.x - mx) ** 2;
  }
  return den === 0 ? null : num / den;
}

/** Flat metric bag of one repeat: numbers, or null with a reason in `nullReasons`. */
export type MetricBag = {
  metrics: Record<string, number | null>;
  nullReasons: Record<string, string>;
};

export function emptyBag(): MetricBag {
  return { metrics: {}, nullReasons: {} };
}

export function putDist(bag: MetricBag, prefix: string, dist: Dist | null, reason: string): void {
  for (const key of ["mean", "p50", "p95", "max", "count"] as const) {
    const name = `${prefix}.${key}`;
    if (dist) bag.metrics[name] = dist[key];
    else {
      bag.metrics[name] = null;
      bag.nullReasons[name] = reason;
    }
  }
}

export function putValue(
  bag: MetricBag,
  name: string,
  value: number | null | undefined,
  reason: string,
): void {
  if (typeof value === "number" && Number.isFinite(value)) bag.metrics[name] = value;
  else {
    bag.metrics[name] = null;
    bag.nullReasons[name] = reason;
  }
}

/** Raised for an HTTP/WS answer the harness cannot accept; the scenario fails loudly. */
export class H1Error extends Error {}
