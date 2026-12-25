import { seeded } from "./still";
import { type FullPanePattern, readingCalm, TAU } from "./types";

/**
 * Two loose flocks on each flank, crossing the pane on long rising curves. Nearer birds are
 * larger and clearer. They mostly glide: a few slow wing beats, then still wings again.
 */
interface Flock {
  readonly right: boolean;
  /** Where on its crossing the flock starts, 0..1. */
  readonly start: number;
  readonly span: number;
  readonly opacity: number;
  /** Seconds of phase for one crossing: distant birds seem slower. */
  readonly crossing: number;
}

const FLOCKS: readonly Flock[] = [
  { right: false, start: 0.1, span: 11, opacity: 0.45, crossing: 120 },
  { right: true, start: 0.6, span: 11, opacity: 0.45, crossing: 120 },
  { right: false, start: 0.5, span: 23, opacity: 0.85, crossing: 84 },
  { right: true, start: 0.28, span: 23, opacity: 0.85, crossing: 84 },
];
const BIRDS = 11;
/** Row and side of each bird in the tile's small formation. */
const TILE_BIRDS = [
  [0.66, 0.3, 21],
  [0.36, 0.4, 15],
  [0.76, 0.62, 14],
  [0.44, 0.72, 11],
] as const;

const fract = (value: number) => value - Math.floor(value);

/**
 * One bird, seen from below and to the side. The wings are a real pair in space: forward, sideways
 * and up project to the screen, so turning and beating change both outlines the way they should.
 */
function bird(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  heading: number,
  span: number,
  lift: number,
) {
  const fx = Math.cos(heading) * span;
  const fy = Math.sin(heading) * span;
  const rise = Math.sin(lift) * 0.75 * span;
  const reach = Math.cos(lift);
  /** `up` is the share of the wing's lift at this point. */
  const px = (forward: number, side: number) => x + fx * forward - fy * side * reach;
  const py = (forward: number, side: number, up: number) =>
    y + fy * forward + fx * side * reach - rise * up;

  ctx.moveTo(px(0.36, 0), py(0.36, 0, 0));
  // Leading edge to the wingtip, the hollow trailing edge back, then the tail and the other wing.
  ctx.bezierCurveTo(
    px(0.2, 0.1),
    py(0.2, 0.1, 0),
    px(0.3, 0.52),
    py(0.3, 0.52, 0.85),
    px(-0.26, 1),
    py(-0.26, 1, 1),
  );
  ctx.bezierCurveTo(
    px(0.08, 0.6),
    py(0.08, 0.6, 0.8),
    px(0.02, 0.2),
    py(0.02, 0.2, 0.15),
    px(-0.14, 0.06),
    py(-0.14, 0.06, 0),
  );
  ctx.lineTo(px(-0.46, 0.09), py(-0.46, 0.09, 0));
  ctx.lineTo(px(-0.4, 0), py(-0.4, 0, 0));
  ctx.lineTo(px(-0.46, -0.09), py(-0.46, -0.09, 0));
  ctx.lineTo(px(-0.14, -0.06), py(-0.14, -0.06, 0));
  ctx.bezierCurveTo(
    px(0.02, -0.2),
    py(0.02, -0.2, 0.15),
    px(0.08, -0.6),
    py(0.08, -0.6, 0.8),
    px(-0.26, -1),
    py(-0.26, -1, 1),
  );
  ctx.bezierCurveTo(
    px(0.3, -0.52),
    py(0.3, -0.52, 0.85),
    px(0.2, -0.1),
    py(0.2, -0.1, 0),
    px(0.36, 0),
    py(0.36, 0, 0),
  );
}

/** Wing angle: a long glide, with a few beats eased in and out every ten seconds or so. */
function wingLift(time: number, key: number): number {
  const cycle = fract(time / (10 + 5 * seeded(key + 0.5)) + seeded(key));
  const beating = Math.sin(Math.min(1, cycle / 0.32) * Math.PI) ** 2;
  const glide = 0.32 + 0.05 * Math.sin(time * 0.4 + key);
  return glide + 0.42 * beating * Math.sin(cycle * 8 * TAU);
}

export const flock: FullPanePattern = (
  ctx,
  width,
  height,
  time,
  content,
  accent,
  strength,
  tile,
) => {
  if (tile) {
    TILE_BIRDS.forEach(([u, v, span], b) => {
      const x = width * u + 1.5 * Math.sin(time * 0.3 + b * 2);
      const y = height * v + 1.5 * Math.cos(time * 0.24 + b * 1.4);
      ctx.beginPath();
      bird(ctx, x, y, -0.95, (span * width) / 120, wingLift(time, b));
      ctx.fillStyle = b % 2 ? accent : content;
      ctx.globalAlpha = (0.95 - 0.1 * b) * strength;
      ctx.fill();
    });
    return;
  }

  const scale = Math.max(0.72, Math.min(width / 1280, height / 800));
  FLOCKS.forEach(({ right, start, span, opacity, crossing }, f) => {
    const run = fract(time / crossing + start);
    const side = right ? -1 : 1;
    // Out from the edge, along the flank, and away again: x and y of the leader's path.
    const pathX = (t: number) =>
      width * (right ? 1 : 0) + side * width * (0.2 * Math.sin(t * 2.7 + 0.1) - 0.01);
    const pathY = (t: number) => height * (1.04 - t * 1.08);
    for (let b = 0; b < BIRDS; b++) {
      const key = f * 31 + b;
      const row = Math.ceil(b / 2);
      const arm = b % 2 ? 1 : -1;
      const size = span * (0.72 + 0.5 * seeded(key + 0.2)) * scale;
      const t = run * 1.55 - 0.12 - (row * 0.038 + 0.022 * seeded(key)) * (span / 23 + 0.35);
      const heading = Math.atan2(pathY(t + 0.01) - pathY(t), pathX(t + 0.01) - pathX(t));
      const spread = arm * row * span * 1.05 * scale * (0.8 + 0.4 * seeded(key + 0.8));
      const offset = spread + 5 * scale * Math.sin(time * 0.13 + key * 1.9);
      const x = pathX(t) - Math.sin(heading) * offset;
      const y = pathY(t) + Math.cos(heading) * offset;
      ctx.beginPath();
      bird(ctx, x, y, heading, size, wingLift(time, key));
      ctx.fillStyle = b % 3 === 1 ? accent : content;
      const nearness = 0.6 + 0.4 * seeded(key + 0.2);
      ctx.globalAlpha = opacity * nearness * readingCalm(x, 0, width, height, 0.12) * strength;
      ctx.fill();
    }
  });
};
