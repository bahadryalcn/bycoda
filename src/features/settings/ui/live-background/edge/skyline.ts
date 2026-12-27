import { maskInk } from "../../../../../shared/theme/palette";
import { calmStill, drawStill, fillFading, perSize, seeded } from "./still";
import { dot, type FullPanePattern, readingCalm, smoothstep, TAU } from "./types";

/**
 * A city at night. Three planes of towers climb both flanks and drop to low roofs under the
 * conversation. Light catches the roofs and the walls that face the centre. Windows warm up and
 * go dark again, a soft searchlight sweeps the sky over each flank, and one aircraft crosses it
 * without a blink.
 */
interface Plane {
  /** x, y pairs of the roofline, left to right. */
  readonly outline: number[];
  /** x0, y0, x1, y1 of every edge that catches the light. */
  readonly lit: number[];
  readonly top: number;
}

interface City {
  readonly planes: readonly Plane[];
  /** x, y, phase, rate, ink (0 content, 1 accent) and opacity of every window in sight. */
  readonly windows: number[];
}

interface PlaneStyle {
  /** Roof height as a fraction of the pane, at the edge and in the centre. */
  readonly flank: number;
  readonly centre: number;
  readonly towers: readonly [narrowest: number, widest: number];
  readonly body: number;
  readonly rim: number;
}

const PLANES: readonly PlaneStyle[] = [
  { flank: 0.84, centre: 0.12, towers: [32, 60], body: 0.17, rim: 0.34 },
  { flank: 0.55, centre: 0.07, towers: [44, 84], body: 0.2, rim: 0.42 },
  { flank: 0.29, centre: 0.03, towers: [60, 116], body: 0.28, rim: 0.62 },
];
const TILE_PLANES: readonly PlaneStyle[] = [
  { flank: 0.86, centre: 0.66, towers: [17, 25], body: 0.3, rim: 0.65 },
  { flank: 0.44, centre: 0.3, towers: [21, 31], body: 0.45, rim: 0.95 },
];
const MAX_WINDOWS = 330;
const WINDOW_STRIDE = 6;
/** Seconds of phase the aircraft needs for one crossing. */
const FLIGHT = 44;
/** Searchlights: roof position across the pane, resting angle from vertical, sweep and phase. */
const BEAMS = [
  [0.13, 0.3, 0.34, 0],
  [0.88, -0.34, 0.3, 2.2],
] as const;
/** Half the opening angle of a beam, drawn as nested slivers so its edge stays soft. */
const BEAM_SPREAD = 0.075;
const BEAM_LAYERS = 5;

/** Roof corners from the left wall to the right wall, as width fraction and pixels above eaves. */
function roof(kind: number, w: number, h: number, thin: number): number[] {
  const mast = thin / w;
  const cut = Math.min(w * 0.4, h * 0.2);
  switch (kind) {
    case 0: // Stepped crown with a needle.
      return [
        [0, -h * 0.2, 0.16, -h * 0.2, 0.16, -h * 0.09, 0.32, -h * 0.09, 0.32, 0],
        [0.5 - mast, 0, 0.5, h * 0.17, 0.5 + mast, 0],
        [0.68, 0, 0.68, -h * 0.09, 0.84, -h * 0.09, 0.84, -h * 0.2, 1, -h * 0.2],
      ].flat();
    case 1: // One setback on the left.
      return [0, -h * 0.16, 0.34, -h * 0.16, 0.34, 0, 1, 0];
    case 2: // Raked roof.
      return [0, -cut, 1, 0];
    case 3: // Flat roof with an off-centre antenna.
      return [0, 0, 0.66 - mast, 0, 0.66, h * 0.12, 0.66 + mast, 0, 1, 0];
    case 4: // Plant room.
      return [0, 0, 0.22, 0, 0.22, w * 0.12, 0.6, w * 0.12, 0.6, 0, 1, 0];
    case 5: // One setback on the right.
      return [0, 0, 0.6, 0, 0.6, -h * 0.13, 1, -h * 0.13];
    case 6: // Chamfered top.
      return [0, -cut, 0.24, 0, 0.76, 0, 1, -cut];
    default:
      return [0, 0, 1, 0];
  }
}

