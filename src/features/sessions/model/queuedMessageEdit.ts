import { dropAttachmentsAt, editDraftText, type AttachmentDraft } from "./attachmentDraftEdit";
import {
  compactAttachmentDraftTokens,
  deleteTokenAtCaret,
  expandAttachmentDraftTokens,
  insertAtSelection,
  tokensForIncoming,
  type TextSelection,
} from "./attachmentTokens";
import { mergeAttachments } from "./attachments";
import { deleteScopedMentionAtCaret } from "./composerMentionScopes";
import { SUBAGENTS_COMMAND, TASK_COMMAND } from "./delegationCommands";
import { withoutMissingAttachments } from "./queuePersistence";
import { inboxCardOf } from "./sentInboxCard";
import type { Attachment, QueuedMessage } from "./session";
import { CREW_COMMAND, EPIC_COMMAND } from "./workCommands";

/** Bycoda commands the Host can run from a queued message. */
export const QUEUED_COMMANDS = new Set(
  [SUBAGENTS_COMMAND, TASK_COMMAND, EPIC_COMMAND, CREW_COMMAND].map((command) => command.name),
);

/**
 * Editing a queued message happens on a copy of its text and attachments. These
 * are the steps of that copy; the token rules are the composer's own (see
 * attachmentTokens.ts), so a chip, its `[imageN]` token and the numbering stay
 * tied together the same way here.
 */

export { editDraftText };
export type QueuedEditDraft = AttachmentDraft;
export type QueuedPasteLayout = {
  range: TextSelection;
  textWithAttachments: (attachments: Attachment[]) => string | undefined;
  /** Where the caret goes when it is not the end of the range. Read after the text. */
  caret?: () => number;
};

export function queuedEditDraft(message: QueuedMessage): QueuedEditDraft {
  return {
    text: expandAttachmentDraftTokens(message.text, message.attachments),
    attachments: message.attachments,
  };
}

/** A chip was removed. */
export function removeDraftAttachment(draft: QueuedEditDraft, id: string): QueuedEditDraft {
  const index = draft.attachments.findIndex((file) => file.id === id);
  return index < 0 ? draft : dropAttachmentsAt(draft.text, draft.attachments, [index]);
}

/** Backspace / Delete against a token takes the whole token. Null otherwise. */
export function deleteDraftTokenAtCaret(
  draft: QueuedEditDraft,
  caret: number,
  direction: "back" | "forward",
): { draft: QueuedEditDraft; caret: number; mentionEnd?: number } | null {
  const mentionEdit = deleteScopedMentionAtCaret(draft.text, caret, direction);
  if (mentionEdit) {
    return {
      ...editDraftText(draft, mentionEdit.text, mentionEdit.caret),
      mentionEnd: mentionEdit.end,
    };
  }
  const edit = deleteTokenAtCaret(draft.text, caret, direction, draft.attachments);
  if (!edit) return null;
  return editDraftText(draft, edit.text, edit.caret);
}

/** New attachments join the end; their tokens go in at the caret. */
export function addDraftAttachments(
  draft: QueuedEditDraft,
  incoming: Attachment[],
  selection: TextSelection | null,
  pasteLayout?: QueuedPasteLayout,
): { draft: QueuedEditDraft; caret: number } {
  if (pasteLayout) {
    const attachments = mergeAttachments(draft.attachments, incoming);
    const text = pasteLayout.textWithAttachments(attachments);
    if (text !== undefined) {
      const { start, end } = pasteLayout.range;
      return {
        draft: { text: draft.text.slice(0, start) + text + draft.text.slice(end), attachments },
        caret: pasteLayout.caret?.() ?? start + text.length,
      };
    }
  }
  // Remove overwritten tokens before merging, so they also free capacity and
  // the incoming tokens use the surviving attachments' numbering.
  const start = Math.min(selection?.start ?? draft.text.length, draft.text.length);
  const end = Math.min(selection?.end ?? draft.text.length, draft.text.length);
  const replacement = editDraftText(
    draft,
    draft.text.slice(0, start) + draft.text.slice(end),
    start,
  );
  const base = replacement.draft;
  const merged = mergeAttachments(base.attachments, incoming);
  // Skipped duplicates are not in `merged`, so they get no token either.
  const tokens = tokensForIncoming(base.attachments, merged.slice(base.attachments.length));
  if (!tokens) {
    return {
      draft,
      caret: selection?.end ?? draft.text.length,
    };
  }
  const inserted = insertAtSelection(
    base.text,
    { start: replacement.caret, end: replacement.caret },
    tokens,
    true,
  );
  return {
    draft: { text: inserted.text, attachments: merged },
    caret: inserted.caret,
  };
}

/**
 * The queue row as it is after Save. Cards, intent and id are left as they
 * were; attachments that are gone are dropped with their tokens, as before.
 */
export function applyQueuedEdit(message: QueuedMessage, draft: QueuedEditDraft): QueuedMessage {
  const text = hasQueuedEditChanges(message, draft)
    ? compactAttachmentDraftTokens(draft.text, draft.attachments)
    : message.text;
  return withoutMissingAttachments({ ...message, attachments: draft.attachments }, text);
}

/** Nothing would be left to send after attachment cleanup, including retained cards. */
export function isQueuedEditEmpty(message: QueuedMessage, draft: QueuedEditDraft): boolean {
  const next = applyQueuedEdit(message, draft);
  return (
    !next.text.trim() &&
    next.attachments.length === 0 &&
    !next.noteCard &&
    !next.handoffCard &&
    !inboxCardOf(next)
  );
}

/** True when saving would change the row. */
export function hasQueuedEditChanges(message: QueuedMessage, draft: QueuedEditDraft): boolean {
  return (
    draft.text !== expandAttachmentDraftTokens(message.text, message.attachments) ||
    draft.attachments.length !== message.attachments.length ||
    draft.attachments.some((file, i) => file.id !== message.attachments[i]?.id)
  );
}
