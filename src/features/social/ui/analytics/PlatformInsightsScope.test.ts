// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Capability, SocialAccount, SocialSnapshot } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { AnalyticsScreen } from "./AnalyticsScreen";
import { LinkedInAnalytics } from "../linkedin/LinkedInAnalytics";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock("../../../../shared/ui/Charts", () => ({
  LineChart: () => null,
  BarChart: () => null,
}));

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
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

const analyticsCap = (): Capability => ({
  operation: "analytics",
  status: "available",
  reason: "Ready",
  reasonCode: "api.ready",
  scopes: [],
  source: "api",
});

const makeAccount = (id: string, patch: Partial<SocialAccount>): SocialAccount =>
  ({
    id,
    platform: "snapchat",
    platformId: `p-${id}`,
    name: id,
    accountType: "public_profile",
    connection: "oauth",
    scopes: [],
    accessApproved: true,
    connected: true,
    paused: false,
    executorId: "e1",
    grants: { demo: ["read", "publish"] },
    createdAt: FIXED_NOW - 10_000,
    ...patch,
  }) as SocialAccount;

const makeSnapshot = (
  accounts: SocialAccount[],
  capabilities: Record<string, Capability[]>,
): SocialSnapshot => ({
  executorId: "e1",
  hostOnline: true,
  sendingEnabled: true,
  stopped: false,
  pollingEnabled: true,
  accounts,
  campaigns: [],
  threads: [],
  contacts: [],
  segments: [],
  rules: [],
  jobs: [],
  drafts: [],
  profiles: [],
  capabilities,
});

async function pickResultsAccount(name: string) {
  const trigger = [
    ...element.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="listbox"]'),
  ].find((btn) => !btn.closest("details") && btn.getAttribute("aria-label")?.startsWith("Account"));
  if (!trigger) throw new Error("Results account picker not found");
  await act(async () => {
    trigger.click();
  });
  const option = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find((item) =>
    item.textContent?.includes(name),
  );
  if (!option) throw new Error(`Option not found: ${name}`);
  await act(async () => {
    option.click();
  });
}

function findSummary(label: string): HTMLElement | undefined {
  return [...element.querySelectorAll<HTMLElement>("summary")].find(
    (node) => node.textContent?.trim() === label,
  );
}

function findButton(label: string, scope: ParentNode = element): HTMLButtonElement | undefined {
  return [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent?.trim() === label,
  );
}

it("SnapchatInsights follows the Results account filter with no second picker, and shows a named picker under All accounts", async () => {
  const snapApi = makeAccount("snapchat-api", { name: "Fixture Snapchat API" });
  const snapRo = makeAccount("snapchat-ro", {
    name: "Fixture Snapchat Read Only",
    grants: { demo: ["read"] },
  });
  const snap = makeSnapshot([snapApi, snapRo], {
    "snapchat-api": [analyticsCap()],
    "snapchat-ro": [analyticsCap()],
  });
  const request = vi.fn(async (action: string, input?: Record<string, unknown>) => {
    if (action === "snapchat.earnings.get") {
      return {
        startDate: "2026-12-01",
        endDate: "2026-12-18",
        dataThrough: "2026-12-17",
        rows: [],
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
    return {};
  });
  const client = {
    sectionSnapshot: async () => ({ snapshot: snap }),
    request,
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
          onNavigate: vi.fn(),
        }),
      ),
    ),
  );
  await flush();

  // Open Snapchat insights under "All accounts": nested picker names the active account
  await act(async () => findSummary("Snapchat insights")?.click());
  const details = findSummary("Snapchat insights")?.closest("details");
  expect(details).not.toBeNull();
  const nestedSelectAll = details!.querySelector<HTMLButtonElement>(
    'button[aria-haspopup="listbox"]',
  );
  expect(nestedSelectAll?.textContent).toContain("Fixture Snapchat API");

  // Pick "Fixture Snapchat Read Only" in the Results account filter:
  // nested picker disappears and requests go to snapchat-ro (not snapchat-api)
  await pickResultsAccount("Fixture Snapchat Read Only");
  await flush();

  const detailsScoped = findSummary("Snapchat insights")?.closest("details");
  expect(detailsScoped).not.toBeNull();
  expect(
    detailsScoped!.querySelector('button[aria-haspopup="listbox"][aria-label^="Account"]'),
  ).toBeNull();
  expect(detailsScoped!.textContent).toContain("Fixture Snapchat Read Only");
  expect(detailsScoped!.textContent).not.toContain("Fixture Snapchat API");

  await act(async () => findSummary("Creator earnings")?.click());
  await act(async () => findButton("Read earnings", detailsScoped!)?.click());
  await flush();

  expect(request).toHaveBeenCalledWith(
    "snapchat.earnings.get",
    expect.objectContaining({ accountId: "snapchat-ro" }),
  );
  expect(request).not.toHaveBeenCalledWith(
    "snapchat.earnings.get",
    expect.objectContaining({ accountId: "snapchat-api" }),
  );
});

