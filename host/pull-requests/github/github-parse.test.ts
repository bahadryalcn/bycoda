import { describe, expect, it } from "vitest";
import {
  PullRequestActivitySchema,
  PullRequestDetailSchema,
  PullRequestSnapshotSchema,
  type PullRequestCheck,
  type PullRequestRef,
} from "../../../src/shared/model/host-contracts/pull-requests";
import {
  capPatch,
  checkRunStatus,
  checksFromContexts,
  contextsConnection,
  parseActivity,
  parseAnnotations,
  parseDetail,
  parseFilesViewed,
  parseFingerprint,
  parseJobSteps,
  parseRestCheckRuns,
  parseRestFiles,
  parseRestStatuses,
  parseSnapshot,
  patchFromFiles,
  repoParts,
  summarizeChecks,
  tailLog,
} from "./github-parse";
import { GITHUB_CAPABILITIES } from "./github-provider";

// Fixtures follow responses of the live GraphQL and REST APIs (a public pull request read on
// 2026-12-09 with this client's own documents), trimmed to the fields the documents select.

const ref: PullRequestRef = { host: "github.com", repo: "acme/widgets", number: 42 };
const HEAD = "b3d052e0b190981459043914c02e6a135f9876e8";
const OBSERVED = Date.UTC(2026, 11, 9, 12);

const checkRun = (
  id: number,
  name: string,
  status: string,
  conclusion: string | null,
  required = false,
) => ({
  __typename: "CheckRun",
  databaseId: id,
  name,
  status,
  conclusion,
  startedAt: "2026-12-08T20:44:30Z",
  completedAt: status === "COMPLETED" ? "2026-12-08T20:48:09Z" : null,
  detailsUrl: `https://github.com/acme/widgets/actions/runs/48157200789/job/${id}`,
  isRequired: required,
  checkSuite: {
    workflowRun: { databaseId: 48157200789, workflow: { name: "Unit and Integration Tests" } },
  },
});

const statusContext = (context: string, state: string) => ({
  __typename: "StatusContext",
  context,
  state,
  targetUrl: "https://ci.example.com/build/7",
  description: "Build finished",
  createdAt: "2026-12-08T20:40:00Z",
  isRequired: false,
});

const pullRequestNode = (contexts: unknown[], hasNextPage = false) => ({
  id: "PR_kwDODKw3uc8AAAABVP0CRQ",
  number: 42,
  title: "Add repo hill-climb skill",
  url: "https://github.com/acme/widgets/pull/42",
  state: "OPEN",
  isDraft: false,
  mergeable: "MERGEABLE",
  mergeStateStatus: "BLOCKED",
  reviewDecision: "REVIEW_REQUIRED",
  additions: 369,
  deletions: 0,
  changedFiles: 2,
  updatedAt: "2026-12-08T21:00:00Z",
  headRefName: "feature/hill-climb",
  baseRefName: "trunk",
  headRefOid: HEAD,
  author: {
    __typename: "User",
    login: "octocat",
    avatarUrl: "https://avatars.githubusercontent.com/u/1?v=4",
  },
  autoMergeRequest: { mergeMethod: "SQUASH" },
  mergeQueueEntry: null,
  commits: {
    nodes: [
      {
        commit: {
          statusCheckRollup: {
            contexts: {
              pageInfo: { hasNextPage, endCursor: hasNextPage ? "Ng" : null },
              nodes: contexts,
            },
          },
        },
      },
    ],
  },
});

