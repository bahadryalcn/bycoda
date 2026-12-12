import { invoke } from "@tauri-apps/api/core";
import { getGroupLockView, subscribeGroupLock } from "../../group-lock/public/projectLock";

// Keep the lock listener independent of the lazy provider modules.
let invalidate: (() => void) | undefined;
export function registerInboxSnapshotInvalidation(listener: () => void) {
  invalidate = listener;
}
export function purgeInboxSnapshots() {
  invalidate?.();
  void clearDisk().catch(() => undefined);
}
async function clearDisk() {
  await invoke("inbox_purge_cache");
}
// A newly locked group or unreadable privacy settings purge at once, even with Inbox closed.
let known: ReadonlySet<string> = getGroupLockView().lock.lockedGroupIds;
let storageReadable = getGroupLockView().storageAvailable !== false;
if (known.size || !storageReadable) purgeInboxSnapshots();
subscribeGroupLock(() => {
  const view = getGroupLockView();
  const current = view.lock.lockedGroupIds;
  const stillReadable = view.storageAvailable !== false;
  const engaged = [...current].some((id) => !known.has(id)) || (storageReadable && !stillReadable);
  known = current;
  storageReadable = stillReadable;
  if (engaged) purgeInboxSnapshots();
});
