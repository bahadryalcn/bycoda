import { t } from "../../../shared/i18n/core";
import { errorText } from "../../../shared/lib/errors";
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
import { runInSlices, runNow, scanMarkdown } from "./markdownScan";
import {
  readPastedHtml,
  splitHtml,
  type HtmlImage,
  type PastedHtml,
  type SplitHtml,
} from "./pastedHtml";
import { decodeImage, type ImageSource, imageName, keptAddress } from "./pastedImageSource";
import { MIN_PASTED_TEXT_LENGTH } from "./pastedTextAttachment";
import type { Attachment } from "./session";

/**
 * Pasting text that has images in it.
 *
 * The clipboard is untrusted. An image is added only when its bytes are in the clipboard (a
 * file, a bitmap or a base64 data URL). An address is never opened, whatever its scheme. The
 * text goes into the draft at once with a marker at each image's place. An image that is
 * attached replaces its marker with its token, so a read that fails, stops or outlives the view
 * leaves text that already says which image is missing.
 *
 * A paste must not block the window, whatever it holds. A normal paste is read at once, in time
 * that grows with its size. A larger one is read in short slices: see `LongText`.
 */

/** The Host refuses a message above 256,000 characters, so longer text becomes a file. */
const MAX_DRAFT_CHARS = 250_000;
/** More image data than this is decoded in slices. */
const MAX_DATA_CHARS_AT_ONCE = 4_000_000;
/** About what one marker adds to the text. */
const MARKER_CHARS = 30;
const MAX_NAMES_CHARS = 20_000;
const MAX_LISTED_NAMES = 1_000;
/** With more images, those without bytes count as missing without a search for their markers. */
const MAX_SEARCHED_IMAGES = 10_000;
const PLACES_PER_SLICE = 2_000;
const CHARS_PER_SLICE = 65_536;
/** How much text next to an image finds its place when the HTML and plain text differ. */
const ANCHOR_CHARS = [32, 16, 8];
/** Limits the search when many images have no place. The rest go to the next place found. */
const MAX_SEARCHED_CHARS = 4_000_000;

/** A place in the plain text that `image` takes. `start` equals `end` when nothing is replaced. */
type ImagePlace = { start: number; end: number; image: ImageSource };
type Draft = { value: string; start: number; end: number };

export type PastedImage = { name: string; marker: string; file?: File };
type ReadText = {
  /** With a marker for every image. */
  text: string;
  /**
   * For a file, which cannot change after its images are read. An image that has bytes is named
   * without saying whether it was attached: the draft's markers and the notice say that.
   */
  content: string;
  images: PastedImage[];
};
/**
 * Text that is too long for a message, or a paste that is too large to read at once. Nothing
 * else in the paste is known until `read` is done.
 */
type LongText = {
  /** What the draft holds until then: the marker of the text's file, or the text itself. */
  marker: string;
  /** Where the marker was put. The owner can type before it. */
  start: number;
  /** The marker was not in the draft before, so it is still the paste if it moved. */
  unique: boolean;
  original: string;
  /** The text becomes a file. If that fails, it stays in the draft or goes back into it. */
  asFile: boolean;
  read: () => Promise<ReadText>;
  result?: ReadText;
  /** Where the text is, once it has replaced `marker`. */
  placed?: "file" | "draft";
};
/** One paste. Attaching and placing it update its own state. */
export type PastedImageText = {
  text: string;
  images: PastedImage[];
  longText?: LongText;
  /** Why something could not be attached. */
  reasons?: Set<string>;
};

type ClipboardSource = Pick<DataTransfer, "getData"> & Parameters<typeof filesFromClipboard>[0];

/**
 * The pasted text with a marker for each of its images, or null when the paste is not text with
 * images. `draft` is the field the paste lands in: an image link that lands in its code is text.
 * With `longTextAsFile`, text too long for a message goes into a file. Leave it off where files
 * cannot be attached, so the text itself stays.
 */
