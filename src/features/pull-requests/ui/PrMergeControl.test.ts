// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetRetainedState } from "../../../shared/hooks/useRetainedState";
import { t } from "../../../shared/i18n";
import { createAppQueryClient } from "../../../shared/lib/queryClient";
import type { PullRequestDetail } from "../../../shared/model/host-contracts/pull-requests";
import type { ConfirmRequest } from "../../../shared/ui/ConfirmDialog";
import { fixturePullRequestDetail } from "../../../../tests/browser/support/pullRequestHost";
import type { MergeBlocker, MergeControl } from "../model/mergeControl";
import { pullRequestKeys } from "../model/pullRequestQueries";

const mocks = vi.hoisted(() => ({ request: vi.fn(), confirm: vi.fn() }));
vi.mock("../model/pullRequestClient", async (original) => ({
  ...(await original<object>()),
  pullRequestRequest: mocks.request,
}));
vi.mock("../../../shared/ui/ConfirmDialog", () => ({
  useConfirm: () => ({ confirm: mocks.confirm, dialog: null }),
}));

import { mergeBlockerText, mergeControlLabel, PrMergeControl } from "./PrMergeControl";

const HEAD = "a".repeat(40);

function detail(overrides: Partial<PullRequestDetail> = {}): PullRequestDetail {
  const base = fixturePullRequestDetail({
    repo: "acme/web",
    number: 42,
    title: "Ship it",
    headSha: HEAD,
    headBranch: "feature/inbox",
  });
  return {
    ...base,
    mergeMethods: ["merge", "squash"],
    viewer: { ...base.viewer, canMerge: true, canUpdate: true },
    capabilities: { ...base.capabilities, merge: true, draft: true, close: true },
    ...overrides,
  };
}

describe("merge control copy", () => {
  it("labels every state of the primary control", () => {
    const control = (kind: MergeControl["kind"], method?: MergeControl["method"]) =>
      mergeControlLabel({ kind, action: null, enabled: true, blocker: null, method }, t);
    expect(control("resolve-conflicts")).toBe("Resolve conflicts");
    expect(control("ready")).toBe("Ready for review");
    expect(control("merge")).toBe("Merge pull request");
    expect(control("merge", "squash")).toBe("Squash and merge");
    expect(control("merge", "rebase")).toBe("Rebase and merge");
    expect(control("enable-auto-merge")).toBe("Enable auto-merge");
    expect(control("disable-auto-merge")).toBe("Disable auto-merge");
    expect(control("queued")).toBe("In merge queue");
    expect(control("merged")).toBe("Merged");
    expect(control("closed")).toBe("Closed");
  });

  it("explains every blocker in its own words", () => {
    const blockers: MergeBlocker[] = [
      "conflicts",
      "draft",
      "checks-failing",
      "checks-pending",
      "changes-requested",
      "review-required",
      "behind",
      "checking",
      "blocked",
      "merge-queue",
      "no-permission",
      "no-method",
      "unsupported",
    ];
    const texts = blockers.map((blocker) => mergeBlockerText(blocker, t));
    expect(new Set(texts).size).toBe(blockers.length);
    expect(texts.every((text) => text.endsWith("."))).toBe(true);
    expect(mergeBlockerText("checks-failing", t)).toBe("Some checks are failing.");
  });
});

