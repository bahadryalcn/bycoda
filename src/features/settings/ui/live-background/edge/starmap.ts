import { dot, type EdgePattern } from "./types";

/**
 * Normalized constellation nodes spanning `[0.07..0.92] × [0.07..0.91]` so the chart
 * fills the entire `240×240` picker tile evenly and sweeps smoothly down tall chat margins.
 */
const STARS: readonly (readonly [number, number])[] = [
  [0.1, 0.1],
  [0.39, 0.07],
  [0.74, 0.13],
  [0.91, 0.29],
  [0.57, 0.25],
  [0.24, 0.29],
  [0.07, 0.47],
  [0.41, 0.44],
  [0.76, 0.49],
  [0.92, 0.67],
  [0.54, 0.64],
  [0.19, 0.66],
  [0.09, 0.87],
  [0.44, 0.91],
  [0.79, 0.85],
];

const EDGES: readonly (readonly [number, number])[] = [
  [0, 5],
  [1, 5],
  [1, 2],
  [2, 3],
  [2, 4],
  [4, 7],
  [5, 7],
  [4, 8],
  [8, 9],
  [8, 10],
  [7, 10],
  [6, 11],
  [7, 11],
  [11, 12],
  [11, 13],
  [10, 14],
  [13, 14],
];

const FIELD_STAR_COUNT = 48;
/** R2 plastic-constant quasi-random steps for clump-free, edge-to-edge field star coverage. */
const R2_X = 0.7548776662;
const R2_Y = 0.569840291;
const GOLDEN_PHASE = 2.3999632297;

const starX = new Float64Array(STARS.length);
const starY = new Float64Array(STARS.length);

export const starmap: EdgePattern = (ctx, w, h, time, content, accent, strength) => {
  for (let i = 0; i < STARS.length; i++) {
    const star = STARS[i]!;
    starX[i] = star[0] * w + 4.5 * Math.sin(i * 2.1 + time * 0.33);
    starY[i] = star[1] * h + 5.5 * Math.cos(i * 2.9 + time * 0.28);
  }

  ctx.strokeStyle = content;
  ctx.globalAlpha = 0.39 * strength;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  for (let i = 0; i < EDGES.length; i++) {
    const edge = EDGES[i]!;
    ctx.moveTo(starX[edge[0]]!, starY[edge[0]]!);
    ctx.lineTo(starX[edge[1]]!, starY[edge[1]]!);
  }
  ctx.stroke();

  for (let i = 0; i < STARS.length; i++) {
    const x = starX[i]!;
    const y = starY[i]!;
    const pulse = (0.5 + 0.5 * Math.cos(time * 1.2 - i * GOLDEN_PHASE)) ** 4;
    dot(ctx, x, y, 6 + 6 * pulse, accent, (0.09 + 0.17 * pulse) * strength);
    dot(ctx, x, y, 2.2 + 2 * pulse, content, strength);
  }

  for (let i = 0; i < FIELD_STAR_COUNT; i++) {
    const nx = (0.13 + (i + 1) * R2_X) % 1;
    const ny = (0.29 + (i + 1) * R2_Y) % 1;
    const twinkle = 0.5 + 0.5 * Math.sin(time * 0.9 + i * GOLDEN_PHASE);
    dot(
      ctx,
      (0.02 + 0.96 * nx) * w,
      (0.02 + 0.96 * ny) * h,
      0.7 + (i % 3) * 0.35,
      i % 7 === 0 ? accent : content,
      (0.34 + 0.16 * twinkle) * strength,
    );
  }
};
