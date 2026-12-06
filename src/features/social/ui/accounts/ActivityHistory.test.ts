// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SocialAccount, SocialJob } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { ActivityHistory } from "./ActivityHistory";

let element: HTMLDivElement, root: Root;

beforeEach(() => {
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});

afterEach(() => {
  act(() => root.unmount());
  element.remove();
});

const accounts = [{ id: "a1", name: "Studio" }] as unknown as SocialAccount[];
const job = (patch: Partial<SocialJob>) =>
  ({
    id: "j1",
    accountId: "a1",
    kind: "publish",
    status: "succeeded",
    createdAt: Date.UTC(2026, 10, 7),
    payload: { text: "Launch day" },
    ...patch,
  }) as SocialJob;

function render(
  jobs: SocialJob[],
  actions: unknown[] = [],
  request: (action: string, input: Record<string, unknown>) => Promise<unknown> = async () => ({}),
) {
  const client = {
    sectionSnapshot: vi.fn(async () => ({ snapshot: { jobs } })),
    ai: {
      actions: vi.fn(async () => ({ items: actions })),
      undo: vi.fn(async () => ({})),
    },
    request: vi.fn(request),
  } as unknown as SocialClient;
  act(() => root.render(createElement(ActivityHistory, { client, accounts })));
  return client;
}

it("shows a succeeded post as Sent with its account name", async () => {
  render([job({})]);
  await act(async () => undefined);
  expect(element.textContent).toContain("Publishing · Studio");
  expect(element.textContent).toContain("Sent");
});

it("reports a completed draft action without claiming it was sent", async () => {
  render(
    [],
    [
      {
        id: "draft1",
        at: Date.UTC(2026, 10, 7),
        actor: "owner",
        action: "drafts.create",
        summary: "Draft prepared for review",
        status: "done",
      },
    ],
  );
  await act(async () => undefined);
  expect(element.textContent).toContain("Completed");
  expect(element.textContent).not.toContain("Sent");
});

const buttonNamed = (name: string) =>
  [...element.querySelectorAll("button")].find((button) => button.textContent?.trim() === name);

it("hides Undo for an AI action without an inverse and shows the reason directly", async () => {
  render(
    [],
    [
      {
        id: "x1",
        at: Date.UTC(2026, 10, 7),
        actor: "owner",
        action: "replies.send",
        summary: "Replied to a comment",
        status: "done",
      },
    ],
  );
  await act(async () => undefined);
  expect(element.textContent).toContain("Replied to a comment");
  expect(buttonNamed("Undo")).toBeUndefined();
});

it("keeps a review row with its plain reason", async () => {
  render([job({ status: "review", reviewReason: "awaiting_approval" })]);
  await act(async () => undefined);
  expect(element.textContent).toContain("Waiting for your approval");
});

const heldCampaign = {
  id: "c1",
  revision: 3,
  variants: [{ accountId: "a1", text: "Launch day" }],
};

it("approves the campaign behind a held post at its current revision", async () => {
  const client = render(
    [job({ status: "review", reviewReason: "awaiting_approval", campaignId: "c1" })],
    [],
    async (action) => (action === "campaigns.preview" ? { campaign: heldCampaign } : {}),
  );
  await act(async () => undefined);
  await act(async () => buttonNamed("Approve")!.click());
  expect(client.request).toHaveBeenCalledWith("campaigns.approveReviewed", {
    id: "c1",
    expectedRevision: 3,
  });
});

it("does not approve a held post whose campaign text changed since it was held", async () => {
  const client = render(
    [job({ status: "review", reviewReason: "awaiting_approval", campaignId: "c1" })],
    [],
    async (action) =>
      action === "campaigns.preview"
        ? { campaign: { ...heldCampaign, variants: [{ accountId: "a1", text: "Edited" }] } }
        : {},
  );
  await act(async () => undefined);
  await act(async () => buttonNamed("Approve")!.click());
  expect(client.request).not.toHaveBeenCalledWith("campaigns.approveReviewed", expect.anything());
  expect(element.textContent).toContain("The held post could not be changed.");
});

it("cancels a held post, and offers no Approve for a held draft reply", async () => {
  const client = render([
    job({ status: "review", reviewReason: "awaiting_approval", kind: "reply", draftId: "d1" }),
  ]);
  await act(async () => undefined);
  expect(buttonNamed("Approve")).toBeUndefined();
  await act(async () => buttonNamed("Cancel post")!.click());
  expect(client.request).toHaveBeenCalledWith("jobs.cancel", { id: "j1" });
});

it("names a job whose account was removed without a dangling separator", async () => {
  render([job({ accountId: "removed" })]);
  await act(async () => undefined);
  expect(element.textContent).toContain("Publishing · Removed account");
  expect(element.textContent).not.toContain("Publishing · Studio");
});
