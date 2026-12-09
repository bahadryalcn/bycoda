import { afterEach, describe, expect, it, vi } from "vitest";
import { createAppQueryClient } from "../../../shared/lib/queryClient";
import type { ReviewGuideResult } from "../../../shared/model/host-contracts/pull-requests";

const mocks = vi.hoisted(() => ({ show: vi.fn(), release: vi.fn(), retain: vi.fn() }));
vi.mock("../../../shared/ui/ToastRegion", () => ({ toast: { show: mocks.show } }));
vi.mock("./refreshStream", () => ({
  pullRequestRefresh: () => ({ retain: mocks.retain.mockReturnValue(mocks.release) }),
}));

import { guideRunOutcome, resetGuideRunsForTests, watchGuideRun } from "./guideRuns";
import { pullRequestKeys } from "./pullRequestQueries";

const REF = { host: "github.com", repo: "acme/web", number: 7 } as const;
const HEAD = "a".repeat(40);
const RUNNING: ReviewGuideResult = {
  guide: null,
  currentHeadSha: HEAD,
  stale: false,
  run: { state: "running", headSha: HEAD, startedAt: 1 },
};
const READY: ReviewGuideResult = {
  guide: { headSha: HEAD, generatedAt: 2, model: { harness: "claude", model: "m" }, stops: [] },
  currentHeadSha: HEAD,
  stale: false,
  run: null,
};

afterEach(() => {
  resetGuideRunsForTests();
  vi.clearAllMocks();
});

describe("guideRunOutcome", () => {
  it("tells running, ready, failed and a run the Host lost apart", () => {
    expect(guideRunOutcome(RUNNING)).toEqual({ state: "running" });
    expect(guideRunOutcome(READY)).toEqual({ state: "ready" });
    expect(
      guideRunOutcome({
        ...RUNNING,
        run: { state: "failed", headSha: HEAD, failedAt: 3, detail: "boom" },
      }),
    ).toEqual({ state: "failed", detail: "boom" });
    expect(guideRunOutcome({ ...RUNNING, run: null })).toEqual({ state: "failed" });
  });
});

describe("watchGuideRun", () => {
  it("announces the finished guide once and lets the stream go", async () => {
    const client = createAppQueryClient();
    const key = pullRequestKeys.part("/repo", "guide", REF);
    client.setQueryData(key, RUNNING);
    watchGuideRun(client, "/repo", REF);
    expect(mocks.retain).toHaveBeenCalledWith("/repo", REF);

    client.setQueryData(key, { ...RUNNING, run: { ...RUNNING.run!, startedAt: 2 } });
    await vi.waitFor(() => expect(mocks.show).not.toHaveBeenCalled());
    client.setQueryData(key, READY);
    await vi.waitFor(() => expect(mocks.show).toHaveBeenCalledTimes(1));
    expect(mocks.show).toHaveBeenCalledWith(
      expect.objectContaining({
        tone: "success",
        title: "Review guide ready",
        message: "acme/web#7",
      }),
    );
    expect(mocks.release).toHaveBeenCalledTimes(1);

    client.setQueryData(key, {
      ...READY,
      run: { state: "failed", headSha: HEAD, failedAt: 9, detail: "x" },
    });
    await Promise.resolve();
    expect(mocks.show).toHaveBeenCalledTimes(1);
  });

  it("announces a failed run with its detail", async () => {
    const client = createAppQueryClient();
    const key = pullRequestKeys.part("/repo", "guide", REF);
    client.setQueryData(key, RUNNING);
    watchGuideRun(client, "/repo", REF);
    client.setQueryData(key, {
      ...RUNNING,
      run: { state: "failed", headSha: HEAD, failedAt: 3, detail: "agent exited" },
    });
    await vi.waitFor(() =>
      expect(mocks.show).toHaveBeenCalledWith(
        expect.objectContaining({ tone: "danger", detail: "agent exited" }),
      ),
    );
  });
});
