// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  Capability,
  SocialAccount,
  SocialCampaign,
  SocialJob,
  SocialSnapshot,
} from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { normalizePlatformMetrics } from "./analyticsModel";
import { AnalyticsScreen } from "./AnalyticsScreen";

// Mock charts with lightweight DOM markers so happy-dom tests verify series, buckets and ranges cleanly.
vi.mock("../../../../shared/ui/Charts", () => ({
  LineChart: (props: {
    label: string;
    data: { key: string; values: Record<string, number | undefined> }[];
    series: { key: string; label: string; area?: boolean; dashed?: boolean }[];
  }) =>
    createElement(
      "div",
      {
        "data-testid": "line-chart",
        "aria-label": props.label,
        "data-points": String(props.data.length),
        "data-series": props.series.map((item) => item.key).join(","),
        "data-area": String(props.series[0]?.area ?? false),
      },
      props.series.map((item) => item.label).join(" · "),
    ),
  BarChart: (props: {
    label: string;
    period: string;
    data: { key: string; label: string; value: number }[];
  }) =>
    createElement(
      "div",
      {
        "data-testid": "bar-chart",
        "aria-label": props.label,
        "data-period": props.period,
        "data-bars": props.data.map((item) => `${item.key}:${item.value}`).join(","),
      },
      props.data.map((item) => item.label).join(" · "),
    ),
}));

vi.mock("../command/SnapchatInsights", () => ({
  SnapchatInsights: () => createElement("div", { "data-testid": "snapchat-insights" }, "Snapchat"),
}));

const DAY_MS = 24 * 60 * 60 * 1000;
const FIXED_NOW = Date.UTC(2026, 11, 18, 12, 0, 0);

let element: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  queryClient = new QueryClient();
  vi.spyOn(Date, "now").mockReturnValue(FIXED_NOW);
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});

afterEach(() => {
  act(() => root.unmount());
  element.remove();
  queryClient.clear();
  vi.restoreAllMocks();
});

const account = (id: string, patch: Partial<SocialAccount> = {}): SocialAccount =>
  ({
    id,
    platform: "x",
    platformId: `p-${id}`,
    name: `Account ${id}`,
    accountType: "member",
    scopes: [],
    accessApproved: true,
    connected: true,
    paused: false,
    executorId: "e1",
    grants: {},
    createdAt: FIXED_NOW - 100 * DAY_MS,
    ...patch,
  }) as SocialAccount;

const campaign = (id: string, patch: Partial<SocialCampaign> = {}): SocialCampaign =>
  ({
    id,
    name: `Campaign ${id}`,
    projectIds: ["proj-1"],
    variants: [
      {
        accountId: "a1",
        text: `Caption for ${id}`,
        media: [],
        scheduledAt: FIXED_NOW - 2 * DAY_MS,
        factIds: [],
      },
    ],
    revision: 1,
    paused: false,
    createdAt: FIXED_NOW - 2 * DAY_MS,
    ...patch,
  }) as SocialCampaign;

const publishJob = (id: string, patch: Partial<SocialJob> = {}): SocialJob =>
  ({
    id,
    operationId: `op-${id}`,
    dedupeKey: `dk-${id}`,
    accountId: "a1",
    projectIds: ["proj-1"],
    provider: "x",
    campaignId: "c1",
    kind: "publish",
    payload: { text: `Payload ${id}`, media: [] },
    status: "succeeded",
    scheduledAt: FIXED_NOW - 2 * DAY_MS,
    dispatchedAt: FIXED_NOW - 2 * DAY_MS,
    attempts: 1,
    createdAt: FIXED_NOW - 2 * DAY_MS,
    actorId: "owner",
    ...patch,
  }) as SocialJob;

function makeSnapshot(patch: Partial<SocialSnapshot> = {}): SocialSnapshot {
  return {
    executorId: "e1",
    hostOnline: true,
    sendingEnabled: true,
    stopped: false,
    pollingEnabled: true,
    accounts: [],
    campaigns: [],
    threads: [],
    contacts: [],
    segments: [],
    rules: [],
    jobs: [],
    drafts: [],
    profiles: [],
    capabilities: {},
    ...patch,
  };
}