export function pastedImageText(
  clipboard: ClipboardSource,
  draft: Draft,
  longTextAsFile: boolean,
): PastedImageText | null {
  const raw = clipboard.getData("text/plain");
  if (isFileAddresses(raw)) return null;
  // A `!command` line runs exactly as it was pasted. `![` starts an image, not a command.
  if (/^!(?!\[)/.test(draft.value.slice(0, draft.start) + raw.slice(0, 2))) return null;
  const files = filesFromClipboard(clipboard);
  if (files.some((file) => !file.type.startsWith("image/"))) return null;
  // With no text, or only the names or address of the copied files, this is a file paste.
  const hasText = /\S/.test(raw);
  if (files.length && (!hasText || namesOnly(raw, files))) return null;

  const html = clipboard.getData("text/html") ?? "";
  const links = countOf(raw, "![", MAX_DRAFT_CHARS);
  const rich = splitHtml(html);
  if (!links && !rich.html && !files.length) return null;
  const markers = links * MARKER_CHARS;
  const asFile = longTextAsFile && raw.length + markers > MAX_DRAFT_CHARS;
  // A file's text is not in the draft, so its line ends can be changed in slices as well.
  const plain = asFile ? raw : runNow(unixLines(raw));
  const atOnce =
    !asFile &&
    !rich.large &&
    (!hasText ||
      (draft.value.length + plain.length + markers <= MAX_DRAFT_CHARS &&
        html.length - rich.html.length <= MAX_DATA_CHARS_AT_ONCE));

  if (atOnce) {
    const result = runNow(readText(plain, rich, files, draft));
    if (!result) return null;
    if (!longTextAsFile || result.text.length <= MAX_DRAFT_CHARS)
      return { text: result.text, images: result.images };
    return longPaste(plain, draft, true, () => Promise.resolve(result));
  }
  // An image copied on its own can be only on the native clipboard, which is read separately.
  if (!hasText) return null;
  const paste = longPaste(plain, draft, asFile, async () => {
    const text = asFile ? await runInSlices(unixLines(plain)) : plain;
    const result = await runInSlices(readText(text, rich, files, draft));
    if (result) {
      if (longTextAsFile && result.text.length > MAX_DRAFT_CHARS) paste.longText!.asFile = true;
      return result;
    }
    // There are no images after all, so this follows the rule for long text.
    if (longTextAsFile && text.length >= MIN_PASTED_TEXT_LENGTH) paste.longText!.asFile = true;
    return { text, content: text, images: [] };
  });
  return paste;
}

function longPaste(
  plain: string,
  draft: Draft,
  asFile: boolean,
  read: () => Promise<ReadText>,
): PastedImageText {
  if (!asFile) {
    // The text itself is its own marker, so it is in the draft from the start.
    return {
      text: plain,
      images: [],
      longText: {
        marker: plain,
        start: draft.start,
        unique: !draft.value.includes(plain),
        original: plain,
        asFile,
        read,
      },
    };
  }
  const taken = runNow(markersIn(draft.value));
  const { marker } = runNow(uniqueMarkers(taken)("Text", PASTED_TEXT_FILENAME));
  const space = /\S$/.test(draft.value.slice(Math.max(0, draft.start - 1), draft.start));
  return {
    text: (space ? " " : "") + marker + spaceAfter(draft.value, draft.end),
    images: [],
    longText: {
      marker,
      start: draft.start + (space ? 1 : 0),
      unique: true,
      original: plain,
      asFile,
      read,
    },
  };
}

/** Null when the paste has no images. */
function* readText(
  plain: string,
  html: SplitHtml,
  files: File[],
  draft: Draft,
): Generator<void, ReadText | null> {
  const rich = yield* readPastedHtml(html);
  const places = yield* markdownImages(plain, draft);
  const linked = (yield* distinctBy(places, ({ image }) => image)).map(({ image }) => image);
  const fromMarkdown = linked.length > 0;
  const decode = decodeImage(MAX_ATTACHMENTS, MAX_EMBED_BYTES);
  const atEnd = (image: ImageSource) =>
    places.push({ start: plain.length, end: plain.length, image });

  if (fromMarkdown) {
    for (let index = 0; index < linked.length; index++) {
      linked[index].file = yield* decode(linked[index]);
      if (index % PLACES_PER_SLICE === 0) yield;
    }
    for (const image of yield* otherHtmlImages(linked, rich.images, decode)) atEnd(image);
  } else {
    const byUrl = new Map<string, ImageSource>();
    const at = yield* htmlPositions(plain, rich);
    for (let index = 0; index < rich.images.length; index++) {
      const { name, url } = rich.images[index];
      let image = byUrl.get(url);
      if (!image) {
        image = { name, url };
        image.file = yield* decode(image);
        if (url) byUrl.set(url, image);
      }
      places.push({ start: at[index], end: at[index], image });
      if (index % PLACES_PER_SLICE === 0) yield;
    }
  }
  const sources = (yield* distinctBy(places, ({ image }) => image)).map(({ image }) => image);
  for (const file of yield* assignFiles(sources, files)) {
    const image = { name: file.name, url: "", file };
    sources.push(image);
    atEnd(image);
  }
  // An image copied on its own can be only on the native clipboard, which is read separately.
  if (!sources.length || (!/\S/.test(plain) && !sources.some(({ file }) => file))) return null;

  // Each marker is unique in the draft, so a finished read replaces only its own.
  const taken = yield* markersIn(draft.value);
  const unique = uniqueMarkers(yield* markersIn(plain, taken));
  const images: PastedImage[] = [];
  const marked = new Map<ImageSource, PastedImage>();
  for (const source of sources) {
    const { name, marker } = yield* unique("Image", imageName(source));
    const image: PastedImage = {
      name,
      // Only the Markdown's own images, which come first, had their address in the text.
      marker:
        marker + (source.file || images.length >= linked.length ? "" : keptAddress(source.url)),
      ...(source.file ? { file: source.file } : {}),
    };
    images.push(image);
    marked.set(source, image);
    if (images.length % PLACES_PER_SLICE === 0) yield;
  }
  const text = yield* withMarkers(plain, places, (source) => marked.get(source)!.marker);
  const content = yield* withMarkers(plain, places, (source) =>
    source.file
      ? `[Image: ${imageName({ name: source.file.name, url: "" })}]`
      : marked.get(source)!.marker,
  );
  return { text, content, images };
}

/** Names the images that have no bytes to attach. Null when every image has them. */
export function missingImagesNotice(names: readonly string[]): string | null {
  if (!names.length) return null;
  const listed = names.slice(0, MAX_LISTED_NAMES).join(", ");
  const more = names.length - MAX_LISTED_NAMES;
  return t("These images were not attached: {p0}. Their places are marked in the text.", {
    p0: more > 0 ? t("{p0} and {p1} more", { p0: listed, p1: more }) : listed,
  });
}

/** False when the text in the draft is complete and nothing has to be attached. */
export function pasteNeedsRead({ images, longText }: PastedImageText): boolean {
  return !!longText || images.some(({ file }) => file);
}

/** Finds the images of a paste that was too large to read at once. Never fails. */
export async function readLongPaste(paste: PastedImageText): Promise<void> {
  const { longText } = paste;
  if (!longText || longText.result) return;
  try {
    longText.result = await longText.read();
    paste.images = longText.result.images;
  } catch (error) {
    (paste.reasons ??= new Set()).add(errorText(error));
  }
}

export type AttachedPastedImages = {
  files: Attachment[];
  /** False once the owner deleted the marker this file would replace. */
  wanted: (file: Attachment, text: string) => boolean;
  /**
   * Put the tokens of the attached files at their markers and keep the caret in place. Call it
   * even when nothing was attached: long text that has no file goes back into the draft.
   */
  place: (
    text: string,
    caret: number,
    attachments: Attachment[],
  ) => { text: string; caret: number };
};

/**
 * Attach the long text first, then the images in the order of the text, with the normal type,
 * size and count checks. `currentText` is the live draft: an image or text whose marker the
 * owner deleted is not attached. Without `capacity` nothing is attached. Never fails: what is
 * missing and why is in the notice of `settlePastedImages`.
 */
export async function attachPastedImages(
  paste: PastedImageText,
  currentText: () => string,
  capacity: AttachmentReadCapacity | null,
): Promise<AttachedPastedImages> {
  const reasons = (paste.reasons ??= new Set());
  const { longText } = paste;
  await readLongPaste(paste);
  // While the long text is not placed, its marker stands for its images as well.
  const isWanted = (marker: string, text: string) =>
    text.includes(marker) || (!!longText && !longText.placed && findLongText(text, longText) >= 0);
  const attached: { marker: string; file: Attachment }[] = [];
  let embedded = 0;
  const attach = async (marker: string, source: File) => {
    if (!capacity || !isWanted(marker, currentText())) return;
    try {
      // One at a time: a skipped or failed image must not move the next one to its place.
      const [read] = await attachmentsFromFiles([source], {
        capacity,
        onSkipped: (skipped) => {
          if (skipped.some(({ reason }) => reason === "too-large") && marker !== longText?.marker)
            reasons.add(
              t("An image can be up to {p0} MB.", {
                p0: Math.round(MAX_EMBED_BYTES / 1024 / 1024),
              }),
            );
        },
      });
      if (!read) return;
      let file = read;
      if (file.data && file.path && embedded + file.size > MAX_TOTAL_EMBED_BYTES) {
        const { data: _data, ...rest } = file;
        file = rest;
      }
      if (file.data) embedded += file.size;
      attached.push({ marker, file });
    } catch (error) {
      reasons.add(errorText(error));
    }
  };
  const content = longText?.result?.content ?? longText?.original ?? "";
  // Each character is at least one byte, so longer text can never be attached.
  if (longText?.asFile && content.length <= MAX_EMBED_BYTES)
    await attach(
      longText.marker,
      new File([content], PASTED_TEXT_FILENAME, { type: "text/plain" }),
    );
  for (const { marker, file } of paste.images) if (file) await attach(marker, file);

  const text = currentText();
  const kept = attached.filter(({ marker, file }) => {
    if (isWanted(marker, text)) return true;
    revokeAttachment(file);
    return false;
  });
  return {
    files: kept.map(({ file }) => file),
    wanted: (file, value) => {
      const item = kept.find((entry) => entry.file.id === file.id);
      return !item || isWanted(item.marker, value);
    },
    place(value, caret, attachments) {
      const tokens = attachmentDraftTokens(attachments);
      const tokenByMarker = new Map<string, string>();
      for (const { marker, file } of kept) {
        const index = attachments.findIndex(
          (item) => item.id === file.id || (!!file.path && item.path === file.path),
        );
        if (index >= 0) tokenByMarker.set(marker, tokens[index]);
      }
      let next = placeLongText(paste, { text: value, caret }, tokenByMarker);
      for (const [marker, token] of tokenByMarker)
        if (marker !== longText?.marker) next = replaceMarker(next, marker, token);
      return next;
    },
  };
}

/**
 * Call this when the paste is done, however it ended. Long text that is still only a marker goes
 * back into the draft. The notice names every image that is missing, and says why. Calling it
 * again changes nothing.
 */
export function settlePastedImages(
  paste: PastedImageText,
  value: string,
  caret: number,
): { text: string; caret: number; failed: boolean; notice: string | null } {
  const { longText } = paste;
  const next = placeLongText(paste, { text: value, caret }, new Map());
  const many = paste.images.length > MAX_SEARCHED_IMAGES;
  const marked = many ? null : runNow(markersIn(next.text));
  // The owner changed the text while it was read, so it has no markers.
  const unmarked = !!longText && !longText.placed && longText.marker === longText.original;
  const missing = paste.images.filter(({ marker, file }) => {
    // The markers of images without bytes can be in the file.
    if (unmarked || (!file && (many || longText?.placed === "file"))) return true;
    const label = marker.slice(0, marker.indexOf("]") + 1);
    return marked ? marked.has(label) : next.text.includes(label);
  });
  const unsaved = !!longText?.asFile && longText.placed === "draft";
  const notice = [
    unsaved ? t("The pasted text could not be saved as a file, so it stays in the message.") : null,
    missingImagesNotice(missing.map(({ name }) => name)),
    ...(paste.reasons ?? []),
  ]
    .filter(Boolean)
    .join(" ");
  return {
    ...next,
    failed: unsaved || missing.some(({ file }) => file),
    notice: notice || null,
  };
}

type Edit = { text: string; caret: number };

/** Replace the long text's marker with its file's token, or with the text when it has no file. */
function placeLongText(
  { longText, images }: PastedImageText,
  edit: Edit,
  tokens: ReadonlyMap<string, string>,
): Edit {
  if (!longText || longText.placed) return edit;
  const { marker, result, original } = longText;
  const start = findLongText(edit.text, longText);
  if (start < 0) return edit;
  const token = tokens.get(marker);
  longText.placed = token ? "file" : "draft";
  const replacement = token
    ? [token, ...images.filter(({ file }) => file).map((image) => image.marker)].join("\n")
    : (result?.text ?? original);
  return replaceAt(edit, start, marker.length, replacement);
}

/** Returns -1 when it is gone, or when the same words in the draft may not be the paste. */
function findLongText(text: string, { marker, start, unique }: LongText): number {
  if (text.startsWith(marker, start)) return start;
  return unique ? text.indexOf(marker) : -1;
}

function replaceMarker(edit: Edit, marker: string, token: string): Edit {
  let next = edit;
  for (
    let start = next.text.indexOf(marker);
    start >= 0;
    start = next.text.indexOf(marker, start + token.length)
  )
    next = replaceAt(next, start, marker.length, token);
  return next;
}

function replaceAt({ text, caret }: Edit, start: number, length: number, by: string): Edit {
  const end = start + length;
  return {
    text: text.slice(0, start) + by + text.slice(end),
    caret: caret >= end ? caret + by.length - length : caret > start ? start + by.length : caret,
  };
}

/** Only addresses of local files, one on each line: a file manager copied them. */
function isFileAddresses(plain: string): boolean {
  // Both expressions stop early in a long line, so their time stays small.
  return /^\s{0,1000}file:\//i.test(plain) && !/^(?![ \t]{0,1000}(?:file:\/|$))/im.test(plain);
}

/** A file manager or "Copy image" puts the names or the address of the files in the text. */
function namesOnly(plain: string, files: File[]): boolean {
  if (plain.length > MAX_NAMES_CHARS) return false;
  const lines = plain
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 1 && /^(?:[a-z][a-z0-9+.-]*:\/\/|data:)\S+$/i.test(lines[0])) return true;
  const names = new Set(files.map(({ name }) => name));
  return lines.every((line) => names.has(line.split(/[\\/]/).pop()!));
}

