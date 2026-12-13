import { dot, type EdgePattern, type Ink } from "./types";

const SQRT3 = Math.sqrt(3);
const HALF_SQRT3 = SQRT3 * 0.5;
const HEX_AREA_FACTOR = 1.5 * SQRT3;
const TARGET_CELLS = 115;

export const hive: EdgePattern = (ctx, w, h, time, content, accent, strength, tile) => {
  const radius = Math.max(tile ? 16 : 14, Math.sqrt((w * h) / (TARGET_CELLS * HEX_AREA_FACTOR)));
  const dx = radius * 1.5;
  const dy = radius * SQRT3;
  const gap = radius * 0.105;
  const innerRadius = radius - gap;
  const halfInnerH = innerRadius * HALF_SQRT3;

  // Center symmetrically in square picker tiles; anchor at outer screen edge in chat margins.
  const x0 = tile ? w * 0.5 : 0;
  const y0 = h * 0.5;
  const iMin = Math.ceil((-innerRadius - x0) / dx);
  const iMax = Math.floor((w + innerRadius - x0) / dx);

  ctx.lineWidth = tile ? 1.6 : Math.min(1.65, radius * 0.09);
  ctx.strokeStyle = content;
  let fillInk: Ink | null = null;

  for (let i = iMin; i <= iMax; i++) {
    const x = x0 + i * dx;
    const colOffset = (i & 1) * 0.5;
    const jMin = Math.ceil((-halfInnerH - y0) / dy - colOffset);
    const jMax = Math.floor((h + halfInnerH - y0) / dy - colOffset);
    const nx = x / radius;

    for (let j = jMin; j <= jMax; j++) {
      const y = y0 + (j + colOffset) * dy;
      const ny = y / radius;
      const wave =
        0.5 +
        0.24 * Math.cos(nx * 0.56 + time * 0.91) +
        0.26 * Math.sin(ny * 0.72 + nx * 0.3 - time * 0.72);
      const pulse = Math.max(0, (wave - 0.58) / 0.42);
      const cellR = innerRadius + pulse * strength * (gap * 0.28);
      const hr = cellR * 0.5;
      const hy = cellR * HALF_SQRT3;

      ctx.beginPath();
      ctx.moveTo(x + cellR, y);
      ctx.lineTo(x + hr, y + hy);
      ctx.lineTo(x - hr, y + hy);
      ctx.lineTo(x - cellR, y);
      ctx.lineTo(x - hr, y - hy);
      ctx.lineTo(x + hr, y - hy);
      ctx.closePath();

      ctx.globalAlpha = 0.17 + 0.58 * strength * pulse;
      ctx.stroke();

      if (!pulse) continue;
      if (fillInk !== accent) {
        ctx.fillStyle = accent;
        fillInk = accent;
      }
      ctx.globalAlpha = strength * pulse * pulse * 0.64;
      ctx.fill();

      if (wave > 0.77) {
        dot(ctx, x, y, radius * 0.16 * wave, content, Math.min(1, strength * 3 * (wave - 0.77)));
        fillInk = content;
      }
    }
  }
};
