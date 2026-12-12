import type { EDGE_SCENES } from "../../model/themeRanges";
import { accentInk } from "./dotGrid";
import type { LiveBackgroundPalette, LiveBackgroundScene } from "./types";

type EdgeScene = (typeof EDGE_SCENES)[number];
type Ink = string | CanvasGradient;
type Pattern = (
  ctx: CanvasRenderingContext2D,
  time: number,
  content: Ink,
  accent: Ink,
  strength: number,
) => void;
const TAU = 2 * Math.PI;

function dot(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  ink: Ink,
  opacity: number,
) {
  ctx.fillStyle = ink;
  ctx.globalAlpha = opacity;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, TAU);
  ctx.fill();
}

const trace: Pattern = (ctx, time, content, accent, strength) => {
  for (let i = 0; i < 11; i++) {
    const x = 8 + i * 12;
    const y = 193 - i * 7 + 29 * Math.sin(i * 0.48);
    const bend = 23 + 5 * (i % 4);
    const end = y - bend - 8 - ((i * 37) % 88);
    ctx.strokeStyle = content;
    ctx.globalAlpha = (0.34 + 0.13 * Math.cos(i * 4)) * strength;
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(x, 242);
    ctx.lineTo(x, y);
    ctx.lineTo(x + bend, y - bend);
    ctx.lineTo(x + bend, end);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x + bend, end - 3, 3, 0, TAU);
    ctx.stroke();

    // Move at constant speed through both turns, then briefly light the terminal.
    const vertical = 242 - y;
    const diagonal = bend * Math.SQRT2;
    const length = vertical + diagonal + y - bend - end;
    const head = ((time * 0.157 + i * 0.364) % 1) * (length + 60);
    for (let j = 0; j < 12; j++) {
      const distance = head - j * 2;
      if (distance < 0 || distance > length) continue;
      const along = Math.min(diagonal, Math.max(0, distance - vertical));
      const px = x + along / Math.SQRT2;
      const py = 242 - distance + along * (1 - 1 / Math.SQRT2);
      if (j === 0) dot(ctx, px, py, 7, accent, 0.19 * strength);
      dot(ctx, px, py, j === 0 ? 2.6 : 1.3, j === 0 ? content : accent, strength * (1 - j / 12));
    }
    dot(
      ctx,
      x + bend,
      end - 3,
      2.6,
      accent,
      strength * Math.max(0, 1 - Math.abs(head - length) / 18),
    );
  }
};

const contour: Pattern = (ctx, time, content, accent, strength) => {
  // Only the upper-right quadrant of each contour enters the canvas.
  for (let i = 1; i <= 26; i++) {
    const radius = i * 7.9;
    ctx.beginPath();
    for (let step = 0; step <= 42; step++) {
      const angle = step * 0.04 - 1.62;
      const r =
        radius *
        (1 +
          0.118 * Math.sin(3 * angle + 0.36 * time + 0.009 * radius) +
          0.067 * Math.cos(5 * angle - 0.28 * time - 0.01 * radius) +
          0.03 * Math.sin(7 * angle + 0.7));
      ctx.lineTo(r * Math.cos(angle) * 0.86, 240 + r * Math.sin(angle) * 1.22);
    }
    const crest = (0.5 + 0.5 * Math.sin(i * 0.42 - 0.78 * time)) ** 5;
    ctx.globalAlpha = strength * (0.36 + 0.56 * crest) * (1 - i / 42);
    ctx.lineWidth = i % 5 ? 1.2 : 2;
    ctx.strokeStyle = i % 5 ? content : accent;
    ctx.stroke();
  }
};

const flux: Pattern = (ctx, time, content, accent, strength) => {
  const centerX = 54 + 16 * Math.sin(time * 0.3);
  const centerY = 143 - 26 * Math.cos(time * 0.26);
  for (let x = 5; x < 200; x += 13) {
    for (let y = 5; y < 240; y += 13) {
      const radius = Math.hypot(x - centerX, y - centerY);
      const angle =
        Math.atan2(y - centerY, x - centerX) + 1.7 + 0.55 * Math.sin(radius * 0.035 - time * 0.58);
      const wave = (0.5 + 0.5 * Math.cos(radius * 0.06 - time * 0.94)) ** 3;
      const dx = (2.6 + wave * 2) * Math.cos(angle);
      const dy = (2.6 + wave * 2) * Math.sin(angle);
      ctx.globalAlpha = strength * (0.27 + 0.71 * wave) * Math.min(1, radius / 28);
      ctx.strokeStyle = wave > 0.78 ? accent : content;
      ctx.lineWidth = 1.5 + wave * 0.76;
      ctx.beginPath();
      ctx.moveTo(x - dx, y - dy);
      ctx.lineTo(x + dx, y + dy);
      ctx.stroke();
    }
  }
};

