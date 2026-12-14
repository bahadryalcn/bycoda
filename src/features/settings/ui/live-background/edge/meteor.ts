import {
  clamp01,
  dot,
  type FullPanePattern,
  type Ink,
  readingCalm,
  smoothstep,
  TAU,
} from "./types";

const STAR_COUNT = 85;
const TILE_STAR_COUNT = 44;
const IDLE_TIME = 1.4;

// Uniform 1:1 diagonal trajectory (-cos(0.54), sin(0.54)) across every aspect ratio.
const TRAJECTORY_ANGLE = 0.54;
const DIR_X = -Math.cos(TRAJECTORY_ANGLE);
const DIR_Y = Math.sin(TRAJECTORY_ANGLE);

// R2 low-discrepancy constants and golden angle for even, clump-free starlight.
const R2_X = 0.7548776662466927;
const R2_Y = 0.5698402909980532;
const GOLDEN_ANGLE = 2.399963229728653;

type MeteorSpec = readonly [
  anchorX: number,
  anchorY: number,
  idlePhase: number,
  speed: number,
  tailLen: number,
  scale: number,
];

// Four crisply framed shooting stars for the compact 120×120 square picker tile at time = 1.4.
const TILE_METEORS: readonly MeteorSpec[] = [
  [0.42, 0.28, 0.46, 0.145, 34, 1.0],
  [0.24, 0.56, 0.56, 0.165, 30, 0.94],
  [0.58, 0.62, 0.46, 0.135, 36, 1.04],
  [0.38, 0.82, 0.52, 0.155, 27, 0.88],
];

// Eight asymmetric shooting stars gliding continuously across the full pane.
const PANE_METEORS: readonly MeteorSpec[] = [
  [0.16, 0.2, 0.42, 0.135, 78, 1.02],
  [0.84, 0.18, 0.56, 0.115, 92, 1.08],
  [0.24, 0.62, 0.68, 0.155, 64, 0.92],
  [0.77, 0.56, 0.34, 0.125, 84, 1.04],
  [0.11, 0.82, 0.28, 0.145, 58, 0.88],
  [0.89, 0.78, 0.62, 0.13, 74, 0.98],
  [0.46, 0.28, 0.5, 0.11, 68, 0.94],
  [0.58, 0.76, 0.38, 0.16, 60, 0.9],
];

// Overlapping tapered tail passes: [lengthFraction, lineWidthPx, alphaWeight].
// Drawing longest/thinnest accent tip first and shortest/brightest content core last gives
// a whisper-fine 1.3px -> 0.35px taper with zero segment-joint knots.
const TAIL_ACCENT_PASSES = [
  [1.0, 0.35, 0.2],
  [0.72, 0.6, 0.26],
  [0.44, 0.88, 0.32],
] as const;

const TAIL_CONTENT_PASSES = [
  [0.24, 1.08, 0.46],
  [0.11, 1.3, 0.68],
] as const;

// Preallocated scratch buffers for zero-allocation alpha-bucketed star batching
// (groups 0..3: content alpha tiers; groups 4..5: accent alpha tiers).
const STAR_GROUPS = 6;
const starX = new Float64Array(STAR_COUNT);
const starY = new Float64Array(STAR_COUNT);
const starR = new Float64Array(STAR_COUNT);
const starGroup = new Uint8Array(STAR_COUNT);
const groupCount = new Uint8Array(STAR_GROUPS);
const groupAlphaSum = new Float32Array(STAR_GROUPS);

const fract = (value: number) => value - Math.floor(value);

