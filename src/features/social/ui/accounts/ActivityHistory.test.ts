// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SocialAccount, SocialJob } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { openExternal } from "../../../../platform/tauri/openExternal";
import { ActivityHistory } from "./ActivityHistory";

vi.mock("../../../../platform/tauri/openExternal", async (original) => ({
  ...(await original<typeof import("../../../../platform/tauri/openExternal")>()),
  openExternal: vi.fn(),
}));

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

const accounts = [{ id: "a1", name: "Studio", platform: "x" }] as unknown as SocialAccount[];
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
    comments: { destination: (draftId: string) => request("comments.destination", { draftId }) },
    request: vi.fn((a: string, input: Record<string, unknown>) =>
      a === "jobs.forDraft"
        ? Promise.resolve({ jobs: jobs.filter((j) => j.draftId === input.draftId) })
        : request(a, input),
    ),
  } as unknown as SocialClient;
  act(() => root.render(createElement(ActivityHistory, { client, accounts })));
  return client;
}

it("shows a succeeded post as Sent with its account name", async () => {
  render([job({})]);
  await act(async () => undefined);
  expect(element.textContent).toContain("Publishing, Studio");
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

it.each([false, true])(
  "reviews the complete post in Posts without signing a revision (first comment %s)",
  async (first) => {
    const onNavigate = vi.fn();
    const client = render([
      job({
        status: "review",
        reviewReason: "awaiting_approval",
        ...(first
          ? {
              followUp: {
                parentJobId: "j",
                action: "comment",
                source: { kind: "first-comment", campaignId: "c1" },
              },
            }
          : { campaignId: "c1" }),
      }),
    ]);
    act(() => root.render(createElement(ActivityHistory, { client, accounts, onNavigate })));
    await act(async () => undefined);
    expect(buttonNamed("Approve")).toBeUndefined();
    expect(buttonNamed("Review")?.getAttribute("aria-label")).toMatch(/^Review.*Studio/);
    await act(async () => buttonNamed("Review")!.click());
    expect(onNavigate).toHaveBeenCalledWith("posts", {
      view: "calendar",
      campaignId: "c1",
      accountId: "a1",
      review: true,
    });
    expect(client.request).not.toHaveBeenCalled();
  },
);

it("names a target which already went out before cancellation", async () => {
  render(
    [job({ status: "review", reviewReason: "awaiting_approval", campaignId: "c1" })],
    [],
    async () => job({ status: "succeeded" }),
  );
  await act(async () => undefined);
  await act(async () => buttonNamed("Cancel post")!.click());
  expect(element.textContent).toContain("Already sent from Studio.");
});

it("reveals and focuses an older targeted job independently of the failed filter", async () => {
  const old = job({ id: "older", status: "review", reviewReason: "awaiting_approval" });
  const client = render([job({ status: "failed" })], [], async () => old);
  await act(async () => undefined);
  await act(async () =>
    [...element.querySelectorAll<HTMLElement>('[role="radio"]')]
      .find((b) => b.textContent === "Failed")!
      .click(),
  );
  await act(async () =>
    root.render(createElement(ActivityHistory, { client, accounts, highlightJobId: "older" })),
  );
  expect(client.request).toHaveBeenCalledWith("jobs.status", { id: "older" });
  expect(document.activeElement?.getAttribute("data-job-id")).toBe("older");
});

it("uses kind-aware Cancel copy on a held reply, links to Inbox, and disables writes when offline", async () => {
  const onNavigate = vi.fn();
  const client = {
    sectionSnapshot: vi.fn(async () => ({
      snapshot: {
        jobs: [
          job({
            status: "review",
            reviewReason: "awaiting_approval",
            kind: "reply",
            draftId: "d1",
            payload: { text: "Launch day", media: [], threadId: "t1" },
          }),
          job({
            id: "j2",
            status: "failed",
            payload: { text: "Failed post text", media: [] },
            error: "Platform rejected the request. Check content and account access.",
          }),
        ],
      },
    })),
    ai: {
      actions: vi.fn(async () => ({
        items: [
          {
            id: "a-blocked",
            at: Date.UTC(2026, 10, 7),
            actor: "ai",
            action: "people.update",
            summary: "Tagged people",
            status: "blocked",
          },
          {
            id: "a-undone",
            at: Date.UTC(2026, 10, 6),
            actor: "ai",
            action: "replies.send",
            summary: "Replied to support",
            status: "undone",
          },
        ],
      })),
      undo: vi.fn(async () => ({})),
    },
    request: vi.fn(async (action: string) =>
      action === "drafts.read"
        ? { id: "d1", accountId: "a1", contactId: "contact", threadId: "internal", kind: "reply" }
        : action === "thread.read"
          ? { id: "internal", accountId: "a1", contactId: "contact" }
          : job({ status: "cancelled" }),
    ),
  } as unknown as SocialClient;
  act(() =>
    root.render(createElement(ActivityHistory, { client, accounts, onNavigate, hostOnline: true })),
  );
  await act(async () => undefined);
  expect(buttonNamed("Review")).toBeDefined();
  expect(buttonNamed("Cancel post")).toBeUndefined();
  expect(element.textContent).toContain("Blocked");
  expect(element.textContent).toContain("Undone");

  await act(async () => buttonNamed("Open in Inbox")!.click());
  expect(onNavigate).toHaveBeenCalledWith("inbox", { threadId: "internal", accountId: "a1" });

  await act(async () => buttonNamed("Cancel reply")!.click());
  expect(client.request).toHaveBeenCalledWith("jobs.cancel", { id: "j1" });

  // Filter to Failed hides the review job and shows the failed one.
  const failedRadio = [...element.querySelectorAll('[role="radio"]')].find(
    (node) => node.textContent?.trim() === "Failed",
  ) as HTMLElement;
  await act(async () => failedRadio.click());
  expect(element.textContent).toContain(
    "The platform rejected the send. Check the content and account access.",
  );
  expect(element.textContent).not.toContain("Waiting for your approval");

  // Offline disables Cancel on held rows.
  act(() =>
    root.render(
      createElement(ActivityHistory, { client, accounts, onNavigate, hostOnline: false }),
    ),
  );
  await act(async () => undefined);
  const allRadio = [...element.querySelectorAll('[role="radio"]')].find(
    (node) => node.textContent?.trim() === "All",
  ) as HTMLElement;
  await act(async () => allRadio.click());
  expect(buttonNamed("Cancel reply")?.getAttribute("aria-disabled")).toBe("true");
});

it("approves a held reply job by approving its draft without double-sending, and caps preview rows with Show all", async () => {
  const heldDraft = {
    id: "d-held",
    contactId: "c1",
    threadId: "t1",
    media: [{ kind: "image" as const, url: "https://example.org/full.jpg" }],
    accountId: "a1",
    projectId: "p1",
    kind: "reply",
    text: "Launch day",
    factIds: [],
    createdAt: 1,
  };
  const onShowAll = vi.fn();
  const manyJobs = Array.from({ length: 7 }, (_, i) =>
    job({
      id: `j-${i}`,
      createdAt: Date.UTC(2026, 10, 10 - i),
      ...(i === 0
        ? {
            status: "review",
            reviewReason: "awaiting_approval",
            kind: "reply",
            draftId: "d-held",
            contactId: "c1",
            payload: { text: heldDraft.text, media: heldDraft.media, recipientId: "ana" },
          }
        : {}),
    }),
  );
  const client = {
    sectionSnapshot: vi.fn(async () => ({ snapshot: { jobs: manyJobs } })),
    ai: { actions: vi.fn(async () => ({ items: [] })), undo: vi.fn() },
    request: vi.fn(async (action: string) =>
      action === "jobs.forDraft"
        ? { jobs: [manyJobs[0]] }
        : action === "drafts.read"
          ? heldDraft
          : action === "thread.read"
            ? {
                id: "t1",
                accountId: "a1",
                contactId: "c1",
                projectId: "p1",
                kind: "message",
                events: [],
              }
            : manyJobs[0],
    ),
  } as unknown as SocialClient;

  act(() =>
    root.render(
      createElement(ActivityHistory, {
        client,
        accounts,
        embedded: true,
        previewLimit: 5,
        onShowAll,
      }),
    ),
  );
  await act(async () => undefined);
  // Preview hides the filter and caps to 5 rows with a Show all button.
  expect(element.querySelector('[role="radiogroup"]')).toBeNull();
  expect(element.querySelectorAll(".social-activity-row")).toHaveLength(5);
  await act(async () => buttonNamed("Show all")!.click());
  expect(onShowAll).toHaveBeenCalledTimes(1);

  // Approve on held reply calls drafts.read then drafts.approve (and never calls replies.send).
  await act(async () => buttonNamed("Review")!.click());
  expect(document.body.textContent).toContain("https://example.org/full.jpg");
  expect(document.body.textContent).toContain("ana");
  const photo = document.querySelector('img[src="https://example.org/full.jpg"]')!;
  const confirm = () =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === "Approve and send")!;
  expect(confirm().getAttribute("aria-disabled") === "true" || confirm().disabled).toBe(true);
  await act(async () => {
    photo.dispatchEvent(new Event("load"));
  });
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toMatch(
    /Account a1|Contact c1|Conversation · t1/,
  );
  expect(client.request).not.toHaveBeenCalledWith(
    "drafts.approve",
    expect.anything(),
    expect.anything(),
  );
  await act(async () =>
    [...document.querySelectorAll("button")]
      .find((b) => b.textContent === "Approve and send")!
      .click(),
  );
  expect(client.request).toHaveBeenCalledWith("drafts.read", { id: "d-held" });
  expect(client.request).toHaveBeenCalledWith(
    "drafts.approve",
    { id: "d-held", reviewedDraft: heldDraft },
    expect.any(String),
  );
  // This Host still reports review after approval. Keep the dialog open.
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "Approved, sending unconfirmed",
  );
  expect(client.request).not.toHaveBeenCalledWith("replies.send", expect.anything());
});

