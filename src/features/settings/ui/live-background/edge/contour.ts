import { calmReadingColumn, type FullPanePattern } from "./types";

/**
 * A topographic sheet: real isolines of one slowly drifting height field, extracted with marching
 * squares and joined into smooth curves. The summits stand on the flanks and the reading column
 * lies in the valley between them, so the lines thin out there by themselves.
 */
const MAX_CELLS = 1300;
const LEVELS = 15;
const FIRST_LEVEL = 0.13;
const LEVEL_STEP = 0.067;
const INDEX_EVERY = 4;
const GLOW_SPAN = LEVELS + 12;

/** Pane fraction x/y, height, radii (in landform units), rotation, wander phase. */
const SUMMITS = [
  [0.08, 0.76, 1.06, 0.22, 0.16, -0.55, 0.0],
  [0.94, 0.26, 1.02, 0.15, 0.23, 0.45, 2.1],
  [0.86, 0.95, 0.64, 0.19, 0.12, 0.3, 4.0],
  [0.15, 0.1, 0.62, 0.19, 0.12, 0.35, 5.2],
] as const;
const TILE_SUMMITS = [
  [0.3, 0.64, 1.02, 0.42, 0.3, -0.6, 0.0],
  [0.88, 0.14, 0.7, 0.28, 0.32, 0.5, 2.1],
] as const;

// Grid scratch, reused between frames; it only grows when a pane needs more vertices.
let field = new Float32Array(0);
let pointX = new Float32Array(0);
let pointY = new Float32Array(0);
let smoothX = new Float32Array(0);
let smoothY = new Float32Array(0);
let columnWarp = new Float32Array(0);
let linkA = new Int32Array(0);
let linkB = new Int32Array(0);
let mark = new Int32Array(0);
let seen = new Int32Array(0);
let crossings = new Int32Array(0);
let crossingCount = 0;
let stamp = 0;

function ensureVertices(count: number) {
  if (field.length >= count) return;
  field = new Float32Array(count);
  pointX = new Float32Array(count * 2);
  pointY = new Float32Array(count * 2);
  smoothX = new Float32Array(count * 2);
  smoothY = new Float32Array(count * 2);
  columnWarp = new Float32Array(count);
  linkA = new Int32Array(count * 2);
  linkB = new Int32Array(count * 2);
  mark = new Int32Array(count * 2);
  seen = new Int32Array(count * 2);
  crossings = new Int32Array(count * 2);
}

function sampleField(
  cols: number,
  rows: number,
  cell: number,
  width: number,
  height: number,
  time: number,
  tile: boolean,
) {
  // Landforms scale with the pane so every size shows the same map, never a denser one.
  const unit = tile ? width : Math.max(720, Math.sqrt(width * height));
  const summits = (tile ? TILE_SUMMITS : SUMMITS).map(([cx, cy, peak, rx, ry, turn, phase]) => ({
    x: (cx * width) / unit + 0.022 * Math.sin(time * 0.12 + phase),
    y: (cy * height) / unit + 0.022 * Math.cos(time * 0.1 + phase),
    peak,
    ax: Math.cos(turn) / rx,
    ay: Math.sin(turn) / rx,
    bx: -Math.sin(turn) / ry,
    by: Math.cos(turn) / ry,
  }));
  // A slow domain warp bends the slopes into spurs and gullies instead of clean ovals.
  for (let col = 0; col < cols; col++) {
    const p = (col * cell) / unit;
    columnWarp[col] = 0.045 * Math.sin(p * 8.1 - time * 0.09 + 1.3) + 0.018 * Math.sin(p * 19 + 2);
  }
  for (let row = 0; row < rows; row++) {
    const q = (row * cell) / unit;
    const rowWarp = 0.045 * Math.sin(q * 9.2 + time * 0.11);
    for (let col = 0; col < cols; col++) {
      const p = (col * cell) / unit;
      const wx = p + rowWarp + 0.018 * Math.sin(q * 21 - p * 8);
      const wy = q + columnWarp[col]!;
      let level =
        0.05 * Math.sin(wx * 11 + wy * 6 + time * 0.13) + 0.04 * Math.sin(wy * 14 - wx * 5);
      for (const summit of summits) {
        const dx = wx - summit.x;
        const dy = wy - summit.y;
        const a = dx * summit.ax + dy * summit.ay;
        const b = dx * summit.bx + dy * summit.by;
        level += summit.peak * Math.exp(-0.5 * (a * a + b * b));
      }
      field[row * cols + col] = level;
    }
  }
}

