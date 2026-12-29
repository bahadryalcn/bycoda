import { formatNumber, t } from "../../../../shared/i18n";
import { graphemeLength } from "../../../../shared/lib/text/truncate";
import {
  REDDIT_PROFILE_TARGET,
  REDDIT_TITLE_LIMIT,
} from "../../../../integrations/social/adapters/reddit-rules";
import {
  blueskyContentIssue,
  BLUESKY_TEXT_LIMIT,
} from "../../../../integrations/social/adapters/bluesky";
import {
  pinterestContentIssue,
  PINTEREST_DESCRIPTION_LIMIT,
} from "../../../../integrations/social/adapters/pinterest";
import {
  threadsContentIssue,
  THREADS_TEXT_LIMIT,
} from "../../../../integrations/social/adapters/threads";
import {
  publicMediaAccount,
  threadsTextLength,
  xPostWeight,
} from "../../../../integrations/social/publishingFormats";
import { xPostExtrasIssue, X_POST_WEIGHT_LIMIT } from "../../../../integrations/social/x-publish";
import {
  INSTAGRAM_CAROUSEL_MAX,
  instagramPublishOptionsIssue,
  instagramStoryAccountIssue,
  type InstagramPublishOptions,
} from "../../../../integrations/social/adapters/instagram-publish";
import { browserContentIssue } from "../../../../integrations/social/browserCapabilities";
import { snapchatContentIssue } from "../../../../integrations/social/snapchat";
import { facebookScheduleTime } from "../../../../integrations/social/adapters/facebook-schedule";
import {
  FIRST_COMMENT_CLOSED,
  FIRST_COMMENT_LENGTH,
  FIRST_COMMENT_RECONNECT,
  FIRST_COMMENT_STORY,
  FIRST_COMMENT_UNSUPPORTED,
  FIRST_COMMENT_X_LENGTH,
  FIRST_COMMENT_X_PRODUCT,
  firstCommentIssue,
} from "../../../../integrations/social/first-comment";
import {
  SOCIAL_PLATFORM_NAMES,
  type CampaignVariant,
  type Capability,
  type SocialAccount,
  type SocialMedia,
  type SocialPolicies,
  type SocialSnapshot,
  type TikTokCreatorInfo,
} from "../../model/social";
import { DEFAULT_SOCIAL_POLICIES, effectiveSocialPolicy } from "../../model/socialPolicy";
import { socialCharacterCount, socialLimit } from "../../model/socialLimits";
import { capabilityReasonText } from "../common/capabilityText";
import {
  accountText,
  altTextAccount,
  hasWrittenText,
  mediaOf,
  repeats,
  scheduledMs,
  withUtm,
  xPostExtras,
  type ContentDraft,
  type ContentMedia,
  type FacebookDraft,
  type InstagramDraft,
  type MediaProbe,
  type PlatformDraft,
} from "./contentDraft";
import { REPEAT_MAX_MINUTES } from "./contentRepeat";

/** Limits carried over from the retired X and Meta composers. The Host validates again. */
export const X_IMAGE_MAX = 4;
export const META_IMAGE_MAX = 4;
export const YOUTUBE_TITLE_MAX = 100;
const YOUTUBE_DESCRIPTION_MAX_BYTES = 5000;
export const REEL_SECONDS = { min: 4, max: 60 } as const;
export const REEL_SIZE = { minWidth: 540, minHeight: 960 } as const;
export const REEL_MIN_FPS = 23;
export const REDDIT_SUBREDDIT = /^[A-Za-z0-9_]{3,21}$/;

export function usesInstagramApi(account: SocialAccount): boolean {
  return account.platform === "instagram" && account.connection !== "browser";
}

/** The control that answers a problem. The editor marks it with `data-editor-field`. */
export type EditorField =
  | "accounts"
  | "text"
  | "comment"
  | "media"
  | "link"
  | "time"
  | "repeat"
  | "posts"
  | "title"
  | "privacy"
  | "kids"
  | "consent"
  | "community"
  | "format"
  | "board"
  | "frame-rate"
  | "document"
  | "poll"
  | "article";

export type Problem = {
  /** One sentence without the account's name; `accountId` says whose it is. */
  text: string;
  accountId?: string;
  /** `missing` is an answer the owner has not given yet, `wrong` one that has to change. */
  kind: "missing" | "wrong";
  /** Short name of a missing answer, for a list of them. */
  need?: string;
  field?: EditorField;
  /** The answer is in the settings of the account, not in this editor. */
  fix?: "accounts";
};

const missing = (text: string, field: EditorField): Problem => ({ text, kind: "missing", field });
const wrong = (text: string, field?: EditorField): Problem => ({ text, kind: "wrong", field });

export type RuleInput = {
  draft: ContentDraft;
  projectId?: string;
  accounts: SocialAccount[];
  snapshot?: Pick<SocialSnapshot, "capabilities" | "policies" | "publicMediaUploads">;
  creator?: Partial<Record<string, TikTokCreatorInfo>>;
  now: number;
};

export function accountLabel(account: SocialAccount): string {
  const platform = SOCIAL_PLATFORM_NAMES[account.platform];
  const words = (text: string) => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  // "Studio Instagram" already says where it is.
  return words(account.name).includes(words(platform))
    ? account.name
    : `${platform}, ${account.name}`;
}

export function publishCapability(
  snapshot: RuleInput["snapshot"],
  accountId: string,
): Capability | undefined {
  return snapshot?.capabilities[accountId]?.find((item) => item.operation === "publish");
}

function isTelegramChannelBot(account: SocialAccount): boolean {
  return (
    account.platform === "telegram" &&
    account.accountType === "channel" &&
    account.connection === "token"
  );
}

/** Platforms whose API adapters enforce a caption limit counted in UTF-16 units, link included. */
const API_CAPTION_PLATFORMS: ReadonlySet<string> = new Set(["tiktok", "instagram", "linkedin"]);

/** API-only platforms: their own text limit and the check their adapter runs before sending. */
const API_ONLY_PLATFORMS = {
  threads: { limit: THREADS_TEXT_LIMIT, issue: threadsContentIssue },
  bluesky: { limit: BLUESKY_TEXT_LIMIT, issue: blueskyContentIssue },
  pinterest: { limit: PINTEREST_DESCRIPTION_LIMIT, issue: pinterestContentIssue },
} as const;
const apiOnlyPlatform = ({ platform }: Pick<SocialAccount, "platform">) =>
  platform in API_ONLY_PLATFORMS
    ? API_ONLY_PLATFORMS[platform as keyof typeof API_ONLY_PLATFORMS]
    : undefined;

