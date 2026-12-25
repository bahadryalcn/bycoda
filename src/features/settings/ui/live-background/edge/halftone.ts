import { clamp01, type FullPanePattern, smoothstep, TAU } from "./types";

/**
 * A great moon printed as a halftone: one tilted raster whose dot size is the light. It sits
 * cropped on the right flank while its shadow line creeps across, ink turning to accent as the
 * ground falls into dusk. The seas form one faint, joined band: separate dark patches would read
 * as the holes of a face.
 */
const SCREEN_ANGLE = 0.3;
const STRIDE = 7;
/** Steps from ink to accent. Mixing per band costs far less than filling with a gradient. */
const MIXES = 8;
/** Direction of the sun across the disc. */
const SUN_X = -0.74;
const SUN_Y = -0.67;
/** Seas as x, y, radius, depth on the unit disc. */
const SEAS = [
  [-0.62, -0.02, 0.24, 0.3],
  [-0.46, -0.24, 0.26, 0.34],
  [-0.22, -0.42, 0.24, 0.34],
  [0.06, -0.5, 0.2, 0.3],
  [0.28, -0.4, 0.18, 0.28],
] as const;

type Raster = {
  /**
   * Dots grouped by their share of accent, from none to all. Each dot is x, y, surface normal
   * (x, y, z), brightness of the ground, largest radius.
   */
  moon: Float32Array[];
  /** x, y, dot radius of the quiet dots around the moon. */
  field: Float32Array;
};

const cache = new Map<string, Raster>();

function raster(width: number, height: number, tile: boolean): Raster {
  const key = `${width}x${height}`;
  const known = cache.get(key);
  if (known) return known;

  const radius = tile ? width * 0.45 : Math.min(height * 0.5, width * 0.6);
  const moonX = tile ? width / 2 : width * 0.975;
  const moonY = tile ? height / 2 : height * 0.62;
  // Scales with the raster, so the number of dots stays the same at any pane size.
  const column = width * 0.264;
  // Large panes have no specks, only full arcs, so they get a slightly coarser raster.
  const coarse = 1 + 0.2 * smoothstep(900, 1800, height);
  const spacing = tile
    ? width / 19
    : Math.max(12, radius / 22.5, Math.sqrt((width * height) / 3250)) * coarse;
  const moon: number[][] = Array.from({ length: MIXES + 1 }, () => []);
  const field: number[] = [];
  const cos = Math.cos(SCREEN_ANGLE) * spacing;
  const sin = Math.sin(SCREEN_ANGLE) * spacing;
  const reach = Math.ceil(Math.hypot(width, height) / spacing);
  for (let row = -reach; row <= reach; row++) {
    for (let col = -reach; col <= reach; col++) {
      const x = moonX + col * cos - row * sin;
      const y = moonY + col * sin + row * cos;
      if (x < -spacing || y < -spacing || x > width + spacing || y > height + spacing) continue;
      const nx = (x - moonX) / radius;
      const ny = (y - moonY) / radius;
      const distance = Math.hypot(nx, ny);
      const side = smoothstep(column * 0.4, column * 1.18, Math.abs(x - width / 2));
      if (distance <= 1) {
        let ground = 1;
        for (const [sx, sy, size, depth] of SEAS) {
          const d = Math.hypot(nx - sx, ny - sy) / size;
          ground *= 1 - depth * (1 - smoothstep(0.3, 1.2, d));
        }
        const calm = tile ? 1 : 0.3 + 0.7 * side;
        const nz = Math.sqrt(1 - distance * distance);
        const mix = smoothstep(0.7, 0.36, nx * SUN_X + ny * SUN_Y);
        moon[Math.round(mix * MIXES)]!.push(x, y, nx, ny, nz, ground, spacing * 0.42 * calm);
      } else if (!tile && !(col & 1) && !(row & 1)) {
        const corner = Math.hypot(x, height - y) / (Math.min(width, height) * 0.95);
        const tone = side * (0.22 + 0.78 * Math.exp(-corner * corner * 1.7));
        if (tone > 0.04) field.push(x, y, 0.45 + 1.2 * tone);
      }
    }
  }
  const made: Raster = {
    moon: moon.map((dots) => new Float32Array(dots)),
    field: new Float32Array(field),
  };
  // Dragging a pane edge visits many sizes; only the latest few are worth keeping.
  if (cache.size >= 6) cache.clear();
  cache.set(key, made);
  return made;
}

export const halftone: FullPanePattern = (
  ctx,
  width,
  height,
  time,
  content,
  accent,
  strength,
  tile,
) => {
  const { moon, field } = raster(width, height, tile);
  // The moon wanes from a half to a crescent and fills again.
  const phase = 1.72 + 0.36 * Math.sin(time * 0.15 - 1);
  const lightX = SUN_X * Math.sin(phase);
  const lightY = SUN_Y * Math.sin(phase);
  const lightZ = Math.cos(phase);

  /** Specks this small look the same as squares, which cost a fraction of an arc. */
  const speck = (x: number, y: number, size: number) =>
    ctx.fillRect(x - size * 0.886, y - size * 0.886, size * 1.772, size * 1.772);

  if (field.length) {
    ctx.fillStyle = content;
    ctx.globalAlpha = 0.34 * strength;
    for (let i = 0; i < field.length; i += 3) speck(field[i]!, field[i + 1]!, field[i + 2]!);
  }

  const peak = (tile ? 0.95 : 0.6) * strength;
  const print = (dots: Float32Array, ink: string, alpha: number) => {
    if (alpha <= 0) return;
    ctx.fillStyle = ink;
    ctx.globalAlpha = alpha;
    for (let i = 0; i < dots.length; i += STRIDE) {
      const facing = dots[i + 2]! * lightX + dots[i + 3]! * lightY + dots[i + 4]! * lightZ;
      // The night side keeps a trace of light, so the disc stays whole.
      const light = 0.025 + 0.975 * smoothstep(-0.06, 0.6, facing) * dots[i + 5]!;
      const size = dots[i + 6]! * Math.sqrt(clamp01(light));
      if (size < 1.4) speck(dots[i]!, dots[i + 1]!, size);
      else {
        // One path per dot rasterises faster than one path holding them all.
        ctx.beginPath();
        ctx.arc(dots[i]!, dots[i + 1]!, size, 0, TAU);
        ctx.fill();
      }
    }
  };
  moon.forEach((dots, band) => {
    const over = (peak * band) / MIXES;
    // Under the accent layer, this keeps the summed opacity equal in every band.
    print(dots, content, (peak - over) / (1 - over));
    print(dots, accent, over);
  });
};
