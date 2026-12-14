import { readingCalm, type FullPanePattern } from "./types";

const MINOR_WIDTH = 0.85;
const MAJOR_WIDTH = 1.25;

const TILE_RINGS = 18;
const TILE_STEPS = 40;
const TILE_EDGE_PAD = 0.14;

const PRIMARY_RINGS = 16;
const PRIMARY_STEPS = 40;
const SECONDARY_RINGS = 12;
const SECONDARY_STEPS = 36;
const FULL_ANGLE_PAD = 0.04 * Math.PI;

/**
 * Draws one isotropic 1:1 elevation ridge using non-crossing polar harmonic isolines.
 * Every 5th contour is emphasized as a major index line in `accent`; all other contours
 * are razor-sharp hairlines in `content`.
 */
function drawRidge(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cx: number,
  cy: number,
  maxRadius: number,
  rings: number,
  steps: number,
  startAngle: number,
  endAngle: number,
  time: number,
  content: string,
  accent: string,
  strength: number,
  tile: boolean,
  h1Freq: number,
  h1Amp: number,
  h1Speed: number,
  h1Twist: number,
  h1Phase: number,
  h2Freq: number,
  h2Amp: number,
  h2Speed: number,
  h2Twist: number,
  h2Phase: number,
  h3Freq: number,
  h3Amp: number,
  h3Phase: number,
  crestOffset: number,
) {
  const angleSpan = endAngle - startAngle;
  const dirAngle = Math.atan2(height * 0.5 - cy, width * 0.5 - cx);
  const dirCos = Math.cos(dirAngle);
  const dirSin = Math.sin(dirAngle);
  let lastMajor = -1;

  for (let i = 1; i <= rings; i++) {
    const u = i / rings;
    const radius = u * maxRadius;
    const waveA = h1Speed * time + h1Twist * u + h1Phase;
    const waveB = h2Speed * time - h2Twist * u + h2Phase;

    ctx.beginPath();
    for (let step = 0; step <= steps; step++) {
      const angle = startAngle + (step / steps) * angleSpan;
      const r =
        radius *
        (1 +
          h1Amp * Math.sin(h1Freq * angle + waveA) +
          h2Amp * Math.cos(h2Freq * angle + waveB) +
          h3Amp * Math.sin(h3Freq * angle + h3Phase));
      const x = cx + r * Math.cos(angle);
      const y = cy + r * Math.sin(angle);
      if (step === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }

    const major = i % 5 === 0 ? 1 : 0;
    if (major !== lastMajor) {
      lastMajor = major;
      ctx.lineWidth = major ? MAJOR_WIDTH : MINOR_WIDTH;
      ctx.strokeStyle = major ? accent : content;
    }

    const crest = (0.5 + 0.5 * Math.sin(i * 0.44 - 0.72 * time + crestOffset)) ** 4;
    let alpha: number;
    if (tile) {
      const base = major ? 0.52 + 0.28 * crest : 0.3 + 0.22 * crest;
      const fade = major ? 1 - 0.24 * u : 1 - 0.32 * u;
      alpha = strength * base * fade;
    } else {
      const calm = readingCalm(cx + radius * dirCos, cy + radius * dirSin, width, height, 0.24);
      const radialFade = (1 - 0.72 * u * u) * (1 - 0.25 * u);
      const base = major ? 0.46 + 0.28 * crest : 0.26 + 0.18 * crest;
      alpha = strength * base * radialFade * calm;
    }

    ctx.globalAlpha = alpha > 1 ? 1 : alpha < 0 ? 0 : alpha;
    ctx.stroke();
  }
}

export const contour: FullPanePattern = (
  ctx,
  width,
  height,
  time,
  content,
  accent,
  strength,
  tile,
) => {
  if (tile) {
    drawRidge(
      ctx,
      width,
      height,
      0,
      height,
      Math.hypot(width, height) * 1.06,
      TILE_RINGS,
      TILE_STEPS,
      -Math.PI / 2 - TILE_EDGE_PAD,
      TILE_EDGE_PAD,
      time,
      content,
      accent,
      strength,
      true,
      3,
      0.092,
      0.3,
      1.85,
      0,
      5,
      0.052,
      -0.22,
      2.05,
      0,
      7,
      0.022,
      0.7,
      0,
    );
    return;
  }

  const cx1 = -width * 0.04;
  const cy1 = height * 0.88;
  const cx2 = width * 1.04;
  const cy2 = height * 0.16;
  const summitSpan = Math.hypot(cx2 - cx1, cy2 - cy1);

  // Broad primary ridge anchored low-left, sweeping gently across the lower-left flank.
  drawRidge(
    ctx,
    width,
    height,
    cx1,
    cy1,
    summitSpan * 0.58,
    PRIMARY_RINGS,
    PRIMARY_STEPS,
    -Math.PI / 2 - FULL_ANGLE_PAD,
    Math.PI / 2 + FULL_ANGLE_PAD,
    time,
    content,
    accent,
    strength,
    false,
    3,
    0.088,
    0.28,
    1.75,
    0.35,
    5,
    0.048,
    -0.21,
    1.9,
    1.1,
    7,
    0.02,
    0.65,
    0,
  );

  // Smaller, steeper asymmetric secondary ridge anchored high-right with distinct harmonics.
  drawRidge(
    ctx,
    width,
    height,
    cx2,
    cy2,
    summitSpan * 0.4,
    SECONDARY_RINGS,
    SECONDARY_STEPS,
    Math.PI / 2 - FULL_ANGLE_PAD,
    Math.PI * 1.5 + FULL_ANGLE_PAD,
    time,
    content,
    accent,
    strength,
    false,
    2,
    0.078,
    -0.24,
    1.65,
    1.9,
    4,
    0.054,
    0.19,
    2.15,
    0.4,
    6,
    0.024,
    2.1,
    2.3,
  );
};
