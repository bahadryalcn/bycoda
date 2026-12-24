import { themePalette } from "../../../shared/theme/palette";
import { relativeLuminance } from "./accentContrast";
import { backdropStatsForLiveScene, type BackdropStats } from "./backdropAnalysis";
import {
  THEME_IMAGE_DEFAULTS,
  THEME_SUGGESTION_GUARDS,
  type ThemeChat,
  type ThemeImage,
} from "./themeSuggestionFields";
import { ensureAccentContrast, hslToHex, type ThemeSuggestion } from "./themeSuggestions";

export type CalibrationEnv = {
  effectiveScheme?: "dark" | "light";
  existingContrast?: number;
  existingAccentReadability?: "auto" | "strong";
  /** Moves surface hue toward a chromatic background image when off by >35 deg. Default true. */
  allowHueShift?: boolean;
};

export type CalibrationResult = {
  look: ThemeSuggestion;
  adjustments: string[];
  toneMismatch: boolean;
  worstBodyContrast: number;
  worstChromeContrast: number;
  stats?: BackdropStats;
};

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

const BODY_CONTRAST_TARGET = 7.0;
// Pure copy of the transcript defaults in appearancePreferences.ts so Host builds never pull Vite font assets.
const TRANSCRIPT_DEFAULTS = {
  transcriptSurface: "column",
  transcriptSurfaceOpacity: 90,
  transcriptBodyInk: 92,
  transcriptChromeInk: 78,
} as const;
const CHROME_CONTRAST_TARGET = 4.5;
const LIVE_SCENE_SURFACE_MIN = 80;
const LIVE_SCENE_INTENSITY_CAP = 50;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function mixSrgb(fromHex: string, towardHex: string, amount: number): string {
  const t = clamp(amount, 0, 1);
  const parse = (hex: string) => [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
  const a = parse(fromHex);
  const b = parse(towardHex);
  const out = a.map((v, i) => Math.round(v + (b[i]! - v) * t));
  return `#${out.map((v) => clamp(v, 0, 255).toString(16).padStart(2, "0")).join("")}`;
}

function contrastFromLuminances(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function shortestHueDelta(from: number, to: number): number {
  return ((((to - from) % 360) + 540) % 360) - 180;
}

/** Worst-case body and chrome text contrast assuming blur = 0 (streaming, live scenes, reduced transparency). */
function measureLookContrast(
  look: ThemeSuggestion,
  stats: BackdropStats | undefined,
  light: boolean,
  image?: ThemeImage,
) {
  const pure = look.canvas !== "tinted";
  const darkL = look.darkLightness ?? 4;
  const tintBase = hslToHex(look.hue, look.saturation * (light ? 0.2 : 1), light ? 98.6 : darkL);
  const canvasHex = pure ? themePalette[light ? "canvasPureLight" : "canvasPureDark"] : tintBase;
  const contentHex = hslToHex(look.hue, look.saturation * (light ? 0.35 : 1), light ? 13 : 92);
  const contrastScale = (look.interface?.contrast ?? 115) / 100;
  const bodyPct = Math.min(
    100,
    (look.chat?.bodyInk ?? TRANSCRIPT_DEFAULTS.transcriptBodyInk) * contrastScale,
  );
  const bodyHex = mixSrgb(tintBase, contentHex, bodyPct / 100);
  const hasArt = Boolean(stats);
  const chromePct = Math.max(
    look.chat?.chromeInk ?? TRANSCRIPT_DEFAULTS.transcriptChromeInk,
    hasArt ? 90 : 0,
  );
  const chromeHex = mixSrgb(tintBase, bodyHex, chromePct / 100);

  const canvasLum = relativeLuminance(canvasHex);
  const surfaceColorHex =
    look.chat?.messageColor === "neutral"
      ? themePalette[light ? "canvasPureLight" : "canvasPureDark"]
      : canvasHex;
  const surfaceColorLum = relativeLuminance(surfaceColorHex);

  let backdropLum = canvasLum;
  if (stats) {
    const worstArtLum = light ? stats.p10Luminance : stats.p90Luminance;
    const artOpacity =
      stats.kind === "image"
        ? image?.layer === false
          ? 1
          : (image?.sessionOpacity ?? THEME_IMAGE_DEFAULTS.sessionOpacity) / 100
        : stats.kind === "live"
          ? Math.min(0.8, (look.background?.liveIntensity ?? 35) / 100)
          : 0.45;
    backdropLum = canvasLum + (worstArtLum - canvasLum) * clamp(artOpacity, 0, 1);
  }

  const surfaceMode = look.chat?.surface ?? TRANSCRIPT_DEFAULTS.transcriptSurface;
  const surfaceAlpha =
    surfaceMode === "off"
      ? 0
      : (look.chat?.surfaceOpacity ?? TRANSCRIPT_DEFAULTS.transcriptSurfaceOpacity) / 100;
  const finalBgLum = backdropLum + (surfaceColorLum - backdropLum) * clamp(surfaceAlpha, 0, 1);

  return {
    bodyContrast: contrastFromLuminances(relativeLuminance(bodyHex), finalBgLum),
    chromeContrast: contrastFromLuminances(relativeLuminance(chromeHex), finalBgLum),
  };
}

/** Scrolling text sits behind the composer even when the theme has no artwork. */
export function protectComposer(look: ThemeSuggestion, busy = false): ThemeSuggestion {
  const ui = look.interface;
  if (typeof ui?.glassOpacity !== "number") return look;
  const minimum = ui.glassBlur === 0 ? 100 : busy ? 90 : 84;
  if (ui.glassOpacity >= minimum) return look;
  return { ...look, interface: { ...ui, glassOpacity: minimum } };
}

/**
 * Pure deterministic calibration and readability guard.
 * Refits image opacity/blur, chat reading surface, ink, live intensity, and optionally surface hue
 * against the real backdrop statistics, guaranteeing readable contrast even at blur 0.
 */
export function calibrateLook(
  input: ThemeSuggestion,
  explicitStats?: BackdropStats,
  env: CalibrationEnv = {},
): CalibrationResult {
  const adjustments: string[] = [];
  const light =
    input.scheme === "light" || (input.scheme !== "dark" && env.effectiveScheme === "light");
  const stats = explicitStats ?? backdropStatsForLiveScene(input.background?.liveScene);

  let hue = input.hue;
  let saturation = input.saturation;
  let darkLightness = input.darkLightness;
  const accent = ensureAccentContrast(input.accent);
  const chat: Mutable<ThemeChat> = { ...input.chat };
  const background = input.background ? { ...input.background } : undefined;
  const image: Mutable<ThemeImage> | undefined =
    stats?.kind === "image"
      ? { ...THEME_IMAGE_DEFAULTS, ...input.image }
      : input.image
        ? { ...input.image }
        : undefined;
  const ui = input.interface ? { ...input.interface } : undefined;

  // 1. Hue harmonization toward chromatic image (owner decision A4).
  if (
    stats?.kind === "image" &&
    env.allowHueShift !== false &&
    stats.dominantHue !== undefined &&
    stats.dominantChroma >= 0.14
  ) {
    const delta = shortestHueDelta(hue, stats.dominantHue);
    if (Math.abs(delta) > 35) {
      hue = Math.round((hue + delta * 0.7 + 360) % 360);
      if (saturation < 16) saturation = 18;
      adjustments.push("Harmonized surface hue toward background image colors");
    }
  }

  // 2. Tone mismatch detection (bright image on dark scheme or dark image on light scheme).
  let toneMismatch = false;
  if (stats?.kind === "image" && image) {
    toneMismatch = light
      ? stats.readingLuminance < 0.35 || stats.meanLuminance < 0.3
      : stats.readingLuminance > 0.52 || stats.meanLuminance > 0.56;
    if (toneMismatch) {
      image.layer = true;
      image.sessionOpacity = Math.min(image.sessionOpacity ?? 18, 14);
      image.emptyOpacity = Math.min(image.emptyOpacity ?? 40, 32);
      image.blur = Math.max(image.blur ?? 6, 10);
      adjustments.push(
        light
          ? "Softened dark background image for light theme readability"
          : "Dimmed bright background image for dark theme readability",
      );
    }

    // 3. Busy reading column softening.
    if (stats.readingBusyness > 0.16) {
      const targetBlur = clamp(Math.round((stats.readingBusyness - 0.12) * 80), 8, 22);
      if ((image.blur ?? 0) < targetBlur) {
        image.blur = targetBlur;
        adjustments.push("Increased image blur behind busy reading area");
      }
      if ((image.sessionOpacity ?? 18) > 24) {
        image.sessionOpacity = 24;
      }
      if (image.layer === false) {
        image.layer = true;
        adjustments.push("Enabled readability veil over detailed image");
      }
    }
  }

  // 4. Live scenes have no backdrop blur in CSS; keep chat surface opaque enough without blur.
  if (stats?.kind === "live") {
    if (chat.surface === "off" || !chat.surface) {
      chat.surface = "reply";
      adjustments.push("Enabled reply surface over live background");
    }
    if (
      (chat.surfaceOpacity ?? TRANSCRIPT_DEFAULTS.transcriptSurfaceOpacity) < LIVE_SCENE_SURFACE_MIN
    ) {
      chat.surfaceOpacity = LIVE_SCENE_SURFACE_MIN;
      adjustments.push("Raised reading surface opacity for unblurred live background");
    }
    if (chat.surfaceBlur && chat.surfaceBlur > 0) {
      chat.surfaceBlur = 0;
    }
    if (
      background?.liveIntensity !== undefined &&
      background.liveIntensity > LIVE_SCENE_INTENSITY_CAP
    ) {
      background.liveIntensity = LIVE_SCENE_INTENSITY_CAP;
      adjustments.push("Calmed live background intensity for chat legibility");
    }
  } else if (stats?.kind === "scene") {
    if (chat.surface === "off" || !chat.surface) {
      chat.surface = "reply";
      adjustments.push("Enabled reply surface over custom scene");
    }
    if ((chat.surfaceOpacity ?? TRANSCRIPT_DEFAULTS.transcriptSurfaceOpacity) < 78) {
      chat.surfaceOpacity = 78;
      adjustments.push("Raised reading surface opacity over custom scene");
    }
  }

  // 5. Preserve owner's stronger accessibility choices.
  const minContrast = Math.max(
    THEME_SUGGESTION_GUARDS.contrastMin,
    env.existingContrast ?? THEME_SUGGESTION_GUARDS.contrastMin,
  );
  const nextUi = ui ? { ...ui } : {};
  const protectedLook = protectComposer(input, (stats?.readingBusyness ?? 0) > 0.16);
  if (protectedLook !== input) {
    nextUi.glassOpacity = protectedLook.interface?.glassOpacity;
    adjustments.push("Raised panel opacity to keep the composer readable over scrolling text");
  }
  if (nextUi.contrast !== undefined && nextUi.contrast < minContrast) {
    nextUi.contrast = minContrast;
  }
  if (env.existingAccentReadability === "strong" && nextUi.accentReadability === "auto") {
    nextUi.accentReadability = "strong";
  }

  const buildCandidate = (): ThemeSuggestion => ({
    ...input,
    hue,
    saturation,
    accent,
    ...(darkLightness !== undefined ? { darkLightness } : {}),
    ...(Object.keys(nextUi).length > 0 ? { interface: nextUi } : {}),
    ...(Object.keys(chat).length > 0 ? { chat } : {}),
    ...(background ? { background } : {}),
    ...(image ? { image } : {}),
  });

  // 6. Iterative worst-case contrast guard at blur = 0.
  let metrics = measureLookContrast(buildCandidate(), stats, light, image);
  const needsContrast = () =>
    metrics.bodyContrast < BODY_CONTRAST_TARGET || metrics.chromeContrast < CHROME_CONTRAST_TARGET;

  if (stats && needsContrast()) {
    // Step 6a: Turn surface "off" into "reply"
    if (chat.surface === "off") {
      chat.surface = "reply";
      chat.surfaceOpacity = Math.max(chat.surfaceOpacity ?? 72, 72);
      adjustments.push("Added reading surface for text contrast");
      metrics = measureLookContrast(buildCandidate(), stats, light, image);
    }

    // Step 6b: Ensure readability veil is on
    if (stats.kind === "image" && image && image.layer === false && needsContrast()) {
      image.layer = true;
      adjustments.push("Enabled readability veil for text contrast");
      metrics = measureLookContrast(buildCandidate(), stats, light, image);
    }

    // Step 6c: Raise surfaceOpacity toward 94
    if (needsContrast()) {
      const startOpacity = chat.surfaceOpacity ?? TRANSCRIPT_DEFAULTS.transcriptSurfaceOpacity;
      let nextOpacity = startOpacity;
      while (nextOpacity < 94 && needsContrast()) {
        nextOpacity = Math.min(94, nextOpacity + 6);
        chat.surfaceOpacity = nextOpacity;
        metrics = measureLookContrast(buildCandidate(), stats, light, image);
      }
      if (nextOpacity > startOpacity) {
        adjustments.push(`Raised chat reading surface opacity to ${nextOpacity}%`);
      }
    }

    // Step 6d: Lower image sessionOpacity toward 8
    if (stats.kind === "image" && image && needsContrast()) {
      const startSession = image.sessionOpacity ?? THEME_IMAGE_DEFAULTS.sessionOpacity;
      let nextSession = startSession;
      while (nextSession > 8 && needsContrast()) {
        nextSession = Math.max(8, nextSession - 4);
        image.sessionOpacity = nextSession;
        metrics = measureLookContrast(buildCandidate(), stats, light, image);
      }
      if (nextSession < startSession) {
        adjustments.push(`Lowered chat image visibility to ${nextSession}%`);
      }
    }

    // Step 6e: Raise bodyInk / chromeInk
    if (needsContrast()) {
      chat.bodyInk = Math.max(chat.bodyInk ?? TRANSCRIPT_DEFAULTS.transcriptBodyInk, 98);
      chat.chromeInk = Math.max(chat.chromeInk ?? TRANSCRIPT_DEFAULTS.transcriptChromeInk, 82);
      metrics = measureLookContrast(buildCandidate(), stats, light, image);
      if (needsContrast() && !light && darkLightness !== undefined && darkLightness > 8) {
        darkLightness = 6;
        metrics = measureLookContrast(buildCandidate(), stats, light, image);
      }
      adjustments.push("Boosted chat text contrast");
    }
  }

  const finalLook = buildCandidate();
  const annotatedStats = stats
    ? {
        ...stats,
        ...(toneMismatch ? { toneMismatch: true } : {}),
        ...(adjustments.length > 0 ? { adjustments: adjustments.slice(0, 8) } : {}),
      }
    : undefined;

  return {
    look: finalLook,
    adjustments,
    toneMismatch,
    worstBodyContrast: Math.round(metrics.bodyContrast * 100) / 100,
    worstChromeContrast: Math.round(metrics.chromeContrast * 100) / 100,
    ...(annotatedStats ? { stats: annotatedStats } : {}),
  };
}

/** Compact factual summary of measured backdrop stats for the AI review/refine prompt. */
export function describeBackdropForPrompt(stats: BackdropStats): string {
  const parts = [
    `Backdrop kind: ${stats.kind}`,
    `mean luminance ${stats.meanLuminance.toFixed(2)} (p10 ${stats.p10Luminance.toFixed(2)}, p90 ${stats.p90Luminance.toFixed(2)}, reading column ${stats.readingLuminance.toFixed(2)})`,
    `reading column busyness ${stats.readingBusyness.toFixed(2)} (${stats.readingBusyness > 0.16 ? "busy" : "calm"})`,
  ];
  if (stats.dominantHue !== undefined) {
    parts.push(`dominant hue ${stats.dominantHue}deg (chroma ${stats.dominantChroma.toFixed(2)})`);
  }
  if (stats.toneMismatch) {
    parts.push("tone mismatch with scheme detected");
  }
  if (stats.adjustments?.length) {
    parts.push(`deterministic calibration already applied: ${stats.adjustments.join("; ")}`);
  }
  return parts.join("; ");
}
