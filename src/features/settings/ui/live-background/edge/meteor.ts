import { dot, type FullPanePattern, readingCalm, smoothstep, TAU } from "./types";

const STARS = 420;
const TILE_STARS = 26;
const TAPER_STEPS = 9;

// Every trail shares one gentle descent, like a real shower seen from one place.
const ANGLE = 0.62;
const DIR_X = -Math.cos(ANGLE);
const DIR_Y = Math.sin(ANGLE);

// Low-discrepancy steps spread the stars evenly, without clumps or a visible grid.
const R2_X = 0.7548776662466927;
const R2_Y = 0.5698402909980532;

/** Path middle as pane fractions, start phase, cycles per second, length factor, width. */
type Trail = readonly [
  x: number,
  y: number,
  phase: number,
  rate: number,
  length: number,
  w: number,
];

const PANE_TRAILS: readonly Trail[] = [
  [0.13, 0.3, 0.44, 0.066, 1, 2.6],
  [0.9, 0.26, 0.6, 0.057, 0.9, 2.3],
  [0.84, 0.72, 0.36, 0.068, 1.1, 2.8],
  [0.07, 0.74, 0.7, 0.062, 0.75, 2],
  [0.24, 0.62, 0.16, 0.053, 0.6, 1.6],
  [0.97, 0.5, 0.02, 0.059, 0.7, 1.8],
];
const TILE_TRAILS: readonly Trail[] = [
  [0.4, 0.5, 0.5, 0.05, 1.05, 3],
  [0.76, 0.72, 0.42, 0.045, 0.6, 2.2],
  [0.3, 0.22, 0.6, 0.055, 0.5, 1.8],
];

const fract = (value: number) => value - Math.floor(value);

function drawStars(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  time: number,
  content: string,
  accent: string,
  strength: number,
  tile: boolean,
) {
  const count = tile ? TILE_STARS : STARS;
  for (let i = 0; i < count; i++) {
    const x = fract((i + 1) * R2_X + 0.13) * width;
    const y = fract((i + 1) * R2_Y + 0.27) * height;
    // Cubing keeps most stars faint, so the few bright ones give the sky depth.
    const magnitude = fract(i * 0.618034) ** 3;
    const breath = 0.72 + 0.28 * Math.sin(time * 0.9 + i * 2.4);
    const calm = readingCalm(x, y, width, height, 0.2);
    const radius = (tile ? 0.6 : 0.8) + magnitude * (tile ? 0.7 : 1.5);
    const ink = i % 6 === 0 ? accent : content;
    dot(ctx, x, y, radius, ink, strength * calm * breath * (0.42 + 0.55 * magnitude));
  }
}

/**
 * A quiet night sky. A few long trails glide down the flanks at an unhurried pace; each one
 * swells in, tapers to nothing behind its head and dissolves before the next takes its place.
 */
export const meteor: FullPanePattern = (
  ctx,
  width,
  height,
  time,
  content,
  accent,
  strength,
  tile,
) => {
  if (width <= 0 || height <= 0) return;
  drawStars(ctx, width, height, time, content, accent, strength, tile);

  const minDim = Math.min(width, height);
  const reach = tile ? minDim * 0.72 : Math.min(minDim * 0.62, width * 0.7);
  const travel = reach * (tile ? 0.5 : 1.5);
  const widthScale = tile ? 1 : Math.max(1.5, minDim / 520);

  for (const [ax, ay, start, rate, lengthFactor, trailWidth] of tile ? TILE_TRAILS : PANE_TRAILS) {
    const phase = fract(start + time * rate);
    const life = smoothstep(0, 0.28, phase) * smoothstep(1, 0.66, phase);
    if (life <= 0.004) continue;
    const length = reach * lengthFactor * (0.7 + 0.3 * life);
    const offset = (phase - 0.5) * travel + length * 0.45;
    const x = ax * width + DIR_X * offset;
    const y = ay * height + DIR_Y * offset;
    const half = (trailWidth * widthScale) / 2;
    const middle = readingCalm(x - DIR_X * length * 0.4, y, width, height, 0.12);
    const alpha = strength * life * Math.min(middle, readingCalm(x, y, width, height, 0.12));

    // A wide, barely visible sliver gives the trail air around its bright core.
    ctx.fillStyle = accent;
    for (let s = 1; s <= 3; s++) {
      const glow = half * (1 + s * 1.8);
      ctx.globalAlpha = alpha * 0.055;
      ctx.beginPath();
      ctx.moveTo(x - DIR_X * length * 0.8, y - DIR_Y * length * 0.8);
      ctx.lineTo(x - DIR_Y * glow, y + DIR_X * glow);
      ctx.arc(x, y, glow, Math.PI * 1.5 - ANGLE, Math.PI / 2 - ANGLE, true);
      ctx.fill();
    }
    // Nested slivers share the head, so tone and width both build up toward it seamlessly.
    for (let s = 0; s < TAPER_STEPS; s++) {
      const tail = length * (1 - s / TAPER_STEPS) ** 1.5;
      ctx.fillStyle = s < 6 ? accent : content;
      ctx.globalAlpha = alpha * (0.2 + 0.025 * s);
      ctx.beginPath();
      ctx.moveTo(x - DIR_X * tail, y - DIR_Y * tail);
      ctx.lineTo(x - DIR_Y * half, y + DIR_X * half);
      ctx.arc(x, y, half, Math.PI * 1.5 - ANGLE, Math.PI / 2 - ANGLE, true);
      ctx.closePath();
      ctx.fill();
    }
    ctx.fillStyle = content;
    ctx.globalAlpha = alpha * 0.8;
    ctx.beginPath();
    ctx.arc(x, y, half * 1.15, 0, TAU);
    ctx.fill();
  }
};
