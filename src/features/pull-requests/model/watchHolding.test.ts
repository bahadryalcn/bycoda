import { describe, expect, it } from "vitest";
import type { PullRequestWatch } from "../../../shared/model/host-contracts/pull-requests";
import { linkHolds } from "./watchHolding";

function watch(change: Partial<PullRequestWatch> = {}): PullRequestWatch {
  return {
    startedAt: 1,
    startedBy: "agent",
    until: "checks",
    baseline: "done",
    headSha: null,
    checksPending: false,
    toldFailed: [],
    toldPassed: [],
    owedChecks: [],
    approvalAnnounced: false,
    approvalHolds: [],
    remarksThrough: "",
    remarkIds: [],
    conflictTold: false,
    behindTold: false,
    mergeQueueRemovalId: null,
    commentWakes: 0,
    readFailures: 0,
    ...change,
  };
}

describe("linkHolds", () => {
  it("holds a checks watch only before its first read or while checks run", () => {
    expect(linkHolds({})).toBe(false);
    expect(linkHolds({ watch: watch() })).toBe(false);
    expect(linkHolds({ watch: watch({ baseline: "all" }) })).toBe(true);
    expect(linkHolds({ watch: watch({ checksPending: true }) })).toBe(true);
  });

  it("holds a merge watch until it ends", () => {
    expect(linkHolds({ watch: watch({ until: "merged" }) })).toBe(true);
    expect(
      linkHolds({
        watch: watch({ until: "merged", pending: { events: [{ kind: "merged" }], digest: "d" } }),
      }),
    ).toBe(false);
  });

  it("releases a watch whose held wake reaches the comment cap", () => {
    const remarks = { events: [{ kind: "remarks" as const, items: [] }], digest: "d" };
    expect(
      linkHolds({ watch: watch({ until: "merged", pending: remarks, commentWakes: 10 }) }),
    ).toBe(false);
    expect(
      linkHolds({ watch: watch({ until: "merged", pending: remarks, commentWakes: 3 }) }),
    ).toBe(true);
  });
});
