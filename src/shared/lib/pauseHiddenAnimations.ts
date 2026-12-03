import "../../styles/hidden-animations.css";
import { observeVisible } from "./observeVisible";

const HIDDEN_ATTRIBUTE = "data-animation-hidden";

/**
 * Whether the animation is a loop: endless, or repeated as a bounded wait such as the
 * indeterminate Progress (twelve sweeps). A single play is a transition and is left alone.
 */
function loops(target: Element, event: AnimationEvent): boolean {
  const style = getComputedStyle(target, event.pseudoElement || null);
  const index = style.animationName.split(",").findIndex((n) => n.trim() === event.animationName);
  if (index < 0) return false;
  const counts = style.animationIterationCount.split(",");
  const count = counts[index % counts.length].trim();
  return count === "infinite" || Number(count) > 1;
}

/** Whether an animation moves the element across the page, as the working sweep does. */
function travels(element: Element): boolean {
  return (element.getAnimations?.() ?? []).some((animation) =>
    (animation.effect as KeyframeEffect | null)
      ?.getKeyframes()
      .some((frame) => String(frame.transform ?? "").includes("translate")),
  );
}

/**
 * The element whose visibility stands for the animated one. Observing the animated element is
 * wrong in three cases, each of which could pause something on screen for good: a part inside
 * an `<svg>` (not reliably reported), an animation that carries its own box out of view (it
 * would never come back), and a box with no size around content that paints (a text cursor layer).
 */
function anchorOf(target: Element, pseudo: boolean): Element {
  let anchor = target;
  while (anchor instanceof SVGElement && anchor.ownerSVGElement) anchor = anchor.ownerSVGElement;
  if (!pseudo && anchor === target)
    while (anchor.parentElement && travels(anchor)) anchor = anchor.parentElement;
  while (anchor.parentElement) {
    const { width, height } = anchor.getBoundingClientRect();
    if (width > 0 && height > 0) break;
    anchor = anchor.parentElement;
  }
  return anchor;
}

/**
 * Pauses every looping CSS animation of this document while its element cannot be seen
 * (`observeVisible`), and resumes it from the same frame. It learns of animations from
 * `animationstart`, so a component needs no code of its own. Call once per window, before
 * the first render. Returns the stop function, which resumes everything.
 */
export function pauseHiddenAnimations(): () => void {
  const watched = new Map<Element, { anchor: Element; release: () => void }>();
  const drop = (target: Element) => {
    watched.get(target)?.release();
    watched.delete(target);
    target.removeAttribute(HIDDEN_ATTRIBUTE);
  };
  const onStart = (event: AnimationEvent) => {
    const target = event.target;
    if (!(target instanceof Element) || !loops(target, event)) return;
    // Spinners come and go; let the removed ones go before taking another.
    for (const element of watched.keys()) if (!element.isConnected) drop(element);
    const anchor = anchorOf(target, !!event.pseudoElement);
    if (watched.get(target)?.anchor === anchor) return;
    drop(target);
    watched.set(target, {
      anchor,
      release: observeVisible(anchor, (visible) =>
        target.toggleAttribute(HIDDEN_ATTRIBUTE, !visible),
      ),
    });
  };
  document.addEventListener("animationstart", onStart, true);
  return () => {
    document.removeEventListener("animationstart", onStart, true);
    for (const target of watched.keys()) drop(target);
  };
}
