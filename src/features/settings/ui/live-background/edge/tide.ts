import { readingCalm, type FullPanePattern } from "./types";

const LAYERS = 6;
const SEGMENTS = 24;
const BUCKETS = 6;
const MIN_CALM = 0.22;

// Zero-allocation scratch buffers for C1 Hermite cubic wave segments.
const ptX = new Float64Array(SEGMENTS + 1);
const ptY = new Float64Array(SEGMENTS + 1);
const ptDy = new Float64Array(SEGMENTS + 1);
const segBucket = new Uint8Array(SEGMENTS);

/**
 * Minimalist full-width oceanic horizon: six continuous C1 Bezier swells spanning the full
 * pane in 1:1 CSS pixels, softly attenuated behind the central reading column on wide panes.
 */
export const tide: FullPanePattern = (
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

  const x0 = -4;
  const x1 = width + 4;
  const span = x1 - x0;
  const bottomY = height + 2;

  const startY = tile ? height * 0.28 : height * 0.44;
  const endY = tile ? height * 0.85 : height * 0.9;
  const band = endY - startY;

  // Natural, unstretched wavelength across narrow, desktop and ultrawide panes.
  const minDim = Math.max(1, Math.min(width, height));
  const aspect = Math.min(3.5, width / minDim);
  const freqScale = tile ? 1.04 : 0.88 * aspect + 0.14;
  const baseAmp = Math.min(band * (tile ? 0.105 : 0.072), width * (tile ? 0.068 : 0.048));

  const du = 1 / SEGMENTS;
  const handleX = (span * du) / 3;
  const handleScale = du / 3;
  const washHandleX = handleX * 2;
  const washHandleScale = handleScale * 2;

  const attenuateCenter = !tile && width > 420;
  if (attenuateCenter) {
    // Butt caps avoid overlapping translucent beads where alpha buckets meet along a curve.
    ctx.lineCap = "butt";
  }

  for (let i = 0; i < LAYERS; i++) {
    const t = i / (LAYERS - 1);
    const depth = t * 0.68 + t * t * 0.32;
    const baseY = startY + band * depth;
    const amp = baseAmp * (0.64 + 0.44 * depth);

    const k1 = (4.6 + (i % 3) * 0.48 + 0.22 * depth) * freqScale;
    const k2 = k1 * 1.76;
    const phase1 = 1.42 * i - time * (0.26 + 0.055 * i);
    const phase2 = 2.18 * i + time * (0.17 + 0.032 * i);

    for (let s = 0; s <= SEGMENTS; s++) {
      const u = s * du;
      const a1 = u * k1 + phase1;
      const a2 = u * k2 + phase2;
      ptX[s] = x0 + u * span;
      ptY[s] = baseY + amp * (Math.sin(a1) + 0.26 * Math.sin(a2));
      ptDy[s] = amp * (k1 * Math.cos(a1) + 0.26 * k2 * Math.cos(a2));
    }

    const ink = i % 2 ? accent : content;
    const lineWidth = (tile ? 1.05 : 0.95) + (tile ? 0.3 : 0.4) * depth;
    const baseAlpha = strength * ((tile ? 0.3 : 0.24) + (tile ? 0.36 : 0.34) * depth);

    // Constant-opacity atmospheric wash beneath only the lowest 3 foreground swells so
    // replies animate wave crests without flashing the lower pane.
    if (i >= LAYERS - 3) {
      ctx.beginPath();
      ctx.moveTo(ptX[0]!, ptY[0]!);
      for (let s = 0; s < SEGMENTS; s += 2) {
        const next = s + 2;
        ctx.bezierCurveTo(
          ptX[s]! + washHandleX,
          ptY[s]! + ptDy[s]! * washHandleScale,
          ptX[next]! - washHandleX,
          ptY[next]! - ptDy[next]! * washHandleScale,
          ptX[next]!,
          ptY[next]!,
        );
      }
      ctx.lineTo(x1, bottomY);
      ctx.lineTo(x0, bottomY);
      ctx.closePath();
      ctx.fillStyle = ink;
      ctx.globalAlpha = tile ? 0.032 : 0.026;
      ctx.fill();
    }

    ctx.strokeStyle = ink;
    ctx.lineWidth = lineWidth;

    if (!attenuateCenter) {
      ctx.globalAlpha = baseAlpha > 1 ? 1 : baseAlpha;
      ctx.beginPath();
      ctx.moveTo(ptX[0]!, ptY[0]!);
      for (let s = 0; s < SEGMENTS; s++) {
        const next = s + 1;
        ctx.bezierCurveTo(
          ptX[s]! + handleX,
          ptY[s]! + ptDy[s]! * handleScale,
          ptX[next]! - handleX,
          ptY[next]! - ptDy[next]! * handleScale,
          ptX[next]!,
          ptY[next]!,
        );
      }
      ctx.stroke();
      continue;
    }

    let bucketMask = 0;
    for (let s = 0; s < SEGMENTS; s++) {
      const midX = (ptX[s]! + ptX[s + 1]!) * 0.5;
      const midY = (ptY[s]! + ptY[s + 1]!) * 0.5;
      const calm = readingCalm(midX, midY, width, height, MIN_CALM);
      const norm = (calm - MIN_CALM) / (1 - MIN_CALM);
      const bucket = Math.min(BUCKETS - 1, Math.max(0, Math.round(norm * (BUCKETS - 1))));
      segBucket[s] = bucket;
      bucketMask |= 1 << bucket;
    }

    for (let b = 0; b < BUCKETS; b++) {
      if ((bucketMask & (1 << b)) === 0) continue;
      const calmWeight = MIN_CALM + ((1 - MIN_CALM) * b) / (BUCKETS - 1);
      const alpha = baseAlpha * calmWeight;
      ctx.globalAlpha = alpha > 1 ? 1 : alpha;
      ctx.beginPath();
      let open = false;
      for (let s = 0; s < SEGMENTS; s++) {
        if (segBucket[s] !== b) {
          open = false;
          continue;
        }
        const next = s + 1;
        if (!open) {
          ctx.moveTo(ptX[s]!, ptY[s]!);
          open = true;
        }
        ctx.bezierCurveTo(
          ptX[s]! + handleX,
          ptY[s]! + ptDy[s]! * handleScale,
          ptX[next]! - handleX,
          ptY[next]! - ptDy[next]! * handleScale,
          ptX[next]!,
          ptY[next]!,
        );
      }
      ctx.stroke();
    }
  }
};
