import { describe, expect, it } from "vitest";
import type { AutomationRun } from "./automations";
import { buildAutomationRunTrend } from "./automationTrend";

function runAt(id: string, at: number, overrides: Partial<AutomationRun> = {}): AutomationRun {
  return {
    id,
    automationId: "auto-1",
    trigger: "scheduled",
    scheduledFor: at,
    createdAt: at,
    status: "succeeded",
    ...overrides,
  };
}

describe("buildAutomationRunTrend", () => {
  it("includes local midnight across years and excludes both neighboring days", () => {
    const start = new Date(2025, 11, 31).getTime();
    const now = new Date(2026, 0, 1).getTime();
    const end = new Date(2026, 0, 2).getTime();
    const runs = [start - 1, start, end - 1, end].map((at) => runAt(String(at), at));
    const trend = buildAutomationRunTrend(runs, { now, days: 2 });
    expect(trend.days).toMatchObject([
      { key: "2025-12-31", dayStart: start, runs: 1 },
      { key: "2026-01-01", dayStart: now, runs: 1 },
    ]);
  });

  it("groups runs into 7 local calendar days and counts failed and needsInput as problems", () => {
    const now = new Date(2026, 6, 15, 14, 30, 0).getTime();
    const todayMorning = new Date(2026, 6, 15, 8, 0, 0).getTime();
    const yesterday = new Date(2026, 6, 14, 21, 0, 0).getTime();
    const threeDaysAgo = new Date(2026, 6, 12, 10, 0, 0).getTime();
    const eightDaysAgo = new Date(2026, 6, 7, 12, 0, 0).getTime();

    const trend = buildAutomationRunTrend(
      [
        runAt("r-ok", todayMorning, { status: "succeeded" }),
        runAt("r-input", todayMorning + 60_000, { status: "running", needsInput: true }),
        runAt("r-fail", yesterday, { status: "failed" }),
        runAt("r-skip", threeDaysAgo, { status: "skipped" }),
        runAt("r-old", eightDaysAgo, { status: "failed" }),
      ],
      { now },
    );

    expect(trend.days).toHaveLength(7);
    expect(trend.days[0]?.key).toBe("2026-07-09");
    expect(trend.days[6]?.key).toBe("2026-07-15");
    expect(trend.totalRuns).toBe(4);
    expect(trend.totalProblems).toBe(2);
    expect(trend.hasProblems).toBe(true);

    const byKey = Object.fromEntries(trend.days.map((day) => [day.key, day]));
    expect(byKey["2026-07-15"]).toMatchObject({ runs: 2, problems: 1 });
    expect(byKey["2026-07-14"]).toMatchObject({ runs: 1, problems: 1 });
    // Skipped runs count in total runs, not in problems.
    expect(byKey["2026-07-12"]).toMatchObject({ runs: 1, problems: 0 });
  });

  it("includes runs beyond the first 100 entries when given the full history", () => {
    const now = new Date(2026, 6, 15, 18, 0, 0).getTime();
    const todayRuns = Array.from({ length: 105 }, (_, index) =>
      runAt(`today-${index}`, new Date(2026, 6, 15, 9, 0, 0).getTime() + index * 1_000),
    );
    const earlierRun = runAt("day-minus-5", new Date(2026, 6, 10, 12, 0, 0).getTime(), {
      status: "failed",
    });

    const trend = buildAutomationRunTrend([...todayRuns, earlierRun], { now });
    expect(trend.totalRuns).toBe(106);
    expect(trend.totalProblems).toBe(1);
    expect(trend.days.find((day) => day.key === "2026-07-10")).toMatchObject({
      runs: 1,
      problems: 1,
    });
  });

  it("omits problems series flag when all runs in the 7-day window succeeded or were skipped", () => {
    const now = new Date(2026, 6, 15, 12, 0, 0).getTime();
    const trend = buildAutomationRunTrend(
      [
        runAt("ok-1", new Date(2026, 6, 15, 9, 0, 0).getTime(), { status: "succeeded" }),
        runAt("skip-1", new Date(2026, 6, 14, 9, 0, 0).getTime(), { status: "skipped" }),
      ],
      { now },
    );

    expect(trend.totalRuns).toBe(2);
    expect(trend.totalProblems).toBe(0);
    expect(trend.hasProblems).toBe(false);
  });
});
