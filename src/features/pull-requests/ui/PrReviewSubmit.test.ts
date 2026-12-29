// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../../../shared/i18n";
import { createAppQueryClient } from "../../../shared/lib/queryClient";
import type {
  PullRequestDetail,
  ReviewDraft,
} from "../../../shared/model/host-contracts/pull-requests";
import { fixturePullRequestDetail } from "../../../../tests/browser/support/pullRequestHost";
import { pullRequestKeys } from "../model/pullRequestQueries";

const mocks = vi.hoisted(() => ({ request: vi.fn(), confirm: vi.fn() }));
vi.mock("../model/pullRequestClient", async (original) => ({
  ...(await original<object>()),
  pullRequestRequest: mocks.request,
}));
vi.mock("../../../shared/ui/ConfirmDialog", () => ({
  useConfirm: () => ({ confirm: mocks.confirm, dialog: null }),
}));
vi.mock("../hooks/usePullRequestInterest", () => ({ usePullRequestInterest: () => {} }));

import { PrReviewSubmit, reviewBlocker } from "./PrReviewSubmit";

const REF = { host: "github.com", repo: "acme/web", number: 42 } as const;
const HEAD = "a".repeat(40);
const COMMENT = { id: "c1", path: "a.ts", side: "new", line: 2, body: "Name this" } as const;
const OTHER_COMMENT = {
  id: "c2",
  path: "b.ts",
  side: "new",
  line: 9,
  body: "Check edge case",
} as const;

function detail(didAuthor = false): PullRequestDetail {
  const base = fixturePullRequestDetail({ ...REF, title: "Ship it", headSha: HEAD });
  return {
    ...base,
    viewer: { ...base.viewer, didAuthor },
    capabilities: { ...base.capabilities, review: true },
  };
}

describe("reviewBlocker", () => {
  const input = { body: "", lineComments: 0, didAuthor: false };
  it("asks for a body before requesting changes", () => {
    expect(reviewBlocker("request-changes", input, t)).toBe(
      "Describe the changes you are requesting.",
    );
    expect(reviewBlocker("request-changes", { ...input, body: "Fix the test" }, t)).toBeNull();
  });
  it("lets a comment carry only line comments and an approval go without text", () => {
    expect(reviewBlocker("comment", input, t)).not.toBeNull();
    expect(reviewBlocker("comment", { ...input, lineComments: 1 }, t)).toBeNull();
    expect(reviewBlocker("approve", input, t)).toBeNull();
  });
  it("refuses a verdict on the viewer's own pull request", () => {
    expect(reviewBlocker("approve", { ...input, didAuthor: true }, t)).not.toBeNull();
    expect(reviewBlocker("comment", { ...input, body: "Note", didAuthor: true }, t)).toBeNull();
  });
});

