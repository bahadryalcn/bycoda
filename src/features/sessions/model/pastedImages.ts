import { t } from "../../../shared/i18n/core";
import { errorText } from "../../../shared/lib/errors";
import {
  copiedAttachmentId,
  readCopiedAttachment,
} from "../../../shared/lib/clipboardAttachmentStore";
import type { AttachmentReadCapacity } from "./attachmentReadCapacity";
import { PASTED_TEXT_FILENAME } from "./attachmentPresentation";
import { attachmentDraftTokens, splitNamedAttachmentReferences } from "./attachmentTokens";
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
import { type CompactText, takeOutImageData } from "./pastedImageData";
import { MIN_PASTED_TEXT_LENGTH } from "./pastedTextAttachment";
import {
  findCopy,
  followEdit,
  holdMarkers,
  type MarkerHold,
  markersIn,
  releaseCopy,
  releaseMarkers,
  trackCopy,
  uniqueMarkers,
} from "./pasteMarkers";
import type { Attachment } from "./session";

/**
 * Pasting text that has images in it.
 *
 * The clipboard is untrusted. Attachment bytes come from the clipboard or from a copy saved
 * in this Bycoda profile. An address is never opened. Markers reserve the positions in the
 * draft until the bytes are saved for this conversation. If the read fails, the original
 * copied reference or a missing-image label stays in the draft.
 *
 * A paste must not block the window, whatever it holds. A normal paste is read at once, in time
 * that grows with its size. A larger one is read in short slices: see `LongText`.
 *
 * Only text without images becomes a file. Text with images always stays in the draft.
 */

/** The Host refuses a message above 256,000 characters. Longer text is read in slices. */
const MAX_DRAFT_CHARS = 250_000;
/**
 * More image data than this is read in slices. Only 20 MB of it is ever decoded, and the same
 * image can be in the text and twice in the HTML.
 */
const MAX_DATA_CHARS_AT_ONCE = 90_000_000;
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
type Draft = { value: string; start: number; end: number; field?: { isConnected: boolean } };

export type PastedImage = {
  name: string;
  marker: string;
  file?: File;
  copied?: { id: string; text: string };
};
/** The text has a marker for every image. */
type ReadText = { text: string; images: PastedImage[] };
/**
 * Text that is too long for a message, or a paste that is too large to read at once. Nothing
 * else in the paste is known until `read` is done.
 */
type LongText = {
  /** What the draft holds until then: the marker of the text's file, or the text itself. */
  marker: string;
  original: string;
  field: Draft["field"];
  /**
   * The text becomes a file, unless its read finds images. If that fails, it stays in the draft
   * or goes back into it.
   */
  asFile: boolean;
  read: (currentText: () => string) => Promise<ReadText>;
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
  /** Its markers, which no other paste may use before `releasePastedImages`. */
  hold: MarkerHold;
  released?: boolean;
};

type ClipboardSource = Pick<DataTransfer, "getData"> & Parameters<typeof filesFromClipboard>[0];

/**
 * The pasted text with a marker for each of its images, or null when the paste is not text with
 * images. `draft` is the field the paste lands in: an image link that lands in its code is text.
 * With `longTextAsFile`, long text goes into a file if its read finds no images. Leave it off
 * where files cannot be attached, so the text itself stays.
 *
 * Put the text at the draft's selection at once. If `pasteNeedsRead`, call
 * `releasePastedImages` when the paste is done.
 */
export function pastedImageText(
  clipboard: ClipboardSource,
  draft: Draft,
  longTextAsFile: boolean,
): PastedImageText | null {
  const hold = holdMarkers();
  let paste: PastedImageText | null = null;
  try {
    paste =
      storedAttachmentPaste(clipboard.getData("text/plain"), draft, hold) ??
      readClipboard(clipboard, draft, longTextAsFile, hold);
    if (!paste) return null;
    const { longText } = paste;
    followEdit(draft, paste.text);
    if (longText && longText.marker === longText.original)
      trackCopy(draft, longText.original, longText);
    return paste;
  } finally {
    if (!paste || !pasteNeedsRead(paste)) releaseMarkers(hold);
  }
}

