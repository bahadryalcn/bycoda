// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { noteSelectionAnchor } from "./noteSelectionAnchor";

const pane = { left: 100, top: 200, right: 700, bottom: 800 };
const at = (top: number, bottom: number) => ({ left: 150, right: 250, top, bottom });

it("keeps the selection toolbar inside the note pane, off the tabs above it", () => {
  expect(noteSelectionAnchor(at(400, 420), pane)?.side).toBe("top");
  // The first line has no room above it inside the pane.
  const first = noteSelectionAnchor(at(220, 240), pane)!;
  expect(first.side).toBe("bottom");
  expect(first.rect.bottom).toBe(240);
});

it("pins the toolbar to the pane's top edge when the selection fills the pane", () => {
  const all = noteSelectionAnchor(at(-500, 3000), pane)!;
  expect(all.side).toBe("bottom");
  expect(all.rect.top).toBe(200);
  expect(all.rect.height).toBe(0);
});

it("has no anchor while the selection is scrolled out of the pane", () => {
  expect(noteSelectionAnchor(at(100, 190), pane)).toBeNull();
  expect(noteSelectionAnchor(at(810, 830), pane)).toBeNull();
  expect(noteSelectionAnchor(at(150, 230), pane)).not.toBeNull();
});
