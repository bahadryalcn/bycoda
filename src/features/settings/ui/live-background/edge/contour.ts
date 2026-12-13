import type { EdgePattern } from "./types";

const RINGS = 28;
const EDGE_PAD = 0.14;

export const contour: EdgePattern = (ctx, w, h, time, content, accent, strength, tile) => {
  const cy = tile ? h : h * 0.58;
  const startAngle = -Math.PI / 2 - EDGE_PAD;
  const endAngle = tile ? EDGE_PAD : Math.PI / 2 + EDGE_PAD;
  const angleSpan = endAngle - startAngle;
  const steps = tile ? 44 : 56;
  const maxRadius = Math.hypot(w, Math.max(cy, h - cy)) * (tile ? 1.1 : 1.12);

  for (let i = 1; i <= RINGS; i++) {
    const u = i / RINGS;
    const radius = u * maxRadius;
    const waveA = 0.36 * time + 2.0 * u;
    const waveB = -0.28 * time - 2.2 * u;

    ctx.beginPath();
    for (let step = 0; step <= steps; step++) {
      const angle = startAngle + (step / steps) * angleSpan;
      const r =
        radius *
        (1 +
          0.112 * Math.sin(3 * angle + waveA) +
          0.064 * Math.cos(5 * angle + waveB) +
          0.028 * Math.sin(7 * angle + 0.7));
      const x = r * Math.cos(angle);
      const y = cy + r * Math.sin(angle);
      if (step === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }

    const crest = (0.5 + 0.5 * Math.sin(i * 0.42 - 0.78 * time)) ** 5;
    ctx.globalAlpha = strength * (0.36 + 0.56 * crest) * (1 - 0.45 * u);
    ctx.lineWidth = i % 5 ? 1.2 : 2;
    ctx.strokeStyle = i % 5 ? content : accent;
    ctx.stroke();
  }
};
