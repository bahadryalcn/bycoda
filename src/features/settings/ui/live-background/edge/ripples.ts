import { TAU, dot, type EdgePattern } from "./types";

const RINGS = 4;
const PERSPECTIVE_RATIO = 0.44;

// Normalized ripple centers: [nx, ny, phaseOffset, radiusScale].
const TILE_DROPS = [
  [0.24, 0.25, 0.15, 0.84],
  [0.76, 0.28, 0.62, 0.88],
  [0.48, 0.54, 0.0, 1.04],
  [0.25, 0.81, 0.44, 0.92],
  [0.77, 0.78, 0.83, 0.96],
] as const;

const MARGIN_DROPS = [
  [0.26, 0.12, 0.08, 0.88],
  [0.68, 0.27, 0.41, 0.94],
  [0.21, 0.42, 0.74, 1.02],
  [0.62, 0.58, 0.22, 0.96],
  [0.29, 0.73, 0.57, 1.04],
  [0.72, 0.88, 0.89, 0.92],
] as const;

function fract(value: number): number {
  return value - Math.floor(value);
}

export const ripples: EdgePattern = (ctx, w, h, time, content, accent, strength, tile) => {
  const drops = tile ? TILE_DROPS : MARGIN_DROPS;
  const maxRadius = Math.min(w, h) * 0.44;
  const fallHeight = Math.min(44, maxRadius * 0.58);
  const dropRadius = tile ? 3.2 : 2.5;
  const baseLineWidth = tile ? 2.4 : 2.1;
  const taperLineWidth = tile ? 1.5 : 1.3;

  for (const [nx, ny, offset, scale] of drops) {
    const x = w * nx;
    const y = h * ny;
    const poolRadius = maxRadius * scale;

    for (let i = 0; i < RINGS; i++) {
      const progress = fract(time * 0.14 + offset + i / RINGS);
      const rx = 1.5 + poolRadius * progress ** 0.88;
      ctx.beginPath();
      ctx.ellipse(x, y, rx, rx * PERSPECTIVE_RATIO, 0, 0, TAU);
      ctx.lineWidth = baseLineWidth - taperLineWidth * progress;
      ctx.strokeStyle = i % 2 ? content : accent;
      ctx.globalAlpha = strength * Math.sin(Math.PI * progress ** 0.6) * (1 - progress);
      ctx.stroke();
    }

    const fall = fract(time * 0.56 + offset * RINGS);
    const dropY = y - fallHeight * (1 - fall * fall);
    const dropAlpha = strength * Math.sin(fall * Math.PI);
    dot(ctx, x, dropY, dropRadius * 2.1, accent, dropAlpha * 0.18);
    dot(ctx, x, dropY, dropRadius, content, dropAlpha * 0.95);
  }
};
