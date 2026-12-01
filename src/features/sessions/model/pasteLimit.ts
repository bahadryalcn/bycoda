import { t } from "../../../shared/i18n/core";
import { captureDraft, type CapturedDraft } from "../../../shared/lib/draftRestore";
import { editDraftText } from "./attachmentDraftEdit";
import { MAX_ATTACHMENTS, MAX_EMBED_BYTES } from "./attachments";
import { mayHavePastedImages, pastedTextLength } from "./pastedImages";
import type { Attachment } from "./session";

/** A text field needs about 0.3 s for this much text, and the time grows quickly above it. */
export const MAX_PASTED_DRAFT_CHARS = 1_000_000;

/**
 * Whether long pasted text can become a file here. `never`: this field takes files, but pasted
 * text always stays text.
 */
export type PastedTextFiles = "allowed" | "never" | "unsupported" | "full";

export function pastedTextFiles(supported: boolean, full: boolean): PastedTextFiles {
  if (!supported) return "unsupported";
  return full ? "full" : "allowed";
}

type PasteSource = Parameters<typeof pastedTextLength>[0];
type DraftText = Pick<CapturedDraft, "value" | "start" | "end">;

/**
 * For a draft where replaced file tokens take their files along. Only text with images replaces
 * the selection before its file is read, so only then do the selected files free their places.
 */
export function pastedTextFilesInDraft(
  clipboard: PasteSource,
  draft: DraftText,
  supported: boolean,
  attachments: Attachment[],
): PastedTextFiles {
  const files = pastedTextFiles(supported, attachments.length >= MAX_ATTACHMENTS);
  if (files !== "full" || draft.start === draft.end) return files;
  const { value, start, end } = draft;
  const left = editDraftText(
    { text: value, attachments },
    value.slice(0, start) + value.slice(end),
    start,
  ).draft.attachments;
  return left.length < MAX_ATTACHMENTS && mayHavePastedImages(clipboard, draft)
    ? "allowed"
    : "full";
}

/**
 * Says why a paste is stopped and what to do instead, or returns null. Call it before anything
 * in the paste is used, and stop the browser's own paste too. Nothing has changed then, and the
 * text is still on the clipboard.
 *
 * It stops only text that cannot become a file and would make the draft too long. Text that was
 * already accepted goes back into the draft whatever its length, because it may be nowhere else.
 *
 * `direct` is the text of a paste that goes in as it is: a copied message or text with comments.
 */
export function pasteLimitNotice(
  clipboard: PasteSource,
  draft: DraftText,
  files: PastedTextFiles,
  direct?: string,
): string | null {
  const text = direct ?? clipboard.getData("text/plain");
  const kept = draft.value.length - (draft.end - draft.start);
  const fits = (length: number) => kept + length <= MAX_PASTED_DRAFT_CHARS;
  // Image data leaves the text, so it does not count.
  if (!text || fits(text.length)) return null;
  if (direct === undefined && fits(pastedTextLength(clipboard, draft))) return null;
  return tooLongNotice(text, direct !== undefined && files !== "unsupported" ? "never" : files);
}

/** The same limit for dropped text. The browser puts it in, so it can't become a file. */
export function dropLimitNotice(
  drop: { ctrlKey: boolean; altKey: boolean; dataTransfer: DataTransfer | null },
  field: EventTarget | null,
  supported: boolean,
): string | null {
  const { dataTransfer } = drop;
  const draft = captureDraft(field);
  if (!dataTransfer || !draft || Array.from(dataTransfer.types).includes("Files")) return null;
  const text = dataTransfer.getData("text/plain");
  // Text moved within the field makes it no longer.
  const moved = text === draft.value.slice(draft.start, draft.end) && !drop.ctrlKey && !drop.altKey;
  if (!text || moved || draft.value.length + text.length <= MAX_PASTED_DRAFT_CHARS) return null;
  return tooLongNotice(text, supported ? "never" : "unsupported");
}

function tooLongNotice(text: string, files: PastedTextFiles): string | null {
  if (files === "unsupported")
    return t(
      "This text is too long to paste, and files can't be attached here. Paste a shorter part instead.",
    );
  if (isOverFileLimit(text))
    return t(
      "This text is too long to paste, and over the {p0} MB limit for pasted text files. Save it as a file and attach that, or paste a shorter part.",
      { p0: Math.round(MAX_EMBED_BYTES / 1024 / 1024) },
    );
  if (files === "full")
    return t(
      "This text is too long to paste, and no more files can be attached. Remove a file and paste it again, or paste a shorter part.",
    );
  // Text that is only spaces and line breaks never becomes a file either.
  if (files === "never" || !/\S/.test(text))
    return t(
      "This text is too long to paste. Save it as a file and attach that, or paste a shorter part.",
    );
  return null;
}

function isOverFileLimit(text: string): boolean {
  // A character takes one to three bytes in UTF-8, so most texts need no count.
  if (text.length > MAX_EMBED_BYTES) return true;
  return text.length * 3 > MAX_EMBED_BYTES && new Blob([text]).size > MAX_EMBED_BYTES;
}
