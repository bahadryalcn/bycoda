import { GFM, parser } from "@lezer/markdown";
import { t } from "../../../shared/i18n/core";
import { decodeBase64 } from "../../../shared/lib/base64";
import { errorText } from "../../../shared/lib/errors";
import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import type { AttachmentReadCapacity } from "./attachmentReadCapacity";
import { PASTED_TEXT_FILENAME } from "./attachmentPresentation";
import { attachmentDraftTokens } from "./attachmentTokens";
import {
  attachmentsFromFiles,
  filesFromClipboard,
  MAX_ATTACHMENTS,
  MAX_EMBED_BYTES,
  MAX_TOTAL_EMBED_BYTES,
  revokeAttachment,
} from "./attachments";
import type { Attachment } from "./session";

/**
 * Pasting text that has images in it.
 *
 * The clipboard is untrusted. An image is added only when its bytes are in the clipboard (a
 * file, a bitmap or a base64 data URL). An address is never opened, whatever its scheme. The
 * text goes into the draft at once with a marker at each image's place. An image that is
 * attached replaces its marker with its token, so a read that fails, stops or outlives the view
 * leaves text that already says which image is missing.
 */

// shortcut: above this size each line is parsed alone, so a reference that spans lines is missed.
// Upgrade by parsing the whole text in a worker.
const MAX_PARSED_CHARS = 2_000_000;
/** The Host refuses a message above 256,000 characters, so longer text becomes a file. */
const MAX_DRAFT_CHARS = 250_000;
const MAX_HTML_CHARS = Math.ceil(MAX_EMBED_BYTES / 3) * 4 + 4 * 1024 * 1024;
const MAX_BASE64_CHARS = Math.ceil(MAX_EMBED_BYTES / 3) * 4;
/** How much text next to an image finds its place when the HTML and plain text differ. */
const ANCHOR_CHARS = 32;

const IMAGE_EXTENSIONS: Partial<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/bmp": "bmp",
};

const markdown = parser.configure([GFM]);

type ImageSource = {
  name: string;
  url: string;
  /** Set when the image has to be added: its bytes are in the clipboard. */
  file?: File;
  marker?: string;
};
/** A place in the plain text that `image` takes. `start` equals `end` when nothing is replaced. */
type ImagePlace = { start: number; end: number; image: ImageSource };
type HtmlImage = { name: string; url: string; offset: number };

/**
 * One image of the paste, or the file of a text that is too long for a message. The marker is
 * empty when the image has no bytes and its place is in that file instead of the draft.
 */
export type PastedImage = { name: string; marker: string; file?: File; isText?: true };
export type PastedImageText = { text: string; images: PastedImage[] };

type ClipboardSource = Pick<DataTransfer, "getData"> & Parameters<typeof filesFromClipboard>[0];

/**
 * The pasted text with a marker for each of its images, or null when the paste is not text with
 * images. `draft` is the field the paste lands in: an image link that lands in its code is text.
 * With `longTextAsFile`, text too long for a message goes into a file. Only that file's marker
 * and the markers of images with bytes go into the draft. Leave it off where files cannot be
 * attached, so the text itself stays.
 */
