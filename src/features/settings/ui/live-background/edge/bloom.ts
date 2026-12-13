import { TAU, dot, type EdgePattern, type Ink } from "./types";

function drawFlower(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  maxRadius: number,
  time: number,
  content: Ink,
  accent: Ink,
  strength: number,
  petals: number,
  lineWidth: number,
  phaseOffset: number,
  spinDirection: number,
) {
  for (let ring = 0; ring < 3; ring++) {
    const openness = 0.5 + 0.5 * Math.sin((time + phaseOffset) * 0.68 - ring * 0.85);
    const radius = maxRadius * (1 - ring * 0.235) * (0.82 + 0.18 * openness);
    const width = 0.24 + openness * 0.15;
    const baseAngle =
      ring * 0.26 + (time + phaseOffset) * (ring % 2 ? -0.06 : 0.06) * spinDirection;
    ctx.strokeStyle = ring === 1 ? accent : content;
    ctx.globalAlpha = strength * (0.32 + ring * 0.16);
    ctx.lineWidth = lineWidth;
    for (let i = 0; i < petals; i++) {
      const angle = (i * TAU) / petals + baseAngle;
      const dx = Math.cos(angle) * radius;
      const dy = Math.sin(angle) * radius;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.bezierCurveTo(
        x + dx * 0.2 - dy * width,
        y + (dy * 0.2 + dx * width),
        x + dx * 0.78 - dy * width,
        y + (dy * 0.78 + dx * width),
        x + dx,
        y + dy,
      );
      ctx.bezierCurveTo(
        x + dx * 0.78 + dy * width,
        y + (dy * 0.78 - dx * width),
        x + dx * 0.2 + dy * width,
        y + (dy * 0.2 - dx * width),
        x,
        y,
      );
      ctx.stroke();
    }
  }
  const stamenRadius = Math.max(3.6, maxRadius * 0.06);
  dot(ctx, x, y, stamenRadius * 2.1, accent, strength * 0.2);
  dot(ctx, x, y, stamenRadius, accent, strength);
}

export const bloom: EdgePattern = (ctx, w, h, time, content, accent, strength, tile) => {
  if (tile) {
    drawFlower(
      ctx,
      w * 0.5,
      h * 0.5,
      Math.min(w, h) * 0.43,
      time,
      content,
      accent,
      strength,
      12,
      1.55,
      0,
      1,
    );
    return;
  }

  // Smoothly transition from a single margin-centered bloom on wide desktop panes to a
  // vertically balanced pair on taller/narrower panes so both margins stay alive top-to-bottom.
  const pair = h <= 310 ? 0 : Math.min(1, (h - 310) / 50);
  const blend = pair * pair * (3 - 2 * pair);

  const primaryX = w * (0.36 - 0.02 * blend);
  const primaryY = h * (0.5 - 0.19 * blend);
  const singleRadius = Math.min(w * 0.62, h * 0.43);
  const pairedPrimaryRadius = Math.min(w * 0.6, h * 0.25);
  const primaryRadius = singleRadius + (pairedPrimaryRadius - singleRadius) * blend;

  drawFlower(
    ctx,
    primaryX,
    primaryY,
    primaryRadius,
    time,
    content,
    accent,
    strength,
    12,
    1.3,
    0,
    1,
  );

  if (blend > 0.01) {
    const sisterRadius = Math.min(w * 0.48, h * 0.2) * (0.72 + 0.28 * blend);
    drawFlower(
      ctx,
      w * 0.44,
      h * 0.71,
      sisterRadius,
      time,
      content,
      accent,
      strength * blend,
      10,
      1.15,
      1.85,
      -1,
    );
  }
};
