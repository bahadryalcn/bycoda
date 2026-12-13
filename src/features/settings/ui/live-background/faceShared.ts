import type { LiveBackgroundPalette, LiveBackgroundScene } from "./types";

/** Code glyphs in three weights. Lit surfaces use the dense digits, shadows thin punctuation, so
 * light reads through glyph density as well as alpha. Heavy marks (#, @, &, %) read as blots at
 * these sizes and are left out. */
export const GLYPHS = ".:;-,'" + "+=<>/()[]{}*~" + "0123456789abcdef";
/** [start, length] of each glyph pool: faint, medium, dense, and any code glyph. */
export const POOLS: readonly (readonly [number, number])[] = [
  [0, 6],
  [6, 13],
  [19, 16],
  [6, 29],
];
export const DENSE = 2;
export const CODE = 3;
/** Glyph cells in em units. Rain grids leave air between columns, so they read as falling
 * streams rather than lines of text; contour grids pack tighter to trace a clean edge. */
export const RAIN_CELL = [0.82, 1.12] as const;
export const CONTOUR_CELL = [0.62, 1.2] as const;
/** Square cells for halftone figures: dots, not lines of text. */
export const DOT_CELL = [0.72, 0.72] as const;
export const ALPHA_LEVELS = 24;
export const MIN_LEVEL = 1;
export const ENERGY_RUSH = 9;
export const SYLLABLES_PER_SECOND = 3.4;
export const HEAD_GLOW = 0.9;
export const TIERS = 3;
export const FAR = 0;
export const FIGURE = 1;
export const NEAR = 2;
export const GROUPS = TIERS * 2;

export const HEAD_Y = -0.42;
export const HEAD_RX = 0.42;
export const HEAD_RY = 0.54;
export const JAW_TAPER = 0.16;
export const CRANIUM_ROUNDNESS = 2.3;
export const JAW_ROUNDNESS = 2.15;

export const normalize = (x: number, y: number, z: number) => {
  const length = Math.hypot(x, y, z);
  return [x / length, y / length, z / length] as const;
};
export const LIGHT = normalize(-0.5, -0.55, 0.68);
export const HALF = normalize(LIGHT[0], LIGHT[1], LIGHT[2] + 1);
export const RIM_LIGHT = normalize(0.7, -0.72, 0);

export const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
export const smoothstep = (from: number, to: number, value: number) => {
  const t = clamp01((value - from) / (to - from));
  return t * t * (3 - 2 * t);
};

/** Integer hash to [0, 1): layout and glyph choice are fixed for a given time, never random. */
export function hash(a: number, b: number, c = 0): number {
  let h = Math.imul(a + 0x9e3779b9, 374761393) ^ Math.imul(b + 0x85ebca6b, 668265263);
  h = Math.imul(h ^ c ^ (h >>> 15), 2246822519);
  h = Math.imul(h ^ (h >>> 13), 3266489917);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function trailAt(head: number, row: number, trail: number): number {
  const behind = head - row;
  return behind >= 0 && behind < trail ? (1 - behind / trail) ** 1.6 : 0;
}

export function smoothMin(a: number, b: number, k: number): number {
  const h = clamp01(0.5 + (0.5 * (b - a)) / k);
  return b + (a - b) * h - k * h * (1 - h);
}

export function ellipse(
  x: number,
  y: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
): number {
  return (Math.hypot((x - cx) / rx, (y - cy) / ry) - 1) * Math.min(rx, ry);
}

export function box(x: number, y: number, cx: number, cy: number, hx: number, hy: number): number {
  const dx = Math.abs(x - cx) - hx;
  const dy = Math.abs(y - cy) - hy;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0);
}

export function segment(u: number, v: number, u0: number, v0: number, u1: number, v1: number) {
  const pu = u1 - u0;
  const pv = v1 - v0;
  const t = clamp01(((u - u0) * pu + (v - v0) * pv) / (pu * pu + pv * pv));
  return Math.hypot(u - u0 - t * pu, v - v0 - t * pv);
}

export function bump(u: number, v: number, cu: number, cv: number, su: number, sv: number): number {
  return Math.exp(-(((u - cu) / su) ** 2) - ((v - cv) / sv) ** 2);
}

/** Deterministic speech rhythm: syllables of varying size with occasional pauses, closed
 * once the reply ends. */
