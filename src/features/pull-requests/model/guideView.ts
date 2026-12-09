import type {
  ReviewGuide,
  ReviewGuideResult,
  ReviewGuideStop,
} from "../../../shared/model/host-contracts/pull-requests";
import type { PrDiffFile } from "../../source-control/public/prDiff";

/** What the Guide tab shows for one `pullRequests.guide.get` answer. */
export type GuideTabView =
  | { kind: "empty" }
  | { kind: "running"; startedAt: number }
  | { kind: "failed"; detail: string }
  | { kind: "tour"; guide: ReviewGuide; banner: GuideBanner | null };

/** The notice above a written guide: a new run, a failed run, or a guide of an older head. */
export type GuideBanner =
  | { kind: "running" }
  | { kind: "failed"; detail: string }
  | { kind: "stale" };

/**
 * A written guide stays readable while a newer one is written or after a rewrite failed; only
 * a pull request without any guide shows the run itself as the whole tab.
 */
export function guideTabView(result: ReviewGuideResult): GuideTabView {
  const { guide, run } = result;
  if (!guide) {
    if (run?.state === "running") return { kind: "running", startedAt: run.startedAt };
    if (run?.state === "failed") return { kind: "failed", detail: run.detail };
    return { kind: "empty" };
  }
  let banner: GuideBanner | null = null;
  if (run?.state === "running") banner = { kind: "running" };
  // A failure older than the guide was already replaced by it.
  else if (run?.state === "failed" && run.failedAt > guide.generatedAt)
    banner = { kind: "failed", detail: run.detail };
  else if (result.stale) banner = { kind: "stale" };
  return { kind: "tour", guide, banner };
}

type Excerpt = ReviewGuideStop["excerpts"][number];
type Note = ReviewGuideStop["notes"][number];
type DiffLine = PrDiffFile["lines"][number];

/**
 * The diff lines one excerpt names: from the first to the last line whose number on the
 * excerpt's side lies in `start..end`. Lines of the other side in between stay, so a changed
 * line shows what it replaced. Empty when the loaded diff does not hold the range.
 */
export function excerptLines(file: PrDiffFile | undefined, excerpt: Excerpt): DiffLine[] {
  if (!file) return [];
  let first = -1;
  let last = -1;
  file.lines.forEach((line, index) => {
    if (line.kind === "hunk") return;
    const number = excerpt.side === "new" ? line.newNumber : line.oldNumber;
    if (number === null || number < excerpt.start || number > excerpt.end) return;
    if (first < 0) first = index;
    last = index;
  });
  return first < 0 ? [] : file.lines.slice(first, last + 1);
}

/** The diff file an excerpt or note names, by its path in the pull request's head. */
export function diffFileFor(files: readonly PrDiffFile[], path: string): PrDiffFile | undefined {
  return (
    files.find((file) => file.path === path) ?? files.find((file) => file.previousPath === path)
  );
}

/** `A`…`Z`, then `AA`, `AB`…: the mark that ties a note to its place in the excerpts. */
export function noteLetter(index: number): string {
  let rest = index;
  let letter = "";
  do {
    letter = String.fromCharCode(65 + (rest % 26)) + letter;
    rest = Math.floor(rest / 26) - 1;
  } while (rest >= 0);
  return letter;
}

export type LetteredNote = Note & { letter: string };

/**
 * Notes grouped under the excerpt that shows their line (the first one, when excerpts overlap);
 * notes outside every excerpt stay in `other`. Letters follow the stop's own note order.
 */
export function placeNotes(stop: ReviewGuideStop): {
  byExcerpt: LetteredNote[][];
  other: LetteredNote[];
} {
  const byExcerpt: LetteredNote[][] = stop.excerpts.map(() => []);
  const other: LetteredNote[] = [];
  stop.notes.forEach((note, index) => {
    const lettered = { ...note, letter: noteLetter(index) };
    const at = stop.excerpts.findIndex(
      (excerpt) =>
        excerpt.path === note.path && note.line >= excerpt.start && note.line <= excerpt.end,
    );
    if (at < 0) other.push(lettered);
    else byExcerpt[at]!.push(lettered);
  });
  return { byExcerpt, other };
}

/** Stops the reader has opened, in stop order and without stops the guide no longer has. */
export function markSeen(seen: readonly number[], stop: number, total: number): number[] {
  return [...new Set([...seen, stop])]
    .filter((index) => index >= 0 && index < total)
    .sort((a, b) => a - b);
}
