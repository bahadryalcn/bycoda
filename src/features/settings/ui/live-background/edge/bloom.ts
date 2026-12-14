import { TAU, dot, type FullPanePattern } from "./types";

const RING_COUNT = 3;
const PETAL_COUNT = 12;
const RING_SCALE = [1, 0.765, 0.53] as const;
const TILE_ALPHA = [0.46, 0.62, 0.36] as const;
const PANE_ALPHA = [0.3, 0.24, 0.16] as const;

export const bloom: FullPanePattern = (
  ctx,
  width,
  height,
  time,
  content,
  accent,
  strength,
  tile,
) => {
  const cx = width * 0.5;
  const cy = tile ? height * 0.5 : height * 0.52;
  const maxRadius = tile ? Math.min(width, height) * 0.43 : Math.min(width * 0.44, height * 0.48);
  const alphas = tile ? TILE_ALPHA : PANE_ALPHA;

  ctx.lineWidth = 0.85;

  for (let ring = 0; ring < RING_COUNT; ring++) {
    const openness = 0.5 + 0.5 * Math.sin(time * 0.68 - ring * 0.85);
    const radius = maxRadius * RING_SCALE[ring] * (0.86 + 0.14 * openness);
    const petalWidth = 0.22 + openness * 0.12;
    const baseAngle = ring * (TAU / (PETAL_COUNT * 2)) + time * (ring % 2 === 1 ? -0.06 : 0.06);

    ctx.strokeStyle = ring === 1 ? accent : content;
    ctx.globalAlpha = strength * alphas[ring];
    ctx.beginPath();

    for (let i = 0; i < PETAL_COUNT; i++) {
      const angle = (i * TAU) / PETAL_COUNT + baseAngle;
      const dx = Math.cos(angle) * radius;
      const dy = Math.sin(angle) * radius;
      const sideX = -dy * petalWidth;
      const sideY = dx * petalWidth;
      const tipSideX = sideX * 0.84;
      const tipSideY = sideY * 0.84;

      ctx.moveTo(cx, cy);
      ctx.bezierCurveTo(
        cx + dx * 0.24 + sideX,
        cy + dy * 0.24 + sideY,
        cx + dx * 0.74 + tipSideX,
        cy + dy * 0.74 + tipSideY,
        cx + dx,
        cy + dy,
      );
      ctx.bezierCurveTo(
        cx + dx * 0.74 - tipSideX,
        cy + dy * 0.74 - tipSideY,
        cx + dx * 0.24 - sideX,
        cy + dy * 0.24 - sideY,
        cx,
        cy,
      );
    }

    ctx.stroke();
  }

  if (tile) {
    dot(ctx, cx, cy, 2.2, accent, strength * 0.88);
  } else {
    dot(ctx, cx, cy, 8, accent, strength * 0.14);
    dot(ctx, cx, cy, 2.5, accent, strength * 0.65);
  }
};
