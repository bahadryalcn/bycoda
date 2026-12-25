import { readingCalm, smoothstep, type FullPanePattern } from "./types";

const PANE_CELLS = 130;
const ISO = 1 / Math.sqrt(3);

/**
 * An isometric floor of touching blocks. A long, low wave passes under it and the blocks rise
 * and settle with it. Only the visible part of each block is painted: every outline is cut
 * where a nearer block begins, so translucent faces never show another block through them.
 */
export const cubes: FullPanePattern = (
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
  // One cell covers 2 * rx * ry, which bounds the block count at any pane size.
  const rx = tile ? width / 6 : Math.max(26, Math.sqrt((width * height) / (2 * ISO * PANE_CELLS)));
  const ry = rx * ISO;
  const lift = rx * (tile ? 1.5 : 1.35);
  const originX = width / 2;
  // Blocks grow with the pane, so the calm column is measured on the same scale.
  const unit = Math.min(1, 1280 / width);

  // Wave position is measured in cells, so neighbours always differ by less than a face.
  const level = (row: number, x: number) => {
    const u = (x - originX) / rx;
    const a = Math.sin(u * 0.4 + row * 0.33 - time * 0.4);
    const b = Math.sin(u * 0.23 - row * 0.4 + time * 0.22 + 1.1);
    return 0.5 + 0.28 * a + 0.22 * b;
  };

  const rows = Math.ceil((height + lift) / ry) + 1;
  const columns = Math.ceil(originX / (2 * rx)) + 1;
  /** One upright side, from its top edge down to the next block, minus what `ahead` covers. */
  const face = (x: number, near: number, side: -1 | 1, drop: number, ahead: number) => {
    const above = Math.min(rx, Math.max(0, ahead) / (2 * ISO));
    const below = Math.min(rx, Math.max(0, ahead + drop) / (2 * ISO));
    ctx.beginPath();
    ctx.moveTo(x + side * rx, near - ry);
    ctx.lineTo(x + side * above, near - above * ISO);
    if (ahead < 0) ctx.lineTo(x, near + Math.min(drop, -ahead));
    ctx.lineTo(x + side * below, near - below * ISO + drop);
    ctx.lineTo(x + side * rx, near - ry + drop);
    ctx.fill();
  };
  ctx.lineWidth = tile ? 1 : 0.9;
  for (let row = -1; row <= rows; row++) {
    for (let column = -columns; column <= columns; column++) {
      const x = originX + (column * 2 + (row & 1)) * rx;
      if (x + rx <= 0 || x - rx >= width) continue;
      const rise = level(row, x);
      const y = row * ry - rise * lift;
      if (y - ry >= height || y + ry + lift * 0.5 <= 0) continue;

      const left = (rise - level(row + 1, x - rx)) * lift;
      const right = (rise - level(row + 1, x + rx)) * lift;
      const calm = readingCalm(x * unit, y * unit, width * unit, height * unit, 0);
      // Blocks right behind the text would be invisible; the floor simply opens there.
      if (calm < 0.03) continue;
      const tone = strength * calm ** 1.4;
      const crest = smoothstep(0.35, 0.95, rise);

      // The next block straight ahead can cover the near corner of this one.
      const ahead = (level(row + 2, x) - rise) * lift;
      const hiddenLeft = Math.max(0, -left);
      const hiddenRight = Math.max(0, -right);
      const cutLeft = hiddenLeft / (2 * ry);
      const cutRight = hiddenRight / (2 * ry);
      const notchLeft = Math.max(0, ahead - hiddenLeft) / (2 * ISO);
      const notchRight = Math.max(0, ahead - hiddenRight) / (2 * ISO);
      const near = y + ry;
      ctx.beginPath();
      ctx.moveTo(x - rx * (1 - cutLeft), y - ry * cutLeft);
      ctx.lineTo(x, y - ry);
      ctx.lineTo(x + rx * (1 - cutRight), y - ry * cutRight);
      ctx.lineTo(x + notchRight, near - hiddenRight - notchRight * ISO);
      ctx.lineTo(x, near - Math.max(ahead, hiddenRight));
      ctx.lineTo(x, near - Math.max(ahead, hiddenLeft));
      ctx.lineTo(x - notchLeft, near - hiddenLeft - notchLeft * ISO);
      ctx.closePath();
      if (crest > 0.01) {
        ctx.fillStyle = accent;
        ctx.globalAlpha = tone * (tile ? 0.6 : 0.12) * crest;
        ctx.fill();
      }
      ctx.strokeStyle = content;
      ctx.globalAlpha = tone * (tile ? 0.3 + 0.26 * rise : 0.1 + 0.2 * rise);
      ctx.stroke();

      ctx.fillStyle = content;
      if (left > 0) {
        ctx.globalAlpha = tone * (tile ? 0.42 : 0.1);
        face(x, near, -1, left, ahead);
      }
      if (right > 0) {
        ctx.globalAlpha = tone * (tile ? 0.18 : 0.035);
        face(x, near, 1, right, ahead);
      }
    }
  }
};
