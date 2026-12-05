import { describe, expect, it } from "vitest";
import { APPEARANCE_DEFAULTS } from "./appearancePreferences";
import { isMonospaceFamily } from "./installedFonts";
import {
  SYSTEM_FONT,
  normalizeFontPreference,
  resolveFontFamily,
  sanitizeCustomFontName,
} from "./fontPreference";

describe("font preferences", () => {
  it("defaults to the system font", () => {
    expect(APPEARANCE_DEFAULTS.interfaceFont).toBe(SYSTEM_FONT);
    expect(APPEARANCE_DEFAULTS.codeFont).toBe(SYSTEM_FONT);
    expect(resolveFontFamily(SYSTEM_FONT)).toBeUndefined();
  });

  it("keeps installed family names and rejects CSS-breaking input", () => {
    expect(sanitizeCustomFontName("  Berkeley Mono  ")).toBe("Berkeley Mono");
    expect(sanitizeCustomFontName('Evil"; color: red')).toBe("");
    expect(sanitizeCustomFontName("Bad{font}")).toBe("");
    expect(sanitizeCustomFontName(42)).toBe("");
    expect(normalizeFontPreference("Segoe UI")).toBe("Segoe UI");
    expect(normalizeFontPreference("   ")).toBe(SYSTEM_FONT);
    expect(normalizeFontPreference(undefined)).toBe(SYSTEM_FONT);
    expect(resolveFontFamily("Cascadia Code")).toBe("Cascadia Code");
    expect(resolveFontFamily('Evil"; color: red')).toBeUndefined();
  });

  it("detects fixed-pitch families from equal glyph advances", () => {
    const fixed = () => 19.2;
    const proportional = (_font: string, glyph: string) => (glyph === "i" ? 7 : 25);
    expect(isMonospaceFamily("Consolas", fixed)).toBe(true);
    expect(isMonospaceFamily("Segoe UI", proportional)).toBe(false);
    expect(isMonospaceFamily("Broken", () => 0)).toBe(false);
  });
});
