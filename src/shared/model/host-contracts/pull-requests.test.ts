import { describe, expect, it } from "vitest";
import { exportWireSchema } from "./manifest";
import { SessionMessageAuthorSchema } from "./message-author";
import { getHostRpcMethod } from "./methods";
import {
  PULL_REQUESTS_METHOD_POLICY,
  PULL_REQUESTS_RPC,
  PULL_REQUESTS_GUIDE_CAPABILITY,
  PULL_REQUESTS_SERVICE_CAPABILITY,
  PULL_REQUESTS_WRITE_CAPABILITY,
  PrWatchMessageAuthorSchema,
  PullRequestRefreshSnapshotSchema,
  pullRequestError,
  pullRequestErrorReason,
  readPrWatchWake,
  type PullRequestSnapshot,
  type PullRequestWakeNotification,
} from "./pull-requests";
import { SubscriptionTargetSchema } from "./schemas";
import { SessionSummarySchema } from "./session-reads";

const ref = { host: "github.com", repo: "acme/app", number: 1937 } as const;
const sha = "a".repeat(40);
const snapshot: PullRequestSnapshot = {
  ref,
  url: "https://github.com/acme/app/pull/1937",
  title: "Keep checks",
  state: "open",
  isDraft: false,
  headBranch: "feat/x",
  baseBranch: "main",
  headSha: sha,
  updatedAt: "2026-12-09T10:00:00Z",
  additions: 3,
  deletions: 1,
  changedFiles: 2,
  reviewDecision: null,
  mergeability: "mergeable",
  mergeState: "clean",
  checks: {
    state: "failing",
    total: 3,
    running: 0,
    passed: 2,
    failed: 1,
    awaitingApproval: 0,
    requiredTotal: 1,
    failing: ["web-tests"],
  },
  observedAt: 1,
};
const wake: PullRequestWakeNotification = {
  version: 1,
  linkId: "link-1",
  ref,
  url: snapshot.url,
  outcome: "failed",
  summary: "#1937: failed · web-tests",
  headSha: sha,
  events: [{ kind: "checks-failed", failed: [{ name: "web-tests" }] }],
};

