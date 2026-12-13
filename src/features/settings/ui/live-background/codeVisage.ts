import {
  CODE,
  CONTOUR_CELL,
  DENSE,
  FAR,
  FIGURE,
  HALF,
  HEAD_GLOW,
  LIGHT,
  NEAR,
  box,
  clamp01,
  createCodeFigureRunner,
  hash,
  normalize,
  segment,
  smoothstep,
} from "./faceShared";
import type { LiveBackgroundPalette, LiveBackgroundScene } from "./types";

const VISAGE_HALF_HEIGHT = 0.95;
const VISAGE_ASPECT = 0.84;
const PLATE = 0.06;
const PLATE_BEVEL = 0.028;

function tiltedBox(
  u: number,
  v: number,
  cu: number,
  cv: number,
  hu: number,
  hv: number,
  angle: number,
) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const du = u - cu;
  const dv = v - cv;
  return box(c * du + s * dv, -s * du + c * dv, 0, 0, hu, hv);
}

const plate = (distance: number, bevel = PLATE_BEVEL) => smoothstep(0, -bevel, distance);

let visageHeight = 0;
let visageCover = 0;
let visageEye = 0;
let visageMouth = 0;

function machineFace(u: number, v: number, jaw: number) {
  const au = Math.abs(u);
  const brow = plate(tiltedBox(au, v, 0.34, -0.38, 0.26, 0.062, -0.2));
  const socket = plate(tiltedBox(au, v, 0.32, -0.2, 0.17, 0.06, -0.14) - 0.03, 0.05);
  const slit = tiltedBox(au, v, 0.32, -0.2, 0.125, 0.016, -0.14);
  const along = clamp01((v + 0.26) / 0.48);
  const noseWidth = 0.028 + 0.06 * along;
  const ridge = Math.max(au - noseWidth, Math.abs(v + 0.02) - 0.24);
  const nose = ridge < 0 ? (1 - au / noseWidth) * (0.45 + 0.55 * along) : 0;
  const noseBase = plate(tiltedBox(au, v, 0.06, 0.25, 0.07, 0.03, 0.25));
  const vents = plate(box(au, v, 0.055, 0.262, 0.022, 0.006), 0.008);
  const cheek = plate(tiltedBox(au, v, 0.47, 0.02, 0.16, 0.05, -0.3));
  const seam = Math.exp(-((segment(au, v, 0.34, 0.08, 0.28, 0.5) / 0.008) ** 2));
  const opening = 0.012 + 0.09 * jaw;
  const upperLip = plate(box(u, v, 0, 0.45, 0.25, 0.034));
  const slot = box(u, v, 0, 0.5 + opening / 2, 0.21, opening / 2);
  const lowerLip = plate(box(u, v, 0, 0.55 + opening, 0.21, 0.034));
  const chin = plate(box(u, v, 0, 0.68 + opening, 0.14, 0.05));
  const mouth = plate(slot, 0.008);
  const shell = smoothstep(0.04, -0.12, Math.hypot(u / 0.8, (v - 0.08) / 0.9) - 1);
  const curve = -0.14 * (u * u * 0.9 + v * v * 0.35);
  visageHeight =
    curve +
    PLATE *
      (brow +
        0.65 * cheek +
        0.9 * nose +
        0.7 * noseBase +
        0.75 * upperLip +
        0.7 * lowerLip +
        0.55 * chin -
        0.8 * socket -
        0.6 * vents -
        0.35 * seam -
        1.2 * mouth);
  visageCover = Math.max(
    brow,
    cheek,
    Math.min(1, nose * 3),
    noseBase,
    upperLip,
    lowerLip,
    0.8 * chin,
    0.45 * socket,
    0.2 * shell,
  );
  visageEye = smoothstep(0.014, -0.006, slit) + 0.5 * Math.exp(-Math.max(0, slit) / 0.035) * socket;
  const vent = 0.5 + 0.5 * Math.cos((u / 0.05) * Math.PI * 2);
  visageMouth = mouth * clamp01(jaw * 2.2) * (0.45 + 0.55 * vent);
}

let visageGlow = false;
function visageTone(u: number, v: number, jaw: number): number {
  const step = 0.008;
  machineFace(u + step, v, jaw);
  const right = visageHeight;
  machineFace(u - step, v, jaw);
  const left = visageHeight;
  machineFace(u, v + step, jaw);
  const down = visageHeight;
  machineFace(u, v - step, jaw);
  const up = visageHeight;
  machineFace(u, v, jaw);
  const [nx, ny, nz] = normalize(
    -(right - left) / (2 * step) / VISAGE_ASPECT,
    -(down - up) / (2 * step),
    1,
  );
  const lambert = Math.max(0, nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]);
  const glint = Math.max(0, nx * HALF[0] + ny * HALF[1] + nz * HALF[2]) ** 24;
  const side = clamp01(0.86 - 0.52 * u - 0.14 * v);
  const metal = visageCover * (0.06 + 0.94 * lambert ** 1.8 + 0.5 * glint) * side;
  const own = Math.max(visageEye, visageMouth);
  visageGlow = own > metal;
  const emerge = smoothstep(1, 0.4, Math.hypot(u * 0.92, (v - 0.04) * 0.9));
  return clamp01(Math.max(metal, own)) * (visageGlow ? Math.max(emerge, 0.75) : emerge);
}

