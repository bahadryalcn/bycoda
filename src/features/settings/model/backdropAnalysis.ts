import { themePalette } from "../../../shared/theme/palette";
import type { LiveBackground } from "./liveBackground";
import { hslToHex, type ThemeSuggestion } from "./themeSuggestions";

/** Measured characteristics of a rendered background asset, used by calibration and AI review. */
export type BackdropStats = {
  kind: "image" | "live" | "scene";
  meanLuminance: number;
  p10Luminance: number;
  p90Luminance: number;
  readingLuminance: number;
  busyness: number;
  readingBusyness: number;
  dominantHue?: number;
  dominantChroma: number;
  toneMismatch?: boolean;
  adjustments?: string[];
};

/** Theme palette context passed to image generation so artwork matches the look's scheme and tone. */
export type ImageGenerationContext = {
  scheme: "dark" | "light";
  canvas: string;
  accent: string;
  palette?: string[];
};

const SAMPLE_WIDTH = 96;
const SAMPLE_HEIGHT = 54;
const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const round3 = (value: number) => Math.round(clamp01(value) * 1000) / 1000;

function srgbToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/**
 * Pure pixel analyzer for an RGBA buffer. Measures overall and reading-column luminance,
 * 10th/90th percentile luminance (worst-case bright/dark regions), local contrast busyness,
 * and dominant chromatic hue.
 */
export function analyzeBackdropPixels(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): BackdropStats {
  const count = width * height;
  if (count <= 0 || rgba.length < count * 4) {
    return {
      kind: "image",
      meanLuminance: 0.15,
      p10Luminance: 0.05,
      p90Luminance: 0.35,
      readingLuminance: 0.15,
      busyness: 0.12,
      readingBusyness: 0.12,
      dominantChroma: 0,
    };
  }

  const lum = new Float32Array(count);
  let totalLum = 0;
  let readingLum = 0;
  let readingCount = 0;
  let cosSum = 0;
  let sinSum = 0;
  let chromaWeight = 0;
  let chromaSum = 0;

  const rx0 = Math.floor(width * 0.18);
  const rx1 = Math.ceil(width * 0.88);
  const ry0 = Math.floor(height * 0.12);
  const ry1 = Math.ceil(height * 0.84);

  for (let y = 0; y < height; y++) {
    const inReadingY = y >= ry0 && y < ry1;
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const off = idx * 4;
      const r = rgba[off]!;
      const g = rgba[off + 1]!;
      const b = rgba[off + 2]!;
      const lr = srgbToLinear(r);
      const lg = srgbToLinear(g);
      const lb = srgbToLinear(b);
      const l = 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
      lum[idx] = l;
      totalLum += l;
      if (inReadingY && x >= rx0 && x < rx1) {
        readingLum += l;
        readingCount++;
      }

      const rn = r / 255;
      const gn = g / 255;
      const bn = b / 255;
      const max = Math.max(rn, gn, bn);
      const min = Math.min(rn, gn, bn);
      const chroma = max - min;
      chromaSum += chroma;
      if (chroma > 0.08) {
        let hueDeg: number;
        if (max === rn) hueDeg = (((gn - bn) / chroma) % 6) * 60;
        else if (max === gn) hueDeg = ((bn - rn) / chroma + 2) * 60;
        else hueDeg = ((rn - gn) / chroma + 4) * 60;
        const rad = (((hueDeg + 360) % 360) * Math.PI) / 180;
        // Weight mid-tone saturated pixels more strongly than near-black or near-white noise.
        const toneWeight = 1 - Math.abs(max + min - 1) * 0.6;
        const w = chroma * Math.max(0.15, toneWeight);
        cosSum += Math.cos(rad) * w;
        sinSum += Math.sin(rad) * w;
        chromaWeight += w;
      }
    }
  }

  let gradTotal = 0;
  let gradCount = 0;
  let readGradTotal = 0;
  let readGradCount = 0;
  for (let y = 0; y < height; y++) {
    const inReadingY = y >= ry0 && y < ry1;
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const current = lum[idx]!;
      const dx = x + 1 < width ? Math.abs(lum[idx + 1]! - current) : 0;
      const dy = y + 1 < height ? Math.abs(lum[idx + width]! - current) : 0;
      // Scale edge gradient so typical calm photos score ~0.04-0.12 and busy scenes score >0.18.
      const g = Math.min(1, (dx + dy) * 2.2);
      gradTotal += g;
      gradCount++;
      if (inReadingY && x >= rx0 && x < rx1) {
        readGradTotal += g;
        readGradCount++;
      }
    }
  }

  const sorted = Float32Array.from(lum).sort();
  const p10 = sorted[Math.min(count - 1, Math.floor(count * 0.1))]!;
  const p90 = sorted[Math.min(count - 1, Math.floor(count * 0.9))]!;

  const dominantChroma = round3(chromaSum / count);
  const dominantHue =
    chromaWeight > count * 0.015
      ? Math.round(((Math.atan2(sinSum, cosSum) * 180) / Math.PI + 360) % 360)
      : undefined;

  return {
    kind: "image",
    meanLuminance: round3(totalLum / count),
    p10Luminance: round3(p10),
    p90Luminance: round3(p90),
    readingLuminance: round3(readingCount > 0 ? readingLum / readingCount : totalLum / count),
    busyness: round3(gradCount > 0 ? gradTotal / gradCount : 0),
    readingBusyness: round3(readGradCount > 0 ? readGradTotal / readGradCount : 0),
    ...(dominantHue !== undefined ? { dominantHue } : {}),
    dominantChroma,
  };
}