function* unixLines(text: string): Generator<void, string> {
  if (!text.includes("\r")) return text;
  const parts: string[] = [];
  for (let at = 0, end = 0; at < text.length; at = end) {
    end = at + CHARS_PER_SLICE;
    // Never between the two characters of one line end.
    if (text[end - 1] === "\r") end++;
    parts.push(text.slice(at, end).replace(/\r\n?/g, "\n"));
    yield;
  }
  return parts.join("");
}

function countOf(text: string, part: string, max: number): number {
  let count = 0;
  for (let at = text.indexOf(part); at >= 0 && count < max; at = text.indexOf(part, at + 1))
    count++;
  return count;
}

/** Real Markdown images of the pasted part. The whole draft is read, so its code counts. */
function* markdownImages(plain: string, draft: Draft): Generator<void, ImagePlace[]> {
  if (!plain.includes("![")) return [];
  const text = draft.value.slice(0, draft.start) + plain + draft.value.slice(draft.end);
  const { images } = yield* scanMarkdown(text);
  const byUrl = new Map<string, ImageSource>();
  const places: ImagePlace[] = [];
  for (const { start, end, alt, url } of images) {
    if (start < draft.start || end > draft.start + plain.length) continue;
    // The same address twice is one image with two places.
    let image = byUrl.get(url);
    if (!image) byUrl.set(url, (image = { name: alt, url }));
    places.push({ start: start - draft.start, end: end - draft.start, image });
  }
  return places;
}

