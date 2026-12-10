import { describe, expect, it, vi } from "vitest";
import { GithubChecks } from "./github-checks";
import { GithubHttp } from "./github-http";
import { GithubQuota } from "./github-quota";

const NOW = Date.UTC(2026, 11, 9, 12);
const SHA = "b3d052e0b190981459043914c02e6a135f9876e8";

describe("GithubChecks.list", () => {
  it("fetches check-runs and commit status concurrently and merges both", async () => {
    const started: string[] = [];
    let releaseRuns!: () => void;
    let releaseStatus!: () => void;
    const runsGate = new Promise<void>((resolve) => {
      releaseRuns = resolve;
    });
    const statusGate = new Promise<void>((resolve) => {
      releaseStatus = resolve;
    });
    const fetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      started.push(url.pathname);
      if (url.pathname.endsWith("/check-runs")) {
        await runsGate;
        return Response.json({
          total_count: 1,
          check_runs: [
            {
              id: 101,
              name: "test",
              status: "completed",
              conclusion: "success",
              details_url: "https://github.com/acme/widgets/actions/runs/7/job/101",
              app: { slug: "github-actions" },
            },
          ],
        });
      }
      if (url.pathname.endsWith("/status")) {
        await statusGate;
        return Response.json({
          statuses: [{ context: "deploy/preview", state: "success" }],
        });
      }
      return new Response('{"message":"Not Found"}', { status: 404 });
    });
    const http = new GithubHttp({
      token: { get: async () => "token", invalidate: () => undefined },
      fetch: fetch as unknown as typeof globalThis.fetch,
      now: () => NOW,
      quota: new GithubQuota(() => NOW),
    });
    const checks = new GithubChecks(http);

    const promise = checks.list("acme/widgets", SHA, new Set(["test"]));
    await vi.waitFor(() => expect(started).toHaveLength(2));
    expect(started).toEqual([
      `/repos/acme/widgets/commits/${SHA}/check-runs`,
      `/repos/acme/widgets/commits/${SHA}/status`,
    ]);
    releaseRuns();
    releaseStatus();
    expect(await promise).toEqual([
      expect.objectContaining({ id: "check:101", name: "test", required: true, status: "success" }),
      expect.objectContaining({
        id: "status:deploy/preview",
        name: "deploy/preview",
        required: false,
        status: "success",
      }),
    ]);
  });
});
