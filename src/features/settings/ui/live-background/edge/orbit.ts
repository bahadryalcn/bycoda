import { TAU, dot, type EdgePattern } from "./types";

export const orbit: EdgePattern = (ctx, w, h, time, content, accent, strength, tile) => {
  const tilt = -0.6;
  const cos = Math.cos(tilt);
  const sin = Math.sin(tilt);
  const ratio = 0.52;

  const cx = tile ? w * 0.47 : -w * 0.12;
  const cy = tile ? h * 0.53 : h * 0.52;
  const orbits = tile ? 8 : 9;
  const innerRx = tile ? w * 0.11 : Math.min(w, h) * 0.34;
  const outerRx = tile ? w * 0.76 : w * 0.85 + h * 0.8;
  const curve = tile ? 1.08 : 1.18;

  // Luminous orbital hub: full star in the square tile, subtle edge corona in pane margins.
  if (tile) {
    dot(ctx, cx, cy, 22, accent, strength * 0.1);
    dot(ctx, cx, cy, 11, accent, strength * 0.22);
    dot(ctx, cx, cy, 4.5, content, strength * 0.9);
  } else {
    dot(ctx, cx, cy, Math.min(w, h) * 0.24, accent, strength * 0.09);
  }

  for (let i = 0; i < orbits; i++) {
    const t = i / (orbits - 1);
    const rx = innerRx + (outerRx - innerRx) * t ** curve;
    const ry = rx * ratio;
    const accentRing = i % 3 === 0;

    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, tilt, 0, TAU);
    ctx.lineWidth = accentRing ? (tile ? 2.1 : 1.9) : tile ? 1.35 : 1.2;
    ctx.globalAlpha = strength * (0.22 + 0.21 * Math.cos(i * 2) ** 2);
    ctx.strokeStyle = accentRing ? accent : content;
    ctx.stroke();

    const planets = tile ? (i === 0 ? 1 : i < 3 ? 2 : 3) : 3;
    const speed = 0.2 - t * 0.11;
    for (let j = 0; j < planets; j++) {
      const angle = time * speed + i * 2.34 + (j * TAU) / planets;
      const dx = rx * Math.cos(angle);
      const dy = ry * Math.sin(angle);
      const x = cx + dx * cos - dy * sin;
      const y = cy + dx * sin + dy * cos;
      const size = tile ? 2.4 + ((i * 7 + j * 17) % 4) * 0.85 : 1.8 + ((i * 7 + j * 17) % 5) * 0.7;
      const pad = size * 2.5 + 2;
      if (x < -pad || x > w + pad || y < -pad || y > h + pad) continue;
      dot(ctx, x, y, size * 2.3, accent, strength * 0.13);
      dot(ctx, x, y, size, (i + j) % 2 ? content : accent, strength);
    }
  }
};
