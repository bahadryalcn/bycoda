import { TAU, dot, type FullPanePattern } from "./types";

const ORBIT_COUNT = 3;
const CORONA_RINGS = 12;
const FLARE_STEPS = 4;

/**
 * One serene, architectural 1:1 circular solar eclipse rendered directly in CSS pixels:
 * whisper-fine concentric accent corona rings, a razor-sharp content solar rim, wide
 * atmospheric orbital hairlines on full panes, and a calm drifting diamond-ring flare
 * with a pinpoint lens glint.
 */
export const eclipse: FullPanePattern = (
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
  const cy = height * 0.5;
  const radius = tile ? Math.min(width, height) * 0.28 : Math.min(width * 0.34, height * 0.38);
  const angle = -0.85 + 0.62 * Math.sin(time * 0.42);

  // Ultra-delicate wide atmospheric orbital hairlines framing the flanks on full panes.
  ctx.strokeStyle = accent;
  if (!tile) {
    const innerOrbit = radius * 1.34;
    const outerOrbit = Math.max(
      innerOrbit + radius * 0.6,
      Math.min(Math.hypot(cx, cy) * 0.9, radius * 2.65),
    );
    ctx.lineWidth = 0.65;
    for (let i = 0; i < ORBIT_COUNT; i++) {
      const t = i / (ORBIT_COUNT - 1);
      const r = innerOrbit + (outerOrbit - innerOrbit) * t;
      const breath = 0.94 + 0.06 * Math.sin(time * 0.31 + i * 1.5);
      ctx.globalAlpha = strength * (0.1 - i * 0.02) * breath;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, TAU);
      ctx.stroke();
    }
  }

  // Whisper-soft concentric accent corona rings decaying smoothly outward from the rim.
  const coronaSpread = tile ? 14 : Math.min(34, Math.max(14, radius * 0.14));
  const coronaOffset = tile ? 0.9 : 1.4;
  const coronaPeak = tile ? 0.34 : 0.22;
  ctx.lineWidth = tile ? 1.15 : 1.4;
  for (let i = 0; i < CORONA_RINGS; i++) {
    const t = (i + 1) / CORONA_RINGS;
    const r = radius + coronaOffset + coronaSpread * t ** 1.22;
    const decay = (1 - (i + 0.4) / CORONA_RINGS) ** 2.3;
    const pulse = 0.92 + 0.08 * Math.sin(time * 0.46 - i * 0.4);
    ctx.globalAlpha = strength * coronaPeak * decay * pulse;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, TAU);
    ctx.stroke();
  }

  // Razor-sharp 1:1 circular solar rim.
  ctx.strokeStyle = content;
  ctx.lineWidth = 1.1;
  ctx.globalAlpha = strength * (tile ? 0.78 : 0.42);
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, TAU);
  ctx.stroke();

  // Calm drifting diamond-ring flare arc tapering smoothly along the solar limb.
  const maxSpan = tile ? 0.92 : 0.78;
  ctx.globalAlpha = strength * (tile ? 0.25 : 0.17);
  for (let i = 0; i < FLARE_STEPS; i++) {
    const u = i / (FLARE_STEPS - 1);
    const span = maxSpan * (1 - u * 0.85) ** 1.4;
    ctx.lineWidth = 1.1 + u * 0.75;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, angle - span, angle + span);
    ctx.stroke();
  }

  // Delicate tangent and radial lens glint around the prominence point.
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  const px = cx + radius * cosA;
  const py = cy + radius * sinA;

  const tangentHalf = tile ? 14 : Math.min(24, Math.max(14, radius * 0.095));
  const tx = -sinA * tangentHalf;
  const ty = cosA * tangentHalf;
  ctx.lineWidth = tile ? 0.95 : 0.9;
  ctx.globalAlpha = strength * (tile ? 0.52 : 0.38);
  ctx.beginPath();
  ctx.moveTo(px - tx, py - ty);
  ctx.lineTo(px + tx, py + ty);
  ctx.stroke();

  const radialOut = tangentHalf * 0.58;
  const radialIn = tangentHalf * 0.34;
  ctx.lineWidth = tile ? 0.75 : 0.7;
  ctx.globalAlpha = strength * (tile ? 0.32 : 0.24);
  ctx.beginPath();
  ctx.moveTo(px - cosA * radialIn, py - sinA * radialIn);
  ctx.lineTo(px + cosA * radialOut, py + sinA * radialOut);
  ctx.stroke();

  // Feathered accent pinpoint bloom and crisp prominence core.
  ctx.fillStyle = accent;
  ctx.globalAlpha = strength * (tile ? 0.11 : 0.08);
  ctx.beginPath();
  ctx.arc(px, py, tile ? 6.2 : 8, 0, TAU);
  ctx.fill();

  ctx.globalAlpha = strength * (tile ? 0.24 : 0.16);
  ctx.beginPath();
  ctx.arc(px, py, tile ? 3.2 : 4.2, 0, TAU);
  ctx.fill();

  dot(ctx, px, py, tile ? 1.5 : 2, content, strength * (tile ? 0.96 : 0.9));
};
