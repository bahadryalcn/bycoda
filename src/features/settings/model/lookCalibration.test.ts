import { describe, expect, it } from "vitest";
import {
  analyzeBackdropPixels,
  backdropStatsForLiveScene,
  imageContextForLook,
  type BackdropStats,
} from "./backdropAnalysis";
import { calibrateLook, describeBackdropForPrompt } from "./lookCalibration";
import type { ThemeSuggestion } from "./themeSuggestions";

function solidPixels(r: number, g: number, b: number, width = 32, height = 18) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = 255;
  }
  return { rgba, width, height };
}

function checkerboardPixels(width = 32, height = 18) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const bright = (x + y) % 2 === 0;
      const v = bright ? 245 : 30;
      const i = (y * width + x) * 4;
      rgba[i] = v;
      rgba[i + 1] = v;
      rgba[i + 2] = v;
      rgba[i + 3] = 255;
    }
  }
  return { rgba, width, height };
}

const darkLook: ThemeSuggestion = {
  name: "Midnight",
  scheme: "dark",
  canvas: "pure",
  hue: 220,
  saturation: 24,
  accent: "#3b82f6",
  chat: {
    surface: "reply",
    surfaceOpacity: 55,
    surfaceBlur: 12,
    bodyInk: 92,
    chromeInk: 65,
  },
  image: {
    scope: "all",
    emptyOpacity: 45,
    sessionOpacity: 22,
    blur: 4,
    layer: true,
  },
};

describe("analyzeBackdropPixels", () => {
  it("measures dark calm blue image accurately", () => {
    const { rgba, width, height } = solidPixels(18, 32, 68);
    const stats = analyzeBackdropPixels(rgba, width, height);
    expect(stats.kind).toBe("image");
    expect(stats.meanLuminance).toBeLessThan(0.05);
    expect(stats.readingBusyness).toBe(0);
    expect(stats.dominantHue).toBeGreaterThanOrEqual(200);
    expect(stats.dominantHue).toBeLessThanOrEqual(240);
    expect(stats.dominantChroma).toBeGreaterThan(0.15);
  });

  it("detects high busyness on high-contrast checkerboard patterns", () => {
    const { rgba, width, height } = checkerboardPixels();
    const stats = analyzeBackdropPixels(rgba, width, height);
    expect(stats.busyness).toBeGreaterThan(0.5);
    expect(stats.readingBusyness).toBeGreaterThan(0.5);
    expect(stats.dominantHue).toBeUndefined();
  });
});

