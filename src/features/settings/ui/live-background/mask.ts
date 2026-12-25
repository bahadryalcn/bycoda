import { accentInk, lightness } from "./dotGrid";
import { clamp01, hash, smoothstep } from "./figureShape";
import { maskTone } from "./maskSculpt";
import type { LiveBackgroundPalette, LiveBackgroundScene } from "./types";

/** Dots across the widest part of the head: the same drawing at every pane size. */
const ACROSS = 48;
const ACROSS_COMPACT = 24;
const HALF_WIDTH = 0.72;
const HALF_HEIGHT = 1.02;
/** x, y, dot under the left light, dot under the right light, wake. */
const STRIDE = 5;
/** The light crosses the mask and comes back in one slow sweep. */
const SWEEP_SECONDS = 18;
const DARKEST = 0.045;

type Cell = { x: number; y: number; left: number; right: number; edge: boolean };
const carved = new Map<number, readonly Cell[]>();

/** The sculpture never changes, so each dot count is lit once and only scaled afterwards. */
function carve(across: number): readonly Cell[] {
  const known = carved.get(across);
  if (known) return known;
  const step = (2 * HALF_WIDTH) / across;
  const half = across / 2;
  const cells: Cell[] = [];
  for (let y = -HALF_HEIGHT + step / 2; y < HALF_HEIGHT; y += step) {
    const row: Cell[] = [];
    // Half of the head is enough: the other half is its mirror with the lights swapped.
    for (let col = 0; col < half; col++) {
      const x = (col + 0.5) * step;
      const tone = maskTone(x, y);
      if (!tone) break;
      row.push({ x, y, left: tone[0], right: tone[1], edge: false });
    }
    row.forEach((cell, i) => {
      // A faint second light catches the far edge, so the shaded side never disappears.
      const inset = row.length - 1 - i;
      cell.edge = inset > 0 && inset < 4;
      const glint = [0, 0.2, 0.34, 0.16][inset] ?? 0;
      cell.left = Math.max(cell.left, glint * smoothstep(0.95, 0.35, Math.abs(cell.y + 0.05)));
      cells.push(cell, { ...cell, x: -cell.x, left: cell.right, right: cell.left });
    });
  }
  carved.set(across, cells);
  return cells;
}

/** The head of a mask in fine dots, sunk into the dark. Only the light moves: it crosses from one
 * side to the other and back, so brow, nose and cheek appear and settle again. */
export function createMaskScene(palette: LiveBackgroundPalette): LiveBackgroundScene {
  const ink = accentInk(palette);
  // Dark ink on a light ground draws the shadows; light ink on a dark ground draws the light.
  const printed = (lightness(palette.content) ?? 1) < 0.5;
  let width = 0;
  let height = 0;
  let spacing = 1;
  let dots = new Float32Array(0);
  /** Dots from this offset on are drawn in the accent. */
  let accentFrom = 0;

  return {
    resize(nextWidth, nextHeight) {
      width = Math.max(0, nextWidth);
      height = Math.max(0, nextHeight);
      dots = new Float32Array(0);
      accentFrom = 0;
      if (width < 2 || height < 2) return;
      const compact = Math.min(width, height) <= 200;
      const across = compact ? ACROSS_COMPACT : ACROSS;
      const radius = Math.min(height * (compact ? 0.47 : 0.38), width * 0.56);
      spacing = (radius * 2 * HALF_WIDTH) / across;
      const centerX = width / 2;
      const centerY = height * 0.48;
      const plain: number[] = [];
      const accent: number[] = [];
      for (const { x, y, left, right, edge } of carve(across)) {
        const ground = 0.85 * smoothstep(0.7, 0.4, Math.hypot(x, (y - 0.02) * 0.72));
        const shaded = (light: number) => (edge ? light : Math.max(0, ground - light));
        const a = printed ? shaded(left) : left;
        const b = printed ? shaded(right) : right;
        if (Math.max(a, b) < DARKEST) continue;
        (edge ? accent : plain).push(
          centerX + x * radius,
          centerY + y * radius,
          a,
          b,
          clamp01(Math.hypot(x, y * 0.8)) * 0.6,
        );
      }
      // A few loose threads of dots beside the head keep the pane from looking empty.
      const threads = compact ? 0 : 10;
      for (let i = 0; i < threads; i++) {
        const side = i % 2 ? 1 : -1;
        const reach = radius * 1.05 + (width / 2 - radius * 1.05) * ((i + hash(i, 3)) / threads);
        if (reach > width / 2 - spacing) continue;
        const length = 8 + Math.floor(hash(i, 5) * 14);
        const top = height * (0.12 + 0.5 * hash(i, 7));
        for (let k = 0; k < length; k++) {
          const level = 0.3 * Math.sin((Math.PI * (k + 0.5)) / length);
          const target = i % 3 ? plain : accent;
          target.push(centerX + side * reach, top + k * spacing * 1.5, level, level, 0.6);
        }
      }
      accentFrom = plain.length;
      dots = Float32Array.from([...plain, ...accent]);
    },
    draw(ctx, time, _delta, signal) {
      ctx.clearRect(0, 0, width, height);
      const presence = clamp01(signal.presence);
      if (presence === 0) return;
      const lit = 0.5 - 0.46 * Math.cos((time * 2 * Math.PI) / SWEEP_SECONDS);
      const level = (0.3 + 0.7 * presence) * (0.8 + 0.08 * clamp01(signal.energy ?? 0));
      const kindle = presence * 1.1;
      ctx.fillStyle = palette.content;
      for (let i = 0; i < dots.length; i += STRIDE) {
        if (i === accentFrom) ctx.fillStyle = ink.color;
        const reveal = smoothstep(dots[i + 4]!, dots[i + 4]! + 0.45, kindle);
        if (reveal === 0) continue;
        const shade = dots[i + 2]! * (1 - lit) + dots[i + 3]! * lit;
        const size = spacing * (0.16 + 0.34 * shade);
        ctx.globalAlpha = clamp01(
          reveal * level * Math.min(1, 1.15 * shade) * (i >= accentFrom ? ink.gain : 1),
        );
        ctx.fillRect(dots[i]! - size / 2, dots[i + 1]! - size / 2, size, size);
      }
      ctx.globalAlpha = 1;
    },
  };
}
