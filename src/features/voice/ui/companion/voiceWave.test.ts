import { expect, it } from "vitest";
import type { VoiceCallArtworkState } from "./voiceCallArtwork";
import { voiceLoudness, type VoiceCallArt } from "./voiceCallMotion";
import { createVoiceWave } from "./voiceWave";

const SIZE = 420;
const FRAME = 1 / 60;
type Line = { x: number; y: number; width: number; height: number };

function lines(wave: VoiceCallArt, size = SIZE) {
  const drawn: Line[] = [];
  wave.paint(
    {
      beginPath() {},
      fill() {},
      roundRect: (x: number, y: number, width: number, height: number) =>
        drawn.push({ x, y, width, height }),
    } as unknown as CanvasRenderingContext2D,
    size,
    [0, 0, 0],
  );
  return drawn;
}
function run(
  wave: VoiceCallArt,
  state: VoiceCallArtworkState,
  seconds: number,
  rms = 0,
  each: () => void = () => {},
) {
  for (let elapsed = 0; elapsed < seconds; elapsed += FRAME) {
    wave.step(FRAME, state, rms);
    each();
  }
}
const key = (wave: VoiceCallArt) => JSON.stringify(lines(wave));
const tallest = (wave: VoiceCallArt) => Math.max(...lines(wave).map((line) => line.height));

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
    const wave = createVoiceWave();
    wave.settle(state);
    const shape = key(wave);
    run(wave, state, 4, 1, () => {
      let gap = Infinity;
      for (const { x, y, width, height } of lines(wave))
        gap = Math.min(gap, x, y, SIZE - x - width, SIZE - y - height);
      expect(gap).toBeGreaterThan(0);
    });
    return shape;
  });
  expect(new Set(shapes).size).toBe(states.length);
});

it("flows between shapes, also when the state changes during a change", () => {
  const wave = createVoiceWave();
  run(wave, "listening", 1);
  let previous = lines(wave);
  for (const state of ["assistant", "thinking", "muted", "listening"] as const)
    run(wave, state, 0.1, 0, () => {
      const next = lines(wave);
      next.forEach((line, index) => {
        expect(Math.abs(line.x - previous[index]!.x)).toBeLessThan(SIZE * 0.1);
        expect(Math.abs(line.height - previous[index]!.height)).toBeLessThan(SIZE * 0.12);
      });
      previous = next;
    });
});

it("grows with the real level while the owner or the assistant speaks", () => {
  for (const state of ["listening", "assistant"] as const) {
    const quiet = createVoiceWave();
    const loud = createVoiceWave();
    run(quiet, state, 1, 0);
    run(loud, state, 1, 0.2);
    expect(tallest(loud)).toBeGreaterThan(tallest(quiet) * 1.4);
  }
});

it("draws fewer lines on a small canvas, so they never run together", () => {
  const wave = createVoiceWave();
  wave.settle("listening");
  const small = lines(wave, 84);
  expect(small.length).toBeLessThan(lines(wave).length);
  for (let index = 1; index < small.length; index++)
    expect(small[index]!.x - small[index - 1]!.x - small[index]!.width).toBeGreaterThan(1.5);
});

it("comes to rest while muted and after an error, and only then", () => {
  for (const state of ["muted", "connected", "error"] as const) {
    const wave = createVoiceWave();
    run(wave, "assistant", 1, 0.2);
    expect(wave.still("assistant")).toBe(false);
    run(wave, state, 3);
    expect(wave.still(state)).toBe(true);
    // A state that has just changed still has to be drawn.
    expect(wave.still(state === "error" ? "muted" : "error")).toBe(false);
    const shape = key(wave);
    run(wave, state, 1);
    expect(key(wave)).toBe(shape);
    run(wave, "listening", FRAME);
    expect(wave.still("listening")).toBe(false);
  }
});

it("rests only once the idle shape is reached", () => {
  const wave = createVoiceWave();
  run(wave, "assistant", 1, 0.2);
  expect(wave.resting("off")).toBe(false);
  run(wave, "off", 3);
  expect(wave.resting("off")).toBe(true);
  expect(wave.still("off")).toBe(false);
  expect(wave.resting("listening")).toBe(false);
});

it("maps loudness to 0 to 1 and ignores noise and bad values", () => {
  expect(voiceLoudness(0.004)).toBe(0);
  expect(voiceLoudness(Number.NaN)).toBe(0);
  expect(voiceLoudness(0.05)).toBeGreaterThan(0.3);
  expect(voiceLoudness(0.2)).toBeGreaterThan(voiceLoudness(0.05));
  expect(voiceLoudness(5)).toBe(1);
});

it("reaches the new state colour before it stops painting", () => {
  const wave = createVoiceWave();
  wave.tint([90, 140, 220]);
  run(wave, "muted", 3);
  expect(wave.still("muted")).toBe(true);
  wave.tint([200, 60, 60]);
  expect(wave.still("muted")).toBe(false);
  run(wave, "muted", 3);
  expect(wave.still("muted")).toBe(true);
});