export function pastedImageText(
  clipboard: ClipboardSource,
  draft: { value: string; start: number; end: number },
  longTextAsFile: boolean,
): PastedImageText | null {
  const plain = clipboard.getData("text/plain").replace(/\r\n?/g, "\n");
  if (/^\s*file:/i.test(plain)) return null;
  // A `!command` line runs exactly as it was pasted. `![` starts an image, not a command.
  if (/^!(?!\[)/.test(draft.value.slice(0, draft.start) + plain.slice(0, 2))) return null;
  const files = filesFromClipboard(clipboard);
  if (files.some((file) => !file.type.startsWith("image/"))) return null;
  // With no text, or only the names or address of the copied files, this is a file paste.
  if (files.length && (!plain.trim() || namesOnly(plain, files))) return null;

  const html = clipboard.getData("text/html") ?? "";
  // Too large to read. Its images are still counted, so they cannot disappear unnoticed.
  const unread = html.length > MAX_HTML_CHARS && /<img[\s>]/i.test(html);
  const rich = html.length > MAX_HTML_CHARS ? { text: "", images: [] } : htmlImages(html);
  const places = markdownImages(plain, draft);
  const sources = [...new Set(places.map(({ image }) => image))];
  const fromMarkdown = sources.length > 0;
  const decode = imageDecoder();

  if (fromMarkdown) {
    for (const image of sources) image.file = decode(image);
    const unused = assignHtmlImages(sources, rich.images, decode);
    for (const image of unused) places.push({ start: plain.length, end: plain.length, image });
  } else {
    const byUrl = new Map<string, ImageSource>();
    const at = htmlOffsets(plain, rich);
    rich.images.forEach(({ name, url }, index) => {
      let image = byUrl.get(url);
      if (!image) {
        image = { name, url };
        image.file = decode(image);
        if (url) byUrl.set(url, image);
      }
      places.push({ start: at[index], end: at[index], image });
    });
  }
  for (const file of assignFiles([...new Set(places.map(({ image }) => image))], files))
    places.push({
      start: plain.length,
      end: plain.length,
      image: { name: file.name, url: "", file },
    });
  if (unread) places.push({ start: plain.length, end: plain.length, image: { name: "", url: "" } });
  // An image copied on its own can be only on the native clipboard, which is read separately.
  if (!places.length || (!plain.trim() && !places.some(({ image }) => image.file))) return null;

  // Each marker is unique in the draft, so a finished read replaces only its own.
  const taken = new Set(
    `${draft.value}\n${plain}`.match(/\[(?:Image|Text) not attached: [^[\]\n]*\]/g),
  );
  const copies = new Map<string, number>();
  const uniqueMarker = (kind: "Image" | "Text", name: string) => {
    let label = name;
    let copy = copies.get(name) ?? 1;
    while (taken.has(`[${kind} not attached: ${label}]`)) label = `${name} (${++copy})`;
    copies.set(name, copy);
    const marker = `[${kind} not attached: ${label}]`;
    taken.add(marker);
    return { name: label, marker };
  };
  for (const { image } of places) {
    if (image.marker) continue;
    const { name, marker } = uniqueMarker("Image", imageName(image));
    image.name = name;
    image.marker = marker + (image.file ? "" : keptAddress(image.url, fromMarkdown));
  }
  const text = withMarkers(plain, places, ({ marker }) => marker!);
  const images = [...new Set(places.map(({ image }) => image))].map(({ name, marker, file }) => ({
    name,
    marker: marker!,
    ...(file ? { file } : {}),
  }));
  if (!longTextAsFile || text.length <= MAX_DRAFT_CHARS) return { text, images };

  // The file cannot change after its images are read, so it names an image that has bytes
  // without saying whether it was attached. The draft's markers and the notice say that.
  const content = withMarkers(plain, places, ({ marker, file }) =>
    file ? `[Image: ${imageName({ name: file.name, url: "" })}]` : marker!,
  );
  const file = new File([content], PASTED_TEXT_FILENAME, { type: "text/plain" });
  // Too large for a file as well: the text stays in the draft instead of being lost.
  if (file.size > MAX_EMBED_BYTES) return { text, images };
  const longText: PastedImage = {
    ...uniqueMarker("Text", PASTED_TEXT_FILENAME),
    file,
    isText: true,
  };
  const before = draft.value.slice(0, draft.start);
  const after = draft.value.slice(draft.end);
  const markers = [longText, ...images.filter((image) => image.file)].map(({ marker }) => marker);
  return {
    text:
      (/\S$/.test(before) ? " " : "") +
      markers.join("\n") +
      (/^[^\s,.;:!?)]/.test(after) ? " " : ""),
    // The text comes first, so it also gets the last free attachment place.
    images: [longText, ...images.map((image) => (image.file ? image : { ...image, marker: "" }))],
  };
}

/** Names the images that have no bytes to attach. Null when every image has them. */
export function missingImagesNotice(names: readonly string[]): string | null {
  return names.length
    ? t("These images were not attached: {p0}. Their places are marked in the text.", {
        p0: names.join(", "),
      })
    : null;
}

export type AttachedPastedImages = {
  files: Attachment[];
  /** An image whose bytes were in the clipboard could not be added. */
  failed: boolean;
  /** Names every image of the paste that is still missing. The caller adds `capacity.notice()`. */
  notice: string | null;
  /** Put the tokens of the attached images at their markers and keep the caret in place. */
  place: (
    text: string,
    caret: number,
    attachments: Attachment[],
  ) => { text: string; caret: number };
};

/**
 * Attach the images in the order of the text, with the normal type, size and count checks.
 * `currentText` is the live draft: an image whose marker the owner deleted is not attached.
 */
