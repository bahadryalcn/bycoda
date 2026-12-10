import { describe, expect, it } from "vitest";
import { contrastRatio } from "./accentContrast";
import {
  TEXT_COLOR_CUSTOM_DEFAULT,
  TEXT_COLOR_DEFAULT,
  TEXT_INK_MIN_CONTRAST,
  deriveThemeTextSurfaces,
  normalizeTextColorCustom,
  resolveTextInk,
} from "./textInk";

function isAchromaticHex(hex: string): boolean {
  const r = hex.slice(1, 3);
  const g = hex.slice(3, 5);
  const b = hex.slice(5, 7);
  return r === g && g === b;
}

describe("textInk", () => {
  it("normalizes custom text color hex values safely", () => {
    expect(TEXT_COLOR_DEFAULT).toBe("theme");
    expect(TEXT_COLOR_CUSTOM_DEFAULT).toBe("#60a5fa");
    expect(normalizeTextColorCustom("#AABBCC")).toBe("#aabbcc");
    expect(normalizeTextColorCustom("  #38BDF8  ")).toBe("#38bdf8");
    expect(normalizeTextColorCustom("rgb(0,0,0)")).toBe(TEXT_COLOR_CUSTOM_DEFAULT);
    expect(normalizeTextColorCustom("#fff")).toBe(TEXT_COLOR_CUSTOM_DEFAULT);
    expect(normalizeTextColorCustom(null, "#10b981")).toBe("#10b981");
  });

  it("returns null for theme source so default CSS theme ink stays untouched", () => {
    const surfaces = deriveThemeTextSurfaces({
      hue: 216,
      saturation: 24,
      darkLightness: 4,
      canvasBackground: "pure",
    });
    expect(
      resolveTextInk({
        source: "theme",
        customColor: "#3b82f6",
        scheme: "dark",
        ...surfaces.dark,
      }),
    ).toBeNull();
    expect(
      resolveTextInk({
        source: "theme",
        customColor: "#3b82f6",
        scheme: "light",
        ...surfaces.light,
      }),
    ).toBeNull();
  });

  it("resolves pure achromatic contrast-safe ink for neutral source in dark and light schemes", () => {
    const surfaces = deriveThemeTextSurfaces({
      hue: 280,
      saturation: 100,
      darkLightness: 16,
      canvasBackground: "tinted",
    });

    for (const scheme of ["dark", "light"] as const) {
      for (const contrast of [75, 100, 150]) {
        const result = resolveTextInk({
          source: "neutral",
          scheme,
          contrast,
          ...surfaces[scheme],
        });
        expect(result).not.toBeNull();
        expect(result!.hue).toBe(0);
        expect(result!.saturation).toBe(0);
        expect(isAchromaticHex(result!.hex)).toBe(true);
        expect(result!.contrastOnCanvas).toBeGreaterThanOrEqual(TEXT_INK_MIN_CONTRAST);
        expect(result!.contrastOnCard).toBeGreaterThanOrEqual(TEXT_INK_MIN_CONTRAST);
        expect(result!.contrastOnCanvas).toBeCloseTo(
          contrastRatio(result!.hex, surfaces[scheme].canvasHex),
          6,
        );
        expect(result!.contrastOnCard).toBeCloseTo(
          contrastRatio(result!.hex, surfaces[scheme].cardHex),
          6,
        );
      }
    }
  });

  it("enforces >= 4.5:1 WCAG AA contrast for every adversarial custom color on dark and light surfaces", () => {
    const adversarialColors = [
      "#000000",
      "#ffffff",
      "#808080",
      "#ffff00",
      "#0000ff",
      "#ff0000",
      "#22c55e",
      "#3b82f6",
      "#f59e0b",
      "#ec4899",
      "#14b8a6",
    ];
    const surfaceConfigs = [
      {
        hue: 216,
        saturation: 24,
        darkLightness: 4,
        canvasBackground: "pure" as const,
        surfaceContrast: 100,
      },
      {
        hue: 216,
        saturation: 24,
        darkLightness: 4,
        canvasBackground: "tinted" as const,
        surfaceContrast: 100,
      },
      {
        hue: 216,
        saturation: 80,
        darkLightness: 30,
        canvasBackground: "tinted" as const,
        surfaceContrast: 150,
      },
      {
        hue: 30,
        saturation: 90,
        darkLightness: 25,
        canvasBackground: "tinted" as const,
        surfaceContrast: 100,
      },
      {
        hue: 140,
        saturation: 80,
        darkLightness: 20,
        canvasBackground: "pure" as const,
        surfaceContrast: 150,
      },
    ];

    for (const config of surfaceConfigs) {
      const surfaces = deriveThemeTextSurfaces(config);
      for (const scheme of ["dark", "light"] as const) {
        for (const customColor of adversarialColors) {
          const result = resolveTextInk({
            source: "custom",
            customColor,
            scheme,
            ...surfaces[scheme],
          });
          expect(result, `${scheme} ${customColor}`).not.toBeNull();
          expect(
            result!.contrastOnCanvas,
            `${scheme} ${customColor} canvas`,
          ).toBeGreaterThanOrEqual(TEXT_INK_MIN_CONTRAST);
          expect(result!.contrastOnCard, `${scheme} ${customColor} card`).toBeGreaterThanOrEqual(
            TEXT_INK_MIN_CONTRAST,
          );
        }
      }
    }
  });

  it("extracts hue while keeping lightness scheme-owned for custom colors", () => {
    const surfaces = deriveThemeTextSurfaces({
      hue: 216,
      saturation: 24,
      darkLightness: 4,
      canvasBackground: "pure",
    });

    // Bright yellow and dark olive share hue ~60; scheme owns lightness so dark and light flip polarity.
    const darkFromYellow = resolveTextInk({
      source: "custom",
      customColor: "#ffff00",
      scheme: "dark",
      ...surfaces.dark,
    })!;
    const lightFromYellow = resolveTextInk({
      source: "custom",
      customColor: "#ffff00",
      scheme: "light",
      ...surfaces.light,
    })!;
    expect(darkFromYellow.hue).toBe(60);
    expect(lightFromYellow.hue).toBe(60);
    expect(darkFromYellow.hex).not.toBe(lightFromYellow.hex);
    expect(darkFromYellow.contrastOnCanvas).toBeGreaterThanOrEqual(TEXT_INK_MIN_CONTRAST);
    expect(lightFromYellow.contrastOnCanvas).toBeGreaterThanOrEqual(TEXT_INK_MIN_CONTRAST);
  });

  it("falls back to the default custom color when customColor is invalid", () => {
    const surfaces = deriveThemeTextSurfaces({
      hue: 216,
      saturation: 24,
      darkLightness: 4,
      canvasBackground: "pure",
    });
    const fallback = resolveTextInk({
      source: "custom",
      customColor: "not-a-color",
      scheme: "dark",
      ...surfaces.dark,
    });
    const explicit = resolveTextInk({
      source: "custom",
      customColor: TEXT_COLOR_CUSTOM_DEFAULT,
      scheme: "dark",
      ...surfaces.dark,
    });
    expect(fallback).toEqual(explicit);
  });

  it("uses pure black/white canvas when pure canvasBackground is active", () => {
    const pure = deriveThemeTextSurfaces({
      hue: 216,
      saturation: 60,
      darkLightness: 12,
      canvasBackground: "pure",
    });
    expect(pure.dark.canvasHex).toBe("#000000");
    expect(pure.light.canvasHex).toBe("#ffffff");

    const tinted = deriveThemeTextSurfaces({
      hue: 216,
      saturation: 60,
      darkLightness: 12,
      canvasBackground: "tinted",
    });
    expect(tinted.dark.canvasHex).not.toBe("#000000");
    expect(tinted.light.canvasHex).not.toBe("#ffffff");
  });

  it("picks the highest-contrast endpoint when an extreme mid-tone surface cannot reach 4.5:1", () => {
    const result = resolveTextInk({
      source: "custom",
      customColor: "#3b82f6",
      scheme: "dark",
      canvasHex: "#777777",
      cardHex: "#808080",
    });
    expect(result).not.toBeNull();
    expect(result!.saturation).toBe(0);
    expect(["#ffffff", "#000000"]).toContain(result!.hex);
  });
});
