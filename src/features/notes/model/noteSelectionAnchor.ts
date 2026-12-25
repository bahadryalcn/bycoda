type Bounds = Pick<DOMRect, "left" | "top" | "right" | "bottom">;

/** Room the one-row selection toolbar needs beside the text, including its gap. */
const TOOLBAR_ROOM = 52;

/**
 * Where the document's selection toolbar goes: above the selected text, below it when the text is at
 * the top of the pane, and at the pane's top edge when the selection fills the pane. It never covers
 * the mode tabs above the pane. Null when the selection is scrolled out of view.
 */
export function noteSelectionAnchor(
  selection: Bounds,
  pane: Bounds,
): { rect: DOMRect; side: "top" | "bottom" } | null {
  if (selection.bottom <= pane.top || selection.top >= pane.bottom) return null;
  const left = Math.max(selection.left, pane.left);
  const width = Math.max(0, Math.min(selection.right, pane.right) - left);
  if (selection.top - pane.top >= TOOLBAR_ROOM)
    return {
      rect: new DOMRect(
        left,
        selection.top,
        width,
        Math.min(selection.bottom, pane.bottom) - selection.top,
      ),
      side: "top",
    };
  const top = Math.max(selection.top, pane.top);
  if (pane.bottom - selection.bottom >= TOOLBAR_ROOM)
    return { rect: new DOMRect(left, top, width, selection.bottom - top), side: "bottom" };
  return { rect: new DOMRect(left, pane.top, width, 0), side: "bottom" };
}
