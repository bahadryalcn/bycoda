/** The nearest ancestor that scrolls vertically (`overflow-y` auto or scroll), or null. */
export function scrollParent(element: Element): HTMLElement | null {
  const view = element.ownerDocument.defaultView;
  if (!view) return null;
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = view.getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll") return node;
  }
  return null;
}

/**
 * Scrolls only `scroller` so `target`'s top edge, less its `scroll-margin-top`, meets the
 * scroller's top. `Element.scrollIntoView` also scrolls every scrollable ancestor, including
 * `overflow: hidden` shells such as the app root, which shifts the whole window.
 */
export function scrollToStartWithin(target: Element, scroller: HTMLElement): void {
  const view = target.ownerDocument.defaultView;
  const bounds = scroller.getBoundingClientRect();
  // Browser preview zoom scales client rects but not `scrollTop`.
  const scale = scroller.offsetHeight ? bounds.height / scroller.offsetHeight : 1;
  const margin = Number.parseFloat(view?.getComputedStyle(target).scrollMarginTop ?? "") || 0;
  scroller.scrollTop +=
    (target.getBoundingClientRect().top - bounds.top) / (scale || 1) - scroller.clientTop - margin;
}