function storedAttachmentPaste(
  plain: string,
  draft: Draft,
  hold: MarkerHold,
): PastedImageText | null {
  if (!plain.includes("; ref=bycoda-")) return null;
  const prefix = draft.value.slice(0, draft.start);
  if (/^!(?!\[)/.test(prefix + plain.slice(0, 2))) return null;
  const full = prefix + plain + draft.value.slice(draft.end);
  const code = /[~\x60\t\r]| {4}/.test(full)
    ? runNow(scanMarkdown(full)).code.map(([start, end]): [number, number] => [
        start - prefix.length,
        end - prefix.length,
      ])
    : [];
  const parts = splitNamedAttachmentReferences(plain, code);
  const unique = runNow(uniqueMarkers(hold, () => draft.value));
  const images = new Map<string, PastedImage>();
  const pieces = parts.map((part) => {
    if ("text" in part) return part.text;
    const id = copiedAttachmentId(part.token);
    if (!id) return part.token;
    const existing = images.get(id);
    if (existing) return existing.marker;
    if (images.size >= MAX_ATTACHMENTS) return part.token;
    const entry = {
      ...runNow(unique("Image", part.name, true)),
      copied: { id, text: part.token },
    };
    images.set(id, entry);
    return entry.marker;
  });
  if (!images.size) return null;
  const markers = new Set([...images.values()].map(({ marker }) => marker));
  const before = draft.value[draft.start - 1];
  const after = draft.value[draft.end];
  const leading = markers.has(pieces[0]) && before && !/\s/.test(before) ? " " : "";
  const trailing =
    markers.has(pieces[pieces.length - 1]) && (!after || !/[\s,.;:!?)]/.test(after)) ? " " : "";
  const text = leading + pieces.join("") + trailing;
  return { text, images: [...images.values()], hold };
}

/**
 * How long the pasted text will be in the draft. Data of Markdown images always leaves the text,
 * whether or not the image can be attached. Data in code or in a link stays, so it counts. So
 * does all data in text that is too large to read at once, because that lands as it is.
 */
export function pastedTextLength(clipboard: ClipboardSource, draft: Draft): number {
  const raw = clipboard.getData("text/plain");
  const paste = raw.includes("data:image/") ? inspectClipboard(clipboard, draft) : null;
  if (!paste?.small || !paste.compact.dataChars) return raw.length;
  const { text, restore } = paste.compact;
  let length = raw.length;
  for (const { start, end } of runNow(markdownImages(paste.compact, draft))) {
    const image = text.slice(start, end);
    length -= restore(image).length - image.length;
  }
  return length;
}

/** Whether the paste may be text with images. Only reading it tells for sure. */
export function mayHavePastedImages(clipboard: ClipboardSource, draft: Draft): boolean {
  return !!inspectClipboard(clipboard, draft);
}

/** What can be known without reading the text. Null when this is not text with images. */
function inspectClipboard(clipboard: ClipboardSource, draft: Draft) {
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
  const compact = takeOutImageData(raw);
  const links = countOf(compact.text, "![", MAX_DRAFT_CHARS);
  const rich = splitHtml(html);
  if (!links && !rich.html && !files.length) return null;
  const length = compact.text.length + links * MARKER_CHARS;
  const small =
    !rich.large &&
    (!hasText ||
      (draft.value.length + length <= MAX_DRAFT_CHARS &&
        compact.dataChars + html.length - rich.html.length <= MAX_DATA_CHARS_AT_ONCE));
  return { raw, compact, rich, files, hasText, small, long: length > MAX_DRAFT_CHARS };
}

