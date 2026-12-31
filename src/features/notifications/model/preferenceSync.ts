import type { NotificationSettings } from "@bycoda/account-contracts";
import {
  applyToServerSettings,
  mergeSettings,
  readLocalSnapshot,
  readServerSnapshot,
  writeLocalSnapshot,
  type SyncSnapshot,
} from "./serverPreferences";
import { loadSyncBase, saveSyncBase } from "./serverShownStore";
import type { ServerSyncDeps } from "./serverSyncSupport";

export type PreferenceChange = (current: NotificationSettings) => NotificationSettings;
export const notificationSettingsKey = (userId: string | null) =>
  ["account", userId, "notifications"] as const;
export const preferenceStorage = {
  local: { read: readLocalSnapshot, write: writeLocalSnapshot },
  store: { loadBase: loadSyncBase, saveBase: saveSyncBase },
};
type Dependencies = Pick<
  ServerSyncDeps,
  "userId" | "port" | "local" | "isCurrent" | "onSettings"
> & {
  store: Pick<ServerSyncDeps["store"], "loadBase" | "saveBase">;
};

let queue = Promise.resolve();

/** Serialize full-snapshot writes with foreground refreshes, including sibling windows where supported. */
export function syncPreferences(deps: Dependencies, operation: "read" | "sync" | PreferenceChange) {
  const run = () => reconcile(deps, operation);
  if (typeof navigator !== "undefined" && navigator.locks?.request) {
    return navigator.locks.request("bycoda.notifications.preferences", run);
  }
  const result = queue.then(run);
  queue = result.then(
    () => {},
    () => {},
  );
  return result;
}

async function reconcile(
  { userId, port, store, local, isCurrent, onSettings }: Dependencies,
  operation: "read" | "sync" | PreferenceChange,
) {
  function checkSession() {
    if (isCurrent && !isCurrent()) throw new Error("Notification account changed");
  }
  checkSession();
  const server = await port.getSettings();
  checkSession();
  const previous = local.read();
  const merge = mergeSettings({
    base: store.loadBase(userId),
    local: previous,
    server: readServerSnapshot(server),
  });
  const current = applyToServerSettings(server, merge.toServer);
  const next = typeof operation === "function" ? operation(current) : current;
  const snapshot = readServerSnapshot(next);
  const changes: SyncSnapshot = {};
  for (const [key, value] of Object.entries(snapshot)) {
    if (value !== undefined && previous[key] !== value) changes[key] = value;
  }
  let saved = next;
  try {
    if (Object.keys(changes).length) local.write(changes);
    if (operation !== "read" && (operation !== "sync" || current !== server)) {
      saved = await port.putSettings(next);
      checkSession();
    }
  } catch (error) {
    // Keep newer edits made while the request was outstanding, including signed-out edits.
    const latest = local.read();
    const restore: SyncSnapshot = {};
    for (const key of Object.keys(changes)) {
      if (latest[key] === changes[key]) restore[key] = previous[key];
    }
    if (Object.keys(restore).length) local.write(restore);
    throw error;
  }
  if (operation !== "read" || current === server) {
    const confirmed = { ...merge.merged };
    for (const [key, value] of Object.entries(readServerSnapshot(saved))) {
      if (value !== undefined) confirmed[key] = value;
    }
    store.saveBase(userId, confirmed);
  }
  onSettings?.(saved);
  return saved;
}