/** Character limit for one variant: the configured limit, tightened by the platform's own rules. */
export function characterLimit(
  account: SocialAccount,
  policies: SocialPolicies | undefined,
  shape: { reel?: boolean; hasMedia?: boolean; tiktokPhoto?: boolean },
): number | undefined {
  const configured = socialLimit(
    effectiveSocialPolicy(policies ?? DEFAULT_SOCIAL_POLICIES, account.platform),
    "content",
  );
  if (account.platform === "facebook" && account.connection !== "browser" && shape.reel)
    return Math.min(configured ?? Infinity, 2200);
  // The API adapters refuse longer captions, so the composer says so before the post is saved.
  if (API_CAPTION_PLATFORMS.has(account.platform) && account.connection !== "browser") {
    const own =
      account.platform === "linkedin"
        ? 3000
        : account.platform === "tiktok" && shape.tiktokPhoto
          ? 4000
          : 2200;
    return Math.min(configured ?? Infinity, own);
  }
  if (isTelegramChannelBot(account))
    return Math.min(configured ?? Infinity, shape.hasMedia ? 1024 : 4096);
  if (account.platform === "x") return Math.min(configured ?? Infinity, X_POST_WEIGHT_LIMIT);
  const own = apiOnlyPlatform(account)?.limit;
  return own === undefined ? configured : Math.min(configured ?? Infinity, own);
}

/** Platform count: text plus link. Telegram channel bot posts, API Facebook Reels and API TikTok, Instagram and LinkedIn captions count UTF-16 units. */
export function characterCount(
  account: SocialAccount,
  text: string,
  link?: string,
  shape: { reel?: boolean; hasMedia?: boolean } = {},
): number {
  const content = [text, link].filter(Boolean).join("\n");
  if (account.platform === "x") return xPostWeight(content);
  if (account.platform === "threads") return threadsTextLength(content);
  // Without media, Bluesky shows the link as a card, which takes no characters.
  if (account.platform === "bluesky") return graphemeLength(shape.hasMedia ? content : text);
  // A Pin has its own link field.
  if (account.platform === "pinterest") return text.length;
  const utf16 =
    isTelegramChannelBot(account) ||
    (account.platform === "facebook" && account.connection !== "browser" && shape.reel) ||
    (API_CAPTION_PLATFORMS.has(account.platform) && account.connection !== "browser");
  return utf16 ? content.length : socialCharacterCount(content);
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

export function isPublicMediaUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

function instagramPayload(options: InstagramDraft | undefined, media: ContentMedia[]) {
  const story = options?.format === "story";
  const instagram: InstagramPublishOptions = {
    ...(story ? { format: "story" } : {}),
    ...(!story && options?.collaborators ? { collaborators: options.collaborators } : {}),
    ...(!story && options?.locationId ? { locationId: options.locationId } : {}),
    ...(options?.isAiGenerated !== undefined ? { isAiGenerated: options.isAiGenerated } : {}),
    ...(options?.userTags?.length
      ? {
          userTags: options.userTags.map(({ localMediaId, username, x, y }) => ({
            username: username.trim(),
            x,
            y,
            mediaIndex: media.findIndex((item) => item.localId === localMediaId),
          })),
        }
      : {}),
  };
  return {
    instagram,
    media: media.map<SocialMedia>((item) => {
      const { alt, ...asset } = item.media;
      const description = options?.altText?.[item.localId] ?? item.alt ?? alt;
      return !story && description?.trim() ? { ...asset, alt: description.trim() } : asset;
    }),
  };
}

/** The shared attachments with one account's own alternative texts; blank text removes one. */
function withAltText(options: PlatformDraft | undefined, media: ContentMedia[]): SocialMedia[] {
  return media.map((item) => {
    const { alt, ...asset } = item.media;
    const own = (options?.altText?.[item.localId] ?? item.alt ?? alt)?.trim();
    return own ? { ...asset, alt: own } : asset;
  });
}

function pinterestPayload(options: PlatformDraft["pinterest"]): CampaignVariant["pinterest"] {
  const title = options?.title?.trim();
  if (!options || (!options.boardId && !title)) return undefined;
  return {
    boardId: options.boardId,
    ...(options.boardName ? { boardName: options.boardName } : {}),
    ...(title ? { title } : {}),
  };
}

export function isInstagramStory(account: SocialAccount, draft: ContentDraft): boolean {
  return usesInstagramApi(account) && draft.platform[account.id]?.instagram?.format === "story";
}

/**
 * Accounts whose own text a save drops: next to other accounts a Story is stored without text, so
 * the editor says it before the post is saved.
 */
export function unsavedStoryTexts(draft: ContentDraft, accounts: SocialAccount[]): SocialAccount[] {
  if (accounts.every((account) => isInstagramStory(account, draft))) return [];
  return accounts.filter((account) => {
    const own = draft.overrides[account.id]?.text;
    return isInstagramStory(account, draft) && !!own?.trim() && own !== draft.text;
  });
}

/** A reopened saved post whose variants never stored the video's size or length: unknown, not unreadable. */
function hasUnstoredProbe(probe: MediaProbe | undefined): boolean {
  return !!probe?.restored && (!probe.durationSeconds || !probe.width || !probe.height);
}

function videoProbe(media: ContentMedia[]): MediaProbe | undefined {
  return media.find((item) => item.media.kind === "video")?.probe;
}

function snapchatOptions(draft: ContentDraft, accountId: string): CampaignVariant["snapchat"] {
  const options = draft.platform[accountId]?.snapchat;
  if (!options) return undefined;
  const probe = videoProbe(draft.media);
  const { sourceText, ...publish } = options;
  const sources = sourceText
    ?.split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const match = /^(snap|spotlight):(.+)$/.exec(entry);
      return {
        kind: match?.[1] === "spotlight" ? ("spotlight" as const) : ("snap" as const),
        id: match?.[2].trim() ?? "",
      };
    });
  return {
    ...publish,
    ...(sources ? { savedStorySources: sources } : {}),
    durationSeconds: probe?.durationSeconds ?? 0,
    width: probe?.width ?? 0,
    height: probe?.height ?? 0,
  };
}

/** Attachment rules per platform. Platforms without rules here return no problem. */
export function mediaProblems(
  platform: SocialAccount["platform"],
  media: ContentMedia[],
): string[] {
  const images = media.filter((item) => item.media.kind === "image").length;
  const videos = media.filter((item) => item.media.kind === "video").length;
  switch (platform) {
    case "x":
      return videos > 1 || (videos && images) || images > X_IMAGE_MAX
        ? [t("X posts take either up to four images or one video.")]
        : [];
    case "instagram":
    case "facebook":
      return videos > 1 || (videos && images)
        ? [t("Attach either one video or up to four images.")]
        : images > META_IMAGE_MAX
          ? [t("Up to four images per post.")]
          : [];
    case "tiktok":
      return (media.length === 1 && videos === 1) ||
        (images === media.length && images > 0 && images <= 4)
        ? []
        : [t("Attach one video or up to four TikTok photos.")];
    case "youtube":
      return media.length === 1 && videos === 1 ? [] : [t("Attach exactly one video.")];
    default:
      return [];
  }
}

