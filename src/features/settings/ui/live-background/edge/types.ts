export type Ink = string | CanvasGradient;

/**
 * Draws an edge scene inside an isotropic 1:1 coordinate space (`w` × `h`).
 * `ctx` is already uniformly scaled (`scaleX === scaleY`), so circles, hexagons,
 * angles and `lineWidth` have zero aspect distortion at any viewport size.
 * - When `tile === true`: square picker thumbnail (`w = 240, h = 240`), no fade gradient.
 * - When `tile === false`: one chat-pane margin (`x = 0` is the outer screen edge,
 *   `x = w` fades smoothly to transparent toward the center reading column; clipped to `[0..w] × [0..h]`).
 */
export type EdgePattern = (
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  time: number,
  content: Ink,
  accent: Ink,
  strength: number,
  tile: boolean,
) => void;

export const TAU = 2 * Math.PI;

export function dot(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  ink: Ink,
  opacity: number,
) {
  ctx.fillStyle = ink;
  ctx.globalAlpha = opacity;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, TAU);
  ctx.fill();
}
