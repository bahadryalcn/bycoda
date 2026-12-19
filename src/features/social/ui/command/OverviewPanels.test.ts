// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SocialAccount, SocialCampaign, SocialJob } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { OverviewAccountsCard } from "./OverviewAccountsCard";
import { groupNextPosts, sortOverviewAccounts } from "./overviewModel";
import { OverviewNextPosts } from "./OverviewNextPosts";
import { SummaryCards } from "./SummaryCards";
import { useOverviewData } from "./useOverviewData";

let element: HTMLDivElement;
let root: Root;

const account = (id: string, patch: Partial<SocialAccount> = {}): SocialAccount => ({
  id,
  platform: "x",
  platformId: `pid-${id}`,
  name: `Account ${id}`,
  accountType: "member",
  scopes: [],
  accessApproved: true,
  connected: true,
  paused: false,
  executorId: "exec-1",
  grants: {},
  createdAt: 1,
  ...patch,
});

const job = (id: string, patch: Partial<SocialJob> = {}): SocialJob => ({
  id,
  operationId: `op-${id}`,
  dedupeKey: `dk-${id}`,
  accountId: "a1",
  projectIds: ["p1"],
  provider: "x",
  campaignId: "c1",
  kind: "publish",
  payload: { text: "Release announcement", media: [] },
  status: "queued",
  scheduledAt: Date.now() + 3_600_000,
  attempts: 0,
  createdAt: 1,
  actorId: "owner",
  ...patch,
});

const campaign = (id: string, patch: Partial<SocialCampaign> = {}): SocialCampaign => ({
  id,
  name: `Campaign ${id}`,
  projectIds: ["p1"],
  variants: [],
  revision: 1,
  paused: false,
  createdAt: 1,
  ...patch,
});

function buttonWithText(text: string): HTMLButtonElement | undefined {
  return [...element.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === text,
  );
}

async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});