function readClipboard(
  clipboard: ClipboardSource,
  draft: Draft,
  longTextAsFile: boolean,
  hold: MarkerHold,
): PastedImageText | null {
  const found = inspectClipboard(clipboard, draft);
  if (!found) return null;
  const { raw, compact, rich, files, hasText } = found;
  const asFile = longTextAsFile && found.long;
  if (found.small && !asFile) {
    const plain = { ...compact, text: runNow(unixLines(compact.text)) };
    const result = runNow(readText(plain, rich, files, draft, hold, () => draft.value));
    return result && { ...result, hold };
  }
  // An image copied on its own can be only on the native clipboard, which is read separately.
  if (!hasText) return null;
  // A file's text is not in the draft, so its line ends can be changed in slices as well.
  const original = asFile ? raw : runNow(unixLines(raw));
  const paste = longPaste(original, draft, asFile, hold, async (currentText) => {
    const plain = { ...compact, text: await runInSlices(unixLines(compact.text)) };
    const result = await runInSlices(readText(plain, rich, files, draft, hold, currentText));
    if (result) {
      paste.longText!.asFile = false;
      return result;
    }
    // There are no images after all, so this follows the rule for long text.
    const text = plain.restore(plain.text);
    if (longTextAsFile && text.length >= MIN_PASTED_TEXT_LENGTH) paste.longText!.asFile = true;
    return { text, images: [] };
  });
  return paste;
}

function longPaste(
  original: string,
  draft: Draft,
  asFile: boolean,
  hold: MarkerHold,
  read: LongText["read"],
): PastedImageText {
  const longText = { original, field: draft.field, asFile, read };
  // Without a file the text itself is its own marker, so it is in the draft from the start.
  if (!asFile)
    return { text: original, images: [], hold, longText: { ...longText, marker: original } };
  const unique = runNow(uniqueMarkers(hold, () => draft.value));
  const { marker } = runNow(unique("Text", PASTED_TEXT_FILENAME, true));
  const space = /\S$/.test(draft.value.slice(Math.max(0, draft.start - 1), draft.start));
  return {
    text: (space ? " " : "") + marker + spaceAfter(draft.value, draft.end),
    images: [],
    hold,
    longText: { ...longText, marker },
  };
}