function makeClient(
  sectionSnapshot: () => Promise<{ snapshot?: SocialSnapshot }>,
  summary?: () => Promise<unknown>,
): SocialClient {
  return {
    sectionSnapshot,
    ai: summary ? { summary } : {},
  } as unknown as SocialClient;
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function renderScreen(
  snapshotFn: () => Promise<{ snapshot?: SocialSnapshot }>,
  overrides: Partial<Parameters<typeof AnalyticsScreen>[0]> = {},
  summaryFn?: () => Promise<unknown>,
) {
  const onNavigate = overrides.onNavigate ?? vi.fn();
  const client = overrides.client ?? makeClient(snapshotFn, summaryFn);
  act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(AnalyticsScreen, {
          client,
          machineId: "m1",
          shellState: { hostOnline: true, unreachable: false, aiStopped: false },
          active: true,
          onNavigate,
          ...overrides,
        }),
      ),
    ),
  );
  return { onNavigate, client };
}

it("renders KPIs with delta, delivery rate meter, charts, and opens Accounts from Active accounts", async () => {
  const snap = makeSnapshot({
    accounts: [
      account("a1", { platform: "x", name: "Brand X", connected: true, paused: false }),
      account("a2", { platform: "linkedin", name: "Brand LI", connected: true, paused: true }),
    ],
    campaigns: [
      campaign("c1", {
        name: "Launch Post",
        variants: [
          {
            accountId: "a1",
            text: "Hello launch world",
            media: [],
            scheduledAt: FIXED_NOW - 2 * DAY_MS,
            factIds: [],
          },
        ],
      }),
    ],
    jobs: [
      // 3 succeeded in last 30d, 1 failed in last 30d -> 75% delivery rate
      publishJob("j1", { campaignId: "c1", accountId: "a1", dispatchedAt: FIXED_NOW - 1 * DAY_MS }),
      publishJob("j2", { campaignId: "c1", accountId: "a1", dispatchedAt: FIXED_NOW - 3 * DAY_MS }),
      publishJob("j3", {
        campaignId: "c1",
        accountId: "a1",
        dispatchedAt: FIXED_NOW - 12 * DAY_MS,
      }),
      publishJob("j4", {
        campaignId: "c1",
        accountId: "a1",
        status: "failed",
        dispatchedAt: FIXED_NOW - 4 * DAY_MS,
      }),
      // 1 succeeded in previous 30d period -> delta +2
      publishJob("j-prev", {
        campaignId: "c-old",
        accountId: "a1",
        dispatchedAt: FIXED_NOW - 40 * DAY_MS,
      }),
      // 2 scheduled
      publishJob("j-q1", {
        campaignId: "c1",
        accountId: "a1",
        status: "queued",
        dispatchedAt: undefined,
        scheduledAt: FIXED_NOW + 2 * DAY_MS,
      }),
      publishJob("j-q2", {
        campaignId: "c1",
        accountId: "a2",
        status: "queued",
        dispatchedAt: undefined,
        scheduledAt: FIXED_NOW + 3 * DAY_MS,
      }),
    ],
  });

  const { onNavigate } = renderScreen(async () => ({ snapshot: snap }));
  await flush();

  const overview = element.querySelector('[role="group"][aria-label="Overview"]');
  expect(overview?.textContent).toContain("Published");
  expect(overview?.textContent).toContain("3");
  expect(overview?.textContent).toContain("+2 vs previous period");
  expect(overview?.textContent).toContain("Scheduled");
  expect(overview?.textContent).toContain("2");
  expect(overview?.textContent).toContain("Delivery rate");
  expect(overview?.textContent).toContain("75%");
  expect(overview?.textContent).toContain("Active accounts");
  expect(overview?.textContent).toContain("1 / 2");

  const meter = element.querySelector('[role="meter"][aria-label="Delivery rate"]');
  expect(meter?.getAttribute("aria-valuenow")).toBe("75");

  const lineChart = element.querySelector('[data-testid="line-chart"]');
  expect(lineChart?.getAttribute("data-points")).toBe("30");
  expect(lineChart?.getAttribute("data-series")).toBe("published,failed");
  expect(lineChart?.getAttribute("data-area")).toBe("true");

  const barChart = element.querySelector('[data-testid="bar-chart"]');
  expect(barChart?.getAttribute("data-bars")).toContain("x:4");
  expect(barChart?.getAttribute("data-bars")).toContain("linkedin:1");

  // Clicking Active accounts tile navigates to accounts
  const activeTile = [...element.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Active accounts"),
  );
  await act(async () => activeTile?.click());
  expect(onNavigate).toHaveBeenCalledWith("accounts");
});

