import { getGroupLockView, subscribeGroupLock } from "../../group-lock/public/projectLock";
import { dropMailDraftsForAccount } from "./mailDrafts";
import { forgetMessagePreviews } from "./messagingApi";
import { dropAllMessagingCaches, subscribeMessagingCaches } from "./messagingCache";

/**
 * Cached message text leaves memory, here and in native code, when a group is locked or hidden,
 * or when the privacy settings become unreadable. The last case hides the workspace even if
 * there are no groups. Subscribed at module level, so it holds while the Messages panel is
 * closed and no hook is mounted to notice the lock. `public/rendererBootstrap` loads it at
 * startup.
 */
const initial = getGroupLockView();
let known: ReadonlySet<string> = initial.lock.lockedGroupIds;
let readable = initial.storageAvailable !== false;
subscribeGroupLock(() => {
  const view = getGroupLockView();
  const current = view.lock.lockedGroupIds;
  const stillReadable = view.storageAvailable !== false;
  const engaged = [...current].some((id) => !known.has(id)) || (readable && !stillReadable);
  known = current;
  readable = stillReadable;
  if (!engaged) return;
  dropAllMessagingCaches();
  // Native code can also hold accounts that this window has not loaded.
  forgetMessagePreviews();
});
// Also covers accounts that were removed, disconnected or signed in again.
subscribeMessagingCaches((accountId, accessError) => {
  if (accessError) return;
  dropMailDraftsForAccount(accountId);
  forgetMessagePreviews(accountId);
});
