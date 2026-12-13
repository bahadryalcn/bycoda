import { dot, type EdgePattern } from "./types";

export const spectrum: EdgePattern = (ctx, w, h, time, content, accent, strength, tile) => {
  const count = tile ? 26 : 22;
  const pad = tile ? 10 : 6;
  const span = Math.max(1, w - pad * 2);
  const step = span / (count - 1);
  const barWidth = Math.min(4.6, Math.max(2.2, step * 0.52));
  const dotRadius = barWidth * 0.48;
  const midY = h * 0.5;
  const maxAmp = h * 0.36;
  const minAmp = Math.min(maxAmp, Math.max(5, h * 0.025));
  const dotGap = Math.min(18, Math.max(9, h * 0.036));

  ctx.strokeStyle = content;
  ctx.lineWidth = 1;
  ctx.globalAlpha = 0.2 * strength;
  ctx.beginPath();
  ctx.moveTo(pad, midY);
  ctx.lineTo(w - pad, midY);
  ctx.stroke();

  ctx.lineWidth = barWidth;
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const x = pad + t * span;
    const wave = 0.5 + 0.5 * Math.cos(i * 0.48 - time * 1.36);
    const peak = 0.5 + 0.5 * Math.sin(i * 2.6 + time * 2.2);
    const envelope = tile ? 0.55 + 0.45 * Math.sin(t * Math.PI) : 1 - t * 0.58;
    const amplitude = minAmp + (maxAmp - minAmp) * (wave * 0.62 + peak * 0.38) * envelope;

    ctx.strokeStyle = i % 4 === 0 ? accent : content;
    ctx.globalAlpha = (0.36 + 0.48 * wave) * strength;
    ctx.beginPath();
    ctx.moveTo(x, midY - amplitude);
    ctx.lineTo(x, midY + amplitude);
    ctx.stroke();

    dot(ctx, x, midY - amplitude - dotGap, dotRadius, accent, strength * 0.86);
    dot(ctx, x, midY + amplitude + dotGap, dotRadius, accent, strength * 0.62);
  }
};
