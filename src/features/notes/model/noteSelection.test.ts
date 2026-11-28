import { expect, it } from "vitest";
import { effectiveSelection, noteRangeIds, toggleNoteId, type NoteRow } from "./noteSelection";

const rows: NoteRow[] = ["a", "b", "c", "d", "e"].map((id) => ({ id, group: "g" }));
const row = (id: string, group = "g"): NoteRow => ({ id, group });

it("selects the inclusive range in either direction", () => {
  expect(noteRangeIds(rows, row("b"), row("d"))).toEqual(["b", "c", "d"]);
  expect(noteRangeIds(rows, row("d"), row("b"))).toEqual(["b", "c", "d"]);
  expect(noteRangeIds(rows, row("c"), row("c"))).toEqual(["c"]);
});

it("falls back to the target when the anchor is hidden or missing", () => {
  expect(noteRangeIds(rows, null, row("c"))).toEqual(["c"]);
  expect(noteRangeIds(rows, row("gone"), row("c"))).toEqual(["c"]);
  expect(noteRangeIds(rows, row("a"), row("gone"))).toEqual([]);
});

it("keys a note shown in several groups by row and counts it once", () => {
  const tagged: NoteRow[] = [row("a", "x"), row("b", "x"), row("a", "y"), row("c", "y")];
  expect(noteRangeIds(tagged, row("a", "x"), row("c", "y"))).toEqual(["a", "b", "c"]);
  // The anchor is the row in group y, so the range starts there and not at the first "a".
  expect(noteRangeIds(tagged, row("a", "y"), row("c", "y"))).toEqual(["a", "c"]);
  expect(noteRangeIds(tagged, row("a", "y"), row("b", "x"))).toEqual(["b", "a"]);
});

it("toggles a note without mutating the previous selection", () => {
  const first = new Set(["a"]);
  const added = toggleNoteId(first, "b");
  expect([...added]).toEqual(["a", "b"]);
  expect([...toggleNoteId(added, "a")]).toEqual(["b"]);
  expect([...first]).toEqual(["a"]);
});

it("keeps only checked notes that are still navigable", () => {
  const checked = new Set(["a", "z", "c"]);
  expect([...effectiveSelection(checked, rows.slice(0, 2))]).toEqual(["a"]);
  expect([...effectiveSelection(checked, [])]).toEqual([]);
});
