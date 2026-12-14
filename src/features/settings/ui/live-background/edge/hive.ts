import { type FullPanePattern, readingCalm, TAU } from "./types";

const SQRT3 = Math.sqrt(3);
const HALF_SQRT3 = SQRT3 * 0.5;
const HEX_AREA_FACTOR = 1.5 * SQRT3;
const MAX_HEX = 360;
const PULSE_THRESHOLD = 0.76;
const PULSE_INV_SPAN = 1 / (1 - PULSE_THRESHOLD);
const PEAK_THRESHOLD = 0.85;
const PEAK_INV_SPAN = 1 / (1 - PEAK_THRESHOLD);
const FILL_INSET = 0.84;

// Preallocated per-frame scratch buffers to avoid heap churn on animation ticks.
let capacity = 512;
let cellX = new Float32Array(capacity);
let cellY = new Float32Array(capacity);
let cellR = new Float32Array(capacity);
let cellDotR = new Float32Array(capacity);
let strokeBucket = new Uint8Array(capacity);
let fillBucket = new Uint8Array(capacity);
let dotBucket = new Uint8Array(capacity);

const strokeAlphas = new Float32Array(7);
const fillAlphas = new Float32Array(4);
const dotAlphas = new Float32Array(3);

function ensureCapacity(needed: number) {
  if (needed <= capacity) return;
  while (capacity < needed) capacity *= 2;
  cellX = new Float32Array(capacity);
  cellY = new Float32Array(capacity);
  cellR = new Float32Array(capacity);
  cellDotR = new Float32Array(capacity);
  strokeBucket = new Uint8Array(capacity);
  fillBucket = new Uint8Array(capacity);
  dotBucket = new Uint8Array(capacity);
}

function traceHex(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  const hr = r * 0.5;
  const hy = r * HALF_SQRT3;
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + hr, y + hy);
  ctx.lineTo(x - hr, y + hy);
  ctx.lineTo(x - r, y);
  ctx.lineTo(x - hr, y - hy);
  ctx.lineTo(x + hr, y - hy);
  ctx.closePath();
}

