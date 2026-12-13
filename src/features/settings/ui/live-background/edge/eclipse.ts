import { TAU, dot, type EdgePattern } from "./types";

const RAY_OFFSETS = [-0.18, 0, 0.18] as const;

export const eclipse: EdgePattern = (ctx, w, h, time, content, accent, strength, tile) => {
  const x = tile ? w * 0.5 : w * 0.38;
  const y = h * 0.5;
  const radius = tile ? 64 : Math.min(w * 0.34, h * 0.25);
  const angle = -1.15 + 0.68 * Math.sin(time * 0.43);

  if (!tile) {
    const maxReach = Math.max(radius * 2.05, h * 0.47);
    const startR = radius * 1.48;

    // Subtle concentric atmospheric corona shells + upper/lower coronal arcs along the margin.
    for (let i = 0; i < 5; i++) {
      const t = (i + 1) / 5;
      const r = startR + (maxReach - startR) * t ** 1.3;
      const pulse = 0.86 + 0.14 * Math.sin(time * 0.37 + i * 1.1);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.8 - t * 0.7;
      ctx.globalAlpha = strength * (0.17 * (1 - t * 0.55)) * pulse;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.stroke();

      const drift = 0.14 * Math.sin(time * 0.31 + i * 1.35);
      const span = 0.36 - t * 0.1;
      ctx.strokeStyle = i % 2 === 0 ? content : accent;
      ctx.lineWidth = 1.25;
      ctx.globalAlpha = strength * (0.2 * (1 - t * 0.45));
      for (let dir = -1; dir <= 1; dir += 2) {
        const mid = dir * Math.PI * 0.5 + drift * dir;
        ctx.beginPath();
        ctx.arc(x, y, r, mid - span, mid + span);
        ctx.stroke();
      }
    }

    // Tapered coronal light streamers reaching gently above and below along the margin.
    const r0 = radius + 4;
    for (let dir = -1; dir <= 1; dir += 2) {
      for (let j = 0; j < RAY_OFFSETS.length; j++) {
        const isCenter = j === 1;
        const sway = 0.045 * Math.sin(time * 0.39 + j * 1.7 + dir);
        const rayAngle = dir * Math.PI * 0.5 + RAY_OFFSETS[j] + sway;
        const cos = Math.cos(rayAngle);
        const sin = Math.sin(rayAngle);
        const reach = (maxReach - radius) * (isCenter ? 0.94 : 0.72);
        const x0 = x + r0 * cos;
        const y0 = y + r0 * sin;

        ctx.strokeStyle = accent;
        ctx.lineWidth = isCenter ? 3.2 : 2.4;
        ctx.globalAlpha = strength * (isCenter ? 0.11 : 0.08);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x + (radius + reach) * cos, y + (radius + reach) * sin);
        ctx.stroke();

        ctx.lineWidth = isCenter ? 2.0 : 1.6;
        ctx.globalAlpha = strength * (isCenter ? 0.15 : 0.11);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x + (r0 + reach * 0.55) * cos, y + (r0 + reach * 0.55) * sin);
        ctx.stroke();

        ctx.strokeStyle = content;
        ctx.lineWidth = isCenter ? 1.0 : 0.8;
        ctx.globalAlpha = strength * (isCenter ? 0.2 : 0.14);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x + (r0 + reach * 0.42) * cos, y + (r0 + reach * 0.42) * sin);
        ctx.stroke();
      }
    }
  }

  // Sharp eclipse ring and layered accent corona.
  for (let i = 0; i < 15; i++) {
    const r = radius + i * 2.5;
    ctx.strokeStyle = i === 0 ? content : accent;
    ctx.lineWidth = i === 0 ? 2.1 : 3.2;
    ctx.globalAlpha = strength * (i === 0 ? 0.8 : 0.38 * (1 - i / 15) ** 2.6);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.stroke();
  }

  // Diamond-ring flare arc hugging the rim around the prominence.
  for (let i = 0; i < 10; i++) {
    const arc = 1.35 * (1 - i / 10) ** 2;
    ctx.beginPath();
    ctx.arc(x, y, radius, angle - arc, angle + arc);
    ctx.lineWidth = 1.5 + i * 0.56;
    ctx.globalAlpha = 0.24 * strength;
    ctx.strokeStyle = content;
    ctx.stroke();
  }

  // Drifting solar prominence, layered halo, and delicate diamond-ring glint.
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  const px = x + radius * cosA;
  const py = y + radius * sinA;
  for (let i = 16; i > 0; i--) {
    const outer = i > 10;
    const size = i * (outer ? 1.45 : 1.35);
    ctx.fillStyle = outer ? accent : content;
    ctx.globalAlpha = (strength * (outer ? 0.42 : 0.68)) / (i + 1);
    ctx.beginPath();
    ctx.arc(px, py, size, 0, TAU);
    ctx.fill();
  }

  const tangentHalf = tile ? 18 : 16;
  const tx = -sinA * tangentHalf;
  const ty = cosA * tangentHalf;
  ctx.strokeStyle = content;
  ctx.lineWidth = 1.15;
  ctx.globalAlpha = strength * 0.42;
  ctx.beginPath();
  ctx.moveTo(px - tx, py - ty);
  ctx.lineTo(px + tx, py + ty);
  ctx.stroke();

  const radialOut = tile ? 15 : 14;
  const radialIn = tile ? 9 : 8;
  ctx.lineWidth = 0.95;
  ctx.globalAlpha = strength * 0.3;
  ctx.beginPath();
  ctx.moveTo(px - cosA * radialIn, py - sinA * radialIn);
  ctx.lineTo(px + cosA * radialOut, py + sinA * radialOut);
  ctx.stroke();

  dot(ctx, px, py, 2, content, strength);
};
