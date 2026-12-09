import { describe, expect, it } from "vitest";
import { resolveMergeControl } from "./mergeControl";

type Input = Parameters<typeof resolveMergeControl>[0];

function detail(overrides: Partial<Input> = {}): Input {
  return {
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    mergeState: "clean",
    reviewDecision: null,
    checks: {
      state: "passing",
      total: 3,
      running: 0,
      passed: 3,
      failed: 0,
      awaitingApproval: 0,
      requiredTotal: 2,
      failing: [],
    },
    mergeMethods: ["squash", "merge"],
    autoMergeAllowed: true,
    viewer: {
      login: "owner",
      canMerge: true,
      canUpdate: true,
      didAuthor: true,
      canUpdateBranch: true,
    },
    capabilities: {
      comment: true,
      review: true,
      merge: true,
      autoMerge: true,
      draft: true,
      close: true,
      updateBranch: true,
      reviewers: true,
      labels: true,
      reactions: true,
      resolveThreads: true,
      filesViewed: true,
      rerunChecks: true,
      checkLogs: true,
      approveWorkflows: true,
    },
    ...overrides,
  };
}
const checks = (state: Input["checks"]["state"]) => ({ ...detail().checks, state });

describe("resolveMergeControl", () => {
  it("ends at merged and closed", () => {
    expect(resolveMergeControl(detail({ state: "merged" }))).toEqual({
      kind: "merged",
      action: null,
      enabled: false,
      blocker: null,
    });
    expect(resolveMergeControl(detail({ state: "closed" })).kind).toBe("closed");
  });

  it("asks to resolve conflicts before anything else", () => {
    expect(resolveMergeControl(detail({ mergeability: "conflicting", isDraft: true }))).toEqual({
      kind: "resolve-conflicts",
      action: null,
      enabled: true,
      blocker: "conflicts",
    });
    expect(resolveMergeControl(detail({ mergeState: "dirty" })).kind).toBe("resolve-conflicts");
  });

  it("offers ready for review on a draft, disabled without update rights", () => {
    expect(resolveMergeControl(detail({ isDraft: true, mergeState: "draft" }))).toMatchObject({
      kind: "ready",
      action: "ready",
      enabled: true,
      blocker: "draft",
    });
    const viewer = { ...detail().viewer, canUpdate: false };
    expect(resolveMergeControl(detail({ isDraft: true, viewer }))).toMatchObject({
      enabled: false,
      blocker: "no-permission",
    });
  });

  it("merges a clean pull request with the preferred allowed method", () => {
    expect(resolveMergeControl(detail(), "merge")).toEqual({
      kind: "merge",
      action: "merge",
      method: "merge",
      enabled: true,
      blocker: null,
    });
    expect(resolveMergeControl(detail(), "rebase").method).toBe("squash");
    expect(resolveMergeControl(detail({ mergeState: "unstable" })).enabled).toBe(true);
  });

  it("offers auto-merge while checks run or a review is required", () => {
    expect(
      resolveMergeControl(detail({ mergeState: "blocked", checks: checks("pending") })),
    ).toEqual({
      kind: "enable-auto-merge",
      action: "enable-auto-merge",
      method: "squash",
      enabled: true,
      blocker: "checks-pending",
    });
    expect(
      resolveMergeControl(detail({ mergeState: "blocked", reviewDecision: "review-required" })),
    ).toMatchObject({ kind: "enable-auto-merge", blocker: "review-required" });
    expect(resolveMergeControl(detail({ mergeState: "behind" }))).toMatchObject({
      kind: "enable-auto-merge",
      blocker: "behind",
    });
  });

  it("keeps merge disabled when people must act or auto-merge is off", () => {
    expect(
      resolveMergeControl(detail({ mergeState: "blocked", checks: checks("failing") })),
    ).toMatchObject({ kind: "merge", enabled: false, blocker: "checks-failing" });
    expect(
      resolveMergeControl(detail({ mergeState: "blocked", reviewDecision: "changes-requested" })),
    ).toMatchObject({ kind: "merge", enabled: false, blocker: "changes-requested" });
    expect(
      resolveMergeControl(
        detail({ mergeState: "blocked", checks: checks("pending"), autoMergeAllowed: false }),
      ),
    ).toMatchObject({ kind: "merge", enabled: false, blocker: "checks-pending" });
  });

  it("names permission, method and computing blockers", () => {
    const viewer = { ...detail().viewer, canMerge: false };
    expect(resolveMergeControl(detail({ viewer }))).toMatchObject({ blocker: "no-permission" });
    expect(resolveMergeControl(detail({ mergeMethods: [] }))).toMatchObject({
      blocker: "no-method",
    });
    expect(resolveMergeControl(detail({ mergeState: "unknown" }))).toMatchObject({
      enabled: false,
      blocker: "checking",
    });
  });

  it("shows an enabled auto-merge and a queued pull request", () => {
    expect(
      resolveMergeControl(
        detail({
          autoMerge: { method: "rebase" },
          mergeState: "blocked",
          checks: checks("pending"),
        }),
      ),
    ).toEqual({
      kind: "disable-auto-merge",
      action: "disable-auto-merge",
      method: "rebase",
      enabled: true,
      blocker: "checks-pending",
    });
    expect(resolveMergeControl(detail({ inMergeQueue: true }))).toMatchObject({
      kind: "queued",
      enabled: false,
      blocker: "merge-queue",
    });
  });
});
