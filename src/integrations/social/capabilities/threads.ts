import type { SocialOperation } from "../adapter";
import { NOT_YET, r, type CapabilityRequirement, type PlatformCapabilities } from "./shared";

/** Threads API: publishing, a reply under the account's own post and post insights. */
export function threadsCapabilities(): PlatformCapabilities {
  const unsupported = r(
    [],
    "This app only publishes to Threads; it does not read or answer.",
    true,
  );
  const api: Record<SocialOperation, CapabilityRequirement> = {
    ...NOT_YET,
    publish: r(
      ["threads_basic", "threads_content_publish"],
      "Publish text, images, videos and carousels. Threads allows 250 posts in 24 hours.",
    ),
    media: r(
      ["threads_basic", "threads_content_publish"],
      "Up to 20 images and videos from public HTTPS addresses, which Threads downloads itself.",
    ),
    comment: r(
      ["threads_basic", "threads_content_publish", "threads_manage_replies"],
      "Add a first comment under the account's own post.",
    ),
    analytics: r(
      ["threads_basic", "threads_manage_insights"],
      "Read views, likes, replies and reposts of the account's own posts.",
    ),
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
