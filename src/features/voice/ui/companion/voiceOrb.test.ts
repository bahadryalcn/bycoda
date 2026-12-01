import { expect, it } from "vitest";
import type { VoiceCallArtworkState } from "./voiceCallArtwork";
import { createVoiceOrb, voiceLoudness, type VoiceOrb } from "./voiceOrb";

const SIZE = 420;
const FRAME = 1 / 60;

/** The particles of one frame in a stable order, whatever opacity step each was drawn in. */
function dots(orb: VoiceOrb) {
  const points: [number, number, number][] = [];
  orb.paint(
    {
      beginPath() {},
      moveTo() {},
      fill() {},
      arc: (x: number, y: number, radius: number) => points.push([x, y, radius]),
    } as unknown as CanvasRenderingContext2D,
    SIZE,
    "currentColor",
  );
  return points;
}
function run(
  orb: VoiceOrb,
  state: VoiceCallArtworkState,
  seconds: number,
  rms = 0,
  face = true,
  each: () => void = () => {},
) {
  for (let elapsed = 0; elapsed < seconds; elapsed += FRAME) {
    orb.step(FRAME, state, rms, face);
    each();
  }
}
const key = (orb: VoiceOrb) => JSON.stringify(dots(orb));
const bounds = (points: [number, number, number][]) => ({
  width: Math.max(...points.map(([x]) => x)) - Math.min(...points.map(([x]) => x)),
  height: Math.max(...points.map(([, y]) => y)) - Math.min(...points.map(([, y]) => y)),
});

it("gives every state its own shape inside the canvas, also at full volume", () => {
  const states = [
    "off",
    "connecting",
    "reconnecting",
    "listening",
    "transcribing",
    "thinking",
    "acting",
    "assistant",
    "muted",
    "error",
  ] as const;
  const shapes = states.map((state) => {
    const orb = createVoiceOrb();
    orb.settle(state, true);
    const shape = key(orb);
    run(orb, state, 2, 1, true, () => {
      // One assertion per frame: 768,000 of them outlast the timeout on a busy CI machine.
      let gap = Infinity;
      for (const [x, y, radius] of dots(orb)) {
        gap = Math.min(gap, x - radius, y - radius, SIZE - x - radius, SIZE - y - radius);
      }
      expect(gap).toBeGreaterThan(0);
      expect(gap).toBeLessThan(SIZE / 2);
    });
    return shape;
  });
  expect(new Set(shapes).size).toBe(states.length);
});

it("flows between shapes, also when the state changes during a change", () => {
  const orb = createVoiceOrb();
  run(orb, "listening", 1);
  let previous = bounds(dots(orb));
  for (const state of ["assistant", "thinking", "muted", "listening"] as const)
    run(orb, state, 0.1, 0, true, () => {
      const next = bounds(dots(orb));
      expect(Math.abs(next.width - previous.width)).toBeLessThan(SIZE * 0.1);
      expect(Math.abs(next.height - previous.height)).toBeLessThan(SIZE * 0.1);
      previous = next;
    });
});

it("moves with the real level: the voice deepens the ripples and changes the face", () => {
  const compare = (state: VoiceCallArtworkState) => {
    const quiet = createVoiceOrb();
    const loud = createVoiceOrb();
    run(quiet, state, 1, 0);
    run(loud, state, 1, 0.2);
    return [key(quiet), key(loud)];
  };
  for (const state of ["listening", "assistant"] as const) {
    const [quiet, loud] = compare(state);
    expect(loud).not.toBe(quiet);
  }
});

it("shows the face only while the owner keeps it on", () => {
  const face = createVoiceOrb();
  const plain = createVoiceOrb();
  face.settle("assistant", true);
  plain.settle("assistant", false);
  expect(key(face)).not.toBe(key(plain));
});

it("comes to rest while muted and after an error, and only then", () => {
  for (const state of ["muted", "connected", "error"] as const) {
    const orb = createVoiceOrb();
    run(orb, "assistant", 1, 0.2);
    expect(orb.still("assistant", true)).toBe(false);
    run(orb, state, 3);
    expect(orb.still(state, true)).toBe(true);
    // A state that has just changed still has to be drawn.
    expect(orb.still(state === "error" ? "muted" : "error", true)).toBe(false);
    const shape = key(orb);
    run(orb, state, 1);
    expect(key(orb)).toBe(shape);
    run(orb, "listening", FRAME);
    expect(orb.still("listening", true)).toBe(false);
  }
});

it("rests only once the idle shape is reached", () => {
  const orb = createVoiceOrb();
  run(orb, "assistant", 1, 0.2);
  expect(orb.resting("off", true)).toBe(false);
  run(orb, "off", 3);
  expect(orb.resting("off", true)).toBe(true);
  expect(orb.still("off", true)).toBe(false);
  expect(orb.resting("listening", true)).toBe(false);
});

it("maps loudness to 0 to 1 and ignores noise and bad values", () => {
  expect(voiceLoudness(0.004)).toBe(0);
  expect(voiceLoudness(Number.NaN)).toBe(0);
  expect(voiceLoudness(0.05)).toBeGreaterThan(0.3);
  expect(voiceLoudness(0.2)).toBeGreaterThan(voiceLoudness(0.05));
  expect(voiceLoudness(5)).toBe(1);
});
