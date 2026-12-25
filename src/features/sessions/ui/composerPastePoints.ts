import type { TextSelection } from "../model/attachmentTokens";
import { changesBetween } from "./composerInlineHistory";

/** Where a file was pasted. Its save takes time, and the draft can change until it lands. */
export type PastePoint = { start: number; end: number };

/** What the draft becomes when something is put at a point. */
type Landing = { text: string; caret: number };

/**
 * Follows the places of pasted files through later edits, so a file lands where it was pasted
 * and not wherever the caret is when its save ends. Text typed at a place goes after the file.
 */
export function createPastePoints() {
  /** In paste order: files pasted at one place keep that order. */
  let points: PastePoint[] = [];
  let value = "";

  function follow(next: string) {
    if (!points.length || next === value) {
      value = next;
      return;
    }
    const { from, to, insert } = changesBetween(value, next);
    const grown = insert.length - (to - from);
    const move = (at: number) => (at <= from ? at : at >= to ? at + grown : from);
    for (const point of points) {
      const replaced = point.start !== point.end && from < point.end && to > point.start;
      point.start = move(point.start);
      // The text that the paste would have replaced is already gone.
      point.end = replaced ? point.start : move(point.end);
    }
    value = next;
  }

  return {
    /** Read each edit as it happens; one comparison over several edits can lose the place. */
    follow,
    add(text: string, start: number, end: number): PastePoint {
      follow(text);
      const point = { start, end };
      points.push(point);
      return point;
    },
    drop(point: PastePoint) {
      points = points.filter((item) => item !== point);
    },
    /** The place in the current text, or undefined when it is no longer followed. */
    range(point: PastePoint, text: string): TextSelection | undefined {
      if (!points.includes(point)) return undefined;
      follow(text);
      return { start: point.start, end: point.end };
    },
    /**
     * Puts something at the point through `insert`, and gives the caret its new position. A
     * caret that is still at the point goes after the insertion; one elsewhere keeps its place.
     * Undefined when the point is no longer followed.
     */
    land(
      point: PastePoint,
      text: string,
      selection: TextSelection,
      insert: (range: TextSelection) => Landing,
    ): (Landing & { range: TextSelection; insertedEnd: number }) | undefined {
      if (!points.includes(point)) return undefined;
      follow(text);
      // Only a selection that is still there is replaced, never text the owner went back to.
      const selected = selection.start === point.start && selection.end === point.end;
      const range = { start: selected ? point.start : point.end, end: point.end };
      const { text: next, caret: insertedEnd } = insert(range);
      const shift = (at: number) => {
        if (at < range.start) return at;
        return at <= range.end ? insertedEnd : at + next.length - text.length;
      };
      const index = points.indexOf(point);
      points.forEach((other, order) => {
        // A file pasted here earlier still goes before this one.
        const before = order < index && other.start <= range.end;
        other.start = before ? Math.min(other.start, range.start) : shift(other.start);
        other.end = before ? other.start : shift(other.end);
      });
      points.splice(index, 1);
      value = next;
      return { text: next, caret: shift(selection.end), range, insertedEnd };
    },
  };
}
