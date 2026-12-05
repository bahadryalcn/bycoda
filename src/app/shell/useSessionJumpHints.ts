import { useEffect, useState } from "react";
import { useStableCallback } from "../../shared/hooks/useStableCallback";

const EDITABLE_SELECTOR =
  "input,textarea,select,[contenteditable],[role='dialog'],[role='menu'],[role='textbox']";

function digitFromEvent(event: KeyboardEvent): number | null {
  if (/^Digit[1-9]$/.test(event.code)) return Number(event.code.slice(5));
  if (/^[1-9]$/.test(event.key)) return Number(event.key);
  return null;
}

/**
 * Tracks the Alt jump-hint modifier for All sessions: holding Alt reveals `1`–`9` hints on the
 * first nine visible conversations, and pressing `Alt+1`–`Alt+9` selects that conversation without
 * colliding with `Cmd/Ctrl+1`–`9` tab switching.
 */
export function useSessionJumpHints(enabled: boolean, onJump: (index: number) => void): boolean {
  const [visible, setVisible] = useState(false);
  const jump = useStableCallback(onJump);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- listens to window Alt modifier transitions to show 1–9 jump hints and handle Alt+1..9 selection
  useEffect(() => {
    if (!enabled) {
      setVisible(false);
      return;
    }
    const isEditable = (target: EventTarget | null) =>
      target instanceof Element && Boolean(target.closest(EDITABLE_SELECTOR));
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.ctrlKey || event.metaKey) {
        setVisible(false);
        return;
      }
      if (event.key === "Alt" && !event.shiftKey && !isEditable(event.target)) {
        setVisible(true);
        return;
      }
      if (!event.altKey || event.shiftKey || isEditable(event.target)) return;
      const digit = digitFromEvent(event);
      if (digit === null) return;
      event.preventDefault();
      setVisible(false);
      jump(digit - 1);
    };
    const hide = () => setVisible(false);
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Alt" || !event.altKey) setVisible(false);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", hide);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", hide);
    };
  }, [enabled, jump]);
  return enabled && visible;
}
