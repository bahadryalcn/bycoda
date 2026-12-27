import { dot, smoothstep, TAU, type FullPanePattern } from "./types";

/** Half the glow bitmap's side, measured in moon radii. */
const GLOW_EXTENT = 2;
const GLOW_PIXELS = 384;
const MAX_GLOWS = 4;

/** Direction, angular width, length in radii and weight. Uneven on purpose, as in a real corona. */
const STREAMERS = [
  [3.85, 0.3, 0.34, 0.46],
  [2.62, 0.22, 0.26, 0.3],
  [4.68, 0.24, 0.5, 0.4],
  [1.7, 0.34, 0.5, 0.34],
  [5.75, 0.3, 0.58, 0.46],
  [0.55, 0.26, 0.42, 0.34],
] as const;

/** Corona opacity at a point, for a moon of radius 1 at the origin. */
function corona(x: number, y: number): number {
  const distance = Math.hypot(x, y);
  // The moon's edge is cut later as a crisp circle, so the bitmap only has to fill up to it.
  const height = Math.max(0, distance - 1);
  const angle = Math.atan2(y, x);
  let light = 0.5 * Math.exp(-height / 0.13) + 0.2 * Math.exp(-height / 0.36);
  for (const [direction, spread, length, weight] of STREAMERS) {
    const turn = Math.abs(angle - direction + 0.16 * height) % TAU;
    const offset = Math.min(turn, TAU - turn) / spread;
    // Streamers fan out of the inner glow and lose contrast before they lose light.
    light += weight * Math.exp(-offset * offset) * Math.exp(-height / length) * (1 - 0.4 * light);
  }
  return light * smoothstep(GLOW_EXTENT, 1.25, distance);
}

const glows = new Map<string, HTMLCanvasElement>();

/** The corona is painted once per ink and only turned afterwards. */
function glowFor(ink: string): HTMLCanvasElement | null {
  const known = glows.get(ink);
  if (known) return known;
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = GLOW_PIXELS;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const image = ctx.createImageData(GLOW_PIXELS, GLOW_PIXELS);
  const scale = (2 * GLOW_EXTENT) / GLOW_PIXELS;
  for (let row = 0; row < GLOW_PIXELS; row++) {
    for (let column = 0; column < GLOW_PIXELS; column++) {
      const x = (column + 0.5) * scale - GLOW_EXTENT;
      const y = (row + 0.5) * scale - GLOW_EXTENT;
      image.data[(row * GLOW_PIXELS + column) * 4 + 3] = 255 * Math.min(1, corona(x, y));
    }
  }
  ctx.putImageData(image, 0, 0);
  ctx.globalCompositeOperation = "source-in";
  ctx.fillStyle = ink;
  ctx.fillRect(0, 0, GLOW_PIXELS, GLOW_PIXELS);
  // Theme changes bring new inks; the oldest bitmap makes room.
  if (glows.size >= MAX_GLOWS) glows.delete(glows.keys().next().value!);
  glows.set(ink, canvas);
  return canvas;
}

/**
 * A total eclipse rising out of the lower right corner. A soft, uneven corona surrounds the
 * moon, the limb is lit on one side only, and a single bead of sunlight drifts along it.
 */
export const eclipse: FullPanePattern = (
  ctx,
  width,
  height,
  time,
  content,
  accent,
  intensity,
  tile,
) => {
  if (width <= 0 || height <= 0) return;
  // A narrow pane has no free flank, so the whole eclipse steps back behind the text.
  const strength = !tile && width <= 480 ? intensity * 0.6 : intensity;
  const radius = tile ? Math.min(width, height) * 0.3 : Math.min(height * 0.4, width * 0.42);
  const cx = tile ? width * 0.56 : width;
  const cy = tile ? height * 0.58 : height * 0.72;

  const glow = glowFor(accent);
  if (glow) {
    const reach = radius * GLOW_EXTENT;
    // Two coronas turn against each other, so streamers grow where they meet and thin out again.
    for (const turn of [1, -1]) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(turn * time * 0.09);
      const swell = 0.5 + 0.5 * Math.sin(time * 0.5 + turn);
      ctx.globalAlpha = strength * (tile ? 0.62 : 0.4) * (0.75 + 0.25 * swell);
      ctx.drawImage(glow, -reach, -reach, reach * 2, reach * 2);
      ctx.restore();
    }
  }

  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = content;
  ctx.globalAlpha = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, TAU);
  ctx.fill();
  ctx.globalCompositeOperation = "source-over";

  // Light gathers along the limb toward the bead; the far side stays a bare hint.
  const bead = -2.45 + 0.6 * Math.sin(time * 0.3);
  ctx.strokeStyle = content;
  ctx.lineWidth = 1;
  ctx.globalAlpha = strength * 0.16;
  ctx.stroke();
  for (let i = 0; i < 8; i++) {
    const span = 1.25 * (1 - i / 8) ** 1.4;
    ctx.lineWidth = 1 + i * (tile ? 0.12 : 0.2);
    ctx.globalAlpha = strength * (tile ? 0.16 : 0.11);
    ctx.beginPath();
    ctx.arc(cx, cy, radius, bead - span, bead + span);
    ctx.stroke();
  }
  const bx = cx + Math.cos(bead) * radius;
  const by = cy + Math.sin(bead) * radius;
  const size = tile ? 1.9 : Math.max(2.4, radius * 0.0095);
  for (let i = 1; i <= 9; i++) dot(ctx, bx, by, size * (1 + i * 0.75), accent, strength * 0.045);
  dot(ctx, bx, by, size, content, strength * 0.9);
};
