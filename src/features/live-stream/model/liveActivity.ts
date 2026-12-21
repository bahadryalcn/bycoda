import type { LiveStreamStatus } from "../../../shared/model/host-contracts/live-stream";

export type LiveStatusEvent = LiveStreamStatus["events"][number];

export type LiveActivityCategory = "all" | "comments" | "gifts" | "engagement" | "audience";

export const LIVE_ACTIVITY_LIMIT = 12;

export type LiveCategoryCounts = Record<LiveActivityCategory, number>;

export type LiveViewerTrendPoint = {
  key: string;
  at: number;
  viewers: number;
};

type Translate = (key: string, params?: Record<string, string | number>) => string;

/**
 * Matches an event kind against an activity category.
 * `stream-end` stays visible under every filter so an operator never misses the end of a broadcast.
 */
export function matchesLiveCategory(
  kind: LiveStatusEvent["kind"],
  category: LiveActivityCategory,
): boolean {
  if (category === "all" || kind === "stream-end") return true;
  switch (category) {
    case "comments":
      return kind === "comment";
    case "gifts":
      return kind === "gift";
    case "engagement":
      return kind === "like" || kind === "follow" || kind === "share";
    case "audience":
      return kind === "join" || kind === "viewers";
  }
}

/** Counts events per category across the entire retained feed (without double-counting `stream-end`). */
export function countLiveCategories(events: readonly LiveStatusEvent[]): LiveCategoryCounts {
  const counts: LiveCategoryCounts = {
    all: events.length,
    comments: 0,
    gifts: 0,
    engagement: 0,
    audience: 0,
  };
  for (const event of events) {
    switch (event.kind) {
      case "comment":
        counts.comments += 1;
        break;
      case "gift":
        counts.gifts += 1;
        break;
      case "like":
      case "follow":
      case "share":
        counts.engagement += 1;
        break;
      case "join":
      case "viewers":
        counts.audience += 1;
        break;
      case "stream-end":
        break;
    }
  }
  return counts;
}

/**
 * Filters the entire retained event feed before slicing the latest `limit` items, newest first.
 */
export function selectRecentLiveEvents(
  events: readonly LiveStatusEvent[],
  category: LiveActivityCategory,
  limit = LIVE_ACTIVITY_LIMIT,
): LiveStatusEvent[] {
  const filtered =
    category === "all"
      ? events
      : events.filter((event) => matchesLiveCategory(event.kind, category));
  return filtered.slice(-limit).reverse();
}

/**
 * Formats the secondary detail text for one live event.
 * Keeps both gift name and quantity visible when a gift event provides both `text` and `count`.
 */
export function formatLiveEventDetail(
  event: LiveStatusEvent,
  formatNumber: (value: number) => string,
  t: Translate,
): string | undefined {
  const text = event.text?.trim();
  if (event.kind === "gift") {
    if (text && event.count !== undefined) {
      return t("{p0} × {p1}", { p0: text, p1: formatNumber(event.count) });
    }
    if (text) return text;
    if (event.count !== undefined) {
      return t("{p0} gifts", { p0: formatNumber(event.count) });
    }
    return undefined;
  }
  if (event.kind === "like" && event.count !== undefined) {
    return t("{p0} likes", { p0: formatNumber(event.count) });
  }
  if (event.kind === "viewers" && event.count !== undefined) {
    return t("{p0} watching", { p0: formatNumber(event.count) });
  }
  if (text) return text;
  if (event.count !== undefined) return formatNumber(event.count);
  return undefined;
}

/**
 * Extracts chronological viewer count samples for the viewer trend chart.
 * Returns an empty list when fewer than two samples exist so the chart hides quietly.
 */
export function extractViewerTrend(events: readonly LiveStatusEvent[]): LiveViewerTrendPoint[] {
  const indexed = events
    .map((event, index) => ({ event, index }))
    .filter(
      (entry): entry is { event: LiveStatusEvent & { count: number }; index: number } =>
        entry.event.kind === "viewers" && entry.event.count !== undefined,
    );
  if (indexed.length < 2) return [];
  indexed.sort((a, b) => a.event.at - b.event.at || a.index - b.index);
  return indexed.map(({ event }) => ({
    key: event.id,
    at: event.at,
    viewers: event.count,
  }));
}

/** True when the live session snapshot already carries observed numbers worth reporting. */
export function hasSnapshotActivity(snapshot: LiveStreamStatus["snapshot"]): boolean {
  const { totals } = snapshot;
  return (
    snapshot.viewers > 0 ||
    totals.comments > 0 ||
    totals.gifts > 0 ||
    totals.diamonds > 0 ||
    totals.likes > 0 ||
    totals.follows > 0 ||
    totals.peakViewers > 0 ||
    snapshot.topGifters.length > 0
  );
}
