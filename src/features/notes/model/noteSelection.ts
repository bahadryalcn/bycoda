/**
 * Library selection helpers. `rows` are the navigable rows in display order (headings and collapsed
 * groups already removed); a note shown in several tag groups has one row per group.
 */

/** One displayed row: a note in one group. */
export type NoteRow = { id: string; group: string };

/**
 * Notes between the `anchor` row and the `target` row inclusive, each note once. Without a visible
 * anchor the range is the target alone; a target that is not displayed gives nothing.
 */
export function noteRangeIds(rows: readonly NoteRow[], anchor: NoteRow | null, target: NoteRow) {
  const sameRow = (a: NoteRow, b: NoteRow) => a.id === b.id && a.group === b.group;
  const to = rows.findIndex((row) => sameRow(row, target));
  if (to < 0) return [];
  const from = anchor === null ? -1 : rows.findIndex((row) => sameRow(row, anchor));
  if (from < 0) return [target.id];
  const [start, end] = from <= to ? [from, to] : [to, from];
  return [...new Set(rows.slice(start, end + 1).map((row) => row.id))];
}

/** Ctrl/Cmd+click: add the note, or remove it when already selected. */
export function toggleNoteId(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** The checked notes that are still navigable (visible and outside collapsed groups). */
export function effectiveSelection(
  checked: ReadonlySet<string>,
  rows: readonly NoteRow[],
): Set<string> {
  const shown = new Set(rows.map((row) => row.id));
  return new Set([...checked].filter((id) => shown.has(id)));
}
