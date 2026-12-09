import { describe, expect, it, vi } from "vitest";
import type { PullRequestDetail } from "../../../shared/model/host-contracts/pull-requests";
import { checkDetailsFromLog, pullRequestChecksView } from "./checksView";

const detail = {
  headSha: "a".repeat(40),
  stale: true,
  capabilities: { checkLogs: true },
  checkRuns: [
    { id: "c1", name: "lint", workflow: "CI", required: true, status: "failure", jobId: 3 },
    { id: "c2", name: "approve", required: false, status: "action-required" },
    { id: "c3", name: "docs", required: false, status: "neutral", url: "https://x.test/3" },
  ],
} as unknown as PullRequestDetail;

describe("pullRequestChecksView", () => {
  it("maps Host check runs onto the checks list's states", () => {
    const refresh = vi.fn();
    const view = pullRequestChecksView({ detail, isFetching: true, error: null, refresh });
    expect(view.checks?.headOid).toBe("a".repeat(40));
    expect(view.checks?.checks.map((check) => [check.name, check.state, check.workflow])).toEqual([
      ["lint", "fail", "CI"],
      ["approve", "approval", ""],
      ["docs", "skipping", ""],
    ]);
    expect(view.checks?.checks[2]).toMatchObject({ url: "https://x.test/3", checkId: "c3" });
    expect(view.checks?.checks.map((check) => check.hasLog)).toEqual([true, false, false]);
    const noLogs = { ...detail, capabilities: { checkLogs: false } } as PullRequestDetail;
    const without = pullRequestChecksView({
      detail: noLogs,
      isFetching: false,
      error: null,
      refresh,
    });
    expect(without.checks?.checks.some((check) => check.hasLog)).toBe(false);
    expect(view).toMatchObject({ loading: false, refreshing: true, stale: true, error: null });
    expect(view.refresh).toBe(refresh);
  });

  it("loads without results and reports a failure in app copy", () => {
    const view = pullRequestChecksView({
      detail: undefined,
      isFetching: false,
      error: new Error("PULL_REQUEST_TIMEOUT: slow"),
      refresh: () => {},
      translate: (message) => message,
    });
    expect(view).toMatchObject({
      checks: null,
      loading: false,
      stale: false,
      error: "GitHub did not answer in time. Try again.",
    });
  });
});

describe("checkDetailsFromLog", () => {
  it("keeps the log and maps step states", () => {
    expect(
      checkDetailsFromLog({
        log: "boom",
        truncated: false,
        steps: [{ name: "Test", status: "failure" }],
        annotations: [{ path: "a.ts", line: 2, level: "failure", title: "T", message: "m" }],
      }),
    ).toEqual({
      log: "boom",
      steps: [{ name: "Test", state: "fail", startedAt: null, completedAt: null }],
      annotations: [{ path: "a.ts", line: 2, level: "failure", message: "T\nm" }],
      notice: null,
    });
  });

  it("notes a truncated log", () => {
    expect(
      checkDetailsFromLog({ log: "tail", truncated: true, steps: [], annotations: [] }).notice,
    ).toBe("Job log truncated.");
  });
});