afterEach(() => {
  act(() => root.unmount());
  element.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("renders clickable Control Room KPIs with Unread and Needs attention when present", () => {
  const onNavigate = vi.fn();
  const onOpenAttention = vi.fn();
  act(() =>
    root.render(
      createElement(SummaryCards, {
        summary: { sentToday: 4, pending: 1, newPeople: 9, replyRate: 0.6, waitingForYou: 0 },
        scheduledCount: 6,
        unreadCount: 25,
        unreadHasMore: true,
        attentionCount: 3,
        onNavigate,
        onOpenAttention,
      }),
    ),
  );
  const tiles = [...element.querySelectorAll<HTMLButtonElement>("[role=group] > button")];
  expect(
    tiles.map((tile) => [tile.children[0]?.textContent, tile.children[1]?.textContent]),
  ).toEqual([
    ["Scheduled", "6"],
    ["Sent today", "4"],
    ["Unread", "25+"],
    ["Needs attention", "3"],
  ]);
  act(() => tiles[0]?.click());
  act(() => tiles[1]?.click());
  act(() => tiles[2]?.click());
  act(() => tiles[3]?.click());
  expect(onNavigate.mock.calls).toEqual([["content"], ["analytics"], ["inbox"]]);
  expect(onOpenAttention).toHaveBeenCalledTimes(1);
});

it("lists problem accounts first with Reconnect, caps at 8 rows, and navigates on click", () => {
  const onNavigate = vi.fn();
  const accounts = [
    ...Array.from({ length: 9 }, (_, i) =>
      account(`ok-${i}`, { name: `Healthy ${i}`, connection: i % 2 === 0 ? "oauth" : "token" }),
    ),
    account("broken", { name: "Expired IG", platform: "instagram", connected: false }),
  ];
  const rows = sortOverviewAccounts({
    accounts,
    capabilities: {},
    needsHumanAccountIds: new Set(),
  });
  act(() =>
    root.render(
      createElement(OverviewAccountsCard, {
        rows,
        loaded: true,
        loading: false,
        onRetry: vi.fn(),
        onNavigate,
      }),
    ),
  );
  const listItems = [...element.querySelectorAll("li")];
  expect(listItems).toHaveLength(8);
  expect(listItems[0]?.textContent).toContain("Expired IG");
  expect(listItems[0]?.textContent).toContain("Reconnect");
  expect(listItems[1]?.textContent).toContain("Connected");
  expect(buttonWithText("View all (10)")).toBeDefined();

  act(() => buttonWithText("Reconnect")?.click());
  act(() => buttonWithText("Manage")?.click());
  act(() => buttonWithText("View all (10)")?.click());
  expect(onNavigate.mock.calls).toEqual([
    ["accounts", { accountId: "broken" }],
    ["accounts"],
    ["accounts"],
  ]);
});

it("shows the empty Connect account prompt when 0 accounts are connected", () => {
  const onNavigate = vi.fn();
  act(() =>
    root.render(
      createElement(OverviewAccountsCard, {
        rows: [],
        loaded: true,
        loading: false,
        onRetry: vi.fn(),
        onNavigate,
      }),
    ),
  );
  expect(element.textContent).toContain("No social accounts connected yet.");
  act(() => buttonWithText("Connect account")?.click());
  expect(onNavigate).toHaveBeenCalledWith("accounts");
});

it("renders grouped Next posts with thumbnail and platforms, and opens the post inspector on click", () => {
  const onNavigate = vi.fn();
  const accounts = [account("a1", { platform: "x" }), account("a2", { platform: "instagram" })];
  const scheduledAt = Date.now() + 7_200_000;
  const posts = groupNextPosts({
    accounts,
    campaigns: [
      campaign("c1", {
        variants: [
          {
            accountId: "a1",
            text: "Multi-channel launch",
            media: [{ kind: "image", url: "https://cdn.example.com/post.jpg" }],
            scheduledAt,
            factIds: [],
          },
        ],
      }),
    ],
    jobs: [
      job("j1", {
        campaignId: "c1",
        accountId: "a1",
        scheduledAt,
        payload: { text: "Multi-channel launch", media: [] },
      }),
      job("j2", {
        campaignId: "c1",
        accountId: "a2",
        scheduledAt,
        payload: { text: "Multi-channel launch", media: [] },
      }),
    ],
  });
  act(() =>
    root.render(
      createElement(OverviewNextPosts, {
        posts,
        loaded: true,
        onNavigate,
      }),
    ),
  );
  expect(element.querySelectorAll("li")).toHaveLength(1);
  expect(element.querySelector("img")?.getAttribute("src")).toBe(
    "https://cdn.example.com/post.jpg",
  );
  expect(element.querySelector("time")).not.toBeNull();
  expect(
    element.querySelectorAll('[role="img"][aria-label="X"], [role="img"][aria-label="Instagram"]'),
  ).toHaveLength(2);

  act(() => element.querySelector<HTMLButtonElement>("li button")?.click());
  act(() => buttonWithText("All posts")?.click());
  expect(onNavigate.mock.calls).toEqual([["content", { campaignId: "c1" }], ["content"]]);
});

it("shows an empty Next posts state with a distinct New post button", () => {
  const onNavigate = vi.fn();
  act(() =>
    root.render(
      createElement(OverviewNextPosts, {
        posts: [],
        loaded: true,
        onNavigate,
      }),
    ),
  );
  const emptyRow = element.querySelector(".command-overview-empty");
  expect(emptyRow?.textContent).toContain("No posts scheduled in the next 14 days.");
  const newPost = buttonWithText("New post");
  expect(newPost?.closest(".command-overview-empty")).toBe(emptyRow);
  expect(newPost?.querySelector("svg")).not.toBeNull();
  act(() => newPost?.click());
  expect(onNavigate).toHaveBeenCalledWith("content", { openNew: true });
});

it("polls Control Room data while active, stops when inactive, and drops stale responses across project changes", async () => {
  vi.useFakeTimers();
  let resolveOldCampaigns!: (value: unknown) => void;
  const sectionSnapshot = vi.fn(async (input: { section?: string; projectId?: string }) => {
    if (input.section === "accounts") {
      return { snapshot: { accounts: [account("a1")], capabilities: {} } };
    }
    if (input.projectId === "p1") {
      return await new Promise((resolve) => {
        resolveOldCampaigns = resolve;
      });
    }
    return {
      snapshot: {
        jobs: [job("j-p2", { campaignId: "c-p2", payload: { text: "P2 post", media: [] } })],
        campaigns: [campaign("c-p2")],
      },
    };
  });
  const inboxUnified = vi.fn(async () => ({
    items: [{ threadId: "t1" }, { threadId: "t2" }],
    unreadable: [],
  }));
  const client = {
    sectionSnapshot,
    inbox: { unified: inboxUnified },
    browser: { needsHuman: { list: vi.fn(async () => ({ items: [] })) } },
  } as unknown as SocialClient;

  let latest!: ReturnType<typeof useOverviewData>;
  function Probe({ projectId, active }: { projectId: string; active: boolean }) {
    latest = useOverviewData(client, projectId, active);
    return null;
  }

  act(() => root.render(createElement(Probe, { projectId: "p1", active: true })));
  await settle();
  expect(sectionSnapshot).toHaveBeenCalledTimes(2);
  expect(inboxUnified).toHaveBeenCalledWith({ filter: { status: "unread" }, limit: 25 });

  // Switch project before p1 campaigns resolves; p1's late response must be dropped.
  act(() => root.render(createElement(Probe, { projectId: "p2", active: true })));
  await settle();
  await act(async () => {
    resolveOldCampaigns({
      snapshot: {
        jobs: [job("j-stale", { campaignId: "c-stale" })],
        campaigns: [campaign("c-stale")],
      },
    });
  });
  expect(latest.scheduledJobs.map((item) => item.id)).toEqual(["j-p2"]);
  expect(latest.unreadCount).toBe(2);

  // Deactivate: timer must not poll while inactive.
  const callsBeforeInactive = sectionSnapshot.mock.calls.length;
  act(() => root.render(createElement(Probe, { projectId: "p2", active: false })));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(90_000);
  });
  expect(sectionSnapshot).toHaveBeenCalledTimes(callsBeforeInactive);
});

it("degrades safely when client omits sectionSnapshot or returns non-array inbox results", async () => {
  const clientNoSnap = {
    request: vi.fn(async () => ({ notItems: true })),
  } as unknown as SocialClient;

  let latest!: ReturnType<typeof useOverviewData>;
  function Probe({ client }: { client: SocialClient }) {
    latest = useOverviewData(client, "p1", true);
    return null;
  }

  act(() => root.render(createElement(Probe, { client: clientNoSnap })));
  await settle();
  expect(latest.hasSnapshotApi).toBe(false);
  expect(latest.accounts).toEqual([]);
  expect(latest.unreadCount).toBeUndefined();
  expect(clientNoSnap.request).not.toHaveBeenCalled();

  const clientBadInbox = {
    sectionSnapshot: vi.fn(async (input: { section?: string }) =>
      input.section === "accounts"
        ? { snapshot: { accounts: [account("a1")], capabilities: {} } }
        : { snapshot: { jobs: [], campaigns: [] } },
    ),
    request: vi.fn(async () => ({ global: {}, platforms: {} })),
  } as unknown as SocialClient;
  act(() => root.render(createElement(Probe, { client: clientBadInbox })));
  await settle();
  expect(latest.accountsLoaded).toBe(true);
  expect(latest.scheduledLoaded).toBe(true);
  expect(latest.unreadCount).toBeUndefined();
});