describe("PrMergeControl", () => {
  let container: HTMLDivElement;
  let root: Root;
  const client = createAppQueryClient();
  const render = (value: PullRequestDetail, onDetail = vi.fn()) =>
    act(async () =>
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(PrMergeControl, { cwd: "/repo", detail: value, onDetail }),
        ),
      ),
    );
  const menuItem = (text: string) =>
    [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((node) =>
      node.textContent?.includes(text),
    )!;
  const openMenu = () =>
    act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Pull request actions"]')!.click(),
    );
  const primary = () => container.querySelector<HTMLButtonElement>('[data-split-part="primary"]')!;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    resetRetainedState();
    client.clear();
    mocks.request.mockReset();
    mocks.confirm.mockReset().mockResolvedValue(true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    document.body.querySelectorAll("[data-popover-side]").forEach((node) => node.remove());
    vi.unstubAllGlobals();
  });

  it("confirms the chosen method with the shown head and stores the Host's answer", async () => {
    const merged = detail({ state: "merged" });
    mocks.request.mockResolvedValue(merged);
    const onDetail = vi.fn();
    await render(detail(), onDetail);
    await openMenu();
    await act(async () => menuItem("Squash and merge").click());
    expect(primary().textContent).toContain("Squash and merge");
    expect(mocks.request).not.toHaveBeenCalled();

    await act(async () => primary().click());
    const request = mocks.confirm.mock.calls[0]![0] as ConfirmRequest;
    expect(request.title).toBe("Squash and merge?");
    expect(String(request.message)).toContain("“feature/inbox”");
    expect(request.details).toBe(`Reviewed head: ${HEAD.slice(0, 7)}`);
    expect(mocks.request).not.toHaveBeenCalled();

    await act(async () => request.onConfirm!({ acknowledged: false }));
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith("/repo", "pullRequests.action", {
      ref: { host: "github.com", repo: "acme/web", number: 42 },
      action: "merge",
      method: "squash",
      expectedHeadSha: HEAD,
      confirm: "CHANGE_PR_STATE",
    });
    expect(onDetail).toHaveBeenCalledWith(merged);
    expect(
      client.getQueryData(
        pullRequestKeys.part("/repo", "detail", {
          host: "github.com",
          repo: "acme/web",
          number: 42,
        }),
      ),
    ).toBe(merged);
  });

  it("keeps a failed confirmed action in the dialog with the translated reason", async () => {
    mocks.request.mockRejectedValue(new Error("PULL_REQUEST_HEAD_MOVED: head is now b"));
    await render(detail());
    await act(async () => primary().click());
    const request = mocks.confirm.mock.calls[0]![0] as ConfirmRequest;
    await expect(request.onConfirm!({ acknowledged: false })).rejects.toThrow(
      "New commits arrived. Review the latest changes, then try again.",
    );
  });

  it("converts to draft at once and reports a failure beside the control", async () => {
    mocks.request.mockRejectedValue(new Error("PULL_REQUEST_FORBIDDEN: no"));
    await render(detail());
    await openMenu();
    await act(async () => menuItem("Convert to draft").click());
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.request).toHaveBeenCalledWith(
      "/repo",
      "pullRequests.action",
      expect.objectContaining({ action: "draft", expectedHeadSha: HEAD }),
    );
    await vi.waitFor(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        "Could not complete this action.",
      ),
    );
  });

  it("asks to close before closing", async () => {
    await render(detail());
    await openMenu();
    await act(async () => menuItem("Close pull request").click());
    const request = mocks.confirm.mock.calls[0]![0] as ConfirmRequest;
    expect(request.title).toBe("Close this pull request?");
    expect(request.tone).toBe("danger");
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("disables merging with the blocker as the reason", async () => {
    await render(
      detail({
        mergeState: "blocked",
        checks: { ...detail().checks, state: "failing", failed: 1, total: 1 },
      }),
    );
    expect(primary().textContent).toContain("Merge pull request");
    expect(primary().getAttribute("aria-description")).toBe("Some checks are failing.");
    expect(primary().disabled || primary().getAttribute("aria-disabled") === "true").toBe(true);
  });

  it("offers Ready for review on a draft and runs it without a dialog", async () => {
    mocks.request.mockResolvedValue(detail());
    await render(detail({ isDraft: true, mergeState: "draft" }));
    expect(primary().textContent).toContain("Ready for review");
    await act(async () => primary().click());
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.request).toHaveBeenCalledWith(
      "/repo",
      "pullRequests.action",
      expect.objectContaining({ action: "ready" }),
    );
  });

  it("gives every merge strategy a leading icon and separates merge methods, actions, and close", async () => {
    await render(
      detail({
        mergeMethods: ["merge", "squash", "rebase"],
        mergeState: "behind",
        behindBy: 2,
        viewer: { ...detail().viewer, canUpdateBranch: true },
        capabilities: { ...detail().capabilities, updateBranch: true },
      }),
    );
    await openMenu();
    const menu = document.querySelector('[role="menu"]')!;
    const rows = [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
    expect(rows.length).toBeGreaterThanOrEqual(6);
    for (const row of rows) {
      expect(row.querySelector("svg")).not.toBeNull();
    }
    expect(menu.querySelectorAll('[role="separator"]')).toHaveLength(2);
  });

  it("refuses an action without a full head SHA", async () => {
    await render(detail({ headSha: "abc" }));
    await act(async () => primary().click());
    const request = mocks.confirm.mock.calls[0]![0] as ConfirmRequest;
    expect(request.details).toBeUndefined();
    await expect(request.onConfirm!({ acknowledged: false })).rejects.toThrow(
      "Refresh the pull request, then try again.",
    );
    expect(mocks.request).not.toHaveBeenCalled();
  });
});