/** A finite frame rate of at least REEL_MIN_FPS. Infinity and NaN are not frame rates. */
export function isValidFrameRate(frameRate: number | undefined): boolean {
  return frameRate !== undefined && Number.isFinite(frameRate) && frameRate >= REEL_MIN_FPS;
}

export function reelProblems(options: FacebookDraft | undefined, media: ContentMedia[]): string[] {
  if (options?.target !== "reel") return [];
  const videos = media.filter((item) => item.media.kind === "video");
  if (videos.length !== 1) return [t("A Reel needs exactly one video.")];
  const probe = videos[0]!.probe;
  const problems: string[] = [];
  if (!probe?.durationSeconds) problems.push(t("The video length could not be read."));
  else if (probe.durationSeconds < REEL_SECONDS.min || probe.durationSeconds > REEL_SECONDS.max)
    problems.push(
      t("Reels take {p0} to {p1} seconds.", { p0: REEL_SECONDS.min, p1: REEL_SECONDS.max }),
    );
  if (!probe?.width || !probe.height) problems.push(t("The video size could not be read."));
  else if (
    probe.width < REEL_SIZE.minWidth ||
    probe.height < REEL_SIZE.minHeight ||
    probe.width * 16 !== probe.height * 9
  )
    problems.push(t("Reels need a 9:16 video of at least 540 × 960."));
  if (!isValidFrameRate(options.frameRate))
    problems.push(t("Enter the frame rate, at least {p0} fps.", { p0: REEL_MIN_FPS }));
  return problems;
}

function facebookProblems(
  options: FacebookDraft | undefined,
  draft: ContentDraft,
  text: string,
  now: number,
): string[] {
  const target = options?.target ?? "feed";
  if (target === "reel") return reelProblems(options, draft.media);
  const [attachment] = draft.media;
  const problems: string[] = [];
  if (target === "story") {
    if (draft.media.length !== 1 || !attachment || attachment.media.kind === "document")
      problems.push(t("Attach one photo or video for a Facebook Story."));
    if (text || draft.link.trim())
      problems.push(t("Facebook Stories accept only the attached photo or video."));
    const probe = attachment?.probe;
    if (
      attachment?.media.kind === "video" &&
      !hasUnstoredProbe(probe) &&
      (!probe?.durationSeconds ||
        probe.durationSeconds < 3 ||
        probe.durationSeconds > 60 ||
        !probe.width ||
        !probe.height ||
        probe.width < 540 ||
        probe.height < 960 ||
        probe.width * 16 !== probe.height * 9)
    )
      problems.push(
        t("Facebook Story videos need a 3–60 second vertical MP4 of at least 540 × 960 pixels."),
      );
  }
  if (target === "video" && (draft.media.length !== 1 || attachment?.media.kind !== "video"))
    problems.push(t("Attach exactly one video."));
  if (
    target === "feed" &&
    options?.scheduledPublishAt &&
    draft.media.some((item) => item.media.kind === "video")
  )
    problems.push(t("Choose Facebook Video, Reel, or Story for a video attachment."));
  if (options?.scheduledPublishAt && (target === "feed" || target === "video")) {
    const scheduled = new Date(options.scheduledPublishAt).getTime();
    const dispatchAt = Math.max(now, scheduledMs(draft) ?? now);
    if (repeats(draft))
      problems.push(t("Facebook scheduling works only for posts that do not repeat."));
    else if (facebookScheduleTime(scheduled, dispatchAt) === undefined)
      problems.push(t("Facebook scheduling requires 10 minutes to 75 days after dispatch."));
  }
  return problems;
}

export function tiktokProblems(
  options: PlatformDraft["tiktok"],
  media: ContentMedia[],
  creator?: TikTokCreatorInfo,
  connection?: SocialAccount["connection"],
): string[] {
  const problems: string[] = [];
  const photo = options?.mediaType === "photo";
  const inbox = options?.mode === "inbox";
  if (photo) {
    if (!media.length || media.some((item) => item.media.kind !== "image"))
      problems.push(t("Attach photos for the TikTok photo post."));
    else if ((options?.photoCoverIndex ?? 0) >= media.length)
      problems.push(t("Choose a cover from your TikTok photos."));
    if (
      connection !== undefined &&
      media.some((item) => (connection === "browser" ? !item.media.uploadId : !item.media.url))
    )
      problems.push(
        connection === "browser"
          ? t("Attach local images for TikTok Studio.")
          : t("Use photo URLs on a TikTok-verified domain or URL prefix."),
      );
  } else if (media.some((item) => item.media.kind === "image")) {
    problems.push(t("Choose Photos as the TikTok post format."));
  }
  if (inbox) {
    if (connection === "browser") problems.push(t("TikTok inbox drafts need the API connection."));
    return problems;
  }
  if (!options?.privacy)
    problems.push(
      photo ? t("Choose who can see this post") : t("Choose who can see the TikTok video."),
    );
  else if (creator && !creator.privacyOptions.includes(options.privacy))
    problems.push(t("Choose a privacy option your TikTok account offers."));
  if (options?.consent !== true) problems.push(t("Confirm the TikTok content consent."));
  if (photo) return problems;
  // Without a video the missing file is the only problem; there is no length to read yet.
  if (!media.some((item) => item.media.kind === "video")) return problems;
  const duration = videoProbe(media)?.durationSeconds;
  if (!duration) problems.push(t("The video length could not be read."));
  else if (creator && duration > creator.maxDurationSeconds)
    problems.push(t("This video is longer than your TikTok account allows."));
  return problems;
}

/** What the YouTube API adapter refuses in a description: angle brackets and more than 5000 UTF-8 bytes. */
export function youtubeDescriptionProblems(description: string): string[] {
  if (/[<>]/.test(description))
    return [t("YouTube descriptions cannot contain < or > characters.")];
  return new TextEncoder().encode(description).length > YOUTUBE_DESCRIPTION_MAX_BYTES
    ? [t("YouTube descriptions can be at most {p0} bytes.", { p0: YOUTUBE_DESCRIPTION_MAX_BYTES })]
    : [];
}

