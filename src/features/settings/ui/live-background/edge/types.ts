import { maskInk } from "../../../../../shared/theme/palette";

export type Ink = string | CanvasGradient;

/**
 * Draws a unified, full-pane live background scene directly in 1:1 CSS pixels (`width` × `height`).
 *
 * Design philosophy (matching `dot-grid` and `code-rain`):
 * - ONE cohesive, continuous composition spanning the whole pane — never duplicated or mirrored
 *   left/right, and never zoomed via non-uniform `ctx.scale(...)`.
 * - Razor-sharp CSS-pixel strokes (`0.75px–1.5px`) and delicate pinpoint accents so artwork stays
 *   minimalist, calm and architectural at every resolution (`120×120` tile through `1920×1080`+).
 * - Use `readingCalm(x, y, width, height)` to softly attenuate opacity/density over the central
 *   reading column on wide chat panes while leaving compact thumbnails (`<= 200px`) unattenuated.
 */
export type FullPanePattern = (
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  time: number,
  content: string,
  accent: string,
  strength: number,
  tile: boolean,
) => void;

export const TAU = 2 * Math.PI;

export const clamp01 = (value: number) => (value < 0 ? 0 : value > 1 ? 1 : value);

export function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Seamless `dot-grid`/`code-rain`-style calm weight in `[minCenter .. 1]`:
 * - `1` everywhere on compact square thumbnails (`min(width, height) <= 200`).
 * - Whisper-calm (`minCenter`, default `0.18`) behind the central chat reading column on wide panes,
 *   rising smoothly to `1.0` across the outer flanks and corners without any hard cutout or seam.
 */
export function readingCalm(
  x: number,
  y: number,
  width: number,
  height: number,
  minCenter = 0.18,
): number {
  if (Math.min(width, height) <= 200 || width <= 420) return 1;
  const centerX = width * 0.5;
  const column = Math.min(width * 0.28, 380);
  const side = smoothstep(column * 0.45, column * 1.18, Math.abs(x - centerX));
  // Gently calm the upper-center area where recent messages sit; allow lower area slightly more presence.
  const lower = smoothstep(height * 0.35, height * 0.95, y) * 0.22;
  const lift = Math.min(1, side + lower * (1 - side));
  return minCenter + (1 - minCenter) * lift;
}

const CALM_STRIPS = 12;

/**
 * Dims everything drawn so far behind the reading column, down to `centre`, by erasing in narrow
 * strips. Strokes stay whole, unlike per-segment alpha, which leaves visible joints in long lines.
 * Without a GPU, solid strips cost a fraction of a gradient mask or of gradient strokes.
 */
export function calmReadingColumn(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  centre: number,
) {
  const column = Math.min(width * 0.28, 380);
  const middle = Math.round(width / 2);
  let inner = Math.round(column * 0.4);
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = maskInk();
  ctx.globalAlpha = 1 - centre;
  ctx.fillRect(middle - inner, 0, inner * 2, height);
  for (let k = 1; k <= CALM_STRIPS; k++) {
    // Whole pixels, so neighbouring strips never overlap or leave a seam.
    const outer = Math.round(column * (0.4 + (0.8 * k) / CALM_STRIPS));
    ctx.globalAlpha = (1 - centre) * (1 - smoothstep(0, 1, (k - 0.5) / CALM_STRIPS));
    ctx.fillRect(middle - outer, 0, outer - inner, height);
    ctx.fillRect(middle + inner, 0, outer - inner, height);
    inner = outer;
  }
  ctx.globalCompositeOperation = "source-over";
}

export function dot(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  ink: Ink,
  opacity: number,
) {
  if (opacity <= 0.003) return;
  ctx.fillStyle = ink;
  ctx.globalAlpha = opacity > 1 ? 1 : opacity;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, TAU);
  ctx.fill();
}
