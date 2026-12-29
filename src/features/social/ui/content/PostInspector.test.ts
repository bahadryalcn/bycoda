// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SocialAccount, SocialCampaign, SocialJob } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { PostInspector, type PostInspectorProps } from "./PostInspector";

const openExternal = vi.hoisted(() => vi.fn(async (_url: string) => undefined));
vi.mock("../../../../platform/tauri/openExternal", () => ({ openExternal }));

let element: HTMLDivElement;
let root: Root;

const now = new Date(2026, 10, 13, 12, 0).getTime();

const accounts = [
  { id: "x1", platform: "x", name: "@studio_x", connected: true, grants: { p1: ["publish"] } },
  {
    id: "ig1",
    platform: "instagram",
    name: "@studio_ig",
    connected: true,
    grants: { p1: ["publish"] },
  },
] as unknown as SocialAccount[];

const campaign: SocialCampaign = {
  id: "camp-42",
  name: "Autumn release",
  projectIds: ["p1"],
  revision: 4,
  paused: false,
  createdAt: now - 3_600_000,
  variants: [
    {
      accountId: "x1",
      text: "Hello X followers",
      link: "https://example.test/release",
      media: [{ kind: "image", url: "https://cdn.example.test/x-shot.png", alt: "Release hero" }],
      scheduledAt: now - 1_800_000,
      factIds: [],
    },
    {
      accountId: "ig1",
      text: "Hello Instagram community",
      media: [
        { kind: "image", url: "https://cdn.example.test/ig-1.png", alt: "Slide 1" },
        { kind: "image", url: "https://cdn.example.test/ig-2.png", alt: "Slide 2" },
      ],
      scheduledAt: now - 1_800_000,
      factIds: [],
    },
  ],
};

function makeJob(patch: Partial<SocialJob>): SocialJob {
  return {
    id: "j-x",
    operationId: "op-1",
    dedupeKey: `campaign:camp-42:4:${patch.accountId ?? "x1"}`,
    accountId: "x1",
    projectIds: ["p1"],
    provider: "x",
    campaignId: "camp-42",
    kind: "publish",
    payload: { text: "Hello X followers", media: [] },
    status: "succeeded",
    scheduledAt: now - 1_800_000,
    dispatchedAt: now - 1_200_000,
    attempts: 1,
    createdAt: now - 2_400_000,
    actorId: "owner",
    ...patch,
  };
}

function inspectorProps(patch: Partial<PostInspectorProps> = {}): PostInspectorProps {
  return {
    client: { request: vi.fn(async () => ({})) } as unknown as SocialClient,
    campaign,
    jobs: [
      makeJob({
        id: "j-x",
        accountId: "x1",
        status: "succeeded",
        url: "https://x.com/studio_x/status/99",
        delivery: { status: "delivered", at: now - 1_000_000 },
      }),
      makeJob({
        id: "j-ig",
        accountId: "ig1",
        provider: "instagram",
        status: "failed",
        error: "Rate limit exceeded",
      }),
    ],
    accounts,
    projects: new Map([["p1", "Acme Studio"]]),
    shellState: { hostOnline: true, unreachable: false, aiStopped: false },
    canEditProject: true,
    onBack: vi.fn(),
    onEdit: vi.fn(),
    onChanged: vi.fn(),
    ...patch,
  };
}

function renderInspector(patch: Partial<PostInspectorProps> = {}) {
  const request = vi.fn(async () => ({}));
  const props = inspectorProps({ client: { request } as unknown as SocialClient, ...patch });
  act(() => root.render(createElement(PostInspector, props)));
  return { props, request };
}

function buttonWith(label: string) {
  return [...element.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === label,
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  openExternal.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  element.remove();
  vi.unstubAllGlobals();
});