const coreResponse = {
  viewer: { login: "reviewer-one" },
  repository: {
    mergeCommitAllowed: false,
    squashMergeAllowed: true,
    rebaseMergeAllowed: true,
    autoMergeAllowed: true,
    viewerPermission: "WRITE",
    pullRequest: {
      ...pullRequestNode([
        checkRun(147799699787, "build (ubuntu-latest)", "COMPLETED", "SUCCESS", true),
        checkRun(147799700067, "build (windows-latest)", "COMPLETED", "FAILURE", true),
        checkRun(147799700100, "lint", "IN_PROGRESS", null),
        statusContext("ci/legacy", "SUCCESS"),
      ]),
      body: "Adds the skill.\n\nCloses #12",
      createdAt: "2026-12-08T20:40:00Z",
      mergedAt: null,
      closedAt: null,
      mergedBy: null,
      baseRefOid: "a".repeat(40),
      isCrossRepository: false,
      viewerCanUpdate: true,
      viewerDidAuthor: false,
      viewerCanUpdateBranch: true,
      baseRef: { compare: { behindBy: 1 } },
      reviewRequests: {
        nodes: [
          {
            requestedReviewer: {
              __typename: "User",
              login: "tidy-dev",
              avatarUrl: "https://avatars.githubusercontent.com/u/2",
            },
          },
          {
            requestedReviewer: {
              __typename: "Team",
              combinedSlug: "acme/core",
              teamAvatarUrl: null,
            },
          },
        ],
      },
      latestReviews: {
        nodes: [
          {
            state: "COMMENTED",
            author: {
              __typename: "Bot",
              login: "copilot-pull-request-reviewer",
              avatarUrl: "https://avatars.githubusercontent.com/in/946600?v=4",
            },
          },
          {
            state: "APPROVED",
            author: {
              __typename: "User",
              login: "babakks",
              avatarUrl: "https://avatars.githubusercontent.com/u/3",
            },
          },
          {
            state: "CHANGES_REQUESTED",
            author: {
              __typename: "User",
              login: "tidy-dev",
              avatarUrl: "https://avatars.githubusercontent.com/u/2",
            },
          },
        ],
      },
      labels: { nodes: [{ name: "enhancement", color: "a2eeef" }] },
      mergeQueueRemovals: {
        nodes: [{ id: "RFMQE_1", createdAt: "2026-12-08T20:50:00Z", reason: "Checks failed" }],
      },
    },
  },
};

describe("check mapping", () => {
  it.each([
    ["QUEUED", null, "pending"],
    ["WAITING", null, "pending"],
    ["IN_PROGRESS", null, "running"],
    ["COMPLETED", "SUCCESS", "success"],
    ["COMPLETED", "TIMED_OUT", "failure"],
    ["COMPLETED", "STARTUP_FAILURE", "failure"],
    ["COMPLETED", "CANCELLED", "cancelled"],
    ["COMPLETED", "ACTION_REQUIRED", "action-required"],
    ["COMPLETED", "SKIPPED", "skipped"],
    ["COMPLETED", "STALE", "skipped"],
    ["COMPLETED", "NEUTRAL", "neutral"],
    ["completed", "failure", "failure"],
    ["in_progress", null, "running"],
  ])("maps %s / %s to %s", (status, conclusion, expected) => {
    expect(checkRunStatus(status, conclusion)).toBe(expected);
  });

  it("keeps Actions job and run ids, the workflow name and the required flag", () => {
    const [run, status] = checksFromContexts([
      checkRun(147799699787, "build (ubuntu-latest)", "COMPLETED", "SUCCESS", true),
      statusContext("ci/legacy", "ERROR"),
    ]);
    expect(run).toEqual({
      id: "check:147799699787",
      name: "build (ubuntu-latest)",
      workflow: "Unit and Integration Tests",
      required: true,
      status: "success",
      url: "https://github.com/acme/widgets/actions/runs/48157200789/job/147799699787",
      jobId: 147799699787,
      runId: 48157200789,
      startedAt: "2026-12-08T20:44:30Z",
      completedAt: "2026-12-08T20:48:09Z",
    });
    expect(status).toMatchObject({ id: "status:ci/legacy", status: "failure", required: false });
  });

  it("drops duplicate contexts across pages and nodes without a name", () => {
    const run = checkRun(1, "a", "COMPLETED", "SUCCESS");
    expect(checksFromContexts([run, run, { __typename: "CheckRun", databaseId: 2 }])).toHaveLength(
      1,
    );
  });

  it("summarizes: failures first, then running or awaiting approval, then passing", () => {
    const check = (
      status: PullRequestCheck["status"],
      name: string = status,
      required = false,
    ): PullRequestCheck => ({
      id: `check:${name}`,
      name,
      required,
      status,
    });
    expect(summarizeChecks([])).toMatchObject({ state: "none", total: 0 });
    expect(summarizeChecks([check("success"), check("skipped"), check("neutral")])).toMatchObject({
      state: "passing",
      passed: 3,
    });
    expect(summarizeChecks([check("success"), check("action-required")])).toMatchObject({
      state: "pending",
      awaitingApproval: 1,
    });
    const failing = summarizeChecks([
      check("running"),
      check("failure", "web-tests", true),
      check("cancelled", "lint"),
      check("success", "build", true),
    ]);
    expect(failing).toEqual({
      state: "failing",
      total: 4,
      running: 1,
      passed: 1,
      failed: 2,
      awaitingApproval: 0,
      requiredTotal: 2,
      failing: ["web-tests", "lint"],
    });
    const many = summarizeChecks(
      Array.from({ length: 14 }, (_, i) => check("failure", `job-${i}`)),
    );
    expect(many.failing).toHaveLength(10);
    expect(many.failed).toBe(14);
  });
});

