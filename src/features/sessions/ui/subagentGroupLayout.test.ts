import { expect, it } from "vitest";
import { subagentGroupLayout, subagentGroupProgress } from "./subagentGroupLayout";

it("fills whole card rows for two, three, four and six runs and lists every other count", () => {
  expect([2, 3, 4, 6].map(subagentGroupLayout)).toEqual([
    { kind: "cards", columns: 2 },
    { kind: "cards", columns: 3 },
    { kind: "cards", columns: 2 },
    { kind: "cards", columns: 3 },
  ]);
  expect([1, 5, 7, 12].map((count) => subagentGroupLayout(count).kind)).toEqual([
    "list",
    "list",
    "list",
    "list",
  ]);
});

it("counts finished and failed runs for the header", () => {
  expect(
    subagentGroupProgress(["done", "running", "failed", "done", "stopped", "running"]),
  ).toEqual({ done: 2, failed: 1, total: 6 });
  expect(subagentGroupProgress([])).toEqual({ done: 0, failed: 0, total: 0 });
});