/** The text without spaces, which differ between HTML and plain text. */
function* packed(text: string): Generator<void, string> {
  const parts: string[] = [];
  for (let at = 0; at < text.length; at += CHARS_PER_SLICE) {
    parts.push(text.slice(at, at + CHARS_PER_SLICE).replace(/\s+/g, ""));
    yield;
  }
  return parts.join("");
}

/** Where each HTML image belongs in the plain text. Their order never changes. */
function* htmlPositions(plain: string, rich: PastedHtml): Generator<void, number[]> {
  if (!rich.images.length) return [];
  if (rich.text === null) return rich.images.map(() => plain.length);
  const offsets = yield* htmlOffsets(yield* packed(plain), rich.text, rich.images);
  // Turn the counts of non-space characters into positions in the text.
  const positions: number[] = [];
  let count = 0;
  let at = 0;
  for (const offset of offsets) {
    while (count < offset && at < plain.length) {
      if (!/\s/.test(plain[at])) count++;
      at++;
      if (at % CHARS_PER_SLICE === 0) yield;
    }
    const gap = /^\s*/.exec(plain.slice(at, at + 64))![0];
    const line = gap.indexOf("\n");
    // Between two paragraphs the image gets its own line.
    const ownLine = at > 0 && line >= 0 && gap.indexOf("\n", line + 1) >= 0;
    positions.push(ownLine ? at + line + 1 : at);
  }
  return positions;
}

