import { dot, type EdgePattern, type Ink } from "./types";

const STAR_COUNT = 72;
const METEOR_COUNT = 10;
const TAIL_SEGMENTS = 14;
const IDLE_TIME = 1.4;

// Isotropic ~32.1° diagonal trajectory so meteors and tails keep the exact same angle at any aspect ratio.
const TRAJECTORY_ANGLE = 0.56;
const DIR_X = -Math.cos(TRAJECTORY_ANGLE);
const DIR_Y = Math.sin(TRAJECTORY_ANGLE);

// R2 low-discrepancy sequence constants for even, organic starlight across [0..w] × [0..h].
const R2_X = 0.7548776662466927;
const R2_Y = 0.5698402909980532;
const PHI = 0.6180339887498949;

// Framed hero meteors for the square picker tile: [fx, fy, idlePhase, speed, tailLen, scale].
const TILE_METEORS = [
  [0.4, 0.325, 0.44, 0.14, 78, 1.08],
  [0.3, 0.567, 0.62, 0.165, 68, 0.94],
  [0.508, 0.717, 0.48, 0.19, 84, 1.12],
  [0.358, 0.833, 0.56, 0.15, 58, 0.86],
] as const;

const fract = (value: number) => value - Math.floor(value);

const smoothstep = (edge0: number, edge1: number, value: number) => {
  const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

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
  const wakeLen = tailLen * 0.42;
  ctx.globalAlpha = alpha * 0.16;
  ctx.lineWidth = 4.6 * scale;
  ctx.strokeStyle = accent;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x - DIR_X * wakeLen, y - DIR_Y * wakeLen);
  ctx.stroke();

  const segLen = tailLen / TAIL_SEGMENTS;
  for (let j = 0; j < TAIL_SEGMENTS; j++) {
    const t = j / TAIL_SEGMENTS;
    const taper = 1 - t;
    ctx.globalAlpha = alpha * taper * taper;
    ctx.lineWidth = (2.6 - t * 2.05) * scale;
    ctx.strokeStyle = j < 4 ? content : accent;
    ctx.beginPath();
    ctx.moveTo(x - DIR_X * (j * segLen), y - DIR_Y * (j * segLen));
    ctx.lineTo(x - DIR_X * ((j + 1) * segLen), y - DIR_Y * ((j + 1) * segLen));
    ctx.stroke();
  }

  dot(ctx, x, y, 7.2 * scale, accent, alpha * 0.14);
  dot(ctx, x, y, 3.8 * scale, accent, alpha * 0.34);
  dot(ctx, x, y, 2.1 * scale, content, Math.min(1, alpha * 1.15));
}

export const meteor: EdgePattern = (ctx, w, h, time, content, accent, strength, tile) => {
  for (let i = 0; i < STAR_COUNT; i++) {
    const fx = fract((i + 1) * R2_X + 0.13);
    const fy = fract((i + 1) * R2_Y + 0.27);
    const x = (0.02 + fx * 0.96) * w;
    const y = (0.02 + fy * 0.96) * h;
    const hero = i % 7 === 0;
    const radius = hero ? 1.75 : 0.55 + ((i * 3) % 5) * 0.24;
    const twinkle = 0.42 + 0.28 * Math.sin(time * (0.85 + (i % 5) * 0.22) + i * 2.37);
    const alpha = twinkle * strength;
    if (hero) {
      dot(ctx, x, y, radius * 2.5, accent, alpha * 0.22);
      dot(ctx, x, y, radius, content, Math.min(1, alpha * 1.15));
    } else {
      dot(ctx, x, y, radius, i % 5 === 0 ? accent : content, alpha);
    }
  }

  if (tile) {
    const travel = Math.max(w, h) * 1.04;
    for (let i = 0; i < TILE_METEORS.length; i++) {
      const [fx, fy, idlePhase, speed, tailLen, scale] = TILE_METEORS[i]!;
      const phase = fract(idlePhase + (time - IDLE_TIME) * speed);
      const life = smoothstep(0, 0.14, phase) * smoothstep(1, 0.84, phase);
      if (life <= 0.005) continue;
      const offset = (phase - 0.5) * travel;
      const x = fx * w + DIR_X * offset;
      const y = fy * h + DIR_Y * offset;
      drawMeteor(ctx, x, y, tailLen, scale, strength * life, content, accent);
    }
    return;
  }

  const travel = Math.max(w * 1.35, 195);
  for (let i = 0; i < METEOR_COUNT; i++) {
    const band = (i * 7 + 3) % METEOR_COUNT;
    const ax = (0.22 + fract(i * PHI + 0.17) * 0.4) * w;
    const ay = ((band + 0.5) / METEOR_COUNT) * h;
    const speed = 0.12 + (i % 4) * 0.025;
    const phase = fract(time * speed + i * PHI + 0.19);
    const life = smoothstep(0, 0.16, phase) * smoothstep(1, 0.82, phase);
    if (life <= 0.005) continue;
    const offset = (phase - 0.5) * travel;
    const x = ax + DIR_X * offset;
    const y = ay + DIR_Y * offset;
    const scale = 0.82 + (i % 3) * 0.16;
    const tailLen = 52 + ((i * 19) % 36);
    drawMeteor(ctx, x, y, tailLen, scale, strength * life, content, accent);
  }
};
