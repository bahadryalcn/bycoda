import type { Note } from "../notes";
import type { NoteInputOwner } from "../notesInputOwners";

export type NoteDraft = {
  title: string;
  body: string;
  tags?: string[];
  base: Note;
  owner?: NoteInputOwner;
  mounts?: number;
  error?: string | null;
  skipSave?: boolean;
  conflict?: boolean;
  unadmittedInputs?: string[];
};

// Saves of one note run in order and outlive the editor that started them, so a
// reload never reads the list before a pending edit has been written.
export const pendingSaves = new Map<string, Promise<void>>();
/** The session dock's per-session note drafts, keyed `sessionId:noteId`. */
export const editorDrafts = new Map<string, NoteDraft>();

/** True while the session dock holds a draft, a mounted editor or a save in flight for the note. */
export function sessionDockHoldsNote(id: string): boolean {
  if (pendingSaves.has(id)) return true;
  for (const draft of editorDrafts.values()) if (draft.base.id === id) return true;
  return false;
}