describe("pull request contracts", () => {
  it("registers every method with its capability and a read or write retry rule", () => {
    const capabilities: Record<string, string> = {};
    for (const method of Object.keys(PULL_REQUESTS_RPC) as (keyof typeof PULL_REQUESTS_RPC)[]) {
      const definition = getHostRpcMethod(method);
      const policy = PULL_REQUESTS_METHOD_POLICY[method];
      expect(definition, method).toBeDefined();
      expect(definition!.requiredCapability, method).toBe(policy.capability);
      expect(definition!.retry, method).toBe(policy.query ? "safe-query" : "never");
      expect(definition!.responseTimeoutMs, method).toBe(policy.responseTimeoutMs);
      capabilities[method] = policy.capability;
    }
    expect(capabilities["pullRequests.detail"]).toBe(PULL_REQUESTS_SERVICE_CAPABILITY);
    expect(capabilities["pullRequests.watchSet"]).toBe(PULL_REQUESTS_SERVICE_CAPABILITY);
    expect(capabilities["pullRequests.action"]).toBe(PULL_REQUESTS_WRITE_CAPABILITY);
    expect(capabilities["pullRequests.guide.write"]).toBe(PULL_REQUESTS_GUIDE_CAPABILITY);
    // Mobile's original trio stays outside the socket registry, unchanged on owner HTTP.
    for (const method of ["pullRequests.link", "pullRequests.unlink", "pullRequests.linked"])
      expect(getHostRpcMethod(method), method).toBeUndefined();
  });

  it("exports every schema within the wire subset", () => {
    for (const [method, schema] of Object.entries(PULL_REQUESTS_RPC)) {
      expect(() => exportWireSchema(schema.params), method).not.toThrow();
      expect(() => exportWireSchema(schema.result), method).not.toThrow();
    }
    expect(() => exportWireSchema(PullRequestRefreshSnapshotSchema)).not.toThrow();
  });

  it("requires the owner confirmation and a full head SHA for state changes", () => {
    const params = PULL_REQUESTS_RPC["pullRequests.action"].params;
    const valid = {
      projectId: "p1",
      ref,
      action: "merge",
      method: "squash",
      expectedHeadSha: sha,
      confirm: "CHANGE_PR_STATE",
    };
    expect(params.safeParse(valid).success).toBe(true);
    expect(params.safeParse({ ...valid, confirm: "SEND_COMMENT" }).success).toBe(false);
    expect(params.safeParse({ ...valid, expectedHeadSha: "abc1234" }).success).toBe(false);
    expect(params.safeParse({ ...valid, ref: { ...ref, host: "gitlab.com" } }).success).toBe(false);
  });

  it("reruns either named checks or every failed one", () => {
    const params = PULL_REQUESTS_RPC["pullRequests.checksRerun"].params;
    const base = { projectId: "p1", ref, confirm: "RERUN_CHECKS" };
    expect(params.safeParse({ ...base, checkIds: ["1"] }).success).toBe(true);
    expect(params.safeParse({ ...base, failed: true }).success).toBe(true);
    expect(params.safeParse(base).success).toBe(false);
    expect(params.safeParse({ ...base, checkIds: ["1"], failed: true }).success).toBe(false);
  });

  it("asks for confirmation only when reviewers change", () => {
    const params = PULL_REQUESTS_RPC["pullRequests.reviewers"].params;
    expect(params.safeParse({ projectId: "p1", ref, op: "candidates" }).success).toBe(true);
    expect(params.safeParse({ projectId: "p1", ref, op: "add", values: ["octo"] }).success).toBe(
      false,
    );
    expect(
      params.safeParse({
        projectId: "p1",
        ref,
        op: "add",
        values: ["octo"],
        confirm: "CHANGE_PR_REVIEWERS",
      }).success,
    ).toBe(true);
  });

  it("returns a snapshot or a per-ref error from one snapshot call", () => {
    const result = PULL_REQUESTS_RPC["pullRequests.snapshot"].result;
    expect(
      result.safeParse({ snapshots: [snapshot, { ref, error: "PULL_REQUEST_NOT_FOUND: gone" }] })
        .success,
    ).toBe(true);
    expect(result.safeParse({ snapshots: [{ ...snapshot, error: "x" }] }).success).toBe(false);
  });

  it("keeps wake details off the released author schema and on the wake author schema", () => {
    const author = { kind: "automation", id: "link-1", name: "PR watch", reason: "pr-watch" };
    const withWake = { ...author, pullRequests: [wake] };
    expect(SessionMessageAuthorSchema.safeParse(author).success).toBe(true);
    expect(SessionMessageAuthorSchema.safeParse(withWake).success).toBe(false);
    expect(PrWatchMessageAuthorSchema.safeParse(withWake).success).toBe(true);
    expect(PrWatchMessageAuthorSchema.safeParse(author).success).toBe(false);
    expect(PrWatchMessageAuthorSchema.safeParse({ ...author, pullRequests: [] }).success).toBe(
      false,
    );
    expect(
      PrWatchMessageAuthorSchema.safeParse({
        ...author,
        pullRequests: Array.from({ length: 11 }, () => wake),
      }).success,
    ).toBe(false);
  });

  it("reads the wake entries that parse and nothing from other authors", () => {
    const author = { kind: "automation", id: "link-1", name: "PR watch", reason: "pr-watch" };
    expect(readPrWatchWake({ ...author, pullRequests: [wake] })).toEqual([wake]);
    expect(readPrWatchWake({ ...author, pullRequests: [{ version: 2 }, wake, "x"] })).toEqual([
      wake,
    ]);
    expect(readPrWatchWake({ ...author, pullRequests: [{ version: 2 }] })).toBeUndefined();
    expect(readPrWatchWake({ ...author, pullRequests: "x" })).toBeUndefined();
    expect(readPrWatchWake(author)).toBeUndefined();
    expect(
      readPrWatchWake({ ...author, reason: "schedule", pullRequests: [wake] }),
    ).toBeUndefined();
    expect(readPrWatchWake({ ...author, kind: "task", pullRequests: [wake] })).toBeUndefined();
    expect(readPrWatchWake(undefined)).toBeUndefined();
    expect(readPrWatchWake("pr-watch")).toBeUndefined();
    expect(
      readPrWatchWake({ ...author, pullRequests: Array.from({ length: 12 }, () => wake) }),
    ).toHaveLength(10);
  });

  it("keeps pull request summaries off session rows", () => {
    const row = {
      id: "s1",
      projectId: "p1",
      revision: 1,
      status: "idle",
      updatedAt: 1,
      title: "Session",
      harness: "claude",
    };
    expect(SessionSummarySchema.safeParse(row).success).toBe(true);
    expect(
      SessionSummarySchema.safeParse({
        ...row,
        linkedWorkItem: { kind: "pr", repo: "acme/app", number: 1937, url: snapshot.url },
      }).success,
    ).toBe(true);
    const pullRequests = [
      {
        linkId: "link-1",
        repo: "acme/app",
        number: 1937,
        url: snapshot.url,
        source: "agent",
        watching: true,
        holding: true,
      },
    ];
    expect(SessionSummarySchema.safeParse({ ...row, pullRequests }).success).toBe(false);
  });

  it("accepts the project pull request subscription target only with a project", () => {
    expect(
      SubscriptionTargetSchema.safeParse({ kind: "pullRequests", projectId: "p1" }).success,
    ).toBe(true);
    expect(SubscriptionTargetSchema.safeParse({ kind: "pullRequests" }).success).toBe(false);
    expect(
      PullRequestRefreshSnapshotSchema.safeParse({
        streamId: "stream-1",
        revision: 2,
        changes: [
          { seq: 2, key: "github.com/acme/app#1937", ref, reason: "poll", parts: ["checks"] },
        ],
        notices: [{ seq: 2, at: 5, sessionId: "s1", notification: wake }],
      }).success,
    ).toBe(true);
  });

  it("reads the reason back from a pull request error message", () => {
    const error = pullRequestError("RATE_LIMITED", "GitHub accepts requests again at 10:30.");
    expect(error.message).toBe(
      "PULL_REQUEST_RATE_LIMITED: GitHub accepts requests again at 10:30.",
    );
    expect(pullRequestErrorReason(error.message)).toBe("RATE_LIMITED");
    expect(pullRequestErrorReason("PULL_REQUEST_HEAD_MOVED: pushed")).toBe("HEAD_MOVED");
    expect(pullRequestErrorReason("PULL_REQUEST_SOMETHING: x")).toBeNull();
    expect(pullRequestErrorReason("Error: PULL_REQUEST_FAILED: x")).toBeNull();
    expect(pullRequestErrorReason("DEVICE_STREAM_UNSUPPORTED: x")).toBeNull();
  });
});
