import { useEffect, useState } from "react";
import { storedKeybinding } from "./settings";
import { acceptsHoldKey } from "./holdKeybinding";

type Layout = { get(code: string): string | undefined };
type Keyboard = Partial<EventTarget> & { getLayoutMap(): Promise<Layout> };

/** A stored Slash is the period key on Turkish Q. Keep the physical binding,
 * but show the character printed on the user's keyboard when available. */
export function useDictationKeyLabel(command: string, label: string | null) {
  const code =
    label && acceptsHoldKey(command) ? storedKeybinding(command)?.split("+").pop() : undefined;
  const [layout, setLayout] = useState<Layout>();
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Track the keyboard layout for the assigned physical dictation key.
  useEffect(() => {
    if (!code) return;
    const keyboard = (navigator as Navigator & { keyboard?: Keyboard }).keyboard;
    if (!keyboard?.getLayoutMap) return;
    let mounted = true;
    const refresh = () =>
      void keyboard
        .getLayoutMap()
        .then((map) => {
          if (mounted) setLayout(map);
        })
        .catch(() => undefined);
    refresh();
    keyboard.addEventListener?.("layoutchange", refresh);
    return () => {
      mounted = false;
      keyboard.removeEventListener?.("layoutchange", refresh);
    };
  }, [code]);
  const key = code && layout?.get(code);
  if (!label || !key || key.length !== 1 || !key.trim() || !label.includes("+")) return label;
  return label.slice(0, label.lastIndexOf("+") + 1) + key.toUpperCase();
}
