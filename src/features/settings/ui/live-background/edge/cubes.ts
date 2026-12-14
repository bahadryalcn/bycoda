import { type FullPanePattern, readingCalm } from "./types";

const ISO_Y = 1 / Math.sqrt(3);
const DX_SCALE = 2.1;
const DY_SCALE = ISO_Y * 2.05;
const BASE_H_SCALE = 0.58;
const LIFT_H_SCALE = 0.72;
const SWELL_HALF_WIDTH = 0.2;
const ACCENT_LIFT_THRESHOLD = 0.45;
const TILE_CONTENT_THRESHOLD = 0.15;

// Quantized opacity ramps for zero-allocation alpha-bucket path batching.
const WIRE_ALPHAS = [0.032, 0.05, 0.086, 0.139, 0.21, 0.299, 0.406, 0.531] as const;
const FILL_ALPHAS = [0.04, 0.09, 0.15, 0.22, 0.31] as const;

let bufCap = 512;
let bufX = new Float32Array(bufCap);
let bufY = new Float32Array(bufCap);
let bufBaseY = new Float32Array(bufCap);
let bufWireBucket = new Uint8Array(bufCap);
let bufFillBucket = new Int8Array(bufCap);

function ensureCapacity(needed: number) {
  if (needed <= bufCap) return;
  let nextCap = bufCap;
  while (nextCap < needed) nextCap *= 2;
  const nextX = new Float32Array(nextCap);
  const nextY = new Float32Array(nextCap);
  const nextBaseY = new Float32Array(nextCap);
  const nextWire = new Uint8Array(nextCap);
  const nextFill = new Int8Array(nextCap);
  nextX.set(bufX);
  nextY.set(bufY);
  nextBaseY.set(bufBaseY);
  nextWire.set(bufWireBucket);
  nextFill.set(bufFillBucket);
  bufCap = nextCap;
  bufX = nextX;
  bufY = nextY;
  bufBaseY = nextBaseY;
  bufWireBucket = nextWire;
  bufFillBucket = nextFill;
}