export function mouthOpening(time: number, presence: number, energy = 0): number {
  if (presence <= 0) return 0;
  const beat = time * SYLLABLES_PER_SECOND;
  const syllable = Math.floor(beat);
  const size = hash(syllable, 23);
  if (size < 0.12) return 0;
  const phase = Math.sin((beat - syllable) * Math.PI);
  return presence * (0.45 + 0.55 * size) * (0.8 + 0.2 * energy) * phase ** 0.7;
}

export function headLocal(x: number, y: number): readonly [number, number] {
  const v = (y - HEAD_Y) / HEAD_RY;
  return [(x / HEAD_RX) * (1 + JAW_TAPER * Math.max(0, v) ** 1.5), v];
}

export function headDistance(x: number, y: number): number {
  const [u, v] = headLocal(x, y);
  const n = v < 0 ? CRANIUM_ROUNDNESS : JAW_ROUNDNESS;
  return ((Math.abs(u) ** n + Math.abs(v) ** n) ** (1 / n) - 1) * Math.min(HEAD_RX, HEAD_RY);
}

export function silhouetteDistance(x: number, y: number): number {
  const head = headDistance(x, y);
  const ears = ellipse(Math.abs(x), y, HEAD_RX + 0.005, HEAD_Y + 0.04, 0.055, 0.12);
  const neck = box(x, y, 0, 0.24, 0.2, 0.2);
  const shoulders = ellipse(x, y, 0, 1.02, 1.32, 0.58);
  return smoothMin(smoothMin(smoothMin(head, ears, 0.04), neck, 0.08), shoulders, 0.36);
}

export type ReliefOut = { raised: number; cavity: number };
export function evalFaceRelief(u: number, v: number, jaw: number, out: ReliefOut) {
  const au = Math.sqrt(u * u + 0.004);
  const drop = jaw * 0.09;
  const lv = v > 0.64 ? v - drop : v;
  out.raised =
    0.12 * bump(au, v, 0.37, -0.2, 0.3, 0.07) +
    0.26 * bump(au, v, 0.35, -0.03, 0.11, 0.03) +
    0.14 * bump(u, v, 0, 0.12, 0.07, 0.23) +
    0.16 * bump(u, v, 0, 0.33, 0.11, 0.08) +
    0.07 * bump(au, v, 0.13, 0.37, 0.07, 0.05) +
    0.045 * bump(au, v, 0.56, 0.24, 0.2, 0.08) +
    0.13 * bump(u, v, 0, 0.59, 0.19, 0.05) +
    0.15 * bump(u, lv, 0, 0.73, 0.16, 0.06) +
    0.1 * bump(u, lv, 0, 0.92, 0.18, 0.1);
  out.cavity =
    0.16 * bump(au, v, 0.36, -0.06, 0.15, 0.08) +
    0.08 * bump(au, v, 0.08, 0.43, 0.04, 0.03) +
    0.08 * bump(au, v, 0.5, 0.56, 0.15, 0.15) +
    0.1 * bump(u, v, 0, 0.66 + drop * 0.5, 0.2, 0.025) +
    0.45 * jaw * bump(u, v, 0, 0.665 + drop * 0.5, 0.13, 0.02 + jaw * 0.05) +
    0.05 * bump(u, lv, 0, 0.82, 0.16, 0.04);
}

export type FigureColumn = { speed: number; offset: number; trail: number; period: number };
export type FigureGrid = {
  tier: number;
  font: number;
  stepX: number;
  stepY: number;
  left: number;
  top: number;
  cols: number;
  rows: number;
  firstColumn: number;
};

export type PushCell = (
  grid: FigureGrid,
  col: number,
  row: number,
  body: number,
  bodyOpen: number,
  gain: number,
  spark: number,
  reveal: number,
  pool: number,
) => void;

export type AddGrid = (
  tier: number,
  left: number,
  top: number,
  right: number,
  speed: number,
  trail: number,
  bottomEdge?: number,
) => void;

export type CodeFigureDefinition = {
  fontShare: readonly [number, number, number];
  maxCells: readonly [number, number, number];
  figureCell: readonly [number, number];
  mutation: number;
  headGlow: number;
  ramp?: string;
  figureFontWeight?: string;
  minFont?: (width: number, height: number, tier: number) => number;
  populate: (params: {
    width: number;
    height: number;
    addGrid: AddGrid;
    buildGrids: () => readonly FigureGrid[];
    push: PushCell;
  }) => void;
};

