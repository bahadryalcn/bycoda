import { clamp01, type FullPanePattern, smoothstep } from "./types";

/**
 * Folded paper. An irregular mesh of planes stays in place between two soft lamps, one per ink,
 * that swing slowly around it, so each plane brightens and dims at its own moment. The folds are
 * full on the flanks and thin out plane by plane toward the reading column.
 */
const TARGET_CELLS = 84;
const MIN_CELL = 84;
const RIDGE_TONES = 6;

type Mesh = {
  cell: number;
  /** x, y and sway phase of every vertex. */
  points: Float32Array;
  /** Three vertex indices per plane. */
  planes: Uint16Array;
  /** Unit normal (x, y, z), horizontal position and weight per plane. */
  surface: Float32Array;
  /** Vertex pairs grouped by ridge strength, faintest first. */
  ridges: number[][];
};

const cache = new Map<string, Mesh>();

/** Deterministic noise in 0..1 for a lattice position. */
function noise(col: number, row: number, seed: number): number {
  const value = Math.sin(col * 127.1 + row * 311.7 + seed * 74.7) * 43758.5453;
  return value - Math.floor(value);
}

/** Delaunay triangulation (Bowyer-Watson): the best-shaped triangles for any set of points. */
function triangulate(points: readonly (readonly number[])[], span: number): number[][] {
  const n = points.length;
  const all = [...points, [-9 * span, -9 * span], [10 * span, -9 * span], [0, 12 * span]];
  // Each triangle carries its circumcircle: a, b, c, centre x, centre y, squared radius.
  const make = (a: number, b: number, c: number): number[] => {
    const [ax, ay] = all[a] as [number, number];
    const bx = all[b]![0]! - ax;
    const by = all[b]![1]! - ay;
    const cx = all[c]![0]! - ax;
    const cy = all[c]![1]! - ay;
    const d = 2 * (bx * cy - by * cx);
    const ux = (cy * (bx * bx + by * by) - by * (cx * cx + cy * cy)) / d;
    const uy = (bx * (cx * cx + cy * cy) - cx * (bx * bx + by * by)) / d;
    return [a, b, c, ax + ux, ay + uy, ux * ux + uy * uy];
  };
  let triangles = [make(n, n + 1, n + 2)];
  for (let p = 0; p < n; p++) {
    const [x, y] = points[p] as [number, number];
    const open = new Map<string, [number, number]>();
    const kept: number[][] = [];
    for (const t of triangles) {
      if ((x - t[3]!) ** 2 + (y - t[4]!) ** 2 >= t[5]!) {
        kept.push(t);
        continue;
      }
      for (const [a, b] of [
        [t[0]!, t[1]!],
        [t[1]!, t[2]!],
        [t[2]!, t[0]!],
      ] as const) {
        // An edge shared by two removed triangles lies inside the hole.
        if (!open.delete(`${b},${a}`)) open.set(`${a},${b}`, [a, b]);
      }
    }
    for (const [a, b] of open.values()) kept.push(make(a, b, p));
    triangles = kept;
  }
  return triangles.filter((t) => t[0]! < n && t[1]! < n && t[2]! < n);
}

