import { t } from "../../../shared/i18n";
import { YOUTUBE_MAX_VIDEO_BYTES } from "../../../integrations/social/youtube-upload";

export const SOCIAL_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const SOCIAL_VIDEO_MAX_BYTES = 64 * 1024 * 1024;

/** Why an image cannot be uploaded, or undefined when its size is fine. */
export function imageSizeProblem(file: File): string | undefined {
  return file.size > SOCIAL_IMAGE_MAX_BYTES ? t("Images can be at most 5 MiB.") : undefined;
}

/** Why a PDF document cannot be uploaded, or undefined when it can. */
export function documentSizeProblem(file: File): string | undefined {
  return file.type !== "application/pdf" || !file.size || file.size > SOCIAL_IMAGE_MAX_BYTES
    ? t("Select a PDF document up to 5 MiB.")
    : undefined;
}

/** Why a video cannot be uploaded, or undefined when its size is fine. */
export function videoSizeProblem(file: File, youtubeAccountId?: string): string | undefined {
  if (
    file.size >= 12 &&
    file.size <= (youtubeAccountId ? YOUTUBE_MAX_VIDEO_BYTES : SOCIAL_VIDEO_MAX_BYTES)
  )
    return undefined;
  return youtubeAccountId
    ? t("MP4 or WebM videos for YouTube can be at most 256 GiB.")
    : t("MP4/WebM videos can be at most 64 MiB.");
}

/** The size problem of one picked file by its kind, checked before anything is uploaded. */
export function pickedFileSizeProblem(file: File, youtubeAccountId?: string): string | undefined {
  if (file.type === "application/pdf") return documentSizeProblem(file);
  if (file.type.startsWith("video/")) return videoSizeProblem(file, youtubeAccountId);
  return imageSizeProblem(file);
}