/** Shared zero-allocation grid figure renderer used by latent-face, code-visage and serene-face. */
export function createCodeFigureRunner(
  palette: LiveBackgroundPalette,
  def: CodeFigureDefinition,
): LiveBackgroundScene {
  let width = 0;
  let height = 0;
  const fonts = [6, 6, 6];
  const fontStrings = ["", "", ""];
  let columns: FigureColumn[] = [];
  let cellX = new Float32Array(0);
  let cellY = new Float32Array(0);
  let cellCol = new Uint16Array(0);
  let cellRow = new Uint16Array(0);
  let cellTier = new Uint8Array(0);
  let cellBody = new Float32Array(0);
  let cellBodyOpen = new Float32Array(0);
  let cellGain = new Float32Array(0);
  let cellSpark = new Float32Array(0);
  let cellPool = new Uint8Array(0);
  let cellReveal = new Float32Array(0);
  let cellGlow = new Float32Array(0);
  let cellAccent = new Uint8Array(0);
  let cellAlpha = new Float32Array(0);
  let cellTone = new Float32Array(0);
  let order = new Uint32Array(0);
  const bucketStart = new Uint32Array(GROUPS * (ALPHA_LEVELS + 1) + 1);
  const bucketFill = new Uint32Array(GROUPS * (ALPHA_LEVELS + 1));
  let cellBucket = new Uint16Array(0);
  let count = 0;
  let rush = 0;

  const push: PushCell = (grid, col, row, body, bodyOpen, gain, spark, reveal, pool) => {
    cellX[count] = grid.left + (col + 0.5) * grid.stepX;
    cellY[count] = grid.top + (row + 0.5) * grid.stepY;
    cellCol[count] = grid.firstColumn + col;
    cellRow[count] = row;
    cellTier[count] = grid.tier;
    cellBody[count] = body;
    cellBodyOpen[count] = bodyOpen;
    cellGain[count] = gain;
    cellSpark[count] = spark;
    cellReveal[count] = reveal;
    cellPool[count] = pool;
    count++;
  };

  return {
    resize(nextWidth, nextHeight) {
      width = Math.max(0, nextWidth);
      height = Math.max(0, nextHeight);
      count = 0;
      columns = [];
      rush = 0;
      if (width < 2 || height < 2) return;

      const grids: FigureGrid[] = [];
      const refScale = Math.min(height / 1.82, width / 1.6);
      const addGrid: AddGrid = (tier, left, top, right, speed, trail, bottomEdge = height) => {
        left = Math.max(0, left);
        right = Math.min(width, right);
        top = Math.max(0, top);
        bottomEdge = Math.min(height, bottomEdge);
        const area = (right - left) * (bottomEdge - top);
        if (area <= 0) return;
        const [cellWidth, cellHeight] = tier === FIGURE ? def.figureCell : RAIN_CELL;
        const floorFont = def.minFont ? def.minFont(width, height, tier) : 6;
        const font = Math.max(
          floorFont,
          refScale * def.fontShare[tier]!,
          Math.sqrt(area / (def.maxCells[tier]! * cellWidth * cellHeight)),
        );
        const stepX = font * cellWidth;
        const stepY = font * cellHeight;
        const cols = Math.max(1, Math.floor((right - left) / stepX));
        const rows = Math.max(1, Math.floor((bottomEdge - top) / stepY));
        const grid: FigureGrid = {
          tier,
          font,
          stepX,
          stepY,
          left: left + (right - left - cols * stepX) / 2,
          top,
          cols,
          rows,
          firstColumn: columns.length,
        };
        for (let col = 0; col < cols; col++) {
          const id = columns.length;
          const length = trail * (0.6 + hash(id, 11) * 0.9);
          const period = rows + length + Math.floor(hash(id, 13) * rows * 0.9);
          columns.push({
            speed: speed * (0.65 + hash(id, 17) * 0.7),
            offset: hash(id, 19) * period,
            trail: length,
            period,
          });
        }
        fonts[tier] = font;
        const weight = tier === FIGURE && def.figureFontWeight ? `${def.figureFontWeight} ` : "";
        fontStrings[tier] = `${weight}${font}px ${palette.monoFont}`;
        grids.push(grid);
      };

      const buildGrids = () => {
        const capacity = grids.reduce((sum, grid) => sum + grid.cols * grid.rows, 0);
        cellX = new Float32Array(capacity);
        cellY = new Float32Array(capacity);
        cellCol = new Uint16Array(capacity);
        cellRow = new Uint16Array(capacity);
        cellTier = new Uint8Array(capacity);
        cellBody = new Float32Array(capacity);
        cellBodyOpen = new Float32Array(capacity);
        cellGain = new Float32Array(capacity);
        cellSpark = new Float32Array(capacity);
        cellPool = new Uint8Array(capacity);
        cellReveal = new Float32Array(capacity);
        cellGlow = new Float32Array(capacity);
        cellAccent = new Uint8Array(capacity);
        cellAlpha = new Float32Array(capacity);
        cellTone = new Float32Array(capacity);
        cellBucket = new Uint16Array(capacity);
        order = new Uint32Array(capacity);
        return grids;
      };

      def.populate({ width, height, addGrid, buildGrids, push });
    },

    draw(ctx, time, delta, signal) {
      ctx.clearRect(0, 0, width, height);
      const presence = clamp01(signal.presence);
      if (count === 0 || presence === 0) return;
      const energy = clamp01(signal.energy ?? 0);
      rush += Math.max(0, Math.min(delta, 0.1)) * energy * ENERGY_RUSH;
      const level = (0.35 + 0.65 * presence) * (0.9 + 0.1 * energy);
      const kindle = presence * 1.25;
      const mouth = mouthOpening(time, presence * clamp01(signal.speaking ?? 1), energy);

      for (let i = 0; i < count; i++) {
        cellAlpha[i] = 0;
        cellGlow[i] = 0;
        cellAccent[i] = 0;
        const reveal = smoothstep(cellReveal[i]!, cellReveal[i]! + 0.2, kindle);
        if (reveal === 0) continue;
        const gain = cellGain[i]!;
        let stream = 0;
        if (gain > 0) {
          const column = columns[cellCol[i]!]!;
          const head = (column.offset + time * column.speed + rush) % column.period;
          stream = trailAt(head, cellRow[i]!, column.trail);
        }
        const body = cellBody[i]! + (cellBodyOpen[i]! - cellBody[i]!) * mouth;
        cellTone[i] = Math.min(1, body + gain * stream);
        cellAlpha[i] = reveal * level * cellTone[i]!;
        cellGlow[i] = stream;
        cellAccent[i] = stream > def.headGlow || body > cellSpark[i]! ? 1 : 0;
      }

      const levels = ALPHA_LEVELS + 1;
      bucketFill.fill(0);
      for (let i = 0; i < count; i++) {
        const quantized = Math.round(cellAlpha[i]! * ALPHA_LEVELS);
        const group = cellTier[i]! * 2 + cellAccent[i]!;
        const bucket = quantized < MIN_LEVEL ? 0xffff : group * levels + quantized;
        cellBucket[i] = bucket;
        if (bucket !== 0xffff) bucketFill[bucket]!++;
      }
      bucketStart[0] = 0;
      for (let b = 0; b < GROUPS * levels; b++) {
        bucketStart[b + 1] = bucketStart[b]! + bucketFill[b]!;
        bucketFill[b] = bucketStart[b]!;
      }
      for (let i = 0; i < count; i++) {
        const bucket = cellBucket[i]!;
        if (bucket !== 0xffff) order[bucketFill[bucket]!++] = i;
      }

      const ramp = def.ramp;
      ctx.save();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (let group = 0; group < GROUPS; group++) {
        if (bucketStart[group * levels] === bucketStart[(group + 1) * levels]) continue;
        const tier = group >> 1;
        ctx.font = fontStrings[tier]!;
        ctx.fillStyle = group % 2 === 1 ? palette.accent : palette.content;
        for (let quantized = MIN_LEVEL; quantized < levels; quantized++) {
          const bucket = group * levels + quantized;
          const from = bucketStart[bucket]!;
          const to = bucketStart[bucket + 1]!;
          if (from === to) continue;
          ctx.globalAlpha = quantized / ALPHA_LEVELS;
          for (let k = from; k < to; k++) {
            const i = order[k]!;
            const col = cellCol[i]!;
            const row = cellRow[i]!;
            if (ramp) {
              const step = Math.min(ramp.length - 1, Math.floor(cellTone[i]! * ramp.length));
              ctx.fillText(ramp[step]!, cellX[i]!, cellY[i]!);
              continue;
            }
            const glow = cellGlow[i]!;
            const rate = def.mutation * (0.25 + hash(col, row, 3) * 0.8 + glow * 9);
            const [start, length] = POOLS[glow > def.headGlow ? DENSE : cellPool[i]!]!;
            const index = start + Math.floor(hash(col, row, Math.floor(time * rate)) * length);
            ctx.fillText(GLYPHS[index]!, cellX[i]!, cellY[i]!);
          }
        }
      }
      ctx.restore();
    },
  };
}
