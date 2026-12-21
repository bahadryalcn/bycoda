import { describe, expect, it } from "vitest";
import {
  countLiveCategories,
  extractViewerTrend,
  formatLiveEventDetail,
  hasSnapshotActivity,
  selectRecentLiveEvents,
  type LiveStatusEvent,
} from "./liveActivity";

const formatNumber = (value: number) => String(value);
const t = (key: string, params?: Record<string, string | number>) =>
  params ? key.replace(/\{(\w+)\}/g, (_, token) => String(params[token] ?? `{${token}}`)) : key;

describe("liveActivity", () => {
  it("filters the entire retained feed before slicing the latest 12 items and preserves stream-end", () => {
    const events: LiveStatusEvent[] = [
      { id: "gift-1", at: 1_000, kind: "gift", name: "Ada", text: "Rose", count: 3 },
      { id: "gift-2", at: 2_000, kind: "gift", name: "Ben", text: "Galaxy", count: 1 },
      ...Array.from({ length: 14 }, (_, index) => ({
        id: `like-${index + 1}`,
        at: 3_000 + index * 100,
        kind: "like" as const,
        name: "Fan",
        count: 5,
      })),
      { id: "end-1", at: 9_000, kind: "stream-end" },
    ];

    const gifts = selectRecentLiveEvents(events, "gifts");
    expect(gifts.map((entry) => entry.id)).toEqual(["end-1", "gift-2", "gift-1"]);

    const engagement = selectRecentLiveEvents(events, "engagement");
    expect(engagement).toHaveLength(12);
    expect(engagement[0]?.id).toBe("end-1");
    expect(engagement[1]?.id).toBe("like-14");
    expect(engagement[11]?.id).toBe("like-4");
  });

  it("counts retained events by category without inflating tabs with stream-end", () => {
    const events: LiveStatusEvent[] = [
      { id: "1", at: 1, kind: "comment", name: "A", text: "hi" },
      { id: "2", at: 2, kind: "gift", name: "B", text: "Rose", count: 2 },
      { id: "3", at: 3, kind: "like", name: "C", count: 4 },
      { id: "4", at: 4, kind: "follow", name: "D" },
      { id: "5", at: 5, kind: "share", name: "E" },
      { id: "6", at: 6, kind: "join", name: "F" },
      { id: "7", at: 7, kind: "viewers", count: 22 },
      { id: "8", at: 8, kind: "stream-end" },
    ];
    expect(countLiveCategories(events)).toEqual({
      all: 8,
      comments: 1,
      gifts: 1,
      engagement: 3,
      audience: 2,
    });
  });

  it("keeps both gift name and quantity visible when gift text is set", () => {
    expect(
      formatLiveEventDetail(
        { id: "g1", at: 1, kind: "gift", name: "Ada", text: "Rose", count: 5 },
        formatNumber,
        t,
      ),
    ).toBe("Rose × 5");
    expect(
      formatLiveEventDetail(
        { id: "g2", at: 2, kind: "gift", name: "Ada", count: 3 },
        formatNumber,
        t,
      ),
    ).toBe("3 gifts");
    expect(
      formatLiveEventDetail(
        { id: "g3", at: 3, kind: "gift", name: "Ada", text: "Rose" },
        formatNumber,
        t,
      ),
    ).toBe("Rose");
  });

  it("extracts chronological viewer samples only when at least two exist", () => {
    expect(extractViewerTrend([{ id: "v1", at: 2_000, kind: "viewers", count: 10 }])).toEqual([]);
    expect(
      extractViewerTrend([
        { id: "c1", at: 1_500, kind: "comment", text: "hello" },
        { id: "v2", at: 3_000, kind: "viewers", count: 28 },
        { id: "v1", at: 1_000, kind: "viewers", count: 12 },
        { id: "v3", at: 2_000, kind: "viewers", count: 19 },
      ]),
    ).toEqual([
      { key: "v1", at: 1_000, viewers: 12 },
      { key: "v3", at: 2_000, viewers: 19 },
      { key: "v2", at: 3_000, viewers: 28 },
    ]);
  });

  it("detects when live snapshot totals carry activity", () => {
    expect(
      hasSnapshotActivity({
        viewers: 0,
        totals: { diamonds: 0, gifts: 0, comments: 0, likes: 0, follows: 0, peakViewers: 0 },
        topGifters: [],
      }),
    ).toBe(false);
    expect(
      hasSnapshotActivity({
        viewers: 0,
        totals: { diamonds: 0, gifts: 0, comments: 0, likes: 3, follows: 0, peakViewers: 0 },
        topGifters: [],
      }),
    ).toBe(true);
  });
});
