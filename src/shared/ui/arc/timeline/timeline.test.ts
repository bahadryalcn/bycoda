import { describe, expect, it } from "vitest";
import { dayKey, previousDayKey } from "./timeline";

const zone = "America/New_York";

describe("previousDayKey", () => {
  it("steps one calendar day back across month and year edges", () => {
    expect(previousDayKey("2026-03-09")).toBe("2026-03-08");
    expect(previousDayKey("2026-03-01")).toBe("2026-02-28");
    expect(previousDayKey("2026-01-01")).toBe("2025-12-31");
  });

  it("names the real yesterday just after a spring-forward day", () => {
    // 00:30 EDT on Monday 2026-03-09; now minus 24 hours would still be Saturday.
    const now = Date.parse("2026-03-09T04:30:00Z");
    expect(dayKey(now, zone)).toBe("2026-03-09");
    expect(dayKey(now - 24 * 3_600_000, zone)).toBe("2026-03-07");
    expect(previousDayKey(dayKey(now, zone))).toBe("2026-03-08");
  });

  it("names the real yesterday at the end of a fall-back day", () => {
    // 23:30 EST on Sunday 2026-11-01; now minus 24 hours is still the same local day.
    const now = Date.parse("2026-11-02T04:30:00Z");
    expect(dayKey(now, zone)).toBe("2026-11-01");
    expect(dayKey(now - 24 * 3_600_000, zone)).toBe("2026-11-01");
    expect(previousDayKey(dayKey(now, zone))).toBe("2026-10-31");
  });
});
