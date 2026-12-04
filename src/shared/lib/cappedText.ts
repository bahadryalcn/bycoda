import { graphemes } from "./text/truncate";

/** Callers retain their empty/undefined policy; this only trims and caps text. */
export function trimAndCapText(value: string, limit = 8_000, suffix = "\n…"): string {
  const text = value.trim();
  if (text.length <= limit) return text;
  return text.slice(0, graphemeBoundary(text, limit, false)) + suffix;
}

/** How far around a cut point `graphemeBoundary` looks for the edge of a grapheme cluster. */
const BOUNDARY_WINDOW = 64;

/**
 * The grapheme boundary of `text` nearest to UTF-16 offset `index`: the one at or before it,
 * or with `after`, the one at or after it. Only a window around `index` is segmented, so the
 * cost does not grow with the text.
 */
function graphemeBoundary(text: string, index: number, after: boolean): number {
  if (index <= 0) return 0;
  if (index >= text.length) return text.length;
  let start = Math.max(0, index - BOUNDARY_WINDOW);
  // Never start the window between the two halves of a surrogate pair.
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start])) start--;
  let offset = start;
  for (const part of graphemes(text.slice(start, index + BOUNDARY_WINDOW))) {
    if (after ? offset >= index : offset + part.length > index) return offset;
    offset += part.length;
  }
  return Math.min(offset, text.length);
}

/**
 * Keeps the start and the end of `text` within `maxUnits` UTF-16 units, joined by
 * `marker(omitted)`, where `omitted` is the number of units left out. `headShare` of the room
 * goes to the start and the rest to the end. Both cuts fall on grapheme boundaries. A text
 * within the budget is returned unchanged.
 */
export function keepHeadAndTail(
  text: string,
  maxUnits: number,
  marker: (omitted: number) => string,
  headShare = 0.25,
): string {
  if (text.length <= maxUnits) return text;
  // The marker for the whole length is never shorter than the one for what is omitted.
  const room = Math.max(0, maxUnits - marker(text.length).length);
  const headUnits = Math.floor(room * Math.min(Math.max(headShare, 0), 1));
  const headEnd = graphemeBoundary(text, headUnits, false);
  const tailStart = Math.max(
    headEnd,
    graphemeBoundary(text, text.length - (room - headUnits), true),
  );
  return text.slice(0, headEnd) + marker(tailStart - headEnd) + text.slice(tailStart);
}
