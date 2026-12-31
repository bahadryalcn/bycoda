/** The largest picture, in base64 characters, one assistant step may carry. */
export const MAX_STEP_IMAGE_CHARS = 6 * 1024 * 1024;

/** Identify supported image bytes by their signature rather than the file name. */
export function sniffImageMime(bytes: Uint8Array): string | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "image/png";
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) return "image/gif";
  if (startsWith(bytes, [0x42, 0x4d])) return "image/bmp";
  if (startsWith(bytes, [0x00, 0x00, 0x01, 0x00])) return "image/x-icon";
  // RIFF....WEBP — the four size bytes at offset 4 are skipped.
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(bytes.subarray(8), [0x57, 0x45, 0x42, 0x50])
  ) {
    return "image/webp";
  }
  // ....ftyp{avif,avis} — an ISO base media box, shared with HEIF and MP4.
  if (startsWith(bytes.subarray(4), [0x66, 0x74, 0x79, 0x70])) {
    const brand = String.fromCharCode(...bytes.subarray(8, 12));
    if (brand === "avif" || brand === "avis") return "image/avif";
  }
  return null;
}

/**
 * MIME type for an image a Markdown document shows, or null when the bytes
 * are not one. Raster images are sniffed as in the viewer. SVG has no magic
 * number, so a `.svg` file must be text that contains an `<svg` element; it is
 * then shown through an `<img>`, where its scripts and external references
 * never run. A Git LFS pointer in place of the image matches neither.
 */
export function sniffDocumentImageMime(path: string, bytes: Uint8Array): string | null {
  const raster = sniffImageMime(bytes);
  if (raster) return raster;
  if (!/\.svg$/i.test(path) || bytes.includes(0)) return null;
  const text = new TextDecoder().decode(bytes.subarray(0, 64 * 1024));
  return /<svg[\s>]/i.test(text) ? "image/svg+xml" : null;
}

function startsWith(bytes: Uint8Array, magic: number[]): boolean {
  if (bytes.length < magic.length) return false;
  return magic.every((byte, index) => bytes[index] === byte);
}
