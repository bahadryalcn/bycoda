import { calmStill, drawMist, drawStill, fillFading, perSize, seeded } from "./still";
import { dot, type FullPanePattern, smoothstep, TAU } from "./types";

/**
 * A clearing in a pine forest. Three depths of conifers frame both flanks, each lit at the crown
 * and lost in ground mist before the nearer trees begin. The trees stand still; mist passes
 * through them and fireflies wander on slow curves, glowing the way one breathes.
 */
interface Stand {
  /** Tree height as a fraction of the pane, at the edge and at the clearing. */
  readonly flank: number;
  readonly clearing: number;
  /** Pixels between trunks, tiers of branches, and how far from the centre trees begin. */
  readonly spacing: number;
  readonly tiers: number;
  readonly open: number;
  /** Share of its height at which a tree has sunk into the mist. */
  readonly fade: number;
  readonly body: number;
  readonly rim: number;
}

const STANDS: readonly Stand[] = [
  { flank: 0.64, clearing: 0.12, spacing: 25, tiers: 6, open: 0, fade: 0.8, body: 0.17, rim: 0.14 },
  {
    flank: 0.74,
    clearing: 0.16,
    spacing: 54,
    tiers: 11,
    open: 0.2,
    fade: 0.66,
    body: 0.2,
    rim: 0.28,
  },
  {
    flank: 0.94,
    clearing: 0.2,
    spacing: 104,
    tiers: 20,
    open: 0.32,
    fade: 0.92,
    body: 0.3,
    rim: 0.42,
  },
];
const TILE_STANDS: readonly Stand[] = [
  { flank: 0.66, clearing: 0.5, spacing: 19, tiers: 5, open: 0, fade: 1, body: 0.28, rim: 0.35 },
  {
    flank: 0.94,
    clearing: 0.5,
    spacing: 36,
    tiers: 8,
    open: 0.14,
    fade: 1.1,
    body: 0.55,
    rim: 0.8,
  },
];
const FIREFLIES = 16;
const TILE_FIREFLIES = 3;
/** Vertical place, size and phase of each bank of mist that crosses the forest. */
const MIST = [
  [0.56, 1, 0],
  [0.7, 1.3, 2.4],
  [0.84, 1.1, 4.3],
] as const;

/** One conifer, clockwise from the tip: sagging boughs that widen downward, never quite even. */
function conifer(x: number, foot: number, tall: number, tiers: number, seed: number): number[] {
  const points = [x, foot - tall];
  const half = tall * (0.13 + 0.05 * seeded(seed));
  const bough = (t: number, side: 1 | -1) => {
    const at = (t + 1) / tiers;
    const uneven = seeded(seed + t * 1.7 + side * 9.1);
    const wide = half * (0.1 + 0.9 * at ** 0.9) * (0.72 + 0.42 * uneven);
    const y = foot - tall * (1 - at * 0.94) + (tall / tiers) * 0.35 * uneven;
    const tip = [x + side * wide, y];
    // The underside climbs back only part of the way to the trunk.
    const notch = [x + side * wide * 0.56, y - (tall / tiers) * 0.2];
    return side > 0 ? [...tip, ...notch] : [...notch, ...tip];
  };
  for (let t = 0; t < tiers; t++) points.push(...bough(t, 1));
  points.push(x + tall * 0.012, foot, x - tall * 0.012, foot);
  for (let t = tiers - 1; t >= 0; t--) points.push(...bough(t, -1));
  return points;
}

const forest = perSize((width, height, tile) => {
  // Trees grow with the pane, which also bounds how many there can be.
  const scale = tile
    ? width / 120
    : Math.max(0.7, Math.min(width / 1280, height / 800), width / 2600);
  const lower = !tile && width <= 520 ? 0.7 : 1;
  return (tile ? TILE_STANDS : STANDS).map((stand, p) => {
    const trees: number[][] = [];
    const count = Math.ceil(width / (stand.spacing * scale)) + 1;
    for (let k = 0; k < count; k++) {
      const seed = p * 71 + k * 3.31 + 5;
      const x = (k + 0.7 * (seeded(seed) - 0.5)) * stand.spacing * scale;
      const away = Math.abs(x / width - 0.5);
      if (away < stand.open) continue;
      const rise = smoothstep(0.12, 0.5, away);
      const reach = (stand.clearing + (stand.flank - stand.clearing) * rise) * lower;
      const tall = height * reach * (0.62 + 0.38 * seeded(seed + 0.6));
      trees.push(conifer(x, height + 6, tall, stand.tiers, seed));
    }
    return trees;
  });
});

export const pines: FullPanePattern = (
  ctx,
  width,
  height,
  time,
  content,
  accent,
  strength,
  tile,
) => {
  const stands = tile ? TILE_STANDS : STANDS;

  drawStill(ctx, `pines|${content}|${accent}`, width, height, strength, (target, level) => {
    target.lineWidth = 0.9;
    target.lineJoin = "round";
    forest(width, height, tile).forEach((trees, p) => {
      const ink = p % 2 ? content : accent;
      for (const points of trees) {
        const top = points[1]!;
        target.beginPath();
        for (let i = 0; i < points.length; i += 2) target.lineTo(points[i]!, points[i + 1]!);
        target.closePath();
        const fade = fillFading(
          target,
          ink,
          stands[p]!.body * level,
          top,
          top + (height - top) * stands[p]!.fade,
        );
        // The rim borrows the same fade, so the outline sinks into the mist with its tree.
        target.strokeStyle = fade;
        target.globalAlpha = stands[p]!.rim * level;
        target.stroke();
      }
    });
    if (!tile) calmStill(target, width, height, 0.26);
  });

  for (const [level, size, phase] of MIST) {
    for (const side of [0.12, 0.88]) {
      const x = width * (side + 0.16 * Math.sin(time * 0.24 + phase + side * 3));
      const y = height * (level + 0.02 * Math.sin(time * 0.31 + phase));
      const long = width * (tile ? 0.3 : 0.2) * size;
      drawMist(ctx, x, y, long, height * 0.05 * size, tile ? 0.14 : 0.2);
    }
  }

  const scale = tile ? width / 120 : Math.max(0.8, Math.min(width / 1280, height / 800));
  const count = tile ? TILE_FIREFLIES : FIREFLIES;
  for (let k = 0; k < count; k++) {
    const home = 0.5 + (k % 2 ? 1 : -1) * (tile ? 0.3 : 0.27 + 0.19 * seeded(k + 2));
    const x =
      width * home +
      width * 0.045 * Math.sin(time * 0.34 + k * 2.1) +
      width * 0.015 * Math.sin(time * 0.62 + k * 4.4);
    const y =
      height * (0.4 + (0.5 * ((k * 5) % count)) / count) +
      height * 0.06 * Math.sin(time * 0.42 + k * 1.3) +
      height * 0.02 * Math.cos(time * 0.74 + k * 2.9);
    const pace = 0.8 + 0.2 * seeded(k);
    const breath = 0.3 + 0.7 * smoothstep(-1, 1, Math.sin(time * pace + k * (TAU / 3.3)));
    for (let ring = 5; ring >= 1; ring--) {
      dot(ctx, x, y, ring * (tile ? 1.7 : 3.2) * scale, accent, 0.055 * breath * strength);
    }
    dot(ctx, x, y, (tile ? 1.5 : 1.7) * scale, content, 0.9 * breath * strength);
  }
};
