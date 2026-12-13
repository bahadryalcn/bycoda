import type { LiveBackgroundPalette, LiveBackgroundScene } from "./types";
import { themePalette } from "../../../../shared/theme/palette";

/** The shared scrim colour at an alpha, as #RRGGBBAA for canvas. */
const scrimAt = (alpha: number) =>
  `${themePalette.scrim}${Math.round(alpha * 255)
    .toString(16)
    .padStart(2, "0")}`;

/**
 * A luminous dendrite: a deterministic branching structure grows from the
 * lower edge of the pane with strictly isotropic (1:1) proportions. On wider
 * chat panes, graceful flanking arbors rise along the left and right edges so
 * both flanks frame the calm central reading column. The resting artwork is
 * painted once into an offscreen layer; while the AI replies, a fixed set of
 * pulses travels from the trunks along chosen routes and blooms at synapses.
 */

type Rgb = readonly [number, number, number];

/** Branch geometry in normalized tree units: x right, y up, trunk base at 0,0. */
type Branch = {
  x0: number;
  y0: number;
  c1x: number;
  c1y: number;
  c2x: number;
  c2y: number;
  x1: number;
  y1: number;
  depth: number;
  parent: number;
  root: boolean;
};

type CrownBounds = {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  width: number;
  height: number;
  centerX: number;
};

const CROWN_DEPTH = 7;
const ROOT_DEPTH = 4;
const FLANK_DEPTH = 5;
const FLANK_ROOT_DEPTH = 3;
const SEED = 0x2b7e1516;
const LEFT_FLANK_SEED = 0x51a3c9e7;
const RIGHT_FLANK_SEED = 0x7c4b218d;
const MAIN_ROUTE_COUNT = 7;
const FLANK_ROUTE_COUNT = 3;
const SAMPLES = 7;
const CYCLE_SECONDS = 3.6;
const TRAVEL = 0.82;
/** Resting layers larger than this are drawn directly instead of cached. */
const MAX_CACHE_PIXELS = 4_200_000;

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

function growTree(): Branch[] {
  const rand = random(SEED);
  const branches: Branch[] = [];
  const grow = (
    x: number,
    y: number,
    angle: number,
    length: number,
    depth: number,
    parent: number,
    root: boolean,
    maxDepth: number,
  ) => {
    const bend = (rand() - 0.5) * (root ? 0.5 : 0.42);
    const startAngle = angle + bend;
    const endAngle = angle - bend * 0.7 + (rand() - 0.5) * 0.16;
    const x1 = x + Math.sin(angle) * length;
    const y1 = y + Math.cos(angle) * length;
    const index = branches.length;
    branches.push({
      x0: x,
      y0: y,
      c1x: x + Math.sin(startAngle) * length * 0.38,
      c1y: y + Math.cos(startAngle) * length * 0.38,
      c2x: x1 - Math.sin(endAngle) * length * 0.36,
      c2y: y1 - Math.cos(endAngle) * length * 0.36,
      x1,
      y1,
      depth,
      parent,
      root,
    });
    if (depth >= maxDepth) return;
    const count = depth === 0 && !root ? 2 : rand() < (root ? 0.25 : 0.3) ? 3 : 2;
    const spread = root ? 0.4 : depth === 0 ? 0.5 : depth === 1 ? 0.52 : 0.3 + depth * 0.02;
    for (let child = 0; child < count; child++) {
      const offset = (child / (count - 1) - 0.5) * 2 * spread;
      // A vase-shaped crown leans outward, leaving the reading column lighter.
      const lean = root ? 0 : Math.sign(x1 || offset) * 0.05 * Math.min(depth, 2);
      let next = endAngle + offset + lean + (rand() - 0.5) * 0.22;
      // Roots stay low; the crown is drawn gently upward instead of piling up at a limit.
      next = root ? Math.sign(next) * Math.max(1.45, Math.min(2.2, Math.abs(next))) : next * 0.9;
      if (!root) next = Math.max(-1.5, Math.min(1.5, next));
      const shrink = root ? 0.66 + rand() * 0.1 : 0.72 + rand() * 0.1;
      grow(x1, y1, next, length * shrink, depth + 1, index, root, maxDepth);
    }
  };
  grow(0, 0, 0, 0.17, 0, -1, false, CROWN_DEPTH);
  // Short roots anchor the trunk along the lower edge.
  for (const side of [-1, 1]) {
    for (const lean of [1.6, 1.95]) {
      grow(side * 0.01, 0.02, side * lean, 0.19, 1, -1, true, ROOT_DEPTH);
    }
  }
  return branches;
}

