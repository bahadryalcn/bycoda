import type { LiveBackgroundPalette, LiveBackgroundScene } from "./types";

/** Inexpensive contours that sway slowly when the native GPU surface is unavailable. */
export function createAmbientFallbackScene(palette: LiveBackgroundPalette): LiveBackgroundScene {
  let width = 0;
  let height = 0;
  return {
    resize(w, h) {
      width = w;
      height = h;
    },
    draw(ctx, time) {
      ctx.clearRect(0, 0, width, height);
      ctx.strokeStyle = palette.content;
      ctx.lineWidth = 0.8;
      ctx.globalAlpha = 0.18;
      for (let line = 0; line < 16; line++) {
        const offset = line / 16;
        const sway = height * 0.12 * Math.sin(time * 0.35 + offset * 2.4);
        ctx.beginPath();
        ctx.moveTo(-width * 0.1, height * (0.2 + offset * 0.6));
        ctx.bezierCurveTo(
          width * 0.3,
          height * (offset - 0.2) + sway,
          width * 0.65,
          height * (1.2 - offset) - sway,
          width * 1.1,
          height * (0.25 + offset * 0.5),
        );
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    },
  };
}
