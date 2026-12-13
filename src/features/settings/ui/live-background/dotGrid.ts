import type { LiveBackgroundPalette, LiveBackgroundScene } from "./types";

/** A precise halftone field. At rest the dot tone (size and alpha) is a fixed
 * composition: calm behind the reading column, fuller toward the side margins
 * and the lower corners, with dots growing toward the bottom for a sense of
 * depth. While the AI replies, concentric ripples rise from beneath the
 * conversation with a bright leading edge and a soft trailing decay. Every
 * per-dot term is precomputed on resize; a frame only evaluates the ripple. */
const MAX_DOTS = 1800;
const MIN_SPACING = 22;
const COMPACT_MIN_DIM = 200;
const COMPACT_MAX_DIM = 320;
const COMPACT_MIN_SPACING = 8;
const COMPACT_TARGET_CELLS = 11;
/** x, y, rest alpha, rest size, ripple weight, distance, unit dx, unit dy. */
const STRIDE = 8;
const RIPPLE_SPEED = 120; // px per second
const RIPPLE_WAVELENGTH = 230; // px between rings
const RIPPLE_DECAY = 2.6; // how fast the trail behind a ring's edge fades
const RIPPLE_RAMP = 0.07; // softened leading edge, as a fraction of a wavelength
const RIPPLE_SIZE_BOOST = 2.8;
const RIPPLE_PUSH = 7;
/** Ring dots between these crest levels carry the accent; the edge itself uses content. */
const GLOW_FROM = 0.14;
const EDGE_FROM = 0.62;

const clamp01 = (value: number) => (value < 0 ? 0 : value > 1 ? 1 : value);
const smoothstep = (edge0: number, edge1: number, value: number) => {
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};

/** Approximate perceptual lightness (0-1) of a resolved CSS color, or null. */
export function lightness(color: string): number | null {
  const numbers = color.match(/-?\d*\.?\d+(?:e-?\d+)?%?/gi);
  if (!numbers || numbers.length < 3) return null;
  const value = (token: string, scale: number) =>
    token.endsWith("%") ? parseFloat(token) / 100 : parseFloat(token) / scale;
  const lower = color.trimStart().toLowerCase();
  if (lower.startsWith("oklab") || lower.startsWith("oklch")) return clamp01(value(numbers[0]!, 1));
  let rgb: [number, number, number];
  if (lower.startsWith("rgb")) {
    rgb = [value(numbers[0]!, 255), value(numbers[1]!, 255), value(numbers[2]!, 255)];
  } else if (lower.startsWith("color(srgb")) {
    rgb = [value(numbers[0]!, 1), value(numbers[1]!, 1), value(numbers[2]!, 1)];
  } else {
    return null;
  }
  const linear = rgb.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return Math.cbrt(0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!);
}

/**
 * The ink for accent highlights. A pale accent on a light theme (or a dark one on
 * a dark theme) would read as a hole in the artwork, so highlights then fall back
 * to the content color. `gain` lifts accents whose contrast is a little lower
 * than the content's. Unknown color formats keep the accent unchanged.
 */
export function accentInk(palette: LiveBackgroundPalette): { color: string; gain: number } {
  const content = lightness(palette.content);
  const accent = lightness(palette.accent);
  if (content === null || accent === null) return { color: palette.accent, gain: 1 };
  // Content is light on dark themes and dark on light themes.
  const background = content > 0.5 ? 0.18 : 0.97;
  const ratio = Math.abs(accent - background) / Math.max(0.05, Math.abs(content - background));
  if (ratio < 0.45) return { color: palette.content, gain: 1 };
  return { color: palette.accent, gain: Math.min(1.5, 1 / Math.min(1, ratio)) };
}