it("switches between 7d, 30d and 90d ranges and updates KPIs, trend buckets and posts", async () => {
  const snap = makeSnapshot({
    accounts: [account("a1", { name: "Main X" })],
    campaigns: [
      campaign("c-recent", {
        name: "Recent Post",
        createdAt: FIXED_NOW - 2 * DAY_MS,
        variants: [
          {
            accountId: "a1",
            text: "Recent",
            media: [],
            scheduledAt: FIXED_NOW - 2 * DAY_MS,
            factIds: [],
          },
        ],
      }),
      campaign("c-month", {
        name: "Mid Month Post",
        createdAt: FIXED_NOW - 18 * DAY_MS,
        variants: [
          {
            accountId: "a1",
            text: "Mid month",
            media: [],
            scheduledAt: FIXED_NOW - 18 * DAY_MS,
            factIds: [],
          },
        ],
      }),
      campaign("c-quarter", {
        name: "Quarter Post",
        createdAt: FIXED_NOW - 60 * DAY_MS,
        variants: [
          {
            accountId: "a1",
            text: "Quarter",
            media: [],
            scheduledAt: FIXED_NOW - 60 * DAY_MS,
            factIds: [],
          },
        ],
      }),
    ],
    jobs: [
      publishJob("j1", { campaignId: "c-recent", dispatchedAt: FIXED_NOW - 2 * DAY_MS }),
      publishJob("j2", { campaignId: "c-month", dispatchedAt: FIXED_NOW - 18 * DAY_MS }),
      publishJob("j3", { campaignId: "c-quarter", dispatchedAt: FIXED_NOW - 60 * DAY_MS }),
    ],
  });

  renderScreen(async () => ({ snapshot: snap }));
  await flush();

  // Default 30d: sees Recent Post and Mid Month Post, not Quarter Post
  expect(element.querySelector('[data-testid="line-chart"]')?.getAttribute("data-points")).toBe(
    "30",
  );
  expect(element.textContent).toContain("Recent Post");
  expect(element.textContent).toContain("Mid Month Post");
  expect(element.textContent).not.toContain("Quarter Post");

  // Switch to 7 days
  const btn7d = [...element.querySelectorAll("button")].find(
    (button) => button.textContent === "7 days",
  );
  await act(async () => btn7d?.click());
  expect(element.querySelector('[data-testid="line-chart"]')?.getAttribute("data-points")).toBe(
    "7",
  );
  expect(element.textContent).toContain("Recent Post");
  expect(element.textContent).not.toContain("Mid Month Post");

  // Switch to 90 days
  const btn90d = [...element.querySelectorAll("button")].find(
    (button) => button.textContent === "90 days",
  );
  await act(async () => btn90d?.click());
  expect(element.querySelector('[data-testid="line-chart"]')?.getAttribute("data-points")).toBe(
    "90",
  );
  expect(element.textContent).toContain("Quarter Post");
});

it("filters by account via navigation target and via the account selector", async () => {
  const snap = makeSnapshot({
    accounts: [
      account("a1", { platform: "x", name: "X Channel" }),
      account("a2", { platform: "instagram", name: "IG Channel" }),
    ],
    campaigns: [
      campaign("c-x", {
        name: "X Launch",
        variants: [
          {
            accountId: "a1",
            text: "On X",
            media: [],
            scheduledAt: FIXED_NOW - DAY_MS,
            factIds: [],
          },
        ],
      }),
      campaign("c-ig", {
        name: "IG Reel",
        variants: [
          {
            accountId: "a2",
            text: "On IG",
            media: [],
            scheduledAt: FIXED_NOW - DAY_MS,
            factIds: [],
          },
        ],
      }),
    ],
    jobs: [
      publishJob("j-x", { campaignId: "c-x", accountId: "a1", dispatchedAt: FIXED_NOW - DAY_MS }),
      publishJob("j-ig", { campaignId: "c-ig", accountId: "a2", dispatchedAt: FIXED_NOW - DAY_MS }),
    ],
  });

  renderScreen(async () => ({ snapshot: snap }), {
    target: { accountId: "a2", range: "7d" },
  });
  await flush();

  expect(element.textContent).toContain("IG Reel");
  expect(element.textContent).not.toContain("X Launch");
  expect(element.querySelector('[data-testid="line-chart"]')?.getAttribute("data-points")).toBe(
    "7",
  );

  // Switch account selector to "All accounts"
  const selectTrigger = element.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]');
  expect(selectTrigger).not.toBeNull();
  await act(async () => selectTrigger?.click());
  const allOption = [...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
    (option) => option.textContent?.includes("All accounts"),
  );
  await act(async () => allOption?.click());
  expect(element.textContent).toContain("X Launch");
  expect(element.textContent).toContain("IG Reel");
});

