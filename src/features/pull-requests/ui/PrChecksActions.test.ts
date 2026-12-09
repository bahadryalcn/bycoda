// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfirmRequest } from "../../../shared/ui/ConfirmDialog";
import { createAppQueryClient } from "../../../shared/lib/queryClient";
import type { PullRequestDetail } from "../../../shared/model/host-contracts/pull-requests";
import { fixturePullRequestDetail } from "../../../../tests/browser/support/pullRequestHost";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  confirm: vi.fn(),
  hostSupports: vi.fn(),
}));
vi.mock("../model/pullRequestClient", async (original) => ({
  ...(await original<object>()),
  pullRequestRequest: mocks.request,
}));
vi.mock("../../connections/public/hostFeatureClient", () => ({
  featureHost: vi.fn(),
  hostFeatureRequest: vi.fn(),
  hostSupports: mocks.hostSupports,
}));
vi.mock("../../../shared/ui/ConfirmDialog", () => ({
  useConfirm: () => ({ confirm: mocks.confirm, dialog: null }),
}));

import { checksActions, PrChecksActions } from "./PrChecksActions";

const REF = { repo: "acme/web", number: 42 } as const;
const HEAD = "a".repeat(40);

function detail(
  capabilities: Partial<PullRequestDetail["capabilities"]> = {},
  state: PullRequestDetail["state"] = "open",
): PullRequestDetail {
  const base = fixturePullRequestDetail({
    ...REF,
    title: "Ship it",
    headSha: HEAD,
    state,
    checks: [
      { name: "unit", status: "failure" },
      { name: "lint", status: "cancelled" },
      { name: "fork", status: "action-required" },
      { name: "build", status: "success" },
    ],
  });
  return { ...base, capabilities: { ...base.capabilities, ...capabilities } };
}

describe("checksActions", () => {
  it("offers what the pull request's provider supports while it is open", () => {
    expect(checksActions(detail())).toEqual({ rerun: 0, approve: 0 });
    expect(checksActions(detail({ rerunChecks: true, approveWorkflows: true }))).toEqual({
      rerun: 2,
      approve: 1,
    });
    expect(checksActions(detail({ rerunChecks: true, approveWorkflows: true }, "merged"))).toEqual({
      rerun: 0,
      approve: 0,
    });
  });
});

describe("PrChecksActions", () => {
  let container: HTMLDivElement;
  let root: Root;
  const client = createAppQueryClient();
  const render = (value: PullRequestDetail) =>
    act(async () =>
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(PrChecksActions, { cwd: "/repo", detail: value }),
        ),
      ),
    );
  const action = (name: string) =>
    container.querySelector<HTMLButtonElement>(`[data-pr-checks-action="${name}"]`);

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    client.clear();
    mocks.request.mockReset();
    mocks.confirm.mockReset().mockResolvedValue(true);
    mocks.hostSupports.mockReset().mockResolvedValue(true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("reruns the failed checks at once", async () => {
    mocks.request.mockResolvedValue({ rerun: ["check-1", "check-2"], notes: [] });
    await render(detail({ rerunChecks: true }));
    await vi.waitFor(() => expect(action("rerun")).not.toBeNull());
    expect(action("approve")).toBeNull();
    await act(async () => action("rerun")!.click());
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.request).toHaveBeenCalledWith("/repo", "pullRequests.checksRerun", {
      ref: { host: "github.com", ...REF },
      failed: true,
      confirm: "RERUN_CHECKS",
    });
  });

  it("confirms a workflow approval with the head it approves", async () => {
    const next = detail({ approveWorkflows: true });
    mocks.request.mockResolvedValue(next);
    await render(detail({ approveWorkflows: true }));
    await vi.waitFor(() => expect(action("approve")).not.toBeNull());
    await act(async () => action("approve")!.click());
    const request = mocks.confirm.mock.calls[0]![0] as ConfirmRequest;
    expect(request.details).toBe("Reviewed head: aaaaaaa");
    expect(mocks.request).not.toHaveBeenCalled();
    await act(async () => request.onConfirm?.({ acknowledged: false } as never));
    expect(mocks.request).toHaveBeenCalledWith("/repo", "pullRequests.action", {
      ref: { host: "github.com", ...REF },
      action: "approve-workflows",
      expectedHeadSha: HEAD,
      confirm: "CHANGE_PR_STATE",
    });
  });

  it("offers nothing on a Host without pull request writes", async () => {
    mocks.hostSupports.mockResolvedValue(false);
    await render(detail({ rerunChecks: true, approveWorkflows: true }));
    await vi.waitFor(() =>
      expect(mocks.hostSupports).toHaveBeenCalledWith("/repo", "pullRequests.write.v1"),
    );
    expect(container.querySelector("[data-pr-checks-actions]")).toBeNull();
  });
});