/** A slender, ascending secondary neural arbor leaning gently inward from a pane flank. */
function growFlankArbor(seed: number, leanSign: -1 | 1): Branch[] {
  const rand = random(seed);
  const branches: Branch[] = [];
  const grow = (
    x: number,
    y: number,
    angle: number,
    length: number,
    depth: number,
    parent: number,
    root: boolean,
    maxDepth: number,
  ) => {
    const bend = (rand() - 0.5) * (root ? 0.44 : 0.36);
    const startAngle = angle + bend;
    const endAngle = angle - bend * 0.65 + (rand() - 0.5) * 0.14;
    const x1 = x + Math.sin(angle) * length;
    const y1 = y + Math.cos(angle) * length;
    const index = branches.length;
    branches.push({
      x0: x,
      y0: y,
      c1x: x + Math.sin(startAngle) * length * 0.38,
      c1y: y + Math.cos(startAngle) * length * 0.38,
      c2x: x1 - Math.sin(endAngle) * length * 0.36,
      c2y: y1 - Math.cos(endAngle) * length * 0.36,
      x1,
      y1,
      depth,
      parent,
      root,
    });
    if (depth >= maxDepth) return;
    const count = depth === 0 && !root ? 2 : rand() < (root ? 0.2 : 0.24) ? 3 : 2;
    const spread = root ? 0.38 : depth === 0 ? 0.42 : depth === 1 ? 0.4 : 0.3 + depth * 0.015;
    for (let child = 0; child < count; child++) {
      const offset = (child / (count - 1) - 0.5) * 2 * spread;
      const inwardBias = root ? 0 : leanSign * 0.032;
      let next = endAngle + offset + inwardBias + (rand() - 0.5) * 0.18;
      next = root ? Math.sign(next) * Math.max(1.48, Math.min(2.15, Math.abs(next))) : next * 0.85;
      if (!root) next = Math.max(-1.18, Math.min(1.18, next));
      const shrink = root ? 0.65 + rand() * 0.09 : 0.74 + rand() * 0.09;
      grow(x1, y1, next, length * shrink, depth + 1, index, root, maxDepth);
    }
  };
  grow(0, 0, leanSign * 0.2, 0.19, 0, -1, false, FLANK_DEPTH);
  grow(-leanSign * 0.01, 0.02, -leanSign * 1.68, 0.15, 1, -1, true, FLANK_ROOT_DEPTH);
  grow(leanSign * 0.01, 0.02, leanSign * 1.78, 0.14, 1, -1, true, FLANK_ROOT_DEPTH);
  return branches;
}

