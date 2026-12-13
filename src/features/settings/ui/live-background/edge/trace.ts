import { TAU, dot, type EdgePattern, type Ink } from "./types";

/**
 * Normalized PCB trace specification in isotropic `[0..w] × [0..h]` space:
 * `[xFrac, startYFrac, bendYFrac, endYFrac, bendWFrac, dir, alpha, phase]`
 * - `startYFrac < 0` anchors at the top edge (`-2`)
 * - `startYFrac > 1` anchors at the bottom edge (`h + 2`)
 * - `0 <= startYFrac <= 1` draws a floating via-to-via mid-board trace
 * - `bendWFrac` is signed (`+` right, `-` left); `|dx| === |dy|` always keeps exact 45° bends.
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

const TILE_TRACES: readonly TraceSpec[] = [
  // Bottom-rising mitered PCB bus spanning x = 14..222 across the 240×240 tile.
  [0.058, 2, 0.383, 0.1, 0.092, -1, 0.44, 0.0],
  [0.163, 2, 0.5, 0.233, 0.108, -1, 0.34, 0.364],
  [0.267, 2, 0.575, 0.117, 0.092, -1, 0.46, 0.728],
  [0.371, 2, 0.658, 0.3, 0.117, -1, 0.32, 0.092],
  [0.479, 2, 0.725, 0.15, 0.1, -1, 0.45, 0.456],
  [0.588, 2, 0.792, 0.375, 0.117, -1, 0.34, 0.82],
  [0.696, 2, 0.85, 0.2, 0.1, -1, 0.44, 0.184],
  [0.808, 2, 0.892, 0.45, 0.117, -1, 0.36, 0.548],
  // Top-descending counter-traces filling the upper pockets cleanly without crossing.
  [0.942, -1, 0.142, 0.358, -0.083, 1, 0.42, 0.912],
  [0.733, -1, 0.1, 0.317, -0.092, 1, 0.35, 0.276],
  [0.508, -1, 0.083, 0.267, -0.083, 1, 0.42, 0.64],
  [0.058, -1, 0.1, 0.258, 0.046, 1, 0.36, 0.404],
];

const EDGE_TRACES: readonly TraceSpec[] = [
  // Primary bottom-rising bus anchored at h + 2 across lanes L0..L7 (0.04..0.74).
  [0.04, 2, 0.48, 0.24, 0.1, -1, 0.45, 0.0],
  [0.14, 2, 0.57, 0.1, 0.1, -1, 0.34, 0.364],
  [0.24, 2, 0.65, 0.42, 0.1, -1, 0.46, 0.728],
  [0.34, 2, 0.73, 0.22, 0.1, -1, 0.32, 0.092],
  [0.44, 2, 0.8, 0.54, 0.1, -1, 0.44, 0.456],
  [0.54, 2, 0.86, 0.36, 0.1, -1, 0.35, 0.82],
  [0.64, 2, 0.92, 0.64, 0.1, -1, 0.42, 0.184],
  // Upper top-descending bus anchored at -2 filling the upper half of tall and wide panes.
  [0.14, -1, 0.07, 0.38, -0.1, 1, 0.4, 0.548],
  [0.44, -1, 0.06, 0.33, -0.1, 1, 0.36, 0.912],
  [0.64, -1, 0.11, 0.45, -0.1, 1, 0.4, 0.276],
  [0.74, -1, 0.14, 0.48, 0.1, 1, 0.34, 0.64],
  // Mid-height via-to-via interconnect and lower-inner trace feathering into the reading band.
  [0.64, 0.21, 0.28, 0.55, 0.1, 1, 0.34, 0.404],
  [0.84, 2, 0.86, 0.56, 0.09, -1, 0.36, 0.768],
];

const PULSE_STEPS = 12;

function drawTrace(
  ctx: CanvasRenderingContext2D,
  spec: TraceSpec,
  w: number,
  h: number,
  time: number,
  content: Ink,
  accent: Ink,
  strength: number,
  viaR: number,
  haloR: number,
  headR: number,
  tailR: number,
) {
  const [xFrac, startYFrac, bendYFrac, endYFrac, bendWFrac, dir, alpha, phase] = spec;
  const x = xFrac * w;
  const hasStartVia = startYFrac >= 0 && startYFrac <= 1;
  const startY = startYFrac < 0 ? -2 : startYFrac > 1 ? h + 2 : startYFrac * h;
  const bendY = bendYFrac * h;
  const endY = endYFrac * h;
  const bendSign = bendWFrac >= 0 ? 1 : -1;

  // Enforce strict 1:1 45° diagonal (|dx| === |dy| === bend) clamped within available span.
  const maxVert = Math.max(4, Math.abs(endY - bendY) * 0.65);
  const maxHoriz = bendSign > 0 ? Math.max(4, w - 5 - x) : Math.max(4, x - 5);
  const bend = Math.min(Math.abs(bendWFrac) * w, maxVert, maxHoriz, 38);
  const bx = x + bendSign * bend;
  const by = bendY + dir * bend;

  ctx.strokeStyle = content;
  ctx.globalAlpha = alpha * strength;
  ctx.beginPath();
  ctx.moveTo(x, startY);
  ctx.lineTo(x, bendY);
  ctx.lineTo(bx, by);
  ctx.lineTo(bx, endY);
  ctx.stroke();

  const endViaY = endY + dir * viaR;
  ctx.beginPath();
  ctx.arc(bx, endViaY, viaR, 0, TAU);
  ctx.stroke();

  const startViaY = startY - dir * viaR;
  if (hasStartVia) {
    ctx.beginPath();
    ctx.arc(x, startViaY, viaR, 0, TAU);
    ctx.stroke();
  }

  const seg1 = Math.abs(bendY - startY);
  const seg2 = bend * Math.SQRT2;
  const seg3 = Math.abs(endY - by);
  const length = seg1 + seg2 + seg3;
  const cycle = (((time * 0.157 + phase) % 1) + 1) % 1;
  const head = cycle * (length + 56);

  for (let j = 0; j < PULSE_STEPS; j++) {
    const distance = head - j * 2;
    if (distance < 0 || distance > length) continue;
    let px: number;
    let py: number;
    if (distance <= seg1) {
      px = x;
      py = startY + dir * distance;
    } else if (distance <= seg1 + seg2) {
      const along = (distance - seg1) / Math.SQRT2;
      px = x + bendSign * along;
      py = bendY + dir * along;
    } else {
      px = bx;
      py = by + dir * (distance - seg1 - seg2);
    }
    if (j === 0) dot(ctx, px, py, haloR, accent, 0.2 * strength);
    dot(
      ctx,
      px,
      py,
      j === 0 ? headR : tailR,
      j === 0 ? content : accent,
      strength * (1 - j / PULSE_STEPS),
    );
  }

  const endFlash = Math.max(0, 1 - Math.abs(head - length) / 18);
  if (endFlash > 0.01) {
    dot(ctx, bx, endViaY, viaR * 0.87, accent, strength * endFlash);
  }
  if (hasStartVia) {
    const startFlash = Math.max(0, 1 - Math.abs(head) / 18);
    if (startFlash > 0.01) {
      dot(ctx, x, startViaY, viaR * 0.87, accent, strength * startFlash);
    }
  }
}

export const trace: EdgePattern = (ctx, w, h, time, content, accent, strength, tile) => {
  const specs = tile ? TILE_TRACES : EDGE_TRACES;
  const viaR = tile ? 3.2 : 3;
  const haloR = tile ? 7.4 : 6.8;
  const headR = tile ? 2.8 : 2.5;
  const tailR = tile ? 1.45 : 1.3;
  ctx.lineWidth = tile ? 1.65 : 1.3;
  for (let i = 0; i < specs.length; i++) {
    drawTrace(ctx, specs[i]!, w, h, time, content, accent, strength, viaR, haloR, headR, tailR);
  }
};