function mesh(width: number, height: number, tile: boolean): Mesh {
  const key = `${width}x${height}`;
  const known = cache.get(key);
  if (known) return known;

  const cell = tile ? width / 3.1 : Math.max(MIN_CELL, Math.sqrt((width * height) / TARGET_CELLS));
  const vertices: number[][] = [];
  // Two cells of margin put the ragged hull of the mesh outside the pane.
  for (let row = -2; row <= Math.ceil(height / cell) + 2; row++) {
    for (let col = -2; col <= Math.ceil(width / cell) + 2; col++) {
      const x = (col + (row & 1 ? 0.5 : 0) + (noise(col, row, 1) - 0.5) * 0.86) * cell;
      const y = (row + (noise(col, row, 2) - 0.5) * 0.86) * cell;
      vertices.push([x, y, noise(col, row, 3) * cell * 0.85, noise(col, row, 4) * 6.28]);
    }
  }

  // Scales with the mesh, so the number of planes stays the same at any pane size.
  const column = width * 0.264;
  const poolRadius = Math.min(width, height) * 0.85;
  const planes: number[] = [];
  const surface: number[] = [];
  const edges = new Map<string, { a: number; b: number; weight: number }>();
  for (const [a, b, c] of triangulate(vertices, Math.max(width, height)) as [
    number,
    number,
    number,
  ][]) {
    const [ax, ay, az] = vertices[a] as [number, number, number];
    const [bx, by, bz] = vertices[b] as [number, number, number];
    const [cx, cy, cz] = vertices[c] as [number, number, number];
    if (Math.max(ax, bx, cx) < 0 || Math.min(ax, bx, cx) > width) continue;
    if (Math.max(ay, by, cy) < 0 || Math.min(ay, by, cy) > height) continue;
    const x = (ax + bx + cx) / 3;
    const y = (ay + by + cy) / 3;
    let weight = 1;
    if (!tile) {
      // A little scatter breaks the border of the relief into single planes.
      const away = Math.abs(x - width / 2) + (noise(a, b, c) - 0.5) * cell * 0.5;
      const side = smoothstep(column * 0.5, column * 1.3, away);
      const left = Math.hypot(x, height - y) / poolRadius;
      const right = Math.hypot(width - x, height - y) / poolRadius;
      const pool = Math.exp(-left * left * 1.6) + Math.exp(-right * right * 1.6);
      weight = clamp01(side * (0.5 + 0.5 * pool));
    }
    if (weight < 0.01) continue;
    let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const length = Math.hypot(nx, ny, nz) * Math.sign(nz);
    nx /= length;
    ny /= length;
    nz /= length;
    planes.push(a, b, c);
    surface.push(nx, ny, nz, x / width, weight);
    for (const [from, to] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const id = from < to ? `${from},${to}` : `${to},${from}`;
      const edge = edges.get(id);
      if (edge) edge.weight = Math.min(edge.weight, weight);
      else edges.set(id, { a: from, b: to, weight });
    }
  }
  const ridges: number[][] = Array.from({ length: RIDGE_TONES }, () => []);
  for (const { a, b, weight } of edges.values()) {
    ridges[Math.min(RIDGE_TONES - 1, Math.floor(weight * RIDGE_TONES))]!.push(a, b);
  }
  const made = {
    cell,
    points: new Float32Array(vertices.flatMap(([x, y, , phase]) => [x!, y!, phase!])),
    planes: new Uint16Array(planes),
    surface: new Float32Array(surface),
    ridges,
  };
  // Dragging a pane edge visits many sizes; only the latest few are worth keeping.
  if (cache.size >= 6) cache.clear();
  cache.set(key, made);
  return made;
}

export const facets: FullPanePattern = (
  ctx,
  width,
  height,
  time,
  content,
  accent,
  strength,
  tile,
) => {
  const { cell, points, planes, surface, ridges } = mesh(width, height, tile);
  // The paper breathes by a few pixels; the light does the rest.
  const sway = cell * 0.025;
  const px = (i: number) => points[i * 3]! + sway * Math.sin(time * 0.21 + points[i * 3 + 2]!);
  const py = (i: number) => points[i * 3 + 1]! + sway * Math.cos(time * 0.17 + points[i * 3 + 2]!);

  for (const lamp of [0, 1]) {
    ctx.fillStyle = lamp ? accent : content;
    const base = lamp ? 0.1 + 0.9 * Math.sin(time * 0.24 + 1) : 3.6 + 0.9 * Math.sin(time * 0.2);
    const peak = (lamp ? 0.42 : 0.28) * (tile ? 1.6 : 1) * strength;
    for (let i = 0; i < planes.length / 3; i++) {
      // Each fold shows one ink only: planes turned right face the accent lamp, the rest the other.
      if (surface[i * 5]! > 0 !== lamp > 0) continue;
      // The light comes from a slightly different side at each end of the pane.
      const angle = base + (surface[i * 5 + 3]! - 0.5) * 1.2;
      const facing =
        (surface[i * 5]! * Math.cos(angle) + surface[i * 5 + 1]! * Math.sin(angle)) * 0.8 +
        surface[i * 5 + 2]! * 0.6;
      const alpha = peak * surface[i * 5 + 4]! * (0.06 + 0.94 * smoothstep(0.5, 1.02, facing));
      if (alpha < 0.004) continue;
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      for (let corner = 0; corner < 3; corner++) {
        const v = planes[i * 3 + corner]!;
        if (corner) ctx.lineTo(px(v), py(v));
        else ctx.moveTo(px(v), py(v));
      }
      ctx.fill();
    }
  }
  ctx.strokeStyle = content;
  ctx.lineWidth = tile ? 0.9 : 0.8;
  ridges.forEach((pairs, tone) => {
    ctx.globalAlpha = ((tile ? 0.5 : 0.3) * strength * (tone + 0.5)) / RIDGE_TONES;
    ctx.beginPath();
    for (let i = 0; i < pairs.length; i += 2) {
      ctx.moveTo(px(pairs[i]!), py(pairs[i]!));
      ctx.lineTo(px(pairs[i + 1]!), py(pairs[i + 1]!));
    }
    ctx.stroke();
  });
};