describe("calibrateLook", () => {
  it("protects the composer over text without changing the reading surface or manual preferences", () => {
    for (const [glassBlur, expected] of [
      [0, 100],
      [14, 84],
    ] as const) {
      const look = { ...darkLook, interface: { glassOpacity: 69, glassBlur, passiveText: 78 } };
      const result = calibrateLook(look);
      expect(result.look.interface).toMatchObject({
        glassOpacity: expected,
        glassBlur,
        passiveText: 78,
      });
      expect(result.look.chat?.surfaceOpacity).toBe(darkLook.chat?.surfaceOpacity);
      expect(look.interface.glassOpacity).toBe(69);
    }
  });

  it("preserves a dark calm look that already meets contrast targets", () => {
    const stats: BackdropStats = {
      kind: "image",
      meanLuminance: 0.04,
      p10Luminance: 0.01,
      p90Luminance: 0.12,
      readingLuminance: 0.04,
      busyness: 0.06,
      readingBusyness: 0.05,
      dominantHue: 222,
      dominantChroma: 0.2,
    };
    const result = calibrateLook(darkLook, stats, { effectiveScheme: "dark" });
    expect(result.toneMismatch).toBe(false);
    expect(result.adjustments).toEqual([]);
    expect(result.worstBodyContrast).toBeGreaterThanOrEqual(7);
    expect(result.look.chat?.surfaceOpacity).toBe(55);
  });

  it("dims a bright busy image on a dark scheme and guarantees blur-0 contrast", () => {
    const brightBusy: BackdropStats = {
      kind: "image",
      meanLuminance: 0.78,
      p10Luminance: 0.45,
      p90Luminance: 0.95,
      readingLuminance: 0.82,
      busyness: 0.38,
      readingBusyness: 0.35,
      dominantChroma: 0.05,
    };
    const vulnerable: ThemeSuggestion = {
      ...darkLook,
      chat: { surface: "off", surfaceOpacity: 20, surfaceBlur: 12, bodyInk: 88, chromeInk: 60 },
      image: { scope: "all", emptyOpacity: 55, sessionOpacity: 35, blur: 0, layer: false },
    };
    const result = calibrateLook(vulnerable, brightBusy, { effectiveScheme: "dark" });
    expect(result.toneMismatch).toBe(true);
    expect(result.look.image?.layer).toBe(true);
    expect(result.look.image?.sessionOpacity).toBeLessThanOrEqual(14);
    expect(result.look.image?.blur).toBeGreaterThanOrEqual(10);
    expect(result.look.chat?.surface).toBe("reply");
    expect(result.worstBodyContrast).toBeGreaterThanOrEqual(7);
    expect(result.worstChromeContrast).toBeGreaterThanOrEqual(4.5);
    expect(result.adjustments.length).toBeGreaterThan(0);
  });

  it("harmonizes theme hue toward a saturated off-hue image", () => {
    const warmImage: BackdropStats = {
      kind: "image",
      meanLuminance: 0.08,
      p10Luminance: 0.02,
      p90Luminance: 0.2,
      readingLuminance: 0.08,
      busyness: 0.08,
      readingBusyness: 0.07,
      dominantHue: 28,
      dominantChroma: 0.32,
    };
    const result = calibrateLook(darkLook, warmImage, { effectiveScheme: "dark" });
    // Moved 70% from 220 toward 28 (shortest arc passes through 360 -> ~86..330? Wait: 220 -> 360 -> 28 is +168 deg -> 220 + 117.6 = 338)
    expect(result.look.hue).not.toBe(220);
    expect(result.adjustments.some((note) => note.includes("Harmonized surface hue"))).toBe(true);
  });

  it("enforces unblurred reading surface and intensity caps on live scenes", () => {
    const liveLook: ThemeSuggestion = {
      name: "Matrix",
      scheme: "dark",
      hue: 140,
      saturation: 30,
      accent: "#22c55e",
      background: { liveScene: "code-rain", liveIntensity: 75 },
      chat: { surface: "off", surfaceOpacity: 40, surfaceBlur: 12 },
    };
    const result = calibrateLook(liveLook, backdropStatsForLiveScene("code-rain"), {
      effectiveScheme: "dark",
    });
    expect(result.look.chat?.surface).toBe("reply");
    expect(result.look.chat?.surfaceOpacity).toBeGreaterThanOrEqual(80);
    expect(result.look.chat?.surfaceBlur).toBe(0);
    expect(result.look.background?.liveIntensity).toBeLessThanOrEqual(50);
  });

  it("preserves stronger owner contrast and accent readability", () => {
    const result = calibrateLook(
      {
        ...darkLook,
        interface: { contrast: 115, accentReadability: "auto" },
      },
      undefined,
      {
        effectiveScheme: "dark",
        existingContrast: 135,
        existingAccentReadability: "strong",
      },
    );
    expect(result.look.interface?.contrast).toBe(135);
    expect(result.look.interface?.accentReadability).toBe("strong");
  });

  it("formats backdrop stats concisely for the review prompt", () => {
    const text = describeBackdropForPrompt({
      kind: "image",
      meanLuminance: 0.65,
      p10Luminance: 0.3,
      p90Luminance: 0.9,
      readingLuminance: 0.7,
      busyness: 0.25,
      readingBusyness: 0.22,
      dominantHue: 35,
      dominantChroma: 0.28,
      toneMismatch: true,
      adjustments: ["Dimmed bright background image"],
    });
    expect(text).toContain("mean luminance 0.65");
    expect(text).toContain("busy");
    expect(text).toContain("dominant hue 35deg");
    expect(text).toContain("tone mismatch");
  });
});

describe("imageContextForLook", () => {
  it("derives dark and light palette context from a look", () => {
    const darkCtx = imageContextForLook(darkLook, "dark");
    expect(darkCtx.scheme).toBe("dark");
    expect(darkCtx.canvas).toBe("#000000");
    expect(darkCtx.accent).toBe("#3b82f6");
    expect(darkCtx.palette?.length).toBeGreaterThan(0);

    const lightCtx = imageContextForLook(
      { ...darkLook, scheme: "light", canvas: "tinted" },
      "dark",
    );
    expect(lightCtx.scheme).toBe("light");
    expect(lightCtx.canvas).not.toBe("#000000");
  });
});
