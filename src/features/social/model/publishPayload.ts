import type { CampaignVariant, SocialMedia } from "./social";

/** Keep attachment identity and order identical in the owner dialog and the Host membership check. */
export function youtubeFiles(input: Record<string, unknown>) {
  const files: Array<{ field: string; item: SocialMedia }> = [];
  for (const row of [input, input.patch]) {
    if (!row || typeof row !== "object") continue;
    for (const [field, value] of Object.entries(row)) {
      if (
        ![
          "avatarUploadId",
          "bannerUploadId",
          "uploadId",
          "imageUploadIds",
          "videoUploadId",
        ].includes(field)
      )
        continue;
      for (const uploadId of Array.isArray(value) ? value : [value]) {
        if (typeof uploadId === "string" && uploadId)
          files.push({
            field,
            item: { kind: field === "videoUploadId" ? "video" : "image", uploadId },
          });
      }
    }
  }
  return files;
}

/** Both campaign queues and owner review use the same publish job payload. */
export function publishPayload(variant: CampaignVariant) {
  return {
    text: variant.text,
    media: variant.media,
    link: variant.link,
    youtube: variant.youtube,
    tiktok: variant.tiktok,
    snapchat: variant.snapchat,
    facebook: variant.facebook,
    instagram: variant.instagram,
    ...(variant.x ? { x: variant.x } : {}),
    linkedinFormat: variant.linkedinFormat,
    ...(variant.reddit ? { reddit: variant.reddit } : {}),
    ...(variant.pinterest ? { pinterest: variant.pinterest } : {}),
  };
}
