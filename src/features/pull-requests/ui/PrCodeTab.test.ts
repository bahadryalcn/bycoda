// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppQueryClient } from "../../../shared/lib/queryClient";
import type {
  FilesViewed,
  PullRequestDetail,
  ReviewDraft,
} from "../../../shared/model/host-contracts/pull-requests";
import {
  fixturePullRequestActivity,
  fixturePullRequestDetail,
  fixturePullRequestDiff,
} from "../../../../tests/browser/support/pullRequestHost";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../model/pullRequestClient", async (original) => ({
  ...(await original<object>()),
  pullRequestRequest: mocks.request,
}));
vi.mock("../hooks/usePullRequestInterest", () => ({ usePullRequestInterest: () => {} }));

import { PrCodeTab, type PrCodeView } from "./PrCodeTab";

const REF = { host: "github.com", repo: "acme/web", number: 42 } as const;
const HEAD = "a".repeat(40);
const OLD_HEAD = "b".repeat(40);
const PATCH = [
  "diff --git a/a.ts b/a.ts",
  "--- a/a.ts",
  "+++ b/a.ts",
  "@@ -1,1 +1,2 @@",
  " one",
  "+two",
].join("\n");

function detail(): PullRequestDetail {
  const base = fixturePullRequestDetail({ ...REF, title: "Ship it", headSha: HEAD });
  return { ...base, capabilities: { ...base.capabilities, filesViewed: true, review: true } };
}

function answer(input: { viewed: FilesViewed["files"]; draft?: ReviewDraft | null }) {
  return async (_cwd: string, method: string, params: Record<string, unknown>) => {
    switch (method) {
      case "pullRequests.activity":
        return fixturePullRequestActivity();
      case "pullRequests.diff":
        return fixturePullRequestDiff({
          headSha: HEAD,
          patch: PATCH,
          files: ["a.ts", "b.ts", "c.ts"].map((path) => ({ path, additions: 1, deletions: 0 })),
        });
      case "pullRequests.filesViewed":
        return { headSha: HEAD, truncated: false, files: input.viewed };
      case "pullRequests.setFilesViewed":
        return {
          headSha: HEAD,
          truncated: false,
          files: (params.files as { path: string; viewed: boolean }[]).map((file) => ({
            path: file.path,
            state: file.viewed ? "viewed" : "unviewed",
          })),
        };
      case "pullRequests.review.draft.get":
        return { draft: input.draft ?? null };
      case "pullRequests.review.draft.set":
        return { draft: { ...params, updatedAt: 1 } };
    }
    throw new Error(`Unexpected ${method}`);
  };
}

/** A stand-in diff reader: one row per file with the tab's accessory. */
function renderDiff(code: PrCodeView) {
  return createElement(
    Fragment,
    null,
    code.diff.files.map((file) =>
      createElement("div", { key: file.path, "data-file": file.path }, code.fileAccessory?.(file)),
    ),
  );
}

describe("PrCodeTab", () => {
  let container: HTMLDivElement;
  let root: Root;
  const client = createAppQueryClient();
  const render = () =>
    act(async () =>
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(PrCodeTab, {
            cwd: "/repo",
            pullRequest: REF,
            detail: detail(),
            fullContext: false,
            renderDiff,
          }),
        ),
      ),
    );
  const box = (path: string) =>
    container.querySelector<HTMLInputElement>(`[data-file="${path}"] input[type="checkbox"]`)!;
  const click = (path: string, shiftKey = false) =>
    act(async () => {
      box(path).dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey }));
    });
  const viewedCalls = () =>
    mocks.request.mock.calls
      .filter(([, method]) => method === "pullRequests.setFilesViewed")
      .map(([, , params]) => (params as { files: unknown }).files);

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    client.clear();
    mocks.request.mockReset();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("counts viewed files and marks a file pushed to since it was viewed", async () => {
    mocks.request.mockImplementation(
      answer({
        viewed: [
          { path: "a.ts", state: "viewed" },
          { path: "b.ts", state: "changed" },
        ],
      }),
    );
    await render();
    await vi.waitFor(() =>
      expect(container.querySelector("[data-pr-viewed-count]")?.textContent).toBe("1 / 3 viewed"),
    );
    expect(box("a.ts").checked).toBe(true);
    expect(box("b.ts").checked).toBe(false);
    const changed = container.querySelector('[data-file="b.ts"] [data-pr-viewed="changed"]')!;
    expect(changed.textContent).toContain("Changed");
    expect(box("b.ts").getAttribute("aria-description")).toBe(
      "Changed since you marked this file viewed.",
    );
    expect(container.querySelector('[data-file="c.ts"]')?.textContent).not.toContain("Changed");
  });

  it("marks one file at once and a shift-click range from the last plain click", async () => {
    mocks.request.mockImplementation(answer({ viewed: [] }));
    await render();
    await vi.waitFor(() => expect(box("a.ts")).not.toBeNull());

    await click("a.ts");
    expect(box("a.ts").checked).toBe(true);
    await vi.waitFor(() => expect(viewedCalls()).toEqual([[{ path: "a.ts", viewed: true }]]));

    await click("c.ts", true);
    await vi.waitFor(() =>
      expect(viewedCalls()[1]).toEqual([
        { path: "a.ts", viewed: true },
        { path: "b.ts", viewed: true },
        { path: "c.ts", viewed: true },
      ]),
    );
    await vi.waitFor(() =>
      expect(container.querySelector("[data-pr-viewed-count]")?.textContent).toBe("3 / 3 viewed"),
    );
  });

  it("offers to re-apply a draft written before the last push and says what it drops", async () => {
    const draft: ReviewDraft = {
      ref: REF,
      headSha: OLD_HEAD,
      body: "Looks close",
      updatedAt: 1,
      comments: [
        { id: "kept", path: "a.ts", side: "new", line: 2, body: "Name this" },
        { id: "gone", path: "a.ts", side: "new", line: 9, body: "Old line" },
      ],
    };
    mocks.request.mockImplementation(answer({ viewed: [], draft }));
    await render();
    const alert = await vi.waitFor(() => {
      const node = container.querySelector("[data-pr-draft-outdated]");
      expect(node?.textContent).toContain("Re-apply drops 1 whose lines changed.");
      return node!;
    });
    expect(alert.textContent).toContain("Written before the last push");

    const reapply = [...alert.querySelectorAll("button")].find(
      (button) => button.textContent === "Re-apply",
    )!;
    await act(async () => reapply.click());
    await vi.waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith("/repo", "pullRequests.review.draft.set", {
        ref: REF,
        headSha: HEAD,
        body: "Looks close",
        comments: [draft.comments[0]],
      }),
    );
    await vi.waitFor(() => expect(container.querySelector("[data-pr-draft-outdated]")).toBeNull());
  });
});
