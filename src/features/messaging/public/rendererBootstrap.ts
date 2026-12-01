import { forgetMessagePreviews } from "../model/messagingApi";
// Loaded at startup, so a lock clears message text even before Messages is opened.
import "../model/messagingLockPurge";

// A new or reloaded window starts with empty caches and cannot know about a lock that it
// missed, so the native previews start empty too.
forgetMessagePreviews();