const orbit: Pattern = (ctx, time, content, accent, strength) => {
  const tilt = -0.68;
  const cos = Math.cos(tilt);
  const sin = Math.sin(tilt);
  for (let i = 0; i < 8; i++) {
    const rx = 100 + i * 25;
    const ry = 48 + i * 12;
    ctx.beginPath();
    ctx.ellipse(-39, 245, rx, ry, tilt, 0, TAU);
    ctx.lineWidth = i % 3 ? 1.2 : 2;
    ctx.globalAlpha = strength * (0.22 + 0.21 * Math.cos(i * 2) ** 2);
    ctx.strokeStyle = content;
    ctx.stroke();
    for (let j = 0; j < 3; j++) {
      const angle = time * (0.16 - i * 0.008) + i * 2.34 + (j * TAU) / 3;
      const dx = rx * Math.cos(angle);
      const dy = ry * Math.sin(angle);
      const x = -39 + dx * cos - dy * sin;
      const y = 245 + dx * sin + dy * cos;
      if (x < -10 || y > 250) continue;
      const size = 2 + ((i * 7 + j * 17) % 5);
      dot(ctx, x, y, size * 2.4, accent, strength * 0.12);
      dot(ctx, x, y, size, i % 2 ? content : accent, strength);
    }
  }
};

const hive: Pattern = (ctx, time, content, accent, strength) => {
  const radius = 14;
  for (let i = 0; i < 11; i++) {
    for (let j = -1; j < 11; j++) {
      const x = i * radius * 1.5;
      const y = (j + (i % 2) * 0.5) * radius * Math.sqrt(3);
      const wave =
        0.5 +
        0.24 * Math.cos(x * 0.04 + time * 0.91) +
        0.26 * Math.sin(y * 0.052 + x * 0.022 - time * 0.72);
      ctx.beginPath();
      for (let k = 0; k < 6; k++) {
        const angle = (k * TAU) / 6;
        ctx.lineTo(x + (radius - 1.45) * Math.cos(angle), y + (radius - 1.45) * Math.sin(angle));
      }
      ctx.closePath();
      // Leave the lattice still. Only the active cluster changes during a reply.
      const pulse = Math.max(0, (wave - 0.58) / 0.42);
      ctx.globalAlpha = 0.17 + 0.6 * strength * pulse;
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = content;
      ctx.stroke();
      if (!pulse) continue;
      ctx.globalAlpha = strength * pulse ** 2 * 0.65;
      ctx.fillStyle = accent;
      ctx.fill();
      if (wave > 0.77) dot(ctx, x, y, 2.2 * wave, content, strength * 3 * (wave - 0.77));
    }
  }
};

const helix: Pattern = (ctx, time, content, accent, strength) => {
  for (let i = -3; i < 61; i++) {
    const y = i * 4.2;
    const angle = i * 0.14 - time * 0.64;
    const x = 73 + 0.18 * (y - 121);
    const dx = 56 * Math.cos(angle);
    const dy = 10 * Math.sin(angle);
    if (i % 3 === 0) {
      for (let k = -5; k <= 5; k++) {
        dot(
          ctx,
          x + (dx * k) / 6,
          y + (dy * k) / 6,
          1.1,
          accent,
          strength * (0.16 + 0.34 * Math.abs(Math.cos(angle))),
        );
      }
    }
    for (let side = -1; side <= 1; side += 2) {
      const depth = 0.5 + 0.5 * side * Math.sin(angle);
      dot(
        ctx,
        x + side * dx,
        y + side * dy,
        1.15 + 1.55 * depth,
        side > 0 ? content : accent,
        strength * (0.27 + 0.72 * depth),
      );
    }
  }
};

const patterns: Record<EdgeScene, Pattern> = { trace, contour, flux, orbit, hive, helix };

/** One enlarged motif for square picker tiles, mirrored margins for the conversation. */
export function drawEdgePattern(
  ctx: CanvasRenderingContext2D,
  scene: EdgeScene,
  width: number,
  height: number,
  time: number,
  content: string,
  accent: string,
  strength: number,
) {
  const tile = width <= 200 && Math.abs(width - height) <= 1;
  const span = tile ? width : Math.min(width * 0.32, height * 0.72, 360);
  // Crop the inner part of the motif on tall panes instead of stretching every dot.
  const units = tile ? 200 : Math.max(135, Math.min(200, (span * 300) / height));
  const fade = (color: string) => {
    if (tile) return color;
    const gradient = ctx.createLinearGradient(0, 0, units, 0);
    gradient.addColorStop(0, color);
    gradient.addColorStop(0.21, color);
    gradient.addColorStop(1, "transparent");
    return gradient;
  };
  const ink = fade(content);
  const light = fade(accent);
  for (let side = 0; side < (tile ? 1 : 2); side++) {
    ctx.save();
    if (side) {
      ctx.translate(width, height);
      ctx.scale(-1, -1);
    }
    ctx.scale(span / units, height / 240);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    patterns[scene](ctx, time + side * 2.65, ink, light, strength);
    ctx.restore();
  }
}

export function createEdgeScene(
  scene: EdgeScene,
  palette: LiveBackgroundPalette,
): LiveBackgroundScene {
  let width = 0;
  let height = 0;
  let phase = 1.4;
  const accent = accentInk(palette).color;
  return {
    resize(w, h) {
      width = w;
      height = h;
    },
    draw(ctx, _time, delta, signal) {
      ctx.clearRect(0, 0, width, height);
      if (!width || !height) return;
      // Integrate only while awake. The last frame stays put through rests and reduced motion.
      const { presence, energy = 0 } = signal;
      phase += Math.min(delta, 0.1) * presence * (0.8 + energy);
      drawEdgePattern(
        ctx,
        scene,
        width,
        height,
        phase,
        palette.content,
        accent,
        0.64 + presence * 0.36,
      );
    },
  };
}
