import { calmReadingColumn, smoothstep, TAU, type FullPanePattern } from "./types";

/** Vertical foreshortening of the water plane. */
const TILT = 0.36;

/** Centre as pane fractions, reach factor, ring count, rings per second, start phase, weight. */
type Source = readonly [
  x: number,
  y: number,
  reach: number,
  rings: number,
  rate: number,
  phase: number,
  weight: number,
];

// Every centre lies outside the pane: a visible one would read as a target, not as water.
const PANE_SOURCES: readonly Source[] = [
  [-0.05, 0.74, 0.95, 9, 0.2, 0.2, 1],
  [1.05, 0.48, 0.85, 8, 0.17, 0.65, 1],
  [0.98, 1.04, 0.62, 5, 0.12, 0.4, 0.9],
];
const TILE_SOURCES: readonly Source[] = [
  [0.4, 0.62, 1, 4, 0.3, 0.35, 1],
  [0.92, 0.22, 0.62, 3, 0.26, 0.7, 0.75],
];

/**
 * Still water seen at a low angle. Wide ring systems spread from the flanks, pass through
 * each other and fade with distance. Each swell is a sliver between two ellipses that is
 * broad on the near side and vanishes on the far side, which gives the surface its depth.
 */
export const ripples: FullPanePattern = (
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
  const span = tile ? width * 0.62 : Math.min(width * 0.62, height * 1.05);

  for (const [fx, fy, reach, rings, rate, phase, weight] of tile ? TILE_SOURCES : PANE_SOURCES) {
    const x = fx * width;
    const y = fy * height;
    const travel = time * rate + phase;
    const radius = span * reach;
    const swell = (radius / rings) * 0.55;
    for (let i = 0; i < rings; i++) {
      // A ring is born and leaves at zero opacity, so the wrap is never visible.
      const progress = (i + travel - Math.floor(travel)) / rings;
      const fade = smoothstep(0, 0.16, progress) * (1 - progress) ** 1.2;
      const rx = radius * progress;
      const inner = Math.max(0, rx - swell * (0.35 + 0.65 * progress));
      const lean = (rx - inner) * TILT * 0.92;
      const tone = strength * weight * fade;
      // The outermost ring is the largest to paint and already below one visible step.
      if (tone < 0.012) continue;

      ctx.beginPath();
      ctx.moveTo(x + rx, y);
      ctx.ellipse(x, y, rx, rx * TILT, 0, 0, TAU);
      // One ink for all crests: color tied to the ring index would jump at the wrap.
      ctx.strokeStyle = content;
      ctx.lineWidth = tile ? 1.4 : 1.2;
      ctx.globalAlpha = tone * (tile ? 0.75 : 0.6);
      ctx.stroke();

      ctx.moveTo(x + inner, y - lean);
      ctx.ellipse(x, y - lean, inner, inner * TILT, 0, 0, TAU);
      ctx.fillStyle = accent;
      ctx.globalAlpha = tone * (tile ? 0.75 : 0.36);
      ctx.fill("evenodd");
    }
  }
  if (!tile) calmReadingColumn(ctx, width, height, 0.16);
};
