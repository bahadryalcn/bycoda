import { useEffect } from "react";
import { observeResize } from "../../../shared/lib/observeResize";
import { nestedScrollAbsorbsWheel } from "../model/transcriptActivity";

/**
 * Syncs `data-fade-start` and `data-fade-end` on a bounded vertical scroller
 * without React state churn, and stops wheel propagation while the inner box
 * can absorb the scroll so outer transcript following stays undisturbed.
 */
export function useVerticalScrollFade(
  el: HTMLElement | null,
  enabled: boolean,
  contentKey?: unknown,
) {
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Syncs DOM scroll-edge fade attributes, resize observers and wheel containment with the mounted scroll container.
  useEffect(() => {
    if (!el || !enabled) {
      el?.removeAttribute("data-fade-start");
      el?.removeAttribute("data-fade-end");
      return;
    }

    const sync = () => {
      const rest = el.scrollHeight - el.scrollTop - el.clientHeight;
      el.toggleAttribute("data-fade-start", el.scrollTop > 1);
      el.toggleAttribute("data-fade-end", rest > 1);
    };

    const onWheel = (event: WheelEvent) => {
      if (!nestedScrollAbsorbsWheel(el, event.deltaY)) return;
      event.stopPropagation();
    };

    sync();
    el.addEventListener("scroll", sync, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: true });
    const stopSelf = observeResize(el, sync);
    const stopChild = el.firstElementChild ? observeResize(el.firstElementChild, sync) : undefined;

    return () => {
      el.removeEventListener("scroll", sync);
      el.removeEventListener("wheel", onWheel);
      stopSelf();
      stopChild?.();
      el.removeAttribute("data-fade-start");
      el.removeAttribute("data-fade-end");
    };
  }, [el, enabled, contentKey]);
}
