import type { EdgePattern, Ink } from "./types";

const ISO_Y = 1 / Math.sqrt(3);
const DX_SCALE = 2.15;
const DY_SCALE = ISO_Y * 2.1;
const ROW_PAD = 1.6;
const TARGET_TILE_CUBES = 54;
const TARGET_EDGE_CUBES = 48;

export const cubes: EdgePattern = (ctx, w, h, time, content, accent, strength, tile) => {
  if (w <= 0 || h <= 0) return;

  // Solve (w / (DX_SCALE * s) + 1) * (h / (DY_SCALE * s) + ROW_PAD) = budget for s
  // so every viewport aspect ratio stays full-bleed while strictly bounding draw work.
  const a = w / DX_SCALE;
  const b = h / DY_SCALE;
  const budget = tile ? TARGET_TILE_CUBES : TARGET_EDGE_CUBES;
  const denom = budget - ROW_PAD;
  const lin = ROW_PAD * a + b;
  const boundedSize = (lin + Math.sqrt(lin * lin + 4 * denom * a * b)) / (2 * denom);
  const size = Math.max(tile ? 23 : 20, boundedSize);

  const rx = size;
  const ry = size * ISO_Y;
  const dx = rx * DX_SCALE;
  const dy = size * DY_SCALE;
  const baseH = size * 0.62;
  const liftH = size * 1.32;

  // Center symmetrically in square picker tiles; anchor along the outer margin edge in chat panes.
  const originX = tile ? w * 0.5 : rx * 0.55;
  const startY = ry * 0.8;
  const maxBaseY = h + baseH + liftH + ry;
  const rowCount = Math.max(1, Math.ceil((maxBaseY - startY) / dy));

  ctx.strokeStyle = content;
  ctx.lineWidth = tile ? 1.3 : Math.min(1.3, size * 0.055);
  let activeFill: Ink | null = null;

  for (let row = 0; row < rowCount; row++) {
    const baseY = startY + row * dy;
    const rowParity = row & 1;
    const stagger = rowParity * (dx * 0.5);
    const colStart = Math.floor((-rx - originX - stagger) / dx) + 1;
    const colEnd = Math.ceil((w + rx - originX - stagger) / dx) - 1;

    for (let col = colStart; col <= colEnd; col++) {
      const waveCol = col + rowParity * 0.5;
      const lift = (0.5 + 0.5 * Math.cos(row * 0.92 + waveCol * 1.25 - time * 1.1)) ** 3;
      const pillarH = baseH + liftH * lift;
      const y = baseY - pillarH;
      if (y - ry >= h) continue;

      const x = originX + col * dx + stagger;
      const faceInk = lift > 0.62 ? accent : content;
      if (faceInk !== activeFill) {
        ctx.fillStyle = faceInk;
        activeFill = faceInk;
      }

      // Top isometric face (30° diamond): in chat panes, only raised tiles catch a translucent fill
      // so the architectural wireframe lattice stays airy and calm behind messages.
      if (tile || lift > 0.22) {
        const fillBoost = tile ? 0.15 + 0.45 * lift : ((lift - 0.22) / 0.78) * 0.46;
        ctx.globalAlpha = fillBoost * strength;
        ctx.beginPath();
        ctx.moveTo(x - rx, y);
        ctx.lineTo(x, y - ry);
        ctx.lineTo(x + rx, y);
        ctx.lineTo(x, y + ry);
        ctx.fill();
      }

      if (tile) {
        // Subtle 3-plane shading on compact square picker thumbnails.
        ctx.globalAlpha = (0.09 + 0.14 * lift) * strength;
        ctx.beginPath();
        ctx.moveTo(x - rx, y);
        ctx.lineTo(x, y + ry);
        ctx.lineTo(x, baseY + ry);
        ctx.lineTo(x - rx, baseY);
        ctx.fill();

        ctx.globalAlpha = (0.04 + 0.07 * lift) * strength;
        ctx.beginPath();
        ctx.moveTo(x, y + ry);
        ctx.lineTo(x + rx, y);
        ctx.lineTo(x + rx, baseY);
        ctx.lineTo(x, baseY + ry);
        ctx.fill();
      }

      // Crisp isometric wireframe (top diamond + lower silhouette + center ridge).
      ctx.globalAlpha = tile ? (0.36 + 0.24 * lift) * strength : 0.34 + 0.26 * lift * strength;
      ctx.beginPath();
      ctx.moveTo(x - rx, y);
      ctx.lineTo(x, y - ry);
      ctx.lineTo(x + rx, y);
      ctx.lineTo(x, y + ry);
      ctx.closePath();
      ctx.moveTo(x - rx, y);
      ctx.lineTo(x - rx, baseY);
      ctx.lineTo(x, baseY + ry);
      ctx.lineTo(x + rx, baseY);
      ctx.lineTo(x + rx, y);
      ctx.moveTo(x, y + ry);
      ctx.lineTo(x, baseY + ry);
      ctx.stroke();
    }
  }
};