/** The title the owner wrote; until they write or clear one, the first line of the post. */
export function youtubeTitle(options: PlatformDraft["youtube"], text: string): string {
  return (
    options?.title ??
    Array.from(text.trim().split("\n")[0]!.trim()).slice(0, YOUTUBE_TITLE_MAX).join("")
  );
}

export function youtubeProblems(
  options: PlatformDraft["youtube"],
  probe?: MediaProbe,
  hasVideo = true,
): string[] {
  const problems: string[] = [];
  const title = options?.title?.trim() ?? "";
  if (!title) problems.push(t("Enter a YouTube title."));
  else if (title.length > YOUTUBE_TITLE_MAX)
    problems.push(t("YouTube titles can be at most {p0} characters.", { p0: YOUTUBE_TITLE_MAX }));
  else if (/[<>]/.test(title)) problems.push(t("YouTube titles cannot contain < or > characters."));
  if (!options?.privacy) problems.push(t("Choose YouTube privacy."));
  if (options?.madeForKids === undefined)
    problems.push(t("Say whether the video is made for kids."));
  if (options?.format === "short" && hasVideo && !hasUnstoredProbe(probe)) {
    if (!probe?.durationSeconds || !probe.width || !probe.height) {
      problems.push(t("Shorts need readable video dimensions and duration."));
    } else if (probe.durationSeconds > 180 || probe.width > probe.height) {
      problems.push(t("Shorts need a square or vertical video up to 3 minutes."));
    }
  }
  return problems;
}

export function redditProblems(options: PlatformDraft["reddit"]): string[] {
  const subreddit = options?.subreddit.trim() ?? "";
  if (!REDDIT_SUBREDDIT.test(subreddit) && !REDDIT_PROFILE_TARGET.test(subreddit))
    return [t("Choose one subreddit: 3 to 21 letters, numbers or underscores.")];
  const title = options?.title?.trim() ?? "";
  if (!title) return [t("Enter a title.")];
  if (title.length > REDDIT_TITLE_LIMIT)
    return [t("Use at most {p0} characters.", { p0: REDDIT_TITLE_LIMIT })];
  if (options?.flair.trim() && !/^[A-Za-z0-9-]{1,64}$/.test(options.flair.trim()))
    return [t("Enter a valid Reddit flair ID.")];
  return [];
}

/** The projects the post belongs to: those of the saved post, else the one it is written in. */
const postProjects = (input: {
  projectId?: string;
  draft?: Pick<ContentDraft, "projectIds">;
}): string[] => input.draft?.projectIds ?? (input.projectId ? [input.projectId] : []);

/** Whether an account can be chosen for this post, with the plain reason when it cannot. */
export function accountAvailability(
  account: SocialAccount,
  input: Pick<RuleInput, "projectId" | "snapshot"> & {
    draft?: Pick<ContentDraft, "projectIds" | "repeat">;
  },
): { disabled: boolean; reason?: string } {
  const repeat = input.draft && repeats(input.draft);
  if (
    postProjects(input).some(
      (id) =>
        !account.grants[id]?.includes("draft") && !(repeat && account.grants[id]?.includes("read")),
    )
  )
    return {
      disabled: true,
      reason: t("No access to this project."),
    };
  const capability = publishCapability(input.snapshot, account.id);
  if (!capability || capability.status !== "available")
    return {
      disabled: true,
      reason: capabilityReasonText(
        capability ?? { status: "unsupported", reasonCode: "unsupported.not_yet" },
      ),
    };
  return { disabled: false };
}

/**
 * One account's problem: whether its sentence asks for an answer that is still empty, how that
 * answer is called in a list, and the control that takes it.
 */
function accountProblem(
  account: SocialAccount,
  text: string,
  platform: PlatformDraft | undefined,
  hasMedia: boolean,
): Problem {
  const answers: { text: string; field: EditorField; need?: string }[] = [
    { text: t("Enter a YouTube title."), field: "title", need: t("Title") },
    { text: t("Choose YouTube privacy."), field: "privacy", need: t("Privacy") },
    { text: t("Say whether the video is made for kids."), field: "kids", need: t("Made for kids") },
    { text: t("Choose who can see this post"), field: "privacy", need: t("Who can see it") },
    {
      text: t("Choose who can see the TikTok video."),
      field: "privacy",
      need: t("Who can see it"),
    },
    { text: t("Confirm the TikTok content consent."), field: "consent", need: t("Consent") },
    {
      text: t("Choose one subreddit: 3 to 21 letters, numbers or underscores."),
      field: "community",
      need: platform?.reddit?.subreddit.trim() ? undefined : t("Community"),
    },
    {
      text: t("Enter a title."),
      field: account.platform === "linkedin" ? "article" : "title",
      need: t("Title"),
    },
    { text: t("Choose a Snapchat publishing format."), field: "format", need: t("Format") },
    { text: t("Choose a Pinterest board."), field: "board", need: t("Board") },
    {
      text: t("Enter the frame rate, at least {p0} fps.", { p0: REEL_MIN_FPS }),
      field: "frame-rate",
      need: platform?.facebook?.frameRate === undefined ? t("Frame rate") : undefined,
    },
    { text: t("Enter a document title."), field: "document", need: t("Document title") },
    {
      text: t("Enter a poll question and two to four distinct options."),
      field: "poll",
      need: t("Poll question and options"),
    },
    { text: t("Write the post or attach media."), field: "text", need: t("Text") },
  ];
  const answer = answers.find((item) => item.text === text);
  if (answer)
    return {
      text,
      accountId: account.id,
      field: answer.field,
      ...(answer.need ? { kind: "missing", need: answer.need } : { kind: "wrong" }),
    };
  const media = [
    t("Attach one video or up to four TikTok photos."),
    t("Attach photos for the TikTok photo post."),
    t("Attach exactly one video."),
    t("A Reel needs exactly one video."),
    t("Attach one photo or video for a Facebook Story."),
    t("Attach between one and 20 Instagram images or videos."),
    t("A Pin needs one image or one MP4 video."),
    t("Snapchat API Spotlight requires one owner-uploaded MP4 video."),
  ].includes(text);
  if (!media) return { text, accountId: account.id, kind: "wrong" };
  const onlyVideo = [
    t("Attach exactly one video."),
    t("A Reel needs exactly one video."),
    t("Snapchat API Spotlight requires one owner-uploaded MP4 video."),
  ].includes(text);
  return hasMedia
    ? { text, accountId: account.id, kind: "wrong", field: "media" }
    : {
        text,
        accountId: account.id,
        kind: "missing",
        field: "media",
        need: onlyVideo ? t("Video") : t("Image or video"),
      };
}

