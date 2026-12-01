import { captureDraft } from "../../../shared/lib/draftRestore";
import { MAX_EMBED_BYTES } from "./attachments";
import { PASTED_TEXT_FILENAME } from "./attachmentPresentation";
import { attachmentDraftTokens, insertAtSelection, type TextSelection } from "./attachmentTokens";
import type { Attachment } from "./session";

export const MIN_PASTED_TEXT_LENGTH = 8_000;

/** A stand-alone card needs no inline reference. Prose keeps the paste position. */
export function insertPastedTextReference(value: string, range: TextSelection, token: string) {
  const remaining = value.slice(0, range.start) + value.slice(range.end);
  return remaining.trim()
    ? insertAtSelection(value, range, token)
    : { text: remaining, caret: range.start };
}

/** Capture the insertion point without writing clipboard text into the draft. */
export function capturePastedTextAttachment(target: EventTarget | null, text: string) {
  if (text.length < MIN_PASTED_TEXT_LENGTH || text.length > MAX_EMBED_BYTES || !text.trim()) return;
  const captured = captureDraft(target);
  if (!captured) return;
  const file = new File([text], PASTED_TEXT_FILENAME, { type: "text/plain" });
  if (file.size > MAX_EMBED_BYTES) return;
  return {
    file,
    text,
    field: captured.field,
    range(value: string) {
      if (value === captured.value) return { start: captured.start, end: captured.end };
      // Another edit can change the captured selection while the file is being saved.
      const caret = value === captured.field.value ? captured.field.selectionEnd : null;
      return { start: caret ?? value.length, end: caret ?? value.length };
    },
  };
}

export type PastedTextAttachment = NonNullable<ReturnType<typeof capturePastedTextAttachment>>;

/**
 * Puts the file's reference at the paste position. Without the file it puts the text itself
 * there, because it would otherwise be only on the clipboard.
 */
export function placePastedText(
  paste: PastedTextAttachment,
  value: string,
  file: Attachment | undefined,
  attachments: Attachment[],
): { text: string; caret: number } {
  const range = paste.range(value);
  const index = file ? attachments.findIndex(({ id }) => id === file.id) : -1;
  if (index >= 0)
    return insertPastedTextReference(value, range, attachmentDraftTokens(attachments)[index]);
  return {
    text: value.slice(0, range.start) + paste.text + value.slice(range.end),
    caret: range.start + paste.text.length,
  };
}
