export const POST_METRICS = [
  "views",
  "reach",
  "impressions",
  "likes",
  "comments",
  "shares",
] as const;
export type PostMetric = (typeof POST_METRICS)[number];

/** The numbers each platform's official connection reports for one of the account's own posts. */
export const PLATFORM_POST_METRICS = {
  x: ["views", "likes", "comments", "shares"],
  instagram: ["views", "reach", "likes", "comments", "shares"],
  facebook: ["views", "likes", "comments", "shares"],
  linkedin: ["impressions", "reach", "likes", "comments", "shares"],
  youtube: ["views", "likes", "comments"],
  tiktok: ["views", "likes", "comments", "shares"],
  threads: ["views", "likes", "comments", "shares"],
  bluesky: ["likes", "comments", "shares"],
  pinterest: ["impressions", "likes", "comments", "shares"],
} as const satisfies Record<string, readonly PostMetric[]>;

/** Platforms whose adapter implements `repostOwnPost`; post-metrics.test.ts compares the two. */
export const REPOST_PLATFORMS: readonly string[] = ["x", "threads", "bluesky"];

type Connection = { platform: string; connection?: string };

/** The metrics the account's official connection can return; empty when it has none. */
export const accountPostMetrics = ({ platform, connection }: Connection): readonly PostMetric[] =>
  connection === "browser"
    ? []
    : ((PLATFORM_POST_METRICS as Record<string, readonly PostMetric[] | undefined>)[platform] ??
      []);

export const canRepostOwnPost = ({ platform, connection }: Connection): boolean =>
  connection !== "browser" && REPOST_PLATFORMS.includes(platform);