export function createDotGridScene(palette: LiveBackgroundPalette): LiveBackgroundScene {
  let width = 0;
  let height = 0;
  let dots = new Float32Array(0);
  let count = 0;
  let inverseWavelength = 1 / RIPPLE_WAVELENGTH;
  let rippleSizeBoost = RIPPLE_SIZE_BOOST;
  let ripplePush = RIPPLE_PUSH;
  const ink = accentInk(palette);
  return {
    resize(w, h) {
      width = Math.max(0, w);
      height = Math.max(0, h);
      if (!width || !height) {
        dots = new Float32Array(0);
        count = 0;
        return;
      }
      const minDim = Math.min(width, height);
      const maxDim = Math.max(width, height);
      const isCompact = minDim <= COMPACT_MIN_DIM && maxDim <= COMPACT_MAX_DIM;
      const minSpacing = isCompact
        ? Math.max(COMPACT_MIN_SPACING, Math.min(MIN_SPACING, minDim / COMPACT_TARGET_CELLS))
        : MIN_SPACING;
      let step = Math.max(minSpacing, Math.sqrt((width * height) / MAX_DOTS));
      let cols = Math.max(1, Math.floor(width / step + 1e-9));
      let rows = Math.max(1, Math.floor(height / step + 1e-9));
      while (cols * rows > MAX_DOTS) {
        if (rows === 1) {
          cols = MAX_DOTS;
          step = width / cols;
          break;
        }
        if (cols === 1) {
          rows = MAX_DOTS;
          step = height / rows;
          break;
        }
        step *= Math.max(1.01, Math.sqrt((cols * rows) / MAX_DOTS));
        cols = Math.max(1, Math.floor(width / step + 1e-9));
        rows = Math.max(1, Math.floor(height / step + 1e-9));
      }
      const startX = (width - (cols - 1) * step) / 2;
      const startY = (height - (rows - 1) * step) / 2;
      count = cols * rows;
      dots = new Float32Array(count * STRIDE);

      const dotScale = Math.min(1.35, Math.max(0.75, step / MIN_SPACING));
      const rippleScale = Math.min(1, Math.max(0.42, minDim / 280));
      inverseWavelength = 1 / (RIPPLE_WAVELENGTH * rippleScale);
      rippleSizeBoost = RIPPLE_SIZE_BOOST * rippleScale * Math.min(1.2, dotScale);
      ripplePush = RIPPLE_PUSH * rippleScale;

      const centerX = width / 2;
      // The reading column sits centered; flanks stay lush on both sides.
      const column = Math.min(width * 0.28, 380);
      const rippleOriginY = height * 1.04;
      const reach = Math.max(1, Math.hypot(centerX, rippleOriginY));
      // Isotropic radius keeps lower corner pools circular at every aspect ratio.
      const poolRadius = Math.max(1, minDim * 0.78);
      for (let row = 0; row < rows; row++) {
        const y = startY + row * step;
        const depth = y / height; // 0 far (top) .. 1 near (bottom)
        const horizon = smoothstep(0, 0.32, depth);
        const dy = y - rippleOriginY;
        for (let col = 0; col < cols; col++) {
          const i = (row * cols + col) * STRIDE;
          const x = startX + col * step;
          // Two isotropic pools of tone in the lower corners give the field a focal shape.
          const left = Math.hypot(x, height - y) / poolRadius;
          const right = Math.hypot(width - x, height - y) / poolRadius;
          const pool = Math.exp(-left * left * 1.9) + Math.exp(-right * right * 1.9);
          let tone: number;
          let rippleWeight: number;
          if (isCompact) {
            // Compact thumbnails span the whole tile cleanly from top to bottom.
            const edgeX = smoothstep(0.15, 0.95, Math.abs(x - centerX) / Math.max(1, centerX));
            tone = clamp01(0.14 + 0.26 * depth + 0.32 * edgeX + 0.35 * clamp01(pool));
            rippleWeight = 0.68 + 0.32 * edgeX;
          } else {
            const side = smoothstep(column * 0.45, column * 1.15, Math.abs(x - centerX));
            const centerFloor = (0.07 + 0.05 * depth) * (0.55 + 0.45 * horizon);
            const flankLift = side * (0.48 + 0.32 * depth) * (0.78 + 0.22 * horizon);
            const cornerPool = 0.48 * clamp01(pool) * (0.75 + 0.25 * horizon);
            tone = clamp01(centerFloor + flankLift + cornerPool);
            rippleWeight = 0.45 + 0.55 * side;
          }
          const dx = x - centerX;
          const distance = Math.hypot(dx, dy);
          dots[i] = x;
          dots[i + 1] = y;
          dots[i + 2] = (isCompact ? 0.18 : 0.15) + 0.55 * tone;
          // Halftone: tone is carried mostly by dot size, like a printed screen.
          const restSize = (0.85 + 2.85 * Math.pow(tone, 1.15)) * dotScale;
          dots[i + 3] = isCompact ? Math.max(1.05, restSize) : restSize;
          // Ripples stay quieter over the text and fade as they travel outward.
          dots[i + 4] = rippleWeight * (1 - (isCompact ? 0.22 : 0.35) * (distance / reach));
          dots[i + 5] = distance;
          dots[i + 6] = dx / (distance || 1);
          dots[i + 7] = dy / (distance || 1);
        }
      }
    },
    draw(ctx, time, _delta, signal) {
      ctx.clearRect(0, 0, width, height);
      if (!count) return;
      const presence = clamp01(signal.presence);
      const energy = clamp01(signal.energy ?? 0);
      const amplitude = presence * (0.8 + 0.35 * energy);
      const travel = (time * RIPPLE_SPEED) / RIPPLE_WAVELENGTH;
      let glowing = false;
      ctx.fillStyle = palette.content;
      for (let i = 0; i < dots.length; i += STRIDE) {
        let x = dots[i]!;
        let y = dots[i + 1]!;
        let alpha = dots[i + 2]!;
        let size = dots[i + 3]!;
        let crest = 0;
        if (amplitude > 0) {
          // phase 0 sits just inside a ring's outer edge and grows toward the source.
          let phase = travel - dots[i + 5]! * inverseWavelength;
          phase -= Math.floor(phase);
          const lead = phase < RIPPLE_RAMP ? phase / RIPPLE_RAMP : 1;
          const weight = amplitude * dots[i + 4]!;
          crest = Math.exp(-RIPPLE_DECAY * phase) * lead * weight;
          // The field recedes a little so each ring's bright edge reads clearly.
          alpha = alpha * (1 - 0.45 * weight) + crest * 1.1;
          size += crest * rippleSizeBoost;
          x += dots[i + 6]! * crest * ripplePush;
          y += dots[i + 7]! * crest * ripplePush;
        }
        // Trailing ring dots glow in the accent; rest dots and the edge use content.
        const glow = crest > GLOW_FROM && crest <= EDGE_FROM;
        if (glow !== glowing) {
          glowing = glow;
          ctx.fillStyle = glow ? ink.color : palette.content;
        }
        if (glow) alpha *= ink.gain;
        ctx.globalAlpha = alpha > 1 ? 1 : alpha;
        ctx.fillRect(x - size / 2, y - size / 2, size, size);
      }
      ctx.globalAlpha = 1;
    },
  };
}
