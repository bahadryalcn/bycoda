import { subscribeAppForeground } from "../../../shared/lib/foregroundPolling";
import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { announcementFeed, announcementIdOfFeedItem, useAccountContext } from "../../account";
import { isLeadWindow } from "../../../platform/tauri/workspaceWindows";
import { loadDailySummarySentAt } from "../model/dailySummarySettings";
import { isWindowFocused, notifyServerItem } from "../model/notifications";
import { notificationsServerPort } from "../model/serverPort";
import { notificationSettingsKey, preferenceStorage } from "../model/preferenceSync";
import { activateServerSync } from "../model/serverRuntime";
import { createServerSync } from "../model/serverSync";
import {
  loadLoggedKeys,
  loadPendingRead,
  loadShownKeys,
  rememberLogged,
  rememberShown,
  savePendingRead,
} from "../model/serverShownStore";

/** The feed is fetched on focus and this often while the app is open. */
export const SERVER_POLL_MS = 3 * 60_000;

type RefreshState = { cancelled: boolean; refreshing: boolean };

async function refreshServerSync(state: RefreshState, sync: ReturnType<typeof createServerSync>) {
  if (state.refreshing) return;
  state.refreshing = true;
  try {
    await sync.syncSettings();
    // One window announces; every window keeps its settings in step and can report events.
    if (!state.cancelled && (await isLeadWindow())) await sync.poll();
    if (!state.cancelled) await sync.flushRead();
  } catch {
    // Offline or signed out remotely: the next poll tries again.
  } finally {
    state.refreshing = false;
  }
}

/**
 * Connects the desktop to the signed-in account's notifications: keeps the preferences in step,
 * announces server items (new device, announcements) as OS notifications, syncs read state and
 * lets agent events reach the phone. Signed out, or without a bound account service, it does
 * nothing and makes no request.
 */
export function useServerNotifications(): void {
  const client = useQueryClient();
  const userId = useAccountContext()?.user.id ?? null;
  useEffect(() => {
    const port = notificationsServerPort();
    if (!userId || !port) return;
    const state: RefreshState = { cancelled: false, refreshing: false };
    const sync = createServerSync({
      port,
      userId,
      isCurrent: () => !state.cancelled,
      onSettings: (settings) => client.setQueryData(notificationSettingsKey(userId), settings),
      now: Date.now,
      isFocused: isWindowFocused,
      localSummarySentAt: loadDailySummarySentAt,
      announce: (item) => {
        // The history row is written on the first attempt only; a refused banner is retried alone.
        const log = !loadLoggedKeys().has(item.dedupeKey);
        if (log) rememberLogged([item.dedupeKey]);
        return notifyServerItem(
          { title: item.title, body: item.body, createdAt: item.createdAt },
          { log },
        );
      },
      onItemsRead: (items) => {
        for (const item of items) {
          const id = announcementIdOfFeedItem(item);
          if (id) announcementFeed.dismiss(id);
        }
      },
      local: preferenceStorage.local,
      store: {
        ...preferenceStorage.store,
        loadShown: loadShownKeys,
        rememberShown,
        loadPendingRead,
        savePendingRead,
      },
    });
    activateServerSync(sync);
    const refresh = () => refreshServerSync(state, sync);
    const onFocus = () => refresh().catch(() => undefined);
    refresh().catch(() => undefined);
    const timer = setInterval(() => refresh().catch(() => undefined), SERVER_POLL_MS);
    const stopAppForeground = subscribeAppForeground(onFocus);
    return () => {
      state.cancelled = true;
      clearInterval(timer);
      stopAppForeground();
      activateServerSync(null);
    };
  }, [client, userId]);
}