describe("snapshot and detail", () => {
  it("parses a core read into a detail that passes the wire schema", () => {
    const pr = coreResponse.repository.pullRequest;
    const checks = checksFromContexts(contextsConnection(pr).nodes);
    const detail = parseDetail(ref, coreResponse, checks, OBSERVED, GITHUB_CAPABILITIES);
    expect(PullRequestDetailSchema.parse(detail)).toEqual(detail);
    expect(detail).toMatchObject({
      url: "https://github.com/acme/widgets/pull/42",
      state: "open",
      reviewDecision: "review-required",
      mergeability: "mergeable",
      mergeState: "blocked",
      autoMerge: { method: "squash" },
      headSha: HEAD,
      behindBy: 1,
      mergeMethods: ["squash", "rebase"],
      autoMergeAllowed: true,
      viewer: {
        login: "reviewer-one",
        canMerge: true,
        canUpdate: true,
        didAuthor: false,
        canUpdateBranch: true,
      },
      labels: [{ name: "enhancement", color: "a2eeef" }],
      mergeQueueRemoval: { id: "RFMQE_1", at: "2026-12-08T20:50:00Z", reason: "Checks failed" },
      checks: { state: "failing", total: 4, running: 1, passed: 2, failed: 1, requiredTotal: 2 },
      observedAt: OBSERVED,
    });
    expect(detail.author).toEqual({
      login: "octocat",
      avatarUrl: "https://avatars.githubusercontent.com/u/1?v=4",
    });
    expect(detail.inMergeQueue).toBeUndefined();
    expect(detail.mergedAt).toBeUndefined();
  });

  it("shows a re-requested reviewer as requested and keeps bots and teams apart", () => {
    const detail = parseDetail(ref, coreResponse, [], OBSERVED, GITHUB_CAPABILITIES);
    expect(detail.reviewers).toEqual([
      {
        login: "copilot-pull-request-reviewer",
        kind: "bot",
        state: "commented",
        avatarUrl: "https://avatars.githubusercontent.com/in/946600?v=4",
      },
      {
        login: "babakks",
        kind: "user",
        state: "approved",
        avatarUrl: "https://avatars.githubusercontent.com/u/3",
      },
      {
        login: "tidy-dev",
        kind: "user",
        state: "requested",
        avatarUrl: "https://avatars.githubusercontent.com/u/2",
      },
      { login: "acme/core", kind: "team", state: "requested" },
    ]);
  });

  it("gives a read-only viewer no merge right and clips an oversized title", () => {
    const data = structuredClone(coreResponse) as typeof coreResponse;
    data.repository.viewerPermission = "READ";
    data.repository.pullRequest.title = "x".repeat(1_500);
    const detail = parseDetail(ref, data, [], OBSERVED, GITHUB_CAPABILITIES);
    expect(detail.viewer.canMerge).toBe(false);
    expect(detail.title).toHaveLength(1_000);
    expect(PullRequestDetailSchema.safeParse(detail).success).toBe(true);
  });

  it("parses a merged pull request snapshot and reports a missing one as NOT_FOUND", () => {
    const node = {
      ...pullRequestNode([]),
      state: "MERGED",
      mergeQueueEntry: { id: "MQE_1" },
      autoMergeRequest: null,
    };
    const snapshot = parseSnapshot(ref, node, [], OBSERVED);
    expect(PullRequestSnapshotSchema.parse(snapshot)).toEqual(snapshot);
    expect(snapshot).toMatchObject({
      state: "merged",
      inMergeQueue: true,
      checks: { state: "none" },
    });
    expect(snapshot.autoMerge).toBeUndefined();
    expect(() => parseSnapshot(ref, null, [], OBSERVED)).toThrow(/^PULL_REQUEST_NOT_FOUND:/);
  });

  it("reads the contexts page info for more pages", () => {
    expect(contextsConnection(pullRequestNode([], true))).toEqual({
      nodes: [],
      hasNextPage: true,
      endCursor: "Ng",
    });
    expect(contextsConnection({})).toEqual({ nodes: [], hasNextPage: false });
  });
});

