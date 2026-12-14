import { readingCalm, smoothstep, TAU, type FullPanePattern } from "./types";

const MAX_BARS = 96;
const TILE_BARS = 22;
const BAR_BUCKETS = 4;
const DOT_BUCKETS = 3;
const MIN_CALM = 0.22;

// Zero-allocation scratch buffers for bar geometry and quantized alpha buckets.
const barX = new Float64Array(MAX_BARS);
const barAmp = new Float64Array(MAX_BARS);
const barBucket = new Uint8Array(MAX_BARS);
const barAccent = new Uint8Array(MAX_BARS);
const dotBucket = new Uint8Array(MAX_BARS);

/**
 * Minimalist full-pane acoustic horizon: one continuous travelling wave of razor-thin vertical
 * bars and peak pinpoints rendered directly in 1:1 CSS pixels, softening behind the central
 * reading column on wide panes.
 */
export const spectrum: FullPanePattern = (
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

  const pad = tile ? 8 : Math.min(16, width * 0.1);
  const span = Math.max(1, width - pad * 2);
  const count = tile ? TILE_BARS : Math.min(MAX_BARS, Math.max(20, Math.floor(span / 14) + 1));
  const midY = height * 0.5;
  const lineWidth = tile ? 1.5 : 1.75;
  const maxAmp = tile ? height * 0.3 : Math.min(height * 0.22, 176);
  const minAmp = tile ? 2.5 : 3.2;
  const dotRadius = tile ? 1.1 : 1.3;
  const dotGap = tile ? 6 : Math.min(13, Math.max(6.5, height * 0.014));
  const cycles = tile ? 1.5 : Math.min(2.6, Math.max(1.1, width / 560));

  // Single razor-thin acoustic horizon baseline.
  ctx.strokeStyle = content;
  ctx.lineWidth = 0.75;
  ctx.globalAlpha = 0.12 * strength;
  ctx.beginPath();
  ctx.moveTo(pad, midY);
  ctx.lineTo(width - pad, midY);
  ctx.stroke();

  let contentMask = 0;
  let accentMask = 0;
  let dotMask = 0;

  const denom = Math.max(1, count - 1);
  for (let i = 0; i < count; i++) {
    const u = i / denom;
    const x = pad + u * span;
    barX[i] = x;

    let signal: number;
    let envelope: number;
    let calm: number;

    if (tile) {
      const w1 = 0.5 + 0.5 * Math.cos(u * 9.5 - time * 1.25);
      const w2 = 0.5 + 0.5 * Math.sin(u * 21.0 + time * 1.85);
      signal = w1 * 0.64 + w2 * 0.36;
      envelope = 0.22 + 0.78 * Math.sin(u * Math.PI);
      calm = 1;
    } else {
      const p1 = u * TAU * cycles - time * 1.05;
      const p2 = u * TAU * (cycles * 2.15) - time * 1.68 + 0.9;
      const p3 = u * TAU * (cycles * 3.7) + time * 0.82 - 0.5;
      const w1 = 0.5 + 0.5 * Math.sin(p1);
      const w2 = 0.5 + 0.5 * Math.sin(p2);
      const w3 = 0.5 + 0.5 * Math.cos(p3);
      signal = w1 * 0.56 + w2 * 0.28 + w3 * 0.16;
      const edge = smoothstep(0, 0.055, u) * smoothstep(1, 0.945, u);
      envelope = 0.24 + 0.76 * edge;
      calm = readingCalm(x, midY, width, height, MIN_CALM);
    }

    barAmp[i] = minAmp + (maxAmp - minAmp) * (0.16 + 0.84 * signal) * envelope * calm;

    const tone = (0.22 + 0.78 * signal) * calm;
    const b = Math.min(BAR_BUCKETS - 1, Math.floor(tone * BAR_BUCKETS));
    const db = Math.min(DOT_BUCKETS - 1, Math.floor(tone * DOT_BUCKETS));
    const isAccent = i % 4 === 0 ? 1 : 0;

    barBucket[i] = b;
    barAccent[i] = isAccent;
    dotBucket[i] = db;

    if (isAccent) {
      accentMask |= 1 << b;
    } else {
      contentMask |= 1 << b;
    }
    dotMask |= 1 << db;
  }

  ctx.lineWidth = lineWidth;

  // Batched content bars by alpha bucket.
  const contentGain = (tile ? 0.68 : 0.56) * strength;
  ctx.strokeStyle = content;
  for (let b = 0; b < BAR_BUCKETS; b++) {
    if ((contentMask & (1 << b)) === 0) continue;
    const alpha = (contentGain * (b + 0.5)) / BAR_BUCKETS;
    ctx.globalAlpha = alpha > 1 ? 1 : alpha;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      if (barAccent[i] || barBucket[i] !== b) continue;
      const x = barX[i]!;
      const amp = barAmp[i]!;
      ctx.moveTo(x, midY - amp);
      ctx.lineTo(x, midY + amp);
    }
    ctx.stroke();
  }

  // Batched accent cadence bars by alpha bucket.
  const accentGain = (tile ? 0.82 : 0.68) * strength;
  ctx.strokeStyle = accent;
  for (let b = 0; b < BAR_BUCKETS; b++) {
    if ((accentMask & (1 << b)) === 0) continue;
    const alpha = (accentGain * (b + 0.5)) / BAR_BUCKETS;
    ctx.globalAlpha = alpha > 1 ? 1 : alpha;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      if (!barAccent[i] || barBucket[i] !== b) continue;
      const x = barX[i]!;
      const amp = barAmp[i]!;
      ctx.moveTo(x, midY - amp);
      ctx.lineTo(x, midY + amp);
    }
    ctx.stroke();
  }

  // Batched peak pinpoints in accent ink.
  const topDotGain = (tile ? 0.92 : 0.84) * strength;
  ctx.fillStyle = accent;
  for (let b = 0; b < DOT_BUCKETS; b++) {
    if ((dotMask & (1 << b)) === 0) continue;
    const rep = (b + 0.5) / DOT_BUCKETS;
    const topAlpha = topDotGain * rep;
    ctx.globalAlpha = topAlpha > 1 ? 1 : topAlpha;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      if (dotBucket[i] !== b) continue;
      const x = barX[i]!;
      const y = midY - barAmp[i]! - dotGap;
      ctx.moveTo(x + dotRadius, y);
      ctx.arc(x, y, dotRadius, 0, TAU);
    }
    ctx.fill();

    if (tile) {
      const bottomAlpha = 0.62 * strength * rep;
      ctx.globalAlpha = bottomAlpha > 1 ? 1 : bottomAlpha;
      ctx.beginPath();
      for (let i = 0; i < count; i++) {
        if (dotBucket[i] !== b) continue;
        const x = barX[i]!;
        const y = midY + barAmp[i]! + dotGap;
        ctx.moveTo(x + dotRadius, y);
        ctx.arc(x, y, dotRadius, 0, TAU);
      }
      ctx.fill();
    }
  }
};
