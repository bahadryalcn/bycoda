import { expect, it } from "vitest";
import {
  subagentGroupLayout,
  subagentGroupSummary,
  type SubagentGroupRun,
} from "./subagentGroupLayout";

const run = (
  id: string,
  status: SubagentGroupRun["status"],
  extra: Partial<SubagentGroupRun> = {},
): SubagentGroupRun => ({ id, status, needsInput: false, stopFailed: false, ...extra });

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

it("summarises a group by its most pressing run and keeps those runs visible", () => {
  const summary = subagentGroupSummary([
    run("a", "done"),
    run("b", "running"),
    run("c", "failed"),
    run("d", "running", { needsInput: true }),
    run("e", "stopped"),
    run("f", "interrupted"),
    run("g", "running", { stopFailed: true }),
  ]);
  expect(summary).toEqual({
    state: "needsInput",
    needsInput: 1,
    failed: 1,
    interrupted: 1,
    stopped: 1,
    done: 1,
    total: 7,
    attention: ["c", "d", "f", "g"],
    focus: "d",
  });
});

it("never reads a stopped group as done", () => {
  expect(subagentGroupSummary([run("a", "done"), run("b", "stopped")])).toMatchObject({
    state: "stopped",
    done: 1,
    attention: [],
    focus: "a",
  });
  expect(subagentGroupSummary([run("a", "done"), run("b", "done")]).state).toBe("done");
});
