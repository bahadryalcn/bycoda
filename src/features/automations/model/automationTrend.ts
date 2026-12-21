import { wallClockNow } from "../../../shared/lib/time/wallClock";
import type { AutomationRun } from "./automations";

export type AutomationTrendDay = {
  /** Local ISO calendar date key (YYYY-MM-DD). */
  key: string;
  /** Start of the local calendar day (epoch milliseconds). */
  dayStart: number;
  /** Total runs occurring on this local calendar day. */
  runs: number;
  /** Runs on this day that failed or awaited owner input. */
  problems: number;
};

export type AutomationRunTrend = {
  days: AutomationTrendDay[];
  totalRuns: number;
  totalProblems: number;
  hasProblems: boolean;
};

function localDayKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Aggregates runs across the trailing local calendar days (default 7, ending on `now`'s local day).
 * Callers must pass the full `runs` array (before UI pagination/slicing) so high-volume automations
 * do not undercount earlier days within the window.
 */
export function buildAutomationRunTrend(
  runs: readonly AutomationRun[],
  options?: { now?: number; days?: number },
): AutomationRunTrend {
  const dayCount = Math.max(1, Math.floor(options?.days ?? 7));
  const reference = new Date(options?.now ?? wallClockNow());
  const days: AutomationTrendDay[] = [];
  const buckets = new Map<string, AutomationTrendDay>();

  for (let offset = dayCount - 1; offset >= 0; offset -= 1) {
    const dayDate = new Date(
      reference.getFullYear(),
      reference.getMonth(),
      reference.getDate() - offset,
    );
    const key = localDayKey(dayDate);
    const entry: AutomationTrendDay = {
      key,
      dayStart: dayDate.getTime(),
      runs: 0,
      problems: 0,
    };
    days.push(entry);
    buckets.set(key, entry);
  }

  let totalRuns = 0;
  let totalProblems = 0;
  for (const run of runs) {
    const at = run.scheduledFor || run.createdAt;
    if (!Number.isFinite(at) || at <= 0) continue;
    const bucket = buckets.get(localDayKey(new Date(at)));
    if (!bucket) continue;
    bucket.runs += 1;
    totalRuns += 1;
    if (run.status === "failed" || Boolean(run.needsInput)) {
      bucket.problems += 1;
      totalProblems += 1;
    }
  }

  return {
    days,
    totalRuns,
    totalProblems,
    hasProblems: totalProblems > 0,
  };
}
