import type { SocialOperation } from "../adapter";
import { NOT_YET, r, type CapabilityRequirement, type PlatformCapabilities } from "./shared";

const PUBLISH_SCOPES = ["boards:read", "boards:write", "pins:read", "pins:write"];

/** Pinterest API v5: Pins on the account's own boards and their analytics. */
export function pinterestCapabilities(): PlatformCapabilities {
  const unsupported = r(
    [],
    "This app only publishes Pins to Pinterest; it does not read or answer.",
    true,
  );
  const api: Record<SocialOperation, CapabilityRequirement> = {
    ...NOT_YET,
    publish: r(
      PUBLISH_SCOPES,
      "Publish a Pin to one of the account's boards. A Pinterest app with Trial access cannot create public Pins.",
    ),
    media: r(PUBLISH_SCOPES, "One uploaded JPEG or PNG image, or one uploaded MP4 video."),
    analytics: r(
      ["boards:read", "pins:read"],
      "Read impressions, saves, reactions and comments of the account's own Pins.",
    ),
    "comments.read": unsupported,
    reply: unsupported,
    comment: unsupported,
    "inbox.read": unsupported,
    "message.reply": unsupported,
    "message.start": unsupported,
    search: unsupported,
    webhook: unsupported,
    poll: unsupported,
  };
  return { api, browser: {} };
}