describe("fingerprint", () => {
  const node = {
    state: "OPEN",
    isDraft: false,
    mergeable: "MERGEABLE",
    mergeStateStatus: "BLOCKED",
    reviewDecision: null,
    headRefOid: HEAD,
    isInMergeQueue: false,
    autoMergeRequest: null,
    comments: { totalCount: 3, nodes: [{ updatedAt: "2026-12-08T21:00:00Z" }] },
    reviews: { totalCount: 5, nodes: [{ updatedAt: "2026-12-08T21:05:00Z" }] },
    reviewThreads: { totalCount: 3 },
    mergeQueueRemovals: { filteredCount: 0 },
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup: {
              contexts: {
                checkRunCountsByState: [
                  { state: "SUCCESS", count: 5 },
                  { state: "IN_PROGRESS", count: 1 },
                ],
                statusContextCountsByState: [],
              },
            },
          },
        },
      ],
    },
  };

  it("changes status for check counts and remarks for comments, not the other way", () => {
    const before = parseFingerprint(ref, node);
    expect(before).toMatchObject({ state: "open", headSha: HEAD });
    const finished = structuredClone(node);
    finished.commits.nodes[0]!.commit.statusCheckRollup.contexts.checkRunCountsByState = [
      { state: "SUCCESS", count: 6 },
    ];
    const afterChecks = parseFingerprint(ref, finished);
    expect(afterChecks.status).not.toBe(before.status);
    expect(afterChecks.remarks).toBe(before.remarks);
    const commented = structuredClone(node);
    commented.comments.totalCount = 4;
    const afterComment = parseFingerprint(ref, commented);
    expect(afterComment.status).toBe(before.status);
    expect(afterComment.remarks).not.toBe(before.remarks);
  });

  it("orders the counts so GitHub's order does not matter", () => {
    const swapped = structuredClone(node);
    swapped.commits.nodes[0]!.commit.statusCheckRollup.contexts.checkRunCountsByState.reverse();
    expect(parseFingerprint(ref, swapped).status).toBe(parseFingerprint(ref, node).status);
  });

  it("reports a missing pull request", () => {
    expect(() => parseFingerprint(ref, null)).toThrow(/^PULL_REQUEST_NOT_FOUND:/);
  });
});

