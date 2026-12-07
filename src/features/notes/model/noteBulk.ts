import { t } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { drafts, enqueueNoteSave } from "../noteDrafts";
import { MAX_NOTE_TAGS, getNote, normalizeNoteTags, upsertNote, type Note } from "../notes";
import { sessionDockHoldsNote } from "./sessionNoteStore";

/** One edit applied to every selected note. */
export type BulkNoteChange = { move: string } | { addTag: string };

export type BulkNoteOutcome = {
  done: string[];
  /** Notes whose open editor holds unsaved edits: left untouched so the draft is never overwritten. */
  skipped: string[];
  failed: { id: string; message: string }[];
};

/** A note whose editor, session dock or recovery state still carries input that is not stored yet. */
export function hasPendingDraft(id: string): boolean {
  if (sessionDockHoldsNote(id)) return true;
  const draft = drafts.get(id);
  return Boolean(
    draft &&
    (draft.error ||
      draft.project.current ||
      draft.unadmittedInputs?.length ||
      Object.keys(draft.edits.current).length),
  );
}

function changed(note: Note, change: BulkNoteChange): Pick<Note, "tags" | "sourceCwd"> | null {
  if ("move" in change) {
    return note.sourceCwd === change.move ? null : { tags: note.tags, sourceCwd: change.move };
  }
  const tag = normalizeNoteTags([change.addTag])[0] ?? "";
  if (tag && note.tags.includes(tag)) return null;
  // A full note's list is a fixed point of the normalizer, so the limit is checked before it.
  if (note.tags.length >= MAX_NOTE_TAGS)
    throw new Error(t("Up to {p0} tags per note", { p0: MAX_NOTE_TAGS }));
  const tags = normalizeNoteTags([...note.tags, change.addTag]);
  if (tags.length === note.tags.length && tags.every((item, index) => item === note.tags[index]))
    return null;
  return { tags, sourceCwd: note.sourceCwd };
}

/**
 * Applies `change` to each note in turn through the per-note save queue, so it orders with the
 * editor's own saves and carries the stored version as its base. A note with unsaved editor input
 * is skipped, not merged; one failure never stops the rest.
 */
export async function applyBulkNoteChange(
  ids: readonly string[],
  change: BulkNoteChange,
): Promise<BulkNoteOutcome> {
  const outcome: BulkNoteOutcome = { done: [], skipped: [], failed: [] };
  for (const id of ids) {
    if (hasPendingDraft(id)) {
      outcome.skipped.push(id);
      continue;
    }
    try {
      await enqueueNoteSave(id, async (latest, work) => {
        // The editor may have started editing while this waited in the queue.
        if (hasPendingDraft(id)) {
          outcome.skipped.push(id);
          return;
        }
        const current = latest ?? (await getNote(id, work));
        if (!current) throw new Error(t("This note could not be found."));
        const next = changed(current, change);
        if (!next) return current;
        return upsertNote(
          {
            id,
            expectedUpdatedAt: current.updatedAt,
            title: current.title,
            body: current.body,
            tags: next.tags,
            ...(next.sourceCwd !== current.sourceCwd && next.sourceCwd
              ? { sourceCwd: next.sourceCwd }
              : {}),
          },
          work,
        );
      });
      if (!outcome.skipped.includes(id)) outcome.done.push(id);
    } catch (error) {
      outcome.failed.push({ id, message: errorText(error) });
    }
  }
  return outcome;
}
