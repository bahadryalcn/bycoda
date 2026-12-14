import { TAU, readingCalm, type FullPanePattern } from "./types";

const TWIST_RATE = 0.018;
const PHASE_SPEED = 0.65;
const MIN_TURNS = 1.6;
const MAX_TURNS = 4.8;
const CURVE_STEPS = 96;
const CALM_MIN = 0.2;
const RUNG_DOT_OFFSETS = [-0.58, -0.19, 0.19, 0.58] as const;

function calmBucket(calm: number): number {
  const t = (calm - CALM_MIN) / (1 - CALM_MIN);
  if (t <= 0) return 0;
  if (t >= 0.999) return 4;
  return Math.floor(t * 5);
}

export const helix: FullPanePattern = (
  ctx,
  width,
  height,
  time,
  content,
  accent,
  strength,
  tile,
) => {
  if (width <= 0 || height <= 0) return;

  // Tile: centered, slightly slanted vertical sculpture.
  // Full pane: one sweeping diagonal double-helix ribbon across the entire viewport.
  const x0 = tile ? width * 0.44 : -width * 0.04;
  const y0 = tile ? -height * 0.06 : height * 0.78;
  const x1 = tile ? width * 0.56 : width * 1.04;
  const y1 = tile ? height * 1.06 : height * 0.24;

  const vx = x1 - x0;
  const vy = y1 - y0;
  const spanLen = Math.hypot(vx, vy);
  if (spanLen <= 0.001) return;

  const tx = vx / spanLen;
  const ty = vy / spanLen;
  const nx = -ty;
  const ny = tx;

  const minDim = Math.min(width, height);
  const amp = tile ? minDim * 0.235 : Math.min(minDim * 0.14, 96);
  const tilt = amp * 0.16;
  const camberAmp = tile ? 0 : Math.min(minDim * 0.022, 22);

  const totalTurns = tile
    ? 1.75
    : Math.min(MAX_TURNS, Math.max(MIN_TURNS, (spanLen * TWIST_RATE) / TAU));
  const totalAngle = totalTurns * TAU;
  const phase = time * PHASE_SPEED;

  const rungCount = tile ? 14 : Math.min(36, Math.max(16, Math.round(spanLen / 42)));
  const backLineWidth = tile ? 0.75 : 0.85;
  const frontLineWidth = tile ? 0.92 : 1.02;
  const rungLineWidth = 0.65;
  const rungDotR = tile ? 0.75 : 0.8;
  const beadMinR = 1.1;
  const beadRangeR = tile ? 1.0 : 1.1;

  const drawStrands = (front: boolean) => {
    const baseAlpha = strength * (front ? 0.48 : 0.22);
    ctx.lineWidth = front ? frontLineWidth : backLineWidth;

    for (let side = -1; side <= 1; side += 2) {
      ctx.strokeStyle = side > 0 ? content : accent;
      let inRun = false;
      let activeBucket = -1;
      let prevX = 0;
      let prevY = 0;
      let prevAngle = 0;

      for (let i = 0; i <= CURVE_STEPS; i++) {
        const u = i / CURVE_STEPS;
        const camber = camberAmp !== 0 ? Math.sin(u * TAU) * camberAmp : 0;
        const cx = x0 + vx * u + nx * camber;
        const cy = y0 + vy * u + ny * camber;
        const angle = u * totalAngle - phase;
        const offN = side * amp * Math.cos(angle);
        const offT = side * tilt * Math.sin(angle);
        const px = cx + nx * offN + tx * offT;
        const py = cy + ny * offN + ty * offT;

        if (i > 0) {
          const midDepth = 0.5 + 0.5 * side * Math.sin((prevAngle + angle) * 0.5);
          const match = front ? midDepth >= 0.5 : midDepth < 0.5;
          if (match) {
            const calm = readingCalm(
              (prevX + px) * 0.5,
              (prevY + py) * 0.5,
              width,
              height,
              CALM_MIN,
            );
            const bucket = calmBucket(calm);
            if (!inRun || bucket !== activeBucket) {
              if (inRun) ctx.stroke();
              const bucketCalm = CALM_MIN + (bucket / 4) * (1 - CALM_MIN);
              ctx.globalAlpha = baseAlpha * bucketCalm;
              ctx.beginPath();
              ctx.moveTo(prevX, prevY);
              inRun = true;
              activeBucket = bucket;
            }
            ctx.lineTo(px, py);
          } else if (inRun) {
            ctx.stroke();
            inRun = false;
            activeBucket = -1;
          }
        }
        prevX = px;
        prevY = py;
        prevAngle = angle;
      }

      if (inRun) ctx.stroke();
    }
  };

  const drawNodes = (front: boolean) => {
    for (let side = -1; side <= 1; side += 2) {
      ctx.fillStyle = side > 0 ? content : accent;
      for (let b = 0; b < 3; b++) {
        let hasAny = false;
        for (let i = 0; i <= rungCount; i++) {
          const u = i / rungCount;
          const angle = u * totalAngle - phase;
          const sinA = Math.sin(angle);
          const depth = 0.5 + 0.5 * side * sinA;
          if (front ? depth < 0.5 : depth >= 0.5) continue;

          const camber = camberAmp !== 0 ? Math.sin(u * TAU) * camberAmp : 0;
          const cx = x0 + vx * u + nx * camber;
          const cy = y0 + vy * u + ny * camber;
          const offN = side * amp * Math.cos(angle);
          const offT = side * tilt * sinA;
          const px = cx + nx * offN + tx * offT;
          const py = cy + ny * offN + ty * offT;

          const calm = readingCalm(px, py, width, height, CALM_MIN);
          const weight = calm * (front ? 0.28 + 0.44 * depth : 0.14 + 0.24 * depth);
          const bucket = front
            ? weight < 0.22
              ? 0
              : weight < 0.48
                ? 1
                : 2
            : weight < 0.09
              ? 0
              : weight < 0.18
                ? 1
                : 2;
          if (bucket !== b) continue;

          if (!hasAny) {
            ctx.beginPath();
            hasAny = true;
          }
          const r = beadMinR + beadRangeR * depth;
          ctx.moveTo(px + r, py);
          ctx.arc(px, py, r, 0, TAU);
        }

        if (hasAny) {
          const bucketAlpha = front
            ? b === 0
              ? 0.13
              : b === 1
                ? 0.36
                : 0.64
            : b === 0
              ? 0.055
              : b === 1
                ? 0.14
                : 0.24;
          ctx.globalAlpha = strength * bucketAlpha;
          ctx.fill();
        }
      }
    }
  };

  // Painter's order: back strands & nodes -> dotted base-pair rungs -> front strands & nodes.
  drawStrands(false);
  drawNodes(false);

  // Whisper-thin base-pair rungs (hairline connector + 4 pinpoint dots), alpha-bucketed.
  ctx.strokeStyle = content;
  ctx.lineWidth = rungLineWidth;
  ctx.fillStyle = accent;
  for (let b = 0; b < 3; b++) {
    let hasLine = false;
    for (let i = 0; i <= rungCount; i++) {
      const u = i / rungCount;
      const angle = u * totalAngle - phase;
      const cosA = Math.cos(angle);
      const absCos = Math.abs(cosA);
      if (absCos < 0.18) continue;

      const camber = camberAmp !== 0 ? Math.sin(u * TAU) * camberAmp : 0;
      const cx = x0 + vx * u + nx * camber;
      const cy = y0 + vy * u + ny * camber;
      const calm = readingCalm(cx, cy, width, height, CALM_MIN);
      const vis = calm * absCos;
      const bucket = vis < 0.36 ? 0 : vis < 0.68 ? 1 : 2;
      if (bucket !== b) continue;

      const sinA = Math.sin(angle);
      const dx = nx * amp * cosA + tx * tilt * sinA;
      const dy = ny * amp * cosA + ty * tilt * sinA;

      if (!hasLine) {
        ctx.beginPath();
        hasLine = true;
      }
      ctx.moveTo(cx - dx * 0.82, cy - dy * 0.82);
      ctx.lineTo(cx + dx * 0.82, cy + dy * 0.82);
    }
    if (hasLine) {
      const visMid = b === 0 ? 0.24 : b === 1 ? 0.52 : 0.86;
      ctx.globalAlpha = strength * (0.05 + 0.14 * visMid);
      ctx.stroke();
    }

    let hasDots = false;
    for (let i = 0; i <= rungCount; i++) {
      const u = i / rungCount;
      const angle = u * totalAngle - phase;
      const cosA = Math.cos(angle);
      const absCos = Math.abs(cosA);
      if (absCos < 0.18) continue;

      const camber = camberAmp !== 0 ? Math.sin(u * TAU) * camberAmp : 0;
      const cx = x0 + vx * u + nx * camber;
      const cy = y0 + vy * u + ny * camber;
      const calm = readingCalm(cx, cy, width, height, CALM_MIN);
      const vis = calm * absCos;
      const bucket = vis < 0.36 ? 0 : vis < 0.68 ? 1 : 2;
      if (bucket !== b) continue;

      const sinA = Math.sin(angle);
      const dx = nx * amp * cosA + tx * tilt * sinA;
      const dy = ny * amp * cosA + ty * tilt * sinA;

      if (!hasDots) {
        ctx.beginPath();
        hasDots = true;
      }
      for (let k = 0; k < RUNG_DOT_OFFSETS.length; k++) {
        const f = RUNG_DOT_OFFSETS[k];
        const px = cx + dx * f;
        const py = cy + dy * f;
        ctx.moveTo(px + rungDotR, py);
        ctx.arc(px, py, rungDotR, 0, TAU);
      }
    }
    if (hasDots) {
      const visMid = b === 0 ? 0.24 : b === 1 ? 0.52 : 0.86;
      ctx.globalAlpha = strength * (0.12 + 0.28 * visMid);
      ctx.fill();
    }
  }

  drawStrands(true);
  drawNodes(true);
};
