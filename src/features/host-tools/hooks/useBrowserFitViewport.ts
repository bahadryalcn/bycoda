import { useEffect, useRef, type RefObject } from "react";
import { observeResize } from "../../../shared/lib/observeResize";
import {
  BROWSER_VIEWPORT_MAX_HEIGHT,
  BROWSER_VIEWPORT_MAX_WIDTH,
  BROWSER_VIEWPORT_MIN,
  type BrowserViewport,
} from "../../../shared/lib/browserViewport";

/** A resize replaces the page document on the Host, so a dragged divider settles first. */
const SETTLE_MS = 300;

const clamp = (value: number, maximum: number) =>
  Math.max(BROWSER_VIEWPORT_MIN, Math.min(maximum, Math.floor(value)));

/** Page size that fills `element` one to one; undefined while it has no size (a hidden pane). */
export function elementViewport(element: HTMLElement | null): BrowserViewport | undefined {
  if (!element?.clientWidth || !element.clientHeight) return undefined;
  return {
    width: clamp(element.clientWidth, BROWSER_VIEWPORT_MAX_WIDTH),
    height: clamp(element.clientHeight, BROWSER_VIEWPORT_MAX_HEIGHT),
  };
}

/** Reports the page size that fills the stage, on enable and after each settled size change. */
export function useBrowserFitViewport(
  enabled: boolean,
  stage: RefObject<HTMLElement | null>,
  /** Returns false when the page cannot be resized right now; the size is offered again. */
  fit: (viewport: BrowserViewport) => boolean,
) {
  const latest = useRef(fit);
  latest.current = fit;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Follows the stage's own size; the page on the Host has no other way to learn it.
  useEffect(() => {
    const element = stage.current;
    if (!enabled || !element) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = 0;
    // The first size is final, so a page that just appeared is fitted before anyone uses it.
    const settle = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const viewport = elementViewport(element);
        if (viewport && !latest.current(viewport)) settle();
      }, delay);
      delay = SETTLE_MS;
    };
    const stop = observeResize(element, settle);
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [enabled, stage]);
}
