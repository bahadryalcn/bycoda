import {
  DOT_CELL,
  FAR,
  FIGURE,
  HALF,
  bump,
  clamp01,
  createCodeFigureRunner,
  evalFaceRelief,
  hash,
  normalize,
  segment,
  smoothstep,
} from "./faceShared";
import type { LiveBackgroundPalette, LiveBackgroundScene } from "./types";

const SERENE_HALF_HEIGHT = 0.98;
const SERENE_ASPECT = 0.8;
const SERENE_DEPTH = 0.5;
const SERENE_JAW = 0.55;
const SERENE_LIGHT = normalize(-0.32, -0.42, 0.85);
const relief = { raised: 0, cavity: 0 };

function sereneHeight(u: number, v: number, jaw: number): number {
  evalFaceRelief(u, v, jaw, relief);
  const au = Math.sqrt(u * u + 0.004);
  const across = au - 0.35;
  const crease = 0.035 - 0.9 * across * across;
  const lids =
    0.1 * bump(au, v, 0.35, -0.02, 0.13, 0.05) -
    0.07 * Math.exp(-(((v - crease) / 0.012) ** 2)) * smoothstep(0.16, 0.1, Math.abs(across));
  const smile = 0.04 * bump(au, v, 0.2, 0.6, 0.05, 0.04);
  return (
    0.45 * Math.sqrt(Math.max(0.0001, 1 - u * u - v * v)) +
    relief.raised -
    relief.cavity +
    lids +
    smile
  );
}

let sereneSeam = false;
function sereneTone(u: number, v: number, jaw: number): number {
  const step = 0.01;
  const dx = (sereneHeight(u + step, v, jaw) - sereneHeight(u - step, v, jaw)) / (2 * step);
  const dy = (sereneHeight(u, v + step, jaw) - sereneHeight(u, v - step, jaw)) / (2 * step);
  const [nx, ny, nz] = normalize(-dx * SERENE_DEPTH, -dy * SERENE_DEPTH * SERENE_ASPECT, 1);
  const lambert = nx * SERENE_LIGHT[0] + ny * SERENE_LIGHT[1] + nz * SERENE_LIGHT[2];
  const wrap = clamp01((lambert + 0.25) / 1.25);
  const glint = Math.max(0, nx * HALF[0] + ny * HALF[1] + nz * HALF[2]) ** 30;
  evalFaceRelief(u, v, jaw, relief);
  const occlusion = clamp01(1 - relief.cavity * 4);
  const side = clamp01(1 - 0.28 * u - 0.1 * v);
  const skin = (0.04 + 0.96 * wrap ** 4) * occlusion * side + 0.3 * glint;
  const lift = v - 0.12;
  const reach = Math.hypot(u, lift * (lift < 0 ? 1.15 : 0.9));
  const lit = skin * smoothstep(0.84, 0.28, reach);
  const brow = Math.abs(v + 0.34 - 0.25 * u * u) + Math.max(0, Math.abs(u) - 0.4);
  const flank = segment(u, v, 0.52, -0.22, 0.44, 0.46);
  const seam =
    0.55 * Math.exp(-((Math.min(brow, flank) / 0.014) ** 2)) * smoothstep(0.95, 0.5, reach);
  sereneSeam = seam > lit * 0.9;
  return clamp01(Math.max(lit, seam));
}

/** A calm, softly lit face with closed eyes, surfacing from the dark among slowly drifting dust
 * while the AI replies; its lips part gently with the reply. */
export function createSereneFaceScene(palette: LiveBackgroundPalette): LiveBackgroundScene {
  return createCodeFigureRunner(palette, {
    fontShare: [0.02, 0.019, 0],
    maxCells: [5600, 4800, 0],
    figureCell: DOT_CELL,
    mutation: 0,
    headGlow: 0.88,
    ramp: "··••••",
    minFont: (width, height, tier) =>
      Math.min(width, height) <= 200 ? (tier === FIGURE ? 3.2 : 4) : 6,
    populate({ width, height, addGrid, buildGrids, push }) {
      const compact = Math.min(width, height) <= 200;
      const wide = smoothstep(220, 360, width);
      const scale = Math.min(height / 1.86, width / 1.6);
      const centerX = width / 2;
      const faceHalfHeight = SERENE_HALF_HEIGHT * scale;
      const faceHalfWidth = faceHalfHeight * SERENE_ASPECT;
      const faceY = height * 0.44;
      const toU = (px: number) => (px - centerX) / faceHalfWidth;
      const toV = (py: number) => (py - faceY) / faceHalfHeight;

      addGrid(FAR, 0, 0, width, 2.2, 30);
      addGrid(
        FIGURE,
        centerX - 0.92 * faceHalfWidth,
        faceY - 0.78 * faceHalfHeight,
        centerX + 0.92 * faceHalfWidth,
        0,
        1,
        faceY + 1.05 * faceHalfHeight,
      );

      const grids = buildGrids();
      const shadeScale = compact ? 0.96 : 0.85;
      const ditherBase = compact ? 0.04 : 0.07;
      const ditherSpread = compact ? 0.2 : 0.28;

      for (const grid of grids) {
        const { stepX, stepY } = grid;
        for (let row = 0; row < grid.rows; row++) {
          const py = grid.top + (row + 0.5) * stepY;
          const verticalFade = smoothstep(0.52, 0.32, Math.abs(py / height - 0.5));
          for (let col = 0; col < grid.cols; col++) {
            const px = grid.left + (col + 0.5) * stepX;
            const columnId = grid.firstColumn + col;
            const u = toU(px);
            const v = toV(py);
            const wake = hash(columnId, row, 7) * 0.35 + clamp01(Math.hypot(u, v) / 1.4) * 0.65;
            if (grid.tier === FIGURE) {
              const closed = sereneTone(u, v, 0);
              const seam = sereneSeam;
              const open = sereneTone(u, v, SERENE_JAW);
              const tone = Math.max(closed, open);
              if (tone < ditherBase + hash(columnId, row, 41) * ditherSpread) continue;
              push(
                grid,
                col,
                row,
                closed * shadeScale,
                open * shadeScale,
                0,
                seam ? 0 : 2,
                wake * 0.8,
                0,
              );
              continue;
            }
            const dx = Math.abs(px - centerX);
            const reach = Math.hypot(u * 0.9, v * 0.8);
            const hidden = smoothstep(1.25, 0.7, reach);
            const near = Math.exp(-Math.max(0, reach - 1) / 0.8);
            const flank = wide * smoothstep(width * 0.14, width * 0.34, dx);
            const outerFade = smoothstep(0.52, 0.45, dx / width);
            const flankWave = 0.72 + 0.28 * Math.sin(columnId * 0.65 + (py / height) * 3.1);
            const haloDust = (0.14 + 0.3 * near) * verticalFade * outerFade;
            const flankDust = 0.44 * flank * flankWave * verticalFade * outerFade;
            const gain = Math.max(haloDust, flankDust) * (1 - 0.95 * hidden);
            if (gain < 0.045 || hash(columnId, 31) > 0.55) continue;
            push(grid, col, row, 0, 0, gain, 2, wake, 0);
          }
        }
      }
    },
  });
}