export async function attachPastedImages(
  images: readonly PastedImage[],
  currentText: () => string,
  capacity: AttachmentReadCapacity,
): Promise<AttachedPastedImages> {
  const attached: { image: PastedImage; file: Attachment }[] = [];
  const failures = new Set<PastedImage>();
  const reasons = new Set<string>();
  let tooLarge = false;
  let embedded = 0;
  for (const image of images) {
    if (!image.file || !currentText().includes(image.marker)) continue;
    try {
      // One at a time: a skipped or failed image must not move the next one to its place.
      const [read] = await attachmentsFromFiles([image.file], {
        capacity,
        onSkipped: (skipped) => {
          tooLarge ||= skipped.some(({ reason }) => reason === "too-large");
        },
      });
      if (!read) {
        failures.add(image);
        continue;
      }
      let file = read;
      if (file.data && file.path && embedded + file.size > MAX_TOTAL_EMBED_BYTES) {
        const { data: _data, ...rest } = file;
        file = rest;
      }
      if (file.data) embedded += file.size;
      attached.push({ image, file });
    } catch (error) {
      failures.add(image);
      reasons.add(errorText(error));
    }
  }
  const text = currentText();
  const kept = attached.filter(({ image, file }) => {
    if (text.includes(image.marker)) return true;
    revokeAttachment(file);
    return false;
  });
  const missing = images.filter(
    (image) => (!image.file || failures.has(image)) && text.includes(image.marker),
  );
  const missingText = missing.find(({ isText }) => isText);
  return {
    files: kept.map(({ file }) => file),
    failed: missing.some((image) => failures.has(image)),
    notice:
      [
        missingText ? t("Could not save attachment {p0}.", { p0: missingText.name }) : null,
        missingImagesNotice(missing.filter(({ isText }) => !isText).map(({ name }) => name)),
        tooLarge
          ? t("An image can be up to {p0} MB.", { p0: Math.round(MAX_EMBED_BYTES / 1024 / 1024) })
          : null,
        ...reasons,
      ]
        .filter(Boolean)
        .join(" ") || null,
    place(value, caret, attachments) {
      const tokens = attachmentDraftTokens(attachments);
      let next = value;
      let at = caret;
      for (const { image, file } of kept) {
        const index = attachments.findIndex(
          (item) => item.id === file.id || (!!file.path && item.path === file.path),
        );
        if (index < 0) continue;
        const token = tokens[index];
        for (
          let start = next.indexOf(image.marker);
          start >= 0;
          start = next.indexOf(image.marker, start + token.length)
        ) {
          const end = start + image.marker.length;
          next = next.slice(0, start) + token + next.slice(end);
          if (at >= end) at += token.length - image.marker.length;
          else if (at > start) at = start + token.length;
        }
      }
      return { text: next, caret: at };
    },
  };
}

/** A file manager or "Copy image" puts the names or the address of the files in the text. */
function namesOnly(plain: string, files: File[]): boolean {
  const lines = plain
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 1 && /^(?:[a-z][a-z0-9+.-]*:\/\/|data:)\S+$/i.test(lines[0])) return true;
  const names = new Set(files.map(({ name }) => name));
  return lines.every((line) => names.has(line.split(/[\\/]/).pop()!));
}

/** Real Markdown images of the pasted part. The whole draft is parsed, so its code counts. */
function markdownImages(
  plain: string,
  draft: { value: string; start: number; end: number },
): ImagePlace[] {
  if (!plain.includes("![")) return [];
  const found: { start: number; end: number; alt: string; url?: string; label?: string }[] = [];
  const definitions = new Map<string, string>();
  /** `offset` is where `text` starts, counted from the start of the pasted text. */
  const scan = (text: string, offset: number) =>
    markdown.parse(text).iterate({
      enter({ name, node }) {
        const child = (type: string) => {
          const part = node.getChild(type);
          return part ? text.slice(part.from, part.to) : undefined;
        };
        if (name === "LinkReference") {
          const label = child("LinkLabel");
          const url = child("URL");
          if (label && url && !definitions.has(labelKey(label)))
            definitions.set(labelKey(label), url);
          return false;
        }
        if (name !== "Image") return;
        const [open, close] = node.getChildren("LinkMark");
        const start = node.from + offset;
        const end = node.to + offset;
        if (open && close && start >= 0 && end <= plain.length) {
          const alt = text.slice(open.to, close.from);
          const label = child("LinkLabel");
          found.push({
            start,
            end,
            alt,
            url: child("URL"),
            label: label && label !== "[]" ? label : `[${alt}]`,
          });
        }
        return false;
      },
    });
  if (draft.value.length + plain.length <= MAX_PARSED_CHARS)
    scan(draft.value.slice(0, draft.start) + plain + draft.value.slice(draft.end), -draft.start);
  else {
    let fence = "";
    let at = 0;
    for (const line of plain.split("\n")) {
      const mark = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/.exec(line)?.[1];
      if (fence) {
        // A closing fence has the same character, is at least as long and stands alone.
        if (mark?.startsWith(fence) && line.trim() === mark) fence = "";
      } else if (mark) fence = mark;
      else if (line.includes("![") || /^ {0,3}\[[^\]]+\]:/.test(line)) {
        // Without its list, a nested item would look like indented code.
        const content = line.trimStart();
        scan(content, at + line.length - content.length);
      }
      at += line.length + 1;
    }
  }
  const byUrl = new Map<string, ImageSource>();
  return found.flatMap(({ start, end, alt, url, label }) => {
    const address = url ?? (label ? definitions.get(labelKey(label)) : undefined);
    if (!address) return [];
    // The same address twice is one image with two places.
    let image = byUrl.get(address);
    if (!image) byUrl.set(address, (image = { name: alt, url: address }));
    return [{ start, end, image }];
  });
}

