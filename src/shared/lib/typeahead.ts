/** Typed characters count as one lookup while each lands within this many milliseconds of the last. */
const TYPEAHEAD_RESET_MS = 700;

export type TypeaheadBuffer = { text: string; at: number };

export type TypeaheadStep = {
  /** The buffer to store for the next keystroke. */
  buffer: TypeaheadBuffer;
  /** Lowercase prefix the label of the wanted row starts with. */
  query: string;
  /**
   * Rows to skip before the search starts, counted from the highlighted row. A repeated single
   * letter cycles to the next row (1); a growing prefix keeps the highlighted row when it still
   * matches (0), as a native select does.
   */
  firstOffset: 0 | 1;
};

/** Extend the typed buffer with `key` and say how a list should search it. */
export function typeaheadStep(
  previous: TypeaheadBuffer,
  key: string,
  now: number,
): TypeaheadStep {
  const text = (now - previous.at < TYPEAHEAD_RESET_MS ? previous.text : "") + key.toLocaleLowerCase();
  const cycling = [...text].every((letter) => letter === text[0]);
  const query = cycling ? text[0]! : text;
  return { buffer: { text: query, at: now }, query, firstOffset: cycling ? 1 : 0 };
}
