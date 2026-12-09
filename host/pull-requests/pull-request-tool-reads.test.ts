import { describe, expect, it, vi } from "vitest";
import type {
  PrComment,
  PullRequestCheck,
  PullRequestDetail,
  PrReviewThread,
} from "../../src/shared/model/host-contracts/pull-requests";
import type { RuntimeLogPrincipal } from "../execution/runtime-log-tools";
import { findCheck } from "./pull-request-tool-input";
import { PullRequestToolReads } from "./pull-request-tool-reads";

const principal: RuntimeLogPrincipal = {
  projectId: "project",
  sessionId: "caller",
  provider: "codex",
  kind: "session",
};
const ref = { host: "github.com" as const, repo: "acme/app", number: 12 };
const HEAD = "a".repeat(40);

const check = (
  id: string,
  name: string,
  status: PullRequestCheck["status"],
  workflow?: string,
): PullRequestCheck => ({ id, name, status, required: false, ...(workflow ? { workflow } : {}) });

function detail(checkRuns: PullRequestCheck[] = []): PullRequestDetail {
  return {
    ref,
    url: "https://github.com/acme/app/pull/12",
    title: "Fix",
    state: "open",
    isDraft: false,
    author: { login: "octo" },
    headBranch: "fix",
    baseBranch: "main",
    headSha: HEAD,
    updatedAt: "2026-12-01T00:00:00Z",
    additions: 3,
    deletions: 1,
    changedFiles: 1,
    reviewDecision: null,
    mergeability: "mergeable",
    mergeState: "clean",
    checks: {
      state: "failing",
      total: 2,
      running: 0,
      passed: 1,
      failed: 1,
      awaitingApproval: 0,
      requiredTotal: 0,
      failing: ["lint"],
    },
    observedAt: 1,
    body: "x".repeat(9_000),
    createdAt: "2026-11-30T00:00:00Z",
    labels: [{ name: "bug", color: "red" }],
    reviewers: [],
    checkRuns,
    mergeMethods: ["squash"],
    autoMergeAllowed: true,
    viewer: {
      login: "me",
      canMerge: true,
      canUpdate: true,
      didAuthor: true,
      canUpdateBranch: false,
    },
    capabilities: {} as PullRequestDetail["capabilities"],
  };
}

const comment = (id: string, kind: PrComment["kind"], body = "text"): PrComment => ({
  id,
  kind,
  author: { login: "rev" },
  body,
  createdAt: "2026-12-01T00:00:00Z",
  url: `https://github.com/acme/app/pull/12#${id}`,
  canEdit: false,
});
const thread = (id: string, isResolved: boolean): PrReviewThread => ({
  id,
  path: "src/a.ts",
  line: 3,
  side: "new",
  isResolved,
  isOutdated: false,
  comments: [comment(`${id}-c`, "review-comment")],
  canResolve: true,
});

function setup(checks: PullRequestCheck[] = []) {
  const service = {
    sessionTarget: vi.fn(async () => ref),
    list: vi.fn(async () => ({
      repo: "acme/app",
      total: 1,
      items: [
        {
          ref,
          url: "u",
          title: "Fix",
          state: "open" as const,
          isDraft: false,
          headBranch: "fix",
          baseBranch: "main",
          updatedAt: "t",
          reviewDecision: null,
        },
      ],
      nextCursor: "next",
    })),
    detail: vi.fn(async () => detail(checks)),
    activity: vi.fn(async () => ({
      comments: [
        comment("old", "issue-comment"),
        comment("inline", "review-comment"),
        comment("new", "review", "looks good"),
      ],
      reviewThreads: [
        ...Array.from({ length: 21 }, (_, index) => thread(`t${index}`, false)),
        thread("done", true),
      ],
      commits: [],
      commentCount: 3,
      truncated: false,
    })),
    diff: vi.fn(async () => ({
      headSha: HEAD,
      baseSha: "b".repeat(40),
      patch: "p".repeat(70_000),
      files: [{ path: "src/a.ts", status: "modified", additions: 3, deletions: 1 }],
      truncated: false,
    })),
    checkLog: vi.fn(async () => ({
      log: "line\n".repeat(20_000),
      truncated: false,
      steps: [{ name: "Run tests", status: "failure" as const }],
      annotations: [{ path: "src/a.ts", line: 3, level: "failure", message: "m".repeat(900) }],
    })),
  };
  const reads = new PullRequestToolReads(service as never);
  return {
    service,
    call: (action: Parameters<PullRequestToolReads["call"]>[0], input = {}) =>
      reads.call(action, input, principal),
  };
}

