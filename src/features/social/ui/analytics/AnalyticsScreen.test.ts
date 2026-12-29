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

const openExternalMock = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../../../../platform/tauri/openExternal", () => ({
  openExternal: openExternalMock,
}));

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

vi.mock("./SnapchatInsights", () => ({
  SnapchatInsights: () => createElement("div", { "data-testid": "snapchat-insights" }, "Snapchat"),
}));

const DAY_MS = 24 * 60 * 60 * 1000;
const FIXED_NOW = Date.UTC(2026, 11, 18, 12, 0, 0);

let element: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  queryClient = new QueryClient();
  openExternalMock.mockClear();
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
  ai: Record<string, unknown> = {},
): SocialClient {
  return {
    sectionSnapshot,
    ai,
  } as unknown as SocialClient;
}

async function flush() {
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function renderScreen(
  snapshotFn: () => Promise<{ snapshot?: SocialSnapshot }>,
  overrides: Partial<Parameters<typeof AnalyticsScreen>[0]> = {},
  ai: Record<string, unknown> = {},
) {
  const onNavigate = overrides.onNavigate ?? vi.fn();
  const client = overrides.client ?? makeClient(snapshotFn, ai);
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

const analyticsCapability = (): Capability => ({
  operation: "analytics",
  status: "available",
  reason: "Ready",
  reasonCode: "api.ready",
  scopes: [],
  source: "api",
});

it("renders unified KPIs, tabbed Publishing/Platforms charts, and delivery rate meter", async () => {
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

  renderScreen(async () => ({ snapshot: snap }));
  await flush();

  const overview = element.querySelector('[role="group"][aria-label="Overview"]');
  expect(overview?.textContent).toContain("Published");
  expect(overview?.textContent).toContain("1 post");
  expect(overview?.textContent).toContain("3 deliveries");
  expect(overview?.textContent).toContain("+2 vs previous period");
  expect(overview?.textContent).toContain("Scheduled");
  expect(overview?.textContent).toContain("2");
  expect(overview?.textContent).toContain("Delivery rate");
  expect(overview?.textContent).toContain("75%");
  expect(overview?.textContent).toContain("Failed");

  const meter = element.querySelector('[role="meter"][aria-label="Delivery rate"]');
  expect(meter?.getAttribute("aria-valuenow")).toBe("75");

  const lineChart = element.querySelector('[data-testid="line-chart"]');
  expect(lineChart?.getAttribute("data-points")).toBe("30");
  expect(lineChart?.getAttribute("data-series")).toBe("published,failed");
  expect(lineChart?.getAttribute("data-area")).toBe("true");

  // Switch chart tab to Platforms
  const platformsTab = [...element.querySelectorAll('[role="radio"]')].find(
    (node) => node.textContent === "Platforms",
  ) as HTMLElement | undefined;
  expect(platformsTab).toBeTruthy();
  await act(async () => platformsTab?.click());

  const barChart = element.querySelector('[data-testid="bar-chart"]');
  expect(barChart?.getAttribute("data-bars")).toContain("x:4");
  expect(barChart?.getAttribute("data-bars")).toContain("linkedin:1");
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

  expect(element.querySelector('[data-testid="line-chart"]')?.getAttribute("data-points")).toBe(
    "30",
  );
  expect(element.textContent).toContain("Recent Post");
  expect(element.textContent).toContain("Mid Month Post");
  expect(element.textContent).not.toContain("Quarter Post");

  const btn7d = [...element.querySelectorAll('[role="radio"]')].find(
    (node) => node.textContent === "7 days",
  ) as HTMLElement | undefined;
  await act(async () => btn7d?.click());
  expect(element.querySelector('[data-testid="line-chart"]')?.getAttribute("data-points")).toBe(
    "7",
  );
  expect(element.textContent).toContain("Recent Post");
  expect(element.textContent).not.toContain("Mid Month Post");

  const btn90d = [...element.querySelectorAll('[role="radio"]')].find(
    (node) => node.textContent === "90 days",
  ) as HTMLElement | undefined;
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
  expect(onNavigate).toHaveBeenCalledWith("accounts", { connect: true });

  // With a connected account but zero posts -> shows New post CTA
  queryClient.clear();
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
  expect(onNavigate2).toHaveBeenCalledWith("posts", { view: "calendar", openNew: true });
});

it("shows published posts by default with receipt link, toggles scheduled/drafts, and embeds LinkedIn analytics inline", async () => {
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
      campaign("c-future", {
        name: "Upcoming Teaser",
        variants: [
          {
            accountId: "a1",
            text: "Coming next week.",
            media: [],
            scheduledAt: FIXED_NOW + DAY_MS,
            factIds: [],
          },
        ],
      }),
    ],
    jobs: [
      publishJob("j-42", {
        campaignId: "c-42",
        accountId: "a1",
        url: "https://linkedin.com/feed/update/42",
        dispatchedAt: FIXED_NOW - DAY_MS,
      }),
      publishJob("j-future", {
        campaignId: "c-future",
        accountId: "a1",
        status: "queued",
        dispatchedAt: undefined,
        scheduledAt: FIXED_NOW + DAY_MS,
      }),
    ],
  });

  const { onNavigate } = renderScreen(async () => ({ snapshot: snap }));
  await flush();

  // Default table shows published posts, not upcoming drafts/scheduled
  expect(element.textContent).toContain("Q4 Release Notes");
  expect(element.textContent).not.toContain("Upcoming Teaser");

  // External receipt link opens without navigating to the inspector
  const openPostBtn = element.querySelector<HTMLButtonElement>('button[aria-label="Open post"]');
  expect(openPostBtn).not.toBeNull();
  await act(async () => openPostBtn?.click());
  expect(openExternalMock).toHaveBeenCalledWith("https://linkedin.com/feed/update/42");
  expect(onNavigate).not.toHaveBeenCalled();

  // Clicking table row navigates to Posts > Calendar with { campaignId }
  const bodyRow = element.querySelector<HTMLTableRowElement>("tbody tr");
  expect(bodyRow).not.toBeNull();
  await act(async () => bodyRow?.click());
  expect(onNavigate).toHaveBeenCalledWith("posts", { view: "calendar", campaignId: "c-42" });

  // Switch post filter to All to show scheduled & drafts
  const allTab = [...element.querySelectorAll<HTMLElement>('[role="radio"]')].find((node) =>
    node.textContent?.startsWith("All"),
  );
  expect(allTab).toBeTruthy();
  await act(async () => allTab?.click());
  expect(element.textContent).toContain("Upcoming Teaser");

  // LinkedIn analytics is embedded inline instead of redirecting to Accounts
  expect(element.textContent).toContain("LinkedIn analytics");
  expect(element.textContent).not.toContain("Open LinkedIn analytics");
});