describe("PostInspector", () => {
  it("switches accounts, shows previews, per-channel error and opens lightbox on thumbnail click", () => {
    renderInspector({ accountId: "x1" });
    expect(element.textContent).toContain("Autumn release");
    expect(element.textContent).toContain("Hello X followers");
    expect(element.textContent).not.toContain("Publishing failed for this account.");

    // Switch to the Instagram account.
    const igTab = [...element.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find(
      (tab) => tab.textContent?.includes("@studio_ig"),
    );
    expect(igTab).toBeDefined();
    act(() => igTab!.click());
    expect(element.textContent).toContain("Hello Instagram community");
    expect(element.textContent).toContain("Publishing failed for this account.");

    // Open ImageLightbox from thumbnail strip.
    const thumbButton = element.querySelector<HTMLButtonElement>('button[aria-label="Slide 1"]');
    expect(thumbButton).not.toBeNull();
    act(() => thumbButton!.click());
    expect(document.querySelector('[role="dialog"][aria-label*="Slide 1"]')).not.toBeNull();
  });

  it("displays delivery targets with external links, details and chronological history timeline", () => {
    renderInspector();
    expect(element.textContent).toContain("1 of 2 sent");
    expect(element.textContent).toContain("Hello Instagram community");
    expect(element.textContent).toContain("Delivered");
    expect(element.textContent).toContain("camp-42");
    expect(element.textContent).toContain("Acme Studio");
    expect(element.textContent).toContain("Post created");
    expect(element.textContent).toContain("Published");
    expect(element.textContent).toContain("Publishing failed");
    expect(element.textContent).toContain("Delivery status: Delivered");

    const openPost = buttonWith("Open post");
    expect(openPost).toBeDefined();
    act(() => openPost!.click());
    expect(openExternal).toHaveBeenCalledWith("https://x.com/studio_x/status/99");
  });

  it("calls a queued post whose time has passed late, unless the post is paused", () => {
    const due = makeJob({ status: "queued", dispatchedAt: undefined, scheduledAt: 1_000 });
    const ahead = { ...due, id: "j-ig", accountId: "ig1", scheduledAt: Date.now() + 3_600_000 };
    renderInspector({ jobs: [due, ahead] });
    expect(element.textContent).toContain("Late");
    expect(element.textContent).toContain("This post was due");
    renderInspector({ jobs: [due, ahead], campaign: { ...campaign, paused: true } });
    expect(element.textContent).not.toContain("Late");
    renderInspector({ jobs: [ahead] });
    expect(element.textContent).not.toContain("This post was due");
  });

  it("shows the first comment and reads its delivery state when its job is not loaded", async () => {
    const commented = {
      ...campaign,
      variants: [{ ...campaign.variants[0]!, firstComment: "Link in the replies" }],
    };
    const sent = makeJob({ id: "j-x" });
    const comment = makeJob({
      id: "j-comment",
      kind: "comment",
      campaignId: undefined,
      status: "failed",
      error: "Comments are closed",
      followUp: {
        parentJobId: "j-x",
        action: "comment",
        source: { kind: "first-comment", campaignId: "camp-42" },
      },
    });
    const sectionSnapshot = vi.fn(async () => ({ snapshot: { jobs: [comment] } }));
    const client = { request: vi.fn(), sectionSnapshot } as unknown as SocialClient;
    const cache = new QueryClient();
    const show = (jobs: SocialJob[]) =>
      act(async () =>
        root.render(
          createElement(
            QueryClientProvider,
            { client: cache },
            createElement(PostInspector, {
              ...inspectorProps({ client, campaign: commented, jobs }),
              accounts: accounts.map((account) => ({ ...account, scopes: [] })),
            }),
          ),
        ),
      );
    await show([sent]);
    await vi.waitFor(() =>
      expect(element.textContent).toContain("The first comment was not sent."),
    );
    expect(sectionSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ filters: { jobs: { firstCommentOf: "j-x" } } }),
    );
    expect(element.textContent).toContain("Link in the replies");

    // A post that is still waiting has nothing to read yet.
    sectionSnapshot.mockClear();
    await show([{ ...sent, id: "j-next", status: "queued" }]);
    expect(element.textContent).toContain("Added after the post is published.");
    expect(sectionSnapshot).not.toHaveBeenCalled();
    cache.clear();
  });

  it.each([
    ["failed", true],
    ["review", false],
    ["cancelled", false],
  ] as const)("retries a first comment that is %s: %s", async (status, offered) => {
    const variants = [{ ...campaign.variants[0]!, firstComment: "Link in the replies" }];
    const comment = makeJob({
      id: "j-comment",
      kind: "comment",
      campaignId: undefined,
      status,
      error: "Comments are closed",
      followUp: {
        parentJobId: "j-x",
        action: "comment",
        source: { kind: "first-comment", campaignId: "camp-42" },
      },
    });
    const request = vi.fn(async () => ({}));
    const props = inspectorProps({
      client: { request } as unknown as SocialClient,
      campaign: { ...campaign, variants },
      jobs: [makeJob({ id: "j-x" }), comment],
      accounts: accounts.map((account) => ({ ...account, scopes: [] })),
    });
    await act(async () =>
      root.render(
        createElement(
          QueryClientProvider,
          { client: new QueryClient() },
          createElement(PostInspector, props),
        ),
      ),
    );
    expect(element.textContent).toContain("The first comment was not sent.");
    expect(!!buttonWith("Retry comment")).toBe(offered);
    if (!offered) return;
    await act(async () => buttonWith("Retry comment")!.click());
    expect(request).toHaveBeenCalledWith("jobs.retry", { id: "j-comment" });
    expect(props.onChanged).toHaveBeenCalledTimes(1);
  });

  it("offers no retry for a failed send of an earlier version, which stays in the history", () => {
    renderInspector({
      jobs: [makeJob({ status: "failed", dedupeKey: "campaign:camp-42:3:x1", error: "Timeout" })],
    });
    expect(buttonWith("Retry")).toBeUndefined();
    expect(element.textContent).not.toContain("Publishing failed for this account.");
    expect(element.textContent).toContain("Publishing failed");
  });

  it("says why a queued post keeps its time", () => {
    const jobs = [makeJob({ status: "queued" })];
    const reason = "A repeating post is already queued, so its time can't be changed.";
    renderInspector({ jobs, fixedTimeReason: reason });
    expect(buttonWith("Change time")).toBeUndefined();
    expect(element.textContent).toContain(reason);
    renderInspector({ jobs });
    expect(buttonWith("Change time")).toBeUndefined();
  });

  it("retries failed jobs and refreshes data", async () => {
    const { props, request } = renderInspector();
    const retry = buttonWith("Retry");
    expect(retry).toBeDefined();
    await act(async () => retry!.click());
    expect(request).toHaveBeenCalledWith("jobs.retry", { id: "j-ig" });
    expect(props.onChanged).toHaveBeenCalledTimes(1);
  });

  it("does not retry another account from a successful filtered preview", async () => {
    const { request } = renderInspector({ accountId: "x1" });
    expect(buttonWith("Retry")).toBeUndefined();
    act(() =>
      [...element.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")]
        .find((b) => b.textContent?.includes("@studio_ig"))!
        .click(),
    );
    await act(async () => buttonWith("Retry")!.click());
    expect(request.mock.calls).toEqual([["jobs.retry", { id: "j-ig" }]]);
  });

  it("names a sent job that could not be cancelled and does not mark cancellation complete", async () => {
    const { request } = renderInspector({ jobs: [makeJob({ status: "queued" })] });
    request.mockResolvedValueOnce({ status: "succeeded" });
    const menu = () =>
      element.querySelector<HTMLButtonElement>('[aria-label="More actions"]')!.click();
    const cancel = () =>
      document.querySelector<HTMLElement>(
        '[role="menuitem"][aria-label="Cancel scheduled post for @studio_x"]',
      );
    act(menu);
    await act(async () => cancel()!.click());
    expect(element.textContent).toContain("Already sent for @studio_x.");
    act(menu);
    expect(cancel()).not.toBeNull();
  });
  it("refreshes after a partial retry and skips targets already accepted", async () => {
    const { request, props } = renderInspector({
      jobs: [
        makeJob({ id: "one", accountId: "x1", status: "failed" }),
        makeJob({ id: "two", accountId: "ig1", status: "failed" }),
      ],
    });
    request.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("network"));
    act(() => element.querySelector<HTMLButtonElement>('[aria-label="More actions"]')!.click());
    await act(async () =>
      document
        .querySelector<HTMLElement>(
          '[role="menuitem"][aria-label="Retry failed posts for @studio_x, @studio_ig"]',
        )!
        .click(),
    );
    expect(props.onChanged).toHaveBeenCalledTimes(1);
    expect(element.textContent).toContain("Could not retry publishing for @studio_ig.");
    act(() =>
      [...element.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")]
        .find((b) => b.textContent?.includes("@studio_ig"))!
        .click(),
    );
    await act(async () => buttonWith("Retry")!.click());
    expect(request.mock.calls).toEqual([
      ["jobs.retry", { id: "one" }],
      ["jobs.retry", { id: "two" }],
      ["jobs.retry", { id: "two" }],
    ]);
  });
  it("hides editing for sent posts and explains how to enable it on drafts", () => {
    renderInspector({ jobs: [makeJob({ status: "succeeded" })] });
    expect(buttonWith("Edit post")).toBeUndefined();
    renderInspector({ jobs: [], canEditProject: false });
    expect(buttonWith("Edit post")?.getAttribute("aria-description")).toBe(
      "Choose a project first.",
    );
  });

  it("names and cancels queued jobs and supports Back and unlocked Edit post", async () => {
    const { props, request } = renderInspector({
      jobs: [makeJob({ id: "j-q", accountId: "x1", status: "queued" })],
    });
    request.mockResolvedValueOnce({ status: "cancelled" });
    // Locked because a queued job exists.
    expect(buttonWith("Edit post")).toBeUndefined();

    act(() => element.querySelector<HTMLButtonElement>('[aria-label="More actions"]')!.click());
    const cancel = document.querySelector<HTMLElement>(
      '[role="menuitem"][aria-label="Cancel scheduled post for @studio_x"]',
    );
    expect(cancel).not.toBeNull();
    await act(async () => cancel!.click());
    expect(request).toHaveBeenCalledWith("jobs.cancel", { id: "j-q" });
    expect(props.onChanged).toHaveBeenCalledTimes(1);

    // Unlocked when only failed/cancelled jobs exist.
    const unlocked = renderInspector({
      jobs: [makeJob({ id: "j-f", accountId: "x1", status: "failed", error: "Timeout" })],
    });
    const edit = buttonWith("Edit post");
    expect(edit!.getAttribute("aria-disabled")).toBeNull();
    act(() => edit!.click());
    expect(unlocked.props.onEdit).toHaveBeenCalledWith(campaign);

    act(() => buttonWith("Back")!.click());
    expect(unlocked.props.onBack).toHaveBeenCalledTimes(1);
  });

  it("merges matching AI actions into History, surfaces by AI badge, and shows hashtag and pillar badges", async () => {
    const aiActions = vi.fn(async () => ({
      items: [
        {
          id: "ai-act-1",
          at: now - 3_000_000,
          actor: "assistant",
          action: "campaigns.create",
          summary: "campaigns.create · camp-42",
          status: "done",
        },
        {
          id: "ai-act-unrelated",
          at: now - 2_000_000,
          actor: "assistant",
          action: "campaigns.create",
          summary: "campaigns.create · camp-other",
          status: "done",
        },
      ],
    }));
    const taggedCampaign = {
      ...campaign,
      pillar: "Product launch",
      tags: ["Q4"],
      variants: [
        {
          ...campaign.variants[0]!,
          text: "Hello X followers #Bycoda #Launch",
        },
        campaign.variants[1]!,
      ],
    } as SocialCampaign;
    renderInspector({
      client: {
        request: vi.fn(async () => ({})),
        ai: { actions: aiActions },
      } as unknown as SocialClient,
      campaign: taggedCampaign,
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(aiActions).toHaveBeenCalledTimes(1);
    expect(element.textContent).toContain("by AI");
    expect(element.textContent).toContain("Post created");
    expect(element.textContent).not.toContain("campaigns.create");
    expect(element.textContent).not.toContain("campaigns.create · camp-other");
    expect(element.textContent).toContain("Product launch");
    expect(element.textContent).toContain("Q4");
    expect(element.textContent).toContain("#Bycoda");
    expect(element.textContent).toContain("#Launch");
  });

  it("loads Instagram and Facebook post metrics on demand when published targets have analytics capability", async () => {
    const fbAccount = {
      id: "fb1",
      platform: "facebook",
      accountType: "page",
      connection: "oauth",
      name: "Acme Page",
      connected: true,
      grants: { p1: ["publish"] },
    } as unknown as SocialAccount;
    const igApiAccount = {
      id: "ig1",
      platform: "instagram",
      accountType: "professional",
      connection: "oauth",
      name: "@studio_ig",
      connected: true,
      grants: { p1: ["publish"] },
    } as unknown as SocialAccount;
    const multiCampaign: SocialCampaign = {
      ...campaign,
      variants: [
        {
          accountId: "ig1",
          text: "IG post",
          media: [],
          scheduledAt: now - 1_800_000,
          factIds: [],
        },
        {
          accountId: "fb1",
          text: "FB post",
          media: [],
          scheduledAt: now - 1_800_000,
          factIds: [],
        },
      ],
    };
    const request = vi.fn(async (action: string) => {
      if (action === "instagram.insights") {
        return {
          metrics: {
            views: { value: 1200 },
            reach: { value: 950 },
            likes: { value: 84 },
            comments: { value: 12 },
            shares: { value: 9 },
            total_interactions: { value: 105 },
          },
          unavailable: [],
        };
      }
      if (action === "facebook.insights.read") {
        return {
          "fb-post-7": { views: 430, likes: 31, comments: 5, shares: 4 },
        };
      }
      return {};
    });
    const analyticsCap = {
      operation: "analytics" as const,
      status: "available" as const,
      reason: "",
      reasonCode: "api.ready",
      scopes: [],
      source: "test",
    };
    renderInspector({
      client: { request } as unknown as SocialClient,
      campaign: multiCampaign,
      accounts: [igApiAccount, fbAccount],
      capabilities: {
        ig1: [analyticsCap],
        fb1: [analyticsCap],
      },
      jobs: [
        makeJob({
          id: "j-ig-pub",
          accountId: "ig1",
          provider: "instagram",
          status: "succeeded",
          platformId: "ig-media-55",
        }),
        makeJob({
          id: "j-fb-pub",
          accountId: "fb1",
          provider: "facebook",
          status: "succeeded",
          platformId: "fb-post-7",
        }),
      ],
    });

    // On-demand: never queries insights automatically on mount.
    expect(request).not.toHaveBeenCalled();
    expect(element.textContent).toContain("Results");
    const loadButton = buttonWith("Load metrics");
    expect(loadButton).toBeDefined();

    await act(async () => loadButton!.click());
    expect(request).toHaveBeenCalledWith("instagram.insights", {
      accountId: "ig1",
      mediaId: "ig-media-55",
    });
    expect(request).toHaveBeenCalledWith("facebook.insights.read", {
      accountId: "fb1",
      postIds: ["fb-post-7"],
    });
    expect(element.textContent).toContain("Views");
    expect(element.textContent).toContain("Reach");
    expect(element.textContent).toContain("Likes");
    expect(element.textContent).toContain("Comments");
    expect(element.textContent).toContain("Shares");
    expect(element.textContent).toContain("Engagement");
    expect(element.textContent).toContain("1,200");
    expect(element.textContent).toContain("950");
    expect(element.textContent).toContain("105");
    expect(element.textContent).toContain("430");
  });
});
