import { overlaysAbove, subscribeActiveOverlay } from "../../../shared/ui/overlay";
import { observeLocalBrowserBounds } from "./observeLocalBrowserBounds";

/** Follows the overlays above `slot` and tells whether one of them reaches an area of the window.
 * `changed` runs when an overlay opens, closes, moves or resizes. */
export function observeOverlayCover(slot: HTMLElement, changed: () => void) {
  /** Each non-modal overlay with its painted area; `null` while it is hidden. */
  const tracked = new Map<HTMLElement, { area: DOMRect | null; stop: () => void }>();
  let modal = false;
  let syncing = false;
  const sync = () => {
    const above = overlaysAbove(slot);
    // A modal blocks the whole window, not only the area of its panel.
    modal = above.some((overlay) => overlay.modal);
    const roots = new Set(above.map((overlay) => overlay.root));
    for (const [root, { stop }] of tracked) {
      if (roots.has(root)) continue;
      stop();
      tracked.delete(root);
    }
    syncing = true;
    for (const root of roots) {
      if (tracked.has(root)) continue;
      const entry: { area: DOMRect | null; stop: () => void } = { area: null, stop: () => {} };
      tracked.set(root, entry);
      entry.stop = observeLocalBrowserBounds(root, (area) => {
        // A popover measures itself invisibly at the window corner before it is placed.
        entry.area = getComputedStyle(root).visibility === "hidden" ? null : area;
        if (!syncing) changed();
      });
    }
    syncing = false;
  };
  sync();
  const unsubscribe = subscribeActiveOverlay(() => {
    sync();
    changed();
  });
  return {
    covers: (target: DOMRect) =>
      modal ||
      [...tracked.values()].some(
        ({ area }) =>
          area !== null &&
          // An overlay without its own box paints through fixed children, so its reach is unknown.
          (area.width <= 0 ||
            area.height <= 0 ||
            (area.left < target.right &&
              area.right > target.left &&
              area.top < target.bottom &&
              area.bottom > target.top)),
      ),
    stop() {
      unsubscribe();
      for (const { stop } of tracked.values()) stop();
      tracked.clear();
    },
  };
}
