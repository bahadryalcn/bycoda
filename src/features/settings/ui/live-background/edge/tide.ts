import { maskInk } from "../../../../../shared/theme/palette";
import { calmReadingColumn, smoothstep, TAU, type FullPanePattern } from "./types";

const SWELLS = 4;
const SEGMENTS = 72;

/** Crest heights, one row per swell; the extra row is the pane's bottom edge. */
const crests = new Float32Array((SWELLS + 1) * (SEGMENTS + 1));
const POINTS = SEGMENTS + 1;

/** Smooth minimum: a far crest settles onto the near one instead of crossing it. */
function settle(far: number, near: number, softness: number): number {
  const h = Math.max(0, softness - Math.abs(far - near)) / softness;
  return Math.min(far, near) - (h * h * softness) / 4;
}

/**
 * Layered swells seen from the shore. The sea climbs both flanks and settles into a low bay
 * under the conversation. Every swell ends where the nearer one begins and sinks into
 * darkness below its crest, so depth comes from tone and no two lines ever cross.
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
  const minDim = Math.min(width, height);
  const softness = minDim * 0.06;
  const xAt = (s: number) => -8 + (s / SEGMENTS) * (width + 16);
  crests.fill(height + 8, SWELLS * POINTS);

  for (let i = SWELLS - 1; i >= 0; i--) {
    const depth = i / (SWELLS - 1);
    const shoreY = height * (tile ? 0.26 + 0.56 * depth : 0.3 + 0.56 * depth);
    const bayDrop = tile ? 0 : height * (0.36 - 0.27 * depth);
    const amp = minDim * (tile ? 0.05 + 0.025 * depth : 0.022 + 0.022 * depth);
    const k = TAU / (minDim * (tile ? 0.72 + 0.2 * depth : 0.62 + 0.42 * depth));
    const drift = time * (0.3 + 0.1 * depth) + i * 2.1;
    const counter = time * 0.17 - i * 1.3;
    let top = height;
    for (let s = 0; s < POINTS; s++) {
      const u = s / SEGMENTS;
      const x = xAt(s);
      const bay = 1 - smoothstep(0.08, 0.5, Math.abs(u - 0.5 + (i % 2 ? 0.03 : -0.03)));
      // The right shore sits a little lower, which keeps the bay from looking mirrored.
      const y =
        shoreY +
        bayDrop * bay +
        (tile ? 0 : height * 0.05 * u) +
        amp * (Math.sin(x * k - drift) + 0.32 * Math.sin(x * k * 1.9 + counter));
      const settled = settle(y, crests[(i + 1) * POINTS + s]!, softness);
      crests[i * POINTS + s] = settled;
      top = Math.min(top, settled);
    }

    const ink = i % 2 ? content : accent;
    ctx.beginPath();
    for (let s = 0; s < POINTS; s++) ctx.lineTo(xAt(s), crests[i * POINTS + s]!);
    ctx.strokeStyle = ink;
    ctx.lineWidth = tile ? 1.3 : 1 + 0.4 * depth;
    ctx.globalAlpha = strength * (tile ? 0.85 : 0.6 + 0.25 * depth);
    ctx.stroke();

    for (let s = POINTS - 1; s >= 0; s--) ctx.lineTo(xAt(s), crests[(i + 1) * POINTS + s]!);
    ctx.fillStyle = ink;
    ctx.globalAlpha = strength * (tile ? 0.3 : (i % 2 ? 0.07 : 0.14) + 0.04 * depth);
    ctx.fill();
    // Light sits at the crest and drains with depth.
    const sink = ctx.createLinearGradient(0, top, 0, top + height * (tile ? 0.26 : 0.3));
    sink.addColorStop(0, maskInk(0));
    sink.addColorStop(1, maskInk(0.95));
    ctx.globalCompositeOperation = "destination-out";
    ctx.globalAlpha = 1;
    ctx.fillStyle = sink;
    ctx.fill();
    ctx.globalCompositeOperation = "source-over";
  }

  if (!tile) calmReadingColumn(ctx, width, height, 0.24);
};
