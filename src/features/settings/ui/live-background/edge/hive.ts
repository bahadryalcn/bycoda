import { type FullPanePattern, smoothstep } from "./types";

/**
 * A honeycomb whose cells fill with light in irregular clusters. Where a cluster can form is a
 * fixed, uneven map; a broad front travels across it and wakes the clusters one after another.
 */
const SQRT3 = Math.sqrt(3);
const MAX_CELLS = 290;
const TONES = 10;
const CALM_LEVELS = 8;

// Scratch reused every frame; it holds the whole-column overshoot of any pane shape.
const CAPACITY = 1024;
const cellX = new Float32Array(CAPACITY);
const cellY = new Float32Array(CAPACITY);
const cellTone = new Uint8Array(CAPACITY);
const cellCalm = new Uint8Array(CAPACITY);

function traceHex(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  const half = r / 2;
  const rise = (r * SQRT3) / 2;
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + half, y + rise);
  ctx.lineTo(x - half, y + rise);
  ctx.lineTo(x - r, y);
  ctx.lineTo(x - half, y - rise);
  ctx.lineTo(x + half, y - rise);
  ctx.closePath();
}

/** Fixed per-cell variation in 0..1, so neighbours never light in lockstep. */
function grain(col: number, row: number): number {
  const n = Math.sin(col * 127.1 + row * 311.7) * 43758.5453;
  return n - Math.floor(n);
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
  const radius = Math.max(tile ? 14 : 28, Math.sqrt((width * height) / (MAX_CELLS * 1.5 * SQRT3)));
  const inner = radius * 0.93;
  const colStep = radius * 1.5;
  const rowStep = radius * SQRT3;
  const cols = Math.ceil(width / 2 / colStep);
  const rows = Math.ceil(height / 2 / rowStep);
  // Both the clusters and the front are measured in cells, so every pane size looks alike.
  const frontLength = 34;
  const column = Math.min(width * 0.28, radius * 10);

  let count = 0;
  for (let col = -cols; col <= cols; col++) {
    for (let row = -rows; row <= rows; row++) {
      const x = width / 2 + col * colStep;
      const y = height / 2 + (row + (col & 1) * 0.5) * rowStep;
      // The small slack keeps cells that only touch the pane edge out at every pane size.
      const slack = radius * 0.99;
      if (x - slack > width || x + slack < 0 || count >= CAPACITY) continue;
      if (y - slack * 0.86 > height || y + slack * 0.86 < 0) continue;
      const u = (x - width / 2) / radius;
      const v = (y - height / 2) / radius;
      // Waves in unrelated directions and lengths never line up into a repeated stamp.
      const bend = 1.4 * Math.sin(v * 0.21 + 0.7);
      const map =
        Math.sin(u * 0.47 + bend + 0.4) +
        Math.sin(v * 0.61 - u * 0.23 + 1.1) +
        0.8 * Math.sin(u * 0.29 + v * 0.38 - 0.9 + bend) +
        0.7 * (grain(col, row) - 0.5);
      const travel = (u + v * 0.7) / frontLength - time * 0.06;
      const crest = 0.5 + 0.5 * Math.cos((travel - Math.floor(travel)) * 2 * Math.PI);
      const side = tile ? 1 : smoothstep(column * 0.3, column * 1.1, Math.abs(x - width / 2));
      const light =
        smoothstep(0.1, 2.3, map + 0.9 * crest) *
        (0.22 + 0.78 * crest * crest) *
        (0.08 + 0.92 * side);
      cellX[count] = x;
      cellY[count] = y;
      cellTone[count] = Math.round(light * TONES);
      cellCalm[count] = Math.round(side * (CALM_LEVELS - 1));
      count++;
    }
  }

  ctx.lineWidth = 1;
  ctx.strokeStyle = content;
  // The comb itself recedes cell by cell toward the reading column.
  for (let level = 0; level < CALM_LEVELS; level++) {
    const presence = 0.14 + (0.86 * level) / (CALM_LEVELS - 1);
    ctx.globalAlpha = (tile ? 0.34 : 0.21) * presence * (0.6 + 0.4 * strength);
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      if (cellCalm[i] === level) traceHex(ctx, cellX[i]!, cellY[i]!, inner);
    }
    ctx.stroke();
  }

  // Fill and rim share one path per tone: the fill stays a tint, the rim carries the light.
  ctx.fillStyle = accent;
  ctx.strokeStyle = accent;
  for (let tone = 1; tone <= TONES; tone++) {
    const light = tone / TONES;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      if (cellTone[i] === tone) traceHex(ctx, cellX[i]!, cellY[i]!, inner);
    }
    ctx.globalAlpha = (tile ? 0.4 : 0.26) * light * strength;
    ctx.fill();
    ctx.globalAlpha = 0.6 * light * strength;
    ctx.stroke();
  }
};