// Edge patterns share the same fade and leave the middle third unpainted.
const edgeStats: BackdropStats = {
  kind: "live",
  meanLuminance: 0.07,
  p10Luminance: 0.02,
  p90Luminance: 0.2,
  readingLuminance: 0.05,
  busyness: 0.16,
  readingBusyness: 0.06,
  dominantChroma: 0.1,
};

/** Built-in live scene descriptors: avoids canvas pixel reads while calibrating chat legibility. */
export const LIVE_SCENE_BACKDROP_STATS: Record<Exclude<LiveBackground, "none">, BackdropStats> = {
  trace: edgeStats,
  contour: edgeStats,
  flux: edgeStats,
  orbit: edgeStats,
  hive: edgeStats,
  helix: edgeStats,
  starmap: edgeStats,
  spectrum: edgeStats,
  ripples: edgeStats,
  bloom: edgeStats,
  cubes: edgeStats,
  meteor: edgeStats,
  tide: edgeStats,
  eclipse: edgeStats,
  skyline: edgeStats,
  peaks: edgeStats,
  pines: edgeStats,
  flock: edgeStats,
  crosses: edgeStats,
  halftone: edgeStats,
  facets: edgeStats,
  threads: {
    kind: "live",
    meanLuminance: 0.08,
    p10Luminance: 0.02,
    p90Luminance: 0.22,
    readingLuminance: 0.09,
    busyness: 0.16,
    readingBusyness: 0.14,
    dominantChroma: 0.12,
  },
  silk: {
    kind: "live",
    meanLuminance: 0.11,
    p10Luminance: 0.03,
    p90Luminance: 0.26,
    readingLuminance: 0.12,
    busyness: 0.1,
    readingBusyness: 0.1,
    dominantChroma: 0.14,
  },
  "dark-veil": {
    kind: "live",
    meanLuminance: 0.07,
    p10Luminance: 0.01,
    p90Luminance: 0.2,
    readingLuminance: 0.08,
    busyness: 0.09,
    readingBusyness: 0.08,
    dominantChroma: 0.1,
  },
  "soft-aurora": {
    kind: "live",
    meanLuminance: 0.14,
    p10Luminance: 0.04,
    p90Luminance: 0.32,
    readingLuminance: 0.15,
    busyness: 0.12,
    readingBusyness: 0.11,
    dominantChroma: 0.22,
  },
  "floating-lines": {
    kind: "live",
    meanLuminance: 0.09,
    p10Luminance: 0.02,
    p90Luminance: 0.24,
    readingLuminance: 0.1,
    busyness: 0.18,
    readingBusyness: 0.17,
    dominantChroma: 0.14,
  },
  "neural-tree": {
    kind: "live",
    meanLuminance: 0.1,
    p10Luminance: 0.02,
    p90Luminance: 0.28,
    readingLuminance: 0.12,
    busyness: 0.22,
    readingBusyness: 0.2,
    dominantChroma: 0.16,
  },
  "latent-face": {
    kind: "live",
    meanLuminance: 0.11,
    p10Luminance: 0.02,
    p90Luminance: 0.3,
    readingLuminance: 0.14,
    busyness: 0.24,
    readingBusyness: 0.22,
    dominantChroma: 0.14,
  },
  "code-visage": {
    kind: "live",
    meanLuminance: 0.11,
    p10Luminance: 0.02,
    p90Luminance: 0.3,
    readingLuminance: 0.14,
    busyness: 0.25,
    readingBusyness: 0.23,
    dominantChroma: 0.14,
  },
  "serene-face": {
    kind: "live",
    meanLuminance: 0.12,
    p10Luminance: 0.03,
    p90Luminance: 0.28,
    readingLuminance: 0.14,
    busyness: 0.16,
    readingBusyness: 0.15,
    dominantChroma: 0.1,
  },
  "dot-mask": {
    kind: "live",
    meanLuminance: 0.12,
    p10Luminance: 0.02,
    p90Luminance: 0.3,
    readingLuminance: 0.15,
    busyness: 0.2,
    readingBusyness: 0.2,
    dominantChroma: 0.08,
  },
  "thought-weaver": {
    kind: "live",
    meanLuminance: 0.1,
    p10Luminance: 0.02,
    p90Luminance: 0.26,
    readingLuminance: 0.11,
    busyness: 0.2,
    readingBusyness: 0.18,
    dominantChroma: 0.16,
  },
  "ascii-mask": {
    kind: "live",
    meanLuminance: 0.12,
    p10Luminance: 0.02,
    p90Luminance: 0.32,
    readingLuminance: 0.14,
    busyness: 0.24,
    readingBusyness: 0.22,
    dominantChroma: 0.18,
  },
  "dot-grid": {
    kind: "live",
    meanLuminance: 0.08,
    p10Luminance: 0.02,
    p90Luminance: 0.22,
    readingLuminance: 0.09,
    busyness: 0.17,
    readingBusyness: 0.16,
    dominantChroma: 0.1,
  },
  "code-rain": {
    kind: "live",
    meanLuminance: 0.12,
    p10Luminance: 0.02,
    p90Luminance: 0.34,
    readingLuminance: 0.15,
    busyness: 0.28,
    readingBusyness: 0.26,
    dominantChroma: 0.2,
  },
};

