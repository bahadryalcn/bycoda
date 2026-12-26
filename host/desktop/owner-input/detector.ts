/**
 * Pure owner-input gesture detector: double-Esc stop, mouse movement takeover,
 * and stillness rest. Holds no OS handles, timers, or wall-clock reads; callers
 * provide monotonic millisecond timestamps so timing is deterministic in tests.
 */

export type OwnerInputEvent =
  | { type: "stop"; at: number }
  | { type: "takeover"; at: number }
  | { type: "rested"; at: number };

export interface OwnerInputDetectorOptions {
  /** Two real Esc presses within this window emit `stop`. Default: 500 ms. */
  doubleEscWindowMs?: number;
  /** Pointer travel above this threshold emits `takeover`. Default: 12 px. */
  mouseMoveThresholdPx?: number;
  /** Stillness gap that resets sub-threshold pointer jitter accumulation. Default: 400 ms. */
  mouseBurstWindowMs?: number;
  /** Stillness duration after takeover before emitting `rested`. Default: 1500 ms. */
  restMs?: number;
}

export const DEFAULT_DOUBLE_ESC_WINDOW_MS = 500;
export const DEFAULT_MOUSE_MOVE_THRESHOLD_PX = 12;
export const DEFAULT_MOUSE_BURST_WINDOW_MS = 400;
export const DEFAULT_REST_MS = 1500;
/** Smaller samples count only by where they lead: a resting sensor flickers by a pixel. */
const MIN_TRAVEL_SAMPLE_PX = 3;

export interface OwnerInputDetector {
  /** Record one real (non-injected, non-repeat) Esc press at monotonic `atMs`. */
  onEscPress(atMs: number): OwnerInputEvent | null;
  /** Record one real (non-injected) pointer delta at monotonic `atMs`. */
  onMouseMove(dx: number, dy: number, atMs: number): OwnerInputEvent | null;
  /** Check whether a takeover has rested by monotonic `atMs`. */
  tick(atMs: number): OwnerInputEvent | null;
  /** Monotonic timestamp when `rested` will fire if no further motion arrives. */
  nextRestAt(): number | undefined;
  /** Whether the owner currently holds the pointer (between `takeover` and `rested`). */
  readonly isTakenOver: boolean;
  /** Clear all gesture state (called on stop or watcher restart). */
  reset(): void;
}

function positiveFinite(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number.`);
  }
  return value;
}

export function createOwnerInputDetector(
  options: OwnerInputDetectorOptions = {},
): OwnerInputDetector {
  const doubleEscWindowMs = positiveFinite(
    options.doubleEscWindowMs,
    DEFAULT_DOUBLE_ESC_WINDOW_MS,
    "doubleEscWindowMs",
  );
  const mouseMoveThresholdPx = positiveFinite(
    options.mouseMoveThresholdPx,
    DEFAULT_MOUSE_MOVE_THRESHOLD_PX,
    "mouseMoveThresholdPx",
  );
  const mouseBurstWindowMs = positiveFinite(
    options.mouseBurstWindowMs,
    DEFAULT_MOUSE_BURST_WINDOW_MS,
    "mouseBurstWindowMs",
  );
  const restMs = positiveFinite(options.restMs, DEFAULT_REST_MS, "restMs");

  let lastEscAt: number | undefined;
  let inTakeover = false;
  let lastMoveAt: number | undefined;
  let lastBurstSampleAt: number | undefined;
  let burstDx = 0;
  let burstDy = 0;
  let burstTravel = 0;

  return {
    onEscPress(atMs: number): OwnerInputEvent | null {
      if (!Number.isFinite(atMs)) return null;
      if (lastEscAt !== undefined && atMs >= lastEscAt && atMs - lastEscAt <= doubleEscWindowMs) {
        lastEscAt = undefined;
        return { type: "stop", at: atMs };
      }
      lastEscAt = atMs;
      return null;
    },

    onMouseMove(dx: number, dy: number, atMs: number): OwnerInputEvent | null {
      if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(atMs)) return null;
      if (dx === 0 && dy === 0) return null;

      if (inTakeover) {
        if (lastMoveAt === undefined || atMs >= lastMoveAt) {
          lastMoveAt = atMs;
        }
        return null;
      }

      if (
        lastBurstSampleAt === undefined ||
        atMs < lastBurstSampleAt ||
        atMs - lastBurstSampleAt > mouseBurstWindowMs
      ) {
        burstDx = 0;
        burstDy = 0;
        burstTravel = 0;
      }
      lastBurstSampleAt = atMs;
      burstDx += dx;
      burstDy += dy;
      const step = Math.hypot(dx, dy);
      if (step >= MIN_TRAVEL_SAMPLE_PX) burstTravel += step;

      // Net displacement ignores +/-1 px optical sensor oscillation while still
      // accumulating smooth multi-sample movement from high-polling mice. Travel
      // also catches a hand that moves back and forth.
      if (Math.max(burstTravel, Math.hypot(burstDx, burstDy)) > mouseMoveThresholdPx) {
        inTakeover = true;
        burstTravel = 0;
        lastMoveAt = atMs;
        burstDx = 0;
        burstDy = 0;
        lastBurstSampleAt = undefined;
        return { type: "takeover", at: atMs };
      }
      return null;
    },

    tick(atMs: number): OwnerInputEvent | null {
      if (!Number.isFinite(atMs) || !inTakeover || lastMoveAt === undefined) return null;
      if (atMs - lastMoveAt >= restMs) {
        inTakeover = false;
        lastMoveAt = undefined;
        burstDx = 0;
        burstDy = 0;
        lastBurstSampleAt = undefined;
        return { type: "rested", at: atMs };
      }
      return null;
    },

    nextRestAt(): number | undefined {
      return inTakeover && lastMoveAt !== undefined ? lastMoveAt + restMs : undefined;
    },

    get isTakenOver(): boolean {
      return inTakeover;
    },

    reset(): void {
      lastEscAt = undefined;
      inTakeover = false;
      lastMoveAt = undefined;
      lastBurstSampleAt = undefined;
      burstDx = 0;
      burstDy = 0;
    },
  };
}
