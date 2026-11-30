/**
 * The open question's card inside a transcript scroller, and the scroll rules that depend on it.
 *
 * The card is the last item of the latest turn, in the chat's own scroller. The scroller's follow
 * rules read it from this registry (one lookup, no DOM search per streamed frame):
 *
 * - Following the end stops at the card's start when the card is taller than the window, so the
 *   question is read from its first line.
 * - While the reader works in the card, its top edge is the anchor: content that grows above it
 *   or inside it never moves what the reader is looking at.
 */
import type { ReactElement } from "react";

const cards = new WeakMap<HTMLElement, HTMLElement>();

/** Registers `card` for `scroller`; the returned function removes it. */
export function registerQuestionCard(scroller: HTMLElement, card: HTMLElement): () => void {
  cards.set(scroller, card);
  return () => {
    if (cards.get(scroller) === card) cards.delete(scroller);
  };
}

/**
 * True when two card elements would render the same: same component and key, and every prop
 * identical. The pane rebuilds the element with each streamed update; keeping the previous one
 * lets React skip the card, which must not re-render for text that is not its own.
 */
export function sameQuestionCard(
  previous: ReactElement | undefined,
  next: ReactElement | undefined,
): boolean {
  if (!previous || !next) return previous === next;
  if (previous.type !== next.type || previous.key !== next.key) return false;
  const a = previous.props as Record<string, unknown>;
  const b = next.props as Record<string, unknown>;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.is(a[key], b[key]));
}

/** Space kept above the first line when the card's start is shown. */
const START_GAP_PX = 8;

/** The card's top edge inside the scroller's scrollable content. */
function startOf(scroller: HTMLElement, card: HTMLElement): number {
  return (
    card.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
  );
}

/**
 * The offset that "the end of the chat" means: the very end, unless that would push the open
 * question's first line above the window.
 */
export function followTop(scroller: HTMLElement): number {
  const card = cards.get(scroller);
  if (!card) return scroller.scrollHeight;
  return Math.min(scroller.scrollHeight, Math.max(0, startOf(scroller, card) - START_GAP_PX));
}

/** The card's top edge relative to the window, or null with no open card. */
export function questionOffset(scroller: HTMLElement): number | null {
  const card = cards.get(scroller);
  return card ? card.getBoundingClientRect().top - scroller.getBoundingClientRect().top : null;
}

/**
 * True while the reader works in the card and the view must stay on it: always when they are not
 * following the end, and when following would lose the card's start (a card taller than the window).
 */
export function questionHeld(scroller: HTMLElement, following: boolean): boolean {
  const card = cards.get(scroller);
  if (!card || !card.contains(document.activeElement)) return false;
  return !following || card.getBoundingClientRect().height > scroller.clientHeight;
}

/**
 * Brings the open question's start into view and puts the keyboard in its first field.
 * Moves the scroller instantly: it is a jump the reader asked for, not an animation.
 */
export function revealQuestion(scroller: HTMLElement): boolean {
  const card = cards.get(scroller);
  if (!card) return false;
  scroller.scrollTop = Math.max(0, startOf(scroller, card) - START_GAP_PX);
  card.querySelector<HTMLElement>("input:not([disabled]), textarea:not([disabled])")?.focus({
    preventScroll: true,
  });
  return true;
}
