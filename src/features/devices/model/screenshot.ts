import type { DeviceFrame } from "../types";

/** A file name for a saved device screen, from the device name and the frame's capture time. */
export function screenshotName(deviceName: string, capturedAt: string): string {
  const time = Number.isNaN(Date.parse(capturedAt)) ? new Date() : new Date(capturedAt);
  const stamp = time.toISOString().slice(0, 19).replace(/[T:]/g, "-");
  const name = deviceName.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "") || "device";
  return `${name}-${stamp}.png`;
}

/** The frame as PNG base64: a PNG frame as it is, a JPEG (live video still) re-encoded. */
export async function framePng(frame: DeviceFrame): Promise<string> {
  if (frame.mime === "image/png") return frame.base64;
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("Could not read the device screen."));
    image.src = `data:${frame.mime};base64,${frame.base64}`;
  });
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not read the device screen.");
  context.drawImage(image, 0, 0);
  const png = canvas.toDataURL("image/png").split(",")[1];
  if (!png) throw new Error("Could not read the device screen.");
  return png;
}
