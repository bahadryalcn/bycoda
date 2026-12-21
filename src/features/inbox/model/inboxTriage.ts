import { useEffect, useState } from "react";
import { inboxItemKey, type InboxItem } from "./githubTasks";
import {
  isInboxEntryUnseen,
  inboxSeenGeneration,
  readInboxEntryUnseen,
  inboxSeenStatus,
} from "./inboxSeen";

export type InboxTriage = "all" | "unread" | "assigned" | "open";

export function inboxTriage(
  items: InboxItem[],
  unread = (item: InboxItem) =>
    isInboxEntryUnseen({ key: inboxItemKey(item), updatedAt: item.updatedAt }),
) {
  return {
    all: items,
    unread: items.filter(unread),
    assigned: items.filter((item) => item.assignees.length > 0),
    open: items.filter((item) => item.state.toLowerCase() === "open"),
  };
}

// The synchronous seen cache holds only 1024 entries. Use the store's batched
// reader so large queues cannot evict their own counts on each render.
export function useInboxTriage(items: InboxItem[]) {
  const generation = inboxSeenGeneration();
  const state = inboxSeenStatus().state;
  const cold = typeof indexedDB !== "undefined";
  const key =
    cold && items.length
      ? JSON.stringify(items.map((item) => [inboxItemKey(item), item.updatedAt]))
      : "";
  const [result, setResult] = useState<{
    key: string;
    generation: number;
    unread: Set<string>;
  } | null>(null);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- synchronize loaded GitHub keys with the current IndexedDB seen generation
  useEffect(() => {
    if (!key || state !== "ready") return;
    let active = true;
    const entries: [string, string][] = JSON.parse(key);
    void Promise.all(
      entries.map(([key, updatedAt]) => readInboxEntryUnseen({ key, updatedAt })),
    ).then((flags) => {
      if (active)
        setResult({
          key,
          generation,
          unread: new Set(entries.filter((_, index) => flags[index]).map(([id]) => id)),
        });
    });
    return () => {
      active = false;
    };
  }, [key, generation, state]);
  const resolved = result?.key === key && result.generation === generation ? result.unread : null;
  return {
    groups: inboxTriage(items, cold ? (item) => !!resolved?.has(inboxItemKey(item)) : undefined),
    unreadReady: state !== "error" && (!key || !!resolved),
  };
}