it("discards a late Snapchat insights response from the previously selected account", async () => {
  const snapApi = makeAccount("snapchat-api", { name: "Fixture Snapchat API" });
  const snapRo = makeAccount("snapchat-ro", { name: "Fixture Snapchat Read Only" });
  const snap = makeSnapshot([snapApi, snapRo], {
    "snapchat-api": [analyticsCap()],
    "snapchat-ro": [analyticsCap()],
  });
  let resolveSlow!: (value: unknown) => void;
  const request = vi.fn((action: string, input?: Record<string, unknown>) => {
    if (action === "snapchat.analytics.get" && input?.accountId === "snapchat-api") {
      return new Promise((resolve) => {
        resolveSlow = resolve;
      });
    }
    if (action === "metrics.history") return Promise.resolve({ samples: [], truncated: false });
    return Promise.resolve({
      accountId: String(input?.accountId ?? ""),
      timeZone: "UTC",
      posts: 0,
      minimumPosts: 10,
      enough: false,
      times: [],
    });
  });
  const client = {
    sectionSnapshot: async () => ({ snapshot: snap }),
    request,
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
          onNavigate: vi.fn(),
        }),
      ),
    ),
  );
  await flush();

  await act(async () => findSummary("Snapchat insights")?.click());
  await act(async () => findSummary("Insights")?.click());
  await act(async () => findButton("Read insights")?.click());

  // Switch to the second account while the first request is still pending
  await pickResultsAccount("Fixture Snapchat Read Only");
  await flush();

  // Now resolve the stale first-account response
  await act(async () => {
    resolveSlow({
      rows: [{ assetId: "a1", metric: "STALE_SNAP_METRIC", value: 98765 }],
    });
  });
  await flush();

  expect(element.textContent).not.toContain("STALE_SNAP_METRIC");
  expect(element.textContent).not.toContain("98,765");
});

it("LinkedInAnalytics follows the Results account filter with no second picker and discards late responses from a previous account", async () => {
  const li1 = makeAccount("li-1", {
    platform: "linkedin",
    accountType: "organization",
    name: "LinkedIn Primary",
  });
  const li2 = makeAccount("li-2", {
    platform: "linkedin",
    accountType: "organization",
    name: "LinkedIn Secondary",
  });
  let resolveSlow!: (value: unknown) => void;
  const request = vi.fn((action: string, input?: Record<string, unknown>) => {
    if (action === "linkedin.analytics" && input?.accountId === "li-1") {
      return new Promise((resolve) => {
        resolveSlow = resolve;
      });
    }
    return Promise.resolve({ metrics: { impressions: 42 } });
  });
  const client = { request } as unknown as SocialClient;

  // Test LinkedInAnalytics directly when account prop changes without remounting
  await act(async () => {
    root.render(
      createElement(LinkedInAnalytics, {
        account: li1,
        client,
        disabled: false,
      }),
    );
  });
  const readLiBtn = findButton("Read analytics");
  expect(readLiBtn).toBeTruthy();
  await act(async () => {
    readLiBtn!.click();
  });

  // Switch account prop while li-1 request is in-flight
  await act(async () => {
    root.render(
      createElement(LinkedInAnalytics, {
        account: li2,
        client,
        disabled: false,
      }),
    );
  });

  // Resolve stale li-1 response: must NOT render on li-2
  await act(async () => {
    resolveSlow({ metrics: { impressions: 99999 } });
  });
  await flush();
  expect(element.textContent).not.toContain("99,999");

  // Also verify Results account filter removes the nested LinkedIn picker when one account is selected
  const snap = makeSnapshot([li1, li2], {});
  const screenClient = {
    sectionSnapshot: async () => ({ snapshot: snap }),
    request: vi.fn(async (action: string, input?: Record<string, unknown>) => {
      if (action === "linkedin.analytics") return { metrics: { impressions: 55 } };
      if (action === "metrics.history") return { samples: [], truncated: false };
      return {
        accountId: String(input?.accountId ?? ""),
        timeZone: "UTC",
        posts: 0,
        minimumPosts: 10,
        enough: false,
        times: [],
      };
    }),
    ai: {},
  } as unknown as SocialClient;

  act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(AnalyticsScreen, {
          client: screenClient,
          machineId: "m1",
          projectId: "demo",
          shellState: { hostOnline: true, unreachable: false, aiStopped: false },
          active: true,
          onNavigate: vi.fn(),
        }),
      ),
    ),
  );
  await flush();

  // Under All accounts: nested LinkedIn account picker exists and names LinkedIn Primary
  expect(
    element.querySelector('button[aria-haspopup="listbox"][aria-label^="LinkedIn account"]')
      ?.textContent,
  ).toContain("LinkedIn Primary");

  // Select LinkedIn Secondary in Results account filter: nested picker disappears
  await pickResultsAccount("LinkedIn Secondary");
  await flush();
  expect(
    element.querySelector('button[aria-haspopup="listbox"][aria-label^="LinkedIn account"]'),
  ).toBeNull();
  await act(async () => findButton("Read analytics")?.click());
  await flush();
  expect(screenClient.request).toHaveBeenCalledWith("linkedin.analytics", {
    accountId: "li-2",
    kind: "posts",
  });
});
