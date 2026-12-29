// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SocialAccount, SocialCampaign, SocialJob, SocialSnapshot } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { AnalyticsScreen } from "./AnalyticsScreen";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock("../../../../shared/ui/Charts", () => ({
  LineChart: () => null,
  BarChart: () => null,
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

async function flush() {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

const makeAccount = (): SocialAccount =>
  ({
    id: "a1",
    platform: "x",
    platformId: "p-a1",
    name: "Brand X",
    accountType: "member",
    scopes: [],
    accessApproved: true,
    connected: true,
    paused: false,
    executorId: "e1",
    grants: { demo: ["read", "publish"] },
    createdAt: FIXED_NOW - 100 * DAY_MS,
  }) as SocialAccount;

const makeCampaign = (index: number, ageDays = 1): SocialCampaign =>
  ({
    id: `c-${index}`,
    name: `Campaign ${index}`,
    projectIds: ["demo"],
    variants: [
      {
        accountId: "a1",
        text: `Body ${index}`,
        media: [],
        scheduledAt: FIXED_NOW - ageDays * DAY_MS,
        factIds: [],
      },
    ],
    revision: 1,
    paused: false,
    createdAt: FIXED_NOW - ageDays * DAY_MS,
  }) as SocialCampaign;

const makeJob = (index: number, patch: Partial<SocialJob> = {}): SocialJob =>
  ({
    id: `j-${index}`,
    operationId: `op-${index}`,
    dedupeKey: `dk-${index}`,
    accountId: "a1",
    projectIds: ["demo"],
    provider: "x",
    campaignId: `c-${index}`,
    kind: "publish",
    payload: { text: `Job body ${index}`, media: [] },
    status: "succeeded",
    scheduledAt: FIXED_NOW - DAY_MS,
    dispatchedAt: FIXED_NOW - DAY_MS,
    attempts: 1,
    createdAt: FIXED_NOW - DAY_MS,
    actorId: "owner",
    ...patch,
  }) as SocialJob;

it("shows job-only receipts, loads >100 campaigns and jobs via Load more, and avoids claiming complete totals while pages are missing", async () => {
  const account = makeAccount();
  // 105 campaigns and 106 jobs across 2 pages; keep 10 in the 7d window so happy-dom renders all
  // visible rows without virtualization hiding them, while page 1 still carries 100 of each.
  const allCampaigns = Array.from({ length: 105 }, (_, i) => makeCampaign(i, i < 10 ? 1 : 20));
  const page1Jobs: SocialJob[] = [
    ...Array.from({ length: 99 }, (_, i) => {
      const idx = i + 1;
      const at = FIXED_NOW - (idx < 10 ? 1 : 20) * DAY_MS;
      return makeJob(idx, { scheduledAt: at, dispatchedAt: at, createdAt: at });
    }),
    makeJob(999, {
      id: "j-orphan",
      campaignId: "c-deleted-campaign",
      payload: { text: "Job-only receipt post", media: [] },
      url: "https://example.test/orphan-receipt",
      delivery: { status: "delivered", at: FIXED_NOW - DAY_MS },
    }),
  ];
  const page2Jobs: SocialJob[] = [
    makeJob(0, {
      id: "j-0",
      campaignId: "c-0",
      url: "https://example.test/c-0-receipt",
      delivery: { status: "delivered", at: FIXED_NOW - DAY_MS },
    }),
    ...Array.from({ length: 5 }, (_, i) => makeJob(100 + i)),
  ];

  const sectionSnapshot = vi.fn(
    async (input?: { offsets?: { campaigns?: number; jobs?: number } }) => {
      const cOffset = input?.offsets?.campaigns ?? 0;
      const jOffset = input?.offsets?.jobs ?? 0;
      const snapshot: SocialSnapshot = {
        executorId: "e1",
        hostOnline: true,
        sendingEnabled: true,
        stopped: false,
        pollingEnabled: true,
        accounts: [account],
        campaigns: cOffset === 0 ? allCampaigns.slice(0, 100) : allCampaigns.slice(100),
        jobs: jOffset === 0 ? page1Jobs : page2Jobs,
        threads: [],
        contacts: [],
        segments: [],
        rules: [],
        drafts: [],
        profiles: [],
        capabilities: {},
        pages: {
          campaigns: { offset: cOffset, limit: 100, total: 105 },
          jobs: { offset: jOffset, limit: 100, total: 106 },
        },
      };
      return { snapshot };
    },
  );

  const client = {
    sectionSnapshot,
    request: vi.fn(async (action: string) =>
      action === "metrics.history"
        ? { samples: [], truncated: false }
        : {
            accountId: "a1",
            timeZone: "UTC",
            posts: 0,
            minimumPosts: 10,
            enough: false,
            times: [],
          },
    ),
    ai: {},
  } as unknown as SocialClient;

  act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(AnalyticsScreen, {
          client,
          machineId: "m1",
          projectId: "demo",
          shellState: { hostOnline: true, unreachable: false, aiStopped: false },
          active: true,
          target: { range: "7d" },
          onNavigate: vi.fn(),
        }),
      ),
    ),
  );
  await flush();

  // 1. Job-only receipt appears on page 1
  expect(element.textContent).toContain("Job-only receipt post");

  // 2. While pages are missing: Load more is visible, totals are marked partial (not complete)
  const loadMoreBtn = [...element.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "Load more",
  );
  expect(loadMoreBtn).toBeTruthy();
  const overview = element.querySelector('[role="group"][aria-label="Overview"]');
  expect(overview?.textContent).not.toContain("+10 vs previous period");
  expect(overview?.textContent).toContain("10+ posts");
  expect(overview?.textContent).toContain("Loaded pages only");

  // Campaign 0 has no job on page 1 yet, so it must NOT be labeled Draft while jobs are still missing
  const allTab = [...element.querySelectorAll<HTMLElement>('[role="radio"]')].find((node) =>
    node.textContent?.startsWith("All"),
  );
  if (allTab) {
    await act(async () => allTab.click());
  }
  const c0Before = [...element.querySelectorAll("tbody tr")].find((tr) =>
    tr.textContent?.includes("Campaign 0"),
  );
  expect(c0Before?.textContent).not.toContain("Draft");

  // 3. Clicking Load more fetches page 2 and attaches Campaign 0's receipt & delivery details
  await act(async () => loadMoreBtn?.click());
  await flush();

  expect(sectionSnapshot).toHaveBeenCalledWith(
    expect.objectContaining({ offsets: { campaigns: 100, jobs: 100 } }),
  );
  const c0After = [...element.querySelectorAll("tbody tr")].find((tr) =>
    tr.textContent?.includes("Campaign 0"),
  );
  expect(c0After?.textContent).toContain("Sent");
  expect(c0After?.querySelector('button[aria-label="Open post"]')).not.toBeNull();
  expect(
    [...element.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Load more"),
  ).toBeUndefined();
});
