import { maskInk } from "../../../../../shared/theme/palette";
import { smoothstep, TAU } from "./types";

/** Repeatable 0..1 noise, so a scene looks the same on every visit. */
export function seeded(n: number): number {
  const value = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return value - Math.floor(value);
}

/** Remembers artwork for the last few pane sizes; a pane and its tiles draw side by side. */
export function perSize<T>(build: (width: number, height: number, tile: boolean) => T) {
  const cache = new Map<string, T>();
  return (width: number, height: number, tile: boolean): T => {
    const key = `${width}x${height}`;
    let made = cache.get(key);
    if (made === undefined) {
      if (cache.size >= 4) cache.delete(cache.keys().next().value!);
      made = build(width, height, tile);
      cache.set(key, made);
    }
    return made;
  };
}

/** Full-pane bitmaps are large, so keep only what a pane, its preview and a tile need. */
const MAX_STILLS = 4;
const MAX_STILL_PIXELS = 16_000_000;
const stills = new Map<string, OffscreenCanvas>();

/**
 * Draws artwork that never changes from a bitmap, painting it only once per size and ink. Where
 * a bitmap is unavailable or would be huge, it paints straight to the pane instead.
 */
export function drawStill(
  ctx: CanvasRenderingContext2D,
  id: string,
  width: number,
  height: number,
  strength: number,
  paint: (target: CanvasRenderingContext2D, strength: number) => void,
) {
  const ratio = typeof OffscreenCanvas === "undefined" ? 0 : ctx.getTransform().a;
  const w = Math.ceil(width * ratio);
  const h = Math.ceil(height * ratio);
  if (w < 1 || h < 1 || w * h > MAX_STILL_PIXELS) return paint(ctx, strength);
  const key = `${id}|${w}x${h}|${ratio}`;
  let still = stills.get(key);
  if (!still) {
    still = new OffscreenCanvas(w, h);
    const target = still.getContext("2d") as unknown as CanvasRenderingContext2D | null;
    if (!target) return paint(ctx, strength);
    target.scale(ratio, ratio);
    paint(target, 1);
    if (stills.size >= MAX_STILLS) stills.delete(stills.keys().next().value!);
  } else {
    stills.delete(key); // Re-inserted below, so the oldest entry is the least recently used.
  }
  stills.set(key, still);
  ctx.globalAlpha = strength;
  ctx.drawImage(still, 0, 0, w / ratio, h / ratio);
}

/** Nested outlines per mist bank: enough for a soft edge without a blur. */
const VEILS = 5;

/** A bank of mist. It thins the artwork behind it instead of adding ink, so mist is dark at night
 * and white on a light page. */
export function drawMist(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  long: number,
  thick: number,
  opacity: number,
) {
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = maskInk();
  ctx.globalAlpha = opacity;
  for (let k = 1; k <= VEILS; k++) {
    const rx = long * (0.3 + (0.7 * k) / VEILS);
    ctx.beginPath();
    ctx.moveTo(x + rx, y);
    ctx.ellipse(x, y, rx, (thick * k) / VEILS, 0, 0, TAU);
    ctx.fill();
  }
  ctx.globalCompositeOperation = "source-over";
}

/** Hides what is behind the current path, then fills it with ink that fades from `top` down. */
export function fillFading(
  ctx: CanvasRenderingContext2D,
  ink: string,
  opacity: number,
  top: number,
  bottom: number,
): CanvasGradient {
  ctx.globalCompositeOperation = "destination-out";
  ctx.globalAlpha = 1;
  ctx.fillStyle = maskInk();
  ctx.fill();
  ctx.globalCompositeOperation = "source-over";
  const fade = ctx.createLinearGradient(0, top, 0, bottom);
  fade.addColorStop(0, ink);
  fade.addColorStop(1, maskInk(0));
  ctx.fillStyle = fade;
  ctx.globalAlpha = opacity;
  ctx.fill();
  return fade;
}

/** `calmReadingColumn` as one smooth ramp: broad fills would show its strips. For stills only. */
export function calmStill(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  centre: number,
) {
  const reach = Math.min(width * 0.28, 380) * 1.2;
  const ramp = ctx.createLinearGradient(width / 2 - reach, 0, width / 2 + reach, 0);
  for (let k = 0; k <= 24; k++) {
    const away = Math.abs(k / 12 - 1);
    ramp.addColorStop(k / 24, maskInk((1 - centre) * (1 - smoothstep(0.33, 1, away))));
  }
  ctx.globalCompositeOperation = "destination-out";
  ctx.globalAlpha = 1;
  ctx.fillStyle = ramp;
  ctx.fillRect(width / 2 - reach, 0, reach * 2, height);
  ctx.globalCompositeOperation = "source-over";
}
