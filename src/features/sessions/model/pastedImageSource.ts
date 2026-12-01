import { decodeBase64 } from "../../../shared/lib/base64";
import { truncateGraphemes } from "../../../shared/lib/text/truncate";

/** An image named by pasted text. Its address is untrusted and is never opened. */
export type ImageSource = {
  name: string;
  url: string;
  /** Set when the image can be attached: its bytes are in the clipboard. */
  file?: File;
};

/** A multiple of four, so every part of the base64 text can be decoded on its own. */
const BASE64_CHARS_PER_SLICE = 1_048_576;

const IMAGE_EXTENSIONS: Partial<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/bmp": "bmp",
};

/** Decodes base64 image URLs within the count and total size one clipboard may carry. */
export function decodeImage(maxImages: number, maxBytes: number) {
  let count = 0;
  let total = 0;
  return function* (image: ImageSource): Generator<void, File | undefined> {
    const from = image.url.startsWith("<") ? 1 : 0;
    const comma = image.url.slice(from, from + 128).indexOf(",") + from;
    const mime = /^data:(image\/[a-z0-9.+-]+)(?:;[^;]+)*;base64$/i
      .exec(image.url.slice(from, Math.max(comma, from)))?.[1]
      .toLowerCase();
    const extension = mime && IMAGE_EXTENSIONS[mime];
    if (!extension || count >= maxImages) return;
    const to = image.url.length - (from && image.url.endsWith(">") ? 1 : 0);
    // Line breaks are allowed, so this only stops what can never fit.
    if (to - comma > maxBytes * 2) return;
    const padding = image.url.indexOf("=", comma);
    if (padding >= 0 && /[^=\s]/.test(image.url.slice(padding, to))) return;
    try {
      const parts: Uint8Array<ArrayBuffer>[] = [];
      let bytes = 0;
      let rest = "";
      for (let at = comma + 1; at < to; at += BASE64_CHARS_PER_SLICE) {
        const slice = image.url.slice(at, Math.min(to, at + BASE64_CHARS_PER_SLICE));
        const data = rest + (/\s/.test(slice) ? slice.replace(/\s+/g, "") : slice);
        const end =
          at + BASE64_CHARS_PER_SLICE < to ? data.length - (data.length % 4) : data.length;
        const part = decodeBase64(data.slice(0, end));
        rest = data.slice(end);
        parts.push(part);
        bytes += part.length;
        if (total + bytes > maxBytes) return;
        yield;
      }
      if (!bytes) return;
      count++;
      total += bytes;
      // The attachment type follows the file name, so the name has to match the bytes' type.
      const name = imageName(image).replace(/\.[a-z0-9]{2,5}$/i, "") || "image";
      return new File(parts, `${name}.${extension}`, { type: mime });
    } catch {
      return;
    }
  };
}

/** The image's own name as plain words: no Markdown, reference, command or mention syntax. */
export function imageName({ name, url }: ImageSource, fallback = "image"): string {
  return clean(name) || clean(lastPart(url)) || fallback;
}

function clean(value: string): string {
  const short = value
    .slice(0, 1_000)
    .replace(/[[\](){}<>\\/$@`*~|]|\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return truncateGraphemes(short, 48);
}

/** The last part of the address's path. Data and app-only addresses have none. */
function lastPart(url: string): string {
  if (!url || hasPrivateScheme(url)) return "";
  const query = url.search(/[?#]/);
  const path = (query < 0 ? url : url.slice(0, query)).replace(/>$/, "");
  return path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
}

/** Schemes such as `t3-context:` mean something only inside the app that wrote them. */
function hasPrivateScheme(url: string): boolean {
  // One letter is a Windows drive, not a scheme.
  const scheme = /^<?([a-z][a-z0-9+.-]+):/i.exec(url.slice(0, 256))?.[1].toLowerCase();
  return !!scheme && !["http", "https", "file"].includes(scheme);
}

/** A missing Markdown image keeps its address as a plain link, so the pasted text loses nothing. */
export function keptAddress(url: string): string {
  return url && !hasPrivateScheme(url) ? `(${url})` : "";
}
