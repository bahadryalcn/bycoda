import { beforeEach, expect, it } from "vitest";
import { noteShownRun, resetShownRunsForTests, shownRun } from "./shownRuns";

beforeEach(resetShownRunsForTests);

it("knows the running run, and forgets it when the run ends", () => {
  expect(shownRun("chat")).toBeUndefined();
  noteShownRun("chat", { status: "running", runId: "run-1", updatedAt: 1 });
  expect(shownRun("chat")).toBe("run-1");
  noteShownRun("chat", { status: "idle", runId: "run-1", updatedAt: 2 });
  expect(shownRun("chat")).toBeUndefined();
});

it("ignores a state older than the one it has", () => {
  noteShownRun("chat", { status: "running", runId: "run-2", updatedAt: 2 });
  noteShownRun("chat", { status: "running", runId: "run-1", updatedAt: 1 });
  expect(shownRun("chat")).toBe("run-2");
});