/** Highest point of a roofline within `reach` pixels of `x`. */
function roofAt({ outline }: Plane, x: number, reach: number): number {
  let y = Infinity;
  for (let i = 0; i + 3 < outline.length; i += 2) {
    if (outline[i + 2]! < x - reach || outline[i]! > x + reach) continue;
    y = Math.min(y, outline[i + 1]!, outline[i + 3]!);
  }
  return y;
}

// Towers grow with the pane, which also bounds how many there can be.
const cityScale = (width: number, height: number, tile: boolean) =>
  tile ? width / 120 : Math.max(0.72, Math.min(width / 1280, height / 800), width / 2600);

const city = perSize((width, height, tile): City => {
  const scale = cityScale(width, height, tile);
  const narrow = !tile && width <= 520;
  const styles = tile ? TILE_PLANES : PLANES;
  const planes: Plane[] = [];
  const panes: { plane: number; at: number[] }[] = [];
  styles.forEach(({ flank, centre, towers }, p) => {
    const outline: number[] = [];
    const lit: number[] = [];
    let x = -towers[0] * scale * 0.6;
    let top = height;
    outline.push(x, height + 4);
    for (let b = 0; x < width; b++) {
      const key = p * 100 + b;
      const w = (towers[0] + (towers[1] - towers[0]) * seeded(key + 0.1)) * scale;
      const u = (x + w / 2) / width;
      const rise = smoothstep(0.1, 0.52, Math.abs(u - 0.5));
      const reach = centre + (flank - centre) * rise * (narrow ? 0.62 : 1);
      const h = height * reach * (0.62 + 0.38 * seeded(key + 0.7));
      const y = height - h;
      const kind = Math.floor(seeded(key + 0.4) * 8);
      const corners = roof(kind, w, h, Math.max(tile ? 0.6 : 0.9, 1.2 * scale));
      const from = outline.length;
      for (let c = 0; c < corners.length; c += 2) {
        outline.push(x + corners[c]! * w, y - corners[c + 1]!);
        top = Math.min(top, y - corners[c + 1]!);
      }
      for (let c = from; c < from + corners.length - 2; c += 2) {
        const dx = outline[c + 2]! - outline[c]!;
        if (dx > 0.01) lit.push(outline[c]!, outline[c + 1]!, outline[c + 2]!, outline[c + 3]!);
      }
      const eave = outline[u < 0.5 ? from + corners.length - 1 : from + 1]!;
      const wall = u < 0.5 ? x + w : x;
      lit.push(wall, eave, wall, Math.min(height, eave + h * 0.55));
      // A narrow alley down to a lower block keeps some neighbours apart.
      const gap = seeded(key + 0.9) < 0.5 ? 0 : (tile ? 2 : 4) * scale;
      if (gap) outline.push(x + w, height - h * 0.3, x + w + gap, height - h * 0.3);

      const pitchX = (tile ? 6 : 8.5) * scale;
      const pitchY = (tile ? 8 : 12) * scale;
      const columns = Math.floor((w - pitchX * 0.6) / pitchX);
      const inset = (w - (columns - 1) * pitchX) / 2;
      const rows = Math.min(40, Math.floor((h * 0.74) / pitchY));
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < columns; c++) {
          const pick = seeded(key * 7.3 + r * 3.17 + c * 11.9);
          if (pick > (tile ? 0.34 : 0.15)) continue;
          const wx = x + inset + c * pitchX;
          panes.push({
            plane: p,
            at: [
              wx,
              y + h * 0.22 + r * pitchY,
              seeded(pick * 991) * TAU,
              0.24 + 0.24 * seeded(pick * 577),
              seeded(pick * 313) < 0.6 ? 1 : 0,
              (0.5 + (0.4 * p) / (styles.length - 1)) * readingCalm(wx, 0, width, height, 0.25),
            ],
          });
        }
      }
      x += w + gap;
    }
    outline.push(x, height + 4);
    planes.push({ outline, lit, top });
  });
  // Only windows no nearer tower covers, thinned evenly when there are too many.
  const seen = panes.filter(({ plane, at }) =>
    planes.every((near, p) => p <= plane || at[1]! + 8 * scale < roofAt(near, at[0]!, 3 * scale)),
  );
  const keep = Math.min(1, MAX_WINDOWS / seen.length);
  const shown = seen.filter((_, i) => Math.floor((i + 1) * keep) > Math.floor(i * keep));
  return { planes, windows: shown.flatMap(({ at }) => at) };
});