/** How many non-space characters of the plain text come before each image. */
function* htmlOffsets(
  compact: string,
  rich: string,
  images: HtmlImage[],
): Generator<void, number[]> {
  if (compact === rich) return images.map(({ offset }) => offset);
  let cursor = 0;
  let searched = 0;
  const search = (anchor: string, from: number) => {
    const found = compact.indexOf(anchor, from);
    searched += (found < 0 ? compact.length : found) - from;
    return found;
  };
  /** A short anchor can be anywhere, so it has to be next or the only one. */
  const find = (anchor: string) => {
    const found = search(anchor, cursor);
    if (found <= cursor || anchor.length >= ANCHOR_CHARS[0]) return found;
    return search(anchor, found + 1) < 0 ? found : -1;
  };
  const offsets: number[] = [];
  let previous = 0;
  for (let index = 0; index < images.length; index++) {
    const { offset } = images[index];
    const next = images[index + 1]?.offset ?? rich.length;
    const before = rich.slice(previous, offset).slice(-ANCHOR_CHARS[0]);
    const after = rich.slice(offset, Math.min(next, offset + ANCHOR_CHARS[0]));
    previous = offset;
    // Nothing between two images: both have the same place.
    let place = before ? -1 : (offsets[index - 1] ?? 0);
    // List numbers or link addresses can differ on either side, so less and less text is tried.
    for (const size of before ? ANCHOR_CHARS : []) {
      if (place >= 0 || searched > MAX_SEARCHED_CHARS) break;
      const left = before.slice(-size);
      const right = after.slice(0, size);
      const found = size === ANCHOR_CHARS[0] || before.length > size ? find(left) : -1;
      if (found >= 0) place = found + left.length;
      else if (right && (size === ANCHOR_CHARS[0] || after.length > size)) place = find(right);
      yield;
    }
    if (place >= 0) cursor = Math.max(cursor, place);
    offsets.push(place);
    if (index % PLACES_PER_SLICE === 0) yield;
  }
  // An image without a place must not move the ones after it, so it takes the next one's.
  for (let index = offsets.length - 1, next = compact.length; index >= 0; index--) {
    if (offsets[index] < 0) offsets[index] = next;
    else next = offsets[index];
  }
  return offsets;
}

