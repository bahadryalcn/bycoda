import type { DesktopControlRequest } from "../../src/shared/model/host-contracts/desktop-control";
import { VoiceToolInputError } from "../voice/voice-tool-error";

type Pointer = Extract<DesktopControlRequest, { op: "pointer" }>;
type Point = { x: number; y: number };
/** How an input is made, beyond where: keys held during it, its length, its button, its route. */
export type PointerGesture = Pick<Pointer, "modifiers" | "holdMs" | "button" | "via">;

const CLICKS = ["click", "double-click", "right-click", "middle-click"];
const USED_BY: Record<keyof PointerGesture, string[]> = {
  modifiers: [...CLICKS, "drag", "scroll"],
  holdMs: ["click", "right-click", "middle-click", "press", "drag"],
  button: ["drag"],
  via: ["drag"],
};

/** A field that the action would ignore is refused: the owner approves what really happens. */
export function checkPointerGesture(input: PointerGesture & { action: string }) {
  for (const [field, actions] of Object.entries(USED_BY))
    if (input[field as keyof PointerGesture] !== undefined && !actions.includes(input.action))
      throw new VoiceToolInputError(`Pointer ${field} works only with ${actions.join(", ")}.`);
  if (input.modifiers && new Set(input.modifiers).size !== input.modifiers.length)
    throw new VoiceToolInputError("Name each pointer modifier once.");
}
export const hasPointerGesture = (input: PointerGesture) =>
  Boolean(input.modifiers ?? input.holdMs ?? input.button ?? input.via);

const STEP = 0.04;
const MAX_STEPS = 150;
/** Every position a drag passes after its start. A route through points keeps an even speed, and
 * its length is bounded so that it ends before the driver's deadline. */
export function dragRoute(from: Point, via: readonly Point[] | undefined, to: Point): Point[] {
  const stops = [from, ...(via ?? []), to];
  const length = (a: Point, b: Point) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  const legs = stops.slice(1).map((end, i) => ({ start: stops[i], end }));
  const total = legs.reduce((sum, { start, end }) => sum + length(start, end), 0);
  const step = Math.max(STEP, total / MAX_STEPS);
  return legs.flatMap(({ start, end }) => {
    const count = via ? Math.max(1, Math.ceil(length(start, end) / step)) : 12;
    return Array.from({ length: count }, (_, i) => ({
      x: start.x + ((end.x - start.x) * (i + 1)) / count,
      y: start.y + ((end.y - start.y) * (i + 1)) / count,
    }));
  });
}
/** The route as the owner's approval shows and hashes it. */
export const approvedRoute = (via: readonly Point[]) =>
  via.map(({ x, y }) => `${x.toFixed(4)},${y.toFixed(4)}`).join(" ");
