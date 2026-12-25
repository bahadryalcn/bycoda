import {
  INLINE_VISUAL_THEME_TOKENS,
  MAX_INLINE_VISUAL_HEIGHT,
  MIN_INLINE_VISUAL_HEIGHT,
  type InlineVisualScheme,
  type InlineVisualTheme,
} from "./inlineVisual";

/** The mode and palette this window draws visuals with, custom tints and accents included. */
export function readInlineVisualScheme(): InlineVisualScheme {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const theme: InlineVisualTheme = {};
  for (const [name, token] of Object.entries(INLINE_VISUAL_THEME_TOKENS))
    theme[name as keyof InlineVisualTheme] = style.getPropertyValue(token).trim() || undefined;
  return { dark: !root.classList.contains("theme-light"), theme };
}

// The transcript unmounts rows that scroll away. Without this a card would come back at the
// height the agent declared and move the text around it a second time.
const settled = new Map<string, number>();
const SETTLED_LIMIT = 200;

/** The height a visual's page last needed in this window, by stored id or embedded source. */
export const settledInlineVisualHeight = (key: string) => settled.get(key);

/** Keeps the height the page asked for, inside the limits of a declared height, and returns it. */
export function settleInlineVisualHeight(key: string, needed: number): number {
  const height = Math.min(
    MAX_INLINE_VISUAL_HEIGHT,
    Math.max(MIN_INLINE_VISUAL_HEIGHT, Math.ceil(needed)),
  );
  settled.delete(key);
  settled.set(key, height);
  if (settled.size > SETTLED_LIMIT) settled.delete(settled.keys().next().value!);
  return height;
}