/** Conservative descriptor for sandboxed HTML/WebGL scenes whose live frames cannot be read. */
export const CUSTOM_SCENE_BACKDROP_STATS: BackdropStats = {
  kind: "scene",
  meanLuminance: 0.22,
  p10Luminance: 0.04,
  p90Luminance: 0.48,
  readingLuminance: 0.24,
  busyness: 0.28,
  readingBusyness: 0.26,
  dominantChroma: 0.15,
};

export function backdropStatsForLiveScene(
  scene: LiveBackground | undefined,
): BackdropStats | undefined {
  if (!scene || scene === "none") return undefined;
  return LIVE_SCENE_BACKDROP_STATS[scene];
}

/** Derives theme palette context for image generation from a look and resolved scheme. */
export function imageContextForLook(
  look: Pick<
    ThemeSuggestion,
    "scheme" | "canvas" | "hue" | "saturation" | "darkLightness" | "accent" | "gradient"
  >,
  effectiveScheme: "dark" | "light",
): ImageGenerationContext {
  const scheme = look.scheme === "light" || look.scheme === "dark" ? look.scheme : effectiveScheme;
  const light = scheme === "light";
  const pure = look.canvas !== "tinted";
  const tintedCanvas = hslToHex(
    look.hue,
    look.saturation * (light ? 0.2 : 1),
    light ? 98.6 : (look.darkLightness ?? 4),
  );
  const canvas = pure ? themePalette[light ? "canvasPureLight" : "canvasPureDark"] : tintedCanvas;
  const palette = look.gradient?.stops
    ? [...new Set(look.gradient.stops)].slice(0, 3)
    : [
        tintedCanvas,
        hslToHex(look.hue, Math.min(100, Math.max(18, look.saturation)), light ? 84 : 18),
        look.accent.toLowerCase(),
      ];
  return {
    scheme,
    canvas: canvas.toLowerCase(),
    accent: look.accent.toLowerCase(),
    palette,
  };
}

/** Decodes a browser-accessible image URL at low resolution and computes its backdrop stats. */
export async function decodeAndAnalyzeImage(src: string): Promise<BackdropStats | null> {
  if (typeof window === "undefined" || !src || !/^(?:https?:|asset:|data:|blob:|tauri:)/i.test(src))
    return null;
  try {
    const response = await fetch(src);
    if (!response.ok) return null;
    const blob = await response.blob();
    if (typeof createImageBitmap === "function" && typeof OffscreenCanvas !== "undefined") {
      const bitmap = await createImageBitmap(blob);
      try {
        const canvas = new OffscreenCanvas(SAMPLE_WIDTH, SAMPLE_HEIGHT);
        const ctx = canvas.getContext("2d");
        if (!ctx) return null;
        ctx.drawImage(bitmap, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
        const data = ctx.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT).data;
        return analyzeBackdropPixels(data, SAMPLE_WIDTH, SAMPLE_HEIGHT);
      } finally {
        bitmap.close();
      }
    }
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("Image decode failed"));
        el.src = url;
      });
      const canvas = document.createElement("canvas");
      canvas.width = SAMPLE_WIDTH;
      canvas.height = SAMPLE_HEIGHT;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
      const data = ctx.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT).data;
      return analyzeBackdropPixels(data, SAMPLE_WIDTH, SAMPLE_HEIGHT);
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return null;
  }
}
