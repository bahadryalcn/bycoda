import { t } from "../../../../shared/i18n";
import { INSTAGRAM_CAROUSEL_MAX } from "../../../../integrations/social/adapters/instagram-publish";
import type { LibraryAddInput, LibraryItem } from "../../model/publishingKit";
import type { ContentMedia } from "./contentDraft";

export type LibraryPickRules = {
  media: ContentMedia[];
  allowDocument?: boolean;
  allowTikTokPhotoUrls?: boolean;
  publicMedia?: "public-only" | "mixed";
};

const identity = (media: ContentMedia["media"]) => media.uploadId ?? media.url;

export const isAttached = (item: LibraryItem, media: ContentMedia[]) =>
  media.some((other) => identity(other.media) === identity(item.media));

/** Why a library item cannot join this post: the same limits the file and address fields keep. */
export function libraryPickProblem(item: LibraryItem, rules: LibraryPickRules): string | undefined {
  const { media, allowDocument, allowTikTokPhotoUrls, publicMedia } = rules;
  if (isAttached(item, media)) return t("Already attached.");
  if (publicMedia && media.length >= INSTAGRAM_CAROUSEL_MAX)
    return t("One post takes up to 20 images and videos.");
  if (item.media.kind === "document" && !allowDocument)
    return t("PDF documents require a LinkedIn account.");
  if (
    media.length &&
    (item.media.kind === "document" || media.some((other) => other.media.kind === "document"))
  )
    return t("Attach one PDF document by itself.");
  if (item.media.uploadId && publicMedia === "public-only")
    return t("These accounts need a public HTTPS media address, not an uploaded file.");
  if (
    !item.media.uploadId &&
    !publicMedia &&
    !(allowTikTokPhotoUrls && item.media.kind === "image")
  )
    return t("These accounts need an uploaded file, not a web address.");
  return undefined;
}

export function mediaFromLibrary(item: LibraryItem): ContentMedia {
  const { kind, uploadId } = item.media;
  return {
    localId: uploadId ?? crypto.randomUUID(),
    name: item.name,
    media: {
      ...item.media,
      ...(kind === "document"
        ? { title: item.media.title ?? item.name.replace(/\.pdf$/i, "").slice(0, 58) }
        : {}),
    },
    // The library may not know the size or length, which is not the same as an unreadable video.
    probe:
      kind === "video"
        ? {
            durationSeconds: item.durationSeconds,
            width: item.width,
            height: item.height,
            restored: true,
          }
        : undefined,
    ...(uploadId ? { mediaId: uploadId } : {}),
  };
}

export function libraryInput(item: ContentMedia, projectId?: string): LibraryAddInput {
  const { durationSeconds, width, height } = item.probe ?? {};
  return {
    name: item.name,
    media: item.media,
    source: "upload",
    ...(projectId ? { projectId } : {}),
    ...(durationSeconds ? { durationSeconds } : {}),
    ...(width ? { width } : {}),
    ...(height ? { height } : {}),
  };
}
