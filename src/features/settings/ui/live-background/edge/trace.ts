import { clamp01, type FullPanePattern, readingCalm, TAU } from "./types";

/**
 * Normalized PCB trace specification across full `width × height` in 1:1 CSS pixels:
 * `[xFrac, startYFrac, bendYFrac, endYFrac, bendWFrac, dir, alpha, phase]`
 * - `startYFrac < 0`: anchored off the top edge (`-2`)
 * - `startYFrac > 1`: anchored off the bottom edge (`height + 2`)
 * - `0 <= startYFrac <= 1`: floating via-to-via mid-board interconnect
 * - `bendWFrac` is signed (`+` right, `-` left); `|dx| === |dy|` always enforces exact 45° miters.
 */
type TraceSpec = readonly [
  xFrac: number,
  startYFrac: number,
  bendYFrac: number,
  endYFrac: number,
  bendWFrac: number,
  dir: 1 | -1,
  alpha: number,
  phase: number,
];

/** 10 clean, non-crossing asymmetric traces framed for `120×120` picker thumbnails. */
const TILE_TRACES: readonly TraceSpec[] = [
  // Primary bottom-rising 45° mitered bus spanning left to right
  [0.08, 2, 0.42, 0.14, 0.085, -1, 0.44, 0.0],
  [0.18, 2, 0.54, 0.27, 0.085, -1, 0.34, 0.37],
  [0.3, 2, 0.62, 0.12, 0.085, -1, 0.46, 0.74],
  [0.43, 2, 0.7, 0.38, 0.085, -1, 0.35, 0.11],
  [0.57, 2, 0.78, 0.19, 0.085, -1, 0.44, 0.48],
  [0.71, 2, 0.85, 0.52, 0.075, -1, 0.36, 0.85],
  // Top-descending counter-traces tucked cleanly into open upper pockets
  [0.93, -1, 0.2, 0.68, -0.075, 1, 0.42, 0.23],
  [0.79, -1, 0.13, 0.38, -0.075, 1, 0.36, 0.61],
  [0.53, -1, 0.09, 0.26, -0.07, 1, 0.4, 0.93],
  [0.08, -1, 0.08, 0.25, 0.04, 1, 0.34, 0.56],
];

/**
 * 18 asymmetric, non-crossing traces forming one continuous full-pane PCB schematic:
 * - Left flank: dominant 5-lane bottom-rising bus + 2 upper counter-traces
 * - Center column: 4 sparse asymmetric traces softened by `readingCalm(..., 0.16)`
 * - Right flank: dominant 4-lane top-descending bus + 2 lower counter-traces + 1 floating interconnect
 */
const FULL_TRACES: readonly TraceSpec[] = [
  // Left flank (bottom-rising architectural bus)
  [0.032, 2, 0.38, 0.14, 0.036, -1, 0.44, 0.0],
  [0.084, 2, 0.5, 0.29, 0.038, -1, 0.34, 0.41],
  [0.14, 2, 0.61, 0.18, 0.04, -1, 0.46, 0.77],
  [0.202, 2, 0.73, 0.43, 0.038, -1, 0.35, 0.16],
  [0.26, 2, 0.82, 0.58, 0.036, -1, 0.4, 0.58],
  // Left flank (upper counter-traces in clear pockets)
  [0.122, -1, 0.07, 0.2, -0.028, 1, 0.34, 0.29],
  [0.278, -1, 0.11, 0.34, -0.038, 1, 0.38, 0.89],
  // Center reading column (sparse, asymmetric, whisper-calm)
  [0.355, -1, 0.09, 0.26, 0.036, 1, 0.32, 0.64],
  [0.425, 2, 0.84, 0.71, 0.038, -1, 0.34, 0.12],
  [0.562, -1, 0.12, 0.38, -0.038, 1, 0.32, 0.49],
  [0.635, 2, 0.78, 0.52, -0.038, -1, 0.34, 0.83],
  // Right flank (top-descending architectural bus)
  [0.968, -1, 0.56, 0.82, -0.036, 1, 0.45, 0.22],
  [0.914, -1, 0.42, 0.66, -0.038, 1, 0.35, 0.68],
  [0.858, -1, 0.27, 0.52, -0.04, 1, 0.44, 0.05],
  [0.796, -1, 0.16, 0.39, -0.038, 1, 0.36, 0.53],
  // Right flank (lower counter-traces + floating mid-board via interconnect)
  [0.738, 2, 0.64, 0.24, -0.038, -1, 0.42, 0.34],
  [0.814, 2, 0.84, 0.62, -0.036, -1, 0.38, 0.91],
  [0.888, 0.95, 0.88, 0.75, -0.034, -1, 0.36, 0.75],
];

