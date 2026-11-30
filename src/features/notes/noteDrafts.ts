import type { Note } from "./notes";
import {
  NoteInputOwner,
  beginNoteWork,
  noteInputWorkError,
  type NoteInputWork,
} from "./notesInputOwners";

export type Edits = Partial<Pick<Note, "title" | "body" | "tags">>;
export type Draft = {
  edits: { current: Edits };
  project: { current: { path: string } | null };
  skipSave: { current: boolean };
  error: string | null;
  /** The user closed the app-wide notice about this error; the next error shows it again. */
  noticeClosed?: boolean;
  saved?: Note;
  base: Note;
  mounts?: number;
  inputOwner?: NoteInputOwner;
  unadmittedInputs?: string[];
  imageApplicationErrors?: { asset: { name: string; markdownPath: string }; message: string }[];
};
export function draftInputOwner(draft: Draft) {
  if (draft.inputOwner?.isRetiring()) draft.inputOwner = undefined;
  return (draft.inputOwner ??= new NoteInputOwner(() => {
    const current = draft.saved ?? draft.base;
    return {
      surface: draft.mounts ? "library" : "retained-draft",
      sourceSurface: "library",
      noteId: current.id,
      base: draft.base,
      lastSaved: draft.saved,
      edits: draft.edits.current,
      canonical: {
        ...current,
        ...draft.edits.current,
        ...(draft.project.current ? { sourceCwd: draft.project.current.path } : {}),
      },
      project: draft.project.current,
      skipSave: draft.skipSave.current,
      error: draft.error,
      unadmittedInputs: draft.unadmittedInputs,
      imageApplicationErrors: draft.imageApplicationErrors,
    };
  }));
}
export function removeNoteDraft(id: string) {
  const draft = drafts.get(id);
  drafts.delete(id);
  draft?.inputOwner?.retire();
}
// Session-lifetime recovery: keep unsaved content outside editor/view mounts.
export const drafts = new Map<string, Draft>();
export const DRAFT_CHANGED_EVENT = "bycoda:note-draft-changed";
let viewMounts = 0;
export function isNotesViewOpen() {
  return viewMounts > 0;
}
export function mountNotesView() {
  viewMounts += 1;
  notifyDrafts();
  return () => {
    viewMounts = Math.max(0, viewMounts - 1);
    notifyDrafts();
  };
}
/**
 * Why a draft cannot be dropped: "held" while it carries input that is not stored yet (edits, errors,
 * a mounted editor, a queued save, unapplied inputs), "working" while only operations such as an image
 * insertion are still running, null when nothing is left. Pruning and blank-note removal share this.
 */
export function draftHold(
  id: string,
  draft: Draft,
  /** True when called from inside the note's own save-queue entry, which must not count itself. */
  insideQueue = false,
): "held" | "working" | null {
  if (
    draft.mounts ||
    draft.error ||
    draft.imageApplicationErrors?.length ||
    draft.project.current ||
    Object.keys(draft.edits.current).length ||
    (!insideQueue && noteSaveQueues.has(id)) ||
    draft.inputOwner?.hasUnappliedPrivateInputs()
  )
    return "held";
  return draft.inputOwner?.hasPendingWork() ? "working" : null;
}
const pendingPrunes = new WeakSet<Draft>();
export function pruneDraft(id: string, draft: Draft) {
  if (drafts.get(id) !== draft) return;
  const hold = draftHold(id, draft);
  if (hold === "held") return;
  const owner = draft.inputOwner;
  if (hold === "working" && owner) {
    if (!pendingPrunes.has(draft)) {
      pendingPrunes.add(draft);
      void owner.whenSettled().then(() => {
        pendingPrunes.delete(draft);
        pruneDraft(id, draft);
      });
    }
    return;
  }
  if (drafts.get(id) === draft) removeNoteDraft(id);
  notifyDrafts();
}
export function notifyDrafts() {
  for (const draft of drafts.values()) {
    const owner = draft.inputOwner;
    if (owner?.closed() && !owner.allowed()) owner.external(() => {});
    else owner?.changed();
  }
  window.dispatchEvent(new Event(DRAFT_CHANGED_EVENT));
}

/** Every save outcome goes through here, so a new failure shows a notice the user had closed. */
export function setDraftError(draft: Draft, error: string | null) {
  draft.error = error;
  draft.noticeClosed = false;
  notifyDrafts();
}
/** Hides the notice only: the draft and its error stay, and the Notes library still offers both. */
export function closeDraftNotice(draft: Draft) {
  draft.noticeClosed = true;
  notifyDrafts();
}

// Keep pending saves ordered across editor unmounts and reopened notes.
export const noteSaveQueues = new Map<string, { pending: Promise<void>; saved?: Note }>();

export function enqueueNoteSave(
  id: string,
  save: (latest?: Note, work?: NoteInputWork) => void | Promise<Note | void>,
  parent?: NoteInputWork,
) {
  const owner = drafts.get(id)?.inputOwner;
  const work = owner
    ? owner.operation("note-save-queue", parent)
    : beginNoteWork("note-save-queue", parent);
  if (!work) return Promise.reject(noteInputWorkError(owner));
  const queue = noteSaveQueues.get(id) ?? { pending: Promise.resolve() };
  const persist = async () => {
    const saved = await work.apply(() => save(queue.saved, work));
    if (saved) queue.saved = saved;
  };
  const pending = queue.pending.then(persist, persist).finally(() => {
    if (queue.pending === pending) noteSaveQueues.delete(id);
    work();
  });
  queue.pending = pending;
  noteSaveQueues.set(id, queue);
  return pending;
}