/**
 * Give the Markdown images the bytes the HTML has for them. Returns the HTML's other images,
 * with or without bytes, because the Markdown does not show them.
 */
function* otherHtmlImages(
  linked: ImageSource[],
  images: HtmlImage[],
  decode: ReturnType<typeof decodeImage>,
): Generator<void, ImageSource[]> {
  const address = (url: string) => url.replace(/^<|>$/g, "");
  const label = (name: string) => imageName({ name, url: "" }, "");
  const known = new Set(linked.map(({ url }) => address(url)));
  const distinct = yield* distinctBy(images, (image) => image.url || image);
  const linkedNames = yield* groupBy(linked, ({ name }) => label(name));
  const htmlNames = yield* groupBy(distinct, ({ name }) => label(name));
  const others: ImageSource[] = [];
  for (let index = 0; index < distinct.length; index++) {
    if (index % PLACES_PER_SLICE === 0) yield;
    const { name, url } = distinct[index];
    if (known.has(url)) continue;
    const key = label(name);
    const named = linkedNames.get(key) ?? [];
    // Equal counts are not enough: one image can be missing on each side.
    const same =
      distinct.length === linked.length && label(linked[index].name) === key
        ? linked[index]
        : key && named.length === 1 && htmlNames.get(key)!.length === 1
          ? named[0]
          : undefined;
    const file = yield* decode({ name, url });
    if (!same || (same.file && file)) others.push({ name, url, ...(file ? { file } : {}) });
    else if (file) same.file = file;
  }
  return others;
}

