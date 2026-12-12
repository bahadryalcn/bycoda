import { expect, it } from "vitest";
import { joinTranscripts, splitForRecognition } from "./localVoiceSegments";

const RATE = 16000;
/** Loud everywhere except a short gap of silence at `gapAt` seconds. */
function speech(seconds: number, gaps: number[] = []) {
  const samples = new Int16Array(Math.round(seconds * RATE)).fill(3000);
  for (const at of gaps) samples.fill(0, Math.round(at * RATE), Math.round((at + 0.15) * RATE));
  return samples;
}

it("leaves audio within the recognizer limit whole", () => {
  const audio = speech(24);
  expect(splitForRecognition(audio, RATE)).toEqual([audio]);
});

it("splits long audio at the quietest moment before the limit, losing no sample", () => {
  const audio = speech(40, [22]);
  const parts = splitForRecognition(audio, RATE);
  expect(parts.length).toBe(2);
  expect(parts.reduce((sum, part) => sum + part.length, 0)).toBe(audio.length);
  // The cut falls inside the 22.0 to 22.15 s pause, not through a word.
  expect(parts[0].length).toBeGreaterThan(22 * RATE);
  expect(parts[0].length).toBeLessThan(22.15 * RATE);
  for (const part of parts) expect(part.length).toBeLessThanOrEqual(25.5 * RATE);
});

it("never leaves a sliver the recognizer would refuse", () => {
  const parts = splitForRecognition(speech(25.2), RATE);
  expect(parts.every((part) => part.length >= RATE * 0.5)).toBe(true);
  expect(parts.every((part) => part.length <= 25.5 * RATE)).toBe(true);
});

it("keeps a 120 s manual turn within the Host's 30 s audio limit", () => {
  const parts = splitForRecognition(speech(120), RATE);
  expect(parts.length).toBeGreaterThanOrEqual(5);
  for (const part of parts) expect(part.length).toBeLessThanOrEqual(30 * RATE);
});

it("joins the recognized words in order and takes the language of the longest text", () => {
  expect(
    joinTranscripts([
      { text: "Bugün hava", language: "tr", inferenceMs: 100 },
      { text: "", language: "en", inferenceMs: 20 },
      { text: "çok güzel ve sıcak", language: "tr", inferenceMs: 150 },
    ]),
  ).toEqual({ text: "Bugün hava çok güzel ve sıcak", language: "tr", inferenceMs: 270 });
});
