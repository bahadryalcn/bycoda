import { fixtureLocalHost } from "./localHost";
import {
  PULL_REQUESTS_GUIDE_CAPABILITY,
  PULL_REQUESTS_SERVICE_CAPABILITY,
  PULL_REQUESTS_WRITE_CAPABILITY,
  type PrComment,
  type PullRequestActivity,
  type PullRequestCheck,
  type PullRequestDetail,
  type PullRequestDiff,
  type PrReviewThread,
} from "../../../src/shared/model/host-contracts/pull-requests";

/** Answers one `pullRequests.*` method; `undefined` means the fixture has no such pull request. */
export type PullRequestFixtureAnswer = (method: string, params: Record<string, unknown>) => unknown;

const projects = new Map<string, { id: string; cwd: string; name: string }>();

/**
 * This computer's Host as a fixture's pull request service: GitHub pull requests are read
 * through `remote_request` like every Host feature. Returns `undefined` for a native command
 * that is not about the Host, so the fixture's own answers still apply.
 */
export function answerPullRequestHost(
  command: string,
  args: Record<string, unknown>,
  answer: PullRequestFixtureAnswer,
): unknown {
  if (command === "local_host_connect") return fixtureLocalHost;
  if (command === "remote_machines") return [fixtureLocalHost];
  if (command !== "remote_request") return undefined;
  const method = String(args.method);
  const params = (args.params ?? {}) as Record<string, unknown>;
  if (method === "environment.describe")
    return {
      environmentId: fixtureLocalHost.environmentId,
      capabilities: [
        PULL_REQUESTS_SERVICE_CAPABILITY,
        PULL_REQUESTS_WRITE_CAPABILITY,
        PULL_REQUESTS_GUIDE_CAPABILITY,
      ],
    };
  if (method === "projects.list") return [...projects.values()];
  if (method === "projects.open") {
    const cwd = String(params.cwd);
    const project = { id: `fixture-project-${projects.size + 1}`, cwd, name: cwd };
    projects.set(cwd, project);
    return project;
  }
  if (method.startsWith("pullRequests.")) {
    const result = answer(method, params);
    if (result !== undefined) return result;
    // Session badges read state and checks from links, never from session rows; a fixture
    // without links of its own has none.
    if (method === "pullRequests.links") return { links: [] };
    // Review guides are off by default, as on a fresh Host.
    if (method === "pullRequests.guide.settings.get")
      return { global: { enabled: false }, project: null };
    if (method === "pullRequests.guide.get")
      return { guide: null, currentHeadSha: "0".repeat(40), stale: false, run: null };
    throw new Error(`PULL_REQUEST_NOT_FOUND: The fixture has no answer for ${method}.`);
  }
  // Other Host features are not part of these fixtures.
  throw new Error(`Unexpected fixture Host operation: ${method}`);
}

type FixtureCheck = Pick<PullRequestCheck, "name" | "status"> & Partial<PullRequestCheck>;

/** A complete pull request detail (it also serves as the snapshot) from the fields a fixture sets. */
export function fixturePullRequestDetail(input: {
  repo: string;
  number: number;
  title: string;
  headSha: string;
  state?: PullRequestDetail["state"];
  isDraft?: boolean;
  body?: string;
  author?: string;
  headBranch?: string;
  baseBranch?: string;
  updatedAt?: string;
  reviewDecision?: PullRequestDetail["reviewDecision"];
  checks?: FixtureCheck[];
}): PullRequestDetail {
  const checkRuns = (input.checks ?? []).map((check, index) => ({
    id: `check-${index + 1}`,
    required: false,
    ...check,
  }));
  const count = (statuses: PullRequestCheck["status"][]) =>
    checkRuns.filter((check) => statuses.includes(check.status)).length;
  // The Host's buckets (`summarizeChecks`): action-required awaits approval, skipped and neutral pass.
  const failed = count(["failure", "cancelled"]);
  const running = count(["pending", "running"]);
  const awaitingApproval = count(["action-required"]);
  return {
    ref: { host: "github.com", repo: input.repo, number: input.number },
    url: `https://github.com/${input.repo}/pull/${input.number}`,
    title: input.title,
    state: input.state ?? "open",
    isDraft: input.isDraft ?? false,
    author: { login: input.author ?? "fixture" },
    headBranch: input.headBranch ?? "feature",
    baseBranch: input.baseBranch ?? "main",
    headSha: input.headSha,
    updatedAt: input.updatedAt ?? "2026-12-01T10:00:00Z",
    additions: 0,
    deletions: 0,
    changedFiles: 0,
    reviewDecision: input.reviewDecision ?? null,
    mergeability: "mergeable",
    mergeState: "clean",
    checks: {
      state:
        checkRuns.length === 0
          ? "none"
          : failed
            ? "failing"
            : running || awaitingApproval
              ? "pending"
              : "passing",
      total: checkRuns.length,
      running,
      passed: count(["success", "skipped", "neutral"]),
      failed,
      awaitingApproval,
      requiredTotal: checkRuns.filter((check) => check.required).length,
      failing: checkRuns
        .filter((check) => check.status === "failure" || check.status === "cancelled")
        .map((check) => check.name)
        .slice(0, 10),
    },
    observedAt: Date.parse("2026-12-01T10:00:00Z"),
    body: input.body ?? "",
    createdAt: "2026-11-30T10:00:00Z",
    labels: [],
    reviewers: [],
    checkRuns,
    mergeMethods: ["merge", "squash", "rebase"],
    autoMergeAllowed: false,
    viewer: {
      login: "fixture",
      canMerge: false,
      canUpdate: false,
      didAuthor: false,
      canUpdateBranch: false,
    },
    capabilities: {
      comment: false,
      review: false,
      merge: false,
      autoMerge: false,
      draft: false,
      close: false,
      updateBranch: false,
      reviewers: false,
      labels: false,
      reactions: false,
      resolveThreads: false,
      filesViewed: false,
      rerunChecks: false,
      checkLogs: false,
      approveWorkflows: false,
    },
  };
}

export function fixturePullRequestActivity(
  input: { comments?: PrComment[]; reviewThreads?: PrReviewThread[] } = {},
): PullRequestActivity {
  const comments = input.comments ?? [];
  const reviewThreads = input.reviewThreads ?? [];
  return {
    comments,
    reviewThreads,
    commits: [],
    commentCount:
      comments.length + reviewThreads.reduce((total, thread) => total + thread.comments.length, 0),
    truncated: false,
  };
}

/** A diff in the Host's shape from the desktop's former GitHub diff fixture fields. */
export function fixturePullRequestDiff(input: {
  headSha: string;
  patch: string;
  files: { path: string; additions: number; deletions: number }[];
}): PullRequestDiff {
  return {
    headSha: input.headSha,
    baseSha: "0".repeat(40),
    patch: input.patch,
    files: input.files.map((file) => ({ ...file, status: "modified" })),
    truncated: false,
  };
}
