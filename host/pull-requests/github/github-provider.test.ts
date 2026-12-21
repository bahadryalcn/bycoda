import { describe, expect, it, vi } from "vitest";
import type {
  PullRequestCheck,
  PullRequestRef,
} from "../../../src/shared/model/host-contracts/pull-requests";
import { GithubHttp } from "./github-http";
import { GithubProvider } from "./github-provider";
import { GithubQuota } from "./github-quota";

const NOW = Date.UTC(2026, 11, 9, 12);
const HEAD = "b3d052e0b190981459043914c02e6a135f9876e8";
const OTHER = "c".repeat(40);
const BASE = "a".repeat(40);
const ref: PullRequestRef = { host: "github.com", repo: "acme/widgets", number: 42 };

type Sent = {
  url: string;
  method: string;
  operation?: string;
  variables?: Record<string, unknown>;
  body?: unknown;
};
type Route = (request: Sent) => unknown;

/** A fake GitHub: GraphQL answers by operation name, REST by `METHOD path`. */
function github(graphql: Record<string, Route>, rest: Record<string, Route> = {}) {
  const requests: Sent[] = [];
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body =
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : undefined;
    if (url.pathname === "/graphql") {
      const operation = /^\s*(?:query|mutation)\s+(\w+)/.exec(String(body?.query))?.[1] ?? "";
      const request = {
        url: url.pathname,
        method,
        operation,
        variables: body?.variables as Record<string, unknown>,
      };
      requests.push(request);
      const route = graphql[operation];
      if (!route) throw new Error(`unexpected GraphQL ${operation}`);
      const answer = route(request);
      return answer instanceof Response ? answer : Response.json(answer);
    }
    const key = `${method} ${url.pathname}`;
    const request = { url: `${url.pathname}${url.search}`, method, body };
    requests.push(request);
    const route = rest[key];
    if (!route) return new Response('{"message":"Not Found"}', { status: 404 });
    const answer = route(request);
    return answer instanceof Response ? answer : Response.json(answer);
  });
  const http = new GithubHttp({
    token: { get: async () => "token", invalidate: () => undefined },
    fetch: fetch as unknown as typeof globalThis.fetch,
    now: () => NOW,
    quota: new GithubQuota(() => NOW),
  });
  return { provider: new GithubProvider({ http, now: () => NOW }), requests };
}

const message = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("expected a rejection");
};

const context = (id: number, name: string, conclusion = "SUCCESS") => ({
  __typename: "CheckRun",
  databaseId: id,
  name,
  status: "COMPLETED",
  conclusion,
  isRequired: false,
  detailsUrl: `https://github.com/acme/widgets/actions/runs/7/job/${id}`,
  checkSuite: { workflowRun: { databaseId: 7, workflow: { name: "CI" } } },
});
const rollup = (nodes: unknown[], endCursor: string | null) => ({
  nodes: [
    {
      commit: {
        statusCheckRollup: {
          contexts: { pageInfo: { hasNextPage: !!endCursor, endCursor }, nodes },
        },
      },
    },
  ],
});
const prNode = (number: number, contexts = rollup([], null)) => ({
  id: `PR_${number}`,
  number,
  title: `PR ${number}`,
  url: `https://github.com/acme/widgets/pull/${number}`,
  state: "OPEN",
  isDraft: false,
  mergeable: "MERGEABLE",
  mergeStateStatus: "CLEAN",
  reviewDecision: null,
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  updatedAt: "2026-12-08T21:00:00Z",
  headRefName: "feature",
  baseRefName: "trunk",
  headRefOid: HEAD,
  author: {
    __typename: "User",
    login: "octocat",
    avatarUrl: "https://avatars.githubusercontent.com/u/1",
  },
  autoMergeRequest: null,
  mergeQueueEntry: null,
  commits: contexts,
});
const head = (sha = HEAD) => ({
  data: {
    repository: {
      viewerDefaultMergeMethod: "SQUASH",
      pullRequest: { id: "PR_42", headRefOid: sha, state: "OPEN" },
    },
  },
});