const PULSE_SPEED = 0.115;
const ACTIVE_WINDOW = 0.6;
const PULSE_STEPS = 6; // 1 crisp head + 5 fading trail dots
const FLASH_WINDOW = 0.09;
const CENTER_CALM = 0.16;

function fillCircle(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  opacity: number,
) {
  ctx.globalAlpha = opacity > 1 ? 1 : opacity < 0 ? 0 : opacity;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, TAU);
  ctx.fill();
}

export const trace: FullPanePattern = (
  ctx,
  width,
  height,
  time,
  content,
  accent,
  strength,
  tile,
) => {
  const specs = tile ? TILE_TRACES : FULL_TRACES;
  const lineWidth = tile ? 0.9 : 0.95;
  const viaR = tile ? 2.0 : 2.4;
  const headR = tile ? 1.35 : 1.5;
  const haloR = tile ? 3.4 : 4.0;
  const tailR = tile ? 1.05 : 1.15;
  const trailStepFrac = tile ? 0.036 : 0.015;
  const maxDiag = Math.min(width, height) * (tile ? 0.12 : 0.075);

  // Pulses whisper softly at rest (`strength = 0.64`) and glide luminously during replies (`1.0`).
  const replyBoost = clamp01((strength - 0.64) / 0.36);
  const pulseBaseAlpha = tile ? 0.85 * strength : (0.34 + 0.66 * replyBoost) * strength;

  ctx.lineWidth = lineWidth;
  ctx.strokeStyle = content;

  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i]!;
    const xFrac = spec[0];
    const startYFrac = spec[1];
    const bendYFrac = spec[2];
    const endYFrac = spec[3];
    const bendWFrac = spec[4];
    const dir = spec[5];
    const baseAlpha = spec[6];
    const phase = spec[7];

    const x = xFrac * width;
    const hasStartVia = startYFrac >= 0 && startYFrac <= 1;
    const startY = startYFrac < 0 ? -2 : startYFrac > 1 ? height + 2 : startYFrac * height;
    const bendY = bendYFrac * height;
    const endY = endYFrac * height;
    const bendSign = bendWFrac >= 0 ? 1 : -1;

    // Enforce exact 45° diagonal (`|dx| === |dy| === bend`) strictly inside each trace's corridor.
    const maxVert = Math.abs(endY - bendY) * 0.65;
    const maxHoriz = bendSign > 0 ? Math.max(0, width - viaR - 3 - x) : Math.max(0, x - viaR - 3);
    const bend = Math.min(Math.abs(bendWFrac) * width, maxVert, maxHoriz, maxDiag);
    const bx = x + bendSign * bend;
    const by = bendY + dir * bend;
    const endViaY = endY + dir * viaR;
    const startViaY = startY - dir * viaR;

    const startYClamped = startY < 0 ? 0 : startY > height ? height : startY;
    const calm = tile
      ? 1
      : readingCalm((x + bx) * 0.5, (startYClamped + endY) * 0.5, width, height, CENTER_CALM);

    // 1. Crisp mitered PCB bus line + hollow via pad(s) in a single batched stroke
    ctx.globalAlpha = Math.min(1, baseAlpha * calm * strength);
    ctx.beginPath();
    ctx.moveTo(x, startY);
    ctx.lineTo(x, bendY);
    ctx.lineTo(bx, by);
    ctx.lineTo(bx, endY);
    ctx.moveTo(bx + viaR, endViaY);
    ctx.arc(bx, endViaY, viaR, 0, TAU);
    if (hasStartVia) {
      ctx.moveTo(x + viaR, startViaY);
      ctx.arc(x, startViaY, viaR, 0, TAU);
    }
    ctx.stroke();

    // 2. Occasional calm travelling signal pulse (scale-invariant normalized progress `u`)
    const cycle = (((time * PULSE_SPEED + phase) % 1) + 1) % 1;
    const u = cycle / ACTIVE_WINDOW;
    const endFlash = Math.max(0, 1 - Math.abs(u - 1) / FLASH_WINDOW);
    const startFlash = hasStartVia ? Math.max(0, 1 - Math.abs(u) / FLASH_WINDOW) : 0;
    const hasPulse = u <= 1 + (PULSE_STEPS - 1) * trailStepFrac;

    if (!hasPulse && endFlash <= 0.01 && startFlash <= 0.01) continue;

    const seg1 = Math.abs(bendY - startY);
    const seg2 = bend * Math.SQRT2;
    const seg3 = Math.abs(endY - by);
    const length = seg1 + seg2 + seg3;
    const pulseAlpha = pulseBaseAlpha * calm;

    ctx.fillStyle = accent;

    // Short fading accent trail (drawn back-to-front behind the head)
    if (hasPulse) {
      for (let j = PULSE_STEPS - 1; j >= 1; j--) {
        const uDot = u - j * trailStepFrac;
        if (uDot < 0 || uDot > 1) continue;
        const d = uDot * length;
        let px: number;
        let py: number;
        if (d <= seg1) {
          px = x;
          py = startY + dir * d;
        } else if (d <= seg1 + seg2) {
          const along = (d - seg1) * Math.SQRT1_2;
          px = x + bendSign * along;
          py = bendY + dir * along;
        } else {
          px = bx;
          py = by + dir * (d - seg1 - seg2);
        }
        const fade = 1 - j / PULSE_STEPS;
        fillCircle(ctx, px, py, tailR * (0.5 + 0.5 * fade), pulseAlpha * 0.78 * fade * fade);
      }
    }

    // Brief terminal/origin via pad illumination on arrival/departure
    if (endFlash > 0.01) {
      const viaCalm = tile ? 1 : readingCalm(bx, endViaY, width, height, CENTER_CALM);
      const flashAlpha = pulseBaseAlpha * viaCalm * endFlash;
      fillCircle(ctx, bx, endViaY, viaR * 1.85, flashAlpha * 0.2);
      fillCircle(ctx, bx, endViaY, viaR * 0.72, flashAlpha * 0.85);
    }
    if (startFlash > 0.01) {
      const viaCalm = tile ? 1 : readingCalm(x, startViaY, width, height, CENTER_CALM);
      const flashAlpha = pulseBaseAlpha * viaCalm * startFlash;
      fillCircle(ctx, x, startViaY, viaR * 1.85, flashAlpha * 0.2);
      fillCircle(ctx, x, startViaY, viaR * 0.72, flashAlpha * 0.85);
    }

    // Whisper-soft 4px accent glow + crisp 1.5px content pulse head
    if (u >= 0 && u <= 1) {
      const d = u * length;
      let hx: number;
      let hy: number;
      if (d <= seg1) {
        hx = x;
        hy = startY + dir * d;
      } else if (d <= seg1 + seg2) {
        const along = (d - seg1) * Math.SQRT1_2;
        hx = x + bendSign * along;
        hy = bendY + dir * along;
      } else {
        hx = bx;
        hy = by + dir * (d - seg1 - seg2);
      }
      fillCircle(ctx, hx, hy, haloR, pulseAlpha * 0.19);
      ctx.fillStyle = content;
      fillCircle(ctx, hx, hy, headR, pulseAlpha * 0.95);
    }
  }
};
