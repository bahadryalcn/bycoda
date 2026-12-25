import type { SocialAccount, SocialJob } from "./adapter";
import { accountCapabilities } from "./capabilities";
import { graphemeLength } from "../../shared/lib/text/truncate";
import { BLUESKY_TEXT_LIMIT } from "./adapters/bluesky";
import { THREADS_TEXT_LIMIT } from "./adapters/threads";
import { threadsTextLength, xPostWeight } from "./publishingFormats";
import { X_POST_WEIGHT_LIMIT } from "./x-publish";

/** Stable reasons: the Host refuses with the same text the composer shows. */
export const FIRST_COMMENT_UNSUPPORTED =
  "This platform or connection cannot comment on its own posts.";
export const FIRST_COMMENT_RECONNECT =
  "Reconnect this account with permission to comment on its own posts.";
export const FIRST_COMMENT_X_PRODUCT = "Enable a paid X API product to add a first comment.";
export const FIRST_COMMENT_STORY = "Stories cannot have a first comment.";
export const FIRST_COMMENT_CLOSED =
  "Comments are off for this post, so it cannot have a first comment.";
export const FIRST_COMMENT_X_LENGTH = "The first comment is longer than X allows.";
export const FIRST_COMMENT_LENGTH = "The first comment is longer than this platform allows.";

/**
 * The capability a comment under the account's own post needs. The Instagram API has no comments
 * on other people's media, but the media owner may comment with the permission replies use.
 */
export const ownPostCommentOperation = (
  account: Pick<SocialAccount, "platform" | "connection">,
): "reply" | "comment" =>
  account.platform === "instagram" && account.connection !== "browser" ? "reply" : "comment";

/**
 * Why the account cannot comment on its own posts, or undefined when it can. A connection that is
 * only expired or paused is not a reason here: publishing itself refuses it.
 */
export function firstCommentSupport(account: SocialAccount): string | undefined {
  const operation = ownPostCommentOperation(account);
  // Time 0 keeps an expired session from hiding what the connection supports.
  const capability = accountCapabilities(account, 0).find((item) => item.operation === operation);
  if (!capability || capability.status === "unsupported") return FIRST_COMMENT_UNSUPPORTED;
  if (account.connection === "browser") return undefined;
  if (account.platform === "x" && !account.xApiProduct) return FIRST_COMMENT_X_PRODUCT;
  if (capability.scopes.some((scope) => !account.scopes.includes(scope)))
    return FIRST_COMMENT_RECONNECT;
  return undefined;
}

/** Why this exact post cannot have a first comment on this account, or undefined when it can. */
export function firstCommentIssue(
  account: SocialAccount,
  variant: Pick<SocialJob["payload"], "facebook" | "instagram" | "youtube" | "tiktok"> & {
    firstComment?: string;
  },
): string | undefined {
  if (variant.firstComment === undefined) return undefined;
  const support = firstCommentSupport(account);
  if (support) return support;
  if (variant.facebook?.target === "story" || variant.instagram?.format === "story")
    return FIRST_COMMENT_STORY;
  if (
    variant.youtube?.madeForKids ||
    variant.youtube?.privacy === "private" ||
    variant.tiktok?.allowComment === false
  )
    return FIRST_COMMENT_CLOSED;
  if (account.platform === "x" && xPostWeight(variant.firstComment) > X_POST_WEIGHT_LIMIT)
    return FIRST_COMMENT_X_LENGTH;
  if (
    (account.platform === "threads" &&
      threadsTextLength(variant.firstComment) > THREADS_TEXT_LIMIT) ||
    (account.platform === "bluesky" && graphemeLength(variant.firstComment) > BLUESKY_TEXT_LIMIT)
  )
    return FIRST_COMMENT_LENGTH;
  return undefined;
}
