import { z } from "zod";
import { decodePng, encodePng } from "../../devices/device-frame-fit";
import type { ByPilotBounds, ByPilotOcrBox } from "../bypilot-windows";
import { findings, protectedWindow, requireObservable } from "./text";

export type ImageFrame = { data: string; width: number; height: number };
type Box = ByPilotOcrBox & { word?: boolean };
type Region = Omit<Box, "text">;

export const visibleWindows = z
  .array(
    z.object({
      app: z.string(),
      title: z.string(),
      id: z.string(),
      bounds: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
    }),
  )
  .max(4096);

export function privateRegions(
  windows: z.infer<typeof visibleWindows>,
  screen: ByPilotBounds,
  windowId?: string,
) {
  const regions: Region[] = [];
  for (const { app, title, bounds, id } of windows) {
    if (windowId && id === windowId.replace(/^0+/, "")) requireObservable(app, title);
    const manager = protectedWindow(app, title);
    if (app && !manager) continue;
    if (manager && (bounds.width <= 0 || bounds.height <= 0)) throw maskingFailed();
    const left = Math.max(0, (bounds.x - screen.x) / screen.width);
    const top = Math.max(0, (bounds.y - screen.y) / screen.height);
    const right = Math.min(1, (bounds.x + bounds.width - screen.x) / screen.width);
    const bottom = Math.min(1, (bounds.y + bounds.height - screen.y) / screen.height);
    if (right > left && bottom > top)
      regions.push({
        x: (left + right) / 2,
        y: (top + bottom) / 2,
        width: right - left,
        height: bottom - top,
      });
  }
  return regions;
}

function overlaps(a: Region, b: Region) {
  return (
    Math.abs(a.x - b.x) * 2 <= a.width + b.width && Math.abs(a.y - b.y) * 2 <= a.height + b.height
  );
}

/** Windows supplies both lines and individual click targets. Run detection on
 * lines in reading order, then retire every word belonging to a private line. */
export function shieldFrame(boxes: Box[], privateAreas: Region[] = []) {
  const lines = boxes.filter((box) => !box.word);
  const hits = findings(
    lines
      .map((line, index) => {
        if (!index) return line.text;
        const previous = lines[index - 1];
        const sameRow = Math.abs(previous.y - line.y) < Math.min(previous.height, line.height) / 2;
        return (sameRow ? " " : "\n") + line.text;
      })
      .join(""),
  );
  const masks = [...privateAreas];
  const matches: ByPilotOcrBox[] = [];
  const text: string[] = [];
  let offset = 0;
  let hit = 0;
  let hidden = false;
  let marker: string | undefined;
  for (const { word, ...box } of boxes) {
    if (!word) {
      while (hit < hits.length && hits[hit].end <= offset) hit++;
      marker = hits[hit]?.start < offset + box.text.length ? hits[hit].marker : undefined;
      offset += box.text.length + 1;
      hidden = privateAreas.some((area) => overlaps(area, box));
      if (!hidden) text.push(marker ?? box.text);
    }
    if (marker) {
      const { x, y, width, height } = box;
      masks.push({ x, y, width, height });
      if (!word && !hidden) matches.push({ ...box, text: marker });
    } else if (!hidden) {
      matches.push(box);
    }
  }
  return { matches, fullText: text.join("\n"), masks };
}

export function maskingFailed() {
  return new Error(
    "Desktop privacy masking failed, so no image was returned. Windows needs an installed OCR language.",
  );
}

/** Re-encode to remove alpha, metadata and any ancillary or trailing image data. */
export async function paintMasks(
  image: ImageFrame,
  { masks }: Pick<ReturnType<typeof shieldFrame>, "masks">,
) {
  const pixels = await decodePng(Buffer.from(image.data, "base64"));
  const { width, height } = image;
  if (!pixels || pixels.width !== width || pixels.height !== height) throw maskingFailed();
  const { data, channels } = pixels;
  const rgb = channels === 3 ? data : new Uint8Array(width * height * 3);
  if (channels === 4) {
    for (let i = 0, j = 0; i < data.length; i += 4, j += 3) {
      const alpha = data[i + 3] / 255;
      rgb[j] = data[i] * alpha;
      rgb[j + 1] = data[i + 1] * alpha;
      rgb[j + 2] = data[i + 2] * alpha;
    }
  }
  for (const box of masks) {
    const left = Math.max(0, Math.floor((box.x - box.width / 2) * width) - 3);
    const right = Math.min(width, Math.ceil((box.x + box.width / 2) * width) + 3);
    const top = Math.max(0, Math.floor((box.y - box.height / 2) * height) - 3);
    const bottom = Math.min(height, Math.ceil((box.y + box.height / 2) * height) + 3);
    if (!(right > left && bottom > top && box.width > 0 && box.height > 0)) throw maskingFailed();
    for (let y = top; y < bottom; y++) rgb.fill(0, (y * width + left) * 3, (y * width + right) * 3);
  }
  return (await encodePng(width, height, rgb)).toString("base64");
}
