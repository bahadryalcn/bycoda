import { hslToRgb, isHexColor, type Rgb } from "../../../shared/lib/colorUtils";
import { clamp } from "../../../shared/lib/numbers";
import { themePalette } from "../../../shared/theme/palette";
import { contrastRatio, mixInOklab } from "./accentContrast";
import { APPEARANCE_CHOICES } from "./themeRanges";

/** Source for primary UI text ink: follow the theme, force neutral ink, or tint from a custom hue. */
export const TEXT_COLOR_SOURCES = APPEARANCE_CHOICES.textColor;
export type TextColorSource = (typeof TEXT_COLOR_SOURCES)[number];

export const TEXT_COLOR_DEFAULT: TextColorSource = "theme";
/** Default custom text ink seed (semantic info blue from themePalette). */
export const TEXT_COLOR_CUSTOM_DEFAULT: string = themePalette.infoDark;
/** Minimum WCAG AA normal-text contrast enforced on both canvas and card surfaces. */
export const TEXT_INK_MIN_CONTRAST = 4.5;

export type TextInkInput = {
  source: TextColorSource;
  customColor?: string | null;
  scheme: "dark" | "light";
  canvasHex: string;
  cardHex: string;
  /** Appearance Contrast slider value (75–150, default 100). */
  contrast?: number;
};

export type ResolvedTextInk = {
  hex: string;
  contrastOnCanvas: number;
  contrastOnCard: number;
  hue: number;
  saturation: number;
};

export type TextSurfacePair = {
  canvasHex: string;
  cardHex: string;
};

export type TextSurfaces = {
  dark: TextSurfacePair;
  light: TextSurfacePair;
};

const MAX_CUSTOM_SATURATION = { dark: 72, light: 78 } as const;
const LIGHTNESS_BOUNDS = {
  dark: { limit: 98, extreme: 100, step: 1 },
  light: { limit: 4, extreme: 0, step: -1 },
} as const;

