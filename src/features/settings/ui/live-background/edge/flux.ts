import { type FullPanePattern, readingCalm, smoothstep } from "./types";

const MAX_CELLS = 1080;
const MIN_STEP = 24;
const TILE_MIN_STEP = 9.5;
const TILE_TARGET_CELLS = 11.4;

const BUCKET_COUNT = 5;
const ACCENT_BUCKET = 4;
const BUCKET_ALPHAS = [0.1, 0.21, 0.36, 0.58, 0.76] as const;

// Pre-allocated flat geometry buffers for zero per-frame heap allocations.
const segX1 = new Float32Array(MAX_CELLS);
const segY1 = new Float32Array(MAX_CELLS);
const segX2 = new Float32Array(MAX_CELLS);
const segY2 = new Float32Array(MAX_CELLS);
const segBucket = new Uint8Array(MAX_CELLS);
const bucketCounts = new Uint16Array(BUCKET_COUNT);

export const flux: FullPanePattern = (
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

  const minDim = Math.min(width, height);
  const step = tile
    ? Math.max(TILE_MIN_STEP, minDim / TILE_TARGET_CELLS)
    : Math.max(MIN_STEP, Math.sqrt((width * height) / MAX_CELLS));

  const cols = Math.max(1, Math.min(MAX_CELLS, Math.floor(width / step)));
  const rows = Math.max(1, Math.min(Math.floor(MAX_CELLS / cols), Math.floor(height / step)));
  const startX = (width - (cols - 1) * step) * 0.5;
  const startY = (height - (rows - 1) * step) * 0.5;

  const span = Math.max(1, minDim);
  const halfSpan = span * 0.5;
  const cx = tile
    ? width * (0.5 + 0.03 * Math.sin(time * 0.3))
    : width * (0.64 + 0.028 * Math.sin(time * 0.24));
  const cy = tile
    ? height * (0.5 - 0.03 * Math.cos(time * 0.26))
    : height * (0.56 - 0.028 * Math.cos(time * 0.21));

  bucketCounts.fill(0);
  let count = 0;

  for (let row = 0; row < rows; row++) {
    const y = startY + row * step;
    const v = y / height;
    const ry = y - cy;
    const dy = ry / span;

    for (let col = 0; col < cols; col++) {
      const x = startX + col * step;
      const rx = x - cx;

      let angle: number;
      let wave: number;
      let eye: number;

      if (tile) {
        const rn = Math.hypot(rx, ry) / halfSpan;
        angle = Math.atan2(ry, rx) + Math.PI * 0.5 + 0.22 + 0.26 * Math.sin(rn * 3.6 - time * 0.62);
        const crest = 0.5 + 0.5 * Math.cos(rn * 4.2 - time * 0.72 - 1.5);
        wave = crest * crest * crest;
        eye = 0.35 + 0.65 * smoothstep(0.06, 0.34, rn);
      } else {
        const u = x / width;
        const dx = rx / span;
        const r2 = dx * dx + dy * dy;
        const r = Math.sqrt(r2);
        const swirl = 0.88 / (r2 + 0.16);
        const windAngle = -0.26 + 0.22 * Math.sin(u * 2.6 + v * 1.6 - time * 0.34);
        const vx = 0.36 * Math.cos(windAngle) + swirl * (-dy - 0.14 * dx);
        const vy = 0.36 * Math.sin(windAngle) + swirl * (dx - 0.14 * dy);
        angle =
          Math.atan2(vy, vx) +
          0.22 * Math.sin(u * 3.0 - v * 2.1 - time * 0.46) +
          0.14 * Math.cos(r * 4.0 - time * 0.54);
        const phase = r * 4.2 + (dx * 0.65 - dy * 0.45) * 2.2 - time * 0.68 - 1.1;
        const crest = 0.5 + 0.5 * Math.cos(phase);
        wave = crest * crest * crest * Math.sqrt(crest);
        eye = 0.55 + 0.45 * smoothstep(0.04, 0.24, r);
      }

      const calm = tile ? 1 : readingCalm(x, y, width, height, 0.16);
      const halfLen = step * (0.21 + 0.06 * wave) * (0.65 + 0.35 * eye);
      const ox = halfLen * Math.cos(angle);
      const oy = halfLen * Math.sin(angle);

      let bucket: number;
      if (wave > 0.78 && (tile || calm > 0.48)) {
        bucket = ACCENT_BUCKET;
      } else {
        const alpha = (0.24 + 0.52 * wave) * eye * calm;
        if (alpha < 0.14) bucket = 0;
        else if (alpha < 0.27) bucket = 1;
        else if (alpha < 0.44) bucket = 2;
        else bucket = 3;
      }

      segX1[count] = x - ox;
      segY1[count] = y - oy;
      segX2[count] = x + ox;
      segY2[count] = y + oy;
      segBucket[count] = bucket;
      bucketCounts[bucket] = (bucketCounts[bucket] ?? 0) + 1;
      count++;
    }
  }

  ctx.lineWidth = tile ? 1.0 : 1.05;
  ctx.strokeStyle = content;

  for (let b = 0; b < BUCKET_COUNT; b++) {
    if (bucketCounts[b] === 0) continue;
    if (b === ACCENT_BUCKET) ctx.strokeStyle = accent;
    const baseAlpha = b === ACCENT_BUCKET && tile ? 0.86 : BUCKET_ALPHAS[b]!;
    ctx.globalAlpha = Math.min(1, baseAlpha * strength);
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      if (segBucket[i] !== b) continue;
      ctx.moveTo(segX1[i]!, segY1[i]!);
      ctx.lineTo(segX2[i]!, segY2[i]!);
    }
    ctx.stroke();
  }
};
