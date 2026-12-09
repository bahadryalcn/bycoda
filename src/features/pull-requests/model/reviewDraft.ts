import type {
  ReviewDraft,
  ReviewDraftComment,
} from "../../../shared/model/host-contracts/pull-requests";

/**
 * A parsed diff file as the code tab already has it (`PrDiffFile` from the source-control diff
 * parser): every line with its old and new number, null on the side it does not exist on.
 */
export type DraftDiffFile = {
  path: string;
  lines: readonly { oldNumber: number | null; newNumber: number | null }[];
};

/** A draft written for another head than the one shown: "Written before the last push". */
export function draftIsOutdated(draft: ReviewDraft | null | undefined, headSha: string): boolean {
  return !!draft && !!headSha && draft.headSha !== headSha;
}

function lineSets(files: readonly DraftDiffFile[]) {
  const sets = new Map<string, { old: Set<number>; new: Set<number> }>();
  for (const file of files) {
    const set = sets.get(file.path) ?? { old: new Set<number>(), new: new Set<number>() };
    for (const line of file.lines) {
      if (line.oldNumber !== null) set.old.add(line.oldNumber);
      if (line.newNumber !== null) set.new.add(line.newNumber);
    }
    sets.set(file.path, set);
  }
  return sets;
}

/**
 * The lines a review comment may sit on: every line of the regular diff on its side. GitHub
 * refuses a review whose comment points elsewhere, such as a line only a whole-file view shows.
 */
export function commentableLines(files: readonly DraftDiffFile[]) {
  const lines = lineSets(files);
  return {
    has: (target: { path: string; side: "old" | "new"; line: number }) =>
      lines.get(target.path)?.[target.side].has(target.line) === true,
  };
}

/**
 * Moves a draft onto the current head. A comment whose line is no longer in the diff (on its
 * side) is dropped and counted; a range whose first line left keeps its comment on the last
 * line alone, so the owner's text survives where it still has a place.
 */
export function reapplyDraft(
  draft: ReviewDraft,
  headSha: string,
  files: readonly DraftDiffFile[],
): { draft: ReviewDraft; dropped: number } {
  const lines = lineSets(files);
  const comments: ReviewDraftComment[] = [];
  for (const comment of draft.comments) {
    const side = lines.get(comment.path)?.[comment.side];
    if (!side?.has(comment.line)) continue;
    if (comment.startLine !== undefined && !side.has(comment.startLine)) {
      const { startLine: _dropped, ...single } = comment;
      comments.push(single);
    } else comments.push(comment);
  }
  return {
    draft: { ...draft, headSha, comments },
    dropped: draft.comments.length - comments.length,
  };
}
