import {
  CODE,
  DENSE,
  FAR,
  FIGURE,
  HALF,
  HEAD_GLOW,
  HEAD_Y,
  LIGHT,
  RAIN_CELL,
  RIM_LIGHT,
  clamp01,
  createCodeFigureRunner,
  evalFaceRelief,
  hash,
  headDistance,
  headLocal,
  normalize,
  silhouetteDistance,
  smoothstep,
} from "./faceShared";
import type { LiveBackgroundPalette, LiveBackgroundScene } from "./types";

export { mouthOpening } from "./faceShared";
export { createCodeVisageScene } from "./codeVisage";
export { createSereneFaceScene } from "./sereneFace";

const FACE_DEPTH = 0.34;
const BEVEL = 0.2;
const relief = { raised: 0, cavity: 0 };

function faceHeight(u: number, v: number, jaw: number): number {
  const base = Math.sqrt(Math.max(0.0001, 1 - u * u - v * v));
  evalFaceRelief(u, v, jaw, relief);
  return base + relief.raised - relief.cavity;
}

function bustHeight(x: number, y: number, jaw: number): number {
  const distance = silhouetteDistance(x, y);
  if (distance >= 0) return 0;
  const t = clamp01(-distance / BEVEL);
  const body = BEVEL * Math.sqrt(1 - (1 - t) * (1 - t));
  const onHead = smoothstep(0.02, -0.08, headDistance(x, y));
  if (onHead === 0) return body;
  const [u, v] = headLocal(x, y);
  const face = faceHeight(u, v, jaw) * FACE_DEPTH;
  return body + (Math.max(body, face) - body) * onHead;
}

let shadeDiffuse = 0;
let shadeRim = 0;
let shadeGlint = 0;
function shadeBust(x: number, y: number, jaw: number) {
  const step = 0.007;
  const dx = (bustHeight(x + step, y, jaw) - bustHeight(x - step, y, jaw)) / (2 * step);
  const dy = (bustHeight(x, y + step, jaw) - bustHeight(x, y - step, jaw)) / (2 * step);
  const [nx, ny, nz] = normalize(-dx, -dy, 1);
  shadeDiffuse = Math.max(0, nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]);
  shadeRim = (1 - nz) ** 2 * Math.max(0, nx * RIM_LIGHT[0] + ny * RIM_LIGHT[1]);
  shadeGlint = Math.max(0, nx * HALF[0] + ny * HALF[1] + nz * HALF[2]) ** 28;
}

const litTone = () => clamp01(0.12 + 0.7 * shadeDiffuse ** 1.6 + 0.9 * shadeRim + 0.4 * shadeGlint);

/** A luminous figure of code: a lit sculpture whose surface is falling code, condensing out of
 * faint rain while the AI replies. */
export function createLatentFaceScene(palette: LiveBackgroundPalette): LiveBackgroundScene {
  return createCodeFigureRunner(palette, {
    fontShare: [0.019, 0.02, 0],
    maxCells: [6800, 7200, 0],
    figureCell: RAIN_CELL,
    mutation: 1,
    headGlow: HEAD_GLOW,
    minFont: (width, height, tier) =>
      Math.min(width, height) <= 200 ? (tier === FIGURE ? 3 : 3.5) : 6,
    populate({ width, height, addGrid, buildGrids, push }) {
      const scale = Math.min(height / 1.78, width / 1.6);
      const centerX = width / 2;
      const centerY = height * 0.08 + 0.96 * scale;
      const bottom = (height - centerY) / scale;
      const toX = (px: number) => (px - centerX) / scale;
      const toY = (py: number) => (py - centerY) / scale;
      const compact = width <= 220;

      const figureLeft = centerX - 1.42 * scale;
      const figureRight = centerX + 1.42 * scale;
      const figureTop = centerY - 1.04 * scale;
      addGrid(FAR, 0, 0, width, 6, 16);
      addGrid(FIGURE, figureLeft, figureTop, figureRight, 9, 18);

      const grids = buildGrids();
      for (const grid of grids) {
        const { stepX, stepY } = grid;
        const halfCell = (0.5 * Math.hypot(stepX, stepY)) / scale;
        for (let row = 0; row < grid.rows; row++) {
          const py = grid.top + (row + 0.5) * stepY;
          const y = toY(py);
          const fade = smoothstep(bottom + 0.02, bottom - 0.42, y);
          const pyNorm = py / height;
          const verticalFade = smoothstep(-0.02, 0.12, pyNorm) * smoothstep(1.02, 0.84, pyNorm);
          for (let col = 0; col < grid.cols; col++) {
            const px = grid.left + (col + 0.5) * stepX;
            const x = toX(px);
            const distance = silhouetteDistance(x, y);
            const columnId = grid.firstColumn + col;
            const radial = clamp01(Math.hypot(x, (y - HEAD_Y) * 0.9) / 1.5);
            const reveal = hash(columnId, row, 7) * 0.55 + radial * 0.45;

            if (grid.tier === FAR) {
              if (distance < halfCell) continue;
              const aura = 0.42 * Math.exp(-distance / 0.25) * fade;
              const flank = compact
                ? 0
                : smoothstep(width * 0.16, width * 0.36, Math.abs(px - centerX));
              const curtain = flank * (0.28 + 0.24 * hash(columnId, 31)) * verticalFade;
              const gain = Math.min(0.62, aura + curtain * (1 - 0.5 * aura));
              if (gain < 0.045) continue;
              push(grid, col, row, 0, 0, gain, 2, reveal, CODE);
              continue;
            }

            if (distance > halfCell * 0.35) continue;
            const coverage = smoothstep(halfCell * 0.35, -halfCell * 0.6, distance);
            const solid = fade * smoothstep(1.2, 0.72, Math.abs(x));
            const outsideHead = headDistance(x, y);
            const chin =
              outsideHead > 0 && y > HEAD_Y + 0.3
                ? 0.25 + 0.75 * smoothstep(0, 0.18, outsideHead)
                : 1;
            shadeBust(x, y, 0);
            const closed = chin * litTone();
            let open = closed;
            if (outsideHead < 0.02) {
              shadeBust(x, y, 1);
              open = chin * litTone();
            }
            const lit = Math.max(closed, open) > hash(columnId, row, 41) * 0.22;
            const bodyScale = compact ? 0.88 : 0.75;
            const body = lit ? coverage * solid * closed * bodyScale : 0;
            const bodyOpen = lit ? coverage * solid * open * bodyScale : 0;
            const gain = (0.4 + 0.6 * closed) * coverage * Math.max(0.3, fade);
            if (Math.max(body, bodyOpen) + gain < 0.04) continue;
            const pool = closed > 0.55 ? DENSE : closed > 0.22 ? 1 : 0;
            push(grid, col, row, body, bodyOpen, gain, compact ? 0.65 : 0.58, reveal, pool);
          }
        }
      }
    },
  });
}
