import type { LiveBackgroundPalette, LiveBackgroundScene } from "./types";
import { themePalette } from "../../../../shared/theme/palette";

/** The shared scrim colour at an alpha, as #RRGGBBAA for canvas. */
const scrimAt = (alpha: number) =>
  `${themePalette.scrim}${Math.round(alpha * 255)
    .toString(16)
    .padStart(2, "0")}`;

/**
 * A luminous dendrite rooted at the lower centre. Its boughs open low and sweep out to both
 * sides, so the crown fills the flanks and leaves the reading column open. The tree is grown
 * once per pane shape from gentle arcs. The resting artwork is painted once into an
 * offscreen layer; soft lights travel from the trunk to the tips, brighter while the AI replies.
 */

type Rgb = readonly [number, number, number];

/** Nodes in tree units (x right, y up, trunk base at 0,0), parents always before children. */
type Tree = {
  x: number[];
  y: number[];
  parent: number[];
  /** Share of all tips carried by each node: 1 at the trunk, near 0 at a twig. */
  load: number[];
  tips: number[];
};

const SEED = 0x2b7e1516;
const MAX_NODES = 1500;
const STEP = 0.014;
const TRUNK_NODES = 10;
/** Shortest twig worth drawing, in nodes; shorter stubs would read as thorns. */
const MIN_TWIG = 5;
/** Where side branches leave their parent, by depth, as fractions of its length. */
const FORKS: readonly (readonly number[])[] = [
  [0.24, 0.36, 0.48, 0.6, 0.72, 0.85],
  [0.3, 0.48, 0.66, 0.82],
  [0.42, 0.68],
];
const WIDTH_LEVELS = 10;
const ROUTE_COUNT = 10;
const CYCLE_SECONDS = 10;
const TAIL_PARTS = 12;
/** Resting layers larger than this are drawn directly instead of cached. */
const MAX_CACHE_PIXELS = 4_200_000;

const clamp01 = (value: number) => (value < 0 ? 0 : value > 1 ? 1 : value);
const smoothstep = (from: number, to: number, value: number) => {
  const t = clamp01((value - from) / (to - from));
  return t * t * (3 - 2 * t);
};

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Grows the tree for a pane whose half width is `half` tree units. Every branch is a single
 * gentle arc, and side branches bend back toward their parent's heading like real boughs.
 */
function growTree(half: number, maxDepth: number): Tree {
  const rand = random(SEED);
  const tree: Tree = { x: [], y: [], parent: [], load: [], tips: [] };
  const { x, y, parent, load, tips } = tree;
  const add = (nx: number, ny: number, from: number) => {
    x.push(nx);
    y.push(ny);
    parent.push(from);
    load.push(0);
    return x.length - 1;
  };
  for (let i = 0; i < TRUNK_NODES; i++) add(0, i * STEP, i - 1);

  // Headings are radians from vertical, positive to the right.
  const grow = (from: number, heading: number, curl: number, length: number, depth: number) => {
    const count = Math.round(length / STEP);
    const nodes: number[] = [];
    let node = from;
    for (let i = 0; i < count && x.length < MAX_NODES; i++) {
      const angle = heading + (curl * (i + 0.5)) / count;
      const nx = x[node]! + Math.sin(angle) * STEP;
      const ny = y[node]! + Math.cos(angle) * STEP;
      // Side branches stop before the pane's edges and before the open reading column.
      if (depth > 0) {
        const u = Math.abs(nx) / half;
        if (u > 0.98 || ny > 0.96 || ny < 0.07 || u < 0.3 + 0.12 * smoothstep(0.3, 0.6, ny)) break;
      }
      node = add(nx, ny, node);
      nodes.push(node);
    }
    if (depth > 0 && nodes.length < MIN_TWIG) {
      for (const list of [x, y, parent, load]) list.length -= nodes.length;
      return;
    }
    tips.push(node);
    for (let at = node; at >= 0; at = parent[at]!) load[at]!++;
    if (depth >= maxDepth) return;
    FORKS[depth]!.forEach((fraction, fork) => {
      const index = Math.floor(fraction * count);
      if (index >= nodes.length) return;
      const along = heading + (curl * (index + 0.5)) / count;
      // The first and every other fork opens upward, the rest downward and shorter.
      const up = fork % 2 === 0;
      const turn = (up ? -1 : 1) * (Math.sign(along) || 1) * (0.62 + rand() * 0.3);
      const share = (0.7 - 0.34 * fraction) * (up ? 1 : 0.68) * (0.85 + rand() * 0.3);
      grow(nodes[index]!, along + turn, -turn * (0.55 + rand() * 0.3), length * share, depth + 1);
    });
  };
  for (const side of [-1, 1]) {
    const dx = half * 0.9;
    const dy = 0.52 + rand() * 0.06;
    const chord = Math.atan2(dx, dy);
    // The bough leaves almost level and lifts toward its tip, cradling the open centre.
    const bow = Math.min(0.34, 1.5 - chord);
    const length = Math.hypot(dx, dy) * 1.03;
    grow(TRUNK_NODES - 1, side * (chord + bow), -side * 2 * bow, length, 0);
  }
  const total = load[0] || 1;
  tree.load = load.map((value) => value / total);
  return tree;
}