it("names a job whose account was removed without a dangling separator", async () => {
  render([job({ accountId: "removed" })]);
  await act(async () => undefined);
  expect(element.textContent).toContain("Publishing, Removed account");
  expect(element.textContent).not.toContain("Publishing, Studio");
});

it("shows an unmatched held job in full without a release button", async () => {
  const text = "Hi, " + "x".repeat(175) + "\nOnly in the missing draft.";
  render([
    job({
      kind: "reply",
      status: "review",
      reviewReason: "awaiting_approval",
      payload: { text, media: [] },
    }),
  ]);
  await act(async () => undefined);
  await act(async () => buttonNamed("Review")!.click());
  expect(document.body.textContent).toContain(text);
  expect(document.body.textContent).not.toContain("Approve and send");
});
it("does not release a second held job alongside the reviewed one", async () => {
  const held = job({
    kind: "message",
    status: "review",
    reviewReason: "awaiting_approval",
    draftId: "d",
    contactId: "c",
  });
  const client = render([held, { ...held, id: "another" }], [], async (action) =>
    action === "jobs.status"
      ? held
      : {
          id: "d",
          kind: "message",
          contactId: "c",
          accountId: "a1",
          text: "Launch day",
          factIds: [],
        },
  );
  await act(async () => undefined);
  await act(async () => buttonNamed("Review")!.click());
  expect(document.body.textContent).not.toContain("Approve and send");
  expect(client.request).not.toHaveBeenCalledWith(
    "drafts.approve",
    expect.anything(),
    expect.anything(),
  );
});
it("refuses a changed attachment after opening a release preview", async () => {
  const held = job({
    kind: "message",
    status: "review",
    reviewReason: "awaiting_approval",
    draftId: "d",
    contactId: "c",
  });
  const draft = {
    id: "d",
    kind: "message",
    contactId: "c",
    accountId: "a1",
    text: "Launch day",
    factIds: [],
  };
  let edited = false;
  const client = render([held], [], async (action) =>
    action === "jobs.status"
      ? held
      : edited
        ? { ...draft, media: [{ kind: "image", url: "https://example.org/changed.jpg" }] }
        : draft,
  );
  await act(async () => undefined);
  await act(async () => buttonNamed("Review")!.click());
  edited = true;
  await act(async () =>
    [...document.querySelectorAll("button")]
      .find((b) => b.textContent === "Approve and send")!
      .click(),
  );
  expect(document.body.textContent).toContain("This draft changed");
  expect(client.request).not.toHaveBeenCalledWith(
    "drafts.approve",
    expect.anything(),
    expect.anything(),
  );
});
it("stays on Activity when a draft points at a different account's thread", async () => {
  const onNavigate = vi.fn();
  const client = render(
    [job({ kind: "reply", draftId: "d", status: "review", reviewReason: "awaiting_approval" })],
    [],
    async (action) =>
      action === "drafts.read"
        ? { id: "d", accountId: "a1", threadId: "t", kind: "reply" }
        : { id: "t", accountId: "other" },
  );
  act(() => root.render(createElement(ActivityHistory, { client, onNavigate, accounts })));
  await act(async () => undefined);
  await act(async () => buttonNamed("Open in Inbox")!.click());
  expect(onNavigate).not.toHaveBeenCalled();
  expect(element.textContent).toContain("This conversation could not be verified");
});

