import { calmReadingColumn, type FullPanePattern, TAU } from "./types";

/**
 * One planetary system seen at a slant. Its sun sits on the right flank, clear of the text, and
 * the outer orbits sweep across to the left one. Rings are thicker where they come toward the
 * viewer and thin out behind, and each body draws a tapering wake along its ring.
 */
const TILT = -0.42;
const FLATTEN = 0.42;
/** Ring radius (in system units), start angle, angular speed, body radius, wake length, accent. */
const RINGS = [
  [0.1, 0.6, 0.2, 2.2, 1.5, 0],
  [0.17, 3.9, 0.15, 3.2, 1.3, 1],
  [0.26, 1.7, 0.115, 2.6, 1.15, 0],
  [0.38, 5.4, 0.088, 4.6, 0.95, 1],
  [0.54, 2.55, 0.066, 3.4, 0.8, 0],
  [0.74, 3.72, 0.05, 5.4, 0.62, 0],
  [0.97, 2.95, 0.04, 4, 0.5, 1],
] as const;
const TILE_RINGS = [
  [0.2, 0.6, 0.3, 1.9, 1.6, 1],
  [0.36, 3.6, 0.22, 2.6, 1.4, 0],
  [0.56, 5.6, 0.16, 3.2, 1.1, 1],
] as const;
const WAKE_STEPS = 18;

export const orbit: FullPanePattern = (
  ctx,
  width,
  height,
  time,
  content,
  accent,
  strength,
  tile,
) => {
  const unit = tile ? width : Math.max(560, Math.hypot(width, height) * 0.92);
  const cx = width * (tile ? 0.5 : 0.84);
  const cy = height * (tile ? 0.5 : 0.4);
  const cos = Math.cos(TILT);
  const sin = Math.sin(TILT);
  const rings = tile ? TILE_RINGS : RINGS;
  const bodyScale = tile ? 1 : Math.min(2, Math.max(1.2, unit / 1000));

  for (const [reach, start, speed, body, wake, tinted] of rings) {
    const rx = reach * unit;
    const ry = rx * FLATTEN;
    const ink = tinted ? accent : content;

    // Two nearly equal ellipses, one nudged back: the sliver between them is a ring that tapers.
    const thin = tile ? 0.5 : 0.45;
    const swell = tile ? 0.35 : 0.55;
    ctx.fillStyle = ink;
    ctx.globalAlpha = (tinted ? 0.75 : 0.6) * strength;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx + thin, ry + thin + swell, TILT, 0, TAU);
    ctx.ellipse(
      cx + sin * swell,
      cy - cos * swell,
      rx - thin,
      Math.max(0, ry - thin),
      TILT,
      0,
      TAU,
      true,
    );
    ctx.fill();

    const angle = start + time * speed * 1.5;
    // Bodies grow slightly on the near side of their ring.
    const near = 0.82 + 0.26 * Math.sin(angle);
    const radius = body * near * bodyScale;

    // The wake is a filled sliver narrowing to nothing; a short one over a long one adds glow.
    for (let layer = 0; layer < 2; layer++) {
      const span = wake * (layer ? 0.45 : 1);
      const girth = radius * (layer ? 0.55 : 0.8);
      ctx.globalAlpha = (layer ? 0.42 : 0.3) * strength;
      ctx.beginPath();
      for (let edge = 1; edge >= -1; edge -= 2) {
        for (let k = 0; k <= WAKE_STEPS; k++) {
          const along = (edge > 0 ? k : WAKE_STEPS - k) / WAKE_STEPS;
          const a = angle - span * (1 - along);
          const half = edge * girth * along * along;
          const ex = (rx + half) * Math.cos(a);
          const ey = (ry + half) * Math.sin(a);
          const x = cx + ex * cos - ey * sin;
          const y = cy + ex * sin + ey * cos;
          if (edge > 0 && k === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
      }
      ctx.fill();
    }

    const bx = rx * Math.cos(angle);
    const by = ry * Math.sin(angle);
    ctx.globalAlpha = 0.9 * strength;
    ctx.beginPath();
    ctx.arc(cx + bx * cos - by * sin, cy + bx * sin + by * cos, radius, 0, TAU);
    ctx.fill();
  }

  // The sun: a small solid disc in a corona of many faint layers, so no single edge shows.
  const sun = (tile ? 5 : 11) * bodyScale;
  ctx.fillStyle = accent;
  for (let layer = 0; layer <= 8; layer++) {
    const size = 1 + 0.22 * (8 - layer);
    ctx.globalAlpha = (layer === 8 ? 0.85 : 0.03) * strength;
    ctx.beginPath();
    ctx.arc(cx, cy, sun * size, 0, TAU);
    ctx.fill();
  }

  if (!tile) calmReadingColumn(ctx, width, height, 0.16);
};