function rgbToHex({ r, g, b }: Rgb): string {
  return `#${[r, g, b]
    .map((channel) =>
      Math.round(clamp(channel, 0, 255))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

function hslToHex(hue: number, saturation: number, lightness: number): string {
  return rgbToHex(hslToRgb(hue, saturation, lightness));
}

function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const r = Number.parseInt(hex.slice(1, 3), 16) / 255;
  const g = Number.parseInt(hex.slice(3, 5), 16) / 255;
  const b = Number.parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (delta !== 0) {
    s = delta / (1 - Math.abs(2 * l - 1));
    if (max === r) h = ((g - b) / delta) % 6;
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: s * 100, l: l * 100 };
}

/** Validates and normalizes a custom text color hex, falling back to `#3b82f6`. */
export function normalizeTextColorCustom(
  value: unknown,
  fallback: string = TEXT_COLOR_CUSTOM_DEFAULT,
): string {
  if (typeof value === "string" && isHexColor(value.trim())) return value.trim().toLowerCase();
  return isHexColor(fallback) ? fallback.toLowerCase() : TEXT_COLOR_CUSTOM_DEFAULT;
}

function normalizeSurfaceHex(value: string, fallback: string): string {
  return isHexColor(value) ? value.toLowerCase() : fallback;
}

/** Match the neutral lift in --ui-layer-base without amplifying near-black chroma. */
export function darkLayerBase(hue: number, saturation: number, depth: number): string {
  return hslToHex(hue, saturation * Math.min(1, depth / 4), Math.max(4, depth));
}

/**
 * Mirrors the theme canvas and worst-case card surface formulas in `src/styles/index.css` so
 * `resolveTextInk` and Appearance previews check contrast against the real rendered grounds.
 */
export function deriveThemeTextSurfaces({
  hue,
  saturation,
  darkLightness,
  canvasBackground,
  surfaceContrast = 100,
}: {
  hue: number;
  saturation: number;
  darkLightness: number;
  canvasBackground: "pure" | "tinted";
  surfaceContrast?: number;
}): TextSurfaces {
  const safeHue = ((hue % 360) + 360) % 360;
  const safeSat = clamp(saturation, 0, 100);
  const safeDarkL = clamp(darkLightness, 0, 30);
  const layerScale = clamp(surfaceContrast, 50, 200) / 100;

  const darkTintBase = hslToHex(safeHue, safeSat, safeDarkL);
  const layerBase = darkLayerBase(safeHue, safeSat, canvasBackground === "pure" ? 0 : safeDarkL);
  const darkContent = hslToHex(safeHue, safeSat, 92);
  // Mirrors `--ui-surface` (10% * layerScale over `--ui-layer-base`) in src/styles/index.css.
  const darkCard = mixInOklab(layerBase, darkContent, Math.min(0.2, 0.1 * layerScale));

  const lightTintBase = hslToHex(safeHue, safeSat * 0.2, 98.6);
  const lightContent = hslToHex(safeHue, safeSat * 0.35, 13);
  // Slightly tinted light card is the darkest light ground text sits on.
  const lightCard = mixInOklab(lightTintBase, lightContent, Math.min(0.15, 0.05 * layerScale));

  return {
    dark: {
      canvasHex: canvasBackground === "pure" ? themePalette.canvasPureDark : darkTintBase,
      cardHex: darkCard,
    },
    light: {
      canvasHex: canvasBackground === "pure" ? themePalette.canvasPureLight : lightTintBase,
      cardHex: lightCard,
    },
  };
}

function measure(
  hex: string,
  canvasHex: string,
  cardHex: string,
  hue: number,
  saturation: number,
): ResolvedTextInk {
  return {
    hex,
    contrastOnCanvas: contrastRatio(hex, canvasHex),
    contrastOnCard: contrastRatio(hex, cardHex),
    hue: saturation > 0 ? Math.round(((hue % 360) + 360) % 360) : 0,
    saturation: Math.round(clamp(saturation, 0, 100)),
  };
}

function passesContrast(result: ResolvedTextInk): boolean {
  return (
    result.contrastOnCanvas >= TEXT_INK_MIN_CONTRAST &&
    result.contrastOnCard >= TEXT_INK_MIN_CONTRAST
  );
}

function solveContrastSafeInk(
  hue: number,
  initialSaturation: number,
  initialLightness: number,
  scheme: "dark" | "light",
  canvasHex: string,
  cardHex: string,
): ResolvedTextInk {
  const { limit, extreme, step } = LIGHTNESS_BOUNDS[scheme];

  // Phase 1: push lightness monotonically toward the scheme extreme while keeping hue & chroma.
  let lightness = initialLightness;
  for (let i = 0; i <= 100; i++) {
    const candidate = measure(
      hslToHex(hue, initialSaturation, lightness),
      canvasHex,
      cardHex,
      hue,
      initialSaturation,
    );
    if (passesContrast(candidate)) return candidate;
    if (lightness === limit) break;
    lightness = step > 0 ? Math.min(limit, lightness + step) : Math.max(limit, lightness + step);
  }

  // Phase 2: monotonically relax saturation toward achromatic while advancing to the extreme.
  let saturation = initialSaturation;
  while (saturation > 0) {
    saturation = Math.max(0, saturation - 2);
    for (let l = limit; step > 0 ? l <= extreme : l >= extreme; l += step) {
      const candidate = measure(hslToHex(hue, saturation, l), canvasHex, cardHex, hue, saturation);
      if (passesContrast(candidate)) return candidate;
    }
  }

  // Phase 3: check pure scheme extreme (white for dark, black for light), else maximize worst-case.
  const preferred = measure(
    scheme === "dark" ? themePalette.solidInk : themePalette.scrim,
    canvasHex,
    cardHex,
    0,
    0,
  );
  if (passesContrast(preferred)) return preferred;
  const opposite = measure(
    scheme === "dark" ? themePalette.scrim : themePalette.solidInk,
    canvasHex,
    cardHex,
    0,
    0,
  );
  const preferredMin = Math.min(preferred.contrastOnCanvas, preferred.contrastOnCard);
  const oppositeMin = Math.min(opposite.contrastOnCanvas, opposite.contrastOnCard);
  return oppositeMin > preferredMin ? opposite : preferred;
}

/**
 * Resolves the effective primary text ink and its measured WCAG contrast against both canvas and
 * card surfaces.
 * - `"theme"` returns `null` so the stylesheet's default theme ink stays untouched.
 * - `"neutral"` forces achromatic ink (0% chroma) at scheme-owned lightness.
 * - `"custom"` extracts only hue and bounded saturation from `customColor`, keeping lightness
 *   scheme-owned and guaranteeing >= 4.5:1 contrast on both canvas and card backgrounds.
 */
export function resolveTextInk({
  source,
  customColor,
  scheme,
  canvasHex,
  cardHex,
  contrast = 100,
}: TextInkInput): ResolvedTextInk | null {
  if (source === "theme") return null;

  const safeCanvas = normalizeSurfaceHex(
    canvasHex,
    scheme === "dark" ? themePalette.canvasPureDark : themePalette.canvasPureLight,
  );
  const safeCard = normalizeSurfaceHex(
    cardHex,
    scheme === "dark"
      ? mixInOklab(themePalette.canvasPureDark, themePalette.solidInk, 0.1)
      : mixInOklab(themePalette.canvasPureLight, themePalette.scrim, 0.03),
  );
  const contrastDelta = (clamp(contrast, 75, 150) - 100) / 50;

  if (source === "neutral") {
    const baseLightness =
      scheme === "dark"
        ? clamp(92 + contrastDelta * 6, 86, 98)
        : clamp(13 - contrastDelta * 8, 5, 19);
    return solveContrastSafeInk(0, 0, Math.round(baseLightness), scheme, safeCanvas, safeCard);
  }

  const normalizedCustom = normalizeTextColorCustom(customColor);
  const { h, s } = hexToHsl(normalizedCustom);
  const isAchromatic = s < 1;
  const hue = isAchromatic ? 0 : h;
  const boundedSat = isAchromatic ? 0 : Math.min(s, MAX_CUSTOM_SATURATION[scheme]);
  const baseLightness =
    scheme === "dark"
      ? clamp(82 + contrastDelta * 8, 76, 94)
      : clamp(24 - contrastDelta * 10, 12, 30);

  return solveContrastSafeInk(
    hue,
    Math.round(boundedSat),
    Math.round(baseLightness),
    scheme,
    safeCanvas,
    safeCard,
  );
}
