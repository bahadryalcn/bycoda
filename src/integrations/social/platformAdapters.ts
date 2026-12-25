import { SocialHttp, type SocialAdapters } from "./adapter";
import { createFacebookAdapter } from "./adapters/facebook";
import { createBlueskyAdapter } from "./adapters/bluesky";
import { createInstagramAdapter } from "./adapters/instagram";
import { createLinkedInAdapter } from "./adapters/linkedin";
import { createPinterestAdapter } from "./adapters/pinterest";
import { createRedditAdapter } from "./adapters/reddit";
import { createTelegramAdapter } from "./adapters/telegram-bot";
import { createThreadsAdapter } from "./adapters/threads";
import { createWhatsAppAdapter } from "./adapters/whatsapp";
import { createXAdapter } from "./adapters/x";
import { runXEngagement } from "./adapters/x-engagement";
import { createSnapchatAdapter } from "./snapchat";
import { createTelegramChannelAdapter } from "./telegramChannel";
import { createTikTokAdapter } from "./tiktok";
import { createYouTubeAdapter } from "./youtube";

export { contentSupport } from "./content-support";

/** Composes the per-platform adapters. Platform code lives in ./adapters and the platform modules. */
export function createSocialAdapters(
  http = new SocialHttp(),
  graphVersion = "v25.0",
  linkedinVersion = "202609",
): SocialAdapters {
  if (!/^v\d+\.0$/.test(graphVersion) || !/^20\d{4}$/.test(linkedinVersion))
    throw new Error("Invalid social API version.");
  const telegramBot = createTelegramAdapter(http);
  const telegramChannel = createTelegramChannelAdapter(http);
  return {
    x: {
      ...createXAdapter(http),
      async repostOwnPost(account, token, postId, beforeSubmit) {
        await beforeSubmit();
        await runXEngagement(http, account, token, { kind: "repost", postId, enabled: true });
        // X returns no repost ID; the prefix keeps it apart from the published post itself.
        return { platformId: `repost:${postId}`, url: `https://x.com/i/status/${postId}` };
      },
    },
    instagram: createInstagramAdapter(http, graphVersion),
    facebook: createFacebookAdapter(http, graphVersion),
    linkedin: createLinkedInAdapter(http, linkedinVersion),
    youtube: createYouTubeAdapter(http),
    tiktok: createTikTokAdapter(http),
    snapchat: createSnapchatAdapter(http),
    whatsapp: createWhatsAppAdapter(http, graphVersion),
    telegram: {
      // Both the bot and the channel poll ignore the published-ID list.
      ignoresPublishedPosts: true,
      send: (...args) =>
        (args[0].accountType === "channel" ? telegramChannel : telegramBot).send(...args),
      poll: (...args) =>
        (args[0].accountType === "channel" ? telegramChannel : telegramBot).poll(...args),
      deletePost: telegramChannel.deletePost,
    },
    reddit: createRedditAdapter(http),
    threads: createThreadsAdapter(http),
    bluesky: createBlueskyAdapter(http),
    pinterest: createPinterestAdapter(http),
  };
}