/** Every reason the draft cannot be saved or published, in the order the owner should fix them. */
export function draftProblems(input: RuleInput): Problem[] {
  const { draft, now } = input;
  const problems: Problem[] = [];
  if (!input.projectId) problems.push(missing(t("Choose a project first."), "accounts"));
  const accounts = selectedAccounts(draft, input.accounts);
  const repeating = repeats(draft);
  const variants = contentVariants(input);
  const hasContent = (account: SocialAccount, index: number) =>
    !!variants[index]!.media.length || accountHasContent(draft, account);
  // An account whose own text is blank is reported under that account, not as an unwritten post.
  const blankOverride = (account: SocialAccount, index: number) =>
    !!draft.overrides[account.id] && !hasContent(account, index);
  const written = accounts.length ? accounts.every(hasContent) : hasPostContent(draft, accounts);
  if (!draft.accountIds.length)
    problems.push(missing(t("Choose at least one account."), "accounts"));
  // A chosen account that is missing from the snapshot would be dropped from the variants silently.
  for (const id of draft.accountIds) {
    if (!input.accounts.some((account) => account.id === id))
      problems.push({
        ...wrong(t("A chosen account is no longer available."), "accounts"),
        accountId: id,
      });
  }
  if (!written && !accounts.some(blankOverride))
    problems.push(missing(t("Write the post or attach media."), "text"));
  for (const [index, account] of accounts.entries()) {
    // The checks read what this account will publish; the fields may show another account's values.
    const variant = variants[index]!;
    const { text: body, link: ownLink } = variant;
    const media = variantMedia(draft, variant);
    const platform = draft.platform[account.id];
    const add = (text: string) =>
      problems.push(accountProblem(account, text, platform, media.length > 0));
    const availability = accountAvailability(account, input);
    if (availability.disabled)
      problems.push({ ...wrong(availability.reason!), accountId: account.id, fix: "accounts" });
    else if (
      !repeating &&
      postProjects(input).some((id) => !account.grants[id]?.includes("publish"))
    )
      problems.push({
        ...wrong(t("This account may not publish for this project.")),
        accountId: account.id,
        fix: "accounts",
      });
    if (repeating && account.platform === "x")
      problems.push({
        ...wrong(t("X does not accept the same post again. Remove X to repeat this post.")),
        accountId: account.id,
        field: "accounts",
      });
    if (blankOverride(account, index)) add(t("Write the post or attach media."));
    const commentProblem = firstCommentProblem(account, variant, input.snapshot?.policies);
    if (commentProblem) add(commentProblem);
    const shape = { reel: platform?.facebook?.target === "reel", hasMedia: media.length > 0 };
    const limit = characterLimit(account, input.snapshot?.policies, {
      ...shape,
      tiktokPhoto: platform?.tiktok?.mediaType === "photo",
    });
    const story = isInstagramStory(account, draft);
    const count = story ? 0 : characterCount(account, body, ownLink, shape);
    if (limit !== undefined && count > limit)
      add(t("Content for this account can be at most {p0} characters.", { p0: limit }));
    if (usesInstagramApi(account)) {
      if (
        media.length < 1 ||
        media.length > INSTAGRAM_CAROUSEL_MAX ||
        media.some((item) => item.media.kind === "document")
      )
        add(t("Attach between one and 20 Instagram images or videos."));
      if (variant.media.some(({ url, uploadId }) => !uploadId && !(url && isPublicMediaUrl(url))))
        add(t("These accounts need a public HTTPS media address, not an uploaded file."));
      const instagram = variant.instagram ?? {};
      if (instagram.userTags?.some((tag) => !variant.media[tag.mediaIndex ?? 0]))
        add(t("Choose an attachment for every Instagram tag."));
      if (repeating && (Object.keys(instagram).length || variant.media.some((item) => item.alt)))
        add(t("Instagram Stories, tags, alt text and publishing options require a one-time post."));
      // Next to other targets a Story has no caption. For Stories alone, ask the owner to clear it.
      const caption = [body, ownLink].filter(Boolean).join("\n");
      const issue =
        instagramStoryAccountIssue(instagram, account.instagramAccountType) ??
        instagramPublishOptionsIssue(instagram, variant.media, caption);
      if (issue) add(issue);
    } else {
      for (const text of mediaProblems(account.platform, media)) add(text);
      if (
        account.platform === "instagram" &&
        variant.media.some(({ url, uploadId }) => !uploadId || url)
      )
        add(t("Instagram browser publishing requires files uploaded from this device."));
    }
    const apiOnly = apiOnlyPlatform(account);
    const publicUploads = input.snapshot?.publicMediaUploads === true;
    const unreachable =
      !publicUploads && publicMediaAccount(account) && variant.media.some((item) => item.uploadId);
    if (unreachable)
      add(
        t(
          "Instagram and Threads cannot download uploaded files from this computer. Attach the media from a public HTTPS address instead.",
        ),
      );
    if (apiOnly) {
      // Missing or too long text is already reported above, so it is not checked a second time.
      const measurable = hasContent(account, index) && !(limit !== undefined && count > limit);
      const issue = apiOnly.issue(
        {
          kind: "publish",
          payload: {
            text: measurable ? body : "-",
            media: variant.media,
            link: measurable ? ownLink : undefined,
            pinterest: variant.pinterest,
          },
        },
        // A file without a public address is already reported above.
        publicUploads || unreachable,
      );
      if (issue) add(connectionIssueText(issue));
      if (account.platform === "pinterest" && repeating) add(t("Turn off repeat for Pins."));
    }
    if (account.platform === "x") {
      const { x } = variant;
      if (x) {
        const xIssue = xPostExtrasIssue(x, media.length);
        if (xIssue) add(xExtrasIssueText(xIssue));
        if (account.connection === "browser") add(t("Open X to publish these options manually."));
        else if (x.quotePostId && account.xApiProduct !== "enterprise")
          add(t("X quote posts require Enterprise API access."));
      }
    }
    if (media.some((item) => item.media.kind === "document")) {
      if (account.platform !== "linkedin") add(t("PDF documents require a LinkedIn account."));
      else if (media.length !== 1) add(t("Attach one PDF document by itself."));
      else if (!media[0]?.media.title?.trim()) add(t("Enter a document title."));
    }
    if (account.platform === "linkedin") {
      const format = platform?.linkedinFormat;
      if (format && repeating) add(t("Turn off repeat for LinkedIn polls and article links."));
      if (format && (ownLink || (format.kind === "poll" && media.length)))
        add(t("Remove attachments and the separate link for this LinkedIn format."));
      if (format?.kind === "poll") {
        const options = format.options.map((option) => option.trim()).filter(Boolean);
        if (
          !format.question.trim() ||
          options.length < 2 ||
          new Set(options.map((option) => option.toLowerCase())).size !== options.length
        )
          add(t("Enter a poll question and two to four distinct options."));
      }
      if (format?.kind === "article") {
        if (!isHttpUrl(format.source) || !format.source.trim().startsWith("https://"))
          add(t("Enter a link that starts with https://."));
        if (!format.title.trim()) add(t("Enter a title."));
        if (media.length > 1 || media.some((item) => item.media.kind !== "image"))
          add(t("Attach one image for the article thumbnail."));
      }
    }
    if (
      media.some((item) => item.youtubeApiOnly) &&
      (account.platform !== "youtube" || account.connection === "browser")
    )
      add(t("Large videos require a YouTube API connection."));
    if (account.platform === "facebook")
      for (const text of facebookProblems(
        platform?.facebook,
        { ...draft, media, link: ownLink ?? "" },
        body,
        now,
      ))
        add(text);
    if (account.platform === "tiktok")
      for (const text of tiktokProblems(
        platform?.tiktok,
        media,
        input.creator?.[account.id],
        account.connection ?? "oauth",
      ))
        add(text);
    if (account.platform === "youtube")
      for (const text of youtubeProblems(
        { ...platform?.youtube, title: youtubeTitle(platform?.youtube, body) },
        videoProbe(media),
        media.some((item) => item.media.kind === "video"),
      ))
        add(text);
    if (account.platform === "youtube" && account.connection !== "browser") {
      const description = [body, ownLink].filter(Boolean).join("\n");
      for (const text of youtubeDescriptionProblems(description)) add(text);
    }
    if (account.platform === "reddit") {
      for (const text of redditProblems(platform?.reddit)) add(text);
      if (repeating) add(t("Turn off repeat for Reddit posts."));
      if (media.length) add(t("Reddit posts accept text or links without attachments."));
      if (ownLink && body) add(t("Clear the separate link for a Reddit text post."));
    }
    if (account.platform === "snapchat") {
      const { snapchat } = variant;
      if (!snapchat) add(t("Choose a Snapchat publishing format."));
      else {
        const job = {
          kind: "publish" as const,
          payload: {
            snapchat,
            text: body,
            media: variant.media,
            link: ownLink,
          },
        };
        const issue =
          account.connection === "browser"
            ? browserContentIssue(account, job)
            : snapchatContentIssue(account, job);
        if (issue) add(connectionIssueText(issue));
      }
    }
  }
  const link = draft.link.trim();
  if (link && !isPublicMediaUrl(link))
    problems.push(wrong(t("Enter a link that starts with https://."), "link"));
  if (draft.when === "later") {
    const at = scheduledMs(draft);
    if (!draft.scheduledAt) problems.push(missing(t("Choose a date and time."), "time"));
    else if (!Number.isFinite(at)) problems.push(wrong(t("Pick a valid time."), "time"));
    else if (at! <= now) problems.push(wrong(t("Pick a time in the future."), "time"));
  }
  if (repeating) {
    const { every, minMinutes, maxMinutes, totalPosts } = draft.repeat;
    const sent = draft.program?.sent ?? 0;
    if (every === "custom" && !(minMinutes >= 1 && maxMinutes >= minMinutes))
      problems.push(
        wrong(t("Repeat: the longest interval must be at least the shortest."), "repeat"),
      );
    else if (every === "custom" && maxMinutes > REPEAT_MAX_MINUTES)
      problems.push(wrong(t("Repeat: the longest interval can be at most 7 days."), "repeat"));
    if (!(totalPosts >= 1))
      problems.push(wrong(t("Repeat: enter how many posts to make."), "posts"));
    // The Host refuses a repeating post without a post left to send, even turned off.
    else if (totalPosts <= sent)
      problems.push(
        wrong(
          sent === 1
            ? t("The only post was sent. Raise the number of posts to continue.")
            : t("All {p0} posts were sent. Raise the number of posts to continue.", {
                p0: formatNumber(sent),
              }),
          "posts",
        ),
      );
    if (accounts.filter((account) => account.platform === "youtube").length > 1)
      problems.push(wrong(t("A repeating post can use one YouTube account."), "accounts"));
    // A program holds one text for all its accounts and no comments, so neither may be dropped.
    if (accounts.some((account) => draft.overrides[account.id]))
      problems.push(wrong(t("A repeating post uses the same text on every account."), "text"));
    if (draft.firstComment.trim())
      problems.push(wrong(t("A repeating post cannot add a first comment."), "comment"));
  }
  return problems;
}

