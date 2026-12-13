import type { EdgePattern, Ink } from "./types";

export const flux: EdgePattern = (ctx, w, h, time, content, accent, strength, tile) => {
  if (w <= 0 || h <= 0) return;

  const step = Math.max(13, Math.sqrt((w * h) / 285));
  const cols = Math.max(1, Math.round(w / step));
  const rows = Math.max(1, Math.round(h / step));
  const startX = (w - (cols - 1) * step) * 0.5;
  const startY = (h - (rows - 1) * step) * 0.5;

  const unit = Math.min(1.5, step / 13);
  const strokeScale = 0.75 + 0.25 * unit;
  const eyeRadius = step * 2.15;

  const tall = tile ? 0 : Math.min(1, Math.max(0, (h - 360) / 160));
  const orbitX = tile ? 14 : Math.min(14, w * 0.09);
  const orbitY = tile ? 12 : Math.min(24, h * 0.08);

  const cx1 = w * (tile ? 0.48 : 0.34) + orbitX * Math.sin(time * 0.3);
  const cy1 = h * (0.5 - 0.21 * tall) - orbitY * Math.cos(time * 0.26);
  const cx2 = w * 0.38 - orbitX * Math.sin(time * 0.27 + 0.9);
  const cy2 = h * 0.71 + orbitY * Math.cos(time * 0.24 + 1.1);

  let lastInk: Ink | null = null;

  for (let col = 0; col < cols; col++) {
    const x = startX + col * step;
    const rx1 = x - cx1;
    const rx2 = x - cx2;
    for (let row = 0; row < rows; row++) {
      const y = startY + row * step;
      const ry1 = y - cy1;
      const r1 = Math.hypot(rx1, ry1);
      const a1 = Math.atan2(ry1, rx1) + 1.7 + 0.55 * Math.sin(r1 * 0.035 - time * 0.58);
      const wave1 = (0.5 + 0.5 * Math.cos(r1 * 0.06 - time * 0.94)) ** 3;

      let angle = a1;
      let wave = wave1;
      let eyeFade = Math.min(1, r1 / eyeRadius);

      if (tall > 0) {
        const ry2 = y - cy2;
        const r2 = Math.hypot(rx2, ry2);
        const a2 = Math.atan2(ry2, rx2) - 1.7 - 0.55 * Math.sin(r2 * 0.035 - time * 0.54 + 1.1);
        const wave2 = (0.5 + 0.5 * Math.cos(r2 * 0.06 - time * 0.88 + 1.2)) ** 3;
        const w1 = 1 / (r1 * r1 + 1400);
        const w2 = tall / (r2 * r2 + 1400);
        angle = Math.atan2(
          w1 * Math.sin(a1) + w2 * Math.sin(a2),
          w1 * Math.cos(a1) + w2 * Math.cos(a2),
        );
        wave = (w1 * wave1 + w2 * wave2) / (w1 + w2);
        eyeFade *= 1 - tall + tall * Math.min(1, r2 / eyeRadius);
      }

      const halfLen = (2.6 + wave * 2) * unit;
      const dx = halfLen * Math.cos(angle);
      const dy = halfLen * Math.sin(angle);
      const ink = wave > 0.78 ? accent : content;
      if (ink !== lastInk) {
        ctx.strokeStyle = ink;
        lastInk = ink;
      }
      ctx.globalAlpha = strength * (0.27 + 0.71 * wave) * eyeFade;
      ctx.lineWidth = (1.5 + wave * 0.76) * strokeScale;
      ctx.beginPath();
      ctx.moveTo(x - dx, y - dy);
      ctx.lineTo(x + dx, y + dy);
      ctx.stroke();
    }
  }
};
