// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { isJumpKey, matchingEntries } from "./TaskQuickJump";
import { matchesSteward } from "./StewardSummary";
it("keeps matching machine identities distinct and removes locked rows on refresh", () => {
  const rows = ["alpha", "beta"].map((meta) => ({
    meta,
    key: meta + ":42",
    label: "Release",
    pick: () => {},
  }));
  expect(matchingEntries(rows, " RELEASE ")).toEqual(rows);
  expect(matchingEntries(rows, "beta")).toEqual([rows[1]]);
  expect(matchingEntries(rows.slice(0, 1), "beta")).toEqual([]);
});
it("leaves composition, repeat and handled shortcuts alone", () => {
  const key = { ctrlKey: true, key: "k" } as KeyboardEvent;
  expect(isJumpKey(key)).toBe(true);
  expect(isJumpKey({ ...key, ctrlKey: false, metaKey: true })).toBe(true);
  for (const flag of ["repeat", "defaultPrevented", "altKey", "shiftKey", "isComposing"])
    expect(isJumpKey({ ...key, [flag]: true })).toBe(false);
});
it("distinguishes enabled stewards from their latest outcome", () => {
  const row = { enabled: false, lastRunStatus: "skipped" } as const;
  expect(matchesSteward(row, "enabled")).toBe(false);
  expect(matchesSteward(row, "skipped")).toBe(true);
  expect(matchesSteward(row, "failed")).toBe(false);
  expect(matchesSteward(row, "all")).toBe(true);
});