/** Resolves any CSS color the browser understands into sRGB channels. */
function readRgb(color: string): Rgb | null {
  if (typeof document === "undefined") return null;
  const probe = document.createElement("canvas");
  probe.width = 1;
  probe.height = 1;
  const ctx = probe.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.fillStyle = themePalette.scrim;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  const data = ctx.getImageData(0, 0, 1, 1).data;
  return [data[0]!, data[1]!, data[2]!];
}

const rgba = ([r, g, b]: Rgb, alpha: number) => `rgba(${r},${g},${b},${alpha})`;
const linear = (channel: number) => {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};
const relativeLuminance = ([r, g, b]: Rgb) =>
  0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);

/**
 * Content is designed to contrast with the pane, so its opposite approximates
 * the background. A pale accent on a light theme falls back to content ink.
 */
function readableAgainstBackground(accent: Rgb | null, content: Rgb | null | undefined) {
  if (!accent || !content) return true;
  const background = relativeLuminance(content) > 0.4 ? 0.012 : 0.98;
  const own = relativeLuminance(accent);
  return (Math.max(own, background) + 0.05) / (Math.min(own, background) + 0.05) >= 3;
}

/** A soft gaussian-like light, drawn once and stamped with drawImage. */
function createGlow(rgb: Rgb): HTMLCanvasElement | null {
  const size = 96;
  const sprite = document.createElement("canvas");
  sprite.width = size;
  sprite.height = size;
  const ctx = sprite.getContext("2d");
  if (!ctx) return null;
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  const stops: readonly (readonly [number, number])[] = [
    [0, 0.8],
    [0.12, 0.6],
    [0.28, 0.28],
    [0.5, 0.09],
    [0.75, 0.02],
    [1, 0],
  ];
  for (const [offset, alpha] of stops) gradient.addColorStop(offset, rgba(rgb, alpha));
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  return sprite;
}

