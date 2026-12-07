import { expect, it } from "vitest";
import { snapchatInsightBounds } from "./snapchatInsightBounds";

const day = (value: string) => new Date(`${value}T12:00:00`);

it("keeps a range that ended before the UTC day as an exclusive next-day end", () => {
  expect(
    snapchatInsightBounds(
      { start: day("2026-03-01"), end: day("2026-03-07") },
      new Date("2026-03-20T10:00:00Z"),
    ),
  ).toEqual({ startDate: "2026-03-01", endDate: "2026-03-08" });
});

it("clamps a range ending on the local today to the current UTC day", () => {
  expect(
    snapchatInsightBounds(
      { start: day("2026-03-14"), end: day("2026-03-20") },
      new Date("2026-03-20T10:00:00Z"),
    ),
  ).toEqual({ startDate: "2026-03-14", endDate: "2026-03-20" });
});

it("reads the previous day when the range is only today", () => {
  expect(
    snapchatInsightBounds(
      { start: day("2026-03-20"), end: day("2026-03-20") },
      new Date("2026-03-20T10:00:00Z"),
    ),
  ).toEqual({ startDate: "2026-03-19", endDate: "2026-03-20" });
});

it("sends no bounds without a range", () => {
  expect(snapchatInsightBounds(null)).toEqual({});
});
