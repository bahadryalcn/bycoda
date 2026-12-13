import { TAU, dot, type EdgePattern } from "./types";

const TWIST_RATE = 0.032;
const PHASE_SPEED = 0.64;

export const helix: EdgePattern = (ctx, w, h, time, content, accent, strength, tile) => {
  if (w <= 0 || h <= 0) return;

  const centerX = tile ? w * 0.5 : w * 0.44;
  const amp = tile ? w * 0.28 : Math.min(w * 0.36, 56);
  const tiltY = amp * 0.18;
  const drift = tile ? w * 0.08 : Math.min(w * 0.08, 14);
  const halfH = h * 0.5;
  const driftSlope = (drift * 2) / h;

  const yMin = -12;
  const spanY = h + 24;
  const phase = time * PHASE_SPEED;

  const curveSteps = Math.min(96, Math.max(64, Math.round(spanY / 6)));
  const curveStepY = spanY / curveSteps;
  const rungCount = Math.min(38, Math.max(18, Math.round(spanY / 16)));
  const rungStepY = spanY / rungCount;
  const beadSteps = rungCount * 2;
  const beadStepY = spanY / beadSteps;

  const backLineWidth = tile ? 1.45 : 1.2;
  const frontLineWidth = tile ? 2.05 : 1.7;
  const rungLineWidth = tile ? 1.1 : 0.9;
  const rungDotR = tile ? 1.2 : 1.05;
  const beadMinR = tile ? 1.35 : 1.15;
  const beadRangeR = tile ? 1.85 : 1.55;

  const drawStrands = (front: boolean) => {
    ctx.lineWidth = front ? frontLineWidth : backLineWidth;
    ctx.globalAlpha = strength * (front ? 0.46 : 0.22);
    for (let side = -1; side <= 1; side += 2) {
      ctx.strokeStyle = side > 0 ? content : accent;
      ctx.beginPath();
      let inRun = false;
      let prevX = 0;
      let prevY = 0;
      let prevAngle = 0;
      for (let i = 0; i <= curveSteps; i++) {
        const y = yMin + i * curveStepY;
        const angle = y * TWIST_RATE - phase;
        const x = centerX + driftSlope * (y - halfH);
        const px = x + side * amp * Math.cos(angle);
        const py = y + side * tiltY * Math.sin(angle);
        if (i > 0) {
          const midDepth = 0.5 + 0.5 * side * Math.sin((prevAngle + angle) * 0.5);
          const match = front ? midDepth >= 0.5 : midDepth < 0.5;
          if (match) {
            if (!inRun) {
              ctx.moveTo(prevX, prevY);
              inRun = true;
            }
            ctx.lineTo(px, py);
          } else {
            inRun = false;
          }
        }
        prevX = px;
        prevY = py;
        prevAngle = angle;
      }
      ctx.stroke();
    }
  };

  const drawBeads = (front: boolean) => {
    for (let i = 0; i <= beadSteps; i++) {
      const y = yMin + i * beadStepY;
      const angle = y * TWIST_RATE - phase;
      const x = centerX + driftSlope * (y - halfH);
      const dx = amp * Math.cos(angle);
      const dy = tiltY * Math.sin(angle);
      const sinA = Math.sin(angle);
      for (let side = -1; side <= 1; side += 2) {
        const depth = 0.5 + 0.5 * side * sinA;
        if (front ? depth < 0.5 : depth >= 0.5) continue;
        dot(
          ctx,
          x + side * dx,
          y + side * dy,
          beadMinR + beadRangeR * depth,
          side > 0 ? content : accent,
          strength * (0.26 + 0.72 * depth),
        );
      }
    }
  };

  // Painter's order: back strands & beads -> base-pair rungs -> front strands & beads.
  drawStrands(false);
  drawBeads(false);

  ctx.strokeStyle = accent;
  ctx.lineWidth = rungLineWidth;
  ctx.fillStyle = accent;
  for (let i = 0; i <= rungCount; i++) {
    const y = yMin + i * rungStepY;
    const angle = y * TWIST_RATE - phase;
    const cosA = Math.cos(angle);
    const absCos = Math.abs(cosA);
    if (absCos < 0.14) continue;
    const x = centerX + driftSlope * (y - halfH);
    const dx = amp * cosA;
    const dy = tiltY * Math.sin(angle);

    ctx.globalAlpha = strength * (0.1 + 0.22 * absCos);
    ctx.beginPath();
    ctx.moveTo(x - dx * 0.86, y - dy * 0.86);
    ctx.lineTo(x + dx * 0.86, y + dy * 0.86);
    ctx.stroke();

    const halfDots = absCos >= 0.35 ? 2 : 1;
    const denom = halfDots + 1;
    ctx.globalAlpha = strength * (0.18 + 0.36 * absCos);
    ctx.beginPath();
    for (let k = -halfDots; k <= halfDots; k++) {
      const px = x + (dx * k) / denom;
      const py = y + (dy * k) / denom;
      ctx.moveTo(px + rungDotR, py);
      ctx.arc(px, py, rungDotR, 0, TAU);
    }
    ctx.fill();
  }

  drawStrands(true);
  drawBeads(true);
};