/**
 * Owner-readable text for a platform or browser content check. The integration layer returns
 * English sentences; the ones with a catalog entry are translated, the rest show as written.
 */
function connectionIssueText(issue: string): string {
  switch (issue) {
    case "Snapchat API publishing requires an OAuth-verified Public Profile UUID.":
      return t("Snapchat API publishing requires an OAuth-verified Public Profile UUID.");
    case "Choose an explicit Spotlight language and country locale, such as tr_TR or en_US.":
      return t("Choose an explicit Spotlight language and country locale, such as tr_TR or en_US.");
    case "Snapchat API Spotlight requires a 6–60 second MP4 of at least 540 × 960 pixels.":
      return t("Snapchat API Spotlight requires a 6–60 second MP4 of at least 540 × 960 pixels.");
    case "Snapchat API Spotlight requires one owner-uploaded MP4 video.":
      return t("Snapchat API Spotlight requires one owner-uploaded MP4 video.");
    case "Snapchat Spotlight descriptions must fit 160 characters.":
      return t("Snapchat Spotlight descriptions must fit 160 characters.");
    case "Threads accepts images and videos only.":
      return t("Threads accepts images and videos only.");
    case "Threads reads images and videos from public HTTPS addresses.":
      return t("Threads reads images and videos from public HTTPS addresses.");
    case "Threads accepts up to 5 links in one post.":
      return t("Threads accepts up to 5 links in one post.");
    case "Bluesky accepts images or one MP4 video.":
      return t("Bluesky accepts images or one MP4 video.");
    case "Bluesky needs uploaded files, not media addresses.":
      return t("Bluesky needs uploaded files, not media addresses.");
    case "Bluesky accepts up to four images or one MP4 video, without mixing them.":
      return t("Bluesky accepts up to four images or one MP4 video, without mixing them.");
    case "Choose a Pinterest board.":
      return t("Choose a Pinterest board.");
    case "A Pin needs one image or one MP4 video.":
      return t("A Pin needs one image or one MP4 video.");
    case "Pinterest needs an uploaded file, not a media address.":
      return t("Pinterest needs an uploaded file, not a media address.");
    default:
      return issue;
  }
}

