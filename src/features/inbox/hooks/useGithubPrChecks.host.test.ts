// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useGithubPrChecks, type GithubPrChecksView } from "./useGithubPrChecks";
import { withQueryClient } from "../../../../tests/browser/support/queryTest";

const { hostFeatureRequest, hostSupports, fetchPrChecks } = vi.hoisted(() => ({
  hostFeatureRequest: vi.fn(),
  hostSupports: vi.fn(),
  fetchPrChecks: vi.fn(),
}));
vi.mock("../../connections/public/hostFeatureClient", () => ({
  hostFeatureRequest,
  hostSupports,
  featureHost: vi.fn(),
}));
vi.mock("../model/prChecks", () => ({ fetchPrChecks }));

type Params = Parameters<typeof useGithubPrChecks>[0];
let view: GithubPrChecksView;
function Consumer(props: Params) {
  view = useGithubPrChecks(props);
  return null;
}
const Wrapped = withQueryClient(Consumer);
const base: Params = { cwd: "/work/app", repo: "acme/app", number: 7, enabled: true, open: true };
const HEAD = "c".repeat(40);
const detail = {
  headSha: HEAD,
  capabilities: { checkLogs: true },
  checkRuns: [
    {
      id: "job-1",
      name: "unit",
      workflow: "CI",
      required: true,
      status: "failure",
      url: "https://github.com/acme/app/actions/runs/1/job/1",
      startedAt: "2026-12-01T10:00:00Z",
      completedAt: "2026-12-01T10:01:00Z",
    },
    { id: "job-2", name: "lint", required: false, status: "running" },
  ],
};

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  hostFeatureRequest.mockReset().mockResolvedValue(detail);
  hostSupports.mockReset().mockResolvedValue(true);
  fetchPrChecks.mockReset();
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const render = (props: Params) =>
  act(async () => root.render(createElement(Wrapped, { ...props })));

it("reads GitHub checks from the Host's pull request detail and never polls GitHub", async () => {
  await render(base);
  expect(hostFeatureRequest).toHaveBeenCalledExactlyOnceWith(
    "/work/app",
    "pullRequests.service.v1",
    "pullRequests.detail",
    { ref: { host: "github.com", repo: "acme/app", number: 7 } },
  );
  expect(view.provider).toBe("github");
  expect(view.checks?.headOid).toBe(HEAD);
  expect(view.checks?.checks).toEqual([
    expect.objectContaining({ name: "unit", workflow: "CI", state: "fail", checkId: "job-1" }),
    expect.objectContaining({ name: "lint", workflow: "", state: "pending", url: null }),
  ]);
  await act(async () => vi.advanceTimersByTimeAsync(5 * 60_000));
  expect(hostFeatureRequest).toHaveBeenCalledTimes(1);
  expect(fetchPrChecks).not.toHaveBeenCalled();
});

it("keeps the shown checks stale beside a failed refresh and reads again on demand", async () => {
  await render(base);
  hostFeatureRequest.mockRejectedValueOnce(new Error("PULL_REQUEST_NETWORK: offline"));
  await act(async () => view.refresh());
  expect(view.checks?.headOid).toBe(HEAD);
  expect(view.stale).toBe(true);
  expect(view.error).toBe("Could not reach GitHub. Check the connection, then try again.");
  await act(async () => view.refresh());
  expect(hostFeatureRequest).toHaveBeenCalledTimes(3);
  expect(view.stale).toBe(false);
  expect(view.error).toBeNull();
});

it("reports nothing while disabled, even with the pull request cached", async () => {
  await render(base);
  await render({ ...base, enabled: false });
  expect(view).toMatchObject({ checks: null, loading: false, error: null, stale: false });
  await render({ ...base, repo: "not-a-repository" });
  expect(view.checks).toBeNull();
  expect(hostFeatureRequest).toHaveBeenCalledTimes(1);
});

it("says why GitHub checks cannot be read instead of reporting no checks", async () => {
  await render({ ...base, cwd: "" });
  expect(view).toMatchObject({ checks: null, loading: false, unavailable: "project" });
  hostSupports.mockResolvedValue(false);
  await render(base);
  expect(view).toMatchObject({ checks: null, loading: false, unavailable: "host" });
  expect(hostFeatureRequest).not.toHaveBeenCalled();
});

it("keeps GitLab and Azure DevOps on their native reads", async () => {
  fetchPrChecks.mockResolvedValue({ headOid: "g", checks: [] });
  await render({ ...base, provider: "gitlab" });
  expect(fetchPrChecks).toHaveBeenCalledWith("gitlab", "acme/app", 7);
  expect(hostFeatureRequest).not.toHaveBeenCalled();
  expect(view.checks?.headOid).toBe("g");
});
