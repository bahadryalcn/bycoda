import { neutralContentInk } from "../../../../shared/theme/palette";
import type { LiveBackgroundColor } from "../../model/liveBackground";
import { THEME_TINT } from "../../model/interactionTint";
import type { LiveBackgroundPalette } from "./types";

/** Text and highlight ink of a scene, as CSS colors. */
const INKS: Record<LiveBackgroundColor, readonly [content: string, accent: string]> = {
  neutral: [neutralContentInk, neutralContentInk],
  theme: ["var(--color-content)", THEME_TINT],
  accent: ["var(--color-content)", "var(--color-accent)"],
};

/** Reads the scene colors through a probe so var() and color-mix() arrive resolved. Returns
 * `previous` when nothing changed. */
export function readLivePalette(
  probe: HTMLElement,
  color: LiveBackgroundColor,
  previous?: LiveBackgroundPalette,
): LiveBackgroundPalette {
  const resolve = (value: string) => {
    probe.style.color = value;
    return getComputedStyle(probe).color;
  };
  const [contentInk, accentInk] = INKS[color];
  const content = resolve(contentInk);
  const accent = resolve(accentInk);
  probe.style.fontFamily = "var(--font-mono)";
  const monoFont = getComputedStyle(probe).fontFamily || "monospace";
  if (
    previous &&
    previous.content === content &&
    previous.accent === accent &&
    previous.monoFont === monoFont
  ) {
    return previous;
  }
  return { content, accent, monoFont };
}
