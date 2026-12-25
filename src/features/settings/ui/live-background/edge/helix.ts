import { calmReadingColumn, type FullPanePattern, TAU } from "./types";

/**
 * One double helix crossing the pane on a rising diagonal. Two unbroken strands carry beads that
 * grow and brighten toward the viewer, so depth reads from tone alone, like a halftone print.
 */
const DEPTHS = 10;
const CURVE_STEPS = 110;
const MAX_BEADS = 132;
const TURN_SPEED = 0.26;

const point = { x: 0, y: 0 };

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
  const x0 = tile ? width * 0.2 : -width * 0.05;
  const y0 = tile ? height * 1.08 : height * 0.82;
  const x1 = tile ? width * 0.8 : width * 1.05;
  const y1 = tile ? -height * 0.08 : height * 0.18;
  const span = Math.hypot(x1 - x0, y1 - y0);
  const tx = (x1 - x0) / span;
  const ty = (y1 - y0) / span;

  const amp = tile ? width * 0.24 : Math.min(width * 0.24, height * 0.17);
  const turns = tile ? 1.35 : span / (amp * 4.6);
  const camber = tile ? 0 : height * 0.045;
  const phase = time * TURN_SPEED;
  const beads = tile ? 26 : Math.min(MAX_BEADS, Math.round(span / 11));
  const beadScale = tile ? 0.72 : Math.min(1.5, Math.max(0.8, amp / 130));

  /** Position on the ribbon at `u`; `lift` is -1..1 across it and `lean` tips it in depth. */
  const locate = (u: number, lift: number, lean: number) => {
    const across = lift * amp + Math.sin(u * TAU) * camber;
    const along = u * span + lean * amp * 0.2;
    point.x = x0 + tx * along - ty * across;
    point.y = y0 + ty * along + tx * across;
  };

  // Base pairs: thin rungs that fade as they turn edge-on, so none appears or vanishes abruptly.
  ctx.strokeStyle = content;
  ctx.lineWidth = tile ? 0.8 : 1;
  for (let i = 0; i <= beads; i += 4) {
    const u = i / beads;
    const angle = u * turns * TAU - phase;
    const lift = Math.cos(angle);
    const lean = Math.sin(angle);
    ctx.globalAlpha = 0.46 * lift * lift * strength;
    ctx.beginPath();
    locate(u, lift, lean);
    ctx.moveTo(point.x, point.y);
    locate(u, -lift, -lean);
    ctx.lineTo(point.x, point.y);
    ctx.stroke();
  }

  // Each strand is a single stroke from edge to edge and stays whole through every crossing.
  ctx.lineWidth = tile ? 0.9 : 1.1;
  for (let side = -1; side <= 1; side += 2) {
    ctx.strokeStyle = side > 0 ? content : accent;
    ctx.globalAlpha = (side > 0 ? 0.45 : 0.62) * strength;
    ctx.beginPath();
    for (let i = 0; i <= CURVE_STEPS; i++) {
      const u = i / CURVE_STEPS;
      const angle = u * turns * TAU - phase;
      locate(u, side * Math.cos(angle), side * Math.sin(angle));
      if (i === 0) ctx.moveTo(point.x, point.y);
      else ctx.lineTo(point.x, point.y);
    }
    ctx.stroke();
  }

  // Beads from the far side to the near one.
  for (let depth = 0; depth < DEPTHS; depth++) {
    const level = (depth + 0.5) / DEPTHS;
    ctx.globalAlpha = (0.16 + 0.74 * level * level) * strength;
    for (let side = -1; side <= 1; side += 2) {
      ctx.fillStyle = side > 0 ? content : accent;
      ctx.beginPath();
      for (let i = 0; i <= beads; i++) {
        const u = i / beads;
        const angle = u * turns * TAU - phase;
        const lean = side * Math.sin(angle);
        const near = 0.5 + 0.5 * lean;
        if (Math.min(DEPTHS - 1, Math.floor(near * DEPTHS)) !== depth) continue;
        locate(u, side * Math.cos(angle), lean);
        const radius = (1.2 + 3 * near * near) * beadScale;
        ctx.moveTo(point.x + radius, point.y);
        ctx.arc(point.x, point.y, radius, 0, TAU);
      }
      ctx.fill();
    }
  }

  if (!tile) calmReadingColumn(ctx, width, height, 0.16);
};