export const skyline: FullPanePattern = (
  ctx,
  width,
  height,
  time,
  content,
  accent,
  strength,
  tile,
) => {
  const scale = cityScale(width, height, tile);
  const { planes, windows } = city(width, height, tile);
  const styles = tile ? TILE_PLANES : PLANES;

  drawStill(ctx, `skyline|${content}|${accent}`, width, height, strength, (target, level) => {
    target.lineWidth = 1;
    planes.forEach(({ outline, lit, top }, p) => {
      const ink = p % 2 ? content : accent;
      target.beginPath();
      for (let i = 0; i < outline.length; i += 2) target.lineTo(outline[i]!, outline[i + 1]!);
      fillFading(target, ink, styles[p]!.body * level, top, height);
      target.beginPath();
      for (let i = 0; i < lit.length; i += 4) {
        target.moveTo(lit[i]!, lit[i + 1]!);
        target.lineTo(lit[i + 2]!, lit[i + 3]!);
      }
      target.strokeStyle = ink;
      target.globalAlpha = styles[p]!.rim * level;
      target.stroke();
    });
    if (!tile) calmStill(target, width, height, 0.3);
  });

  for (const [u, lean, sweep, phase] of BEAMS) {
    const x = u * width;
    const y = roofAt(planes[0]!, x, 1);
    const long = height * (tile ? 0.4 : 0.62);
    const angle = lean + sweep * Math.sin(time * 0.32 + phase);
    const light = ctx.createLinearGradient(
      x,
      y,
      x + Math.sin(angle) * long,
      y - Math.cos(angle) * long,
    );
    light.addColorStop(0, accent);
    light.addColorStop(1, maskInk(0));
    ctx.fillStyle = light;
    ctx.globalAlpha = (tile ? 0.09 : 0.05) * strength;
    for (let k = 1; k <= BEAM_LAYERS; k++) {
      const half = (BEAM_SPREAD * k) / BEAM_LAYERS;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.sin(angle - half) * long, y - Math.cos(angle - half) * long);
      ctx.lineTo(x + Math.sin(angle + half) * long, y - Math.cos(angle + half) * long);
      ctx.fill();
    }
  }

  const paneW = (tile ? 2 : 2.6) * scale;
  const paneH = (tile ? 3 : 4) * scale;
  for (let i = 0; i < windows.length; i += WINDOW_STRIDE) {
    const wave = Math.sin(time * windows[i + 3]! + windows[i + 2]!);
    const level = smoothstep(-0.5, 0.8, wave) * windows[i + 5]!;
    if (level < 0.01) continue;
    ctx.fillStyle = windows[i + 4] ? accent : content;
    ctx.globalAlpha = level * strength;
    ctx.fillRect(windows[i]! - paneW / 2, windows[i + 1]!, paneW, paneH);
  }

  // The aircraft: a steady point drawing a thin trail that thins out behind it.
  const way = (time / FLIGHT + 0.1) % 1;
  const span = width * 1.3;
  const x = way * span - width * 0.05;
  const y = height * ((tile ? 0.16 : 0.24) - 0.1 * way);
  const step = (tile ? 5 : 16) * scale;
  ctx.strokeStyle = accent;
  ctx.lineWidth = tile ? 0.8 : 1;
  ctx.lineCap = "butt";
  for (let k = 0; k < 8; k++) {
    const slope = (0.1 * height) / span;
    const calm = readingCalm(x - k * step, 0, width, height, 0.2);
    ctx.globalAlpha = 0.5 * (1 - k / 8) ** 2 * calm * strength;
    ctx.beginPath();
    ctx.moveTo(x - k * step, y + k * step * slope);
    ctx.lineTo(x - (k + 1) * step, y + (k + 1) * step * slope);
    ctx.stroke();
  }
  const near = readingCalm(x, 0, width, height, 0.2) * strength;
  dot(ctx, x, y, (tile ? 1.2 : 1.7) * Math.max(1, scale), content, 0.85 * near);
};
