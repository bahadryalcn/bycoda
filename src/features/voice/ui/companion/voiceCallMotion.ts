import type { VoiceCallArtworkState, VoiceCallRgb } from "./voiceCallArtwork";

export type VoiceCallShape =
  | "rest"
  | "listen"
  | "think"
  | "connect"
  | "reconnect"
  | "speak"
  | "face"
  | "muted"
  | "error";

/** Seconds for about two thirds of a shape change. */
const MORPH = 0.16;
/** The level rises quickly with a syllable and falls softly after it. */
const ATTACK = 0.045;
const RELEASE = 0.16;
const RESTING_TIME = 2.4;

const clamp = (value: number) => Math.max(0, Math.min(1, value));

/** RMS loudness (speech is mostly below 0.2) as the 0 to 1 amount the call art moves by. */
export function voiceLoudness(rms: number) {
  if (!Number.isFinite(rms)) return 0;
  return clamp(Math.sqrt(Math.max(0, rms - 0.006) * 4.5));
}

function shapeOf(state: VoiceCallArtworkState, face: boolean): VoiceCallShape {
  switch (state) {
    case "listening":
    case "user":
      return "listen";
    case "thinking":
      return "think";
    case "connecting":
      return "connect";
    case "reconnecting":
      return "reconnect";
    case "assistant":
      return face ? "face" : "speak";
    // A live call with the microphone off looks the same as a paused one.
    case "connected":
    case "muted":
      return "muted";
    case "error":
      return "error";
    default:
      return "rest";
  }
}

/** A drawable call art: the wave or the orb. */
export type VoiceCallArt = {
  /** The colour of the art. It flows there with the next steps, or at once when `now` is set. */
  tint(tone: VoiceCallRgb, now?: boolean): void;
  /** Advances by `seconds` toward `state`. `rms` is the loudness of whoever is speaking. */
  step(seconds: number, state: VoiceCallArtworkState, rms: number): void;
  /** Goes straight to the still picture of `state`, for reduced motion and the first frame. */
  settle(state: VoiceCallArtworkState): void;
  /** Whether the shape of `state` is reached and does not move, so the frame loop can stop. */
  still(state: VoiceCallArtworkState): boolean;
  /** Whether only the slow drift of the idle shape is left, so fewer frames look the same. */
  resting(state: VoiceCallArtworkState): boolean;
  /** Draws a square of `size` pixels in the current colour and the text `ink`. */
  paint(context: CanvasRenderingContext2D, size: number, ink: VoiceCallRgb): void;
};

/**
 * What every call art shares: how much of each shape is in play, the level, the colour and the
 * clock. An art draws the weighted mix of its shapes, so a change that comes halfway through
 * another one continues from what is on screen. `face` shows a face while the assistant speaks.
 */
export function createCallMotion(face = false) {
  const weights: Record<VoiceCallShape, number> = {
    rest: 1,
    listen: 0,
    think: 0,
    connect: 0,
    reconnect: 0,
    speak: 0,
    face: 0,
    muted: 0,
    error: 0,
  };
  const shapes = Object.keys(weights) as VoiceCallShape[];
  const tone: [number, number, number] = [128, 128, 128];
  const now = { time: RESTING_TIME, level: 0 };
  let toneTarget: VoiceCallRgb = [128, 128, 128];
  let target: VoiceCallShape = "rest";
  // `target` belongs to the last step, so a state that has just changed is not reached yet.
  const reached = (state: VoiceCallArtworkState) =>
    shapeOf(state, face) === target &&
    weights[target] === 1 &&
    now.level === 0 &&
    tone.every((channel, index) => channel === toneTarget[index]);

  const motion: Omit<VoiceCallArt, "paint"> = {
    tint(next, atOnce = false) {
      toneTarget = next;
      if (atOnce) for (let index = 0; index < 3; index++) tone[index] = next[index]!;
    },
    step(seconds, state, rms) {
      target = shapeOf(state, face);
      now.time += seconds;
      const loudness = voiceLoudness(rms);
      now.level +=
        (loudness - now.level) *
        (1 - Math.exp(-seconds / (loudness > now.level ? ATTACK : RELEASE)));
      if (now.level < 0.002) now.level = 0;
      const pull = 1 - Math.exp(-seconds / MORPH);
      for (let index = 0; index < 3; index++) {
        const goal = toneTarget[index]!;
        const next = tone[index]! + (goal - tone[index]!) * pull;
        tone[index] = Math.abs(goal - next) < 0.5 ? goal : next;
      }
      let total = 0;
      for (const shape of shapes) {
        weights[shape] += ((shape === target ? 1 : 0) - weights[shape]) * pull;
        if (weights[shape] < 0.002) weights[shape] = 0;
        total += weights[shape];
      }
      for (const shape of shapes) weights[shape] /= total;
    },
    settle(state) {
      target = shapeOf(state, face);
      for (const shape of shapes) weights[shape] = shape === target ? 1 : 0;
      for (let index = 0; index < 3; index++) tone[index] = toneTarget[index]!;
      now.time = RESTING_TIME;
      now.level = 0;
    },
    still: (state) => reached(state) && (target === "muted" || target === "error"),
    resting: (state) => reached(state) && target === "rest",
  };
  return { motion, shapes, weights, tone, now };
}