/** Registers a crossing on a grid edge (id = vertex * 2, +1 for the downward edge). */
function touch(edge: number, next: number, level: number, cols: number, cell: number) {
  if (mark[edge] === stamp) {
    linkB[edge] = next;
    return;
  }
  mark[edge] = stamp;
  linkA[edge] = next;
  linkB[edge] = -1;
  crossings[crossingCount++] = edge;
  const vertex = edge >> 1;
  const down = edge & 1;
  const from = field[vertex]!;
  const t = (level - from) / (field[vertex + (down ? cols : 1)]! - from);
  pointX[edge] = ((vertex % cols) + (down ? 0 : t)) * cell;
  pointY[edge] = (Math.floor(vertex / cols) + (down ? t : 0)) * cell;
}

/** A small ring around a summit, kept apart so it can fade in and out as the summit rises. */
interface SummitRing {
  readonly xs: number[];
  readonly ys: number[];
  readonly index: number;
  readonly fade: number;
}

/** Rings below this width plus height, in grid cells, are summit rings. */
const SUMMIT_EXTENT = 9;

/** Adds a smooth curve through the midpoints of a crossing chain. */
function addCurve(ctx: CanvasRenderingContext2D, xs: number[], ys: number[], closed: boolean) {
  const last = xs.length - 1;
  if (closed) ctx.moveTo((xs[last]! + xs[0]!) / 2, (ys[last]! + ys[0]!) / 2);
  else ctx.moveTo(xs[0]!, ys[0]!);
  for (let i = 0; i <= last; i++) {
    if (i === last && !closed) {
      ctx.lineTo(xs[i]!, ys[i]!);
      return;
    }
    const next = i === last ? 0 : i + 1;
    ctx.quadraticCurveTo(xs[i]!, ys[i]!, (xs[i]! + xs[next]!) / 2, (ys[i]! + ys[next]!) / 2);
  }
}

