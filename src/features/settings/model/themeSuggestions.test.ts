import { describe, expect, it } from "vitest";
import { solidAccentPair } from "./accentContrast";
import {
  accentForHue,
  ensureAccentContrast,
  filterSuggestionInstalledFonts,
  hslToHex,
  lookNameFamily,
  normalizeThemeSuggestion,
  parseThemeSuggestions,
  RANDOM_LOOK_ARCHETYPES,
  RANDOM_LOOK_COUNT,
  RANDOM_LOOK_NAMES,
  randomThemeLooks,
  randomThemeSuggestions,
  suggestionSwatches,
} from "./themeSuggestions";

const valid = { name: "Dusk", hue: 232, saturation: 24, accent: "#8B5CF6" };

describe("hslToHex", () => {
  it("converts primaries and greys", () => {
    expect(hslToHex(0, 100, 50)).toBe("#ff0000");
    expect(hslToHex(120, 100, 50)).toBe("#00ff00");
    expect(hslToHex(240, 100, 50)).toBe("#0000ff");
    expect(hslToHex(0, 0, 100)).toBe("#ffffff");
    expect(hslToHex(360, 100, 50)).toBe("#ff0000");
  });
});

describe("normalizeThemeSuggestion", () => {
  it("keeps a valid entry and lowercases the accent", () => {
    expect(normalizeThemeSuggestion(valid)).toEqual({ ...valid, accent: "#8b5cf6" });
  });
  it("clamps hue and saturation to their ranges", () => {
    expect(normalizeThemeSuggestion({ ...valid, hue: 400, saturation: 140 })).toMatchObject({
      hue: 360,
      saturation: 100,
    });
    expect(normalizeThemeSuggestion({ ...valid, hue: -20, saturation: -4 })).toMatchObject({
      hue: 0,
      saturation: 0,
    });
  });
  it("drops entries with invalid fields", () => {
    expect(normalizeThemeSuggestion({ ...valid, name: "   " })).toBeNull();
    expect(normalizeThemeSuggestion({ ...valid, hue: Number.NaN })).toBeNull();
    expect(normalizeThemeSuggestion({ ...valid, saturation: "20" })).toBeNull();
    expect(normalizeThemeSuggestion({ ...valid, accent: "red" })).toBeNull();
    expect(normalizeThemeSuggestion({ ...valid, accent: "#12345" })).toBeNull();
    expect(normalizeThemeSuggestion(null)).toBeNull();
  });
  it("cuts long names without splitting a grapheme", () => {
    const name = normalizeThemeSuggestion({ ...valid, name: "🚀".repeat(60) })!.name;
    expect(Array.from(name)).toHaveLength(40);
    expect(name).not.toMatch(/\uD83D$/);
  });
});

describe("parseThemeSuggestions", () => {
  it("accepts an array or a suggestions object and keeps at most three valid entries", () => {
    const entries = [valid, { bad: true }, valid, valid, valid];
    expect(parseThemeSuggestions(entries)).toHaveLength(3);
    expect(parseThemeSuggestions({ suggestions: [valid] })).toHaveLength(1);
    expect(parseThemeSuggestions("nope")).toEqual([]);
  });
});

describe("accent contrast", () => {
  it("always returns an accent that meets the solid action target", () => {
    for (const hue of [0, 60, 120, 200, 240, 300]) {
      const accent = ensureAccentContrast(accentForHue(hue));
      expect(solidAccentPair(accent, "auto").ratio).toBeGreaterThanOrEqual(4.5);
    }
  });
  it("keeps an already passing accent unchanged", () => {
    expect(ensureAccentContrast("#f59e0b")).toBe("#f59e0b");
  });
});

const seeded = (seed: number) => {
  let state = seed;
  return () => {
    state = (state * 9301 + 0.49297) % 1;
    return state;
  };
};
/** Weighted brightness of `#rrggbb` (gamma-encoded), enough to tell paper from a dark canvas. */
const luminance = (hex: string) =>
  [1, 3, 5]
    .map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255)
    .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index]!, 0);