function measureCrown(branches: readonly Branch[]): CrownBounds {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const branch of branches) {
    if (branch.root) continue;
    const xs = [branch.x0, branch.c1x, branch.c2x, branch.x1];
    const ys = [branch.y0, branch.c1y, branch.c2y, branch.y1];
    for (let i = 0; i < 4; i++) {
      const x = xs[i]!;
      const y = ys[i]!;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return {
    minX,
    maxX,
    minY,
    maxY,
    width: Math.max(0.01, maxX - minX),
    height: Math.max(0.01, maxY - minY),
    centerX: (minX + maxX) * 0.5,
  };
}

const BRANCHES = growTree();
const LEFT_FLANK = growFlankArbor(LEFT_FLANK_SEED, 1);
const RIGHT_FLANK = growFlankArbor(RIGHT_FLANK_SEED, -1);

const MAIN_BOUNDS = measureCrown(BRANCHES);
const LEFT_BOUNDS = measureCrown(LEFT_FLANK);
const RIGHT_BOUNDS = measureCrown(RIGHT_FLANK);
const FLANK_MAX_WIDTH = Math.max(LEFT_BOUNDS.width, RIGHT_BOUNDS.width);
const FLANK_MAX_HEIGHT = Math.max(LEFT_BOUNDS.height, RIGHT_BOUNDS.height);

/** Crown tips spread evenly across a canopy, each traced back to its trunk. */
function chooseRoutes(
  branches: readonly Branch[],
  tipDepth: number,
  routeCount: number,
): number[][] {
  const tips: { index: number; angle: number }[] = [];
  branches.forEach((branch, index) => {
    if (!branch.root && branch.depth === tipDepth) {
      tips.push({ index, angle: Math.atan2(branch.x1, branch.y1) });
    }
  });
  tips.sort((a, b) => a.angle - b.angle);
  const routes: number[][] = [];
  for (let route = 0; route < routeCount; route++) {
    const tip = tips[Math.round(((route + 0.5) / routeCount) * (tips.length - 1))]!;
    const chain: number[] = [];
    for (let index = tip.index; index >= 0; index = branches[index]!.parent) chain.unshift(index);
    routes.push(chain);
  }
  return routes;
}

type RouteSpec = {
  arbor: 0 | 1 | 2;
  chain: number[];
};

const ALL_ROUTES: RouteSpec[] = [
  ...chooseRoutes(BRANCHES, CROWN_DEPTH, MAIN_ROUTE_COUNT).map((chain) => ({
    arbor: 0 as const,
    chain,
  })),
  ...chooseRoutes(LEFT_FLANK, FLANK_DEPTH, FLANK_ROUTE_COUNT).map((chain) => ({
    arbor: 1 as const,
    chain,
  })),
  ...chooseRoutes(RIGHT_FLANK, FLANK_DEPTH, FLANK_ROUTE_COUNT).map((chain) => ({
    arbor: 2 as const,
    chain,
  })),
];

// Launch order alternates sides so the light never sweeps in one direction.
const MAIN_ROUTE_ORDER = [3, 1, 5, 0, 4, 2, 6] as const;
const WIDE_ROUTE_ORDER = [7, 3, 10, 1, 8, 5, 11, 0, 9, 4, 12, 2, 6] as const;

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
    [0, 1],
    [0.08, 0.78],
    [0.2, 0.36],
    [0.38, 0.13],
    [0.62, 0.035],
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
  // Pixel geometry: 8 numbers per branch (start, two controls, end).
  const mainGeometry = new Float64Array(BRANCHES.length * 8);
  const leftGeometry = new Float64Array(LEFT_FLANK.length * 8);
  const rightGeometry = new Float64Array(RIGHT_FLANK.length * 8);
  const arborGeometries = [mainGeometry, leftGeometry, rightGeometry] as const;
  // Each route is sampled into a polyline with cumulative lengths.
  const routePoints = ALL_ROUTES.map(
    ({ chain }) => new Float64Array(chain.length * SAMPLES * 2 + 2),
  );
  const routeLengths = ALL_ROUTES.map(({ chain }) => new Float64Array(chain.length * SAMPLES + 1));
  let unit = 1;
  let flankUnit = 1;
  let compact = false;
  let hasFlanks = false;
  let mainCx = 0;
  let leftCx = 0;
  let rightCx = 0;
  let cache: HTMLCanvasElement | null = null;
  let cacheKey = "";
  let accentRgb: Rgb | null | undefined;
  let contentRgb: Rgb | null | undefined;
  let accentGlow: HTMLCanvasElement | null = null;
  let accentReadable = true;
  // Scratch output of pointAt, kept outside the frame loop to avoid allocation.
  let px = 0;
  let py = 0;

  const projectArbor = (
    branches: readonly Branch[],
    target: Float64Array,
    cx: number,
    base: number,
    scale: number,
  ) => {
    branches.forEach((branch, index) => {
      const o = index * 8;
      // Strictly 1:1 isotropic projection: identical scale for X and Y.
      target[o] = cx + branch.x0 * scale;
      target[o + 1] = base - branch.y0 * scale;
      target[o + 2] = cx + branch.c1x * scale;
      target[o + 3] = base - branch.c1y * scale;
      target[o + 4] = cx + branch.c2x * scale;
      target[o + 5] = base - branch.c2y * scale;
      target[o + 6] = cx + branch.x1 * scale;
      target[o + 7] = base - branch.y1 * scale;
    });
  };

  const sampleRoute = (route: number) => {
    const spec = ALL_ROUTES[route]!;
    const geometry = arborGeometries[spec.arbor];
    const chain = spec.chain;
    const points = routePoints[route]!;
    const lengths = routeLengths[route]!;
    let n = 0;
    points[0] = geometry[chain[0]! * 8]!;
    points[1] = geometry[chain[0]! * 8 + 1]!;
    lengths[0] = 0;
    for (const index of chain) {
      const o = index * 8;
      for (let s = 1; s <= SAMPLES; s++) {
        const t = s / SAMPLES;
        const u = 1 - t;
        const a = u * u * u;
        const b = 3 * u * u * t;
        const c = 3 * u * t * t;
        const d = t * t * t;
        const x =
          a * geometry[o]! + b * geometry[o + 2]! + c * geometry[o + 4]! + d * geometry[o + 6]!;
        const y =
          a * geometry[o + 1]! + b * geometry[o + 3]! + c * geometry[o + 5]! + d * geometry[o + 7]!;
        n++;
        points[n * 2] = x;
        points[n * 2 + 1] = y;
        lengths[n] = lengths[n - 1]! + Math.hypot(x - points[n * 2 - 2]!, y - points[n * 2 - 1]!);
      }
    }
  };

  const layout = () => {
    compact = width <= 200;
    const aspect = width / Math.max(1, height);
    hasFlanks = !compact && aspect > 0.95;

    let mainBase = height;
    if (compact) {
      // Generous isotropic framing for square thumbnails so the crown fills ~80% of the tile.
      unit = Math.min((height * 0.84) / MAIN_BOUNDS.height, (width * 0.88) / MAIN_BOUNDS.width);
      mainCx = width * 0.5 - MAIN_BOUNDS.centerX * unit;
      mainBase = Math.min(height * 0.92, (height + MAIN_BOUNDS.maxY * unit) * 0.52);
    } else if (hasFlanks) {
      unit = Math.min((height * 0.88) / MAIN_BOUNDS.height, (width * 0.72) / MAIN_BOUNDS.width);
      mainCx = width * 0.5 - MAIN_BOUNDS.centerX * unit;
      mainBase = height - Math.min(height * 0.035, unit * 0.025);
      flankUnit = Math.min((height * 0.82) / FLANK_MAX_HEIGHT, (width * 0.3) / FLANK_MAX_WIDTH);
      const flankCenter = Math.min(0.15, Math.max(0.12, 0.11 + (aspect - 0.95) * 0.04));
      leftCx = width * flankCenter - LEFT_BOUNDS.centerX * flankUnit;
      rightCx = width * (1 - flankCenter) - RIGHT_BOUNDS.centerX * flankUnit;
      const flankBase = height - Math.min(height * 0.03, flankUnit * 0.025);
      projectArbor(LEFT_FLANK, leftGeometry, leftCx, flankBase, flankUnit);
      projectArbor(RIGHT_FLANK, rightGeometry, rightCx, flankBase, flankUnit);
    } else {
      const widthFit = width <= 300 ? 0.92 : 1.02;
      unit = Math.min((height * 0.86) / MAIN_BOUNDS.height, (width * widthFit) / MAIN_BOUNDS.width);
      mainCx = width * 0.5 - MAIN_BOUNDS.centerX * unit;
      mainBase = height - Math.min(height * 0.04, unit * 0.03);
    }

    projectArbor(BRANCHES, mainGeometry, mainCx, mainBase, unit);

    const routeLimit = hasFlanks ? ALL_ROUTES.length : MAIN_ROUTE_COUNT;
    for (let route = 0; route < routeLimit; route++) sampleRoute(route);
  };

  /** Writes the point at arc length `distance` of a route into px/py; returns its sample index. */
  const pointAt = (route: number, distance: number) => {
    const points = routePoints[route]!;
    const lengths = routeLengths[route]!;
    const last = lengths.length - 1;
    if (distance <= 0) {
      px = points[0]!;
      py = points[1]!;
      return 0;
    }
    if (distance >= lengths[last]!) {
      px = points[last * 2]!;
      py = points[last * 2 + 1]!;
      return last;
    }
    let low = 0;
    let high = last;
    while (high - low > 1) {
      const mid = (low + high) >> 1;
      if (lengths[mid]! <= distance) low = mid;
      else high = mid;
    }
    const span = lengths[high]! - lengths[low]! || 1;
    const t = (distance - lengths[low]!) / span;
    px = points[low * 2]! + (points[high * 2]! - points[low * 2]!) * t;
    py = points[low * 2 + 1]! + (points[high * 2 + 1]! - points[low * 2 + 1]!) * t;
    return low;
  };

  const traceBranches = (
    ctx: CanvasRenderingContext2D,
    branches: readonly Branch[],
    geometry: Float64Array,
    depth: number,
    root: boolean,
  ) => {
    ctx.beginPath();
    branches.forEach((branch, index) => {
      if (branch.depth !== depth || branch.root !== root) return;
      const o = index * 8;
      ctx.moveTo(geometry[o]!, geometry[o + 1]!);
      ctx.bezierCurveTo(
        geometry[o + 2]!,
        geometry[o + 3]!,
        geometry[o + 4]!,
        geometry[o + 5]!,
        geometry[o + 6]!,
        geometry[o + 7]!,
      );
    });
  };

  const branchWidth = (depth: number, scale: number, weight = 1) =>
    Math.max(compact ? 0.65 : 0.5, (scale / (compact ? 175 : 260)) * 2.3 * weight * 0.66 ** depth);

  const paintHalo = (
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    radius: number,
    alpha: number,
  ) => {
    if (!accentRgb || radius <= 0) return;
    const halo = ctx.createRadialGradient(x, y, 0, x, y, radius);
    halo.addColorStop(0, rgba(accentRgb, alpha));
    halo.addColorStop(0.38, rgba(accentRgb, alpha * 0.42));
    halo.addColorStop(1, rgba(accentRgb, 0));
    ctx.fillStyle = halo;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  };

  const paintArbor = (
    ctx: CanvasRenderingContext2D,
    branches: readonly Branch[],
    geometry: Float64Array,
    scale: number,
    crownDepth: number,
    rootDepth: number,
    weight: number,
    accentStep: number,
    minTipDepth: number,
    rich: boolean,
  ) => {
    ctx.strokeStyle = palette.content;
    for (let depth = 1; depth <= rootDepth; depth++) {
      traceBranches(ctx, branches, geometry, depth, true);
      ctx.globalAlpha = (0.42 - depth * 0.08) * weight;
      ctx.lineWidth = branchWidth(depth + 1, scale, weight);
      ctx.stroke();
    }
    for (let depth = 0; depth <= crownDepth; depth++) {
      traceBranches(ctx, branches, geometry, depth, false);
      ctx.globalAlpha = (0.64 - depth * 0.035) * (0.9 + 0.1 * weight);
      ctx.lineWidth = branchWidth(depth, scale, weight);
      ctx.stroke();
    }

    // Synapses: quiet content points at tips, accent light at chosen terminals.
    const dot = Math.max(compact ? 1 : 0.8, scale / (compact ? 115 : 520));
    ctx.fillStyle = palette.content;
    ctx.globalAlpha = 0.5;
    ctx.beginPath();
    branches.forEach((branch, index) => {
      if (branch.root || branch.depth < minTipDepth) return;
      const o = index * 8 + 6;
      ctx.moveTo(geometry[o]! + dot, geometry[o + 1]!);
      ctx.arc(geometry[o]!, geometry[o + 1]!, dot, 0, Math.PI * 2);
    });
    ctx.fill();

    const glow = rich ? accentGlow : null;
    if (glow) {
      const size = Math.max(compact ? 10 : 14, scale * (compact ? 0.11 : 0.05));
      ctx.globalAlpha = 0.55;
      branches.forEach((branch, index) => {
        if (branch.root || branch.depth !== crownDepth || index % accentStep !== 0) return;
        const x = geometry[index * 8 + 6]!;
        const y = geometry[index * 8 + 7]!;
        ctx.drawImage(glow, x - size / 2, y - size / 2, size, size);
      });
    }
    ctx.fillStyle = palette.accent;
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    branches.forEach((branch, index) => {
      if (branch.root || branch.depth !== crownDepth || index % accentStep !== 0) return;
      const o = index * 8 + 6;
      ctx.moveTo(geometry[o]! + dot * 1.4, geometry[o + 1]!);
      ctx.arc(geometry[o]!, geometry[o + 1]!, dot * 1.4, 0, Math.PI * 2);
    });
    ctx.fill();
  };

  /** The resting artwork. `rich` adds gradients, glows and reading-column relief. */
  const paintStatic = (ctx: CanvasRenderingContext2D, rich: boolean) => {
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    const cx = width / 2;

    if (rich && accentRgb) {
      // Soft isotropic accent atmosphere anchors each arbor without stretching.
      if (compact) {
        paintHalo(ctx, mainCx, height * 0.68, Math.min(width, height) * 0.72, 0.19);
      } else {
        paintHalo(ctx, mainCx, height * 0.94, unit * 0.62, 0.14);
        if (hasFlanks) {
          paintHalo(ctx, leftCx, height * 0.92, flankUnit * 0.56, 0.15);
          paintHalo(ctx, rightCx, height * 0.92, flankUnit * 0.56, 0.15);
        }
      }
    }

    paintArbor(
      ctx,
      BRANCHES,
      mainGeometry,
      unit,
      CROWN_DEPTH,
      ROOT_DEPTH,
      1,
      compact ? 3 : 5,
      CROWN_DEPTH - 1,
      rich,
    );

    if (hasFlanks) {
      paintArbor(
        ctx,
        LEFT_FLANK,
        leftGeometry,
        flankUnit,
        FLANK_DEPTH,
        FLANK_ROOT_DEPTH,
        0.86,
        4,
        FLANK_DEPTH,
        rich,
      );
      paintArbor(
        ctx,
        RIGHT_FLANK,
        rightGeometry,
        flankUnit,
        FLANK_DEPTH,
        FLANK_ROOT_DEPTH,
        0.86,
        4,
        FLANK_DEPTH,
        rich,
      );
    }

    ctx.globalAlpha = 1;

    if (rich && width > 260) {
      // Reading-column relief: soften the centre behind chat text while keeping flanks luminous.
      const reliefStrength = Math.min(1, (width - 260) / 220);
      ctx.save();
      ctx.globalCompositeOperation = "destination-out";
      ctx.translate(cx, height * 0.36);
      const rx = Math.min(width * 0.3, 26 * 16);
      const ry = height * 0.62;
      ctx.scale(rx / ry, 1);
      const relief = ctx.createRadialGradient(0, 0, 0, 0, 0, ry);
      relief.addColorStop(0, scrimAt(0.55 * reliefStrength));
      relief.addColorStop(0.55, scrimAt(0.32 * reliefStrength));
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

  /** A tapered trail from `from` to `to` along a route, as one polyline. */
  const strokeRoute = (ctx: CanvasRenderingContext2D, route: number, from: number, to: number) => {
    const points = routePoints[route]!;
    const lengths = routeLengths[route]!;
    let index = pointAt(route, from);
    ctx.beginPath();
    ctx.moveTo(px, py);
    while (index + 1 < lengths.length && lengths[index + 1]! < to) {
      index++;
      ctx.lineTo(points[index * 2]!, points[index * 2 + 1]!);
    }
    pointAt(route, to);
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

      const presence = Math.max(0, Math.min(1, signal.presence));
      if (presence <= 0.002) return;
      const energy = Math.max(0, Math.min(1, signal.energy ?? 0));
      const glow = layer ? accentGlow : null;
      const strength = presence * (0.82 + energy * 0.18);

      // Light adds up on dark themes; on light themes it stays an ordinary tint.
      const additive = layer !== null && contentRgb != null && relativeLuminance(contentRgb) > 0.4;
      if (additive) ctx.globalCompositeOperation = "lighter";
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      const ink = accentReadable ? palette.accent : palette.content;
      ctx.strokeStyle = ink;
      ctx.fillStyle = ink;
      const activeRoutes = hasFlanks ? WIDE_ROUTE_ORDER : MAIN_ROUTE_ORDER;
      const routeCount = activeRoutes.length;
      for (let slot = 0; slot < routeCount; slot++) {
        const route = activeRoutes[slot]!;
        const routeScale = ALL_ROUTES[route]!.arbor === 0 ? unit : flankUnit;
        const head = Math.max(compact ? 1 : 1.1, routeScale / (compact ? 185 : 300));
        const lengths = routeLengths[route]!;
        const total = lengths[lengths.length - 1]!;
        const cycle = (((time / CYCLE_SECONDS + slot / routeCount) % 1) + 1) % 1;
        if (cycle < TRAVEL) {
          // Ease out of the trunk, glide through the canopy, settle at the tip.
          const t = cycle / TRAVEL;
          const eased = t * t * (3 - 2 * t) * 0.65 + t * 0.35;
          const distance = eased * total;
          const fadeIn = Math.min(1, t * 6);
          const tail = total * 0.2;
          // The branch the light has passed keeps a faint glow, then a bright tapered tail.
          ctx.globalAlpha = strength * fadeIn * 0.16;
          ctx.lineWidth = head * 0.9;
          strokeRoute(ctx, route, 0, distance);
          for (let part = 0; part < 3; part++) {
            ctx.globalAlpha = strength * fadeIn * (0.18 + part * 0.22);
            ctx.lineWidth = head * (0.9 + part * 0.35);
            strokeRoute(
              ctx,
              route,
              distance - tail * (1 - part / 3),
              distance - tail * (1 - (part + 1) / 3),
            );
          }
          pointAt(route, distance);
          if (glow) {
            const size = head * 22;
            ctx.globalAlpha = strength * fadeIn * 0.9;
            ctx.drawImage(glow, px - size / 2, py - size / 2, size, size);
          }
          ctx.globalAlpha = strength * fadeIn;
          ctx.beginPath();
          ctx.arc(px, py, head * 1.2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          // Arrival: the synapse blooms and the route's afterglow fades out.
          const fade = 1 - (cycle - TRAVEL) / (1 - TRAVEL);
          const bloom = fade * fade;
          ctx.globalAlpha = strength * bloom * 0.16;
          ctx.lineWidth = head * 0.9;
          strokeRoute(ctx, route, 0, total);
          pointAt(route, total);
          if (glow) {
            const size = head * (22 + (1 - fade) * 18);
            ctx.globalAlpha = strength * bloom * 0.95;
            ctx.drawImage(glow, px - size / 2, py - size / 2, size, size);
          }
          ctx.globalAlpha = strength * bloom;
          ctx.beginPath();
          ctx.arc(px, py, head * (1.2 + (1 - fade)), 0, Math.PI * 2);
          ctx.fill();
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
