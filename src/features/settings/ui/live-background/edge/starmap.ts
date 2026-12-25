import { calmReadingColumn, type FullPanePattern, TAU } from "./types";

/**
 * A page from a star atlas: real constellation figures on the flanks over three depths of field
 * stars and a faint coordinate net. The sky sways a few pixels, nearer layers further than distant
 * ones, and the figures take turns brightening.
 */
interface Figure {
  /** Pane fraction the figure hangs from, then its offset and size in chart pixels. */
  readonly anchor: readonly [x: number, y: number];
  readonly offset: readonly [x: number, y: number];
  readonly size: number;
  /** x, y and apparent brightness (0..1). */
  readonly stars: readonly (readonly [x: number, y: number, light: number])[];
  readonly lines: readonly (readonly [from: number, to: number])[];
  /** Still drawn when the pane has room for one column of figures only. */
  readonly narrow: boolean;
}

const DIPPER: Figure = {
  anchor: [0, 0],
  offset: [42, 120],
  size: 270,
  stars: [
    [0, 0.14, 0.8],
    [0.25, 0, 0.75],
    [0.41, 0.07, 0.85],
    [0.58, 0.14, 0.45],
    [0.64, 0.34, 0.65],
    [0.94, 0.36, 0.7],
    [0.99, 0.11, 1],
  ],
  lines: [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 4],
    [4, 5],
    [5, 6],
    [6, 3],
  ],
  narrow: true,
};
const ORION: Figure = {
  anchor: [0, 1],
  offset: [70, -330],
  size: 250,
  stars: [
    [0.06, 0.02, 1],
    [0.62, 0.08, 0.7],
    [0.28, 0.54, 0.7],
    [0.37, 0.5, 0.75],
    [0.46, 0.46, 0.65],
    [0.16, 1.04, 0.65],
    [0.76, 0.96, 1],
    [0.36, -0.16, 0.45],
  ],
  lines: [
    [0, 7],
    [7, 1],
    [0, 2],
    [1, 4],
    [2, 3],
    [3, 4],
    [2, 5],
    [4, 6],
    [5, 6],
  ],
  narrow: false,
};
const CYGNUS: Figure = {
  anchor: [1, 0],
  offset: [-310, 90],
  size: 260,
  stars: [
    [0.08, 0.04, 1],
    [0.33, 0.29, 0.75],
    [0.63, 0.6, 0.45],
    [0.92, 0.93, 0.7],
    [0.08, 0.64, 0.65],
    [0.62, 0.08, 0.7],
    [0.88, 0, 0.5],
  ],
  lines: [
    [0, 1],
    [1, 2],
    [2, 3],
    [4, 1],
    [1, 5],
    [5, 6],
  ],
  narrow: false,
};
const SCORPIUS: Figure = {
  anchor: [1, 1],
  offset: [-320, -350],
  size: 290,
  stars: [
    [0.06, 0, 0.6],
    [0, 0.17, 0.7],
    [0.05, 0.34, 0.55],
    [0.26, 0.24, 1],
    [0.36, 0.38, 0.55],
    [0.44, 0.6, 0.65],
    [0.47, 0.8, 0.45],
    [0.62, 0.95, 0.6],
    [0.82, 0.92, 0.7],
    [0.9, 0.76, 0.5],
    [0.8, 0.68, 0.9],
  ],
  lines: [
    [0, 1],
    [1, 2],
    [1, 3],
    [3, 4],
    [4, 5],
    [5, 6],
    [6, 7],
    [7, 8],
    [8, 9],
    [9, 10],
  ],
  narrow: true,
};
const FIGURES = [DIPPER, ORION, CYGNUS, SCORPIUS];
const TILE_FIGURES: readonly Figure[] = [{ ...DIPPER, offset: [14, 42], size: 92 }];

const FIELD_STARS = 270;
const TILE_FIELD_STARS = 26;
const TONES = 6;
/** Seconds of phase one figure holds the light. */
const TURN = 9;

const fract = (value: number) => value - Math.floor(value);

