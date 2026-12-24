import { expect, it } from "vitest";
import type { VoiceCallArt } from "./voiceCallMotion";
import { createVoiceOrb } from "./voiceOrb";

const SIZE = 420;

/** The particles of one frame, whatever opacity step each was drawn in. */
function dots(orb: VoiceCallArt) {
  const points: [number, number, number][] = [];
  orb.paint(
    {
      beginPath() {},
      moveTo() {},
      fill() {},
      fillRect() {},
      createRadialGradient: () => ({ addColorStop() {} }),
      arc: (x: number, y: number, radius: number) => points.push([x, y, radius]),
    } as unknown as CanvasRenderingContext2D,
    SIZE,
    [0, 0, 0],
  );
  return points;
}

it("gives every state its own shape inside the canvas, also at full volume", () => {
  const states = [
    "off",
    "connecting",
    "reconnecting",
    "listening",
    "thinking",
    "assistant",
    "muted",
    "error",
  ] as const;
  const shapes = states.map((state) => {
    const orb = createVoiceOrb(true);
    orb.settle(state);
    const shape = JSON.stringify(dots(orb));
    for (let frame = 0; frame < 120; frame++) {
      orb.step(1 / 60, state, 1);
      // One assertion per frame: one per particle outlasts the timeout on a busy CI machine.
      let gap = Infinity;
      for (const [x, y, radius] of dots(orb))
        gap = Math.min(gap, x - radius, y - radius, SIZE - x - radius, SIZE - y - radius);
      expect(gap).toBeGreaterThan(0);
    }
    return shape;
  });
  expect(new Set(shapes).size).toBe(states.length);
});

it("becomes a face while the assistant speaks only when the owner chose it", () => {
  const [face, plain] = [createVoiceOrb(true), createVoiceOrb(false)];
  for (const [state, same] of [
    ["listening", true],
    ["assistant", false],
  ] as const) {
    face.settle(state);
    plain.settle(state);
    expect(JSON.stringify(dots(face)) === JSON.stringify(dots(plain))).toBe(same);
  }
});