describe("findCheck", () => {
  const checks = [
    check("1", "lint", "success", "CI"),
    check("2", "test", "success", "CI"),
    check("3", "test", "failure", "Nightly"),
  ];
  it("matches id, name (failed first) or workflow / name, else the first failed", () => {
    expect(findCheck(checks, "1")?.id).toBe("1");
    expect(findCheck(checks, "TEST")?.id).toBe("3");
    expect(findCheck(checks, "ci / test")?.id).toBe("2");
    expect(findCheck(checks, undefined)?.id).toBe("3");
    expect(findCheck(checks, "missing")).toBeUndefined();
  });
});

describe("pull request read tools", () => {
  it("lists with defaults and refuses queries that leave the repository", async () => {
    const { service, call } = setup();
    const result = (await call("pullRequests.list", { involvement: "author" })) as {
      pullRequests: unknown[];
      nextCursor: string;
    };
    expect(service.list).toHaveBeenCalledWith("project", {
      state: "open",
      first: 20,
      involvement: "author",
    });
    expect(result.pullRequests).toEqual([expect.objectContaining({ number: 12, state: "open" })]);
    expect(result.nextCursor).toBe("next");
    await expect(call("pullRequests.list", { query: "repo:other/x" })).rejects.toThrow(
      "this project's repository",
    );
    await expect(call("pullRequests.list", { limit: 99 })).rejects.toThrow("limit");
  });

  it("reads a compact summary and only the parts asked for", async () => {
    const { service, call } = setup();
    const result = (await call("pullRequests.read", { number: 12 })) as Record<string, unknown>;
    expect(result).toMatchObject({ number: 12, headSha: HEAD, labels: ["bug"], canMerge: true });
    expect(result).not.toHaveProperty("body");
    expect(service.activity).not.toHaveBeenCalled();
    expect(service.diff).not.toHaveBeenCalled();
  });

  it("pages unresolved threads and newest comments, cuts body and patch", async () => {
    const { call } = setup();
    const first = (await call("pullRequests.read", {
      include: ["body", "threads", "comments", "diff"],
    })) as {
      body: string;
      threads: { id: string }[];
      comments: { id: string }[];
      nextCursor: string;
      diff: { patch: string; truncated: boolean };
    };
    expect(first.body.length).toBeLessThanOrEqual(8_000);
    expect(first.threads).toHaveLength(20);
    expect(first.threads.some((entry) => entry.id === "done")).toBe(false);
    expect(first.comments.map((entry) => entry.id)).toEqual(["new", "old"]);
    expect(first.nextCursor).toBe("20");
    expect(first.diff.patch.length).toBeLessThanOrEqual(60_000);
    expect(first.diff.truncated).toBe(true);
    const second = (await call("pullRequests.read", {
      include: ["threads"],
      includeResolved: true,
      cursor: "20",
    })) as { threads: { id: string }[]; nextCursor?: string };
    expect(second.threads.map((entry) => entry.id)).toEqual(["t20", "done"]);
    expect(second.nextCursor).toBeUndefined();
    await expect(call("pullRequests.read", { include: ["secrets"] })).rejects.toThrow("include");
  });

  it("reads the first failed check's log tail and names the checks when none match", async () => {
    const { service, call } = setup([check("7", "lint", "failure"), check("8", "e2e", "success")]);
    const result = (await call("pullRequests.checks.logs", { tailLines: 50 })) as {
      check: { id: string };
      log: string;
      truncated: boolean;
      annotations: { message: string }[];
    };
    expect(service.checkLog).toHaveBeenCalledWith("project", ref, "7", 50);
    expect(result.check.id).toBe("7");
    expect(result.log.length).toBeLessThanOrEqual(60_001);
    expect(result.truncated).toBe(true);
    expect(result.annotations[0]!.message.length).toBeLessThanOrEqual(500);
    await expect(call("pullRequests.checks.logs", { check: "deploy" })).rejects.toThrow(
      "Checks: lint, e2e",
    );
    await expect(call("pullRequests.checks.logs", { tailLines: 0 })).rejects.toThrow("tailLines");
  });
});

describe("pullRequests.guide.read", () => {
  it("reads the guide of the session's pull request, or refuses without guide runs", async () => {
    const { service, call } = setup();
    await expect(call("pullRequests.guide.read")).rejects.toThrow(/^PULL_REQUEST_UNSUPPORTED:/);
    const result = { guide: null, currentHeadSha: HEAD, stale: false, run: null };
    const get = vi.fn(async () => result);
    Object.assign(service, { reviewGuides: { get } });
    expect(await call("pullRequests.guide.read", { number: 12 })).toBe(result);
    expect(service.sessionTarget).toHaveBeenLastCalledWith("project", "caller", { number: 12 });
    expect(get).toHaveBeenCalledWith("project", ref);
  });
});