export const starmap: FullPanePattern = (
  ctx,
  width,
  height,
  time,
  content,
  accent,
  strength,
  tile,
) => {
  const scale = tile ? width / 120 : Math.max(0.8, Math.min(width / 1280, height / 800));
  const swayX = (tile ? 2 : 34) * scale * Math.sin(time * 0.085);
  const swayY = (tile ? 1 : 12) * scale * Math.cos(time * 0.067);

  // Coordinate net: circles around a pole above the pane and the meridians that leave it.
  if (!tile) {
    const poleX = width * 0.5 + swayX * 0.5;
    const poleY = -height * 0.42 + swayY * 0.5;
    const far = Math.hypot(width / 2, height * 1.42) + 40 * scale;
    ctx.strokeStyle = content;
    ctx.lineWidth = 0.9;
    ctx.globalAlpha = 0.17 * strength;
    ctx.beginPath();
    for (let ring = 1; ring <= 5; ring++) {
      const radius = (far * (ring + 0.6)) / 5.8;
      ctx.moveTo(poleX + radius, poleY);
      ctx.arc(poleX, poleY, radius, 0, Math.PI);
    }
    for (let k = 0; k <= 10; k++) {
      const angle = (Math.PI * (k + 0.5)) / 11 + time * 0.0006;
      ctx.moveTo(poleX + Math.cos(angle) * far * 0.2, poleY + Math.sin(angle) * far * 0.2);
      ctx.lineTo(poleX + Math.cos(angle) * far, poleY + Math.sin(angle) * far);
    }
    ctx.stroke();
  }

  // Field stars. The plastic-number sequence spreads them evenly without a visible grid, and
  // most are small: a real sky has few bright stars. Twinkle only nudges the tone.
  const fieldStars = tile ? TILE_FIELD_STARS : FIELD_STARS;
  const margin = 40 * scale;
  ctx.fillStyle = content;
  for (let tone = 0; tone < TONES; tone++) {
    ctx.globalAlpha = (0.34 + (0.6 * tone) / (TONES - 1)) * strength;
    ctx.beginPath();
    for (let i = 0; i < fieldStars; i++) {
      const size = fract(i * 0.618034) ** 3;
      const twinkle = 0.12 * Math.sin(time * (0.35 + (i % 5) * 0.07) + i * 2.4);
      const light = Math.min(0.999, Math.max(0, 0.12 + 0.75 * size + twinkle));
      if (Math.floor(light * TONES) !== tone) continue;
      const depth = 0.25 + 0.75 * size;
      const x = fract(0.17 + i * 0.7548776662) * (width + margin * 2) - margin + swayX * depth;
      const y = fract(0.31 + i * 0.569840291) * (height + margin * 2) - margin + swayY * depth;
      const radius = (tile ? 0.5 : 0.8) + (tile ? 0.5 : 1.5) * size;
      ctx.moveTo(x + radius, y);
      ctx.arc(x, y, radius, 0, TAU);
    }
    ctx.fill();
  }

  const figures = tile ? TILE_FIGURES : FIGURES;
  const chosen = width > 640 || tile ? figures : figures.filter((figure) => figure.narrow);
  for (let f = 0; f < chosen.length; f++) {
    const { anchor, offset, size, stars, lines } = chosen[f]!;
    const left = anchor[0] * width + offset[0] * scale + swayX;
    const top = anchor[1] * height + offset[1] * scale + swayY;
    const reach = size * scale;
    const turn = 0.5 + 0.5 * Math.cos((time / TURN - f) * (TAU / chosen.length));
    const glow = tile ? 1 : turn * turn * turn;

    // Atlas lines stop short of the stars, so each star keeps its own clear point of light.
    ctx.lineWidth = tile ? 1 : 1.15;
    ctx.beginPath();
    for (const [from, to] of lines) {
      const a = stars[from]!;
      const b = stars[to]!;
      const dx = (b[0] - a[0]) * reach;
      const dy = (b[1] - a[1]) * reach;
      const gap = Math.min(0.3, (tile ? 4.5 : 9) / Math.hypot(dx, dy));
      const ax = left + a[0] * reach;
      const ay = top + a[1] * reach;
      ctx.moveTo(ax + dx * gap, ay + dy * gap);
      ctx.lineTo(ax + dx * (1 - gap), ay + dy * (1 - gap));
    }
    ctx.strokeStyle = content;
    ctx.globalAlpha = 0.5 * (1 - 0.6 * glow) * strength;
    ctx.stroke();
    ctx.strokeStyle = accent;
    ctx.globalAlpha = 0.85 * glow * strength;
    ctx.stroke();

    // Halo, then core. Brightness is size first, as on a printed chart.
    for (let layer = 0; layer < 2; layer++) {
      ctx.fillStyle = layer ? content : accent;
      ctx.globalAlpha = (layer ? 0.92 : 0.16 + 0.12 * glow) * strength;
      ctx.beginPath();
      for (const [sx, sy, light] of stars) {
        const core = (tile ? 1.1 : 1.3) + (tile ? 1.3 : 2.4) * light * light;
        const radius = layer ? core : core * 2.3;
        const x = left + sx * reach;
        const y = top + sy * reach;
        ctx.moveTo(x + radius, y);
        ctx.arc(x, y, radius, 0, TAU);
      }
      ctx.fill();
    }
  }

  if (!tile) calmReadingColumn(ctx, width, height, 0.2);
};
