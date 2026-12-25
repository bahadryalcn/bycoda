import type { SocialAccount, SocialJob } from "./adapter";
import { browserContentIssue } from "./browserCapabilities";
import { blueskyContentIssue } from "./adapters/bluesky";
import { pinterestContentIssue } from "./adapters/pinterest";
import { threadsContentIssue } from "./adapters/threads";
import { facebookReelContentIssue } from "./facebookReels";
import { facebookPublishingIssue } from "./adapters/facebook-publishing";
import { messagingContentIssue } from "./adapters/messaging-shared";
import { instagramStoryAccountIssue } from "./adapters/instagram-publish";
import { instagramMessageContentIssue } from "./adapters/instagram-messaging";
import { linkedInCommentaryIssue, linkedInMultiImageIssue } from "./linkedinMedia";
import { linkedInFormatIssue, linkedInVideoIssue } from "./adapters/linkedin-formats";
import { metaPublishingIssue } from "./metaMedia";
import { publicMediaAccount } from "./publishingFormats";
import { snapchatContentIssue } from "./snapchat";
import { telegramChannelContentIssue } from "./telegramChannel";
import { tiktokContentIssue } from "./tiktok";
import { hasXPostExtras, xPostExtrasIssue } from "./x-publish";
import { xMediaIssue } from "./xMedia";
import { redditPayload, validateSubmission } from "./adapters/reddit-rules";
import { SocialPlatformError } from "./adapter";

/**
 * `publicUploads`: this Host can give an uploaded file a public address when it sends the post
 * (`SocialSnapshot.publicMediaUploads`).
 */
