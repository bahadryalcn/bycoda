import { followSavedLibrary, type DesignDraft, type DesignKind } from "../model/designs";
import { loadSavedThemes } from "../model/savedThemes";
import {
  readGeneratorValue,
  useGeneratorState,
  writeGeneratorValue,
} from "../ui/appearance/controls/themeGeneratorSession";
import type { AppearanceJobView } from "./appearanceJobs";

/** The open draft of one kind. Each kind has its own, so switching kinds never replaces one. */
export type DraftSlot = {
  draft: DesignDraft;
  /** Not saved to the library in this form. A pending source edit counts on its own. */
  dirty: boolean;
  /** The generation this draft still equals; an edit clears it. */
  jobId?: string;
  /** The generation whose media and look this draft holds. A new name keeps it. */
  resultOf?: string;
  /** Source edits the preview does not show yet. */
  sourceEdit?: string;
};
type Slots = Partial<Record<DesignKind, DraftSlot>>;

/** In the generator session, so `reclaimBackgrounds` keeps every draft's media. */
const KEY = "designDrafts";
const EMPTY: Slots = {};

export function useDraftSlot(kind: DesignKind) {
  return useGeneratorState(KEY, EMPTY)[0][kind];
}

export function readDraftSlot(kind: DesignKind) {
  return readGeneratorValue(KEY, EMPTY)[kind];
}

/** `undefined` discards the draft. */
export function writeDraftSlot(kind: DesignKind, slot: DraftSlot | undefined) {
  writeGeneratorValue(KEY, (slots) => ({ ...slots, [kind]: slot }), EMPTY);
}

export function sourcePending(slot: DraftSlot | undefined): boolean {
  return slot?.sourceEdit !== undefined && slot.sourceEdit !== (slot.draft.source ?? "");
}

/**
 * Whether opening another design loses nothing: there is no draft, it is saved, or it is an
 * untouched result that its generation can open again.
 */
export function draftReplaceable(kind: DesignKind, jobs: readonly AppearanceJobView[]): boolean {
  const slot = readDraftSlot(kind);
  if (!slot) return true;
  if (sourcePending(slot)) return false;
  // Deleting its saved entry makes the open draft the only copy.
  if (!slot.dirty && followSavedLibrary(slot.draft, loadSavedThemes())?.saved) return true;
  return !!slot.jobId && jobs.some((job) => job.jobId === slot.jobId && job.draft);
}

export function openDraft(draft: DesignDraft, jobId?: string) {
  writeDraftSlot(draft.kind, { draft, dirty: !draft.saved, jobId, resultOf: jobId });
}
