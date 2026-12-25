import { accentInk } from "./dotGrid";
import {
  type Loop,
  clamp01,
  mirrored,
  placeLoop,
  signedDistance,
  smoothLoop,
  smoothstep,
} from "./figureShape";
import type { LiveBackgroundPalette, LiveBackgroundScene } from "./types";

const FIGURE_HEIGHT = 3.74;
/** A person sitting cross-legged, hands resting on the knees, in head heights from the crown. */
const SEATED = smoothLoop(
  mirrored([
    [0, 0],
    [0.15, 0.02],
    [0.265, 0.1],
    [0.335, 0.23],
    [0.352, 0.39],
    [0.34, 0.55],
    [0.305, 0.7],
    [0.258, 0.82],
    [0.238, 0.92],
    [0.262, 1.02],
    [0.39, 1.12],
    [0.61, 1.21],
    [0.81, 1.34],
    [0.93, 1.5],
    [0.99, 1.73],
    [1.06, 2.03],
    [1.16, 2.33],
    [1.32, 2.6],
    [1.52, 2.82],
    [1.74, 2.96],
    [1.94, 3.12],
    [2.02, 3.32],
    [1.94, 3.52],
    [1.7, 3.64],
    [1.25, 3.71],
    [0.7, 3.74],
    [0, 3.72],
  ]),
  5,
);
/** The opening between arm and waist: the detail that makes the pose read as a body. */
const ARM_GAP = smoothLoop(
  [
    [0.75, 1.8],
    [0.83, 2.12],
    [0.93, 2.42],
    [1.08, 2.7],
    [0.98, 2.79],
    [0.83, 2.76],
    [0.73, 2.5],
    [0.71, 2.14],
  ],
  4,
);
const MAX_COARSE = 1150;
const MIN_SPACING = 20;
/** x, y, rest alpha, rest size, ripple weight, distance, wake. */
const STRIDE = 7;
/** Ripples leave the body about once per slow breath. */
const RIPPLE_SECONDS = 5.5;
const RIPPLE_CELLS = 8.5;
const LIT_FROM = 0.2;

/** A meditating figure left empty inside a halftone field. Dots gather along its outline, and slow
 * ripples leave it: near the body they keep its shape, further out they open into circles. */
export function createStillnessScene(palette: LiveBackgroundPalette): LiveBackgroundScene {
  const ink = accentInk(palette);
  let width = 0;
  let height = 0;
  let wavelength = 1;
  let boost = 1;
  let dots = new Float32Array(0);

  return {
    resize(nextWidth, nextHeight) {
      width = Math.max(0, nextWidth);
      height = Math.max(0, nextHeight);
      dots = new Float32Array(0);
      if (width < 2 || height < 2) return;
      const compact = Math.min(width, height) <= 200;
      const spacing = Math.max(
        compact ? Math.min(width, height) / 12 : MIN_SPACING,
        Math.sqrt((width * height) / MAX_COARSE),
      );
      const unit = spacing / MIN_SPACING;
      wavelength = spacing * RIPPLE_CELLS;
      boost = 1.7 * unit;

      const scale = Math.min((height * 0.66) / FIGURE_HEIGHT, (width * 0.84) / 4.04);
      const centerX = width / 2;
      const top = (height - FIGURE_HEIGHT * scale) * 0.56;
      const place = (loop: Loop) => placeLoop(loop, centerX, top, scale);
      // At thumbnail size the openings would only blur the outline.
      const gaps = compact ? [] : [ARM_GAP, ARM_GAP.map((v, i) => (i % 2 ? v : -v))];
      const loops = [SEATED, ...gaps].map(place);
      const [body] = loops;

      const next: number[] = [];
      // Beads on the outline itself keep the figure crisp at any grid size.
      const bead = Math.max(spacing * 0.3, scale * 0.045);
      for (const loop of loops) {
        let carried = 0;
        let ax = loop[loop.length - 2]!;
        let ay = loop[loop.length - 1]!;
        for (let i = 0; i < loop.length; i += 2) {
          const bx = loop[i]!;
          const by = loop[i + 1]!;
          const length = Math.hypot(bx - ax, by - ay);
          for (; carried < length; carried += bead) {
            const t = carried / length;
            const y = ay + (by - ay) * t;
            const depth = (y - top) / (FIGURE_HEIGHT * scale);
            const alpha = (0.76 - 0.22 * depth) * (loop === body ? 1 : 0.5);
            next.push(ax + (bx - ax) * t, y, alpha, 1.7 * unit, 0.5, 0, 0);
          }
          carried -= length;
          ax = bx;
          ay = by;
        }
      }

      // The field: a coarse grid everywhere, twice as fine where it meets the body.
      const step = spacing / 2;
      const cols = Math.floor(width / spacing) * 2 - 1;
      const rows = Math.floor(height / spacing) * 2 - 1;
      const startX = (width - (cols - 1) * step) / 2;
      const startY = (height - (rows - 1) * step) / 2;
      const band = spacing * 2.4;
      const reach = Math.hypot(width, height) / 2;
      for (let row = 0; row < rows; row++) {
        const y = startY + row * step;
        for (let col = 0; col < cols; col++) {
          const x = startX + col * step;
          const fine = (row | col) % 2 !== 0;
          const distance = signedDistance(loops, x, y);
          if (distance < step * 0.55 || (fine && distance > band)) continue;
          const flank = smoothstep(0.14, 0.42, Math.abs(x - centerX) / width);
          const near = Math.exp(-distance / (spacing * 1.5));
          const settle = fine ? smoothstep(band, band * 0.3, distance) : 1;
          const depth = y / height;
          next.push(
            x,
            y,
            settle * (0.1 + 0.34 * flank * (0.6 + 0.4 * depth) + 0.36 * near),
            unit * (1 + 1.9 * flank * (0.5 + 0.5 * depth) + 0.7 * near),
            settle * (0.4 + 0.6 * flank) * (1 - 0.45 * clamp01(distance / reach)),
            distance,
            clamp01(distance / reach),
          );
        }
      }
      dots = Float32Array.from(next);
    },
    draw(ctx, time, _delta, signal) {
      ctx.clearRect(0, 0, width, height);
      const presence = clamp01(signal.presence);
      if (presence === 0) return;
      const swell = 0.85 + 0.15 * clamp01(signal.energy ?? 0);
      const level = 0.3 + 0.7 * presence;
      const kindle = presence * 1.35;
      const travel = time / RIPPLE_SECONDS;
      let glowing: boolean | null = null;
      for (let i = 0; i < dots.length; i += STRIDE) {
        const reveal = smoothstep(dots[i + 6]!, dots[i + 6]! + 0.35, kindle);
        if (reveal === 0) continue;
        let phase = travel - dots[i + 5]! / wavelength;
        phase -= Math.floor(phase);
        // A broad, rounded crest: the edge takes over a second to arrive at a dot.
        const crest =
          smoothstep(0, 0.22, phase) * (1 - smoothstep(0.22, 0.95, phase)) * dots[i + 4]! * swell;
        const glow = crest > LIT_FROM && dots[i + 5]! > 0;
        if (glow !== glowing) {
          glowing = glow;
          ctx.fillStyle = glow ? ink.color : palette.content;
        }
        const size = dots[i + 3]! + crest * boost;
        ctx.globalAlpha = clamp01(
          reveal * level * (dots[i + 2]! + crest * 0.5) * (glow ? ink.gain : 1),
        );
        ctx.fillRect(dots[i]! - size / 2, dots[i + 1]! - size / 2, size, size);
      }
      ctx.globalAlpha = 1;
    },
  };
}
