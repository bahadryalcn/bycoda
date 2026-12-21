// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type {
  PullRequestRef,
  PullRequestSnapshot,
} from "../../../shared/model/host-contracts/pull-requests";
import { pullRequestKeys, pullRequestSnapshotQuery } from "../model/pullRequestQueries";
import { PrLiveStatus } from "./PrLiveStatus";

const ref: PullRequestRef = { host: "github.com", repo: "acme/app", number: 7 };

function snapshot(overrides: Partial<PullRequestSnapshot> = {}): PullRequestSnapshot {
  return {
    ref,
    url: "https://github.com/acme/app/pull/7",
    title: "Fix latency",
    state: "open",
    isDraft: false,
    headBranch: "feature",
    baseBranch: "main",
    headSha: "a".repeat(40),
    updatedAt: "2026-12-20T00:00:00Z",
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    reviewDecision: null,
    mergeability: "mergeable",
    mergeState: "clean",
    checks: {
      state: "passing",
      total: 3,
      running: 0,
      passed: 3,
      failed: 0,
      awaitingApproval: 0,
      requiredTotal: 0,
      failing: [],
    },
    observedAt: 1,
    ...overrides,
  };
}

function render(data: PullRequestSnapshot) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(pullRequestKeys.part("/repo", "snapshot", ref), data);
  const host = document.createElement("div");
  const root = createRoot(host);
  act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(PrLiveStatus, { cwd: "/repo", pullRequest: ref }),
      ),
    ),
  );
  const staleBadge = host.querySelector("[data-pr-stale]");
  const text = host.textContent;
  act(() => root.unmount());
  client.clear();
  vi.unstubAllGlobals();
  return { staleText: staleBadge?.textContent ?? null, text };
}

describe("PrLiveStatus", () => {
  it("recovers a stale preview if the stream misses the refresh and stops polling when fresh", async () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    const options = pullRequestSnapshotQuery({ cwd: "/repo", ref });
    client.setQueryData(options.queryKey, snapshot({ stale: true }));
    const read = vi.fn(async () => snapshot());
    const observer = new QueryObserver(client, { ...options, queryFn: read });
    const stop = observer.subscribe(() => {});
    try {
      expect(read).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(read).toHaveBeenCalledTimes(1);
      expect(observer.getCurrentResult().data?.stale).toBeUndefined();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      stop();
      client.clear();
      vi.useRealTimers();
    }
  });

  it("hides the stale marker for fresh snapshots", () => {
    expect(render(snapshot()).staleText).toBeNull();
  });

  it("marks stale snapshots clearly as out of date", () => {
    expect(render(snapshot({ stale: true })).staleText).toBe("Out of date");
  });
});