it("shows empty states with Connect account or New post CTAs", async () => {
  const { onNavigate } = renderScreen(async () => ({ snapshot: makeSnapshot() }));
  await flush();

  expect(element.textContent).toContain("No analytics yet");
  const connectBtn = [...element.querySelectorAll("button")].find(
    (button) => button.textContent === "Connect account",
  );
  expect(connectBtn).toBeTruthy();
  await act(async () => connectBtn?.click());
  expect(onNavigate).toHaveBeenCalledWith("accounts");

  // With a connected account but zero posts -> shows New post CTA
  const onNavigate2 = vi.fn();
  renderScreen(async () => ({ snapshot: makeSnapshot({ accounts: [account("a1")] }) }), {
    onNavigate: onNavigate2,
  });
  await flush();

  expect(element.textContent).toContain("No published posts yet");
  const newPostBtn = [...element.querySelectorAll("button")].find(
    (button) => button.textContent === "New post",
  );
  expect(newPostBtn).toBeTruthy();
  await act(async () => newPostBtn?.click());
  expect(onNavigate2).toHaveBeenCalledWith("content", { openNew: true });
});

it("navigates to content inspector when clicking a post row or its Inspect button", async () => {
  const snap = makeSnapshot({
    accounts: [account("a1", { platform: "linkedin", name: "Company LI" })],
    campaigns: [
      campaign("c-42", {
        name: "Q4 Release Notes",
        variants: [
          {
            accountId: "a1",
            text: "Shipping faster with Bycoda.",
            media: [],
            scheduledAt: FIXED_NOW - DAY_MS,
            factIds: [],
          },
        ],
      }),
    ],
    jobs: [
      publishJob("j-42", {
        campaignId: "c-42",
        accountId: "a1",
        dispatchedAt: FIXED_NOW - DAY_MS,
      }),
    ],
  });

  const { onNavigate } = renderScreen(async () => ({ snapshot: snap }));
  await flush();

  // Clicking Inspect button navigates to content with { campaignId }
  const inspectBtn = [...element.querySelectorAll("button")].find(
    (button) => button.textContent === "Inspect",
  );
  expect(inspectBtn).toBeTruthy();
  await act(async () => inspectBtn?.click());
  expect(onNavigate).toHaveBeenCalledWith("content", { campaignId: "c-42" });

  // Clicking table row also activates navigation
  vi.mocked(onNavigate).mockClear();
  const bodyRow = element.querySelector<HTMLTableRowElement>("tbody tr");
  expect(bodyRow).not.toBeNull();
  await act(async () => bodyRow?.click());
  expect(onNavigate).toHaveBeenCalledWith("content", { campaignId: "c-42" });

  // LinkedIn platform insights card navigates to accounts with { accountId }
  vi.mocked(onNavigate).mockClear();
  const liButton = [...element.querySelectorAll("button")].find(
    (button) => button.textContent === "Open LinkedIn analytics",
  );
  expect(liButton).toBeTruthy();
  await act(async () => liButton?.click());
  expect(onNavigate).toHaveBeenCalledWith("accounts", { accountId: "a1" });
});

it("shows error notice with retry and ignores optional ai.summary failures", async () => {
  const read = vi
    .fn<() => Promise<{ snapshot?: SocialSnapshot }>>()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({
      snapshot: makeSnapshot({ accounts: [account("a1")] }),
    });
  const failingSummary = vi.fn(async () => {
    throw new Error("summary unavailable");
  });

  renderScreen(read, {}, failingSummary);
  await flush();

  expect(element.textContent).toContain("Could not reach this computer.");
  const retry = [...element.querySelectorAll("button")].find(
    (button) => button.textContent === "Try again",
  );
  await act(async () => retry?.click());
  await flush();

  expect(read).toHaveBeenCalledTimes(2);
  expect(element.querySelector('[role="alert"]')).toBeNull();
  expect(element.textContent).toContain("No published posts yet");
});

const analyticsCapability = (): Capability => ({
  operation: "analytics",
  status: "available",
  reason: "Ready",
  reasonCode: "api.ready",
  scopes: [],
  source: "api",
});

