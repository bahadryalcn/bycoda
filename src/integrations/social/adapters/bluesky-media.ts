import { SocialPlatformError } from "../adapter";
import { mediaMime } from "./durable-publish";

/** One uploaded file as the post record names it, with the size the app needs for its shape. */
export type BlueskyBlob = {
  cid: string;
  mimeType: string;
  size: number;
  width?: number;
  height?: number;
};

/** app.bsky.embed.images: at most 2,000,000 bytes per image. */
export const BLUESKY_IMAGE_BYTES = 2_000_000;
const IMAGE_TOO_LARGE = "Bluesky accepts images up to 2 MB. Attach a smaller image.";
const IMAGE_TYPE = "Bluesky posts from this app use JPEG or PNG images.";

export type ImageInfo = { mimeType: string; width?: number; height?: number };

const u16 = (bytes: Uint8Array, at: number, little = false) =>
  little ? bytes[at]! | (bytes[at + 1]! << 8) : (bytes[at]! << 8) | bytes[at + 1]!;

/** True when the EXIF orientation of an APP1 segment turns the picture by a quarter. */
function quarterTurned(bytes: Uint8Array, start: number, end: number): boolean {
  if (String.fromCharCode(...bytes.subarray(start, start + 4)) !== "Exif") return false;
  const tiff = start + 6;
  const little = bytes[tiff] === 0x49;
  const directory = tiff + u16(bytes, tiff + (little ? 4 : 6), little);
  if (directory + 2 > end) return false;
  const entries = u16(bytes, directory, little);
  for (let index = 0; index < entries; index++) {
    const entry = directory + 2 + index * 12;
    if (entry + 12 > end) return false;
    if (u16(bytes, entry, little) === 0x0112) return u16(bytes, entry + 8, little) >= 5;
  }
  return false;
}

function jpegSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  let turned = false;
  let at = 2;
  while (at + 9 < bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1]!;
    const length = u16(bytes, at + 2);
    if (length < 2) return undefined;
    if (marker === 0xe1) turned ||= quarterTurned(bytes, at + 4, at + 2 + length);
    // Start-of-frame markers hold the size; C4, C8 and CC are other segments.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const height = u16(bytes, at + 5);
      const width = u16(bytes, at + 7);
      return turned ? { width: height, height: width } : { width, height };
    }
    at += 2 + length;
  }
  return undefined;
}

export function blueskyImage(bytes: Uint8Array): ImageInfo {
  if (bytes.length > BLUESKY_IMAGE_BYTES)
    throw new SocialPlatformError("unsupported", undefined, { reason: IMAGE_TOO_LARGE });
  const mimeType = mediaMime(bytes);
  if (mimeType !== "image/png" && mimeType !== "image/jpeg")
    throw new SocialPlatformError("unsupported", undefined, { reason: IMAGE_TYPE });
  const size =
    mimeType === "image/jpeg"
      ? jpegSize(bytes)
      : bytes.length >= 24
        ? {
            width: u16(bytes, 16) * 65_536 + u16(bytes, 18),
            height: u16(bytes, 20) * 65_536 + u16(bytes, 22),
          }
        : undefined;
  return {
    mimeType,
    ...(size && size.width > 0 && size.height > 0 ? size : {}),
  };
}

export function uploadedBlob(value: unknown, info?: ImageInfo): BlueskyBlob {
  const blob = value as
    | { ref?: { $link?: unknown }; mimeType?: unknown; size?: unknown }
    | undefined;
  const cid = blob?.ref?.$link;
  if (
    typeof cid !== "string" ||
    !/^[a-z0-9]{10,120}$/i.test(cid) ||
    typeof blob?.mimeType !== "string" ||
    !Number.isSafeInteger(blob.size)
  )
    throw new SocialPlatformError("unknown");
  return {
    cid,
    mimeType: blob.mimeType,
    size: Number(blob.size),
    ...(info?.width && info.height ? { width: info.width, height: info.height } : {}),
  };
}

export const blobRecord = ({ cid, mimeType, size }: BlueskyBlob) => ({
  $type: "blob",
  ref: { $link: cid },
  mimeType,
  size,
});
