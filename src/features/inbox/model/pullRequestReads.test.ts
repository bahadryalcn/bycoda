import { expect, it } from "vitest";
import type {
  PullRequestActivity,
  PullRequestDetail,
  PullRequestDiff,
} from "../../pull-requests/public/panel";
import type { PullRequestSnapshot } from "../../pull-requests/public/snapshot";
import {
  detailsFromPullRequest,
  diffFromPullRequest,
  githubPullRequestRef,
  snapshotIsCurrent,
  threadFromActivity,
  workItemFromSnapshot,
} from "./pullRequestReads";

const HEAD = "a".repeat(40);
const snapshot: PullRequestSnapshot = {
  ref: { host: "github.com", repo: "acme/app", number: 7 },
  url: "https://github.com/acme/app/pull/7",
  title: "Keep drafts",
  state: "merged",
  isDraft: false,
  author: { login: "ada", avatarUrl: "https://avatars.githubusercontent.com/ada" },
  headBranch: "fix/drafts",
  baseBranch: "main",
  headSha: HEAD,
  updatedAt: "2026-12-01T10:00:00Z",
  additions: 3,
  deletions: 1,
  changedFiles: 2,
  reviewDecision: "changes-requested",
  mergeability: "mergeable",
  mergeState: "clean",
  checks: {
    state: "passing",
    total: 1,
    running: 0,
    passed: 1,
    failed: 0,
    awaitingApproval: 0,
    requiredTotal: 0,
    failing: [],
  },
  observedAt: 1,
};
const detail = {
  ...snapshot,
  body: "Body",
  createdAt: "2026-11-30T10:00:00Z",
  labels: [],
  reviewers: [],
  checkRuns: [],
  mergeMethods: ["squash"],
  autoMergeAllowed: false,
  viewer: {
    login: "ada",
    canMerge: true,
    canUpdate: true,
    didAuthor: true,
    canUpdateBranch: false,
  },
} as unknown as PullRequestDetail;
const author = { login: "grace" };
const comment = (id: string, createdAt: string, extra: object = {}) => ({
  id,
  kind: "issue-comment" as const,
  author,
  body: `body ${id}`,
  createdAt,
  url: `https://github.com/acme/app/pull/7#${id}`,
  canEdit: false,
  ...extra,
});

it("accepts only owner/name repositories and positive numbers", () => {
  expect(githubPullRequestRef(" acme/app ", 7)).toEqual({
    host: "github.com",
    repo: "acme/app",
    number: 7,
  });
  expect(githubPullRequestRef("acme", 7)).toBeUndefined();
  expect(githubPullRequestRef("acme/app/extra", 7)).toBeUndefined();
  expect(githubPullRequestRef("acme/app", 0)).toBeUndefined();
});

it("restates the detail in GitHub's spelling", () => {
  expect(detailsFromPullRequest(detail)).toEqual({
    headRefOid: HEAD,
    body: "Body",
    author: "ada",
    authorAvatarUrl: "https://avatars.githubusercontent.com/ada",
    baseRefName: "main",
    headRefName: "fix/drafts",
    reviewDecision: "CHANGES_REQUESTED",
  });
});

it("orders comments, reviews and threads and hides reviews with nothing to read", () => {
  const activity: PullRequestActivity = {
    comments: [
      comment("c2", "2026-12-01T12:00:00Z"),
      comment("r1", "2026-12-01T09:00:00Z", { kind: "review", reviewState: "approved" }),
      comment("r2", "2026-12-01T09:30:00Z", {
        kind: "review",
        reviewState: "commented",
        body: " ",
      }),
      comment("r3", "2026-12-01T09:40:00Z", { kind: "review", reviewState: "pending" }),
    ],
    reviewThreads: [
      {
        id: "thread-1",
        path: "src/app.ts",
        line: 4,
        side: "new",
        isResolved: true,
        isOutdated: false,
        canResolve: true,
        comments: [
          comment("t1", "2026-12-01T10:00:00Z", { kind: "review-comment" }),
          comment("t2", "2026-12-01T11:00:00Z", { kind: "review-comment" }),
        ],
      },
    ],
    commits: [
      { oid: HEAD, headline: "Keep drafts", committedAt: "2026-12-01T08:00:00Z", authors: ["ada"] },
    ],
    commentCount: 5,
    truncated: true,
  };
  const thread = threadFromActivity(activity, "acme/app", detail);
  expect(thread.comments.map((entry) => entry.id)).toEqual(["r1", "t1", "c2"]);
  expect(thread.comments[0]).toMatchObject({ kind: "review", state: "APPROVED", threadId: "" });
  expect(thread.comments[1]).toMatchObject({
    kind: "review_comment",
    path: "src/app.ts",
    line: 4,
    resolved: true,
    threadId: "thread-1",
    replies: [{ id: "t2", threadId: "thread-1", kind: "review_comment" }],
  });
  expect(thread.comments[2]).toMatchObject({ kind: "comment", state: "", line: null });
  expect(thread.commits).toEqual([
    {
      oid: HEAD,
      messageHeadline: "Keep drafts",
      author: "ada",
      committedDate: "2026-12-01T08:00:00Z",
      url: `https://github.com/acme/app/commit/${HEAD}`,
    },
  ]);
  expect(thread).toMatchObject({
    truncated: true,
    reviewDecision: "CHANGES_REQUESTED",
    baseRefName: "main",
    headRefName: "fix/drafts",
  });
  expect(threadFromActivity(activity, "acme/app", undefined)).toMatchObject({
    reviewDecision: "",
    baseRefName: "",
    headRefName: "",
  });
});

it("totals the diff from its files", () => {
  const diff: PullRequestDiff = {
    headSha: HEAD,
    baseSha: "b".repeat(40),
    patch: "diff --git a/x b/x",
    files: [
      { path: "x", status: "modified", additions: 2, deletions: 1 },
      { path: "y", oldPath: "w", status: "renamed", additions: 1, deletions: 4, withheld: true },
    ],
    truncated: false,
  };
  expect(diffFromPullRequest(diff)).toEqual({
    headOid: HEAD,
    additions: 3,
    deletions: 5,
    files: [
      { path: "x", additions: 2, deletions: 1 },
      { path: "y", additions: 1, deletions: 4 },
    ],
    patch: "diff --git a/x b/x",
    truncated: false,
  });
});

it("lays a snapshot over a work item and keeps what the snapshot does not know", () => {
  const base = {
    kind: "pr" as const,
    number: 7,
    title: "Old title",
    url: snapshot.url,
    state: "open",
    updatedAt: "2026-11-30T10:00:00Z",
    labels: [{ name: "bug", color: "red" }],
    assignees: [{ login: "grace" }],
    draft: true,
    repo: "Acme/App",
  };
  expect(workItemFromSnapshot(snapshot, base)).toEqual({
    ...base,
    title: "Keep drafts",
    state: "merged",
    draft: false,
    updatedAt: snapshot.updatedAt,
  });
  expect(workItemFromSnapshot(snapshot)).toMatchObject({
    repo: "acme/app",
    labels: [],
    assignees: [],
  });
  expect(snapshotIsCurrent(snapshot, base.updatedAt)).toBe(true);
  expect(snapshotIsCurrent(snapshot, "2026-12-02T00:00:00Z")).toBe(false);
  expect(snapshotIsCurrent(snapshot, "")).toBe(true);
});