it("cannot pin or cancel a project A job in project B", async () => {
  const held = job({
    id: "pin",
    projectIds: ["A"],
    status: "review",
    reviewReason: "awaiting_approval",
    campaignId: "c",
  });
  const client = render([], [], async () => held);
  for (const projectId of ["A", "B"]) {
    await act(async () =>
      root.render(
        createElement(ActivityHistory, { client, accounts, projectId, highlightJobId: held.id }),
      ),
    );
    expect(!!buttonNamed("Cancel post")).toBe(projectId === "A");
  }
  expect(element.querySelector("[data-job-id=pin]")).toBeNull();
});
it.each([
  "verified",
  "different",
  "wrong account",
  "wrong post",
  "old host",
  "id",
  "external",
  "changed",
  "image",
  "offline",
] as const)("checks the public comment destination before release (%s)", async (mode) => {
  const draft = {
    id: "d",
    kind: "comment",
    postId: "1234567890111",
    accountId: "a1",
    contactId: "c",
    text: "Hello!",
    factIds: [],
  };
  const held = job({
    kind: "comment",
    draftId: "d",
    contactId: "c",
    status: "review",
    reviewReason: "awaiting_approval",
    payload: { text: draft.text, media: [], postId: mode === "different" ? "456" : draft.postId },
  });
  const url = "https://x.com/i/status/" + draft.postId;
  const destination = vi.fn(async (input: Record<string, unknown>) => {
    expect(input).toEqual({ draftId: draft.id });
    if (mode === "old host") throw Error("Unsupported social operation.");
    if (mode === "offline") throw Error("Network failure");
    return {
      accountId: mode === "wrong account" ? "a2" : draft.accountId,
      postId: mode === "wrong post" ? "999" : draft.postId,
      ...(mode === "id" ? {} : { url, author: "Original author" }),
      ...(mode === "verified" ? { text: "The launch announcement" } : {}),
      ...(mode === "image" ? { media: "image" } : {}),
    };
  });
  const client = render([held], [], async (a, input) =>
    a === "drafts.read"
      ? draft
      : a === "jobs.status"
        ? held
        : a === "comments.destination"
          ? destination(input)
          : {},
  );
  await act(async () => undefined);
  await act(async () => buttonNamed("Review")!.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  const button = (name: string) =>
    [...dialog.querySelectorAll("button")].find((b) => b.textContent === name)!;
  const confirm = () => button("Approve and send");
  const blocked = () => confirm().disabled || confirm().getAttribute("aria-disabled") === "true";
  const approval = [
    "drafts.approve",
    { id: draft.id, reviewedDraft: draft },
    expect.any(String),
  ] as const;
  expect(client.request).not.toHaveBeenCalledWith(...approval);
  if (["different", "wrong account", "wrong post", "offline"].includes(mode)) {
    expect(confirm()).toBeUndefined();
    expect(dialog.textContent).toContain(
      mode === "offline" ? "could not be verified" : "destination post",
    );
    return;
  }
  if (mode === "verified") {
    expect(dialog.textContent).toContain("The launch announcement");
    expect(dialog.textContent).toContain("Original author");
    expect(dialog.textContent).toContain(url);
  } else if (mode === "old host") {
    expect(dialog.textContent).toContain("Update bycoda on this computer to approve this draft.");
    expect(dialog.textContent).toContain(draft.text);
    expect(confirm()).toBeUndefined();
    expect(dialog.querySelector('input[type="checkbox"]')).toBeNull();
    return;
  } else if (mode === "id") {
    expect(dialog.textContent).toContain(draft.postId);
    expect(button("Copy post ID")).toBeDefined();
    expect(blocked()).toBe(true);
    const tick = dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => tick.click());
    expect(blocked()).toBe(false);
    await act(async () => tick.click());
    expect(blocked()).toBe(true);
    await act(async () => tick.click());
  } else {
    expect(dialog.textContent).toContain(url);
    expect(dialog.textContent).toContain("Original author");
    expect(blocked()).toBe(true);
    vi.mocked(openExternal)
      .mockRejectedValueOnce(Error("Unavailable"))
      .mockResolvedValueOnce(undefined);
    await act(async () => button("Open post").click());
    expect(blocked()).toBe(true);
    expect(dialog.textContent).toContain("Could not open");
    await act(async () => button("Open post").click());
    expect(openExternal).toHaveBeenCalledWith(url);
    if (mode === "changed")
      destination.mockResolvedValueOnce({
        accountId: draft.accountId,
        postId: draft.postId,
        url: url + "2",
        author: "Original author",
      });
  }
  expect(blocked()).toBe(false);
  await act(async () => confirm().click());
  expect(destination).toHaveBeenCalledTimes(2);
  if (mode === "changed") {
    expect(client.request).not.toHaveBeenCalledWith(...approval);
    expect(dialog.textContent).toContain("Review it again");
  } else expect(client.request).toHaveBeenCalledWith(...approval);
});