it("normalizes Instagram, Facebook, TikTok, and X metric payloads and preserves partial failures", () => {
  const result = normalizePlatformMetrics([
    {
      account: { id: "ig-1", name: "Brand IG", platform: "instagram" },
      payload: {
        metrics: {
          views: { value: 1200 },
          reach: { value: 950 },
          likes: { value: 84 },
          comments: { value: 11 },
          shares: { value: 6 },
          follower_count: {
            points: [
              { value: 4100, endTime: "2026-12-17" },
              { value: 4250, endTime: "2026-12-18" },
            ],
          },
        },
        unavailable: [],
      },
    },
    {
      account: { id: "fb-1", name: "Brand Page", platform: "facebook" },
      payload: {
        metrics: [
          {
            name: "page_media_view",
            values: [
              { value: 300, endsAt: "2026-12-17" },
              { value: 500, endsAt: "2026-12-18" },
            ],
            available: true,
          },
          {
            name: "page_total_media_view_unique",
            values: [{ value: 620, endsAt: "2026-12-18" }],
            available: true,
          },
        ],
      },
    },
    {
      account: { id: "tt-1", name: "Brand TikTok", platform: "tiktok" },
      payload: {
        source: "display",
        posts: [{ id: "tt-post-1" }, { id: "tt-post-2" }],
        metrics: {
          "tt-post-1": { views: 1500, likes: 48, comments: 5, shares: 9 },
          "tt-post-2": { views: 500, likes: 12, comments: 2, shares: 1 },
        },
      },
    },
    {
      account: { id: "x-1", name: "Brand X", platform: "x" },
      payload: {
        profile: { followers: 1800 },
        posts: [
          {
            id: "190001",
            buckets: [
              {
                timestamp: "2026-12-17T00:00:00Z",
                metrics: { impressions: 600, likes: 10, replies: 2, retweets: 3, quote_tweets: 1 },
              },
              {
                timestamp: "2026-12-18T00:00:00Z",
                metrics: { impressions: 400, likes: 5, replies: 1, retweets: 1 },
              },
            ],
          },
        ],
        daily: [
          {
            timestamp: "2026-12-17T00:00:00Z",
            metrics: { impressions: 600, likes: 10, replies: 2, retweets: 3, quote_tweets: 1 },
          },
          {
            timestamp: "2026-12-18T00:00:00Z",
            metrics: { impressions: 400, likes: 5, replies: 1, retweets: 1 },
          },
        ],
        coverage: { requestedPosts: 1, morePostsAvailable: false, partial: false },
      },
    },
    {
      account: { id: "fb-err", name: "Broken Page", platform: "facebook" },
      error: "Token expired",
    },
  ]);

  expect(result.accounts).toHaveLength(4);
  expect(result.failures).toEqual([
    {
      accountId: "fb-err",
      accountName: "Broken Page",
      platform: "facebook",
      error: "Token expired",
    },
  ]);
  // Views/Reach rollup: IG 1200 + FB 800 + TikTok 2000 + X 1000 (impressions) = 5000
  expect(result.totals.viewsOrReach).toBe(5000);
  expect(result.totals.views).toBe(4000);
  expect(result.totals.reach).toBe(1570);
  expect(result.totals.impressions).toBe(1000);
  // Likes: IG 84 + TikTok 60 + X 15 = 159
  expect(result.totals.likes).toBe(159);
  // Comments: IG 11 + TikTok 7 + X 3 = 21
  expect(result.totals.comments).toBe(21);
  // Shares: IG 6 + TikTok 10 + X 5 = 21
  expect(result.totals.shares).toBe(21);
  // Followers: IG 4250 + X 1800 = 6050
  expect(result.totals.followers).toBe(6050);

  expect(result.byPostId["tt-post-1"]).toEqual({
    views: 1500,
    likes: 48,
    comments: 5,
    shares: 9,
  });
  expect(result.byPostId["190001"]).toEqual({
    impressions: 1000,
    likes: 15,
    comments: 3,
    shares: 5,
  });
});