describe("activity", () => {
  const author = {
    __typename: "User",
    login: "babakks",
    avatarUrl: "https://avatars.githubusercontent.com/u/3",
  };
  const pages = {
    commits: {
      totalCount: 1,
      nodes: [
        {
          commit: {
            oid: HEAD,
            messageHeadline: "Add skill",
            committedDate: "2026-12-08T20:40:00Z",
            authors: {
              nodes: [
                { name: "Octo Cat", user: { login: "octocat" } },
                { name: "Pair", user: null },
              ],
            },
          },
        },
      ],
    },
    comments: [
      {
        id: "IC_1",
        body: "Looks good",
        createdAt: "2026-12-08T20:50:00Z",
        lastEditedAt: null,
        url: "https://github.com/acme/widgets/pull/42#issuecomment-1",
        viewerCanUpdate: false,
        author: null,
        reactionGroups: [
          { content: "THUMBS_UP", viewerHasReacted: true, reactors: { totalCount: 2 } },
          { content: "HEART", viewerHasReacted: false, reactors: { totalCount: 0 } },
        ],
      },
    ],
    reviews: [
      {
        id: "PRR_1",
        body: "",
        state: "APPROVED",
        submittedAt: "2026-12-08T20:55:00Z",
        createdAt: "2026-12-08T20:54:00Z",
        lastEditedAt: null,
        url: "https://github.com/acme/widgets/pull/42#pullrequestreview-1",
        viewerCanUpdate: false,
        author,
        reactionGroups: [],
      },
      {
        id: "PRR_2",
        body: "",
        state: "COMMENTED",
        submittedAt: "2026-12-08T20:45:00Z",
        createdAt: "2026-12-08T20:45:00Z",
        lastEditedAt: null,
        url: "https://github.com/acme/widgets/pull/42#pullrequestreview-2",
        viewerCanUpdate: false,
        author,
        reactionGroups: [],
      },
      {
        id: "PRR_3",
        body: "draft",
        state: "PENDING",
        submittedAt: null,
        createdAt: "2026-12-08T20:46:00Z",
        lastEditedAt: null,
        url: "https://github.com/acme/widgets/pull/42#pullrequestreview-3",
        viewerCanUpdate: true,
        author,
        reactionGroups: [],
      },
    ],
    threads: [
      {
        id: "PRRT_kwDODKw3uc7Bawl9",
        path: "AGENTS.md",
        line: 105,
        diffSide: "RIGHT",
        isResolved: false,
        isOutdated: false,
        viewerCanResolve: true,
        viewerCanUnresolve: false,
        comments: {
          totalCount: 2,
          pageInfo: { hasPreviousPage: true, startCursor: "Y3Vyc29yOnYy" },
          nodes: [
            {
              id: "PRRC_1",
              body: "Typo here",
              createdAt: "2026-12-08T20:47:00Z",
              lastEditedAt: "2026-12-08T20:48:00Z",
              url: "https://github.com/acme/widgets/pull/42#discussion_r1",
              path: "AGENTS.md",
              line: 105,
              viewerCanUpdate: false,
              author,
              reactionGroups: [],
            },
          ],
        },
      },
      {
        id: "PRRT_2",
        path: "old.ts",
        line: null,
        diffSide: "LEFT",
        isResolved: true,
        isOutdated: true,
        viewerCanResolve: false,
        viewerCanUnresolve: true,
        comments: {
          totalCount: 0,
          pageInfo: { hasPreviousPage: false, startCursor: null },
          nodes: [],
        },
      },
    ],
    commentTotal: 1,
    reviewTotal: 3,
    truncated: false,
  };

  it("merges comments and verdict reviews in time order and keeps threads with their cursor", () => {
    const activity = parseActivity(pages);
    expect(PullRequestActivitySchema.parse(activity)).toEqual(activity);
    expect(activity.comments.map((comment) => comment.id)).toEqual(["IC_1", "PRR_1"]);
    expect(activity.comments[0]).toMatchObject({
      kind: "issue-comment",
      author: { login: "ghost" },
      reactions: [{ content: "THUMBS_UP", count: 2, viewerReacted: true }],
    });
    expect(activity.comments[1]).toMatchObject({
      kind: "review",
      reviewState: "approved",
      createdAt: "2026-12-08T20:55:00Z",
    });
    expect(activity.reviewThreads[0]).toMatchObject({
      side: "new",
      line: 105,
      nextCursor: "Y3Vyc29yOnYy",
      canResolve: true,
      comments: [
        { kind: "review-comment", path: "AGENTS.md", line: 105, editedAt: "2026-12-08T20:48:00Z" },
      ],
    });
    expect(activity.reviewThreads[1]).toMatchObject({
      side: "old",
      line: null,
      isOutdated: true,
      canResolve: true,
    });
    expect(activity.commits).toEqual([
      {
        oid: HEAD,
        headline: "Add skill",
        committedAt: "2026-12-08T20:40:00Z",
        authors: ["octocat", "Pair"],
      },
    ]);
    expect(activity.commentCount).toBe(1 + 1 + 2);
    expect(activity.truncated).toBe(false);
  });
});