export const cubes: FullPanePattern = (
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

  // Real 1:1 CSS-pixel scale: ~14px cubes on 120×120 picker tiles; area-bounded architectural
  // scale on chat panes so draw work stays strictly bounded and scale-invariant across viewports.
  const size = tile
    ? Math.max(12, Math.min(16, Math.min(width, height) * (14 / 120)))
    : Math.max(28, Math.sqrt((width * height) / (155 * 3.4)));

  const rx = size;
  const ry = size * ISO_Y;
  const dx = rx * DX_SCALE;
  const dy = size * DY_SCALE;
  const baseH = size * BASE_H_SCALE;
  const liftH = size * LIFT_H_SCALE;

  const originX = width * 0.5;
  const originY = height * 0.5;
  const invW = 1 / width;
  const invH = 1 / height;
  const swellCenter = 0.38 + time * 0.14;

  const rowStart = Math.floor((-ry - originY) / dy) + 1;
  const rowEnd = Math.ceil((height + baseH + liftH + ry - originY) / dy) - 1;

  let count = 0;
  let wireMask = 0;
  let accentFillMask = 0;
  let hasTileContentFill = false;

  for (let row = rowStart; row <= rowEnd; row++) {
    const baseY = originY + row * dy;
    const rowParity = row & 1;
    const stagger = rowParity * (dx * 0.5);
    const colStart = Math.floor((-rx - originX - stagger) / dx) + 1;
    const colEnd = Math.ceil((width + rx - originX - stagger) / dx) - 1;
    const normY = baseY * invH;

    for (let col = colStart; col <= colEnd; col++) {
      const x = originX + col * dx + stagger;

      // Single slow diagonal lifting swell gliding smoothly across the entire pane.
      let d = x * invW * 0.55 + normY * 0.45 - swellCenter;
      d -= Math.floor(d + 0.5);
      const ad = d < 0 ? -d : d;
      let lift = 0;
      if (ad < SWELL_HALF_WIDTH) {
        const t = 1 - ad / SWELL_HALF_WIDTH;
        const s = t * t * (3 - 2 * t);
        lift = s * s;
      }

      const y = baseY - (baseH + liftH * lift);
      if (y - ry >= height || baseY + ry <= 0) continue;

      if (count >= bufCap) ensureCapacity(count + 1);

      const calm = readingCalm(x, y, width, height, 0.14);
      // Resting wireframe opacity stays steady so non-lifted cubes remain rock-calm during replies.
      const wireAlpha =
        (tile ? 0.34 + 0.24 * lift * strength : 0.28 + 0.24 * lift * strength) * calm;
      const wb = Math.min(
        WIRE_ALPHAS.length - 1,
        Math.max(
          0,
          Math.floor(Math.sqrt(Math.max(0, (wireAlpha - 0.03) / 0.57)) * WIRE_ALPHAS.length),
        ),
      );
      wireMask |= 1 << wb;

      let fb = -1;
      if (lift > ACCENT_LIFT_THRESHOLD) {
        const crest = (lift - ACCENT_LIFT_THRESHOLD) / (1 - ACCENT_LIFT_THRESHOLD);
        const fillAlpha = (tile ? 0.16 + 0.18 * crest : 0.06 + 0.18 * crest) * strength * calm;
        fb = Math.min(
          FILL_ALPHAS.length - 1,
          Math.max(0, Math.floor((fillAlpha / 0.34) * FILL_ALPHAS.length)),
        );
        accentFillMask |= 1 << fb;
      } else if (tile && lift > TILE_CONTENT_THRESHOLD) {
        fb = -2;
        hasTileContentFill = true;
      }

      bufX[count] = x;
      bufY[count] = y;
      bufBaseY[count] = baseY;
      bufWireBucket[count] = wb;
      bufFillBucket[count] = fb;
      count++;
    }
  }

  if (count === 0) return;

  // Subtle translucent top facets on moderately raised cubes in compact square tiles.
  if (hasTileContentFill) {
    ctx.fillStyle = content;
    ctx.globalAlpha = 0.09 * strength;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      if (bufFillBucket[i] !== -2) continue;
      const x = bufX[i]!;
      const y = bufY[i]!;
      ctx.moveTo(x - rx, y);
      ctx.lineTo(x, y - ry);
      ctx.lineTo(x + rx, y);
      ctx.lineTo(x, y + ry);
    }
    ctx.fill();
  }

  // Delicate translucent accent wash on only the highest-lifted cube top diamonds (lift > 0.45).
  if (accentFillMask !== 0) {
    ctx.fillStyle = accent;
    for (let b = 0; b < FILL_ALPHAS.length; b++) {
      if ((accentFillMask & (1 << b)) === 0) continue;
      ctx.globalAlpha = FILL_ALPHAS[b]!;
      ctx.beginPath();
      for (let i = 0; i < count; i++) {
        if (bufFillBucket[i] !== b) continue;
        const x = bufX[i]!;
        const y = bufY[i]!;
        ctx.moveTo(x - rx, y);
        ctx.lineTo(x, y - ry);
        ctx.lineTo(x + rx, y);
        ctx.lineTo(x, y + ry);
      }
      ctx.fill();
    }
  }

  // Razor-sharp 30° isometric wireframe lattice (all 9 edges in 2 continuous strokes per cube).
  ctx.strokeStyle = content;
  ctx.lineWidth = tile ? 0.9 : 0.85;
  for (let b = 0; b < WIRE_ALPHAS.length; b++) {
    if ((wireMask & (1 << b)) === 0) continue;
    ctx.globalAlpha = WIRE_ALPHAS[b]!;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      if (bufWireBucket[i] !== b) continue;
      const x = bufX[i]!;
      const y = bufY[i]!;
      const baseY = bufBaseY[i]!;
      ctx.moveTo(x, y + ry);
      ctx.lineTo(x - rx, y);
      ctx.lineTo(x, y - ry);
      ctx.lineTo(x + rx, y);
      ctx.lineTo(x + rx, baseY);
      ctx.lineTo(x, baseY + ry);
      ctx.lineTo(x - rx, baseY);
      ctx.lineTo(x - rx, y);
      ctx.moveTo(x + rx, y);
      ctx.lineTo(x, y + ry);
      ctx.lineTo(x, baseY + ry);
    }
    ctx.stroke();
  }
};