describe("GithubProvider reads", () => {
  it("reads snapshots in one batch, pages checks and keeps per-ref errors", async () => {
    const { provider, requests } = github({
      PullRequestSnapshots: () => ({
        data: {
          p0: { pullRequest: prNode(42, rollup([context(1, "build")], "Ng")) },
          p1: { pullRequest: null },
        },
        errors: [
          {
            type: "NOT_FOUND",
            path: ["p1", "pullRequest"],
            message: "Could not resolve to a PullRequest with the number of 43.",
          },
        ],
      }),
      PullRequestCheckContexts: (request) => {
        expect(request.variables).toMatchObject({
          owner: "acme",
          name: "widgets",
          number: 42,
          after: "Ng",
        });
        return {
          data: {
            repository: {
              pullRequest: {
                headRefOid: HEAD,
                commits: rollup([context(2, "lint", "FAILURE")], null),
              },
            },
          },
        };
      },
    });
    const results = await provider.snapshots([
      ref,
      { ...ref, number: 43 },
      { ...ref, repo: "../etc" },
    ]);
    expect(results[0]).toMatchObject({
      ref,
      checks: { state: "failing", total: 2, failed: 1, failing: ["lint"] },
    });
    expect(results[1]).toEqual({
      ref: { ...ref, number: 43 },
      error: "PULL_REQUEST_NOT_FOUND: Could not resolve to a PullRequest with the number of 43.",
    });
    expect(results[2]).toMatchObject({
      error: expect.stringMatching(/^PULL_REQUEST_FAILED: Not a GitHub repository name/),
    });
    expect(requests.map((request) => request.operation)).toEqual([
      "PullRequestSnapshots",
      "PullRequestCheckContexts",
    ]);
  });

  it("turns a failed batch into an error for each of its refs", async () => {
    const { provider } = github({
      PullRequestSnapshots: () => new Response("{}", { status: 502 }),
    });
    const results = await provider.snapshots([ref, { ...ref, number: 43 }]);
    expect(results.map((result) => ("error" in result ? result.error : "ok"))).toEqual([
      "PULL_REQUEST_FAILED: GitHub returned 502",
      "PULL_REQUEST_FAILED: GitHub returned 502",
    ]);
  });

  it("finds the open pull request of a branch, preferring the given head owner", async () => {
    const { provider } = github({
      BranchPullRequest: () => ({
        data: {
          repository: {
            pullRequests: {
              nodes: [
                { number: 50, state: "OPEN", headRepositoryOwner: { login: "fork-owner" } },
                { number: 42, state: "CLOSED", headRepositoryOwner: { login: "acme" } },
              ],
            },
          },
        },
      }),
      PullRequestSnapshots: (request) => ({
        data: { p0: { pullRequest: prNode(request.variables!.n0 as number) } },
      }),
    });
    expect(
      await provider.forBranch("acme/widgets", "feature", { headOwner: "ACME" }),
    ).toMatchObject({ ref: { number: 42 } });
    expect(await provider.forBranch("acme/widgets", "feature")).toMatchObject({
      ref: { number: 50 },
    });
  });

  it("reads a check-free branch pull request in one GraphQL request without a snapshot follow-up", async () => {
    const { provider, requests } = github({
      BranchPullRequest: () => ({
        data: {
          repository: {
            pullRequests: {
              nodes: [
                {
                  ...prNode(50),
                  headRepositoryOwner: { login: "acme" },
                  commits: {
                    nodes: [
                      {
                        commit: {
                          statusCheckRollup: {
                            contexts: {
                              pageInfo: { hasNextPage: false, endCursor: null },
                              nodes: [],
                            },
                          },
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
        },
      }),
    });
    const snapshot = await provider.forBranch("acme/widgets", "feature");
    expect(snapshot).toMatchObject({ ref: { number: 50 }, title: "PR 50" });
    expect(requests.map((request) => request.operation)).toEqual(["BranchPullRequest"]);
  });

  it("rebuilds the diff from file patches when GitHub refuses the whole diff", async () => {
    const { provider, requests } = github(
      {},
      {
        "GET /repos/acme/widgets/pulls/42": () => ({ head: { sha: HEAD }, base: { sha: BASE } }),
        "GET /repos/acme/widgets/pulls/42/files": () => [
          {
            filename: "a.ts",
            status: "modified",
            additions: 1,
            deletions: 1,
            patch: "@@ -1 +1 @@\n-a\n+b",
          },
        ],
        [`GET /repos/acme/widgets/compare/${BASE}...${HEAD}`]: () =>
          new Response(
            '{"message":"Sorry, the diff exceeded the maximum number of lines (20000)"}',
            { status: 406 },
          ),
      },
    );
    const diff = await provider.diff(ref);
    expect(diff).toEqual({
      headSha: HEAD,
      baseSha: BASE,
      files: [{ path: "a.ts", status: "modified", additions: 1, deletions: 1 }],
      patch: "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b\n",
      truncated: false,
    });
    expect(requests.map((request) => request.url)).toContain(
      "/repos/acme/widgets/pulls/42/files?per_page=100&page=1",
    );
  });

  it("starts PR metadata and files requests concurrently in diff, and commit files/patch concurrently", async () => {
    const started: string[] = [];
    let releasePull!: () => void;
    let releaseFiles!: () => void;
    let releaseCommitJson!: () => void;
    let releaseCommitDiff!: () => void;
    const pullGate = new Promise<void>((resolve) => {
      releasePull = resolve;
    });
    const filesGate = new Promise<void>((resolve) => {
      releaseFiles = resolve;
    });
    const commitJsonGate = new Promise<void>((resolve) => {
      releaseCommitJson = resolve;
    });
    const commitDiffGate = new Promise<void>((resolve) => {
      releaseCommitDiff = resolve;
    });
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      const accept = new Headers(init?.headers).get("accept") ?? "";
      started.push(`${url.pathname}:${accept.includes("diff") ? "diff" : "json"}`);
      if (url.pathname === "/repos/acme/widgets/pulls/42") {
        await pullGate;
        return Response.json({ head: { sha: HEAD }, base: { sha: BASE } });
      }
      if (url.pathname === "/repos/acme/widgets/pulls/42/files") {
        await filesGate;
        return Response.json([]);
      }
      if (url.pathname === `/repos/acme/widgets/compare/${BASE}...${HEAD}`) {
        return new Response("diff --git a/a.ts b/a.ts\n", { status: 200 });
      }
      if (url.pathname === `/repos/acme/widgets/commits/${HEAD}`) {
        if (accept.includes("diff")) {
          await commitDiffGate;
          return new Response("diff --git a/c.ts b/c.ts\n", { status: 200 });
        }
        await commitJsonGate;
        return Response.json({ parents: [{ sha: BASE }], files: [] });
      }
      return new Response("{}", { status: 404 });
    });
    const http = new GithubHttp({
      token: { get: async () => "token", invalidate: () => undefined },
      fetch: fetch as unknown as typeof globalThis.fetch,
      now: () => NOW,
      quota: new GithubQuota(() => NOW),
    });
    const provider = new GithubProvider({ http, now: () => NOW });

    const prDiffPromise = provider.diff(ref);
    await vi.waitFor(() => expect(started).toHaveLength(2));
    expect(started).toEqual([
      "/repos/acme/widgets/pulls/42:json",
      "/repos/acme/widgets/pulls/42/files:json",
    ]);
    releasePull();
    releaseFiles();
    const prDiff = await prDiffPromise;
    expect(prDiff).toMatchObject({
      headSha: HEAD,
      baseSha: BASE,
      patch: "diff --git a/a.ts b/a.ts\n",
    });

    started.length = 0;
    const commitDiffPromise = provider.diff(ref, { commit: HEAD });
    await vi.waitFor(() => expect(started).toHaveLength(2));
    expect(started).toEqual([
      `/repos/acme/widgets/commits/${HEAD}:json`,
      `/repos/acme/widgets/commits/${HEAD}:diff`,
    ]);
    releaseCommitJson();
    releaseCommitDiff();
    const commitDiff = await commitDiffPromise;
    expect(commitDiff).toMatchObject({
      headSha: HEAD,
      baseSha: BASE,
      commit: HEAD,
      patch: "diff --git a/c.ts b/c.ts\n",
    });
  });

  it("reads the newest threads and each thread's newest comments, oldest first", async () => {
    const reply = (id: string, minute: number) => ({
      id,
      body: id,
      createdAt: `2026-12-09T10:${String(minute).padStart(2, "0")}:00Z`,
      url: `https://github.com/acme/widgets/pull/42#${id}`,
      path: "a.ts",
      line: 1,
      viewerCanUpdate: false,
      author: { login: "alice" },
      reactionGroups: [],
    });
    const thread = (id: string, replies: string[], earlier: boolean) => ({
      id,
      path: "a.ts",
      line: 1,
      diffSide: "RIGHT",
      isResolved: false,
      isOutdated: false,
      viewerCanResolve: true,
      viewerCanUnresolve: false,
      comments: {
        totalCount: replies.length + (earlier ? 60 : 0),
        pageInfo: { hasPreviousPage: earlier, startCursor: earlier ? `${id}-start` : null },
        nodes: replies.map((name, index) => reply(name, index)),
      },
    });
    const empty = { totalCount: 0, pageInfo: { hasPreviousPage: false }, nodes: [] };
    const { provider, requests } = github({
      PullRequestActivity: (request) => {
        const first = request.variables?.threadsBefore === null;
        return {
          data: {
            viewer: { login: "me" },
            repository: {
              pullRequest: {
                commits: { totalCount: 0, nodes: [] },
                comments: empty,
                reviews: empty,
                reviewThreads: first
                  ? {
                      totalCount: 2,
                      pageInfo: { hasPreviousPage: true, startCursor: "older" },
                      nodes: [thread("T2", ["c61", "c62"], true)],
                    }
                  : {
                      totalCount: 2,
                      pageInfo: { hasPreviousPage: false, startCursor: "oldest" },
                      nodes: [thread("T1", ["c1"], false)],
                    },
              },
            },
          },
        };
      },
      PullRequestThreadComments: () => ({
        data: {
          node: {
            pullRequest: { number: 42, repository: { nameWithOwner: "acme/widgets" } },
            comments: {
              pageInfo: { hasPreviousPage: true, startCursor: "even-older" },
              nodes: [reply("c11", 11), reply("c12", 12)],
            },
          },
        },
      }),
    });
    const activity = await provider.activity(ref);
    // Threads are paged backwards, so a capped read keeps the newest; order stays oldest first.
    expect(requests.map((request) => request.variables?.threadsBefore)).toEqual([null, "older"]);
    expect(activity.reviewThreads.map((entry) => entry.id)).toEqual(["T1", "T2"]);
    // A long thread holds its newest replies, and its cursor names the earlier ones.
    expect(activity.reviewThreads[1]).toMatchObject({
      comments: [{ id: "c61" }, { id: "c62" }],
      nextCursor: "T2-start",
    });
    expect(activity.reviewThreads[0]!.nextCursor).toBeUndefined();
    const earlier = await provider.threadComments(ref, "T2", "T2-start");
    expect(requests.at(-1)?.variables).toEqual({ threadId: "T2", before: "T2-start" });
    expect(earlier).toEqual({
      comments: [expect.objectContaining({ id: "c11" }), expect.objectContaining({ id: "c12" })],
      nextCursor: "even-older",
    });
  });
});

describe("GithubProvider writes", () => {
  it("refuses a merge when the head moved, without sending the mutation", async () => {
    const { provider, requests } = github({ PullRequestHead: () => head(OTHER) });
    expect(await message(provider.action(ref, "merge", { expectedHeadSha: HEAD }))).toMatch(
      /^PULL_REQUEST_HEAD_MOVED:/,
    );
    expect(requests.map((request) => request.operation)).toEqual(["PullRequestHead"]);
  });

  it("merges on the expected head with the repository's default method", async () => {
    const { provider, requests } = github({
      PullRequestHead: () => head(),
      MergePullRequest: () => ({ data: { mergePullRequest: { clientMutationId: null } } }),
    });
    await provider.action(ref, "merge", { expectedHeadSha: HEAD });
    expect(requests[1]!.variables).toEqual({
      pullRequestId: "PR_42",
      expectedHeadOid: HEAD,
      mergeMethod: "SQUASH",
    });
  });

  it("maps GitHub's head-modified refusal to HEAD_MOVED", async () => {
    const { provider } = github({
      PullRequestHead: () => head(),
      MergePullRequest: () => ({
        data: { mergePullRequest: null },
        errors: [
          {
            type: "UNPROCESSABLE",
            message: "Head branch was modified. Review and try the merge again.",
          },
        ],
      }),
    });
    expect(
      await message(provider.action(ref, "merge", { expectedHeadSha: HEAD, method: "rebase" })),
    ).toMatch(/^PULL_REQUEST_HEAD_MOVED:/);
  });

  it("closes without a head check", async () => {
    const { provider, requests } = github({
      PullRequestHead: () => head(OTHER),
      ClosePullRequest: () => ({ data: { closePullRequest: { clientMutationId: null } } }),
    });
    await provider.action(ref, "close", { expectedHeadSha: HEAD });
    expect(requests.map((request) => request.operation)).toEqual([
      "PullRequestHead",
      "ClosePullRequest",
    ]);
  });

  it("refuses to reply in a review thread of another pull request", async () => {
    const { provider, requests } = github({
      PullRequestSubject: () => ({
        data: {
          repository: { pullRequest: { id: "PR_42" } },
          node: {
            __typename: "PullRequestReviewThread",
            id: "PRRT_9",
            threadPullRequest: { id: "PR_99" },
          },
        },
      }),
    });
    expect(await message(provider.comment(ref, "hello", "PRRT_9"))).toMatch(
      /^PULL_REQUEST_NOT_FOUND: That item is not on acme\/widgets#42/,
    );
    expect(requests).toHaveLength(1);
  });

  it("submits a review on the expected head with line sides", async () => {
    const { provider, requests } = github(
      { PullRequestHead: () => head() },
      {
        "POST /repos/acme/widgets/pulls/42/reviews": () =>
          Response.json(
            { id: 80, html_url: "https://github.com/acme/widgets/pull/42#pullrequestreview-80" },
            { status: 200 },
          ),
      },
    );
    const result = await provider.submitReview(ref, {
      expectedHeadSha: HEAD,
      verdict: "request-changes",
      body: "Please fix",
      comments: [
        { id: "d1", path: "a.ts", side: "new", line: 12, startLine: 10, body: "range" },
        { id: "d2", path: "b.ts", side: "old", line: 3, body: "removed line" },
      ],
    });
    expect(result).toEqual({
      reviewId: "80",
      url: "https://github.com/acme/widgets/pull/42#pullrequestreview-80",
    });
    expect(requests[1]!.body).toEqual({
      commit_id: HEAD,
      event: "REQUEST_CHANGES",
      body: "Please fix",
      comments: [
        {
          path: "a.ts",
          body: "range",
          line: 12,
          side: "RIGHT",
          start_line: 10,
          start_side: "RIGHT",
        },
        { path: "b.ts", body: "removed line", line: 3, side: "LEFT" },
      ],
    });
  });

  it("marks files viewed in one batched mutation and rereads them", async () => {
    const { provider, requests } = github({
      PullRequestHead: () => head(),
      SetFilesViewed: (request) => {
        expect(request.variables).toEqual({ pullRequestId: "PR_42", f0: "a.ts", f1: "b.ts" });
        return { data: { m0: { clientMutationId: null }, m1: { clientMutationId: null } } };
      },
      PullRequestFilesViewed: () => ({
        data: {
          repository: {
            pullRequest: {
              headRefOid: HEAD,
              files: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [
                  { path: "a.ts", viewerViewedState: "VIEWED" },
                  { path: "b.ts", viewerViewedState: "UNVIEWED" },
                ],
              },
            },
          },
        },
      }),
    });
    const viewed = await provider.setFilesViewed(ref, [
      { path: "a.ts", viewed: true },
      { path: "b.ts", viewed: false },
    ]);
    expect(viewed.files).toEqual([
      { path: "a.ts", state: "viewed" },
      { path: "b.ts", state: "unviewed" },
    ]);
    expect(requests.map((request) => request.operation)).toEqual([
      "PullRequestHead",
      "SetFilesViewed",
      "PullRequestFilesViewed",
    ]);
  });

  it("reruns failed jobs once per workflow run and notes checks outside Actions", async () => {
    const check = (
      name: string,
      status: PullRequestCheck["status"],
      runId?: number,
    ): PullRequestCheck => ({
      id: `check:${name.length}`,
      name,
      required: false,
      status,
      ...(runId ? { runId, jobId: name.length } : {}),
    });
    const { provider, requests } = github(
      {},
      {
        "POST /repos/acme/widgets/actions/runs/7/rerun-failed-jobs": () =>
          new Response(null, { status: 201 }),
        "POST /repos/acme/widgets/actions/runs/8/rerun-failed-jobs": () =>
          new Response('{"message":"This workflow is already running"}', { status: 409 }),
      },
    );
    const result = await provider.rerunChecks(
      ref,
      [
        check("web-tests", "failure", 7),
        check("lint", "cancelled", 7),
        check("e2e", "failure", 8),
        check("build", "success", 7),
        check("codecov", "failure"),
      ],
      true,
    );
    expect(result).toEqual({
      rerun: ["web-tests", "lint"],
      notes: [
        "codecov: not a GitHub Actions check; rerun it where it runs.",
        "e2e: GitHub returned 409: This workflow is already running",
      ],
    });
    expect(requests.filter((request) => request.method === "POST")).toHaveLength(2);
  });
});

describe("GithubProvider list and edit", () => {
  it("searches the repository's pull requests and pages with the end cursor", async () => {
    const { provider, requests } = github({
      SearchPullRequests: () => ({
        data: {
          search: {
            issueCount: 3,
            pageInfo: { hasNextPage: true, endCursor: "Y3Vyc29y" },
            nodes: [
              {
                number: 42,
                title: "Fix it",
                url: "https://github.com/acme/widgets/pull/42",
                state: "MERGED",
                isDraft: false,
                updatedAt: "2026-12-01T00:00:00Z",
                headRefName: "fix",
                baseRefName: "main",
                reviewDecision: "APPROVED",
                author: { login: "octo" },
                repository: { nameWithOwner: "acme/widgets" },
              },
              {},
            ],
          },
        },
      }),
    });
    const page = await provider.listPullRequests({
      repo: "acme/widgets",
      state: "merged",
      involvement: "mentioned",
      query: "label:bug",
      first: 2,
      after: "abc",
    });
    expect(requests[0]!.variables).toEqual({
      q: "repo:acme/widgets is:pr is:merged mentions:@me label:bug sort:updated-desc",
      first: 2,
      after: "abc",
    });
    expect(page).toEqual({
      total: 3,
      nextCursor: "Y3Vyc29y",
      items: [
        {
          ref,
          url: "https://github.com/acme/widgets/pull/42",
          title: "Fix it",
          state: "merged",
          isDraft: false,
          author: "octo",
          headBranch: "fix",
          baseBranch: "main",
          updatedAt: "2026-12-01T00:00:00Z",
          reviewDecision: "approved",
        },
      ],
    });
  });

  it("edits only the given title or body", async () => {
    const { provider, requests } = github(
      {},
      { "PATCH /repos/acme/widgets/pulls/42": () => ({ number: 42 }) },
    );
    await provider.editPullRequest(ref, { body: "" });
    expect(requests[0]).toMatchObject({ method: "PATCH", body: { body: "" } });
  });

  it("removes multiple labels concurrently, ignoring 404 and filtering out removed labels", async () => {
    const started: string[] = [];
    let releaseA!: () => void;
    let releaseB!: () => void;
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    const gateB = new Promise<void>((resolve) => {
      releaseB = resolve;
    });
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      started.push(`${method} ${url.pathname}`);
      if (method === "DELETE" && url.pathname.endsWith("/bug")) {
        await gateA;
        return Response.json([
          { name: "wip", color: "fbca04" },
          { name: "keep", color: "0e8a16" },
        ]);
      }
      if (method === "DELETE" && url.pathname.endsWith("/wip")) {
        await gateB;
        return new Response('{"message":"Not Found"}', { status: 404 });
      }
      return new Response('{"message":"Not Found"}', { status: 404 });
    });
    const http = new GithubHttp({
      token: { get: async () => "token", invalidate: () => undefined },
      fetch: fetch as unknown as typeof globalThis.fetch,
      now: () => NOW,
      quota: new GithubQuota(() => NOW),
    });
    const provider = new GithubProvider({ http, now: () => NOW });
    const removing = provider.setLabels(ref, "remove", ["bug", "wip"]);
    await vi.waitFor(() => expect(started).toHaveLength(2));
    expect(started).toEqual([
      "DELETE /repos/acme/widgets/issues/42/labels/bug",
      "DELETE /repos/acme/widgets/issues/42/labels/wip",
    ]);
    releaseA();
    releaseB();
    expect(await removing).toEqual([{ name: "keep", color: "0e8a16" }]);
  });

  it("paginates check contexts concurrently across PRs in a snapshot batch", async () => {
    const started: number[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        query: string;
        variables: Record<string, unknown>;
      };
      if (body.query.includes("query PullRequestSnapshots")) {
        return Response.json({
          data: {
            p0: { pullRequest: prNode(1, rollup([context(1, "a")], "c1")) },
            p1: { pullRequest: prNode(2, rollup([context(2, "b")], "c2")) },
          },
        });
      }
      if (body.query.includes("query PullRequestCheckContexts")) {
        const number = Number(body.variables.number);
        started.push(number);
        if (started.length === 2) release();
        await gate;
        return Response.json({
          data: {
            repository: {
              pullRequest: {
                headRefOid: HEAD,
                commits: rollup([context(number + 10, `extra-${number}`)], null),
              },
            },
          },
        });
      }
      return Response.json({ errors: [{ message: "unexpected" }] }, { status: 500 });
    });
    const http = new GithubHttp({
      token: { get: async () => "token", invalidate: () => undefined },
      fetch: fetch as unknown as typeof globalThis.fetch,
      now: () => NOW,
      quota: new GithubQuota(() => NOW),
    });
    const provider = new GithubProvider({ http, now: () => NOW });
    const results = await provider.snapshots([
      { ...ref, number: 1 },
      { ...ref, number: 2 },
    ]);
    expect(started.sort()).toEqual([1, 2]);
    expect(results.map((entry) => ("error" in entry ? entry.error : entry.checks.total))).toEqual([
      2, 2,
    ]);
  });

  it("runs snapshot batches concurrently and preserves ref order", async () => {
    const refs = Array.from({ length: 26 }, (_, i) => ({ ...ref, number: i + 1 }));
    let batchCalls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        variables: Record<string, unknown>;
      };
      batchCalls += 1;
      if (batchCalls === 2) release();
      await gate;
      const data: Record<string, unknown> = {};
      for (let i = 0; `n${i}` in body.variables; i += 1) {
        data[`p${i}`] = { pullRequest: prNode(Number(body.variables[`n${i}`])) };
      }
      return Response.json({ data });
    });
    const http = new GithubHttp({
      token: { get: async () => "token", invalidate: () => undefined },
      fetch: fetch as unknown as typeof globalThis.fetch,
      now: () => NOW,
      quota: new GithubQuota(() => NOW),
    });
    const provider = new GithubProvider({ http, now: () => NOW });
    const results = await provider.snapshots(refs);
    expect(batchCalls).toBe(2);
    expect(results.map((entry) => ("error" in entry ? -1 : entry.ref.number))).toEqual(
      refs.map((entry) => entry.number),
    );
  });
});