describe("files viewed", () => {
  it("maps DISMISSED to changed", () => {
    const viewed = parseFilesViewed(
      HEAD,
      [
        { path: "a.ts", viewerViewedState: "VIEWED" },
        { path: "b.ts", viewerViewedState: "DISMISSED" },
        { path: "c.ts", viewerViewedState: "UNVIEWED" },
      ],
      true,
    );
    expect(viewed).toEqual({
      headSha: HEAD,
      truncated: true,
      files: [
        { path: "a.ts", state: "viewed" },
        { path: "b.ts", state: "changed" },
        { path: "c.ts", state: "unviewed" },
      ],
    });
  });
});

describe("REST files and patches", () => {
  const files = [
    {
      filename: ".github/skills/repo-hillclimb/SKILL.md",
      status: "added",
      additions: 2,
      deletions: 0,
      patch: "@@ -0,0 +1,2 @@\n+---\n+name: x",
    },
    {
      filename: "src/new.ts",
      previous_filename: "src/old.ts",
      status: "renamed",
      additions: 1,
      deletions: 1,
      patch: "@@ -1 +1 @@\n-a\n+b\n",
    },
    { filename: "logo.png", status: "modified", additions: 0, deletions: 0 },
    {
      filename: "gone.txt",
      status: "removed",
      additions: 0,
      deletions: 1,
      patch: "@@ -1 +0,0 @@\n-bye",
    },
  ];

  it("lists files and marks withheld patches", () => {
    expect(parseRestFiles(files)).toEqual([
      {
        path: ".github/skills/repo-hillclimb/SKILL.md",
        status: "added",
        additions: 2,
        deletions: 0,
      },
      { path: "src/new.ts", oldPath: "src/old.ts", status: "renamed", additions: 1, deletions: 1 },
      { path: "logo.png", status: "modified", additions: 0, deletions: 0, withheld: true },
      { path: "gone.txt", status: "removed", additions: 0, deletions: 1 },
    ]);
  });

  it("rebuilds a git patch with add, rename and delete headers", () => {
    expect(patchFromFiles(files)).toBe(
      [
        "diff --git a/.github/skills/repo-hillclimb/SKILL.md b/.github/skills/repo-hillclimb/SKILL.md",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/.github/skills/repo-hillclimb/SKILL.md",
        "@@ -0,0 +1,2 @@",
        "+---",
        "+name: x",
        "diff --git a/src/old.ts b/src/new.ts",
        "rename from src/old.ts",
        "rename to src/new.ts",
        "--- a/src/old.ts",
        "+++ b/src/new.ts",
        "@@ -1 +1 @@",
        "-a",
        "+b",
        "diff --git a/gone.txt b/gone.txt",
        "deleted file mode 100644",
        "--- a/gone.txt",
        "+++ /dev/null",
        "@@ -1 +0,0 @@",
        "-bye",
        "",
      ].join("\n"),
    );
  });

  it("cuts an oversized patch at a file boundary", () => {
    const one = `diff --git a/a b/a\n${"+x\n".repeat(20)}`;
    const patch = one + one.replaceAll("a/a b/a", "a/b b/b");
    expect(capPatch(patch, 10_000)).toEqual({ patch, truncated: false });
    expect(capPatch(patch, one.length + 10)).toEqual({ patch: one, truncated: true });
  });
});