describe("randomThemeSuggestions", () => {
  it("rolls six distinct, readable looks: three dark and three light", () => {
    for (const seed of [0.1, 0.5, 0.9]) {
      const suggestions = randomThemeSuggestions(seeded(seed));
      expect(suggestions).toHaveLength(RANDOM_LOOK_COUNT);
      expect(new Set(suggestions.map((item) => item.name)).size).toBe(RANDOM_LOOK_COUNT);
      expect(suggestions.map((item) => item.scheme)).toEqual([
        "dark",
        "dark",
        "dark",
        "light",
        "light",
        "light",
      ]);
      for (const suggestion of suggestions) {
        expect(suggestion.saturation).toBeGreaterThanOrEqual(0);
        expect(suggestion.saturation).toBeLessThanOrEqual(45);
        if (suggestion.scheme === "dark") {
          expect(suggestion.darkLightness).toBeGreaterThanOrEqual(0);
          expect(suggestion.darkLightness).toBeLessThanOrEqual(16);
        } else expect(suggestion.darkLightness).toBeUndefined();
        expect(solidAccentPair(suggestion.accent, "auto").ratio).toBeGreaterThanOrEqual(4.5);
        // Every rolled look survives the same validation as a model's.
        expect(normalizeThemeSuggestion(suggestion)).toEqual(suggestion);
      }
    }
  });

  it("puts the current scheme's three looks first", () => {
    const schemes = randomThemeSuggestions(seeded(0.3), "light").map((item) => item.scheme);
    expect(schemes).toEqual(["light", "light", "light", "dark", "dark", "dark"]);
  });

  it("draws six distinct archetypes per roll and reaches all twelve over many rolls", () => {
    expect(RANDOM_LOOK_ARCHETYPES).toHaveLength(12);
    const seen = new Set<string>();
    for (let roll = 0; roll < 60; roll++) {
      const looks = randomThemeLooks(seeded(roll / 61 + 0.01));
      expect(new Set(looks.map((look) => look.archetype)).size).toBe(RANDOM_LOOK_COUNT);
      for (const look of looks) {
        const archetype = RANDOM_LOOK_ARCHETYPES.find((entry) => entry.id === look.archetype)!;
        expect(archetype.schemes).toContain(look.suggestion.scheme);
        seen.add(look.archetype);
      }
    }
    expect(seen.size).toBe(12);
  });

  it("sometimes adds a valid gradient or a code theme that matches the scheme", () => {
    const looks = Array.from({ length: 40 }, (_, roll) =>
      randomThemeSuggestions(seeded(roll / 41 + 0.02)),
    ).flat();
    const gradients = looks.filter((look) => look.gradient);
    const codeThemes = looks.filter((look) => look.codeTheme);
    expect(gradients.length).toBeGreaterThan(0);
    expect(gradients.length).toBeLessThan(looks.length / 2);
    expect(codeThemes.length).toBeGreaterThan(0);
    for (const look of codeThemes)
      expect(look.codeTheme).toBe(look.scheme === "light" ? "github" : "dracula");
    expect(looks.some((look) => look.interfaceFont || look.codeFont)).toBe(false);
  });

  it("names looks from a pool of 150 that follows the accent's colour family", () => {
    const names = Object.values(RANDOM_LOOK_NAMES).flat();
    expect(names.length).toBeGreaterThanOrEqual(150);
    expect(new Set(names).size).toBe(names.length);
    expect(lookNameFamily(210)).toBe("cool");
    expect(lookNameFamily(30)).toBe("warm");
    expect(lookNameFamily(280)).toBe("violet");
    expect(lookNameFamily(130)).toBe("green");
    expect(lookNameFamily(350)).toBe("rose");
    expect(lookNameFamily(210, true)).toBe("neutral");
  });
});

describe("suggestionSwatches", () => {
  it("returns canvas, surface, line and accent in order", () => {
    const [canvas, surface, line, accent] = suggestionSwatches({
      name: "Fern",
      hue: 140,
      saturation: 30,
      accent: "#10b981",
    });
    expect(canvas).toMatch(/^#[0-9a-f]{6}$/);
    expect(surface).toMatch(/^#[0-9a-f]{6}$/);
    expect(line).toMatch(/^#[0-9a-f]{6}$/);
    expect(accent).toBe("#10b981");
  });

  it("previews a light look on paper and a dark look on a dark canvas", () => {
    const look = { name: "Linen", hue: 35, saturation: 25, accent: "#b4441e" };
    const light = suggestionSwatches({ ...look, scheme: "light" });
    const dark = suggestionSwatches({ ...look, scheme: "dark", darkLightness: 6 });
    for (const swatch of light.slice(0, 3)) expect(luminance(swatch)).toBeGreaterThan(0.5);
    for (const swatch of dark.slice(0, 3)) expect(luminance(swatch)).toBeLessThan(0.25);
    expect(light[3]).toBe("#b4441e");
  });
});

describe("optional Appearance fields", () => {
  const base = { name: "Forest", hue: 140, saturation: 20, accent: "#22C55E" };

  it("keeps valid optional fields and clamps numbers", () => {
    const entry = normalizeThemeSuggestion({
      ...base,
      scheme: "dark",
      darkLightness: 99,
      canvas: "tinted",
      gradient: { name: "Moss", type: "radial", angle: 400, stops: ["#0B1F14", "#123323"] },
      interfaceFont: "Inter",
      codeFont: "JetBrains Mono",
      codeTheme: "dracula",
      density: "compact",
      chatWidth: "wide",
      imagePrompt: "  misty   pine forest at night ",
    });
    expect(entry).toMatchObject({
      scheme: "dark",
      darkLightness: 30,
      canvas: "tinted",
      gradient: { type: "radial", angle: 360, stops: ["#0b1f14", "#123323", "#123323"] },
      interfaceFont: "Inter",
      codeFont: "JetBrains Mono",
      codeTheme: "dracula",
      density: "compact",
      imagePrompt: "misty pine forest at night",
    });
    // Chat width is a Chat setting the owner keeps for themselves; the model may not move it.
    expect(entry).not.toHaveProperty("chatWidth");
  });

  it("drops invalid optional fields without dropping the theme", () => {
    const entry = normalizeThemeSuggestion({
      ...base,
      scheme: "sepia",
      darkLightness: "dim",
      gradient: { stops: ["red"] },
      interfaceFont: 'Evil"; color: red',
      codeFont: 42,
      density: "huge",
      imagePrompt: "   ",
    });
    expect(entry).toEqual({ ...base, accent: "#22c55e" });
  });

  it("accepts mesh gradients and filters uninstalled font families", () => {
    const entry = normalizeThemeSuggestion({
      ...base,
      gradient: {
        name: "Mesh",
        type: "mesh",
        angle: 120,
        stops: ["#101820", "#203040", "#304050"],
      },
      interfaceFont: "GhostFont",
      codeFont: "JetBrains Mono",
      typography: { terminalFont: "MissingMono", codeSize: 14 },
    })!;
    expect(entry.gradient?.type).toBe("mesh");
    const filtered = filterSuggestionInstalledFonts(entry, {
      all: ["Inter", "JetBrains Mono"],
      monospace: ["JetBrains Mono"],
    });
    expect(filtered.interfaceFont).toBeUndefined();
    expect(filtered.codeFont).toBe("JetBrains Mono");
    expect(filtered.typography).toEqual({ codeSize: 14 });
  });
});
