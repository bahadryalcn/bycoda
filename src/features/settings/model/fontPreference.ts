/**
 * Appearance font preferences. A stored font is "System" (the platform default stack in
 * src/styles/index.css), one of the essential bundled fonts in bundledFonts.ts, or the family
 * name of a font installed on this computer. Uninstalled non-bundled families fall back in CSS.
 */
export const SYSTEM_FONT = "System";

/** Rejects control and CSS-breaking characters so installed font names stay safe in CSS. */
export function sanitizeCustomFontName(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = Array.from(value)
    .filter((char) => {
      const code = char.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
    .join("")
    .trim()
    .slice(0, 100);
  if (!trimmed || /["'\\;{}<>]/.test(trimmed)) return "";
  return trimmed;
}

/** A sanitized installed font family name, or "System". */
export function normalizeFontPreference(value: unknown): string {
  return sanitizeCustomFontName(value) || SYSTEM_FONT;
}

/** CSS family for a stored font; undefined keeps the platform default. */
export function resolveFontFamily(value: string): string | undefined {
  if (!value || value === SYSTEM_FONT) return undefined;
  return sanitizeCustomFontName(value) || undefined;
}
