import type { Announcement, NotificationFeed, NotificationItem } from "@bycoda/account-contracts";

const DISMISSED_KEY = "bycoda.account.announcements.dismissed.v1";
const MAX_REMEMBERED = 200;
const SEVERITY_RANK = { critical: 0, warning: 1, info: 2 } as const;

export type AnnouncementSnapshot = {
  items: readonly Announcement[];
  /** "loading" until the first read settles; only "ready" shows what the server holds. */
  status: "loading" | "ready" | "unavailable";
  /** Ids the user dismissed on this computer. */
  dismissed: readonly string[];
};

type FeedStorage = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): FeedStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function readDismissed(storage: FeedStorage | null): string[] {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(DISMISSED_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** Critical first, then newest first. */
export function sortAnnouncements(items: readonly Announcement[]): Announcement[] {
  return [...items].sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      Date.parse(b.publishedAt) - Date.parse(a.publishedAt),
  );
}

/** Active announcements the user has not dismissed here. */
export function unseenAnnouncements(snapshot: AnnouncementSnapshot): Announcement[] {
  const seen = new Set(snapshot.dismissed);
  return sortAnnouncements(snapshot.items.filter((item) => !seen.has(item.id)));
}

/**
 * The announcements of this window and which of them were dismissed. Dismissals are remembered
 * per id in local storage; snapshots are replaced, never mutated, for `useSyncExternalStore`.
 * shortcut: a dismissal in a second window shows here after the next restart, not live.
 */
export function createAnnouncementFeed(storage: FeedStorage | null = defaultStorage()) {
  let snapshot: AnnouncementSnapshot = {
    items: [],
    status: "loading",
    dismissed: readDismissed(storage),
  };
  const listeners = new Set<() => void>();
  const update = (next: AnnouncementSnapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setItems(items: readonly Announcement[]) {
      update({ ...snapshot, items, status: "ready" });
    },
    /** A read did not happen or failed; an earlier successful list stays. */
    setUnavailable() {
      if (snapshot.status === "loading") update({ ...snapshot, status: "unavailable" });
    },
    clear() {
      if (snapshot.status !== "loading") update({ ...snapshot, items: [], status: "loading" });
    },
    dismiss(id: string) {
      if (snapshot.dismissed.includes(id)) return;
      const dismissed = [...snapshot.dismissed, id].slice(-MAX_REMEMBERED);
      try {
        storage?.setItem(DISMISSED_KEY, JSON.stringify(dismissed));
      } catch {
        // -- storage full or blocked: the dismissal still holds until restart.
      }
      update({ ...snapshot, dismissed });
    },
  };
}
export type AnnouncementFeed = ReturnType<typeof createAnnouncementFeed>;
export const announcementFeed = createAnnouncementFeed();

export const ANNOUNCEMENT_POLL_MS = 3 * 60 * 60_000;

export type AnnouncementPollDeps = {
  feed: Pick<AnnouncementFeed, "setItems" | "setUnavailable">;
  fetchItems: () => Promise<readonly Announcement[]>;
  intervalMs?: number;
  isOnline?: () => boolean;
};

/**
 * Fetches at start, when the connection returns and every few hours. Nothing runs while
 * offline or while a fetch is in flight; failures keep what was last shown, and before the first
 * success they mark the feed unavailable. Callers start it only for a signed-in account.
 */
export function startAnnouncementPolling(deps: AnnouncementPollDeps): () => void {
  const online =
    deps.isOnline ?? (() => typeof navigator === "undefined" || navigator.onLine !== false);
  let running = false;
  let stopped = false;
  const poll = () => {
    if (running || stopped) return;
    if (!online()) return deps.feed.setUnavailable();
    running = true;
    deps
      .fetchItems()
      .then((items) => {
        if (!stopped) deps.feed.setItems(items);
      })
      .catch(() => {
        // Background and cheap; the next tick tries again.
        if (!stopped) deps.feed.setUnavailable();
      })
      .finally(() => {
        running = false;
      });
  };
  poll();
  const timer = setInterval(poll, deps.intervalMs ?? ANNOUNCEMENT_POLL_MS);
  if (typeof window !== "undefined") window.addEventListener("online", poll);
  return () => {
    stopped = true;
    clearInterval(timer);
    if (typeof window !== "undefined") window.removeEventListener("online", poll);
  };
}

/**
 * The announcement a server feed item stands for, or null for other events. The feed item's
 * dedupe key is the announcement id, optionally prefixed (`announcement:<id>`).
 */
export function announcementIdOfFeedItem(
  item: Pick<NotificationItem, "event" | "dedupeKey">,
): string | null {
  if (item.event !== "announcement.published") return null;
  const cut = item.dedupeKey.lastIndexOf(":");
  return cut < 0 ? item.dedupeKey : item.dedupeKey.slice(cut + 1);
}

export type AnnouncementReadPort = {
  listFeed(query: { limit: number }): Promise<Pick<NotificationFeed, "items">>;
  markRead(ids: string[]): Promise<void>;
};

/** Marks the server feed copies of a dismissed announcement read, so the banner copy agrees. */
export async function markAnnouncementRead(
  announcementId: string,
  port: AnnouncementReadPort,
): Promise<void> {
  const feed = await port.listFeed({ limit: 100 });
  const ids = feed.items
    .filter((item) => item.readAt === null && announcementIdOfFeedItem(item) === announcementId)
    .map((item) => item.id);
  if (ids.length > 0) await port.markRead(ids);
}