export const hive: FullPanePattern = (
  ctx,
  width,
  height,
  time,
  content,
  accent,
  strength,
  tile,
) => {
  const minRadius = tile ? 13 : 26;
  const radius = Math.max(minRadius, Math.sqrt((width * height) / (MAX_HEX * HEX_AREA_FACTOR)));
  const dx = radius * 1.5;
  const dy = radius * SQRT3;
  const gap = radius * 0.075;
  const innerRadius = radius - gap;
  const halfInnerH = innerRadius * HALF_SQRT3;
  const breath = Math.min(gap * 0.35, 1.1) * strength;

  const x0 = width * 0.5;
  const y0 = height * 0.5;
  const iMin = Math.ceil((-innerRadius - x0) / dx);
  const iMax = Math.floor((width + innerRadius - x0) / dx);
  const cols = iMax - iMin + 1;
  const maxRows = Math.ceil((height + 2 * halfInnerH) / dy) + 2;
  ensureCapacity(cols * maxRows);

  const cosTime = time * 0.68 - 0.3;
  const sinTime = 2.17 - time * 0.54;

  let count = 0;
  let strokeMask = 0;
  let fillMask = 0;
  let dotMask = 0;

  for (let i = iMin; i <= iMax; i++) {
    const x = x0 + i * dx;
    const colOffset = (i & 1) * 0.5;
    const jMin = Math.ceil((-halfInnerH - y0) / dy - colOffset);
    const jMax = Math.floor((height + halfInnerH - y0) / dy - colOffset);
    const u = i * 1.5;
    const waveX = 0.26 * Math.cos(u * 0.44 + cosTime);
    const uSkew = u * 0.22 + sinTime;

    for (let j = jMin; j <= jMax; j++) {
      const y = y0 + (j + colOffset) * dy;
      const v = (j + colOffset) * SQRT3;
      const wave = 0.5 + waveX + 0.24 * Math.sin(v * 0.56 + uSkew);
      const calm = tile ? 1 : readingCalm(x, y, width, height, 0.14);

      cellX[count] = x;
      cellY[count] = y;

      if (wave > PULSE_THRESHOLD) {
        const pulse = (wave - PULSE_THRESHOLD) * PULSE_INV_SPAN;
        const pulseCalm = pulse * calm;
        cellR[count] = innerRadius + pulse * breath;

        const sb = pulseCalm < 0.16 ? 4 : pulseCalm < 0.48 ? 5 : 6;
        strokeBucket[count] = sb;
        strokeMask |= 1 << sb;

        const fb = pulseCalm < 0.16 ? 1 : pulseCalm < 0.48 ? 2 : 3;
        fillBucket[count] = fb;
        fillMask |= 1 << fb;

        if (wave > PEAK_THRESHOLD) {
          const peak = (wave - PEAK_THRESHOLD) * PEAK_INV_SPAN;
          const db = peak * calm < 0.28 ? 1 : 2;
          dotBucket[count] = db;
          cellDotR[count] = tile ? 1.1 + 0.4 * peak : 1.2 + 0.6 * peak;
          dotMask |= 1 << db;
        } else {
          dotBucket[count] = 0;
        }
      } else {
        cellR[count] = innerRadius;
        const sb = calm < 0.25 ? 0 : calm < 0.5 ? 1 : calm < 0.78 ? 2 : 3;
        strokeBucket[count] = sb;
        strokeMask |= 1 << sb;
        fillBucket[count] = 0;
        dotBucket[count] = 0;
      }

      count++;
    }
  }

  // Soft translucent inset accent fills beneath the crisp honeycomb wireframes.
  if (fillMask) {
    fillAlphas[1] = (tile ? 0.05 : 0.018) * strength;
    fillAlphas[2] = (tile ? 0.12 : 0.065) * strength;
    fillAlphas[3] = (tile ? 0.22 : 0.135) * strength;
    ctx.fillStyle = accent;
    for (let fb = 1; fb <= 3; fb++) {
      if (!(fillMask & (1 << fb))) continue;
      ctx.globalAlpha = fillAlphas[fb]!;
      ctx.beginPath();
      for (let k = 0; k < count; k++) {
        if (fillBucket[k] === fb) {
          traceHex(ctx, cellX[k]!, cellY[k]!, cellR[k]! * FILL_INSET);
        }
      }
      ctx.fill();
    }
  }

  // Razor-sharp CSS-pixel honeycomb hairlines (resting content mesh + accent-kissed wave rims).
  ctx.lineWidth = tile ? 0.9 : 0.85;
  strokeAlphas[0] = 0.045;
  strokeAlphas[1] = 0.095;
  strokeAlphas[2] = 0.155;
  strokeAlphas[3] = tile ? 0.24 : 0.21;
  strokeAlphas[4] = (tile ? 0.28 : 0.08) + 0.04 * strength;
  strokeAlphas[5] = (tile ? 0.38 : 0.22) + 0.14 * strength;
  strokeAlphas[6] = (tile ? 0.52 : 0.34) + 0.22 * strength;

  if (strokeMask & 0b0001111) {
    ctx.strokeStyle = content;
    for (let sb = 0; sb <= 3; sb++) {
      if (!(strokeMask & (1 << sb))) continue;
      ctx.globalAlpha = strokeAlphas[sb]!;
      ctx.beginPath();
      for (let k = 0; k < count; k++) {
        if (strokeBucket[k] === sb) {
          traceHex(ctx, cellX[k]!, cellY[k]!, cellR[k]!);
        }
      }
      ctx.stroke();
    }
  }

  if (strokeMask & 0b1110000) {
    ctx.strokeStyle = accent;
    for (let sb = 4; sb <= 6; sb++) {
      if (!(strokeMask & (1 << sb))) continue;
      ctx.globalAlpha = strokeAlphas[sb]!;
      ctx.beginPath();
      for (let k = 0; k < count; k++) {
        if (strokeBucket[k] === sb) {
          traceHex(ctx, cellX[k]!, cellY[k]!, cellR[k]!);
        }
      }
      ctx.stroke();
    }
  }

  // Delicate pinpoint nodes at the crest of the organic wave.
  if (dotMask) {
    dotAlphas[1] = (tile ? 0.34 : 0.12) * strength;
    dotAlphas[2] = (tile ? 0.62 : 0.46) * strength;
    ctx.fillStyle = content;
    for (let db = 1; db <= 2; db++) {
      if (!(dotMask & (1 << db))) continue;
      ctx.globalAlpha = dotAlphas[db]!;
      ctx.beginPath();
      for (let k = 0; k < count; k++) {
        if (dotBucket[k] === db) {
          const x = cellX[k]!;
          const y = cellY[k]!;
          const r = cellDotR[k]!;
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, TAU);
        }
      }
      ctx.fill();
    }
  }
};
