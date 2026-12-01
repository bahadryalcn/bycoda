import { t } from "../../../shared/i18n/core";
import type { CapturedDraft } from "../../../shared/lib/draftRestore";
import { MAX_EMBED_BYTES } from "./attachments";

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

/**
 * Says why a paste is stopped and what to do instead, or returns null. Call it before anything
 * in the paste is used, and stop the browser's own paste too. Nothing has changed then, and the
 * text is still on the clipboard.
 *
 * It stops only text that cannot become a file and would make the draft too long. Text that was
 * already accepted goes back into the draft whatever its length, because it may be nowhere else.
 */
export function pasteLimitNotice(
  clipboard: Pick<DataTransfer, "getData">,
  draft: Pick<CapturedDraft, "value" | "start" | "end">,
  files: PastedTextFiles,
): string | null {
  const text = clipboard.getData("text/plain");
  const length = draft.value.length - (draft.end - draft.start) + text.length;
  if (!text || length <= MAX_PASTED_DRAFT_CHARS) return null;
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
