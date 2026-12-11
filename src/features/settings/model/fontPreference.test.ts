import { describe, expect, it } from "vitest";
import { APPEARANCE_DEFAULTS } from "./appearancePreferences";
import { BUNDLED_CODE_FONTS, BUNDLED_FONT_FACES, BUNDLED_INTERFACE_FONTS } from "./bundledFonts";
import { isMonospaceFamily } from "./installedFonts";
import {
  SYSTEM_FONT,
  normalizeFontPreference,
  resolveFontFamily,
  sanitizeCustomFontName,
} from "./fontPreference";

describe("font preferences", () => {
  it("defaults interface font to Inter and code font to system", () => {
    expect(APPEARANCE_DEFAULTS.interfaceFont).toBe("Inter");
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

  it("bundles essential interface and code fonts with Turkish latin-ext coverage", () => {
    const covers = (range: string, codePoint: number) =>
      range.split(",").some((part) => {
        const [start, end = start] = part.trim().replace(/^U\+/, "").split("-");
        return codePoint >= parseInt(start!, 16) && codePoint <= parseInt(end!, 16);
      });
    const turkish = [..."ğüşıöçĞÜŞİÖÇ"].map((char) => char.codePointAt(0)!);
    expect(BUNDLED_INTERFACE_FONTS).toContain("Inter");
    expect(BUNDLED_CODE_FONTS).toContain("JetBrains Mono");
    for (const family of [...BUNDLED_INTERFACE_FONTS, ...BUNDLED_CODE_FONTS]) {
      const faces = BUNDLED_FONT_FACES[family];
      expect(faces, family).toBeDefined();
      for (const codePoint of turkish) {
        expect(
          faces!.some((face) => covers(face.unicodeRange, codePoint)),
          family,
        ).toBe(true);
      }
    }
  });
});
