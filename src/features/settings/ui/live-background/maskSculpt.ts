import { clamp01, smoothstep } from "./figureShape";

/** A mask carved as a small distance field and lit from two sides. x runs right, y down and z to the
 * viewer; the head spans about -1 to 1 in y. */

type Vec = readonly [number, number, number];

const ellipsoid = (x: number, y: number, z: number, c: Vec, r: Vec) => {
  const px = (x - c[0]) / r[0];
  const py = (y - c[1]) / r[1];
  const pz = (z - c[2]) / r[2];
  const k = Math.hypot(px, py, pz);
  const g = Math.hypot(px / r[0], py / r[1], pz / r[2]);
  return g < 1e-6 ? -Math.min(...r) : (k * (k - 1)) / g;
};

/** A tapered rod from a to b. */
const rod = (x: number, y: number, z: number, a: Vec, b: Vec, from: number, to: number) => {
  const ex = b[0] - a[0];
  const ey = b[1] - a[1];
  const ez = b[2] - a[2];
  const t = clamp01(
    ((x - a[0]) * ex + (y - a[1]) * ey + (z - a[2]) * ez) / (ex * ex + ey * ey + ez * ez),
  );
  return (
    Math.hypot(x - a[0] - t * ex, y - a[1] - t * ey, z - a[2] - t * ez) - (from + (to - from) * t)
  );
};

const join = (a: number, b: number, soft: number) => {
  const h = Math.max(soft - Math.abs(a - b), 0) / soft;
  return Math.min(a, b) - (h * h * soft) / 4;
};
const carve = (a: number, b: number, soft: number) => -join(-a, b, soft);

function sculpture(sx: number, y: number, z: number): number {
  const x = Math.abs(sx);
  let d = ellipsoid(x, y, z, [0, -0.24, -0.16], [0.63, 0.7, 0.67]);
  d = join(d, ellipsoid(x, y, z, [0, 0.24, -0.08], [0.56, 0.72, 0.56]), 0.3);
  d = join(d, ellipsoid(x, y, z, [0.31, 0.15, 0.24], [0.17, 0.12, 0.18]), 0.2);
  d = join(d, rod(x, y, z, [0.06, -0.2, 0.47], [0.4, -0.2, 0.3], 0.07, 0.05), 0.12);
  d = carve(d, ellipsoid(x, y, z, [0.24, -0.05, 0.58], [0.17, 0.085, 0.17]), 0.1);
  d = join(d, ellipsoid(x, y, z, [0.245, -0.03, 0.35], [0.14, 0.08, 0.115]), 0.03);
  d = carve(d, ellipsoid(x, y, z, [0.37, 0.44, 0.46], [0.1, 0.22, 0.1]), 0.2);
  d = join(d, rod(x, y, z, [0, -0.18, 0.47], [0, 0.17, 0.62], 0.05, 0.075), 0.09);
  d = join(d, ellipsoid(x, y, z, [0.08, 0.2, 0.52], [0.055, 0.05, 0.07]), 0.05);
  d = join(d, ellipsoid(x, y, z, [0, 0.42, 0.45], [0.17, 0.04, 0.08]), 0.05);
  d = join(d, ellipsoid(x, y, z, [0, 0.505, 0.44], [0.14, 0.05, 0.085]), 0.03);
  return join(d, ellipsoid(x, y, z, [0, 0.76, 0.33], [0.15, 0.12, 0.13]), 0.14);
}

const FAR = -0.35;
const NEAR = 0.85;

/** Light reaching a surface point, softened where another part of the mask stands in the way. */
function shadow(x: number, y: number, z: number, light: Vec): number {
  let open = 1;
  let t = 0.035;
  for (let i = 0; i < 22 && t < 1; i++) {
    const d = sculpture(x + light[0] * t, y + light[1] * t, z + light[2] * t);
    open = Math.min(open, (9 * d) / t);
    if (open <= 0) return 0;
    t += Math.max(0.025, d);
  }
  return clamp01(open);
}

const light = (x: number, y: number, z: number): Vec => {
  const length = Math.hypot(x, y, z);
  return [x / length, y / length, z / length];
};
const LEFT = light(-0.62, -0.36, 0.72);
const RIGHT = light(0.62, -0.36, 0.72);

/** Brightness at one point of the mask under the left and the right light; null beside it. */
export function maskTone(x: number, y: number): readonly [number, number] | null {
  let z = NEAR;
  let d = 1;
  for (let i = 0; i < 48; i++) {
    d = sculpture(x, y, z);
    if (d < 0.002) break;
    z -= d * 0.9;
    if (z < FAR) return null;
  }
  if (d > 0.02) return null;
  const e = 0.012;
  const nx = sculpture(x + e, y, z) - sculpture(x - e, y, z);
  const ny = sculpture(x, y + e, z) - sculpture(x, y - e, z);
  const nz = sculpture(x, y, z + e) - sculpture(x, y, z - e);
  const n = Math.hypot(nx, ny, nz) || 1;
  // Hollows gather less light than ridges.
  const hollow = clamp01(
    sculpture(x + (nx / n) * 0.1, y + (ny / n) * 0.1, z + (nz / n) * 0.1) / 0.1,
  );
  // The mask has no skull or neck: it sinks into the dark at the hairline, sides and chin.
  const sink =
    smoothstep(0.15, 0.75, nz / n) * smoothstep(-0.88, -0.38, y) * smoothstep(0.98, 0.72, y);
  const lit = (from: Vec) => {
    const facing = Math.max(0, (nx * from[0] + ny * from[1] + nz * from[2]) / n);
    const direct = facing ** 1.5 * (0.12 + 0.88 * shadow(x, y, z, from));
    return clamp01((0.1 + 1.0 * direct) * (0.25 + 0.75 * hollow) * sink);
  };
  return [lit(LEFT), lit(RIGHT)];
}
