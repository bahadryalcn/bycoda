// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SocialSnapshot } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { AnalyticsScreen } from "./AnalyticsScreen";

vi.mock("../../../../shared/ui/Charts", () => ({
  LineChart: (props: {
    label: string;
    data: { values: Record<string, number | undefined> }[];
    series: { key: string }[];
  }) =>
    createElement("div", {
      "data-chart": props.label,
      "data-total": String(
        props.data.reduce((sum, item) => sum + (item.values[props.series[0].key] ?? 0), 0),
      ),
    }),
  BarChart: () => null,
}));

const NOW = Date.UTC(2026, 11, 18, 12);
const DAY = 24 * 60 * 60 * 1000;
let element: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  queryClient = new QueryClient();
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

const snapshot = {
  hostOnline: true,
  accounts: [{ id: "a1", platform: "x", name: "Brand X", connected: true }],
  campaigns: [
    { id: "c1", name: "Launch", createdAt: NOW - DAY, variants: [{ accountId: "a1", text: "Hi" }] },
  ],
  jobs: [
    {
      id: "j1",
      kind: "publish",
      campaignId: "c1",
      accountId: "a1",
      platformId: "p1",
      status: "succeeded",
      dispatchedAt: NOW - DAY,
      createdAt: NOW - DAY,
      payload: { text: "Hi", media: [] },
    },
  ],
  capabilities: {},
} as unknown as SocialSnapshot;

async function render(
  request: (action: string, input: Record<string, unknown>) => Promise<unknown>,
  accountId?: string,
) {
  const client = {
    sectionSnapshot: async () => ({ snapshot }),
    request: vi.fn(request),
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
          shellState: { hostOnline: true, unreachable: false, aiStopped: false },
          active: true,
          onNavigate: vi.fn(),
          target: accountId ? { accountId } : undefined,
        }),
      ),
    ),
  );
  for (let turn = 0; turn < 3; turn += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
  return client;
}

const history = (patch: object = {}) => ({
  samples: [
    { jobId: "j1", accountId: "a1", at: NOW - DAY / 2, views: 40 },
    { jobId: "j1", accountId: "a1", at: NOW - 1000, views: 90 },
  ],
  since: NOW - 3 * DAY,
  truncated: false,
  ...patch,
});

it("shows the trend as gains, the stored post metrics with their age, and asks for one account", async () => {
  const request = vi.fn(async () => history({ truncated: true }));
  await render(request);

  const chart = element.querySelector('[data-chart="Performance trend"]');
  expect(chart?.getAttribute("data-total")).toBe("90");
  expect(element.textContent).toContain("History starts from");
  expect(element.textContent).toContain("Only part of the history is shown.");
  expect(element.textContent).toContain("Pick one account to see its best times to post.");
  expect(element.querySelector("tbody tr")?.textContent).toContain("90 views");
  expect(element.querySelector("tbody tr time")?.textContent).toContain("Stored");
  expect(request).not.toHaveBeenCalledWith("metrics.bestTimes", expect.anything());
});

it("shows how many measured posts are missing, then the times once there are enough", async () => {
  let enough = false;
  await render(
    async (action) =>
      action === "metrics.history"
        ? history({ samples: [] })
        : {
            accountId: "a1",
            timeZone: "Europe/Istanbul",
            posts: enough ? 12 : 4,
            minimumPosts: 10,
            enough,
            times: enough ? [{ day: 1, hour: 9, posts: 3, score: 1.5 }] : [],
          },
    "a1",
  );
  expect(element.textContent).toContain("Measured posts still needed: 6");
  expect(element.textContent).toContain("No stored samples in this range.");

  enough = true;
  const refresh = [...element.querySelectorAll("button")].find(
    (button) => button.textContent === "Refresh",
  );
  await act(async () => refresh?.click());
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(element.textContent).toContain("Monday");
  expect(element.textContent).toContain("1.5× the average, 3 posts");
});

it("keeps the rest of the screen working against a Host without stored metrics", async () => {
  await render(async () => {
    throw new Error("Unsupported social operation.");
  }, "a1");

  expect(element.textContent).toContain("Update the Host on this computer");
  expect(element.querySelector('[role="alert"]')).toBeNull();
  expect(element.querySelector('[data-chart="Publishing trend"]')).not.toBeNull();
  expect(element.querySelector("tbody tr")?.textContent).toContain("Launch");
});

it("does not show another account's history while the new one loads", async () => {
  const request = vi.fn(async (action: string, input: Record<string, unknown>) => {
    if (action !== "metrics.history") return new Promise(() => undefined);
    return input.accountId ? new Promise(() => undefined) : history();
  });
  await render(request);
  expect(element.querySelector('[data-chart="Performance trend"]')).not.toBeNull();

  await act(async () =>
    element.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')?.click(),
  );
  const option = [...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
    (item) => item.textContent?.includes("Brand X"),
  );
  await act(async () => option?.click());
  expect(element.querySelector('[data-chart="Performance trend"]')).toBeNull();
  expect(element.querySelector("tbody tr time")?.textContent).not.toContain("Stored");
});