function drawStarfield(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  time: number,
  content: Ink,
  accent: Ink,
  strength: number,
  tile: boolean,
) {
  const count = tile ? TILE_STAR_COUNT : STAR_COUNT;
  groupCount.fill(0);
  groupAlphaSum.fill(0);

  for (let i = 0; i < count; i++) {
    const fx = fract((i + 1) * R2_X + 0.13);
    const fy = fract((i + 1) * R2_Y + 0.27);
    const x = (0.02 + fx * 0.96) * width;
    const y = (0.02 + fy * 0.96) * height;
    const calm = readingCalm(x, y, width, height, 0.18);
    const isHero = i % 11 === 0;
    const isAccent = !isHero && i % 5 === 0;

    const radius = tile
      ? isHero
        ? 1.1
        : 0.55 + ((i * 7 + 3) % 12) * (0.5 / 11)
      : isHero
        ? 1.25
        : 0.55 + ((i * 7 + 3) % 16) * (0.75 / 15);

    const rate = 0.62 + (i % 5) * 0.19;
    const twinkle = 0.54 + 0.46 * (0.5 + 0.5 * Math.sin(time * rate + i * GOLDEN_ANGLE));
    const base = isHero ? 0.66 : 0.3 + ((i * 5) % 7) * 0.05;
    const alpha = Math.min(1, base * twinkle * calm * strength);

    const group = isAccent
      ? alpha < 0.26
        ? 4
        : 5
      : alpha < 0.14
        ? 0
        : alpha < 0.28
          ? 1
          : alpha < 0.44
            ? 2
            : 3;

    starX[i] = x;
    starY[i] = y;
    starR[i] = radius;
    starGroup[i] = group;
    groupCount[group]!++;
    groupAlphaSum[group]! += alpha;
  }

  ctx.fillStyle = content;
  for (let g = 0; g < 4; g++) {
    const n = groupCount[g]!;
    if (n === 0) continue;
    ctx.globalAlpha = groupAlphaSum[g]! / n;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      if (starGroup[i] !== g) continue;
      const x = starX[i]!;
      const y = starY[i]!;
      const r = starR[i]!;
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
    ctx.fill();
  }

  ctx.fillStyle = accent;
  for (let g = 4; g < STAR_GROUPS; g++) {
    const n = groupCount[g]!;
    if (n === 0) continue;
    ctx.globalAlpha = groupAlphaSum[g]! / n;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      if (starGroup[i] !== g) continue;
      const x = starX[i]!;
      const y = starY[i]!;
      const r = starR[i]!;
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
    ctx.fill();
  }

  // Whisper-faint accent glint around a few hero stars (softened over the reading column).
  ctx.globalAlpha = 0.1 * strength;
  ctx.beginPath();
  for (let i = 0; i < count; i += 11) {
    const x = starX[i]!;
    const y = starY[i]!;
    const calm = readingCalm(x, y, width, height, 0.18);
    const haloR = (tile ? 1.5 : 1.4) + (tile ? 0.9 : 1.3) * calm;
    ctx.moveTo(x + haloR, y);
    ctx.arc(x, y, haloR, 0, TAU);
  }
  ctx.fill();
}

function drawMeteor(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  tailLen: number,
  scale: number,
  alpha: number,
  content: Ink,
  accent: Ink,
) {
  if (alpha <= 0.004) return;
  const widthScale = Math.min(1, 0.92 + (scale - 0.88) * 0.4);

  ctx.strokeStyle = accent;
  for (let p = 0; p < TAIL_ACCENT_PASSES.length; p++) {
    const [lenFrac, baseW, alphaWeight] = TAIL_ACCENT_PASSES[p]!;
    const len = tailLen * lenFrac;
    ctx.globalAlpha = Math.min(1, alpha * alphaWeight);
    ctx.lineWidth = baseW * widthScale;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - DIR_X * len, y - DIR_Y * len);
    ctx.stroke();
  }

  ctx.strokeStyle = content;
  for (let p = 0; p < TAIL_CONTENT_PASSES.length; p++) {
    const [lenFrac, baseW, alphaWeight] = TAIL_CONTENT_PASSES[p]!;
    const len = tailLen * lenFrac;
    ctx.globalAlpha = Math.min(1, alpha * alphaWeight);
    ctx.lineWidth = baseW * widthScale;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - DIR_X * len, y - DIR_Y * len);
    ctx.stroke();
  }

  const headScale = Math.min(1.06, Math.max(0.88, scale));
  dot(ctx, x, y, 4 * headScale, accent, alpha * 0.16);
  dot(ctx, x, y, 1.4 * headScale, content, Math.min(1, alpha * 1.02));
}

export const meteor: FullPanePattern = (
  ctx,
  width,
  height,
  time,
  content,
  accent,
  strength,
  tile,
) => {
  drawStarfield(ctx, width, height, time, content, accent, strength, tile);

  const minDim = Math.min(width, height);
  const specs = tile ? TILE_METEORS : PANE_METEORS;
  const travel = tile ? minDim * 0.72 : minDim * 0.42;
  const tailScale = tile ? minDim / 120 : 0.68 + 0.32 * clamp01((minDim - 180) / 360);

  for (let i = 0; i < specs.length; i++) {
    const [ax, ay, idlePhase, speed, baseTailLen, scale] = specs[i]!;
    const phase = fract(idlePhase + (time - IDLE_TIME) * speed);
    const life = smoothstep(0, 0.16, phase) * smoothstep(1, 0.84, phase);
    if (life <= 0.005) continue;

    const offset = (phase - 0.5) * travel;
    const x = ax * width + DIR_X * offset;
    const y = ay * height + DIR_Y * offset;
    const calm = readingCalm(x, y, width, height, 0.25);
    const alpha = strength * life * calm * (0.86 + (scale - 0.88) * 0.65);

    drawMeteor(ctx, x, y, baseTailLen * tailScale, scale, alpha, content, accent);
  }
};
