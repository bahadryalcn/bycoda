// @vitest-environment happy-dom
import type { UseQueryResult } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type {
  LiveStreamReport,
  LiveStreamStatus,
} from "../../../shared/model/host-contracts/live-stream";
import { LiveStreamActivity } from "./LiveStreamActivity";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function makeStatus(overrides: Partial<LiveStreamStatus> = {}): LiveStreamStatus {
  return {
    connection: { platform: "tiktok", channel: "studio", attempts: 0, status: "connected" },
    snapshot: {
      viewers: 0,
      totals: { diamonds: 0, gifts: 0, comments: 0, likes: 0, follows: 0, peakViewers: 0 },
      topGifters: [],
    },
    obs: { configured: true, streaming: false, scene: "Main" },
    eulerKeyConfigured: false,
    events: [],
    ...overrides,
  };
}

function makeReportQuery(
  data: LiveStreamReport | null,
): UseQueryResult<LiveStreamReport | null, Error> {
  return {
    data,
    error: null,
    isError: false,
    isPending: false,
    isFetching: false,
    refetch: vi.fn(),
  } as unknown as UseQueryResult<LiveStreamReport | null, Error>;
}

async function renderActivity(
  status: LiveStreamStatus,
  report: LiveStreamReport | null,
  check: (container: HTMLElement) => Promise<void> | void,
) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<LiveStreamActivity status={status} report={makeReportQuery(report)} />);
    });
    await check(container);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
}

function findTab(container: HTMLElement, prefix: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((tab) =>
    tab.textContent?.startsWith(prefix),
  );
}

describe("LiveStreamActivity", () => {
  it("renders nothing while idle with no events and no saved report", async () => {
    await renderActivity(
      makeStatus({
        connection: { platform: "tiktok", channel: "", attempts: 0, status: "idle" },
        events: [],
      }),
      null,
      (container) => {
        expect(container.textContent).toBe("");
      },
    );
  });

  it("renders all six session report totals including likes, follows, and peak viewers", async () => {
    const report: LiveStreamReport = {
      channel: "studio",
      platform: "tiktok",
      startedAt: Date.UTC(2026, 5, 1, 18, 0),
      totals: {
        comments: 42,
        gifts: 7,
        diamonds: 350,
        likes: 910,
        follows: 18,
        peakViewers: 265,
      },
      topGifters: [{ id: "g1", name: "Ada", diamonds: 200 }],
    };

    await renderActivity(makeStatus(), report, (container) => {
      const text = container.textContent ?? "";
      expect(text).toContain("Comments");
      expect(text).toContain("42");
      expect(text).toContain("Gifts");
      expect(text).toContain("7");
      expect(text).toContain("Diamonds");
      expect(text).toContain("350");
      expect(text).toContain("Likes");
      expect(text).toContain("910");
      expect(text).toContain("Follows");
      expect(text).toContain("18");
      expect(text).toContain("Peak viewers");
      expect(text).toContain("265");
      expect(text).toContain("Ada");
    });
  });

  it("shows gift name and quantity together, filters the full feed before slicing 12, preserves stream-end, and resets empty filters", async () => {
    const now = Date.now();
    const events: LiveStreamStatus["events"] = [
      { id: "gift-old", at: now - 30_000, kind: "gift", name: "Ada", text: "Rose", count: 5 },
      ...Array.from({ length: 13 }, (_, index) => ({
        id: `comment-${index + 1}`,
        at: now - 25_000 + index * 1_000,
        kind: "comment" as const,
        name: `User ${index + 1}`,
        text: `Message ${index + 1}`,
      })),
      { id: "end-1", at: now - 1_000, kind: "stream-end" },
    ];

    await renderActivity(makeStatus({ events }), null, async (container) => {
      // Gift is older than the latest 12 unfiltered events, so All does not include it yet.
      expect(container.textContent).not.toContain("Rose × 5");

      // Switching to Gifts filters the full retained feed before slicing, showing the gift AND stream-end.
      const giftsTab = findTab(container, "Gifts");
      expect(giftsTab).toBeDefined();
      await act(async () => giftsTab!.click());
      expect(container.textContent).toContain("Rose × 5");
      expect(container.textContent).toContain("Live stream ended");
    });

    // Without stream-end, filtering to a category with 0 matches renders filtered EmptyState with Reset.
    const commentsOnly: LiveStreamStatus["events"] = [
      { id: "c1", at: now - 5_000, kind: "comment", name: "Ada", text: "Hello!" },
    ];
    await renderActivity(makeStatus({ events: commentsOnly }), null, async (container) => {
      const giftsTab = findTab(container, "Gifts");
      await act(async () => giftsTab!.click());
      expect(container.textContent).toContain("No matching live events");

      const resetButton = Array.from(container.querySelectorAll("button")).find(
        (element) => element.textContent === "Reset",
      );
      expect(resetButton).toBeDefined();
      await act(async () => resetButton!.click());
      expect(container.textContent).toContain("Hello!");
    });
  });

  it("shows LiveViewerTrend only when at least two viewer samples exist", async () => {
    const now = Date.now();
    await renderActivity(
      makeStatus({
        events: [{ id: "v1", at: now - 5_000, kind: "viewers", count: 15 }],
      }),
      null,
      (container) => {
        expect(container.textContent).not.toContain("Viewer trend");
      },
    );

    await renderActivity(
      makeStatus({
        events: [
          { id: "v1", at: now - 10_000, kind: "viewers", count: 15 },
          { id: "v2", at: now - 5_000, kind: "viewers", count: 48 },
        ],
      }),
      null,
      (container) => {
        expect(container.textContent).toContain("Viewer trend");
      },
    );
  });
});
