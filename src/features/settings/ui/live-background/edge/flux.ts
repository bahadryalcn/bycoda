import { clamp01, type FullPanePattern, smoothstep } from "./types";

/**
 * A field of needles laid along one winding current. Like a halftone print, tone lives in needle
 * length and weight: full on the flanks and in the lower corners, a whisper behind the text. A
 * broad front crosses the field slowly; needles turn and swell as it passes, then settle back.
 */
const MAX_NEEDLES = 760;
const MIN_STEP = 26;
const TONES = 10;
const FRONT_LENGTH = 1.15;
/** Above this crest a needle takes the accent. */
const GLOW_FROM = 0.3;

// Scratch reused every frame: needle ends plus a bucket (tone, or tone + TONES in accent).
const ends = new Float32Array((MAX_NEEDLES + 200) * 4);
const buckets = new Uint8Array(MAX_NEEDLES + 200);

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
  const step = Math.max(tile ? 13 : MIN_STEP, Math.sqrt((width * height) / MAX_NEEDLES));
  const cols = Math.max(1, Math.round(width / step));
  const rows = Math.max(1, Math.round(height / step));
  const unit = tile ? width * 1.5 : Math.max(640, Math.sqrt(width * height));
  const poolRadius = Math.max(1, Math.min(width, height) * 0.8);
  const column = Math.min(width * 0.28, 380);
  const count = Math.min(cols * rows, buckets.length);

  for (let i = 0; i < count; i++) {
    const row = Math.floor(i / cols);
    // Offset rows hide the grid, so the eye follows the current instead of columns.
    const x = ((i % cols) + (row & 1 ? 0.75 : 0.25)) * (width / cols);
    const y = (row + 0.5) * (height / rows);
    const p = (x - width / 2) / unit;
    const q = (y - height / 2) / unit;

    let tone = 0.62;
    if (!tile) {
      const depth = y / height;
      const side = smoothstep(column * 0.42, column * 1.2, Math.abs(x - width / 2));
      const left = Math.hypot(x, height - y) / poolRadius;
      const right = Math.hypot(width - x, height - y) / poolRadius;
      const pool = Math.exp(-left * left * 1.9) + Math.exp(-right * right * 1.9);
      tone = clamp01(0.05 + side * (0.4 + 0.24 * depth) + 0.4 * side * pool);
    }

    const travel = p * 0.95 - q * 0.55 - time * 0.055;
    const phase = (travel / FRONT_LENGTH - Math.floor(travel / FRONT_LENGTH) - 0.5) / 0.17;
    const crest = Math.exp(-phase * phase);
    const angle =
      -0.35 +
      0.85 * Math.sin(p * 4.1 + q * 1.7 + 0.6 + time * 0.06) +
      0.55 * Math.cos(q * 5.2 - p * 1.9 - time * 0.05) +
      0.6 * crest;

    const value = clamp01(tone * (0.72 + 0.42 * crest));
    const half = step * (0.1 + 0.36 * Math.sqrt(value));
    const dx = Math.cos(angle) * half;
    const dy = Math.sin(angle) * half;
    ends[i * 4] = x - dx;
    ends[i * 4 + 1] = y - dy;
    ends[i * 4 + 2] = x + dx;
    ends[i * 4 + 3] = y + dy;
    buckets[i] = Math.min(TONES - 1, Math.floor(value * TONES)) + (crest > GLOW_FROM ? TONES : 0);
  }

  for (let bucket = 0; bucket < TONES * 2; bucket++) {
    const value = ((bucket % TONES) + 0.5) / TONES;
    ctx.strokeStyle = bucket < TONES ? content : accent;
    ctx.lineWidth = (tile ? 0.8 : 0.7) + (tile ? 1.1 : 1.9) * value;
    ctx.globalAlpha = Math.min(1, (0.1 + 0.62 * value) * strength * (bucket < TONES ? 0.8 : 1.15));
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      if (buckets[i] !== bucket) continue;
      ctx.moveTo(ends[i * 4]!, ends[i * 4 + 1]!);
      ctx.lineTo(ends[i * 4 + 2]!, ends[i * 4 + 3]!);
    }
    ctx.stroke();
  }
};
