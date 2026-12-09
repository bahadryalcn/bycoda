// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InboxItem } from "../model/githubTasks";
import { useInboxDetailData } from "./useInboxDetailData";

const api = vi.hoisted(() => ({ details: vi.fn(), thread: vi.fn(), diff: vi.fn() }));
vi.mock("../model/githubTasks", () => ({
  GITHUB_WORK_ITEM_FRESH_MS: 300_000,
  githubWorkItemDetails: api.details,
  githubWorkItemThread: api.thread,
  githubPrDiff: api.diff,
  peekGithubWorkItemDetails: () => null,
  peekGithubWorkItemThread: () => null,
  peekGithubPrDiff: () => null,
}));
const { hostFeatureRequest, hostSupports } = vi.hoisted(() => ({
  hostFeatureRequest: vi.fn(),
  hostSupports: vi.fn(),
}));
vi.mock("../../connections/public/hostFeatureClient", () => ({
  hostFeatureRequest,
  hostSupports,
  featureHost: vi.fn(),
}));
let root: Root;
let client: QueryClient;
let data: ReturnType<typeof useInboxDetailData>;
const base = {
  provider: "github",
  kind: "issue",
  repo: "org/repo",
  number: 1,
  projectPath: "/repo",
  title: "Issue",
  updatedAt: "v1",
} as InboxItem;
type Tab = Parameters<typeof useInboxDetailData>[2];
function Harness({ item, panel = false, tab }: { item: InboxItem; panel?: boolean; tab: Tab }) {
  data = useInboxDetailData(item, 0, tab, false, panel);
  return null;
}
const render = async (item: InboxItem, panel = false, tab: Tab = "summary") =>
  act(async () =>
    root.render(
      createElement(QueryClientProvider, { client }, createElement(Harness, { item, panel, tab })),
    ),
  );
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.details
    .mockReset()
    .mockImplementation(async () => ({ body: `details-${api.details.mock.calls.length}` }));
  api.thread.mockReset().mockImplementation(async () => ({
    comments: [{ body: `thread-${api.thread.mock.calls.length}` }],
  }));
  api.diff.mockReset().mockResolvedValue({ files: [] });
  hostSupports.mockReset().mockResolvedValue(true);
  // Complete observer notifications inside async act.
  notifyManager.setScheduler(queueMicrotask);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  notifyManager.setScheduler((callback) => setTimeout(callback, 0));
  vi.unstubAllGlobals();
});

it.each([false, true])(
  "refreshes details/thread for a changed list revision without a manual refresh (panel=%s)",
  async (panel) => {
    await render(base, panel);
    expect(data.details?.body).toBe("details-1");
    await render({ ...base, title: "Edited issue", updatedAt: "v2" }, panel);
    expect(api.details).toHaveBeenCalledTimes(2);
    expect(api.thread).toHaveBeenCalledTimes(2);
    expect(data.details?.body).toBe("details-2");
    expect(data.thread?.comments[0]?.body).toBe("thread-2");
    expect(api.details.mock.calls.at(-1)?.[4]).toEqual({ maxAgeMs: undefined });
  },
);

it("ignores an older in-flight detail response after a newer list revision", async () => {
  let release!: (value: { body: string }) => void;
  api.details.mockReturnValueOnce(
    new Promise((resolve) => {
      release = resolve;
    }),
  );
  await render(base);
  await render({ ...base, updatedAt: "v2" });
  expect(data.details?.body).toBe("details-2");
  await act(async () => release({ body: "stale details" }));
  expect(data.details?.body).toBe("details-2");
});

it("keeps a failed read's error visible and clears it for the next item", async () => {
  api.details.mockRejectedValueOnce(new Error("details failed"));
  await render(base);
  expect(data.details).toBeNull();
  expect(data.loading).toBe(false);
  expect(data.error).toBe("details failed");
  await render({ ...base, number: 2 });
  expect(data.error).toBeNull();
  expect(data.details?.body).toBe("details-2");
});

it("reads a GitHub pull request through the Host and keeps the panel's shapes", async () => {
  const head = "d".repeat(40);
  const ref = { host: "github.com", repo: "org/repo", number: 5 };
  hostFeatureRequest.mockReset().mockImplementation(async (_cwd, _capability, method, params) => {
    if (method === "pullRequests.detail")
      return {
        headSha: head,
        body: "PR body",
        author: { login: "ada" },
        baseBranch: "main",
        headBranch: "fix",
        reviewDecision: "review-required",
      };
    if (method === "pullRequests.activity")
      return {
        comments: [
          {
            id: "c1",
            kind: "issue-comment",
            author: { login: "grace" },
            body: params.fresh ? "fresh" : "cached",
            createdAt: "2026-12-01T10:00:00Z",
            url: "https://github.com/org/repo/pull/5#c1",
            canEdit: false,
          },
        ],
        reviewThreads: [],
        commits: [],
        commentCount: 1,
        truncated: false,
      };
    if (method === "pullRequests.diff")
      return {
        headSha: head,
        baseSha: "e".repeat(40),
        patch: "diff --git a/x b/x",
        files: [{ path: "x", status: "modified", additions: 2, deletions: 1 }],
        truncated: false,
      };
    throw new Error(`unexpected ${method}`);
  });
  // The Code tab reads the diff; a Host pull request's Summary takes its size from the header.
  await render({ ...base, kind: "pr", number: 5 }, true, "code");
  expect(api.details).not.toHaveBeenCalled();
  expect(api.thread).not.toHaveBeenCalled();
  expect(api.diff).not.toHaveBeenCalled();
  expect(hostFeatureRequest.mock.calls.map((call) => [call[0], call[2], call[3]])).toEqual(
    expect.arrayContaining([
      ["/repo", "pullRequests.detail", { ref }],
      ["/repo", "pullRequests.activity", { ref }],
      ["/repo", "pullRequests.diff", { ref }],
    ]),
  );
  expect(data.details).toMatchObject({
    body: "PR body",
    headRefOid: head,
    reviewDecision: "REVIEW_REQUIRED",
  });
  expect(data.thread).toMatchObject({
    comments: [{ id: "c1", kind: "comment", body: "cached" }],
    baseRefName: "main",
    headRefName: "fix",
  });
  expect(data.prDiff).toMatchObject({ headOid: head, additions: 2, deletions: 1 });
  await act(async () => data.setThread({} as never));
  expect(hostFeatureRequest).toHaveBeenLastCalledWith(
    "/repo",
    "pullRequests.service.v1",
    "pullRequests.activity",
    { ref, fresh: true },
  );
  expect(data.thread?.comments[0]?.body).toBe("fresh");
});

it("leaves a pull request to the reads without a checkout when the Host lacks the service", async () => {
  hostFeatureRequest.mockReset();
  hostSupports.mockResolvedValue(false);
  await render({ ...base, kind: "pr", number: 5 });
  expect(hostSupports).toHaveBeenCalledWith("/repo", "pullRequests.service.v1");
  expect(hostFeatureRequest).not.toHaveBeenCalled();
  expect(data.pullRequest).toBeNull();
  expect(data.error).toBeNull();
  expect(data.details?.body).toBe("details-1");
});
