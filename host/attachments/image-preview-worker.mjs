import { readFile } from "node:fs/promises";
import { parentPort, workerData } from "node:worker_threads";
import { imageSize } from "image-size";
import jpeg from "jpeg-js";
import { PNG } from "pngjs";

/** How EXIF orientations 2-8 map a shown pixel back to a stored one. */
const STORED = {
  2: (x, y, w) => [w - 1 - x, y],
  3: (x, y, w, h) => [w - 1 - x, h - 1 - y],
  4: (x, y, w, h) => [x, h - 1 - y],
  5: (x, y) => [y, x],
  6: (x, y, w, h) => [y, h - 1 - x],
  7: (x, y, w, h) => [w - 1 - y, h - 1 - x],
  8: (x, y, w) => [w - 1 - y, x],
};

/** Averages every source pixel under a target pixel, so small text stays readable. */
function shrink(source, sw, sh, width, height) {
  const out = Buffer.alloc(width * height * 4);
  let opaque = true;
  for (let y = 0; y < height; y++) {
    const top = Math.floor((y * sh) / height);
    const bottom = Math.max(top + 1, Math.floor(((y + 1) * sh) / height));
    for (let x = 0; x < width; x++) {
      const left = Math.floor((x * sw) / width);
      const right = Math.max(left + 1, Math.floor(((x + 1) * sw) / width));
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = top; sy < bottom; sy++)
        for (let at = (sy * sw + left) * 4, end = (sy * sw + right) * 4; at < end; at += 4) {
          const alpha = source[at + 3];
          r += source[at] * alpha;
          g += source[at + 1] * alpha;
          b += source[at + 2] * alpha;
          a += alpha;
        }
      const at = (y * width + x) * 4;
      if (a) {
        out[at] = Math.round(r / a);
        out[at + 1] = Math.round(g / a);
        out[at + 2] = Math.round(b / a);
      }
      out[at + 3] = Math.round(a / ((bottom - top) * (right - left)));
      if (out[at + 3] !== 255) opaque = false;
    }
  }
  return { data: out, opaque };
}

function upright(image, orientation) {
  const stored = STORED[orientation];
  if (!stored) return image;
  const { data, width: w, height: h } = image;
  const [width, height] = orientation >= 5 ? [h, w] : [w, h];
  const out = Buffer.allocUnsafe(data.length);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [sx, sy] = stored(x, y, w, h);
      out.writeUInt32LE(data.readUInt32LE((sy * w + sx) * 4), (y * width + x) * 4);
    }
  return { data: out, width, height };
}

async function preview({ path, maxEdge, maxPixels, quality }) {
  const bytes = await readFile(path);
  // The header alone decides, so an image that would need too much memory is never decoded.
  const { width: sw, height: sh, type, orientation } = imageSize(bytes);
  if ((type !== "png" && type !== "jpg") || !sw || !sh || sw * sh > maxPixels) return undefined;
  // An animated PNG would stop moving.
  if (type === "png" && bytes.subarray(0, 4096).includes("acTL")) return undefined;
  const decoded =
    type === "png"
      ? PNG.sync.read(bytes)
      : jpeg.decode(bytes, { maxResolutionInMP: maxPixels / 1e6, maxMemoryUsageInMB: 512 });
  const scale = Math.min(1, maxEdge / Math.max(sw, sh));
  const width = Math.max(1, Math.round(decoded.width * scale));
  const height = Math.max(1, Math.round(decoded.height * scale));
  const { data, opaque } = shrink(decoded.data, decoded.width, decoded.height, width, height);
  const image = upright({ data, width, height }, orientation);
  return opaque
    ? { mimeType: "image/jpeg", bytes: jpeg.encode(image, quality).data }
    : { mimeType: "image/png", bytes: PNG.sync.write(Object.assign(new PNG(image), image)) };
}

try {
  parentPort.postMessage({ preview: await preview(workerData) });
} catch {
  // A damaged or unusual file simply has no preview; the client reads the original.
  parentPort.postMessage({});
}
