import { describe, expect, it } from "vitest";
import {
  createOwnerInputDetector,
  DEFAULT_DOUBLE_ESC_WINDOW_MS,
  DEFAULT_MOUSE_BURST_WINDOW_MS,
  DEFAULT_MOUSE_MOVE_THRESHOLD_PX,
  DEFAULT_REST_MS,
} from "./detector";

describe("createOwnerInputDetector", () => {
  describe("double-Esc stop", () => {
    it("emits stop only on two real Esc presses within 500 ms", () => {
      const detector = createOwnerInputDetector();

      expect(detector.onEscPress(1000)).toBeNull();
      expect(detector.onEscPress(1000 + DEFAULT_DOUBLE_ESC_WINDOW_MS)).toEqual({
        type: "stop",
        at: 1500,
      });
    });

    it("does not emit stop when presses exceed the 500 ms window, and re-anchors on the second press", () => {
      const detector = createOwnerInputDetector();

      expect(detector.onEscPress(1000)).toBeNull();
      expect(detector.onEscPress(1501)).toBeNull();
      expect(detector.onEscPress(1900)).toEqual({ type: "stop", at: 1900 });
    });

    it("clears the first-press anchor after emitting stop so a third rapid press does not double-fire", () => {
      const detector = createOwnerInputDetector();

      expect(detector.onEscPress(100)).toBeNull();
      expect(detector.onEscPress(250)).toEqual({ type: "stop", at: 250 });
      expect(detector.onEscPress(350)).toBeNull();
      expect(detector.onEscPress(500)).toEqual({ type: "stop", at: 500 });
    });

    it("handles non-finite timestamps and backwards clock readings safely", () => {
      const detector = createOwnerInputDetector();

      expect(detector.onEscPress(Number.NaN)).toBeNull();
      expect(detector.onEscPress(1000)).toBeNull();
      expect(detector.onEscPress(900)).toBeNull();
      expect(detector.onEscPress(1100)).toEqual({ type: "stop", at: 1100 });
    });
  });

  describe("mouse movement takeover and rest", () => {
    it("ignores movement at or below the 12 px threshold and triggers takeover above it", () => {
      const detector = createOwnerInputDetector();

      expect(detector.onMouseMove(DEFAULT_MOUSE_MOVE_THRESHOLD_PX, 0, 100)).toBeNull();
      expect(detector.isTakenOver).toBe(false);
      expect(detector.nextRestAt()).toBeUndefined();

      expect(detector.onMouseMove(1, 0, 120)).toEqual({ type: "takeover", at: 120 });
      expect(detector.isTakenOver).toBe(true);
      expect(detector.nextRestAt()).toBe(120 + DEFAULT_REST_MS);
    });

    it("accumulates smooth high-polling steps in one direction into takeover", () => {
      const detector = createOwnerInputDetector();

      for (let i = 0; i < 12; i++) {
        expect(detector.onMouseMove(1, 0, 100 + i * 8)).toBeNull();
      }
      expect(detector.onMouseMove(1, 0, 200)).toEqual({ type: "takeover", at: 200 });
    });

    it("counts a hand that moves back and forth", () => {
      const detector = createOwnerInputDetector();
      expect(detector.onMouseMove(10, 0, 100)).toBeNull();
      expect(detector.onMouseMove(-10, 0, 150)).toEqual({ type: "takeover", at: 150 });
    });

    it("ignores optical sensor oscillation jitter", () => {
      const detector = createOwnerInputDetector();

      for (let i = 0; i < 30; i++) {
        const dx = i % 2 === 0 ? 1 : -1;
        expect(detector.onMouseMove(dx, 0, 100 + i * 10)).toBeNull();
      }
      expect(detector.isTakenOver).toBe(false);
    });

    it("resets sub-threshold bumps separated by stillness beyond the burst window", () => {
      const detector = createOwnerInputDetector();

      expect(detector.onMouseMove(8, 0, 1000)).toBeNull();
      expect(detector.onMouseMove(8, 0, 1000 + DEFAULT_MOUSE_BURST_WINDOW_MS + 1)).toBeNull();
      expect(detector.isTakenOver).toBe(false);

      // A diagonal move within the new burst pushes net displacement over 12 px.
      expect(detector.onMouseMove(0, 10, 1500)).toEqual({ type: "takeover", at: 1500 });
    });

    it("extends the 1.5 s rest timer on continued motion and emits rested after stillness", () => {
      const detector = createOwnerInputDetector();

      expect(detector.onMouseMove(20, 0, 1000)).toEqual({ type: "takeover", at: 1000 });
      expect(detector.tick(2499)).toBeNull();

      // Continued movement resets stillness deadline to 1600 + 1500 = 3100.
      expect(detector.onMouseMove(2, 0, 1600)).toBeNull();
      expect(detector.nextRestAt()).toBe(3100);
      expect(detector.tick(3099)).toBeNull();
      expect(detector.tick(3100)).toEqual({ type: "rested", at: 3100 });
      expect(detector.isTakenOver).toBe(false);
      expect(detector.nextRestAt()).toBeUndefined();

      // A subsequent real move can trigger takeover again.
      expect(detector.onMouseMove(0, 15, 4000)).toEqual({ type: "takeover", at: 4000 });
    });

    it("still emits double-Esc stop while in mouse takeover", () => {
      const detector = createOwnerInputDetector();

      expect(detector.onMouseMove(30, 0, 1000)).toEqual({ type: "takeover", at: 1000 });
      expect(detector.onEscPress(1100)).toBeNull();
      expect(detector.onEscPress(1300)).toEqual({ type: "stop", at: 1300 });
    });

    it("ignores zero or non-finite deltas", () => {
      const detector = createOwnerInputDetector();

      expect(detector.onMouseMove(0, 0, 100)).toBeNull();
      expect(detector.onMouseMove(Number.NaN, 20, 110)).toBeNull();
      expect(detector.onMouseMove(20, Number.POSITIVE_INFINITY, 120)).toBeNull();
      expect(detector.isTakenOver).toBe(false);
    });
  });

  it("clears all gesture state on reset()", () => {
    const detector = createOwnerInputDetector();

    detector.onEscPress(100);
    detector.onMouseMove(25, 0, 120);
    expect(detector.isTakenOver).toBe(true);

    detector.reset();
    expect(detector.isTakenOver).toBe(false);
    expect(detector.nextRestAt()).toBeUndefined();
    expect(detector.tick(2000)).toBeNull();
    // Previous Esc anchor was cleared, so one more press does not emit stop.
    expect(detector.onEscPress(200)).toBeNull();
  });

  it("validates detector option ranges", () => {
    expect(() => createOwnerInputDetector({ doubleEscWindowMs: 0 })).toThrow(/positive finite/i);
    expect(() => createOwnerInputDetector({ mouseMoveThresholdPx: -1 })).toThrow(
      /positive finite/i,
    );
    expect(() => createOwnerInputDetector({ restMs: Number.NaN })).toThrow(/positive finite/i);
  });
});
