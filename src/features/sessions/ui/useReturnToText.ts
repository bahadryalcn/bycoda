import { useLayoutEffect, useRef, type MouseEvent as ReactMouseEvent } from "react";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";

/** A keyboard press on a button also sends a click, with no click count. */
export function isPointerPress(event: MouseEvent | ReactMouseEvent) {
  return event.type === "contextmenu" ? event.button === 2 : event.detail > 0;
}

/**
 * An overlay gives focus back to what opened it. For a reference in a draft that is a button,
 * which takes no text, so typing would do nothing. After a mouse click the text gets the focus
 * instead. Someone who opened it with the keyboard goes back to the reference.
 *
 * Call the returned function with the pressed element, or null for the keyboard, before opening.
 */
export function useReturnToText(open: boolean, focusText: (() => void) | undefined) {
  const opener = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  const focus = useStableCallback(() => focusText?.());
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- The closing overlay restores focus while it unmounts; only then can the text take it.
  useLayoutEffect(() => {
    if (open) {
      wasOpen.current = true;
      return;
    }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    const pressed = opener.current;
    opener.current = null;
    if (!pressed) return;
    const active = document.activeElement;
    // Focus that already went somewhere else, such as an opened file, stays there.
    if (active && active !== document.body && active !== pressed && !pressed.contains(active))
      return;
    focus();
  }, [open, focus]);
  return (pressed: HTMLElement | null) => {
    opener.current = pressed;
  };
}