/** A machine face emerging from the dark inside layered code rain: only its brows, eyes, nose,
 * cheekbones and mouth catch the light, and the mouth opens and glows with the reply. */
export function createCodeVisageScene(palette: LiveBackgroundPalette): LiveBackgroundScene {
  return createCodeFigureRunner(palette, {
    fontShare: [0.021, 0.0165, 0.036],
    maxCells: [3800, 5000, 1400],
    figureCell: CONTOUR_CELL,
    mutation: 1,
    headGlow: HEAD_GLOW,
    figureFontWeight: "500",
    minFont: (width, height, tier) =>
      Math.min(width, height) <= 200 ? (tier === FIGURE ? 2.6 : tier === FAR ? 3.5 : 4.5) : 6,
    populate({ width, height, addGrid, buildGrids, push }) {
      const compact = Math.min(width, height) <= 200;
      const wide = width > 220;
      const scale = compact
        ? Math.min(height / 1.72, width / 1.52)
        : Math.min(height / 1.86, width / 1.6);
      const centerX = width / 2;
      const faceHalfHeight = VISAGE_HALF_HEIGHT * scale;
      const faceHalfWidth = faceHalfHeight * VISAGE_ASPECT;
      const faceY = height * 0.44;
      const toU = (px: number) => (px - centerX) / faceHalfWidth;
      const toV = (py: number) => (py - faceY) / faceHalfHeight;

      addGrid(FAR, 0, 0, width, 7, 22);
      addGrid(
        FIGURE,
        centerX - 0.86 * faceHalfWidth,
        faceY - 0.6 * faceHalfHeight,
        centerX + 0.86 * faceHalfWidth,
        0,
        1,
        faceY + 0.92 * faceHalfHeight,
      );
      addGrid(NEAR, 0, 0, width, 13, 14);

      const grids = buildGrids();
      const flankAt = (px: number) =>
        wide ? smoothstep(width * 0.14, width * 0.34, Math.abs(px - centerX)) : 0;
      const envelope = (px: number, py: number, flank: number) => {
        const edgeY = smoothstep(0, height * 0.12, py) * smoothstep(height, height * 0.88, py);
        if (!wide) {
          const edgeX = smoothstep(0, width * 0.08, px) * smoothstep(width, width * 0.92, px);
          return (0.55 + 0.45 * edgeX) * (0.45 + 0.55 * edgeY);
        }
        return (0.38 + 0.62 * flank) * (0.25 + 0.75 * edgeY);
      };

      const bodyGain = compact ? 0.98 : 0.9;
      const ditherSpan = compact ? 0.14 : 0.22;

      for (const grid of grids) {
        const { stepX, stepY } = grid;
        for (let row = 0; row < grid.rows; row++) {
          const py = grid.top + (row + 0.5) * stepY;
          for (let col = 0; col < grid.cols; col++) {
            const px = grid.left + (col + 0.5) * stepX;
            const columnId = grid.firstColumn + col;
            const u = toU(px);
            const v = toV(py);
            const wake = hash(columnId, row, 7) * 0.5 + clamp01(Math.hypot(u, v + 0.2) / 1.6) * 0.5;
            if (grid.tier === FIGURE) {
              const closed = visageTone(u, v, 0);
              const closedGlow = visageGlow;
              const open = visageTone(u, v, 1);
              const openGlow = visageGlow && open > closed + 0.1;
              if (Math.max(closed, open) < 0.05) continue;
              if (Math.max(closed, open) < 0.04 + hash(columnId, row, 41) * ditherSpan) continue;
              const spark = closedGlow ? 0 : openGlow ? closed + 0.06 : 2;
              const tone = Math.max(closed, open);
              const pool = closedGlow || tone > 0.55 ? DENSE : tone > 0.22 ? 1 : 0;
              push(
                grid,
                col,
                row,
                Math.min(1, closed * bodyGain),
                Math.min(1, open * bodyGain),
                0,
                spark,
                wake * 0.7,
                pool,
              );
              continue;
            }
            const reach = Math.hypot(u * 0.86, v * 0.8);
            const hidden = smoothstep(1.3, 0.7, reach);
            const flank = flankAt(px);
            const light = envelope(px, py, flank) * (1 - 0.94 * hidden);
            const rimSpill = Math.exp(-Math.max(0, reach - 1) / 0.65);
            const spill = 0.28 + 0.72 * Math.max(rimSpill, flank * 0.86);
            if (grid.tier === NEAR) {
              if (hash(columnId, 29) > 0.34) continue;
              const gain = (0.3 + 0.52 * spill) * light;
              if (gain < 0.06) continue;
              push(grid, col, row, 0, 0, gain, 2, wake, CODE);
              continue;
            }
            const gain = (0.24 + 0.64 * spill) * light;
            if (gain < 0.05) continue;
            push(grid, col, row, 0, 0, gain, 2, wake, CODE);
          }
        }
      }
    },
  });
}
