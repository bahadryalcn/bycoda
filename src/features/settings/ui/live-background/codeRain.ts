import { tempo } from "./calmSignal";
import { accentInk } from "./dotGrid";
import type { LiveBackgroundPalette, LiveBackgroundScene } from "./types";

/** Code-flavoured glyphs, all ASCII so every monospace font renders them. */
const GLYPHS = "0123456789abcdef{}[]()<>=+-*/;:_|&!?#%$~";
/**
 * Rain of light over a printed page of code. Every glyph is fixed in its cell, so nothing
 * swaps or steps; the rain is only a soft light that slides down each column with a
 * fractional head position. The page is calm behind the reading column and fuller toward
 * the side margins and the lower edge. All placement is computed on resize.
 */
const MAX_CELLS = 1000;
const COLUMN_STEP = 27;
const ROW_STEP = 19;
const FONT = 13;
const COMPACT_WIDTH = 220;
const COMPACT_SCALE = 0.52;
const MAX_FONT_SCALE = 1.5;
/** x, y, row, column index, weight (share of light the cell takes), rest alpha. */
const STRIDE = 6;
/** Rows per second; about 45 px/s, slow enough for each glyph to swell rather than blink. */
const SPEED = 2.3;
/** Rows over which a glyph lights up ahead of the head, and the tail's decay length. */
const LEAD_ROWS = 2.6;
const TAIL_ROWS = 5.5;
/** Rows between two lights in a column: enough for a tail to fade fully before the next. */
const LIGHT_GAP = 27;
/** At rest the light stays where it was, dimmed, so the page still reads as rain. */
const REST_LIGHT = 0.4;

const clamp01 = (value: number) => (value < 0 ? 0 : value > 1 ? 1 : value);
const smoothstep = (edge0: number, edge1: number, value: number) => {
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};
/** Deterministic integer hash mapped to [0, 1). */
function hash(value: number): number {
  let x = Math.imul(value ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

export function createCodeRainScene(palette: LiveBackgroundPalette): LiveBackgroundScene {
  let width = 0;
  let height = 0;
  let clock = 0;
  let font = "";
  let cells = new Float32Array(0);
  let chars: string[] = [];
  /** Per column: start offset, period and speed of its light, in rows. */
  let columns = new Float32Array(0);
  let heads = new Float32Array(0);
  const ink = accentInk(palette);

  /** Lays out the page at a scale; returns how many cells it needs. */
  const layout = (scale: number): number => {
    const compact = width <= COMPACT_WIDTH;
    const columnStep = COLUMN_STEP * scale;
    const rowStep = ROW_STEP * scale;
    const cols = Math.max(2, Math.floor(width / columnStep));
    const rows = Math.max(1, Math.floor(height / rowStep));
    // Counting first keeps an extreme pane from allocating a page it will not use.
    if (cols * rows > MAX_CELLS * 3) return cols * rows;
    const startX = (width - (cols - 1) * columnStep) / 2;
    const startY = (height - (rows - 1) * rowStep) / 2;
    const reading = Math.min(width * 0.28, 380);
    const data: number[] = [];
    const text: string[] = [];
    columns = new Float32Array(cols * 3);
    heads = new Float32Array(cols);
    for (let col = 0; col < cols; col++) {
      const x = startX + col * columnStep;
      const side = compact ? 1 : smoothstep(reading * 0.5, reading * 1.2, Math.abs(x - width / 2));
      const seed = col * 131 + 17;
      const period = LIGHT_GAP + hash(seed + 1) * 14;
      columns[col * 3] = ((col * 0.61803398875 + hash(seed) * 0.2) % 1) * period;
      columns[col * 3 + 1] = period;
      columns[col * 3 + 2] = 0.8 + hash(seed + 2) * 0.4;
      // Behind the text only every third column remains, and it stays faint.
      if (side < 0.12 && col % 3 !== 0) continue;
      for (let row = 0; row < rows; row++) {
        // Lines of code come in runs with gaps, so columns read as strands, not a full grid.
        const at = row / 6 + hash(seed + 3) * 40;
        const from = Math.floor(at);
        const blend = smoothstep(0, 1, at - from);
        const run = hash(seed * 7 + from) * (1 - blend) + hash(seed * 7 + from + 1) * blend;
        if (rows > 1 && run < 0.27) continue;
        const y = startY + row * rowStep;
        const depth = rows > 1 ? y / height : 1;
        const horizon = 0.45 + 0.55 * smoothstep(0, 0.3, depth);
        const weight = (0.13 + 0.87 * side) * horizon * (0.75 + 0.25 * depth);
        data.push(x, y, row, col, weight, weight * (0.12 + 0.3 * smoothstep(0.27, 0.9, run)));
        text.push(GLYPHS[Math.floor(hash(seed * 53 + row * 7) * GLYPHS.length)]!);
      }
    }
    cells = Float32Array.from(data);
    chars = text;
    font = `${Math.round(FONT * Math.min(scale, MAX_FONT_SCALE) * 2) / 2}px ${palette.monoFont}`;
    return text.length;
  };

  return {
    resize(w, h) {
      width = Math.max(0, w);
      height = Math.max(0, h);
      clock = 0;
      cells = new Float32Array(0);
      chars = [];
      if (!width || !height) return;
      let scale = width <= COMPACT_WIDTH ? COMPACT_SCALE : 1;
      while (layout(scale) > MAX_CELLS) scale *= 1.05;
    },
    draw(ctx, _time, delta, signal) {
      ctx.clearRect(0, 0, width, height);
      if (!chars.length) return;
      const presence = clamp01(signal.presence);
      const energy = clamp01(signal.energy ?? 0);
      const dt = Number.isFinite(delta) ? Math.max(0, Math.min(delta, 0.1)) : 0;
      clock += dt * tempo(presence) * (1 + 0.2 * energy);
      for (let col = 0; col < heads.length; col++) {
        const period = columns[col * 3 + 1]!;
        heads[col] = (columns[col * 3]! + clock * SPEED * columns[col * 3 + 2]!) % period;
      }
      ctx.font = font;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = palette.content;
      for (let c = 0, i = 0; c < chars.length; c++, i += STRIDE) {
        ctx.globalAlpha = cells[i + 5]!;
        ctx.fillText(chars[c]!, cells[i]!, cells[i + 1]!);
      }
      // The light is laid over the ink, so its color fades in and out without a switch.
      const level = (REST_LIGHT + (1 - REST_LIGHT) * presence) * ink.gain;
      ctx.fillStyle = ink.color;
      for (let c = 0, i = 0; c < chars.length; c++, i += STRIDE) {
        const col = cells[i + 3]!;
        const period = columns[col * 3 + 1]!;
        let behind = heads[col]! - cells[i + 2]!;
        behind -= Math.floor(behind / period) * period;
        const light = smoothstep(0, LEAD_ROWS, behind) * Math.exp(-behind / TAIL_ROWS);
        const alpha = light * level * cells[i + 4]! * 1.35;
        if (alpha < 0.008) continue;
        ctx.globalAlpha = alpha > 1 ? 1 : alpha;
        ctx.fillText(chars[c]!, cells[i]!, cells[i + 1]!);
      }
      ctx.globalAlpha = 1;
    },
  };
}