/** Appends the isolines of one level to the current path and hands small rings to `summitRings`. */
function traceLevel(
  ctx: CanvasRenderingContext2D,
  index: number,
  cols: number,
  rows: number,
  cell: number,
  summitRings?: SummitRing[],
) {
  const level = FIRST_LEVEL + index * LEVEL_STEP;
  stamp++;
  crossingCount = 0;
  const join = (a: number, b: number) => {
    touch(a, b, level, cols, cell);
    touch(b, a, level, cols, cell);
  };
  for (let row = 0; row < rows - 1; row++) {
    for (let col = 0; col < cols - 1; col++) {
      const k = row * cols + col;
      const nw = field[k]! > level;
      const ne = field[k + 1]! > level;
      const se = field[k + cols + 1]! > level;
      const sw = field[k + cols]! > level;
      if (nw === ne && ne === se && se === sw) continue;
      const top = k * 2;
      const left = top + 1;
      const right = left + 2;
      const bottom = (k + cols) * 2;
      if (nw === se && ne === sw) {
        // Saddle: either pairing is valid, a fixed one keeps the lines from flipping.
        join(top, right);
        join(bottom, left);
        continue;
      }
      if (nw !== ne && se !== sw) join(top, bottom);
      else if (nw !== sw && ne !== se) join(left, right);
      else if (nw !== ne) join(top, nw !== sw ? left : right);
      else join(bottom, nw !== sw ? left : right);
    }
  }
  // Averaging each crossing with its neighbours hides the grid the lines were read from.
  for (let c = 0; c < crossingCount; c++) {
    const at = crossings[c]!;
    const a = linkA[at]!;
    const b = linkB[at]!;
    smoothX[at] = b < 0 ? pointX[at]! : (pointX[a]! + 2 * pointX[at]! + pointX[b]!) / 4;
    smoothY[at] = b < 0 ? pointY[at]! : (pointY[a]! + 2 * pointY[at]! + pointY[b]!) / 4;
  }
  // Open lines start at the pane edge; what is left afterwards are closed rings.
  for (let pass = 0; pass < 2; pass++) {
    for (let c = 0; c < crossingCount; c++) {
      const start = crossings[c]!;
      if (seen[start] === stamp || (pass === 0 && linkB[start] !== -1)) continue;
      const closed = pass === 1;
      const xs: number[] = [];
      const ys: number[] = [];
      let previous = closed ? linkB[start]! : -1;
      let at = start;
      while (at !== -1 && seen[at] !== stamp) {
        seen[at] = stamp;
        xs.push(smoothX[at]!);
        ys.push(smoothY[at]!);
        const next = linkA[at] === previous ? linkB[at]! : linkA[at]!;
        previous = at;
        at = next;
      }
      const extent = closed
        ? Math.max(...xs) - Math.min(...xs) + Math.max(...ys) - Math.min(...ys)
        : 0;
      if (closed && extent < cell * SUMMIT_EXTENT) {
        summitRings?.push({ xs, ys, index, fade: extent / (cell * SUMMIT_EXTENT) });
      } else {
        addCurve(ctx, xs, ys, closed);
      }
    }
  }
}

export const contour: FullPanePattern = (
  ctx,
  width,
  height,
  time,
  content,
  accent,
  strength,
  tile,
) => {
  const cell = Math.max(tile ? 6 : 22, Math.sqrt((width * height) / MAX_CELLS));
  const cols = Math.ceil(width / cell - 1e-6) + 1;
  const rows = Math.ceil(height / cell - 1e-6) + 1;
  ensureVertices(cols * rows);
  sampleField(cols, rows, cell, width, height, time, tile);

  // The travelling event: a soft band of accent climbs from the valley to the summits.
  const glowAt = ((time * 0.9) % GLOW_SPAN) - 5;
  const spacing = tile ? 2 : 1;
  const isMajor = (i: number) => (i / spacing) % INDEX_EVERY === (tile ? 1 : 2);
  const glowOf = (i: number) => Math.exp(-(((i - glowAt) / 1.9) ** 2));
  const setLine = (major: boolean, ink: string, share: number) => {
    ctx.lineWidth = major ? 1.5 : 0.9;
    ctx.strokeStyle = ink;
    ctx.globalAlpha = Math.min(1, (major ? 0.68 : 0.36) * strength * share);
  };

  const summitRings: SummitRing[] = [];
  // Levels of one weight share a path: two strokes draw the whole sheet.
  for (const major of [false, true]) {
    ctx.beginPath();
    for (let i = 0; i < LEVELS; i += spacing) {
      if (isMajor(i) === major) traceLevel(ctx, i, cols, rows, cell, summitRings);
    }
    setLine(major, content, 1);
    ctx.stroke();
  }
  for (let i = 0; i < LEVELS; i += spacing) {
    if (glowOf(i) < 0.05) continue;
    ctx.beginPath();
    traceLevel(ctx, i, cols, rows, cell);
    setLine(isMajor(i), accent, 1.4 * glowOf(i));
    ctx.stroke();
  }
  for (const { xs, ys, index, fade } of summitRings) {
    ctx.beginPath();
    addCurve(ctx, xs, ys, true);
    setLine(isMajor(index), content, fade * fade);
    ctx.stroke();
    setLine(isMajor(index), accent, 1.4 * glowOf(index) * fade * fade);
    ctx.stroke();
  }

  if (!tile) calmReadingColumn(ctx, width, height, 0.2);
};