/** Null when the paste has no images. `currentText` is the live draft. */
function* readText(
  compact: CompactText,
  html: SplitHtml,
  files: File[],
  draft: Draft,
  hold: MarkerHold,
  currentText: () => string,
): Generator<void, ReadText | null> {
  const plain = compact.text;
  const rich = yield* readPastedHtml(html);
  const places = yield* markdownImages(compact, draft);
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

  // Markers that are part of the pasted text are not free either, before or after it lands.
  yield* markersIn(plain, hold);
  const unique = yield* uniqueMarkers(hold, currentText);
  const images: PastedImage[] = [];
  const marked = new Map<ImageSource, PastedImage>();
  for (const source of sources) {
    const { name, marker } = yield* unique("Image", imageName(source), !!source.file);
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
  return { text: compact.restore(text), images };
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
  return !!longText || images.some(({ file, copied }) => file || copied);
}

/**
 * Finds the images of a paste that was too large to read at once. Their markers must be new in
 * the live draft. Never fails.
 */
export async function readLongPaste(
  paste: PastedImageText,
  currentText: () => string,
): Promise<void> {
  const { longText } = paste;
  if (!longText || longText.result) return;
  try {
    longText.result = await longText.read(currentText);
    paste.images = longText.result.images;
  } catch (error) {
    (paste.reasons ??= new Set()).add(errorText(error));
  }
}

/**
 * Call this when the paste is done, after its last `place` or `settlePastedImages`. Call it also
 * after an error, a refused read or a closed view. Another paste can use its markers then, so
 * this one changes nothing more, even if its job runs again.
 */
export function releasePastedImages(paste: PastedImageText) {
  paste.released = true;
  releaseMarkers(paste.hold);
  if (paste.longText) releaseCopy(paste.longText);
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
  await readLongPaste(paste, currentText);
  // While the long text is not placed, its marker stands for its images as well.
  const isWanted = (marker: string, text: string) =>
    !paste.released &&
    ((marker !== longText?.original && text.includes(marker)) ||
      (!!longText && !longText.placed && findLongText(text, longText) >= 0));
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
  // Each character is at least one byte, so longer text can never be attached.
  // Without a result nobody knows whether the text has images, so it stays in the draft.
  const content = longText?.asFile ? longText.result?.text : undefined;
  if (longText && content !== undefined && content.length <= MAX_EMBED_BYTES)
    await attach(
      longText.marker,
      new File([content], PASTED_TEXT_FILENAME, { type: "text/plain" }),
    );
  for (const { marker, file, copied } of paste.images) {
    if (file) await attach(marker, file);
    else if (copied && capacity && isWanted(marker, currentText())) {
      try {
        const stored = await readCopiedAttachment(copied.id);
        if (stored) await attach(marker, stored);
      } catch (error) {
        reasons.add(errorText(error));
      }
    }
  }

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
      if (paste.released) return { text: value, caret };
      const tokens = attachmentDraftTokens(attachments);
      const tokenByMarker = new Map<string, string>();
      for (const { marker, file } of kept) {
        const index = attachments.findIndex(
          (item) => item.id === file.id || (!!file.path && item.path === file.path),
        );
        if (index >= 0) tokenByMarker.set(marker, tokens[index]);
      }
      let next = placeLongText(paste, { text: value, caret }, tokenByMarker);
      const endsWithReference = [...tokenByMarker.keys()].some((marker) =>
        next.text.endsWith(marker),
      );
      for (const [marker, token] of tokenByMarker)
        if (marker !== longText?.marker) next = replaceMarker(next, marker, token);
      return endsWithReference ? replaceAt(next, next.text.length, 0, " ") : next;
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
    if (unmarked || (!file && many)) return true;
    const label = marker.slice(0, marker.indexOf("]") + 1);
    return marked ? marked.has(label) : next.text.includes(label);
  });
  const unsaved = !!longText?.asFile && longText.placed === "draft";
  let restored = next;
  for (const { marker, copied } of missing)
    if (copied) restored = replaceMarker(restored, marker, copied.text);
  const notice = [
    unsaved ? t("The pasted text could not be saved as a file, so it stays in the message.") : null,
    missingImagesNotice(missing.filter(({ copied }) => !copied).map(({ name }) => name)),
    missing.some(({ copied }) => copied) ? t("Could not read attachments.") : null,
    ...(paste.reasons ?? []),
  ]
    .filter(Boolean)
    .join(" ");
  return {
    ...restored,
    failed: unsaved || missing.some(({ file, copied }) => file || copied),
    notice: notice || null,
  };
}

type Edit = { text: string; caret: number };

/** Replace the long text's marker with its file's token, or with the text when it has no file. */
function placeLongText(
  { longText, released }: PastedImageText,
  edit: Edit,
  tokens: ReadonlyMap<string, string>,
): Edit {
  if (!longText || longText.placed || released) return edit;
  const { marker, result, original, field } = longText;
  const start = findLongText(edit.text, longText);
  if (start < 0) return edit;
  const token = tokens.get(marker);
  longText.placed = token ? "file" : "draft";
  const replacement = token ?? result?.text ?? original;
  followEdit({ field, value: edit.text, start, end: start + marker.length }, replacement);
  return replaceAt(edit, start, marker.length, replacement);
}

/** Returns -1 when it is gone, or when the same words in the draft may not be this paste. */
function findLongText(text: string, longText: LongText): number {
  const { marker, original } = longText;
  return marker === original ? findCopy(longText, text) : text.indexOf(marker);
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
function* markdownImages(
  { text: plain, restore }: CompactText,
  draft: Draft,
): Generator<void, ImagePlace[]> {
  if (!plain.includes("![")) return [];
  const text = draft.value.slice(0, draft.start) + plain + draft.value.slice(draft.end);
  const { images } = yield* scanMarkdown(text);
  const byUrl = new Map<string, ImageSource>();
  const places: ImagePlace[] = [];
  for (const { start, end, alt, url } of images) {
    if (start < draft.start || end > draft.start + plain.length) continue;
    // The same address twice is one image with two places.
    let image = byUrl.get(url);
    if (!image) byUrl.set(url, (image = { name: restore(alt), url: restore(url) }));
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