function labelKey(label: string): string {
  return label.slice(1, -1).trim().replace(/\s+/g, " ").toLowerCase();
}

/** Images of the copied HTML, with how many non-space characters come before each one. */
function htmlImages(html: string): { text: string; images: HtmlImage[] } {
  const images: HtmlImage[] = [];
  if (!/<img[\s>]/i.test(html)) return { text: "", images };
  // A parsed document is inert: it runs no scripts and loads no images.
  const body = new DOMParser().parseFromString(html, "text/html").body;
  let text = "";
  const visit = (node: Node) => {
    if (node.nodeType === 3) {
      text += packed(node.nodeValue ?? "");
      return;
    }
    if (node.nodeType !== 1) return;
    const element = node as Element;
    const tag = element.tagName.toLowerCase();
    if (/^(?:script|style|template|noscript|title)$/.test(tag) || isHidden(element)) return;
    if (tag === "img")
      images.push({
        name: element.getAttribute("alt") ?? "",
        url: element.getAttribute("src")?.trim() ?? "",
        offset: text.length,
      });
    else for (const child of Array.from(element.childNodes)) visit(child);
  };
  for (const child of Array.from(body.childNodes)) visit(child);
  return { text, images };
}

/** Tracking pixels and images hidden from readers are not part of what the owner copied. */
function isHidden(element: Element): boolean {
  return (
    element.hasAttribute("hidden") ||
    /display\s*:\s*none/i.test(element.getAttribute("style") ?? "") ||
    (element.tagName.toLowerCase() === "img" &&
      (element.getAttribute("aria-hidden") === "true" ||
        ["width", "height"].some((name) =>
          /^\s*[01](?:px)?\s*$/.test(element.getAttribute(name) ?? ""),
        )))
  );
}

function packed(text: string): string {
  return text.replace(/\s+/g, "");
}

/** Where each HTML image belongs in the plain text. Their order never changes. */
function htmlOffsets(plain: string, rich: { text: string; images: HtmlImage[] }): number[] {
  if (!rich.images.length) return [];
  const compact = packed(plain);
  const exact = compact === rich.text;
  let cursor = 0;
  let previous = 0;
  const offsets = rich.images.map(({ offset }, index) => {
    if (exact) return offset;
    const next = rich.images[index + 1]?.offset ?? rich.text.length;
    const before = rich.text.slice(Math.max(previous, offset - ANCHOR_CHARS), offset);
    const after = rich.text.slice(offset, Math.min(next, offset + ANCHOR_CHARS));
    previous = offset;
    const found = before ? compact.indexOf(before, cursor) : -1;
    if (found >= 0) cursor = found + before.length;
    else if (before) {
      // List numbers or link addresses can differ before the image, so try the text after it.
      const following = after ? compact.indexOf(after, cursor) : -1;
      cursor = following >= 0 ? following : compact.length;
    }
    return cursor;
  });
  // Turn the counts of non-space characters into positions in the text.
  const positions: number[] = [];
  let count = 0;
  let at = 0;
  for (const offset of offsets) {
    while (count < offset && at < plain.length) {
      if (!/\s/.test(plain[at])) count++;
      at++;
    }
    const gap = /^\s*/.exec(plain.slice(at, at + 64))![0];
    const line = gap.indexOf("\n");
    // Between two paragraphs the image gets its own line.
    const ownLine = at > 0 && line >= 0 && gap.indexOf("\n", line + 1) >= 0;
    positions.push(ownLine ? at + line + 1 : at);
  }
  return positions;
}

