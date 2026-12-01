import { attachmentsDroppedByEdit, removeAttachmentFromText } from "./attachmentTokens";
import type { Attachment } from "./session";

/**
 * Edits of a draft whose attachments are tied to tokens in its text. The platform clipboard
 * loads this through `pasteLimit`, so it must not load mentions, the Inbox or connections.
 */
export type AttachmentDraft = { text: string; attachments: Attachment[] };

/** Take the attachments at `indices` out; their tokens go and the rest renumber. */
export function dropAttachmentsAt(
  text: string,
  files: Attachment[],
  indices: number[],
): AttachmentDraft {
  let next = text;
  let left = files;
  // Highest first, so an earlier removal never shifts an index still to come.
  for (const index of [...indices].sort((a, b) => b - a)) {
    next = removeAttachmentFromText(next, left, index);
    left = left.filter((_, i) => i !== index);
  }
  return { text: next, attachments: left };
}

/**
 * The user typed: `text` replaces the draft text. An attachment whose token the
 * edit took out goes with it, and the caret follows the renumbering.
 */
export function editDraftText(
  draft: AttachmentDraft,
  text: string,
  caret: number,
): { draft: AttachmentDraft; caret: number } {
  const dropped = attachmentsDroppedByEdit(draft.text, text, draft.attachments);
  if (dropped.length === 0) {
    return { draft: { text, attachments: draft.attachments }, caret };
  }
  const result = dropAttachmentsAt(text, draft.attachments, dropped);
  return {
    draft: result,
    caret: dropAttachmentsAt(text.slice(0, caret), draft.attachments, dropped).text.length,
  };
}
