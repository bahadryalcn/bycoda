import { AsyncLocalStorage } from "node:async_hooks";
import type { DesktopControlResponse } from "../../src/shared/model/host-contracts/desktop-control";
import { decodePng } from "../devices/device-frame-fit";
import { DesktopNotDelivered } from "./desktop-not-delivered";
import { maskText, protectedWindow } from "./privacy/text";

type Window = NonNullable<DesktopControlResponse["windows"]>[number];
type Point = { x: number; y: number };
type Pin = Window & {
  frameData?: string;
  points?: Point[];
  beforeApproval?: () => Promise<void>;
  recheck?: (approved: boolean) => Promise<void>;
};
export const operatorWindow = new AsyncLocalStorage<Pin>();
export const operatorReadOnly = new AsyncLocalStorage<boolean>();

// A blinking caret or antialiasing can change a few pixels. A changed button,
// a resized window or a frame that cannot be decoded requires a new observation.
export async function sameTargetArea(before: string, after: string, points: Point[]) {
  if (before === after) return true;
  const [a, b] = await Promise.all(
    [before, after].map((data) => decodePng(Buffer.from(data, "base64")).catch(() => null)),
  );
  if (!a || !b || a.width !== b.width || a.height !== b.height) return false;
  return points.every(({ x, y }) => {
    const cx = Math.round(x * (a.width - 1));
    const cy = Math.round(y * (a.height - 1));
    let changed = 0;
    let total = 0;
    for (let row = Math.max(0, cy - 20); row <= Math.min(a.height - 1, cy + 20); row++) {
      for (let col = Math.max(0, cx - 20); col <= Math.min(a.width - 1, cx + 20); col++) {
        const i = row * a.width + col;
        total++;
        for (let c = 0; c < 3; c++) {
          if (Math.abs(a.data[i * a.channels + c] - b.data[i * b.channels + c]) > 24) {
            changed++;
            break;
          }
        }
      }
    }
    return changed <= total * 0.05;
  });
}

export async function checkOperatorTarget(
  pin: Pin,
  input: { op: "pointer" | "window"; windowId?: string; app?: string },
  live: Window | undefined,
  capture: () => Promise<{ masked?: boolean; data: string }>,
) {
  if (
    !live ||
    live.id !== pin.id ||
    input.windowId !== pin.id ||
    input.app !== pin.app ||
    live.pid !== pin.pid ||
    live.app !== pin.app ||
    protectedWindow(live.app, live.title) ||
    maskText(live.title) !== pin.title ||
    JSON.stringify(live.bounds) !== JSON.stringify(pin.bounds) ||
    (input.op === "pointer" && !live.foreground)
  )
    throw new DesktopNotDelivered("The operator target changed.");
  if (pin.points?.length) {
    const frame = await capture();
    if (
      !frame.masked ||
      !pin.frameData ||
      !(await sameTargetArea(pin.frameData, frame.data, pin.points))
    )
      throw new DesktopNotDelivered("The target frame changed.");
  }
  // Only the native adapter gets the unmasked title for its last identity check.
  return live.title;
}