/** Decodes base64 image URLs within the count and total size one clipboard may carry. */
function imageDecoder() {
  let count = 0;
  let bytes = 0;
  return (image: ImageSource): File | undefined => {
    const url = image.url.replace(/^<|>$/g, "");
    const comma = url.slice(0, 128).indexOf(",");
    const mime = /^data:(image\/[a-z0-9.+-]+)(?:;[^;]+)*;base64$/i
      .exec(url.slice(0, Math.max(comma, 0)))?.[1]
      .toLowerCase();
    const extension = mime && IMAGE_EXTENSIONS[mime];
    if (!extension || count >= MAX_ATTACHMENTS) return;
    const data = url.slice(comma + 1).replace(/\s+/g, "");
    if (!data || data.length > MAX_BASE64_CHARS || bytes + data.length > MAX_BASE64_CHARS) return;
    try {
      const content = decodeBase64(data);
      count++;
      bytes += data.length;
      // The attachment type follows the file name, so the name has to match the bytes' type.
      const name = imageName(image).replace(/\.[a-z0-9]{2,5}$/i, "") || "image";
      return new File([content], `${name}.${extension}`, { type: mime });
    } catch {
      return;
    }
  };
}

/** Give Markdown images the bytes the HTML has for them. Returns the HTML's other images. */
function assignHtmlImages(
  sources: ImageSource[],
  images: HtmlImage[],
  decode: (image: ImageSource) => File | undefined,
): ImageSource[] {
  const distinct = [...new Map(images.map((image) => [image.url || image, image])).values()];
  const known = new Set(sources.map(({ url }) => url));
  const readable = distinct.flatMap(({ name, url }, index) => {
    if (known.has(url)) return [];
    const file = decode({ name, url });
    return file ? [{ index, image: { name, url, file } as ImageSource }] : [];
  });
  // The same number of images on both sides are the same images in the same order.
  if (distinct.length !== sources.length) return readable.map(({ image }) => image);
  return readable.flatMap(({ index, image }) => {
    if (sources[index].file) return [image];
    sources[index].file = image.file;
    return [];
  });
}

/** Give the images without bytes the clipboard's files. Returns the files with no clear place. */
function assignFiles(sources: ImageSource[], files: File[]): File[] {
  let open = sources.filter(({ file }) => !file);
  let left = files;
  for (const file of files) {
    // A shared name such as image.png does not say which image a file is.
    const named = open.filter((image) => imageName(image) === file.name);
    if (named.length !== 1 || left.filter(({ name }) => name === file.name).length !== 1) continue;
    named[0].file = file;
    open = open.filter((image) => image !== named[0]);
    left = left.filter((item) => item !== file);
  }
  if (left.length !== open.length) return left;
  open.forEach((image, index) => {
    image.file = left[index];
  });
  return [];
}

/** The image's own name as plain words: no Markdown, reference, command or mention syntax. */
function imageName({ name, url }: ImageSource): string {
  const address = /^<?data:/i.test(url) || hasPrivateScheme(url) ? "" : url;
  const last =
    address
      .replace(/[?#].*$/s, "")
      .replace(/>$/, "")
      .split(/[\\/]/)
      .pop() ?? "";
  const clean = (value: string) =>
    truncateGraphemes(
      value
        .slice(0, 1_000)
        .replace(/[[\](){}<>\\/$@`*~|]|\p{Cc}/gu, " ")
        .replace(/\s+/g, " ")
        .trim(),
      48,
    );
  return clean(name) || clean(last) || "image";
}

/** Schemes such as `t3-context:` mean something only inside the app that wrote them. */
function hasPrivateScheme(url: string): boolean {
  // One letter is a Windows drive, not a scheme.
  const scheme = /^<?([a-z][a-z0-9+.-]+):/i.exec(url)?.[1].toLowerCase();
  return !!scheme && !["http", "https", "file"].includes(scheme);
}

/** A missing Markdown image keeps its address as a plain link, so the pasted text loses nothing. */
function keptAddress(url: string, fromMarkdown: boolean): string {
  return fromMarkdown && url && !hasPrivateScheme(url) ? `(${url})` : "";
}

function withMarkers(
  plain: string,
  places: ImagePlace[],
  label: (image: ImageSource) => string,
): string {
  let out = "";
  let at = 0;
  for (const { start, end, image } of places) {
    out += plain.slice(at, start);
    // A replaced reference already has its spacing. An added marker must not join a word.
    if (start === end) {
      if (out && !/\s$/.test(out)) out += start === plain.length && plain.trim() ? "\n" : " ";
      out += label(image);
      if (/^[^\s,.;:!?)]/.test(plain.slice(end, end + 1))) out += " ";
    } else out += label(image);
    at = end;
  }
  return out + plain.slice(at);
}
