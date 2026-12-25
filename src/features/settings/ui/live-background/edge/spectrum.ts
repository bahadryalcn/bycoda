import { readingCalm, smoothstep, type FullPanePattern } from "./types";

const MAX_BARS = 132;
const TILE_BARS = 17;
/** The part below the horizon is a shorter, fainter reflection. */
const REFLECTION = 0.42;

/**
 * A tonal skyline over still water: fine needles rise at both flanks, sink to almost nothing
 * behind the conversation, and are mirrored faintly below the horizon. The profile is a sum
 * of long slow waves, so neighbours always move together. Each needle narrows to nothing,
 * which dissolves its tip without a cap or a visible step.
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
  const count = tile ? TILE_BARS : Math.min(MAX_BARS, Math.max(24, Math.round(width / 10)));
  const step = width / count;
  const horizon = height * (tile ? 0.62 : 0.66);
  // Narrow panes have no flanks, so the skyline stays low under the text there.
  const tallest = height * (tile ? 0.5 : 0.24 + 0.28 * smoothstep(420, 900, width));
  const waves = tile ? 1.1 : Math.min(3, Math.max(1, width / 520));

  const half = tile ? 2.1 : Math.min(2.4, Math.max(1.4, step * 0.16));
  for (let i = 0; i < count; i++) {
    const x = (i + 0.5) * step;
    const u = x / width;
    const calm = tile ? 1 : readingCalm(x, 0, width, height, 0);
    const swell = 0.5 + 0.5 * Math.sin(u * waves * 6.28 - time * 0.5 + 0.6);
    const detail = 0.5 + 0.5 * Math.sin(u * waves * 14.4 + time * 0.37 + 2);
    // A fixed fine relief gives the skyline texture without adding any motion.
    const relief = 0.5 + 0.5 * Math.sin(i * 2.4) * Math.sin(i * 0.77 + 1);
    const profile = 0.16 + 0.48 * swell + 0.22 * detail + 0.14 * relief;
    const reach = tallest * profile * (0.035 + 0.965 * calm);
    const glow = smoothstep(0.45, 0.95, swell) * calm;
    const tone = strength * (0.2 + 0.8 * calm) * (tile || width > 480 ? 1 : 0.7);

    ctx.beginPath();
    ctx.moveTo(x - half, horizon - 2);
    ctx.lineTo(x, horizon - 2 - reach);
    ctx.lineTo(x + half, horizon - 2);
    // Both inks cross-fade, so a needle never switches color.
    ctx.fillStyle = content;
    ctx.globalAlpha = tone * (tile ? 0.75 : 0.6) * (1 - 0.8 * glow);
    ctx.fill();
    ctx.fillStyle = accent;
    ctx.globalAlpha = tone * 0.95 * glow;
    ctx.fill();

    ctx.globalAlpha = tone * (tile ? 0.5 : 0.36);
    ctx.beginPath();
    ctx.moveTo(x - half, horizon + 3);
    ctx.lineTo(x, horizon + 3 + reach * REFLECTION);
    ctx.lineTo(x + half, horizon + 3);
    ctx.fill();
  }
};
