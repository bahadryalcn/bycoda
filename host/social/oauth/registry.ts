import type { SocialPlatform } from "../../../src/features/social/model/social";
import type { OAuthPlatformConfig } from "./oauth-platform";
import { facebookOAuth } from "./facebook";
import { instagramOAuth } from "./instagram";
import { linkedinOAuth } from "./linkedin";
import { pinterestOAuth } from "./pinterest";
import { redditOAuth } from "./reddit";
import { snapchatOAuth } from "./snapchat";
import { threadsOAuth } from "./threads";
import { tiktokOAuth } from "./tiktok";
import { xOAuth } from "./x";
import { youtubeOAuth } from "./youtube";

/** WhatsApp, Telegram and Bluesky use token connections and have no entry here. */
export const OAUTH_PLATFORMS: Partial<Record<SocialPlatform, OAuthPlatformConfig>> = {
  x: xOAuth,
  instagram: instagramOAuth,
  facebook: facebookOAuth,
  linkedin: linkedinOAuth,
  youtube: youtubeOAuth,
  tiktok: tiktokOAuth,
  snapchat: snapchatOAuth,
  reddit: redditOAuth,
  threads: threadsOAuth,
  pinterest: pinterestOAuth,
};

/** The enabled OAuth definition, or undefined for token-connection, disabled or unknown platforms. */
export function enabledOAuthPlatform(platform: SocialPlatform): OAuthPlatformConfig | undefined {
  const definition = OAUTH_PLATFORMS[platform];
  return definition?.enabled ? definition : undefined;
}

/** Whether the Host can renew this platform's saved connection: an OAuth hook or a Bluesky session. */
export const renewsConnection = (platform: SocialPlatform): boolean =>
  platform === "bluesky" || enabledOAuthPlatform(platform)?.refresh !== undefined;
