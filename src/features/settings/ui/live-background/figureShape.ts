/** Geometry shared by the three human silhouettes: smooth outlines and their distance fields. */

/** One closed loop, flattened as x, y pairs. */
export type Loop = Float32Array;
type Point = readonly [number, number];

export const clamp01 = (value: number) => (value < 0 ? 0 : value > 1 ? 1 : value);
export const smoothstep = (from: number, to: number, value: number) => {
  const t = clamp01((value - from) / (to - from));
  return t * t * (3 - 2 * t);
};

/** Integer hash to [0, 1): layout choices are fixed, never random. */
export function hash(a: number, b: number): number {
  let h = Math.imul(a + 0x9e3779b9, 374761393) ^ Math.imul(b + 0x85ebca6b, 668265263);
  h = Math.imul(h ^ (h >>> 15), 2246822519);
  h = Math.imul(h ^ (h >>> 13), 3266489917);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Closed outline from its right half, listed from the crown down to the base. */
export const mirrored = (right: readonly Point[]): Point[] => [
  ...right,
  ...right
    .filter(([x]) => x > 0)
    .reverse()
    .map(([x, y]): Point => [-x, y]),
];

/** Smooth closed curve through the points (Catmull-Rom), sampled into a polyline. */
export function smoothLoop(points: readonly Point[], samples: number): Loop {
  const n = points.length;
  const loop = new Float32Array(n * samples * 2);
  for (let i = 0; i < n; i++) {
    const a = points[(i + n - 1) % n]!;
    const b = points[i]!;
    const c = points[(i + 1) % n]!;
    const d = points[(i + 2) % n]!;
    for (let s = 0; s < samples; s++) {
      const t = s / samples;
      for (let axis = 0; axis < 2; axis++) {
        const p = b[axis]!;
        const q = c[axis]!;
        const start = (q - a[axis]!) / 2;
        const end = (d[axis]! - p) / 2;
        loop[(i * samples + s) * 2 + axis] =
          p + t * (start + t * (3 * (q - p) - 2 * start - end + t * (2 * (p - q) + start + end)));
      }
    }
  }
  return loop;
}

/** Places a loop drawn in figure units into the pane. */
export const placeLoop = (loop: Loop, x: number, y: number, scale: number): Loop =>
  loop.map((value, i) => value * scale + (i % 2 ? y : x));

/** Distance to the outline: negative inside. A loop inside another one is a gap. */
export function signedDistance(loops: readonly Loop[], x: number, y: number): number {
  let nearest = Infinity;
  let inside = false;
  for (const loop of loops) {
    let ax = loop[loop.length - 2]!;
    let ay = loop[loop.length - 1]!;
    for (let i = 0; i < loop.length; i += 2) {
      const bx = loop[i]!;
      const by = loop[i + 1]!;
      const ex = bx - ax;
      const ey = by - ay;
      const along = clamp01(((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1));
      const dx = x - ax - along * ex;
      const dy = y - ay - along * ey;
      nearest = Math.min(nearest, dx * dx + dy * dy);
      if (ay > y !== by > y && x < (ex * (y - ay)) / ey + ax) inside = !inside;
      ax = bx;
      ay = by;
    }
  }
  return inside ? -Math.sqrt(nearest) : Math.sqrt(nearest);
}

export function traceLoop(ctx: CanvasRenderingContext2D, loop: Loop) {
  ctx.moveTo(loop[0]!, loop[1]!);
  for (let i = 2; i < loop.length; i += 2) ctx.lineTo(loop[i]!, loop[i + 1]!);
  ctx.closePath();
}