export function contentSupport(
  account: SocialAccount,
  job: Pick<SocialJob, "payload" | "kind">,
  publicUploads = false,
): string | undefined {
  if (account.platform === "reddit" && job.kind === "publish") {
    try {
      validateSubmission(job, redditPayload(job));
    } catch (error) {
      if (!(error instanceof SocialPlatformError)) throw error;
      return "Set one Reddit destination and a title, and use text or an HTTPS link without attachments.";
    }
  }
  if (job.payload.instagram !== undefined) {
    if (
      account.platform !== "instagram" ||
      account.connection === "browser" ||
      job.kind !== "publish"
    )
      return "Instagram publishing options require an Instagram API publication.";
    const storyIssue = instagramStoryAccountIssue(
      job.payload.instagram,
      account.instagramAccountType,
    );
    if (storyIssue) return storyIssue;
  }
  if (job.payload.facebook && (account.platform !== "facebook" || account.connection === "browser"))
    return "Facebook publishing options require a Facebook Page API connection.";
  if (job.payload.pinterest && account.platform !== "pinterest")
    return "Pinterest options require a Pinterest account.";
  if (
    !publicUploads &&
    job.kind === "publish" &&
    publicMediaAccount(account) &&
    job.payload.media.some((item) => item.uploadId)
  )
    return "Instagram and Threads read media from public HTTPS addresses. To publish uploaded files, set BYCODA_SOCIAL_PUBLIC_MEDIA_BASE_URL to this Host's public HTTPS address, or use public media addresses.";
  // LinkedIn publishing formats.
  if (
    job.payload.linkedinFormat &&
    (account.platform !== "linkedin" || account.connection !== "oauth")
  )
    return "LinkedIn polls and article links require a LinkedIn API connection.";
  if (account.platform === "linkedin" && account.connection === "oauth" && job.kind === "publish") {
    const issue =
      linkedInCommentaryIssue(job) ?? linkedInFormatIssue(job) ?? linkedInVideoIssue(job);
    if (issue) return issue;
    const [first] = job.payload.media;
    if (!first) return undefined;
    if (job.payload.media.length > 1) return linkedInMultiImageIssue(account, job);
    if (!first.uploadId || first.url) return "LinkedIn publishing requires host-uploaded media.";
    if (first.kind === "document" && !first.title?.trim())
      return "Give the LinkedIn document a title.";
    return undefined;
  }
  if (
    job.payload.media.some((item) => item.kind === "audio") &&
    !(account.platform === "instagram" && account.connection !== "browser" && job.kind === "reply")
  )
    return "Audio attachments require an Instagram API conversation.";
  if (account.connection === "browser" && account.platform !== "x")
    return browserContentIssue(account, job);
  if (account.platform === "telegram" && account.accountType === "channel")
    return telegramChannelContentIssue(account, job);
  if (account.platform === "threads") return threadsContentIssue(job, publicUploads);
  if (account.platform === "bluesky") return blueskyContentIssue(job);
  if (account.platform === "pinterest") return pinterestContentIssue(job);
  if (account.platform === "facebook" && job.payload.facebook)
    return job.payload.facebook.target === "reel"
      ? facebookReelContentIssue(account, job)
      : facebookPublishingIssue(account, job);
  if (account.platform === "instagram" && job.kind !== "publish" && job.payload.media.length)
    return instagramMessageContentIssue(job);
  if (job.payload.media.some((item) => item.kind === "document"))
    return "PDF document publishing requires a LinkedIn browser connection.";
  if (account.platform === "tiktok") return tiktokContentIssue(job);
  if (account.platform === "snapchat") return snapchatContentIssue(account, job);
  if (account.platform === "whatsapp" || account.platform === "telegram")
    return messagingContentIssue(account, job);
  if (account.platform === "x") {
    // A format cannot fall through to plain browser posting or a lower API product.
    if (job.payload.x !== undefined) {
      const issue = xPostExtrasIssue(job.payload.x, job.payload.media.length);
      if (issue) return issue;
      if (hasXPostExtras(job.payload.x)) {
        if (account.connection === "browser") return "Open X to publish these options manually.";
        if (job.payload.x.quotePostId && account.xApiProduct !== "enterprise")
          return "X quote posts require Enterprise API access.";
      }
    }
    const message =
      job.kind === "message" ||
      (job.kind === "reply" && !!job.payload.recipientId && !job.payload.postId);
    if (message && account.connection === "browser" && job.payload.media.length)
      return "Browser DM media attachments are unavailable; use the X API connection.";
    return xMediaIssue(job.payload.media, message);
  }
  if (job.kind !== "publish" && job.payload.media.length)
    return "Reply/message media attachments are not supported yet.";
  if (job.kind === "publish" && ["instagram", "facebook"].includes(account.platform))
    return metaPublishingIssue(account.platform as "instagram" | "facebook", job, publicUploads);
  if (account.platform === "youtube" && job.kind === "publish") {
    const options = job.payload.youtube;
    if (
      job.payload.media.length !== 1 ||
      job.payload.media[0].kind !== "video" ||
      !job.payload.media[0].uploadId ||
      job.payload.media[0].url
    )
      return "YouTube video publishing requires one host-uploaded MP4 or WebM video. Create Community posts from YouTube management.";
    if (
      !options?.title?.trim() ||
      options.title.length > 100 ||
      /[<>]/.test(options.title) ||
      !["private", "unlisted", "public"].includes(options.privacy) ||
      typeof options.madeForKids !== "boolean" ||
      typeof options.containsSyntheticMedia !== "boolean"
    )
      return "Set a valid YouTube title, visibility and explicit audience/synthetic-media declarations.";
    const description = [job.payload.text, job.payload.link].filter(Boolean).join("\n");
    if (/[<>]/.test(description)) return "YouTube descriptions cannot contain < or > characters.";
    if (new TextEncoder().encode(description).length > 5000)
      return "YouTube description including links must fit 5000 UTF-8 bytes.";
    return undefined;
  }
  if (job.payload.media.some((item) => item.kind === "video"))
    return "Video upload/processing is not implemented; use an image or text.";
  return undefined;
}
