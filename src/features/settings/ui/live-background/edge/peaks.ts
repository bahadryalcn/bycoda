import { maskInk } from "../../../../../shared/theme/palette";
import { calmStill, drawStill, fillFading, perSize, seeded } from "./still";
import { type FullPanePattern, smoothstep, TAU } from "./types";

/**
 * Mountain ridges, one behind another, with a low valley under the conversation. Each ridge is
 * lit along its crest and dissolves into mist before the next begins. The mountains stand still;
 * long banks of mist slide along their feet.
 */
interface RidgeStyle {
  /** Crest height as a fraction of the pane, at the edge and in the valley. */
  readonly flank: number;
  readonly valley: number;
  /** Share of the height that is relief, and pixels between the main summits. */
  readonly relief: number;
  readonly span: number;
  readonly body: number;
  readonly rim: number;
}

const RIDGES: readonly RidgeStyle[] = [
  { flank: 0.92, valley: 0.28, relief: 0.46, span: 430, body: 0.13, rim: 0.3 },
  { flank: 0.74, valley: 0.2, relief: 0.46, span: 360, body: 0.14, rim: 0.38 },
  { flank: 0.56, valley: 0.13, relief: 0.48, span: 310, body: 0.16, rim: 0.46 },
  { flank: 0.38, valley: 0.07, relief: 0.5, span: 260, body: 0.18, rim: 0.56 },
  { flank: 0.21, valley: 0.02, relief: 0.54, span: 220, body: 0.2, rim: 0.66 },
];
const TILE_RIDGES: readonly RidgeStyle[] = [
  { flank: 1, valley: 0.84, relief: 0.62, span: 60, body: 0.28, rim: 0.65 },
  { flank: 0.66, valley: 0.5, relief: 0.6, span: 46, body: 0.34, rim: 0.8 },
  { flank: 0.34, valley: 0.24, relief: 0.6, span: 38, body: 0.42, rim: 0.95 },
];
const SEGMENTS = 420;
const OCTAVES = 5;
/** Nested outlines per mist bank: enough for a soft edge without a blur. */
const VEILS = 5;

/** Sharp summits over open valleys: each octave adds straight-sided peaks half the size. */
function relief(x: number, seed: number): number {
  let sum = 0;
  let weight = 0.56;
  for (let o = 0; o < OCTAVES; o++) {
    const at = x * 2.13 ** o + seed * 7.13 + o * 3.7;
    const cell = Math.floor(at);
    const key = cell + seed * 57 + o * 131;
    // The summit sits off-centre in its cell, so slopes differ from side to side.
    const summit = 0.3 + 0.4 * seeded(key + 0.5);
    const t = at - cell;
    const slope = t < summit ? t / summit : (1 - t) / (1 - summit);
    sum += weight * slope * (0.45 + 0.55 * seeded(key));
    weight *= 0.4;
  }
  return sum;
}

const range = perSize((width, height, tile) => {
  const scale = tile ? width / 120 : Math.max(0.6, Math.min(width / 1280, height / 800));
  const lower = !tile && width <= 520 ? 0.72 : 1;
  return (tile ? TILE_RIDGES : RIDGES).map((style, i) => {
    const crest = new Float32Array(SEGMENTS + 1);
    let top = height;
    for (let s = 0; s <= SEGMENTS; s++) {
      const u = s / SEGMENTS;
      const open = smoothstep(0.02, 0.5, Math.abs(u - 0.5 + (i % 2 ? 0.04 : -0.03)));
      const reach = (style.valley + (style.flank - style.valley) * open) * lower;
      const peak = relief((u * width) / (style.span * scale), i + 1);
      crest[s] = height * (1 - reach * (1 - style.relief + style.relief * peak));
      top = Math.min(top, crest[s]!);
    }
    return { crest, top };
  });
});

export const peaks: FullPanePattern = (
  ctx,
  width,
  height,
  time,
  content,
  accent,
  strength,
  tile,
) => {
  const ridges = range(width, height, tile);
  const styles = tile ? TILE_RIDGES : RIDGES;

  drawStill(ctx, `peaks|${content}|${accent}`, width, height, strength, (target, level) => {
    target.lineWidth = 1;
    target.lineJoin = "round";
    ridges.forEach(({ crest, top }, i) => {
      const ink = i % 2 ? content : accent;
      const trace = () => {
        target.beginPath();
        for (let s = 0; s <= SEGMENTS; s++) target.lineTo((s / SEGMENTS) * width, crest[s]!);
      };
      trace();
      target.lineTo(width, height + 4);
      target.lineTo(0, height + 4);
      const bottom = Math.min(height * 1.1, top + height * (tile ? 0.55 : 0.42));
      fillFading(target, ink, styles[i]!.body * level, top, bottom);
      trace();
      target.strokeStyle = ink;
      target.globalAlpha = styles[i]!.rim * level;
      target.stroke();
    });
    if (!tile) calmStill(target, width, height, 0.24);
  });

  // Banks of mist lie at the foot of each ridge, on alternating sides of the valley. They thin the
  // rock instead of adding ink, so mist is dark at night and white on a light page.
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = maskInk();
  for (let i = 0; i < ridges.length; i++) {
    const { crest } = ridges[i]!;
    const side = i % 2 ? 0.92 : 0.08;
    const x = width * (side + 0.1 * Math.sin(time * 0.06 + i * 1.7));
    const foot = crest[Math.round(side * SEGMENTS)]!;
    const y = foot + (height - foot) * 0.34 + height * 0.012 * Math.sin(time * 0.09 + i * 2.2);
    const long = width * (tile ? 0.5 : 0.3);
    const thick = height * (tile ? 0.06 : 0.055);
    ctx.globalAlpha = tile ? 0.15 : 0.2;
    for (let k = 1; k <= VEILS; k++) {
      const rx = long * (0.3 + (0.7 * k) / VEILS);
      ctx.beginPath();
      ctx.moveTo(x + rx, y);
      ctx.ellipse(x, y, rx, (thick * k) / VEILS, 0, 0, TAU);
      ctx.fill();
    }
  }
  ctx.globalCompositeOperation = "source-over";
};
