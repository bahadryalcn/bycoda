// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PreviewFeedback, PreviewLink } from "../../model/publishingKit";
import type { SocialClient } from "../../model/socialClient";
import { SharePreviewDialog } from "./SharePreviewDialog";

const confirmDialog = vi.hoisted(() =>
  vi.fn(async (request: { onConfirm?: () => Promise<void> }) => {
    await request.onConfirm?.();
    return true;
  }),
);
vi.mock("../../../../shared/ui/ConfirmDialog", () => ({
  useConfirm: () => ({ confirm: confirmDialog, dialog: null }),
}));

const ADDRESS = "https://preview.example/social/preview/secret-token";
const link = (patch: Partial<PreviewLink> = {}): PreviewLink => ({
  id: "l1",
  campaignId: "c1",
  campaignRevision: 2,
  createdAt: Date.now() - 60_000,
  expiresAt: Date.now() + 86_400_000,
  allowFeedback: true,
  ...patch,
});

let element: HTMLDivElement;
let root: Root;
let cache: QueryClient;
let links: PreviewLink[];
let feedback: PreviewFeedback[];

/** Until every read is back and its result, which the cache hands over in the next task, is drawn. */
const settled = async () => {
  await vi.waitFor(() => expect(cache.isFetching()).toBe(0));
  await act(async () => new Promise((resolve) => setTimeout(resolve)));
};

function open(create: () => unknown = () => ({ link: links[0], url: ADDRESS }), patch = {}) {
  const request = vi.fn(async (action: string, input: Record<string, unknown>) => {
    if (action === "previewLinks.list") return links;
    if (action === "previewLinks.feedback") return feedback;
    if (action === "previewLinks.create") return create();
    if (action === "previewLinks.markRead") return { unread: 0 };
    links = links.map((item) => (item.id === input.id ? { ...item, revokedAt: Date.now() } : item));
    return links[0];
  });
  const element = createElement(SharePreviewDialog, {
    client: { request } as unknown as SocialClient,
    campaign: { id: "c1", name: "Launch week", revision: 2 },
    onClose: vi.fn(),
    ...patch,
  });
  const show = async () => {
    await act(async () =>
      root.render(createElement(QueryClientProvider, { client: cache }, element)),
    );
    await settled();
  };
  return { request, show };
}
const text = () => document.body.textContent ?? "";
const button = (label: string) =>
  [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);
const press = async (label: string) => {
  await act(async () => button(label)!.click());
  await settled();
};
const address = () =>
  [...document.querySelectorAll("input")].find((input) => input.value === ADDRESS);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  links = [];
  feedback = [];
});
afterEach(() => {
  act(() => root.unmount());
  cache.clear();
  element.remove();
  vi.unstubAllGlobals();
});

it("says who can see the post, creates a link and shows its address until it is revoked", async () => {
  const { request, show } = open(() => {
    links = [link()];
    return { link: links[0], url: ADDRESS };
  });
  await show();
  expect(text()).toContain("Anyone with the link can see this post");
  expect(text()).toContain("Feedback never approves or publishes the post.");
  await press("Create link");
  expect(request).toHaveBeenCalledWith("previewLinks.create", {
    campaignId: "c1",
    expiresInHours: 168,
    allowFeedback: true,
  });
  expect(address()).toBeDefined();
  expect(button("Copy link")).toBeDefined();
  // The address stays out of every shared cache.
  expect(
    JSON.stringify(
      cache
        .getQueryCache()
        .getAll()
        .map((query) => query.state.data),
    ),
  ).not.toContain("secret-token");
  await press("Revoke");
  expect(request).toHaveBeenCalledWith("previewLinks.revoke", { id: "l1" });
  expect(address()).toBeUndefined();
  expect(text()).toContain("Revoked");
  expect(button("Revoke")).toBeUndefined();
});

it("keeps the first address when a second link fails", async () => {
  let attempt = 0;
  await open(() => {
    if (attempt++) throw new Error("Failed");
    return { link: link(), url: ADDRESS };
  }).show();
  await press("Create link");
  await press("Create another link");
  expect(address()).toBeDefined();
  expect(text()).toContain("Could not create the link.");
});

it("stays open while the link is being created", async () => {
  let answer!: (value: unknown) => void;
  const onClose = vi.fn();
  const { show } = open(() => new Promise((resolve) => (answer = resolve)), { onClose });
  await show();
  await act(async () => button("Create link")!.click());
  const escape = () =>
    act(() =>
      document
        .querySelector('[role="dialog"]')!
        .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
  // Closing now would lose the address, which is shown only once.
  escape();
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => answer({ reason: "no_public_address" }));
  await settled();
  escape();
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("explains what to configure when the Host has no public address", async () => {
  const { show } = open(() => ({ reason: "no_public_address" }));
  await show();
  await press("Create link");
  expect(text()).toContain("BYCODA_SOCIAL_PUBLIC_MEDIA_BASE_URL");
  expect(button("Copy link")).toBeUndefined();
});

it("reports a refused link and keeps the form usable", async () => {
  const { show } = open(() => {
    throw new Error("This post already has 20 open preview links. Revoke one first.");
  });
  await show();
  await press("Create link");
  expect(text()).toContain("Could not create the link.");
  expect(button("Create link")!.getAttribute("aria-disabled")).not.toBe("true");
});

it("lists closed links without an action, and the feedback with name, decision and text", async () => {
  links = [link({ campaignRevision: 1 }), link({ id: "l2", expiresAt: Date.now() - 120_000 })];
  feedback = [
    {
      id: "f1",
      linkId: "l1",
      campaignId: "c1",
      name: "Deniz",
      decision: "changes",
      text: "Use the new logo.",
      at: Date.now(),
    },
  ];
  const { request, show } = open();
  await show();
  // Showing the answers ends their notice.
  expect(request).toHaveBeenCalledWith("previewLinks.markRead", {
    campaignId: "c1",
    until: feedback[0]!.at,
  });
  expect(text()).toContain("Shows an earlier version");
  expect(text()).toContain("Earlier version 1");
  expect(text()).toContain("Expired");
  expect(
    [...document.querySelectorAll("button")].filter((b) => b.textContent === "Revoke"),
  ).toHaveLength(1);
  for (const part of ["Deniz", "Changes requested", "Use the new logo."])
    expect(text()).toContain(part);
});

it("creates nothing while the Host is offline", async () => {
  const { request, show } = open(undefined, {
    offlineReason: "Wait until this computer is online.",
  });
  await show();
  await press("Create link");
  expect(request).not.toHaveBeenCalled();
});
