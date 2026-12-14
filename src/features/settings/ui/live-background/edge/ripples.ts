import { TAU, dot, readingCalm, type FullPanePattern } from "./types";

type Drop = readonly [nx: number, ny: number, phaseOffset: number, radiusScale: number];

const RINGS = 4;
const PERSPECTIVE_RATIO = 0.42;
const MIN_CALM = 0.22;
const RING_SPEED = 0.14;
const FALL_SPEED = RING_SPEED * RINGS;
const MIN_LINE_WIDTH = 0.55;

// Four balanced, asymmetric raindrop centers for compact square thumbnails (`tile === true`).
const TILE_DROPS: readonly Drop[] = [
  [0.29, 0.3, 0.14, 0.88],
  [0.73, 0.35, 0.61, 0.92],
  [0.34, 0.72, 0.45, 1],
  [0.71, 0.77, 0.76, 0.86],
];

// Six organically spaced raindrop centers across the full pane, biased gently toward outer
// flanks and corners so the central reading column stays tranquil and unobstructed.
const PANE_DROPS: readonly Drop[] = [
  [0.14, 0.18, 0.11, 0.9],
  [0.84, 0.25, 0.43, 0.94],
  [0.24, 0.5, 0.71, 1.02],
  [0.86, 0.6, 0.24, 0.92],
  [0.17, 0.82, 0.65, 0.96],
  [0.7, 0.85, 0.78, 0.98],
];

function fract(value: number): number {
  return value - Math.floor(value);
}

/**
 * Tranquil full-pane water surface in 1:1 CSS pixels: whisper-fine perspective ripples expanding
 * from asymmetric raindrop impacts, quietly attenuated behind the central reading column.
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

  const drops = tile ? TILE_DROPS : PANE_DROPS;
  const minDim = Math.min(width, height);
  const maxRadius = tile ? minDim * 0.34 : Math.min(minDim * 0.24, 155);
  const fallHeight = tile ? Math.min(26, maxRadius * 0.62) : Math.min(46, maxRadius * 0.46);
  const dropRadius = tile ? 1.3 : 1.6;
  const baseLineWidth = tile ? 0.95 : 1;
  const lineTaper = baseLineWidth - MIN_LINE_WIDTH;
  const ringGain = tile ? 0.88 : 0.78;
  const maxTrail = tile ? 4.5 : 6.5;

  for (let d = 0; d < drops.length; d++) {
    const drop = drops[d]!;
    const x = width * drop[0];
    const y = height * drop[1];
    const offset = drop[2];
    const poolRadius = maxRadius * drop[3];
    const calm = readingCalm(x, y, width, height, MIN_CALM);

    for (let i = 0; i < RINGS; i++) {
      const progress = fract(time * RING_SPEED + offset + i / RINGS);
      const alpha =
        strength * calm * ringGain * Math.sin(Math.PI * Math.pow(progress, 0.58)) * (1 - progress);
      if (alpha <= 0.003) continue;

      const rx = 2 + poolRadius * Math.pow(progress, 0.86);
      ctx.lineWidth = baseLineWidth - lineTaper * progress;
      ctx.strokeStyle = i % 2 === 0 ? accent : content;
      ctx.globalAlpha = alpha > 1 ? 1 : alpha;
      ctx.beginPath();
      ctx.ellipse(x, y, rx, rx * PERSPECTIVE_RATIO, 0, 0, TAU);
      ctx.stroke();
    }

    const fall = fract(time * FALL_SPEED + offset * RINGS);
    const dropY = y - fallHeight * (1 - fall * fall);
    const dropAlpha = strength * calm * Math.sin(fall * Math.PI);
    if (dropAlpha <= 0.003) continue;

    const trail = maxTrail * fall;
    const trailAlpha = dropAlpha * 0.26;
    if (trail > 0.5 && trailAlpha > 0.003) {
      ctx.lineWidth = 0.65;
      ctx.strokeStyle = accent;
      ctx.globalAlpha = trailAlpha > 1 ? 1 : trailAlpha;
      ctx.beginPath();
      ctx.moveTo(x, dropY - trail);
      ctx.lineTo(x, dropY);
      ctx.stroke();
    }

    dot(ctx, x, dropY, dropRadius, content, dropAlpha * 0.92);
  }
};
