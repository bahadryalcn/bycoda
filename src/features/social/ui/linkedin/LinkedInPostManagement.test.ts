// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { LinkedInManagementReview } from "../../../../integrations/social/adapters/linkedin-manage";
import type { SocialAccount } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { LinkedInPostManagement } from "./LinkedInPostManagement";

it("explains an expired post review without submitting a change", async () => {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const account = { id: "linkedin", name: "Example" } as SocialAccount;
  const review: LinkedInManagementReview = {
    id: "review",
    accountId: account.id,
    actor: "owner",
    permission: "publish",
    action: { kind: "deletePost", postId: "urn:li:share:1" },
    source: { kind: "publication", id: "publication" },
    expiresAt: Date.now() - 1,
    state: "review",
  };
  const request = vi.fn(async () => review);
  const client = { request } as unknown as SocialClient;
  const button = (text: string) =>
    [...element.querySelectorAll("button")].find((item) => item.textContent === text)!;
  try {
    act(() =>
      root.render(createElement(LinkedInPostManagement, { account, client, disabled: false })),
    );
    await act(async () => element.querySelector("summary")!.click());
    await act(async () => [...element.querySelectorAll("summary")].at(-1)!.click());
    const field = element.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        field,
        review.id,
      );
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Load review").click());
    await act(async () => button("Review change").click());
    expect(request).toHaveBeenCalledExactlyOnceWith("linkedin.management.get", {
      id: review.id,
      accountId: account.id,
    });
    expect(element.querySelector('[role="alert"]')?.textContent).toContain(
      "This review expired or is unavailable. Request a new review.",
    );
  } finally {
    act(() => root.unmount());
    element.remove();
  }
});

it("loads older published posts into the same picker", async () => {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const account = { id: "linkedin", name: "Example" } as SocialAccount;
  function page(offset: number, id: string, text: string) {
    return {
      snapshot: {
        jobs: [
          {
            id,
            accountId: account.id,
            platformId: `urn:li:share:${id}`,
            payload: { text },
            kind: "publish",
            status: "succeeded",
          },
        ],
        pages: { jobs: { offset, limit: 1, total: 2 } },
      },
    };
  }
  const workspaceSnapshot = vi
    .fn()
    .mockResolvedValueOnce(page(0, "2", "Recent post"))
    .mockResolvedValueOnce(page(1, "1", "Older post"));
  const client = { workspaceSnapshot } as unknown as SocialClient;
  const button = (text: string) =>
    [...element.querySelectorAll("button")].find((item) => item.textContent === text);
  try {
    act(() =>
      root.render(createElement(LinkedInPostManagement, { account, client, disabled: false })),
    );
    await act(async () => element.querySelector("summary")!.click());
    await act(async () => button("Refresh")!.click());
    expect(button("Load more")).toBeDefined();
    await act(async () => button("Load more")!.click());
    expect(workspaceSnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({ offsets: { jobs: 1 } }),
    );
    await act(async () =>
      element.querySelector<HTMLButtonElement>('button[aria-label^="Post: "]')!.click(),
    );
    const options = [...document.querySelectorAll('[role="option"]')].map(
      (option) => option.textContent,
    );
    expect(options).toContain("Recent post");
    expect(options).toContain("Older post");
  } finally {
    act(() => root.unmount());
    element.remove();
  }
});