/** The first item for each key. */
function* distinctBy<T>(items: readonly T[], keyOf: (item: T) => unknown): Generator<void, T[]> {
  const seen = new Set<unknown>();
  const found: T[] = [];
  for (let index = 0; index < items.length; index++) {
    const key = keyOf(items[index]);
    if (!seen.has(key)) found.push(items[index]);
    seen.add(key);
    if (index % PLACES_PER_SLICE === 0) yield;
  }
  return found;
}

function* groupBy<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
): Generator<void, Map<string, T[]>> {
  const groups = new Map<string, T[]>();
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
    if (index % PLACES_PER_SLICE === 0) yield;
  }
  return groups;
}

/** Give the images without bytes the clipboard's files. Returns the files with no clear place. */
function* assignFiles(sources: ImageSource[], files: File[]): Generator<void, File[]> {
  if (!files.length) return [];
  const open = new Set(sources.filter(({ file }) => !file));
  const names = yield* groupBy([...open], (source) => imageName(source));
  const copies = yield* groupBy(files, ({ name }) => name);
  const left = files.filter((file) => {
    // A shared name such as image.png does not say which image a file is.
    const named = names.get(file.name);
    if (named?.length !== 1 || copies.get(file.name)!.length !== 1) return true;
    named[0].file = file;
    open.delete(named[0]);
    return false;
  });
  if (left.length !== open.size) return left;
  [...open].forEach((image, index) => {
    image.file = left[index];
  });
  return [];
}

/** Every marker in the text, without the address that can follow it. */
function* markersIn(text: string, found = new Set<string>()): Generator<void, Set<string>> {
  const part = " not attached: ";
  const marker = /\[(?:Image|Text) not attached: [^[\]\n]{0,1200}\]/y;
  let count = 0;
  for (let at = text.indexOf(part); at >= 0; at = text.indexOf(part, at + part.length)) {
    marker.lastIndex = Math.max(0, at - (text[at - 1] === "t" ? 5 : 6));
    const match = marker.exec(text);
    if (match) found.add(match[0]);
    if (++count % PLACES_PER_SLICE === 0) yield;
  }
  return found;
}

function uniqueMarkers(taken: Set<string>) {
  const copies = new Map<string, number>();
  return function* (
    kind: "Image" | "Text",
    name: string,
  ): Generator<void, { name: string; marker: string }> {
    let label = name;
    let copy = copies.get(name) ?? 1;
    while (taken.has(`[${kind} not attached: ${label}]`)) {
      label = `${name} (${++copy})`;
      if (copy % PLACES_PER_SLICE === 0) yield;
    }
    copies.set(name, copy);
    const marker = `[${kind} not attached: ${label}]`;
    taken.add(marker);
    return { name: label, marker };
  };
}

/** A marker must not join the word after it. */
function spaceAfter(text: string, at: number): string {
  return /^[^\s,.;:!?)]/.test(text.slice(at, at + 1)) ? " " : "";
}

function* withMarkers(
  plain: string,
  places: ImagePlace[],
  label: (image: ImageSource) => string,
): Generator<void, string> {
  const out: string[] = [];
  const hasText = /\S/.test(plain);
  let last = "";
  const add = (part: string) => {
    if (!part) return;
    out.push(part);
    last = part[part.length - 1];
  };
  let at = 0;
  for (let index = 0; index < places.length; index++) {
    const { start, end, image } = places[index];
    add(plain.slice(at, start));
    // A replaced reference already has its spacing. An added marker must not join a word.
    if (start === end) {
      if (last && !/\s/.test(last)) add(start === plain.length && hasText ? "\n" : " ");
      add(label(image));
      add(spaceAfter(plain, end));
    } else add(label(image));
    at = end;
    if (index % PLACES_PER_SLICE === 0) yield;
  }
  add(plain.slice(at));
  return out.join("");
}
