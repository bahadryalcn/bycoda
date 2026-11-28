import { draftHold, drafts, enqueueNoteSave, noteSaveQueues } from "../noteDrafts";
import {
  NOTES_CHANGED_EVENT,
  deleteNote,
  getNote,
  type Note,
  type NoteMetadata,
  type NoteSummary,
} from "../notes";
import { sessionDockHoldsNote } from "./sessionNoteStore";

/** Notes created by the library view in this app session: the only ones leaving may remove. */
const createdInLibrary = new Set<string>();

/** Records a note the library's own "New note" just created. */
export function markCreatedInLibrary(id: string) {
  createdInLibrary.add(id);
}

/** Everything except the text: no title or the default one, no tags, no session link. */
function hasNoNameOrLabel(note: NoteMetadata): boolean {
  const title = note.title.trim();
  return (!title || title === "Untitled") && note.tags.length === 0 && !note.sourceSessionId;
}

/** A note nobody wrote in. Images live in the body, so an empty body means no images either. */
export function isBlankNote(note: Note): boolean {
  return hasNoNameOrLabel(note) && !note.body.trim();
}

/** What the list row already proves: a non-empty preview is content, an empty one still needs the body. */
function mayBeBlank(summary: NoteSummary): boolean {
  return hasNoNameOrLabel(summary) && !summary.preview.trim();
}

function hasEdits(id: string): boolean {
  const draft = drafts.get(id);
  return Boolean(draft && Object.keys(draft.edits.current).length);
}

/**
 * Any editor, draft, in-flight image or save (library or session dock) that still owns the note. Inside
 * the note's own queue entry its running operation is ours, so only held input counts there.
 */
function holdsInput(id: string, insideQueue = false): boolean {
  if (sessionDockHoldsNote(id)) return true;
  if (!insideQueue && noteSaveQueues.has(id)) return true;
  const draft = drafts.get(id);
  if (!draft) return false;
  const hold = draftHold(id, draft, insideQueue);
  return (insideQueue ? hold === "held" : hold !== null) || Boolean(draft.unadmittedInputs?.length);
}

/**
 * Removes a note the user created in the library and left without writing anything. A draft, a save in
 * flight, an image being inserted, a session-dock draft or any content keeps it; saves already queued are
 * awaited first so a note that was just emptied by an autosave is judged by what was stored. The final
 * check and the delete run inside the note's save queue, and `stillLeft` must still hold there (the note
 * may have been selected again). Resolves to whether the note was deleted; failures leave it in place.
 */
export async function discardBlankNote(
  id: string,
  summary: NoteSummary | undefined,
  stillLeft: () => boolean,
): Promise<boolean> {
  if (!createdInLibrary.has(id)) return false;
  // Let the leaving editor's own cleanup queue its final save before judging.
  await Promise.resolve();
  if (!summary || (!hasEdits(id) && !mayBeBlank(summary))) return false;
  await noteSaveQueues.get(id)?.pending.catch(() => {});
  if (!stillLeft() || holdsInput(id)) return false;
  try {
    let deleted = false;
    await enqueueNoteSave(id, async (latest, work) => {
      if (!stillLeft() || holdsInput(id, true)) return;
      const note = await getNote(id, work);
      if (!note || !isBlankNote(note) || !stillLeft() || holdsInput(id, true)) return;
      await deleteNote(id, (latest ?? note).updatedAt, work);
      deleted = true;
    });
    if (deleted) {
      createdInLibrary.delete(id);
      window.dispatchEvent(new Event(NOTES_CHANGED_EVENT));
    }
    return deleted;
  } catch {
    // A failed read or delete leaves the note for the user to remove.
    return false;
  }
}
