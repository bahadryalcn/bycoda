import { getGroupLockView } from "../../group-lock/public/projectLock";
import { forgetMessagePreviews } from "../model/messagingApi";
// Loaded at startup, so a lock clears message text even before Messages is opened.
import "../model/messagingLockPurge";

// Opening an unlocked window must not erase the encrypted cold-start cache.
const privacy = getGroupLockView();
if (!privacy.storageAvailable || privacy.lock.lockedGroupIds.size) forgetMessagePreviews();
