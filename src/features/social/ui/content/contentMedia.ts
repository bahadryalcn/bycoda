import { t } from "../../../../shared/i18n";
import { INSTAGRAM_CAROUSEL_MAX } from "../../../../integrations/social/adapters/instagram-publish";
import { publicMediaAccount } from "../../../../integrations/social/publishingFormats";
import type { SocialAccount, SocialSnapshot } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { uploadForSocialEditor, type SocialMediaEditor } from "../../model/socialMediaEditor";
import { pickedFileSizeProblem } from "../../model/socialUploadLimits";
import { capabilityReasonText } from "../common/capabilityText";
import type { ContentDraft, ContentMedia } from "./contentDraft";
import { isPublicMediaUrl } from "./contentRules";
import { probeVideo } from "./mediaProbe";

const IMAGE_TYPES = ["image/jpeg", "image/png"];
const VIDEO_TYPE = "video/mp4";
const PDF_TYPE = "application/pdf";
const STREAMED_UPLOAD_BYTES = 64 * 1024 * 1024;
const TIKTOK_PHOTO_MAX = 4;

/** What the chosen accounts accept as attachments. */
export type MediaRules = {
  allowDocument: boolean;
  allowTikTokPhotoUrls: boolean;
  /** A chosen account reads its media from public addresses: only that, or beside uploads. */
  publicMedia?: "public-only" | "mixed";
  /** The one YouTube account whose API takes large files. */
  youtubeAccountId?: string;
  /** Why no attachment is possible, for example an account that cannot upload media. */
  blocked?: string;
};

export function mediaRules(
  accounts: SocialAccount[],
  draft: Pick<ContentDraft, "platform">,
  snapshot: SocialSnapshot | undefined,
): MediaRules {
  const upload = (account: SocialAccount) =>
    snapshot?.capabilities[account.id]?.find((item) => item.operation === "media");
  const available = (account: SocialAccount) => upload(account)?.status === "available";
  const [first] = accounts;
  return {
    allowDocument: !!first && accounts.every((account) => account.platform === "linkedin"),
    allowTikTokPhotoUrls: accounts.some(
      (account) =>
        account.platform === "tiktok" &&
        account.connection !== "browser" &&
        draft.platform[account.id]?.tiktok?.mediaType === "photo",
    ),
    publicMedia: !accounts.some(publicMediaAccount)
      ? undefined
      : accounts.every(publicMediaAccount) && !snapshot?.publicMediaUploads
        ? "public-only"
        : "mixed",
    youtubeAccountId: accounts.every(
      (account) =>
        account.platform === "youtube" && account.connection !== "browser" && available(account),
    )
      ? first?.id
      : undefined,
    blocked:
      first && !accounts.some(available)
        ? capabilityReasonText(
            upload(first) ?? { status: "unsupported", reasonCode: "unsupported.not_yet" },
          )
        : undefined,
  };
}

export const acceptsMediaUrl = (rules: MediaRules) =>
  !!rules.publicMedia || rules.allowTikTokPhotoUrls;

/** Why another attachment does not fit, whatever way it is added. */
export function mediaLimit(
  media: ContentMedia[],
  rules: MediaRules,
  adding = 1,
): string | undefined {
  return rules.publicMedia && media.length + adding > INSTAGRAM_CAROUSEL_MAX
    ? t("One post takes up to 20 images and videos.")
    : undefined;
}

/** The native file picker filter for the accepted types. */
export function mediaAccept(rules: MediaRules): string {
  return [
    ...IMAGE_TYPES,
    VIDEO_TYPE,
    ...(rules.allowDocument ? [PDF_TYPE] : []),
    ...(rules.youtubeAccountId ? ["video/webm"] : []),
  ].join(",");
}

/** Why the picked files cannot join the post. The whole pick is refused before any upload. */
export function pickProblem(
  files: File[],
  media: ContentMedia[],
  rules: MediaRules,
): string | undefined {
  const full = mediaLimit(media, rules, files.length);
  if (full) return full;
  const types = mediaAccept(rules).split(",");
  if (files.some((file) => !types.includes(file.type)))
    return rules.allowDocument
      ? t("Use JPEG or PNG images, one MP4 video, or one PDF document.")
      : rules.youtubeAccountId
        ? t("Use JPEG or PNG images, or one MP4 or WebM video.")
        : t("Use JPEG or PNG images, or one MP4 video.");
  if (
    (files.some((file) => file.type === PDF_TYPE) ||
      media.some((item) => item.media.kind === "document")) &&
    files.length + media.length !== 1
  )
    return t("Attach one PDF document by itself.");
  for (const file of files) {
    const problem = pickedFileSizeProblem(file, rules.youtubeAccountId);
    if (problem) return problem;
  }
  return undefined;
}

/** Uploads the picked files one after another and returns them as attachments. */
export async function uploadMedia(
  client: SocialClient,
  editor: SocialMediaEditor,
  files: File[],
  youtubeAccountId?: string,
): Promise<ContentMedia[]> {
  const added: ContentMedia[] = [];
  for (const file of files) {
    const isDocument = file.type === PDF_TYPE;
    const isVideo = file.type.startsWith("video/");
    const upload = await uploadForSocialEditor(editor, client, file, undefined, youtubeAccountId);
    added.push({
      localId: upload.uploadId,
      name: file.name,
      media: {
        kind: isDocument ? "document" : isVideo ? "video" : "image",
        uploadId: upload.uploadId,
        ...(isDocument ? { title: file.name.replace(/\.pdf$/i, "").slice(0, 58) } : {}),
      },
      probe: isVideo ? await probeVideo(file).catch(() => undefined) : undefined,
      ...(isVideo && file.size > STREAMED_UPLOAD_BYTES ? { youtubeApiOnly: true as const } : {}),
      mediaId: upload.managed?.mediaId,
    });
  }
  return added;
}

/** An attachment the platform reads from its public address, or why the address is refused. */
export function mediaFromUrl(
  address: string,
  kind: "image" | "video",
  media: ContentMedia[],
  rules: MediaRules,
): { item: ContentMedia } | { problem: string } {
  const full = mediaLimit(media, rules);
  if (full) return { problem: full };
  if (!rules.publicMedia && media.length >= TIKTOK_PHOTO_MAX)
    return { problem: t("A TikTok photo post can have at most 4 photos.") };
  const url = address.trim();
  if (!isPublicMediaUrl(url))
    return { problem: t("Enter a public HTTPS media URL without credentials.") };
  const { href, hostname, pathname } = new URL(url);
  if (media.some((item) => item.media.url === url || item.media.url === href))
    return { problem: t("This address is already attached.") };
  return {
    item: {
      localId: crypto.randomUUID(),
      name: pathname.split("/").filter(Boolean).pop() || hostname,
      media: { kind, url },
    },
  };
}
