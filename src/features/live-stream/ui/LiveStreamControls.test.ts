// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type {
  LiveStreamLiveStatus,
  LiveStreamStatus,
} from "../../../shared/model/host-contracts/live-stream";
import { useLiveStream } from "../hooks/useLiveStream";
import { LiveStreamConnection } from "./LiveStreamConnection";
import { LiveStreamControls } from "./LiveStreamControls";
import { LiveStreamPanel } from "./LiveStreamPanel";

const request = vi.hoisted(() => vi.fn());
vi.mock("../model/liveStreamClient", () => ({ liveStreamRequest: request }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function Controls() {
  const { accounts, live, feedback } = useLiveStream();
  return createElement(LiveStreamControls, { obs: { configured: true }, accounts, live, feedback });
}

function button(name: string, root: ParentNode = document.body) {
  return Array.from(root.querySelectorAll("button")).find(
    (element) => element.textContent === name || element.getAttribute("aria-label") === name,
  );
}

it("uses connection actions for idle and connected and keeps failure feedback", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (status: LiveStreamStatus["connection"]["status"]) =>
    act(async () => {
      root.render(
        createElement(LiveStreamConnection, {
          status: {
            connection: { platform: "tiktok", channel: "studio", attempts: 0, status },
            snapshot: {
              viewers: 0,
              totals: { diamonds: 0, gifts: 0, comments: 0, likes: 0, follows: 0, peakViewers: 0 },
              topGifters: [],
            },
            obs: { configured: false },
            eulerKeyConfigured: false,
            events: [],
          },
          feedback: {
            busy: false,
            pending: () => false,
            succeeded: () => false,
            error: () => undefined,
            run: vi.fn(),
            clear: vi.fn(),
          },
        }),
      );
    });

  try {
    await render("idle");
    expect(button("Connect", container)).toBeDefined();
    expect(container.textContent).not.toContain("Disconnected");
    await render("connected");
    expect(button("Disconnect", container)).toBeDefined();
    expect(container.textContent).not.toContain("Connected");
    await render("error");
    expect(container.textContent).toContain("Connection failed");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("shows uncertain provider state and requires owner acknowledgement before clearing it", async () => {
  const pending: LiveStreamLiveStatus = {
    state: "uncertain",
    canStop: true,
    destinations: [
      {
        accountId: "youtube-studio",
        platform: "youtube",
        label: "Stream Studio",
        orientation: "horizontal",
        state: "failed",
      },
    ],
    reason: "STOP_UNCERTAIN",
    obsStreaming: false,
    needsPlatformConfirmation: true,
  };
  const idle: LiveStreamLiveStatus = {
    state: "idle",
    canStop: false,
    destinations: [],
    managedDestination: true,
  };
  let live = pending;
  request.mockImplementation(async (method: string, params: { platformEnded?: true }) => {
    switch (method) {
      case "liveStream.live.accounts":
        return {
          accounts: [{ accountId: "youtube-studio", platform: "youtube", label: "Stream Studio" }],
        };
      case "liveStream.live.status":
        return live;
      case "liveStream.live.stop":
        if (params.platformEnded) live = idle;
        return live;
      default:
        return null;
    }
  });
  const cache = new QueryClient();
  cache.setQueryData(["liveStream.live.status"], pending);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const confirmationLabel = "Confirm broadcast ended";

  try {
    await act(async () =>
      root.render(createElement(QueryClientProvider, { client: cache }, createElement(Controls))),
    );
    expect(container.textContent).toContain("Check OBS and the platform before trying again.");
    expect(button("Start streaming", container)).toBeUndefined();

    await act(async () => button(confirmationLabel, container)?.click());
    let dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain(
      "End any live or pending broadcast on the platform before confirming.",
    );
    await act(async () => button("Cancel", dialog!)?.click());
    expect(request).not.toHaveBeenCalledWith("liveStream.live.stop", expect.anything());

    await act(async () => button(confirmationLabel, container)?.click());
    dialog = document.querySelector('[role="dialog"]');
    await act(async () => button(confirmationLabel, dialog!)?.click());
    expect(request).toHaveBeenCalledWith("liveStream.live.stop", { platformEnded: true });
    await act(async () => {
      await vi.waitFor(() => expect(cache.getQueryData(["liveStream.live.status"])).toEqual(idle));
    });
    await vi.waitFor(() =>
      expect(container.textContent).toContain(
        "Save a manual server and key under Stream credentials",
      ),
    );
    expect(button("Start streaming", container)?.getAttribute("aria-disabled")).toBe("true");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    cache.clear();
  }
});

async function withControls(
  live: LiveStreamLiveStatus,
  accounts: { accountId: string; platform: "youtube"; label: string }[],
  check: (container: HTMLElement) => Promise<void>,
) {
  request.mockReset();
  request.mockImplementation(async (method: string) => {
    if (method === "liveStream.live.accounts") return { accounts };
    if (method === "liveStream.live.status") return live;
    if (method === "liveStream.live.stop") throw new Error("connection dropped");
    return null;
  });
  const cache = new QueryClient();
  cache.setQueryData(["liveStream.live.status"], live);
  cache.setQueryData(["liveStream.live.accounts"], { accounts });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(createElement(QueryClientProvider, { client: cache }, createElement(Controls))),
    );
    await check(container);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    cache.clear();
  }
}

it("explains the destination limit and permits replacement when an account is removed", async () => {
  const accounts = Array.from({ length: 7 }, (_, index) => ({
    accountId: String(index),
    platform: "youtube" as const,
    label: `Account ${index + 1}`,
  }));
  await withControls(
    { state: "idle", canStop: false, destinations: [] },
    accounts,
    async (container) => {
      const choices = Array.from(
        container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
      );
      for (const choice of choices.slice(0, 6)) {
        await act(async () => choice.click());
      }
      expect(choices[6]?.disabled).toBe(true);
      expect(choices[7]?.disabled).toBe(false);
      expect(container.textContent).toContain("You can stream to up to 6 accounts.");
      await act(async () => choices[0]?.click());
      expect(choices[6]?.disabled).toBe(false);
    },
  );
});

it("runs only one stop request and shows its failure while the broadcast remains active", async () => {
  await withControls(
    { state: "streaming", canStop: true, destinations: [] },
    [],
    async (container) => {
      await act(async () => {
        const stop = button("Stop streaming", container)!;
        stop.click();
        stop.click();
      });
      await act(async () => {
        await vi.waitFor(() =>
          expect(container.textContent).toContain("Could not confirm the broadcast action."),
        );
      });
      expect(
        request.mock.calls.filter(([method]) => method === "liveStream.live.stop"),
      ).toHaveLength(1);
    },
  );
});

it("renders the 4-tile KPI strip without aria-pressed, focuses target sections without starting broadcasts, and exposes safe copy actions", async () => {
  request.mockReset();
  const status: LiveStreamStatus = {
    connection: { platform: "tiktok", channel: "creator_studio", attempts: 0, status: "connected" },
    snapshot: {
      viewers: 84,
      totals: { diamonds: 240, gifts: 6, comments: 31, likes: 120, follows: 5, peakViewers: 95 },
      topGifters: [],
    },
    obs: { configured: true, scene: "Main Scene" },
    eulerKeyConfigured: false,
    events: [],
  };
  const live: LiveStreamLiveStatus = {
    state: "idle",
    canStop: false,
    destinations: [],
  };
  const accounts = [
    { accountId: "yt-1", platform: "youtube" as const, label: "Main YouTube" },
    { accountId: "tt-1", platform: "tiktok" as const, label: "Creator TikTok" },
  ];
  request.mockImplementation(async (method: string) => {
    if (method === "liveStream.status") return status;
    if (method === "liveStream.report") return null;
    if (method === "liveStream.live.status") return live;
    if (method === "liveStream.live.accounts") return { accounts };
    return null;
  });

  const cache = new QueryClient();
  cache.setQueryData(["liveStream.status"], status);
  cache.setQueryData(["liveStream.report"], null);
  cache.setQueryData(["liveStream.live.status"], live);
  cache.setQueryData(["liveStream.live.accounts"], { accounts });

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(QueryClientProvider, { client: cache }, createElement(LiveStreamPanel)),
      ),
    );
    const kpiGroup = container.querySelector('[role="group"][aria-label="Live overview"]');
    expect(kpiGroup).not.toBeNull();
    const tiles = Array.from(kpiGroup!.querySelectorAll("button"));
    expect(tiles).toHaveLength(4);
    for (const tile of tiles) {
      expect(tile.hasAttribute("aria-pressed")).toBe(false);
    }
    expect(kpiGroup!.textContent).toContain("Configured");
    expect(kpiGroup!.textContent).toContain("Status unknown");
    expect(kpiGroup!.textContent).toContain("31 comments");

    for (const [index, heading] of [
      "Scene",
      "Go live",
      "Live source",
      "Session report",
    ].entries()) {
      await act(async () => tiles[index]!.click());
      const titleId = document.activeElement?.getAttribute("aria-labelledby");
      expect(document.getElementById(titleId ?? "")?.textContent).toBe(heading);
    }
    expect(
      request.mock.calls.some(([method]) => /live\.(start|stop)$|obsStream$/.test(method)),
    ).toBe(false);

    // Safe public CopyButtons exist for channel handle and OBS scene name.
    expect(button("Copy channel handle", container)).toBeDefined();
    expect(button("Copy scene name", container)).toBeDefined();

    // Selecting both horizontal and vertical accounts updates the pre-flight broadcast summary.
    const checkboxes = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    );
    await act(async () => checkboxes[0]!.click());
    await act(async () => checkboxes[1]!.click());
    const summary = container.querySelector('[aria-label="Broadcast summary"]');
    expect(summary?.textContent).toContain("Main Scene");
    expect(summary?.textContent).toContain("2 selected");
    expect(summary?.textContent).toContain("Main + Aitum Vertical");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    cache.clear();
  }
});
