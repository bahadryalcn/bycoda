import type { Announcement } from "@bycoda/account-contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ANNOUNCEMENT_POLL_MS,
  announcementIdOfFeedItem,
  markAnnouncementRead,
  createAnnouncementFeed,
  startAnnouncementPolling,
  unseenAnnouncements,
} from "./announcementFeed";
import { memoryStorage } from "./testFixtures";

const item = (
  id: string,
  severity: Announcement["severity"],
  publishedAt: string,
): Announcement => ({ id, title: id, body: "body", severity, publishedAt });
const ids = (feed: ReturnType<typeof createAnnouncementFeed>) =>
  unseenAnnouncements(feed.getSnapshot()).map((entry) => entry.id);

describe("announcement feed", () => {
  it("lists unseen announcements critical first, then newest first", () => {
    const feed = createAnnouncementFeed(memoryStorage());
    feed.setItems([
      item("a", "info", "2026-11-01T00:00:00Z"),
      item("b", "info", "2026-11-05T00:00:00Z"),
      item("c", "critical", "2026-10-01T00:00:00Z"),
    ]);
    expect(ids(feed)).toEqual(["c", "b", "a"]);
  });

  it("remembers a dismissal per id across restarts", () => {
    const storage = memoryStorage();
    const feed = createAnnouncementFeed(storage);
    feed.setItems([
      item("a", "info", "2026-11-01T00:00:00Z"),
      item("b", "info", "2026-11-02T00:00:00Z"),
    ]);
    feed.dismiss("a");
    expect(ids(feed)).toEqual(["b"]);

    const restarted = createAnnouncementFeed(storage);
    restarted.setItems(feed.getSnapshot().items);
    expect(ids(restarted)).toEqual(["b"]);
  });

  it("survives unreadable storage", () => {
    const feed = createAnnouncementFeed(
      memoryStorage({ "bycoda.account.announcements.dismissed.v1": "{oops" }),
    );
    expect(feed.getSnapshot().dismissed).toEqual([]);
  });
});

describe("announcement polling", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const setup = (
    overrides: { online?: () => boolean; fetchItems?: () => Promise<Announcement[]> } = {},
  ) => {
    const feed = { setItems: vi.fn(), setUnavailable: vi.fn() };
    const fetchItems = vi.fn(
      overrides.fetchItems ?? (async () => [item("a", "info", "2026-11-01T00:00:00Z")]),
    );
    const stop = startAnnouncementPolling({ feed, fetchItems, isOnline: overrides.online });
    return { feed, fetchItems, stop };
  };

  it("fetches at start and every interval until stopped", async () => {
    const { feed, fetchItems, stop } = setup();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchItems).toHaveBeenCalledTimes(1);
    expect(feed.setItems).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(ANNOUNCEMENT_POLL_MS);
    expect(fetchItems).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(ANNOUNCEMENT_POLL_MS);
    expect(fetchItems).toHaveBeenCalledTimes(2);
  });

  it("does nothing while offline", async () => {
    const { feed, fetchItems, stop } = setup({ online: () => false });
    await vi.advanceTimersByTimeAsync(ANNOUNCEMENT_POLL_MS);
    expect(fetchItems).not.toHaveBeenCalled();
    expect(feed.setUnavailable).toHaveBeenCalled();
    stop();
  });

  it("does not start a second fetch while one is in flight", async () => {
    let release: (items: Announcement[]) => void = () => undefined;
    const { fetchItems, stop } = setup({
      fetchItems: () => new Promise((resolve) => (release = resolve)),
    });
    await vi.advanceTimersByTimeAsync(ANNOUNCEMENT_POLL_MS);
    expect(fetchItems).toHaveBeenCalledTimes(1);
    release([]);
    stop();
  });

  it("polls again after a stalled fetch ends with a deadline error", async () => {
    let calls = 0;
    const { feed, fetchItems, stop } = setup({
      fetchItems: () =>
        ++calls === 1
          ? new Promise((_, reject) =>
              setTimeout(() => reject(new TypeError("Account request timed out")), 15_000),
            )
          : Promise.resolve([item("a", "info", "2026-11-01T00:00:00Z")]),
    });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(feed.setItems).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(ANNOUNCEMENT_POLL_MS);
    expect(fetchItems).toHaveBeenCalledTimes(2);
    expect(feed.setItems).toHaveBeenCalledTimes(1);
    stop();
  });

  it("keeps the last list when a fetch fails", async () => {
    const { feed, stop } = setup({ fetchItems: async () => Promise.reject(new Error("down")) });
    await vi.advanceTimersByTimeAsync(0);
    expect(feed.setItems).not.toHaveBeenCalled();
    expect(feed.setUnavailable).toHaveBeenCalledTimes(1);
    stop();
  });

  it("calls the feed empty only after a successful read, and keeps that list on failure", () => {
    const feed = createAnnouncementFeed(memoryStorage());
    expect(feed.getSnapshot().status).toBe("loading");
    feed.setUnavailable();
    expect(feed.getSnapshot().status).toBe("unavailable");
    feed.setItems([item("a", "info", "2026-11-01T00:00:00Z")]);
    feed.setUnavailable();
    expect(feed.getSnapshot()).toMatchObject({ status: "ready", items: [{ id: "a" }] });
    feed.clear();
    expect(feed.getSnapshot()).toMatchObject({ status: "loading", items: [] });
  });
});

describe("announcement read state", () => {
  const feedItem = (id: string, dedupeKey: string, readAt: string | null = null) => ({
    id,
    event: "announcement.published" as const,
    title: "t",
    body: "b",
    createdAt: "2026-11-01T00:00:00Z",
    readAt,
    dedupeKey,
  });

  it("maps a feed item to its announcement id", () => {
    expect(announcementIdOfFeedItem(feedItem("n1", "ann_1"))).toBe("ann_1");
    expect(announcementIdOfFeedItem(feedItem("n1", "announcement:ann_1"))).toBe("ann_1");
    expect(announcementIdOfFeedItem({ event: "summary.daily", dedupeKey: "ann_1" })).toBeNull();
  });

  it("marks only the unread feed copies of a dismissed announcement read", async () => {
    const markRead = vi.fn(async () => undefined);
    const listFeed = vi.fn(async () => ({
      items: [
        feedItem("n1", "announcement:ann_1"),
        feedItem("n2", "announcement:ann_1", "2026-11-02T00:00:00Z"),
        feedItem("n3", "announcement:ann_2"),
      ],
    }));
    await markAnnouncementRead("ann_1", { listFeed, markRead });
    expect(markRead).toHaveBeenCalledWith(["n1"]);
    markRead.mockClear();
    await markAnnouncementRead("ann_9", { listFeed, markRead });
    expect(markRead).not.toHaveBeenCalled();
  });
});