it("renders live platform metrics, per-post table metrics, and degrades gracefully on partial failures", async () => {
  const igAccount = account("a-ig", {
    platform: "instagram",
    accountType: "professional",
    connection: "oauth",
    name: "Studio IG",
  });
  const fbAccount = account("a-fb", {
    platform: "facebook",
    accountType: "page",
    connection: "oauth",
    name: "Studio FB",
  });
  const ttAccount = account("a-tt", {
    platform: "tiktok",
    accountType: "member",
    connection: "oauth",
    name: "Studio TikTok",
  });
  const snap = makeSnapshot({
    accounts: [igAccount, fbAccount, ttAccount],
    capabilities: {
      "a-ig": [analyticsCapability()],
      "a-fb": [analyticsCapability()],
      "a-tt": [analyticsCapability()],
    },
    campaigns: [
      campaign("c-tt", {
        name: "TikTok Teaser",
        variants: [
          {
            accountId: "a-tt",
            text: "Watch the teaser",
            media: [],
            scheduledAt: FIXED_NOW - DAY_MS,
            factIds: [],
          },
        ],
      }),
      campaign("c-unsynced", {
        name: "IG Announcement",
        variants: [
          {
            accountId: "a-ig",
            text: "Coming soon",
            media: [],
            scheduledAt: FIXED_NOW - 2 * DAY_MS,
            factIds: [],
          },
        ],
      }),
    ],
    jobs: [
      publishJob("j-tt", {
        campaignId: "c-tt",
        accountId: "a-tt",
        provider: "tiktok",
        platformId: "77001",
        dispatchedAt: FIXED_NOW - DAY_MS,
      }),
      publishJob("j-ig", {
        campaignId: "c-unsynced",
        accountId: "a-ig",
        provider: "instagram",
        platformId: "ig-no-post-metrics",
        dispatchedAt: FIXED_NOW - 2 * DAY_MS,
      }),
    ],
  });

  const request = vi.fn(async (action: string, input?: Record<string, unknown>) => {
    if (action === "instagram.insights" && input?.accountId === "a-ig") {
      return {
        metrics: {
          views: { value: 2400 },
          reach: { value: 1900 },
          likes: { value: 120 },
          comments: { value: 14 },
          follower_count: { points: [{ value: 5100, endTime: "2026-12-18" }] },
        },
        unavailable: [],
      };
    }
    if (action === "facebook.insights.read" && input?.accountId === "a-fb") {
      throw new Error("Facebook permissions expired");
    }
    if (action === "tiktok.analytics.read" && input?.accountId === "a-tt") {
      return {
        source: "display",
        posts: [{ id: "77001" }],
        metrics: {
          "77001": { views: 1200, likes: 48, comments: 6, shares: 3 },
        },
      };
    }
    throw new Error(`Unexpected action: ${action}`);
  });

  const client = {
    sectionSnapshot: async () => ({ snapshot: snap }),
    request,
    ai: {},
  } as unknown as SocialClient;

  renderScreen(async () => ({ snapshot: snap }), { client });
  await flush();
  await flush();

  expect(request).toHaveBeenCalledWith(
    "instagram.insights",
    expect.objectContaining({ accountId: "a-ig" }),
  );
  expect(request).toHaveBeenCalledWith("facebook.insights.read", { accountId: "a-fb" });
  expect(request).toHaveBeenCalledWith("tiktok.analytics.read", { accountId: "a-tt" });

  // Live engagement KPI StatRow renders aggregated totals across IG + TikTok
  const liveGroup = element.querySelector('[role="group"][aria-label="Live engagement"]');
  expect(liveGroup?.textContent).toContain("Views / Reach");
  expect(liveGroup?.textContent).toContain("3,600");
  expect(liveGroup?.textContent).toContain("Likes");
  expect(liveGroup?.textContent).toContain("168");
  expect(liveGroup?.textContent).toContain("Comments");
  expect(liveGroup?.textContent).toContain("20");
  expect(liveGroup?.textContent).toContain("Followers");
  expect(liveGroup?.textContent).toContain("5,100");

  // Per-account metric cards render for succeeded accounts
  expect(element.textContent).toContain("Studio IG");
  expect(element.textContent).toContain("Studio TikTok");

  // Partial failure InlineMessage names the failed Facebook account without breaking the screen
  const statusNotice = element.querySelector('[role="status"]');
  expect(statusNotice?.textContent).toContain("Studio FB");
  expect(statusNotice?.textContent).toContain("Facebook permissions expired");

  // Posts table renders matched per-post metrics and "—" for unsynced posts
  const rows = [...element.querySelectorAll("tbody tr")];
  const ttRow = rows.find((row) => row.textContent?.includes("TikTok Teaser"));
  expect(ttRow?.textContent).toContain("1.2K views");
  expect(ttRow?.textContent).toContain("48 likes");

  const igRow = rows.find((row) => row.textContent?.includes("IG Announcement"));
  expect(igRow?.textContent).toContain("—");

  // Clicking "Sync metrics" triggers a fresh sync
  const callsBeforeSync = request.mock.calls.length;
  const syncButton = [...element.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Sync metrics"),
  );
  expect(syncButton).toBeTruthy();
  await act(async () => syncButton?.click());
  await flush();
  expect(request.mock.calls.length).toBeGreaterThan(callsBeforeSync);
});
