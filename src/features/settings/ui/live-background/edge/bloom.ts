import { calmReadingColumn, dot, smoothstep, TAU, type FullPanePattern } from "./types";

/** Reach as a fraction of the blossom, and petal count; outermost ring first. */
const RINGS = [
  [1, 13],
  [0.79, 13],
  [0.6, 11],
  [0.42, 9],
  [0.24, 7],
] as const;
const TILE_RINGS = [
  [1, 8],
  [0.64, 8],
  [0.32, 6],
] as const;
/** Samples along one petal; even, so the pointed tip is always a sample. */
const PETAL_SAMPLES = 8;
const HATCHES = 5;

type Ring = { reach: number; petals: number; turn: number; spread: number };

/** Petal outline as distance from the heart; `across` runs -1..1 over the petal. */
const outline = (across: number) => {
  const a = Math.abs(across);
  return 1 - 0.27 * a ** 1.25 - 0.27 * a ** 5;
};

/** Outer edge of a whole ring in one direction. */
function edge(ring: Ring | undefined, angle: number): number {
  if (!ring) return 0;
  const pitch = TAU / ring.petals;
  const local = (angle - ring.turn) / pitch;
  return ring.reach * outline(((local - Math.round(local)) * pitch) / ring.spread);
}

/**
 * One blossom, drawn like an engraving. Every ring is a single silhouette and inner rings cut
 * off what they cover, so overlapping petals need no erasing and lines never run through each
 * other. Short strokes at the root of each petal shade the fold.
 */
function blossom(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  time: number,
  turn: number,
  content: string,
  accent: string,
  strength: number,
  tile: boolean,
) {
  const rings = (tile ? TILE_RINGS : RINGS).map(([reach, petals], r): Ring => {
    // Each ring opens a little after the one outside it, like a slow breath.
    const open = 0.5 + 0.5 * Math.sin(time * 0.45 - r * 0.7 + turn);
    return {
      reach: size * reach * (0.92 + 0.08 * open),
      petals,
      turn: turn + r * 0.43 + (r % 2 ? -0.07 : 0.07) * Math.sin(time * 0.23 + r * 0.5),
      spread: (Math.PI / petals) * (1.36 + 0.16 * open),
    };
  });
  const move = (angle: number, radius: number) =>
    ctx.moveTo(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius);
  const line = (angle: number, radius: number) =>
    ctx.lineTo(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius);

  ctx.beginPath();
  for (const ring of rings) {
    const samples = ring.petals * PETAL_SAMPLES;
    for (let i = 0; i < samples; i++) {
      const angle = ring.turn + (i / samples) * TAU;
      if (i) line(angle, edge(ring, angle));
      else move(angle, edge(ring, angle));
    }
    ctx.closePath();
  }
  // Tinting every second ring separates the layers with a single fill.
  ctx.fillStyle = accent;
  ctx.globalAlpha = strength * (tile ? 0.4 : 0.12);
  ctx.fill("evenodd");
  ctx.strokeStyle = accent;
  ctx.lineWidth = tile ? 1.3 : 1.25;
  ctx.globalAlpha = strength * (tile ? 0.9 : 0.62);
  ctx.stroke();
  dot(ctx, cx, cy, tile ? 3 : size * 0.026, accent, strength * 0.8);

  ctx.beginPath();
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r]!;
    const inner = rings[r + 1];
    const pitch = TAU / ring.petals;
    for (let p = 0; p < ring.petals; p++) {
      const axis = ring.turn + p * pitch;
      // The side that lies on top of the next petal stays visible down to the inner ring.
      move(axis + pitch / 2, edge(ring, axis + pitch / 2));
      for (let i = 1; i <= 4; i++) {
        const across = pitch / 2 / ring.spread + (i / 4) * (1.04 - pitch / 2 / ring.spread);
        const angle = axis + across * ring.spread;
        line(angle, Math.max(edge(inner, angle), ring.reach * outline(across)));
      }
      if (!inner || tile) continue;
      for (let h = 0; h < HATCHES; h++) {
        const across = ((h + 0.5) / HATCHES - 0.5) * 0.84;
        const angle = axis + across * pitch;
        const root = edge(inner, angle);
        const room = ring.reach * outline(across) - root;
        // Middle strokes reach furthest, following the fold of the petal.
        move(angle, root + room * 0.06);
        line(axis + across * pitch * 0.94, root + room * (0.72 - 0.9 * across * across * 2));
      }
    }
  }
  ctx.strokeStyle = tile ? accent : content;
  ctx.lineWidth = tile ? 1.2 : 0.9;
  ctx.globalAlpha = strength * (tile ? 0.8 : 0.27);
  ctx.stroke();
}

/** Two large blossoms grow in from the flanks and leave the reading column open. */
export const bloom: FullPanePattern = (
  ctx,
  width,
  height,
  time,
  content,
  accent,
  strength,
  tile,
) => {
  if (width <= 0 || height <= 0) return;
  if (tile) {
    const size = Math.min(width, height) * 0.45;
    blossom(ctx, width / 2, height / 2, size, time, 0.2, content, accent, strength, true);
    return;
  }
  const size = Math.min(height * 0.52, width * smoothstep(1200, 400, width) * 0.24 + width * 0.32);
  const right = width * 0.99;
  blossom(ctx, right, height * 0.27, size * 0.74, time, 2.1, content, accent, strength, false);
  const left = width * 0.03;
  blossom(ctx, left, height * 0.78, size, time, 0.3, content, accent, strength, false);
  calmReadingColumn(ctx, width, height, 0.12);
};
