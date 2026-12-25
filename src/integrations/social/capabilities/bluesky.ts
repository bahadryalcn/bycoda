import type { SocialOperation } from "../adapter";
import { NOT_YET, r, type CapabilityRequirement, type PlatformCapabilities } from "./shared";

/** Bluesky grants one app password for everything, so every row needs the same session. */
export const BLUESKY_SCOPES = ["app.password"];

export function blueskyCapabilities(): PlatformCapabilities {
  const unsupported = r(
    [],
    "This app only publishes to Bluesky; it does not read or answer.",
    true,
  );
  const api: Record<SocialOperation, CapabilityRequirement> = {
    ...NOT_YET,
    publish: r(BLUESKY_SCOPES, "Publish text with links, mentions and tags, or a link card."),
    media: r(
      BLUESKY_SCOPES,
      "Up to four JPEG or PNG images of 2 MB each, or one MP4 video. Videos need a confirmed email address on the Bluesky account.",
    ),
    comment: r(BLUESKY_SCOPES, "Add a first comment under the account's own post."),
    analytics: r(BLUESKY_SCOPES, "Read likes, replies and reposts of the account's own posts."),
    "comments.read": unsupported,
    reply: unsupported,
    "inbox.read": unsupported,
    "message.reply": unsupported,
    "message.start": unsupported,
    search: unsupported,
    webhook: unsupported,
    poll: unsupported,
  };
  return { api, browser: {} };
}
