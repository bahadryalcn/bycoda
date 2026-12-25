import { accentInk } from "./dotGrid";
import {
  type Loop,
  clamp01,
  hash,
  mirrored,
  placeLoop,
  signedDistance,
  smoothLoop,
  smoothstep,
  traceLoop,
} from "./figureShape";
import type { LiveBackgroundPalette, LiveBackgroundScene } from "./types";

const GLYPHS = "0123456789abcdef+=<>/()[]{}*~:;";
/** The first glyphs carry similar ink, so an outline made of them shows no gaps. */
const EVEN_GLYPHS = 16;
/** A hooded person in a coat, arms at rest, in head heights from the top of the hood. The coat
 * runs off the pane's lower edge, which keeps the figure large enough for a glyph grid. */
const COAT = smoothLoop(
  mirrored([
    [0, -0.04],
    [0.12, 0.02],
    [0.27, 0.15],
    [0.385, 0.34],
    [0.44, 0.56],
    [0.43, 0.77],
    [0.375, 0.95],
    [0.36, 1.06],
    [0.45, 1.16],
    [0.62, 1.25],
    [0.79, 1.36],
    [0.9, 1.52],
    [0.955, 1.77],
    [0.98, 2.1],
    [1.0, 2.5],
    [1.015, 2.9],
    [1.01, 3.3],
    [0.975, 3.6],
    [0.92, 3.82],
    [0.88, 4.05],
    [0.885, 4.4],
    [0.93, 4.9],
    [0.98, 5.6],
    [0.6, 5.9],
    [0, 5.9],
  ]),
  5,
);
const MAX_CELLS = 2700;
/** Cells in em. Every second column fades out away from the figure, so the code gathers around the
 * outline and falls as separate streams everywhere else. */
const CELL = [0.92, 1.16] as const;
/** Small code that follows the outline: glyph size, band width (both in em of the falling code)
 * and its own tight cells. */
const FINE_SIZE = 0.52;
const BAND = 1.05;
const FINE_CELL = [0.68, 0.98] as const;
const LEVELS = 32;

/** A dark standing figure made of nothing but absence: calm code falls behind it and stops at its
 * edge. Every glyph keeps its place and shape; only the light travels down the columns. */
