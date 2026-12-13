export { formatFileSize, formatMediaDuration } from "../../../shared/i18n/format";
export { sniffDocumentImageMime, sniffImageMime } from "../../../shared/lib/imageMime";
import { basename } from "../../../platform/tauri/fs";
import { documentKind } from "./documentViewer";
import { mediaKind } from "./mediaPreview";

/** Binary formats without a built-in renderer must not enter the text editor. */
export function needsExternalViewer(path: string): boolean {
  return /\.(?:heic|heif|tiff?|pptx?|pptm|ppsx?|odp|ods|odt|zip|rar|7z|tar|tgz|gz|bz2|xz|zst|eyp|epub)$/i.test(
    basename(path),
  );
}

/** Only formats with a rendered viewer in FilePane/FileEditor. */
export function canPreviewFile(path: string): boolean {
  return (
    isImagePath(path) ||
    mediaKind(path) !== null ||
    documentKind(path) !== null ||
    /\.(md|mdx|markdown|html?|svg)$/i.test(basename(path))
  );
}

const IMAGE_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".avif",
  ".bmp",
  ".ico",
]);

/**
 * Whether a path belongs to the image viewer, decided before anything is read.
 *
 * `.svg` is deliberately absent: it is text, so it keeps opening in the editor,
 * which offers its own rendered preview alongside the source.
 */
export function isImagePath(path: string): boolean {
  const name = basename(path).toLowerCase();
  const extension = name.includes(".") ? name.slice(name.lastIndexOf(".")) : "";
  return IMAGE_EXTENSIONS.has(extension);
}