/** Owner-readable text for each shared X option check; unknown checks keep the generic line. */
function xExtrasIssueText(issue: string): string {
  switch (issue) {
    case "An X poll needs two to four options.":
      return t("An X poll needs two to four options.");
    case "Each X poll option must be 1 to 25 characters.":
      return t("Each X poll option must be 1 to 25 characters.");
    case "An X poll lasts 5 minutes to 7 days.":
      return t("An X poll lasts 5 minutes to 7 days.");
    case "An X poll cannot include media or a quote.":
      return t("An X poll cannot include media or a quote.");
    case "An X thread allows 1 to 24 additional posts, each up to 280 characters.":
      return t("An X thread allows 1 to 24 additional posts, each up to 280 characters.");
    case "Quote post ID must be numeric.":
      return t("Quote post ID must be numeric.");
    default:
      return t("Check X publishing options.");
  }
}

export function selectedAccounts(draft: ContentDraft, accounts: SocialAccount[]): SocialAccount[] {
  return draft.accountIds
    .map((id) => accounts.find((account) => account.id === id))
    .filter((account): account is SocialAccount => account !== undefined);
}

/** Whether one account has something to publish: text, media, or a format that needs neither. */
function accountHasContent(draft: ContentDraft, account: SocialAccount): boolean {
  return (
    !!draft.media.length ||
    hasWrittenText(draft, account.id) ||
    (account.platform === "linkedin" &&
      account.connection === "oauth" &&
      !!draft.platform[account.id]?.linkedinFormat) ||
    (account.platform === "reddit" && !!draft.platform[account.id]?.reddit?.title?.trim())
  );
}

export function hasPostContent(draft: ContentDraft, accounts: SocialAccount[]): boolean {
  if (!accounts.length) return !!draft.media.length || hasWrittenText(draft);
  return accounts.every((account) => accountHasContent(draft, account));
}

/** The Host variants for a valid draft. Call only when `draftProblems` returned nothing. */
export function buildVariants(input: RuleInput): CampaignVariant[] {
  const { draft, now } = input;
  const scheduled = scheduledMs(draft);
  const at = scheduled !== undefined && Number.isFinite(scheduled) ? scheduled : now;
  const link = withUtm(draft.link, draft.utm) || undefined;
  const comment = draft.firstComment.trim();
  const media = mediaOf(draft.media);
  const probe = videoProbe(draft.media);
  const selected = selectedAccounts(draft, input.accounts);
  const hasCaptionTarget = selected.some((account) => !isInstagramStory(account, draft));
  return selected.map((account) => {
    const platform = draft.platform[account.id];
    const variant: CampaignVariant = {
      accountId: account.id,
      text: accountText(draft, account.id).trim(),
      media,
      ...(link ? { link } : {}),
      scheduledAt: at,
      factIds: [...draft.factIds],
    };
    if (account.platform === "x") {
      const x = xPostExtras(platform?.x);
      if (x) variant.x = x;
    }
    if (account.platform === "reddit" && platform?.reddit) {
      const { subreddit, title, flair } = platform.reddit;
      variant.reddit = {
        subreddits: [subreddit.trim()],
        title: title?.trim() ?? "",
        kind: link ? "link" : "self",
        ...(flair.trim() ? { flairId: flair.trim() } : {}),
      };
    }
    if (account.platform === "snapchat") variant.snapchat = snapchatOptions(draft, account.id);
    if (altTextAccount(account)) variant.media = withAltText(platform, draft.media);
    if (account.platform === "pinterest") {
      const pinterest = pinterestPayload(platform?.pinterest);
      if (pinterest) variant.pinterest = pinterest;
    }
    // Spread the saved options first so fields without a form control (category, publish time,
    // TikTok mode and photo fields) survive an edit; the normalized fields below then override.
    if (account.platform === "youtube" && platform?.youtube) {
      variant.youtube = {
        ...platform.youtube,
        title: youtubeTitle(platform.youtube, accountText(draft, account.id)).trim(),
        privacy: platform.youtube.privacy ?? "private",
        madeForKids: platform.youtube.madeForKids ?? false,
        containsSyntheticMedia: platform.youtube.containsSyntheticMedia ?? false,
      };
    }
    if (account.platform === "tiktok" && platform?.tiktok) {
      const tiktok = platform.tiktok;
      variant.tiktok = {
        ...tiktok,
        ...(tiktok.mediaType === "photo"
          ? {
              photoTitle: tiktok.photoTitle?.trim() ?? "",
              photoCoverIndex: tiktok.photoCoverIndex ?? 0,
              autoAddMusic: tiktok.autoAddMusic ?? false,
            }
          : {}),
        privacy: tiktok.privacy ?? "",
        durationSeconds: probe?.durationSeconds ?? 0,
        allowComment: tiktok.allowComment ?? false,
        allowDuet: tiktok.mediaType !== "photo" && (tiktok.allowDuet ?? false),
        allowStitch: tiktok.mediaType !== "photo" && (tiktok.allowStitch ?? false),
        brandContent: tiktok.brandContent ?? false,
        brandOrganic: tiktok.brandOrganic ?? false,
        isAigc: tiktok.isAigc ?? false,
        consent: tiktok.consent === true,
      };
    }
    if (account.platform === "facebook" && platform?.facebook?.target === "reel") {
      variant.facebook = {
        target: "reel",
        durationSeconds: probe?.durationSeconds ?? 0,
        width: probe?.width ?? 0,
        height: probe?.height ?? 0,
        frameRate: platform.facebook.frameRate ?? 0,
      };
    }
    if (usesInstagramApi(account)) {
      const payload = instagramPayload(platform?.instagram, draft.media);
      if (platform?.instagram) variant.instagram = payload.instagram;
      variant.media = payload.media;
      if (payload.instagram.format === "story" && hasCaptionTarget) {
        variant.text = "";
        delete variant.link;
      }
    }
    if (account.platform === "linkedin" && account.connection === "oauth") {
      const format = platform?.linkedinFormat;
      if (format?.kind === "poll")
        variant.linkedinFormat = {
          ...format,
          question: format.question.trim(),
          options: format.options.map((option) => option.trim()).filter(Boolean),
        };
      if (format?.kind === "article")
        variant.linkedinFormat = {
          kind: format.kind,
          source: format.source.trim(),
          title: format.title.trim(),
          ...(format.description?.trim() ? { description: format.description.trim() } : {}),
        };
    }
    if (account.platform === "facebook" && platform?.facebook?.target === "story")
      variant.facebook = { target: "story" };
    if (account.platform === "facebook" && platform?.facebook?.target === "video")
      variant.facebook = { target: "video" };
    const native = platform?.facebook?.scheduledPublishAt;
    const target = platform?.facebook?.target;
    if (account.platform === "facebook" && native && (target === "feed" || target === "video"))
      variant.facebook = { target, scheduledPublishAt: new Date(native).getTime() };
    if (comment && !firstCommentExclusion(account, variant)) variant.firstComment = comment;
    return variant;
  });
}

