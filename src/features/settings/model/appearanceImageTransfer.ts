import {
  appearanceImagePath,
  type AppearanceImageSize,
  type SharedAppearanceSummary,
} from "@bycoda/account-contracts";
import { useEffect, useState } from "react";
import { t } from "../../../shared/i18n";
import { accountApi } from "../../account";
import { addBackgroundLibraryImageBytes, type BackgroundLibraryImage } from "./backgroundLibrary";

/** Limits of one uploaded rendition; quality steps down until the bytes fit. */
export type AppearanceRenditionLimit = { maxEdge: number; quality: number; maxBytes: number };

export const APPEARANCE_IMAGE_FULL: AppearanceRenditionLimit = {
  maxEdge: 2560,
  quality: 0.86,
  maxBytes: 4 * 1024 * 1024,
};
export const APPEARANCE_IMAGE_THUMB: AppearanceRenditionLimit = {
  maxEdge: 480,
  quality: 0.8,
  maxBytes: 128 * 1024,
};
/** Largest shared image a recipient downloads. */
export const APPEARANCE_IMAGE_DOWNLOAD_MAX_BYTES = 8 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 45_000;
const QUALITY_STEP = 0.08;
const QUALITY_MIN = 0.5;

export type AppearanceImageRenditions = {
  full: Uint8Array;
  thumb: Uint8Array;
  contentType: "image/jpeg";
  width: number;
  height: number;
};

/** The size that fits `maxEdge` on the longer side without upscaling. */
export function fitWithin(
  width: number,
  height: number,
  maxEdge: number,
): { width: number; height: number } {
  const scale = Math.min(1, maxEdge / Math.max(width, height, 1));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** Lowercase hex SHA-256 of `bytes`, the version id the account service gives a shared image. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

type Decoded = { source: CanvasImageSource; width: number; height: number; close: () => void };

async function decodeImage(blob: Blob): Promise<Decoded> {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(blob);
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      close: () => bitmap.close(),
    };
  }
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.decoding = "async";
    image.src = url;
    await image.decode();
    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      close: () => undefined,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function canvasJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error(t("Could not encode the image.")))),
      "image/jpeg",
      quality,
    );
  });
}

/**
 * Draws the decoded image once at the rendition size and encodes JPEG, stepping quality down
 * until it fits. Re-encoding drops EXIF and GPS metadata and flattens animation to one frame.
 */
async function encodeRendition(
  decoded: Decoded,
  limit: AppearanceRenditionLimit,
): Promise<{ bytes: Uint8Array; width: number; height: number }> {
  const size = fitWithin(decoded.width, decoded.height, limit.maxEdge);
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error(t("Could not encode the image."));
  context.drawImage(decoded.source, 0, 0, size.width, size.height);
  for (let quality = limit.quality; ; quality -= QUALITY_STEP) {
    const blob = await canvasJpeg(canvas, quality);
    if (blob.size <= limit.maxBytes)
      return { bytes: new Uint8Array(await blob.arrayBuffer()), ...size };
    if (quality - QUALITY_STEP < QUALITY_MIN)
      throw new Error(t("The background image is too large to share."));
  }
}

/** Re-encodes a local background image (a webview URL) into the full and thumbnail JPEGs. */
export async function prepareAppearanceImageRenditions(
  sourceUrl: string,
): Promise<AppearanceImageRenditions> {
  const response = await fetch(sourceUrl);
  if (!response.ok) throw new Error(t("Could not read the background image."));
  const decoded = await decodeImage(await response.blob());
  try {
    const full = await encodeRendition(decoded, APPEARANCE_IMAGE_FULL);
    const thumb = await encodeRendition(decoded, APPEARANCE_IMAGE_THUMB);
    return {
      full: full.bytes,
      thumb: thumb.bytes,
      contentType: "image/jpeg",
      width: full.width,
      height: full.height,
    };
  } finally {
    decoded.close();
  }
}

/**
 * Downloads the full shared image, checks its size and SHA-256 against the published version,
 * and stores it in the local background library.
 */
export async function downloadAndImportAppearanceImage(
  item: Pick<SharedAppearanceSummary, "code" | "name" | "backgroundImage">,
): Promise<BackgroundLibraryImage> {
  const image = item.backgroundImage;
  if (!image) throw new Error(t("This appearance has no background image."));
  const blob = await accountApi().downloadAppearanceImage(
    { code: item.code, version: image.version, size: "full" },
    { timeoutMs: DOWNLOAD_TIMEOUT_MS },
  );
  if (blob.size > APPEARANCE_IMAGE_DOWNLOAD_MAX_BYTES)
    throw new Error(t("The shared background image is too large."));
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes.byteLength > APPEARANCE_IMAGE_DOWNLOAD_MAX_BYTES)
    throw new Error(t("The shared background image is too large."));
  if ((await sha256Hex(bytes)) !== image.version)
    throw new Error(t("The shared background image did not match its checksum."));
  return addBackgroundLibraryImageBytes(bytes, image.contentType, { name: item.name });
}

type ImageUrlEntry = { refs: number; promise: Promise<string> };
const imageUrls = new Map<string, ImageUrlEntry>();

function acquireImageUrl(key: string, load: () => Promise<Blob>): ImageUrlEntry {
  const known = imageUrls.get(key);
  if (known) {
    known.refs += 1;
    return known;
  }
  const entry: ImageUrlEntry = {
    refs: 1,
    promise: load().then((blob) => URL.createObjectURL(blob)),
  };
  // A failed download is forgotten, so the next preview tries again.
  entry.promise.catch(() => {
    if (imageUrls.get(key) === entry) imageUrls.delete(key);
  });
  imageUrls.set(key, entry);
  return entry;
}

function releaseImageUrl(key: string, entry: ImageUrlEntry): void {
  entry.refs -= 1;
  if (entry.refs > 0) return;
  if (imageUrls.get(key) === entry) imageUrls.delete(key);
  entry.promise.then(
    (url) => URL.revokeObjectURL(url),
    () => undefined,
  );
}

/**
 * Blob URL of a shared appearance's background image for previews; `null` while loading, on
 * failure, or when the look has no image. Concurrent previews of one image share one download,
 * and the URL is revoked when the last preview unmounts.
 */
export function useSharedAppearanceImageUrl(
  item: Pick<SharedAppearanceSummary, "code" | "backgroundImage">,
  size: AppearanceImageSize,
): string | null {
  const version = item.backgroundImage?.version;
  const code = item.code;
  const key = version ? appearanceImagePath(code, version, size) : null;
  const [loaded, setLoaded] = useState<{ key: string; url: string } | null>(null);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- downloads the shared preview image into a blob URL (the desktop CSP allows blob: images) and releases it on unmount or image change.
  useEffect(() => {
    if (!key || !version) return;
    let active = true;
    const entry = acquireImageUrl(key, () =>
      accountApi().downloadAppearanceImage(
        { code, version, size },
        { timeoutMs: DOWNLOAD_TIMEOUT_MS },
      ),
    );
    entry.promise.then(
      (url) => {
        if (active) setLoaded({ key, url });
      },
      () => undefined,
    );
    return () => {
      active = false;
      releaseImageUrl(key, entry);
    };
  }, [key, code, version, size]);

  return key && loaded?.key === key ? loaded.url : null;
}