export function createCodeShadowScene(palette: LiveBackgroundPalette): LiveBackgroundScene {
  const accent = accentInk(palette).color;
  let width = 0;
  let height = 0;
  let font = "";
  let fineFont = "";
  let figure: Loop = COAT;
  let count = 0;
  /** Cells from here on belong to the outline band. */
  let fineFrom = 0;
  let cellX = new Float32Array(0);
  let cellY = new Float32Array(0);
  let cellRow = new Float32Array(0);
  let cellColumn = new Uint16Array(0);
  let cellGain = new Float32Array(0);
  let cellFloor = new Float32Array(0);
  let cellWake = new Float32Array(0);
  let cellGlyph: string[] = [];
  let cellLevel = new Uint8Array(0);
  /** Rows per second, start, length and cycle of each column's light; `lit` columns are accent. */
  let columns: {
    speed: number;
    offset: number;
    trail: number;
    period: number;
    lit: boolean;
    head: number;
  }[] = [];

  return {
    resize(nextWidth, nextHeight) {
      width = Math.max(0, nextWidth);
      height = Math.max(0, nextHeight);
      count = 0;
      columns = [];
      if (width < 2 || height < 2) return;
      const compact = Math.min(width, height) <= 200;
      // Thumbnail glyphs are a few pixels wide and need more ink to show the figure.
      const lift = compact ? 1.8 : 1;
      const size = Math.max(
        compact ? 5 : 11,
        Math.sqrt((width * height) / (MAX_CELLS * CELL[0] * CELL[1])),
      );
      font = `${size}px ${palette.monoFont}`;
      const stepX = size * CELL[0];
      const stepY = size * CELL[1];
      const cols = Math.max(1, Math.floor(width / stepX));
      const rows = Math.max(1, Math.floor(height / stepY));
      const left = (width - cols * stepX) / 2;

      const centerX = width / 2;
      // A thumbnail crops to hood and shoulders; a pane shows the figure down to the thighs.
      const scale = compact
        ? Math.min(height * 0.42, width * 0.36)
        : Math.min(height * 0.19, width * 0.34);
      const top = Math.max(height * 0.12, height - scale * 4.7);
      figure = placeLoop(COAT, centerX, top, scale);
      const loops = [figure];
      const band = BAND * size;

      const xs: number[] = [];
      const ys: number[] = [];
      const cellRows: number[] = [];
      const cellColumns: number[] = [];
      const gains: number[] = [];
      const floors: number[] = [];
      const wakes: number[] = [];
      cellGlyph = [];
      for (let col = 0; col < cols; col++) {
        const trail = rows * (0.42 + 0.49 * hash(col, 11));
        const period = trail + rows * (0.6 + 0.5 * hash(col, 13));
        columns.push({
          speed: rows * (0.075 + 0.055 * hash(col, 17)),
          offset: hash(col, 19) * period,
          trail,
          period,
          lit: hash(col, 23) < 0.16,
          head: 0,
        });
        const x = left + (col + 0.5) * stepX;
        const away = Math.abs(x - centerX);
        const flank = smoothstep(0.12, 0.4, away / width);
        const density = col % 2 ? smoothstep(scale * 2, scale * 1.3, away) : 1;
        if (density === 0) continue;
        for (let row = 0; row < rows; row++) {
          const y = (row + 0.5) * stepY;
          const distance = signedDistance(loops, x, y);
          if (distance < band + 0.3 * size) continue;
          const near = Math.exp(-(distance - band) / (0.35 * scale));
          const edge = smoothstep(0, 0.1, y / height) * smoothstep(1, 0.9, y / height);
          xs.push(x);
          ys.push(y);
          cellRows.push(row);
          cellColumns.push(col);
          gains.push(lift * density * edge * (0.14 + 0.66 * flank + 0.16 * near));
          floors.push(lift * density * edge * 0.16 * near);
          wakes.push(0.45 * hash(col, row) + 0.55 * clamp01(distance / Math.max(width, height)));
          cellGlyph.push(GLYPHS[Math.floor(hash(row, col) * GLYPHS.length)]!);
        }
      }

      // The outline band: small, even glyphs with a steady light of their own, so the contour
      // stays whole wherever the falling light happens to be.
      fineFrom = xs.length;
      const fine = Math.max(compact ? 3 : 6, size * FINE_SIZE);
      fineFont = `${fine}px ${palette.monoFont}`;
      const fineX = fine * FINE_CELL[0];
      const fineY = fine * FINE_CELL[1];
      const fineCols = Math.floor(width / fineX);
      const fineRows = Math.floor(height / fineY);
      for (let col = 0; col < fineCols; col++) {
        const x = (col + 0.5) * fineX + (width - fineCols * fineX) / 2;
        if (Math.abs(x - centerX) > 1.2 * scale + band) continue;
        const column = Math.max(0, Math.min(cols - 1, Math.floor((x - left) / stepX)));
        for (let row = 0; row < fineRows; row++) {
          const y = (row + 0.5) * fineY;
          const distance = signedDistance(loops, x, y);
          // Glyphs the outline cuts through are trimmed by the figure itself.
          if (distance < -0.4 * fine || distance > band) continue;
          const strength =
            lift * smoothstep(1, 0.86, y / height) * (1 - 0.75 * clamp01(distance / band));
          xs.push(x);
          ys.push(y);
          cellRows.push(y / stepY - 0.5);
          cellColumns.push(column);
          gains.push(0.3 * strength);
          floors.push(0.46 * strength);
          wakes.push(0.3 * hash(col, row));
          cellGlyph.push(GLYPHS[Math.floor(hash(row, col) * EVEN_GLYPHS)]!);
        }
      }
      count = xs.length;
      cellX = Float32Array.from(xs);
      cellY = Float32Array.from(ys);
      cellRow = Float32Array.from(cellRows);
      cellColumn = Uint16Array.from(cellColumns);
      cellGain = Float32Array.from(gains);
      cellFloor = Float32Array.from(floors);
      cellWake = Float32Array.from(wakes);
      cellLevel = new Uint8Array(count);
    },
    draw(ctx, time, _delta, signal) {
      ctx.clearRect(0, 0, width, height);
      const presence = clamp01(signal.presence);
      if (count === 0 || presence === 0) return;
      const level = (0.4 + 0.6 * presence) * (0.92 + 0.08 * clamp01(signal.energy ?? 0));
      const kindle = presence * 1.3;
      for (const column of columns)
        column.head = (column.offset + time * column.speed) % column.period;
      for (let i = 0; i < count; i++) {
        const column = columns[cellColumn[i]!]!;
        const ahead = column.head - cellRow[i]!;
        const behind = ahead < 0 ? ahead + column.period : ahead;
        // The front of the light swells over several glyphs, so nothing pops on.
        const stream =
          behind > 0 && behind < column.trail
            ? smoothstep(0, 5, behind) * (1 - behind / column.trail)
            : 0;
        const reveal = smoothstep(cellWake[i]!, cellWake[i]! + 0.3, kindle);
        cellLevel[i] = Math.round(
          LEVELS * clamp01(reveal * level * (cellFloor[i]! + cellGain[i]! * stream)),
        );
      }

      ctx.save();
      ctx.font = font;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      let currentLevel = -1;
      let currentLit: boolean | null = null;
      for (let i = 0; i < count; i++) {
        if (i === fineFrom) ctx.font = fineFont;
        const next = cellLevel[i]!;
        if (next === 0) continue;
        // The outline stays in one ink: accent patches would read as breaks in it.
        const lit = i < fineFrom && columns[cellColumn[i]!]!.lit;
        if (lit !== currentLit) {
          currentLit = lit;
          ctx.fillStyle = lit ? accent : palette.content;
        }
        if (next !== currentLevel) {
          currentLevel = next;
          ctx.globalAlpha = next / LEVELS;
        }
        ctx.fillText(cellGlyph[i]!, cellX[i]!, cellY[i]!);
      }
      // Cut the figure out of the code: its edge is exact, whatever the glyph grid is.
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "destination-out";
      ctx.beginPath();
      traceLoop(ctx, figure);
      ctx.fill();
      ctx.restore();
    },
  };
}
