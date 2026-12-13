import type { EdgePattern } from "./types";

const LAYERS = 8;
const SEGMENTS = 4;

export const tide: EdgePattern = (ctx, w, h, time, content, accent, strength, tile) => {
  const x0 = -4;
  const x1 = w + 4;
  const span = x1 - x0;
  const bottomY = h + 2;

  const startY = tile ? h * 0.27 : h * 0.21;
  const endY = tile ? h * 0.87 : h * 0.9;
  const band = endY - startY;

  // Keep wave slope graceful across both tall narrow margins and wide/square frames.
  const baseAmp = Math.min(span * 0.088, Math.max(span * 0.064, band * 0.082));
  const du = 1 / SEGMENTS;
  const handleX = (span * du) / 3;
  const handleScale = du / 3;

  for (let i = 0; i < LAYERS; i++) {
    const t = i / (LAYERS - 1);
    const depth = t * 0.72 + t * t * 0.28;
    const baseY = startY + band * depth;
    const amp = baseAmp * (0.68 + 0.42 * depth);

    const k1 = 4.3 + (i % 3) * 0.32;
    const k2 = k1 * 1.82;
    const phase1 = 1.35 * i - time * (0.28 + 0.055 * i);
    const phase2 = 2.1 * i + time * (0.19 + 0.035 * i);

    let prevX = x0;
    let prevY = baseY + amp * (Math.sin(phase1) + 0.24 * Math.sin(phase2));
    let prevDy = amp * (k1 * Math.cos(phase1) + 0.24 * k2 * Math.cos(phase2));

    ctx.beginPath();
    ctx.moveTo(prevX, prevY);
    for (let s = 1; s <= SEGMENTS; s++) {
      const u = s * du;
      const a1 = u * k1 + phase1;
      const a2 = u * k2 + phase2;
      const nextX = x0 + u * span;
      const nextY = baseY + amp * (Math.sin(a1) + 0.24 * Math.sin(a2));
      const nextDy = amp * (k1 * Math.cos(a1) + 0.24 * k2 * Math.cos(a2));
      ctx.bezierCurveTo(
        prevX + handleX,
        prevY + prevDy * handleScale,
        nextX - handleX,
        nextY - nextDy * handleScale,
        nextX,
        nextY,
      );
      prevX = nextX;
      prevY = nextY;
      prevDy = nextDy;
    }

    const ink = i % 2 ? accent : content;
    ctx.strokeStyle = ink;
    if (tile) {
      ctx.lineWidth = 4.4 + 0.9 * depth;
      ctx.globalAlpha = strength * (0.08 + 0.07 * depth);
      ctx.stroke();
    }

    ctx.lineWidth = (tile ? 1.55 : 1.35) + 0.55 * depth;
    ctx.globalAlpha = strength * (0.32 + 0.44 * depth);
    ctx.stroke();

    // Keep translucent water fills constant in opacity (and concentrated in the lower swell)
    // so replies animate the wave crests without flashing the entire lower pane.
    if (tile || i >= 4) {
      ctx.lineTo(x1, bottomY);
      ctx.lineTo(x0, bottomY);
      ctx.closePath();
      ctx.fillStyle = ink;
      ctx.globalAlpha = tile ? 0.048 + 0.018 * depth : 0.045;
      ctx.fill();
    }
  }
};
