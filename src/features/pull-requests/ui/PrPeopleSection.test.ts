// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppQueryClient } from "../../../shared/lib/queryClient";
import type { PullRequestDetail } from "../../../shared/model/host-contracts/pull-requests";
import { fixturePullRequestDetail } from "../../../../tests/browser/support/pullRequestHost";
import { pullRequestKeys } from "../model/pullRequestQueries";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../model/pullRequestClient", async (original) => ({
  ...(await original<object>()),
  pullRequestRequest: mocks.request,
}));

import { metadataChanges, PrPeopleSection } from "./PrPeopleSection";

const REF = { host: "github.com", repo: "acme/web", number: 42 } as const;

function detail(editable = true): PullRequestDetail {
  const base = fixturePullRequestDetail({ ...REF, title: "Ship it", headSha: "a".repeat(40) });
  return {
    ...base,
    reviewers: [
      { login: "ann", kind: "user", state: "requested" },
      { login: "bob", kind: "user", state: "approved" },
    ],
    labels: [{ name: "bug", color: "d73a4a" }],
    viewer: { ...base.viewer, canUpdate: editable },
    capabilities: { ...base.capabilities, reviewers: true, labels: true },
  };
}

describe("metadataChanges", () => {
  it("splits one picker selection into additions and removals", () => {
    expect(metadataChanges(["ann", "bob"], ["bob", "carol"])).toEqual({
      add: ["carol"],
      remove: ["ann"],
    });
    expect(metadataChanges(["ann"], ["ann"])).toEqual({ add: [], remove: [] });
  });
});

describe("PrPeopleSection", () => {
  let container: HTMLDivElement;
  let root: Root;
  const client = createAppQueryClient();
  const render = (value: PullRequestDetail) =>
    act(async () =>
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(PrPeopleSection, { cwd: "/repo", detail: value }),
        ),
      ),
    );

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
    client.clear();
    mocks.request.mockReset();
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

  it("shows reviewers with their state and offers removal only for requested ones", async () => {
    await render(detail());
    const reviewers = container.querySelector('[data-pr-metadata="reviewers"]')!;
    expect(reviewers.textContent).toContain("ann");
    expect(reviewers.textContent).toContain("Review requested");
    expect(reviewers.textContent).toContain("Approved");
    expect(reviewers.querySelector('[aria-label="Remove ann"]')).not.toBeNull();
    expect(reviewers.querySelector('[aria-label="Remove bob"]')).toBeNull();
  });

  it("removes a requested reviewer and keeps the Host's list", async () => {
    const current = detail();
    client.setQueryData(pullRequestKeys.part("/repo", "detail", REF), current);
    mocks.request.mockResolvedValue({ reviewers: [current.reviewers[1]] });
    await render(current);
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Remove ann"]')!.click(),
    );
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith("/repo", "pullRequests.reviewers", {
      ref: REF,
      op: "remove",
      values: ["ann"],
      confirm: "CHANGE_PR_REVIEWERS",
    });
    await vi.waitFor(() =>
      expect(
        client.getQueryData<PullRequestDetail>(pullRequestKeys.part("/repo", "detail", REF))
          ?.reviewers,
      ).toEqual([current.reviewers[1]]),
    );
  });

  it("adds a label picked from the repository's candidates", async () => {
    mocks.request.mockImplementation(async (_cwd: string, method: string, params: { op: string }) =>
      method === "pullRequests.labels" && params.op === "candidates"
        ? {
            labels: [],
            candidates: [
              { name: "bug", color: "d73a4a" },
              { name: "docs", color: "" },
            ],
          }
        : {
            labels: [
              { name: "bug", color: "d73a4a" },
              { name: "docs", color: "" },
            ],
          },
    );
    await render(detail());
    const add = container.querySelector<HTMLButtonElement>('[aria-label="Add label"]')!;
    await act(async () => add.click());
    await vi.waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith("/repo", "pullRequests.labels", {
        ref: REF,
        op: "candidates",
      }),
    );
    const docs = await vi.waitFor(() => {
      const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((node) =>
        node.textContent?.includes("docs"),
      );
      expect(option).toBeDefined();
      return option!;
    });
    await act(async () => docs.click());
    expect(mocks.request).toHaveBeenLastCalledWith("/repo", "pullRequests.labels", {
      ref: REF,
      op: "add",
      values: ["docs"],
      confirm: "CHANGE_PR_LABELS",
    });
  });

  it("is read-only without permission to update", async () => {
    await render(detail(false));
    expect(container.querySelector('[aria-label="Add reviewer"]')).toBeNull();
    expect(container.querySelector('[aria-label="Remove ann"]')).toBeNull();
    expect(container.textContent).toContain("bug");
  });
});