it("opens the Create report modal and loads a Day report", async () => {
  const reportFn = vi.fn(async () => ({
    done: ["Published 2 posts"],
    results: ["140 views"],
    suggestions: ["Try morning slots"],
  }));
  const snap = makeSnapshot({
    accounts: [account("a1")],
    campaigns: [campaign("c1")],
    jobs: [publishJob("j1")],
  });

  renderScreen(async () => ({ snapshot: snap }), {}, { report: reportFn });
  await flush();

  const openReport = [...element.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === "Create report",
  );
  expect(openReport).toBeTruthy();
  await act(async () => openReport?.click());

  const dialog = document.body.querySelector('[role="dialog"]');
  expect(dialog).not.toBeNull();
  const runReport = [...dialog!.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === "Create report",
  );
  await act(async () => runReport?.click());
  await flush();

  expect(reportFn).toHaveBeenCalledWith("day");
  expect(dialog?.textContent).toContain("Published 2 posts");
  expect(dialog?.textContent).toContain("Try morning slots");
});

it("shows error notice with retry on snapshot failure", async () => {
  const read = vi
    .fn<() => Promise<{ snapshot?: SocialSnapshot }>>()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({
      snapshot: makeSnapshot({ accounts: [account("a1")] }),
    });

  renderScreen(read);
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
  expect(result.totals.viewsOrReach).toBe(5000);
  expect(result.totals.views).toBe(4000);
  expect(result.totals.reach).toBe(1570);
  expect(result.totals.impressions).toBe(1000);
  expect(result.totals.likes).toBe(159);
  expect(result.totals.comments).toBe(21);
  expect(result.totals.shares).toBe(21);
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

it("merges live engagement into the single Overview KPI row, shows compact per-account rows, and refreshes via Refresh", async () => {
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
    if (action === "metrics.history") return { samples: [], truncated: false };
    if (action === "metrics.bestTimes") {
      return {
        accountId: String(input?.accountId ?? ""),
        timeZone: "UTC",
        posts: 0,
        minimumPosts: 10,
        enough: false,
        times: [],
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

  // Single unified Overview StatRow carries aggregated engagement + published totals
  const overview = element.querySelector('[role="group"][aria-label="Overview"]');
  expect(overview?.textContent).toContain("Views / Reach");
  expect(overview?.textContent).toContain("3,600");
  expect(overview?.textContent).toContain("Engagements");
  expect(overview?.textContent).toContain("191");
  expect(overview?.textContent).toContain("Followers");
  expect(overview?.textContent).toContain("5,100");
  expect(overview?.textContent).toContain("Published");

  // Compact By account list renders succeeded accounts without duplicate Sync button
  expect(element.textContent).toContain("Studio IG");
  expect(element.textContent).toContain("Studio TikTok");
  expect(element.textContent).not.toContain("Sync metrics");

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

  // Clicking Refresh triggers a fresh live platform sync
  const callsBeforeRefresh = request.mock.calls.length;
  const refreshButton = [...element.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Refresh"),
  );
  expect(refreshButton).toBeTruthy();
  await act(async () => refreshButton?.click());
  await flush();
  expect(request.mock.calls.length).toBeGreaterThan(callsBeforeRefresh);
});

it("M08: shows Connect account empty state without zero KPI tiles when all accounts are disconnected", async () => {
  const disconnected = account("a-off", { connected: false });
  const { onNavigate } = renderScreen(
    async () => ({ snapshot: makeSnapshot({ accounts: [disconnected] }) }),
    {},
    { summary: async () => ({ sentToday: 3, replyRate: 0.25 }) },
  );
  await flush();

  expect(element.textContent).toContain("No analytics yet");
  expect(element.querySelector('[role="group"][aria-label="Overview"]')).toBeNull();
  expect(element.textContent).not.toContain("3 sent today");
  expect(element.textContent).not.toContain("Reply rate 25%");
  const connectBtn = [...element.querySelectorAll("button")].find(
    (button) => button.textContent === "Connect account",
  );
  expect(connectBtn).toBeTruthy();
  await act(async () => connectBtn?.click());
  expect(onNavigate).toHaveBeenCalledWith("accounts", { connect: true });
});

it("M08: does not leak unscoped ai.summary counts into filtered KPI tiles", async () => {
  const snap = makeSnapshot({
    accounts: [account("a1", { name: "Brand X" })],
    campaigns: [campaign("c1")],
    jobs: [publishJob("j1", { campaignId: "c1", accountId: "a1" })],
  });
  renderScreen(
    async () => ({ snapshot: snap }),
    {},
    { summary: async () => ({ sentToday: 9, replyRate: 0.42 }) },
  );
  await flush();

  expect(element.textContent).not.toContain("9 sent today");
  expect(element.textContent).not.toContain("Reply rate 42%");
});

it("M08: hides orphan live metrics chrome when Host is offline", async () => {
  const igAccount = account("a-ig", {
    platform: "instagram",
    accountType: "professional",
    connection: "oauth",
    name: "Studio IG",
  });
  const snap = makeSnapshot({
    hostOnline: false,
    accounts: [igAccount],
    capabilities: { "a-ig": [analyticsCapability()] },
    campaigns: [campaign("c1")],
    jobs: [publishJob("j1", { campaignId: "c1", accountId: "a-ig", provider: "instagram" })],
  });
  const client = {
    sectionSnapshot: async () => ({ snapshot: snap }),
    request: vi.fn(async () => ({})),
    ai: {},
  } as unknown as SocialClient;
  renderScreen(async () => ({ snapshot: snap }), {
    client,
    shellState: { hostOnline: false, unreachable: false, aiStopped: false },
  });
  await flush();

  expect(element.textContent).not.toContain("Live platform metrics");
  expect(element.textContent).not.toContain("By account");
  expect(element.textContent).not.toContain("Sync metrics");
});

it("M08: renders Snapchat and LinkedIn insights even when there are no local publish jobs", async () => {
  const snapAccount = account("a-sc", {
    platform: "snapchat",
    accountType: "public_profile",
    connection: "oauth",
    name: "Studio Snap",
  });
  const liAccount = account("a-li", {
    platform: "linkedin",
    accountType: "organization",
    connection: "oauth",
    name: "Studio LI",
  });
  const snap = makeSnapshot({
    accounts: [snapAccount, liAccount],
  });
  renderScreen(async () => ({ snapshot: snap }));
  await flush();

  expect(element.querySelector('[data-testid="snapchat-insights"]')).not.toBeNull();
  expect(element.textContent).toContain("LinkedIn analytics");
});

it("shows '1 of 2 sent' for a partly sent post and links to the failed account", async () => {
  const fb = account("a-fb", { platform: "facebook", name: "Broken Page" });
  const li = account("a-li", { platform: "linkedin", name: "Good LI" });
  const snap = makeSnapshot({
    accounts: [fb, li],
    campaigns: [
      campaign("c-mixed", {
        name: "Wartungsfenster",
        variants: [
          {
            accountId: "a-fb",
            text: "Update",
            media: [],
            scheduledAt: FIXED_NOW - DAY_MS,
            factIds: [],
          },
          {
            accountId: "a-li",
            text: "Update",
            media: [],
            scheduledAt: FIXED_NOW - DAY_MS,
            factIds: [],
          },
        ],
      }),
    ],
    jobs: [
      publishJob("j-fb", {
        campaignId: "c-mixed",
        accountId: "a-fb",
        provider: "facebook",
        status: "failed",
        scheduledAt: FIXED_NOW - DAY_MS,
        dispatchedAt: FIXED_NOW - DAY_MS,
      }),
      publishJob("j-li", {
        campaignId: "c-mixed",
        accountId: "a-li",
        provider: "linkedin",
        status: "succeeded",
        url: "https://example.test/li/1",
        scheduledAt: FIXED_NOW - DAY_MS,
        dispatchedAt: FIXED_NOW - DAY_MS,
      }),
    ],
  });

  const { onNavigate } = renderScreen(async () => ({ snapshot: snap }));
  await flush();

  const row = [...element.querySelectorAll("tbody tr")].find((item) =>
    item.textContent?.includes("Wartungsfenster"),
  );
  expect(row?.textContent).toContain("1 of 2 sent");
  expect(row?.textContent).not.toContain("Failed");

  const fixBtn = [...row!.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Broken Page"),
  );
  expect(fixBtn).toBeTruthy();
  await act(async () => fixBtn?.click());
  expect(onNavigate).toHaveBeenCalledWith("accounts", { accountId: "a-fb" });
});

it("counts posts consistently between KPI and table, shows deliveries in KPI subtitle, and excludes failed-only posts from published", async () => {
  const a1 = account("a1", { platform: "x", name: "Brand X" });
  const a2 = account("a2", { platform: "instagram", name: "Brand IG" });
  const snap = makeSnapshot({
    accounts: [a1, a2],
    campaigns: [
      campaign("c-multi", {
        name: "Multi Post",
        variants: [
          {
            accountId: "a1",
            text: "Hello",
            media: [],
            scheduledAt: FIXED_NOW - DAY_MS,
            factIds: [],
          },
          {
            accountId: "a2",
            text: "Hello",
            media: [],
            scheduledAt: FIXED_NOW - DAY_MS,
            factIds: [],
          },
        ],
      }),
      campaign("c-failed-only", {
        name: "All Failed Post",
        variants: [
          {
            accountId: "a1",
            text: "Oops",
            media: [],
            scheduledAt: FIXED_NOW - DAY_MS,
            factIds: [],
          },
          {
            accountId: "a2",
            text: "Oops",
            media: [],
            scheduledAt: FIXED_NOW - DAY_MS,
            factIds: [],
          },
        ],
      }),
    ],
    jobs: [
      publishJob("j-m1", { campaignId: "c-multi", accountId: "a1", status: "succeeded" }),
      publishJob("j-m2", {
        campaignId: "c-multi",
        accountId: "a2",
        provider: "instagram",
        status: "succeeded",
      }),
      publishJob("j-f1", { campaignId: "c-failed-only", accountId: "a1", status: "failed" }),
      publishJob("j-f2", {
        campaignId: "c-failed-only",
        accountId: "a2",
        provider: "instagram",
        status: "failed",
      }),
    ],
  });

  renderScreen(async () => ({ snapshot: snap }));
  await flush();

  // KPI and Published posts table both count 1 published post (not 2 deliveries, not the failed-only post)
  const overview = element.querySelector('[role="group"][aria-label="Overview"]');
  expect(overview?.textContent).toContain("1 post");
  expect(overview?.textContent).toContain("2 deliveries");
  expect(element.textContent).toContain("Multi Post");
  expect(element.textContent).not.toContain("All Failed Post");

  // Failed-only post stays reachable via the Failed filter with its Failed status
  const failedTab = [...element.querySelectorAll<HTMLElement>('[role="radio"]')].find((node) =>
    node.textContent?.startsWith("Failed"),
  );
  expect(failedTab).toBeTruthy();
  await act(async () => failedTab?.click());
  expect(element.textContent).toContain("Failed posts");
  expect(element.textContent).toContain("All Failed Post");
  expect(element.textContent).toContain("Failed");
  expect(element.textContent).not.toContain("Multi Post");
});