describe("REST checks", () => {
  it("parses check runs with Actions ids and marks required names", () => {
    const checks = parseRestCheckRuns(
      [
        {
          id: 147799700067,
          name: "build (windows-latest)",
          status: "completed",
          conclusion: "success",
          html_url: "https://github.com/acme/widgets/actions/runs/48157200789/job/147799700067",
          details_url: "https://github.com/acme/widgets/actions/runs/48157200789/job/147799700067",
          started_at: "2026-12-08T20:44:31Z",
          completed_at: "2026-12-08T20:52:03Z",
          app: { slug: "github-actions" },
          output: { title: null },
          check_suite: { id: 130187581572 },
        },
        {
          id: 9,
          name: "codecov/patch",
          status: "queued",
          conclusion: null,
          details_url: "https://codecov.io/x",
          app: { slug: "codecov" },
          output: { title: "Waiting" },
        },
      ],
      new Set(["build (windows-latest)"]),
    );
    expect(checks).toEqual([
      {
        id: "check:147799700067",
        name: "build (windows-latest)",
        required: true,
        status: "success",
        url: "https://github.com/acme/widgets/actions/runs/48157200789/job/147799700067",
        jobId: 147799700067,
        runId: 48157200789,
        startedAt: "2026-12-08T20:44:31Z",
        completedAt: "2026-12-08T20:52:03Z",
      },
      {
        id: "check:9",
        name: "codecov/patch",
        required: false,
        status: "pending",
        url: "https://codecov.io/x",
        description: "Waiting",
      },
    ]);
  });

  it("parses combined statuses", () => {
    expect(
      parseRestStatuses(
        {
          state: "failure",
          statuses: [
            {
              id: 1,
              context: "ci/legacy",
              state: "error",
              target_url: null,
              description: "Broke",
              created_at: "2026-12-08T20:40:00Z",
            },
          ],
        },
        new Set(),
      ),
    ).toEqual([
      {
        id: "status:ci/legacy",
        name: "ci/legacy",
        required: false,
        status: "failure",
        startedAt: "2026-12-08T20:40:00Z",
        description: "Broke",
      },
    ]);
  });

  it("parses job steps and annotations", () => {
    expect(
      parseJobSteps({
        id: 147799699787,
        steps: [
          {
            name: "Set up job",
            status: "completed",
            conclusion: "success",
            number: 1,
            started_at: "2026-12-08T20:44:31Z",
            completed_at: "2026-12-08T20:44:31Z",
          },
          {
            name: "Run tests",
            status: "in_progress",
            conclusion: null,
            number: 2,
            started_at: "2026-12-08T20:44:33Z",
            completed_at: null,
          },
        ],
      }),
    ).toEqual([
      {
        name: "Set up job",
        status: "success",
        startedAt: "2026-12-08T20:44:31Z",
        completedAt: "2026-12-08T20:44:31Z",
      },
      { name: "Run tests", status: "running", startedAt: "2026-12-08T20:44:33Z" },
    ]);
    expect(
      parseAnnotations([
        {
          path: "src/a.ts",
          start_line: 0,
          end_line: 0,
          annotation_level: "failure",
          title: "TS2345",
          message: "Bad type",
        },
        { path: "", start_line: 3, annotation_level: "warning", message: "no path" },
      ]),
    ).toEqual([
      { path: "src/a.ts", line: 1, level: "failure", title: "TS2345", message: "Bad type" },
    ]);
  });
});

describe("log tails", () => {
  const log = [
    "2026-12-08T20:44:31Z one",
    "2026-12-08T20:44:32Z two",
    "2026-12-08T20:44:33Z three",
    "",
  ].join("\n");

  it("keeps the last lines and says so", () => {
    expect(tailLog(log, 2, false)).toEqual({
      log: "2026-12-08T20:44:32Z two\n2026-12-08T20:44:33Z three\n",
      truncated: true,
    });
    expect(tailLog(log, 5, false)).toEqual({ log, truncated: false });
  });

  it("drops the partial first line of a tail read and cuts at line boundaries", () => {
    expect(tailLog(`tial line\n${log}`, undefined, true)).toEqual({ log, truncated: true });
    expect(tailLog(log, undefined, false, 30)).toEqual({
      log: "2026-12-08T20:44:33Z three\n",
      truncated: true,
    });
  });
});

describe("repository names", () => {
  it("accepts owner/name and refuses path tricks", () => {
    expect(repoParts("cli/cli")).toEqual({ owner: "cli", name: "cli" });
    for (const bad of ["cli", "cli/cli/extra", "../x", "a/..", "a b/c", "a/c?x=1"])
      expect(() => repoParts(bad)).toThrow(/^PULL_REQUEST_FAILED:/);
  });
});