describe("PrReviewSubmit", () => {
  let container: HTMLDivElement;
  let root: Root;
  const client = createAppQueryClient();
  const trigger = () => document.querySelector<HTMLButtonElement>("[data-pr-review-open]")!;
  /** Renders the header button and opens its form. */
  const render = async (value = detail()) => {
    await act(async () =>
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(PrReviewSubmit, { cwd: "/repo", detail: value }),
        ),
      ),
    );
    await act(async () => trigger().click());
  };
  const button = (verdict: string) =>
    document.querySelector<HTMLButtonElement>(`[data-pr-review-verdict="${verdict}"]`)!;
  const unavailable = (verdict: string) =>
    button(verdict).disabled || button(verdict).getAttribute("aria-disabled") === "true";
  const type = (text: string) =>
    act(async () => {
      const field = document.querySelector("textarea")!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        field,
        text,
      );
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const answer = (
    draft: ReviewDraft | null,
    submit: () => unknown,
    afterSubmit: ReviewDraft | null = null,
  ) => {
    let current = draft;
    return mocks.request.mockImplementation(async (_cwd: string, method: string) => {
      if (method === "pullRequests.review.draft.get") return { draft: current };
      if (method === "pullRequests.review.submit") {
        const result = await submit();
        current = afterSubmit;
        return result;
      }
      throw new Error(`Unexpected ${method}`);
    });
  };

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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
    vi.unstubAllGlobals();
  });

  it("requests changes only with a body and sends the shown head with the line comments", async () => {
    const draft: ReviewDraft = {
      ref: REF,
      headSha: HEAD,
      body: "",
      updatedAt: 1,
      comments: [COMMENT],
    };
    answer(draft, () => ({ reviewId: "r1" }));
    await render();
    await vi.waitFor(() => expect(document.body.textContent).toContain("Comments on lines: 1"));
    expect(unavailable("request-changes")).toBe(true);
    expect(unavailable("approve")).toBe(false);

    await type("Please rename");
    expect(unavailable("request-changes")).toBe(false);
    await act(async () => button("request-changes").click());
    expect(mocks.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Request changes?", details: "Reviewed head: aaaaaaa" }),
    );

    await vi.waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith("/repo", "pullRequests.review.submit", {
        ref: REF,
        expectedHeadSha: HEAD,
        verdict: "request-changes",
        body: "Please rename",
        comments: [COMMENT],
        confirm: "SUBMIT_PR_REVIEW",
      }),
    );
    await vi.waitFor(() =>
      expect(client.getQueryData(pullRequestKeys.part("/repo", "draft", REF))).toBeNull(),
    );
    // A sent review closes the form and leaves no text behind.
    expect(document.querySelector("[data-pr-review]")).toBeNull();
    await act(async () => trigger().click());
    expect(document.querySelector("textarea")!.value).toBe("");
  });

  it("refreshes the draft after submit so another client's unsent comment reappears", async () => {
    const initial: ReviewDraft = {
      ref: REF,
      headSha: HEAD,
      body: "",
      updatedAt: 1,
      comments: [COMMENT],
    };
    const remaining: ReviewDraft = {
      ref: REF,
      headSha: HEAD,
      body: "",
      updatedAt: 2,
      comments: [OTHER_COMMENT],
    };
    answer(initial, () => ({ reviewId: "r1" }), remaining);
    await render();
    await vi.waitFor(() => expect(document.body.textContent).toContain("Comments on lines: 1"));

    await type("Looks good");
    await act(async () => button("comment").click());

    await vi.waitFor(() =>
      expect(client.getQueryData(pullRequestKeys.part("/repo", "draft", REF))).toEqual(remaining),
    );
    expect(document.querySelector("[data-pr-review]")).toBeNull();
    expect(trigger().textContent).toContain("1");
    await act(async () => trigger().click());
    expect(document.querySelector("textarea")!.value).toBe("");
    expect(document.body.textContent).toContain("Comments on lines: 1");
  });

  it("keeps the typed text when the form closes, and counts line comments on the button", async () => {
    answer({ ref: REF, headSha: HEAD, body: "", updatedAt: 1, comments: [COMMENT] }, () => ({
      reviewId: "r1",
    }));
    await render();
    await vi.waitFor(() => expect(trigger().textContent).toContain("1"));
    await type("Half a thought");
    await act(async () => trigger().click());
    expect(document.querySelector("[data-pr-review]")).toBeNull();
    await vi.waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith(
        "/repo",
        "pullRequests.review.draft.set",
        expect.objectContaining({ body: "Half a thought", comments: [COMMENT] }),
      ),
    );
    await act(async () => trigger().click());
    expect(document.querySelector("textarea")!.value).toBe("Half a thought");
  });

  it("keeps the text and the draft when the review fails", async () => {
    const draft: ReviewDraft = {
      ref: REF,
      headSha: HEAD,
      body: "",
      updatedAt: 1,
      comments: [COMMENT],
    };
    answer(draft, () => {
      throw new Error("PULL_REQUEST_HEAD_MOVED: New commits arrived.");
    });
    await render();
    await vi.waitFor(() => expect(document.body.textContent).toContain("Comments on lines: 1"));
    await type("Ship it");
    await act(async () => button("approve").click());

    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("Could not submit the review."),
    );
    expect(document.querySelector("textarea")!.value).toBe("Ship it");
    expect(
      client.getQueryData<ReviewDraft>(pullRequestKeys.part("/repo", "draft", REF))?.comments,
    ).toEqual([COMMENT]);
  });

  it("sends nothing until the stored draft is read", async () => {
    let answerDraft!: (value: { draft: ReviewDraft }) => void;
    mocks.request.mockImplementation((_cwd: string, method: string) => {
      if (method === "pullRequests.review.draft.get")
        return new Promise((resolve) => {
          answerDraft = resolve;
        });
      return Promise.resolve({ reviewId: "r1" });
    });
    await render();
    expect(unavailable("approve")).toBe(true);
    expect(unavailable("comment")).toBe(true);
    await act(async () =>
      answerDraft({
        draft: { ref: REF, headSha: HEAD, body: "", updatedAt: 1, comments: [COMMENT] },
      }),
    );
    await vi.waitFor(() => expect(unavailable("approve")).toBe(false));
  });

  it("asks before an approval and sends nothing when the owner cancels", async () => {
    answer(null, () => ({ reviewId: "r1" }));
    mocks.confirm.mockResolvedValue(false);
    await render();
    await vi.waitFor(() => expect(unavailable("approve")).toBe(false));
    await act(async () => button("approve").click());
    expect(mocks.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Approve this pull request?" }),
    );
    expect(mocks.request).not.toHaveBeenCalledWith(
      "/repo",
      "pullRequests.review.submit",
      expect.anything(),
    );
  });

  it("holds the review while line comments belong to an older head", async () => {
    answer(
      { ref: REF, headSha: "b".repeat(40), body: "", updatedAt: 1, comments: [COMMENT] },
      () => ({ reviewId: "r1" }),
    );
    await render();
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        "Re-apply or discard the review comments from before the last push on the Code tab.",
      ),
    );
    expect(unavailable("approve")).toBe(true);
  });
});