export function createNeuralTreeScene(palette: LiveBackgroundPalette): LiveBackgroundScene {
  let width = 0;
  let height = 0;
  let unit = 1;
  let compact = false;
  let tree: Tree | null = null;
  let treeKey = "";
  /** Each route: x, y and cumulative length per node from the trunk to a tip, in CSS pixels. */
  let routes: Float64Array[] = [];
  let cache: HTMLCanvasElement | null = null;
  let cacheKey = "";
  let accentRgb: Rgb | null | undefined;
  let contentRgb: Rgb | null | undefined;
  let accentGlow: HTMLCanvasElement | null = null;
  let accentReadable = true;
  // Scratch output of pointAt, kept outside the frame loop to avoid allocation.
  let px = 0;
  let py = 0;

  const toX = (x: number) => width / 2 + x * unit;
  // The trunk starts below the edge, so it rises out of the frame instead of floating.
  const toY = (y: number) => height + 4 - y * unit;

  const layout = () => {
    compact = Math.max(width, height) <= 240;
    // A portrait pane keeps a natural crown over its lower part instead of a stretched one.
    unit = Math.min(height, width * 1.15);
    const half = Math.min(2.4, width / 2 / unit);
    const key = `${half.toFixed(3)}:${compact}`;
    if (!tree || key !== treeKey) tree = growTree(half, compact ? 2 : 3);
    treeKey = key;

    // Lights visit tips spread over both flanks.
    const sorted = [...tree.tips].sort((a, b) => tree!.x[a]! - tree!.x[b]!);
    routes = Array.from({ length: ROUTE_COUNT }, (_, route) => {
      const rank = ((Math.floor(route / 2) + 0.5) / ROUTE_COUNT) * (route % 2 ? -1 : 1);
      const place = rank < 0 ? 1 + rank : rank;
      const chain: number[] = [];
      let node = sorted[Math.floor(place * sorted.length)]!;
      for (; node >= 0; node = tree!.parent[node]!) chain.unshift(node);
      const points = new Float64Array(chain.length * 3);
      chain.forEach((at, n) => {
        const x = toX(tree!.x[at]!);
        const y = toY(tree!.y[at]!);
        points[n * 3] = x;
        points[n * 3 + 1] = y;
        points[n * 3 + 2] =
          n === 0
            ? 0
            : points[n * 3 - 1]! + Math.hypot(x - points[n * 3 - 3]!, y - points[n * 3 - 2]!);
      });
      return points;
    });
  };

  /** Writes the point at arc length `distance` of a route into px/py; returns its node. */
  const pointAt = (points: Float64Array, distance: number) => {
    let low = 0;
    let high = points.length / 3 - 1;
    while (high - low > 1) {
      const mid = (low + high) >> 1;
      if (points[mid * 3 + 2]! <= distance) low = mid;
      else high = mid;
    }
    const span = points[high * 3 + 2]! - points[low * 3 + 2]! || 1;
    const t = clamp01((distance - points[low * 3 + 2]!) / span);
    px = points[low * 3]! + (points[high * 3]! - points[low * 3]!) * t;
    py = points[low * 3 + 1]! + (points[high * 3 + 1]! - points[low * 3 + 1]!) * t;
    return low;
  };

  /** The resting artwork. `rich` adds the atmosphere and the reading-column relief. */
  const paintStatic = (ctx: CanvasRenderingContext2D, rich: boolean) => {
    if (!tree) return;
    const { x, y, parent, load, tips } = tree;
    const ends = new Set(tips);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (rich && accentRgb) {
      const radius = unit * 0.6;
      const halo = ctx.createRadialGradient(width / 2, height, 0, width / 2, height, radius);
      halo.addColorStop(0, rgba(accentRgb, 0.08));
      halo.addColorStop(0.4, rgba(accentRgb, 0.03));
      halo.addColorStop(1, rgba(accentRgb, 0));
      ctx.fillStyle = halo;
      ctx.fillRect(width / 2 - radius, height - radius, radius * 2, radius);
    }

    // Segments run between midpoints with the node as control, so boughs bend without corners.
    const trunk = compact ? 1.9 : Math.min(5.5, Math.max(2.6, unit / 180));
    const twig = compact ? 0.55 : 0.8;
    ctx.strokeStyle = palette.content;
    for (let level = 0; level < WIDTH_LEVELS; level++) {
      const share = (level + 0.5) / WIDTH_LEVELS;
      ctx.beginPath();
      for (let node = 1; node < x.length; node++) {
        const from = parent[node]!;
        if (!load[node]) continue;
        const size = Math.min(WIDTH_LEVELS - 1, Math.floor(Math.sqrt(load[node]!) * WIDTH_LEVELS));
        if (size !== level) continue;
        const back = Math.max(0, parent[from]!);
        ctx.moveTo(toX((x[back]! + x[from]!) / 2), toY((y[back]! + y[from]!) / 2));
        ctx.quadraticCurveTo(
          toX(x[from]!),
          toY(y[from]!),
          toX((x[from]! + x[node]!) / 2),
          toY((y[from]! + y[node]!) / 2),
        );
        if (ends.has(node)) ctx.lineTo(toX(x[node]!), toY(y[node]!));
      }
      ctx.lineWidth = twig + (trunk - twig) * share;
      ctx.globalAlpha = 0.36 + 0.3 * share;
      ctx.stroke();
    }

    // Synapses: a small bead on some tips only, so the crown's edge stays quiet.
    const bead = compact ? 0.8 : Math.min(2, Math.max(1.2, unit / 520));
    ctx.fillStyle = accentReadable ? palette.accent : palette.content;
    ctx.globalAlpha = 0.75;
    ctx.beginPath();
    tips.forEach((node, index) => {
      if (index % 3 !== 0) return;
      const cx = toX(x[node]!);
      const cy = toY(y[node]!);
      ctx.moveTo(cx + bead, cy);
      ctx.arc(cx, cy, bead, 0, Math.PI * 2);
    });
    ctx.fill();
    ctx.globalAlpha = 1;

    if (rich && width > 260) {
      // Whatever still crosses the reading column is softened behind the text.
      const strength = Math.min(1, (width - 260) / 220);
      ctx.save();
      ctx.globalCompositeOperation = "destination-out";
      ctx.translate(width * 0.5, height * 0.5);
      const rx = Math.min(width * 0.3, 28 * 16);
      const ry = height * 0.62;
      ctx.scale(rx / ry, 1);
      const relief = ctx.createRadialGradient(0, 0, 0, 0, 0, ry);
      relief.addColorStop(0, scrimAt(0.7 * strength));
      relief.addColorStop(0.6, scrimAt(0.45 * strength));
      relief.addColorStop(1, scrimAt(0));
      ctx.fillStyle = relief;
      ctx.fillRect(-ry, -ry, ry * 2, ry * 2);
      ctx.restore();
    }
  };

  /** Bounded cache of the resting layer at the destination's backing resolution. */
  const cachedLayer = (ctx: CanvasRenderingContext2D): HTMLCanvasElement | null => {
    if (typeof document === "undefined") return null;
    const backing = (ctx as { canvas?: { width?: unknown } }).canvas;
    if (!backing || typeof backing.width !== "number" || backing.width <= 0) return null;
    const ratio = backing.width / width;
    const cacheWidth = Math.round(width * ratio);
    const cacheHeight = Math.round(height * ratio);
    if (cacheWidth * cacheHeight > MAX_CACHE_PIXELS) return null;
    const key = `${cacheWidth}x${cacheHeight}`;
    if (cache && cacheKey === key) return cache;
    if (accentRgb === undefined) accentRgb = readRgb(palette.accent);
    if (contentRgb === undefined) contentRgb = readRgb(palette.content);
    if (!accentGlow && accentRgb) accentGlow = createGlow(accentRgb);
    accentReadable = readableAgainstBackground(accentRgb, contentRgb);
    cache ??= document.createElement("canvas");
    cache.width = cacheWidth;
    cache.height = cacheHeight;
    const layer = cache.getContext("2d");
    if (!layer) return null;
    layer.setTransform(ratio, 0, 0, ratio, 0, 0);
    layer.clearRect(0, 0, width, height);
    paintStatic(layer, true);
    cacheKey = key;
    return cache;
  };

  const strokeRoute = (
    ctx: CanvasRenderingContext2D,
    points: Float64Array,
    from: number,
    to: number,
  ) => {
    let node = pointAt(points, from);
    ctx.beginPath();
    ctx.moveTo(px, py);
    while ((node + 1) * 3 < points.length && points[(node + 1) * 3 + 2]! < to) {
      node++;
      ctx.lineTo(points[node * 3]!, points[node * 3 + 1]!);
    }
    pointAt(points, to);
    ctx.lineTo(px, py);
    ctx.stroke();
  };

  return {
    resize(nextWidth, nextHeight) {
      width = Math.max(0, nextWidth);
      height = Math.max(0, nextHeight);
      cacheKey = "";
      if (width > 0 && height > 0) layout();
    },

    draw(ctx, time, _delta, signal) {
      ctx.clearRect(0, 0, width, height);
      if (width <= 0 || height <= 0) return;

      const layer = cachedLayer(ctx);
      if (layer) ctx.drawImage(layer, 0, 0, width, height);
      else paintStatic(ctx, false);

      const presence = clamp01(signal.presence);
      if (presence <= 0.002) return;
      const strength = presence * (0.8 + clamp01(signal.energy ?? 0) * 0.2);
      const line = compact ? 1.1 : Math.min(2.6, Math.max(1.5, unit / 420));

      // Light adds up on dark themes; on light themes it stays an ordinary tint.
      const additive = layer !== null && contentRgb != null && relativeLuminance(contentRgb) > 0.4;
      if (additive) ctx.globalCompositeOperation = "lighter";
      // Butt caps: overlapping round caps would show as beads along the tail.
      ctx.lineCap = "butt";
      ctx.lineJoin = "round";
      ctx.strokeStyle = accentReadable ? palette.accent : palette.content;
      ctx.lineWidth = line;
      for (let slot = 0; slot < routes.length; slot++) {
        const points = routes[slot]!;
        const total = points[points.length - 1]!;
        const cycle = (((time / CYCLE_SECONDS + slot / ROUTE_COUNT) % 1) + 1) % 1;
        const tail = unit * 0.3;
        // The light leaves the trunk softly and melts into the tip, never popping in or out.
        const distance = cycle * total;
        const level = strength * smoothstep(0, 0.2, cycle) * smoothstep(1, 0.8, cycle);
        for (let part = 0; part < TAIL_PARTS; part++) {
          const to = distance - tail * (1 - (part + 1) / TAIL_PARTS);
          if (to <= 0) continue;
          ctx.globalAlpha = level * 0.7 * ((part + 1) / TAIL_PARTS) ** 1.6;
          strokeRoute(ctx, points, Math.max(0, to - tail / TAIL_PARTS), to);
        }
        if (layer && accentGlow) {
          pointAt(points, distance);
          const size = line * 17;
          ctx.globalAlpha = level * 0.6;
          ctx.drawImage(accentGlow, px - size / 2, py - size / 2, size, size);
        }
      }
      if (additive) ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
    },

    dispose() {
      if (cache) {
        cache.width = 0;
        cache.height = 0;
      }
      cache = null;
      accentGlow = null;
    },
  };
}