/**
 * Why this account gets no first comment, or undefined when it does. A comment that is only too
 * long is not left out: it blocks publishing, so the owner shortens it.
 */
export function firstCommentExclusion(
  account: SocialAccount,
  variant: CampaignVariant,
): string | undefined {
  const issue = firstCommentIssue(account, { ...variant, firstComment: "-" });
  return issue && firstCommentIssueText(issue);
}

function firstCommentIssueText(issue: string): string {
  switch (issue) {
    case FIRST_COMMENT_UNSUPPORTED:
      return t("This platform or connection cannot comment on its own posts.");
    case FIRST_COMMENT_RECONNECT:
      return t("Reconnect this account with permission to comment on its own posts.");
    case FIRST_COMMENT_X_PRODUCT:
      return t("Enable a paid X API product to add a first comment.");
    case FIRST_COMMENT_STORY:
      return t("Stories cannot have a first comment.");
    case FIRST_COMMENT_CLOSED:
      return t("Comments are off for this post, so it cannot have a first comment.");
    case FIRST_COMMENT_X_LENGTH:
      return t("The first comment is longer than X allows.");
    case FIRST_COMMENT_LENGTH:
      return t("The first comment is longer than this platform allows.");
    default:
      return issue;
  }
}

/** The length rules of a first comment on an account that will add it. */
function firstCommentProblem(
  account: SocialAccount,
  variant: CampaignVariant,
  policies: SocialPolicies | undefined,
): string | undefined {
  if (!variant.firstComment) return undefined;
  const issue = firstCommentIssue(account, variant);
  if (issue) return firstCommentIssueText(issue);
  const limit = socialLimit(
    effectiveSocialPolicy(policies ?? DEFAULT_SOCIAL_POLICIES, account.platform),
    "comment",
  );
  return limit !== undefined && socialCharacterCount(variant.firstComment) > limit
    ? t("The first comment can be at most {p0} characters.", { p0: limit })
    : undefined;
}

/**
 * What each selected account will publish. The previews and the checks read these, so they show
 * the same content that is saved. A repeating program holds one shared content for all accounts.
 */
export function contentVariants(input: RuleInput): CampaignVariant[] {
  return repeats(input.draft) ? buildVariants(input) : buildDraftVariants(input, false);
}

const videoSize = (options: MediaProbe | undefined): MediaProbe => ({
  durationSeconds: options?.durationSeconds || undefined,
  width: options?.width || undefined,
  height: options?.height || undefined,
});

/**
 * The attachments one account publishes. A saved post can hold other files for it than the shared
 * ones; their size and length are known only as far as the account's own options stored them.
 */
function variantMedia(draft: ContentDraft, variant: CampaignVariant): ContentMedia[] {
  const identity = ({ uploadId, url }: SocialMedia) => uploadId ?? url;
  const reel = variant.facebook?.target === "reel" ? variant.facebook : undefined;
  const stored = reel ?? variant.snapchat ?? variant.tiktok;
  return variant.media.map((media, index) => {
    const shared = draft.media.find((item) => identity(item.media) === identity(media));
    if (shared) return { ...shared, media };
    return {
      localId: `own-${index}`,
      name: media.title ?? media.url ?? media.kind,
      media,
      ...(media.kind === "video" ? { probe: { ...videoSize(stored), restored: true } } : {}),
    };
  });
}

/** Saves existing per-account values unless the corresponding editor field changed. */
export function buildDraftVariants(input: RuleInput, preserveSchedule = true): CampaignVariant[] {
  const variants = buildVariants(input);
  const { draft } = input;
  if (!draft.saved) return variants;

  const { fields, variants: originals } = draft.saved;
  const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
  const sameMedia = same(draft.media, fields.media);
  const sameLink =
    draft.link === fields.link && Object.values(draft.utm).every((part) => !part.trim());
  const sameTime = draft.when === fields.when && draft.scheduledAt === fields.scheduledAt;
  const sameComment = draft.firstComment === fields.firstComment;
  const sameFacts = same(draft.factIds, fields.factIds);
  const existing = new Map(originals.map((variant) => [variant.accountId, variant]));

  return variants.map((variant) => {
    const original = existing.get(variant.accountId);
    if (!original) return variant;
    const previousOptions = fields.platform[variant.accountId];
    const currentOptions = draft.platform[variant.accountId];
    const next = { ...variant };
    if (sameMedia && same(previousOptions, currentOptions)) {
      // The editor only exposes part of some provider payloads. Preserve the stored payload.
      Object.assign(next, original);
      if (!sameLink && original.reddit && variant.reddit) {
        next.reddit = { ...original.reddit, kind: variant.reddit.kind };
      }
    }
    const sameText =
      accountText(draft, variant.accountId) === accountText(fields, variant.accountId);
    next.text =
      sameText && previousOptions?.instagram?.format === currentOptions?.instagram?.format
        ? original.text
        : variant.text;
    next.media =
      sameMedia &&
      same(previousOptions?.instagram?.altText, currentOptions?.instagram?.altText) &&
      same(previousOptions?.altText, currentOptions?.altText)
        ? original.media
        : variant.media;
    next.scheduledAt = sameTime && preserveSchedule ? original.scheduledAt : variant.scheduledAt;
    next.factIds = sameFacts ? original.factIds : variant.factIds;
    const link =
      sameLink && previousOptions?.instagram?.format === currentOptions?.instagram?.format
        ? original.link
        : variant.link;
    if (link === undefined) delete next.link;
    else next.link = link;
    // A changed format can start or end comment support, so the comment follows the new format.
    const comment = !sameComment
      ? variant.firstComment
      : same(previousOptions, currentOptions)
        ? original.firstComment
        : variant.firstComment && (original.firstComment ?? variant.firstComment);
    if (comment === undefined) delete next.firstComment;
    else next.firstComment = comment;
    return next;
  });
}

export function isScheduledDraft(draft: ContentDraft): boolean {
  return (
    draft.when === "later" ||
    draft.accountIds.some((id) => {
      const facebook = draft.platform[id]?.facebook;
      return (
        facebook?.scheduledPublishAt && (facebook.target === "feed" || facebook.target === "video")
      );
    })
  );
}

/** Button label for the single publish action. */
export function publishLabel(draft: ContentDraft): string {
  return isScheduledDraft(draft) ? t("Schedule post") : t("Publish");
}
