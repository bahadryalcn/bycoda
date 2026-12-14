import { TAU, readingCalm, type FullPanePattern } from "./types";

const MAX_ORBITS = 8;
const PLANETS_PER_ORBIT = 2;
/** x, y, radius, haloRadius, calm, accentCore (1 = accent, 0 = content). */
const PLANET_STRIDE = 6;
const planetScratch = new Float64Array(MAX_ORBITS * PLANETS_PER_ORBIT * PLANET_STRIDE);

function fillCircle(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  opacity: number,
) {
  if (opacity <= 0.003) return;
  ctx.globalAlpha = opacity > 1 ? 1 : opacity;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, TAU);
  ctx.fill();
}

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
  const cx = width * 0.5;
  const cy = height * 0.52;
  const tilt = tile ? -0.55 : -0.36;
  const cos = Math.cos(tilt);
  const sin = Math.sin(tilt);
  const ratio = tile ? 0.5 : 0.44;

  const minDim = Math.min(width, height);
  const diag = Math.hypot(width, height);
  const orbits = tile ? 7 : MAX_ORBITS;
  const innerRx = minDim * 0.14;
  const outerRx = tile ? diag * 0.48 : diag * 0.52;
  const curve = 1.16;

  // Razor-sharp concentric tilted ellipses: content tracks (0.85px), then every 3rd accent track (1.1px).
  for (let pass = 0; pass < 2; pass++) {
    const accentPass = pass === 1;
    ctx.strokeStyle = accentPass ? accent : content;
    ctx.lineWidth = accentPass ? 1.1 : 0.85;
    const baseAlpha = accentPass ? (tile ? 0.28 : 0.22) : tile ? 0.2 : 0.16;
    for (let i = 0; i < orbits; i++) {
      if ((i % 3 === 0) !== accentPass) continue;
      const frac = i / (orbits - 1);
      const rx = innerRx + (outerRx - innerRx) * frac ** curve;
      const ry = rx * ratio;
      const reachCalm = readingCalm(cx + rx * cos, cy + rx * sin, width, height, 0.22);
      const cadence = 0.86 + 0.14 * Math.cos(i * 1.9);
      const alpha = baseAlpha * cadence * reachCalm;
      if (alpha <= 0.003) continue;
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, tilt, 0, TAU);
      ctx.stroke();
    }
  }

  // Evaluate visible orbital bodies once into a static scratch buffer (zero per-frame heap allocations).
  let planetCount = 0;
  for (let i = 0; i < orbits; i++) {
    const frac = i / (orbits - 1);
    const rx = innerRx + (outerRx - innerRx) * frac ** curve;
    const ry = rx * ratio;
    const speed = 0.24 - frac * 0.14;
    for (let j = 0; j < PLANETS_PER_ORBIT; j++) {
      const offset = j === 1 ? Math.PI + 0.42 * Math.sin(i * 1.7) : 0;
      const angle = time * speed + i * 2.17 + offset;
      const dx = rx * Math.cos(angle);
      const dy = ry * Math.sin(angle);
      const px = cx + dx * cos - dy * sin;
      const py = cy + dx * sin + dy * cos;
      const radius = tile
        ? 1.35 + ((i * 5 + j * 11) % 4) * 0.32
        : 1.3 + ((i * 5 + j * 11) % 5) * 0.32;
      const haloRadius = 3.2 + radius * 1.45;
      const pad = haloRadius + 2;
      if (px < -pad || px > width + pad || py < -pad || py > height + pad) continue;
      const base = planetCount * PLANET_STRIDE;
      planetScratch[base] = px;
      planetScratch[base + 1] = py;
      planetScratch[base + 2] = radius;
      planetScratch[base + 3] = haloRadius;
      planetScratch[base + 4] = readingCalm(px, py, width, height, 0.22);
      planetScratch[base + 5] = (i + j) % 2 === 0 ? 1 : 0;
      planetCount++;
    }
  }

  const centerCalm = tile ? 1 : readingCalm(cx, cy, width, height, 0.22);
  const starLift = 0.72 + 0.28 * strength;
  const haloLift = 0.09 + 0.11 * strength;
  const coreLift = 0.5 + 0.44 * strength;

  // Accent pass: subtle center star halo, whisper-soft planet halos (4-7px), and accent planet pinpoints.
  ctx.fillStyle = accent;
  fillCircle(ctx, cx, cy, tile ? 7 : 6.5, (tile ? 0.2 : 0.14) * centerCalm * starLift);
  for (let p = 0; p < planetCount; p++) {
    const base = p * PLANET_STRIDE;
    const px = planetScratch[base]!;
    const py = planetScratch[base + 1]!;
    const radius = planetScratch[base + 2]!;
    const haloRadius = planetScratch[base + 3]!;
    const calm = planetScratch[base + 4]!;
    fillCircle(ctx, px, py, haloRadius, calm * haloLift);
    if (planetScratch[base + 5] === 1) {
      fillCircle(ctx, px, py, radius, calm * coreLift);
    }
  }

  // Content pass: center star pinpoint core and content planet pinpoints.
  ctx.fillStyle = content;
  fillCircle(ctx, cx, cy, tile ? 2.2 : 1.9, (tile ? 0.84 : 0.5) * centerCalm * starLift);
  for (let p = 0; p < planetCount; p++) {
    const base = p * PLANET_STRIDE;
    if (planetScratch[base + 5] === 1) continue;
    fillCircle(
      ctx,
      planetScratch[base]!,
      planetScratch[base + 1]!,
      planetScratch[base + 2]!,
      planetScratch[base + 4]! * coreLift,
    );
  }
};
