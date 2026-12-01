import type { VoiceCallArtworkState } from "./voiceCallArtwork";

/**
 * The call orb: one field of particles that flows between shapes. Every state has a shape, and the
 * drawn position of a particle is the weighted mix of the shapes in play, so a change that comes
 * halfway through another one continues from where the particles are. Nothing is allocated while
 * it runs.
 */
type Shape =
  | "rest"
  | "listen"
  | "transcribe"
  | "think"
  | "connect"
  | "reconnect"
  | "act"
  | "speak"
  | "face"
  | "muted"
  | "error";

const TURN = Math.PI * 2;
const DOTS = 320;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
/** Seconds for about two thirds of a shape change. */
const MORPH = 0.16;
/** The level rises quickly with a syllable and falls softly after it. */
const ATTACK = 0.045;
const RELEASE = 0.16;
/** Opacity steps. Particles of one step are filled together. */
const SHADES = 10;

const EYE_DOTS = 26;
const MOUTH_DOTS = 76;
const FACE_DOTS = EYE_DOTS * 2 + MOUTH_DOTS;

const fraction = (value: number) => value - Math.floor(value);
const clamp = (value: number) => Math.max(0, Math.min(1, value));

const POINTS = Array.from({ length: DOTS }, (_, index) => {
  const y = 1 - (2 * (index + 0.5)) / DOTS;
  return {
    y,
    ring: Math.sqrt(1 - y * y),
    angle: GOLDEN_ANGLE * index,
    seed: fraction(Math.sin(index * 46.13) * 45781.47),
  };
});

/** RMS loudness (speech is mostly below 0.2) as the 0 to 1 amount the orb moves by. */
export function voiceLoudness(rms: number) {
  if (!Number.isFinite(rms)) return 0;
  return clamp(Math.sqrt(Math.max(0, rms - 0.006) * 4.5));
}

/** The shape of a state. `face` is the owner's choice to see a face while the assistant speaks. */
function orbShape(state: VoiceCallArtworkState, face: boolean): Shape {
  switch (state) {
    case "listening":
    case "user":
      return "listen";
    case "transcribing":
      return "transcribe";
    case "thinking":
      return "think";
    case "acting":
      return "act";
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

/** The particle being placed: position in orb radii, depth toward the viewer and highlight. */
const at = { x: 0, y: 0, depth: 0, glow: 0 };

/** Places a point of the 3D field, seen slightly from above. */
function place(x: number, y: number, z: number, tilt: number, glow: number) {
  const sin = Math.sin(tilt);
  const cos = Math.cos(tilt);
  at.x = x;
  at.y = y * cos - z * sin;
  at.depth = clamp((1 + y * sin + z * cos) / 2);
  at.glow = glow;
}

/** A head outline, two eyes that blink and a mouth that opens with the voice. */
function placeFace(index: number, time: number, level: number) {
  const point = POINTS[index]!;
  const swayX = Math.sin(time * 0.7) * 0.03;
  const swayY = Math.sin(time * 0.9) * 0.02 + level * 0.02;
  if (index < EYE_DOTS * 2) {
    const side = index < EYE_DOTS ? -1 : 1;
    const step = index % EYE_DOTS;
    const reach = Math.sqrt((step + 0.5) / EYE_DOTS);
    const blink = fraction(time / 4.3) * 4.3;
    const open = blink < 0.18 ? 1 - 0.9 * Math.sin((Math.PI * blink) / 0.18) : 1;
    at.x = side * 0.32 + swayX * 1.6 + Math.cos(point.angle) * reach * 0.075;
    at.y = 0.2 + swayY * 1.6 + Math.sin(point.angle) * reach * 0.145 * open;
    at.depth = 0.95;
    at.glow = 0.5;
  } else if (index < FACE_DOTS) {
    const angle = ((index - EYE_DOTS * 2) / MOUTH_DOTS) * TURN;
    const x = Math.cos(angle);
    const smile = 0.1 * (1 - x * x);
    at.x = x * (0.33 - level * 0.07) + swayX * 1.4;
    at.y = -0.3 - smile + swayY * 1.4 + Math.sin(angle) * (0.014 + level * 0.19);
    at.depth = 0.9;
    at.glow = 0.3 + level * 0.3;
  } else {
    const reach = 0.86 + 0.14 * Math.sqrt(point.seed) + level * 0.03;
    const angle = point.angle + time * 0.06;
    at.x = Math.cos(angle) * reach + swayX;
    at.y = Math.sin(angle) * reach + swayY;
    at.depth = 0.2 + point.seed * 0.3;
    at.glow = 0;
  }
}

function placeShape(shape: Shape, index: number, time: number, level: number) {
  const point = POINTS[index]!;
  switch (shape) {
    case "rest": {
      const size = 0.97 + 0.02 * Math.sin(time * 1.1);
      const angle = point.angle + time * 0.14;
      place(
        Math.cos(angle) * point.ring * size,
        point.y * size,
        Math.sin(angle) * point.ring * size,
        0.31,
        0,
      );
      return;
    }
    // Attentive: ripples run down the sphere, and the owner's voice makes them deeper.
    case "listen": {
      const wave = Math.sin(point.y * 7 + time * 5);
      const size = 0.95 + 0.018 * wave + level * (0.08 + 0.075 * wave);
      const angle = point.angle + time * 0.3;
      place(
        Math.cos(angle) * point.ring * size,
        point.y * size,
        Math.sin(angle) * point.ring * size,
        0.31,
        clamp(wave) * (0.12 + level * 0.75),
      );
      return;
    }
    // The heard words are read: a line of light passes over a flatter sphere.
    case "transcribe": {
      const angle = point.angle + time * 0.5;
      const y = point.y * 0.62 + Math.sin(angle * 1.6 + time * 3.5) * 0.08;
      const scan = Math.sin(time * 3.3) * 0.55;
      place(
        Math.cos(angle) * point.ring,
        y,
        Math.sin(angle) * point.ring,
        0.31,
        clamp(1 - Math.abs(y - scan) * 8) ** 2,
      );
      return;
    }
    // Four crossing orbits, each with its own runner.
    case "think": {
      const orbit = index % 4;
      const progress = Math.floor(index / 4) / (DOTS / 4);
      const size = 0.72 + orbit * 0.08;
      const angle = progress * TURN;
      const lean = 0.35 + orbit * 0.65;
      const turn = time * 0.25 + orbit * GOLDEN_ANGLE;
      const x = Math.cos(angle) * size;
      const flat = Math.sin(angle) * Math.cos(lean) * size;
      const lag = fraction(progress - time * 0.5 - orbit * 0.27);
      place(
        x * Math.cos(turn) + flat * Math.sin(turn),
        Math.sin(angle) * Math.sin(lean) * size,
        flat * Math.cos(turn) - x * Math.sin(turn),
        0.31,
        clamp(1 - Math.min(lag, 1 - lag) * 11) ** 2,
      );
      return;
    }
    // One ring gathers a signal. Reconnecting leaves it open and runs the other way.
    case "connect":
    case "reconnect": {
      const back = shape === "reconnect";
      const progress = index / DOTS;
      const angle = (back ? 0.12 + progress * 0.76 : progress) * TURN + time * (back ? -0.5 : 0.2);
      const size = 0.82 + (point.seed - 0.5) * 0.12 + 0.02 * Math.sin(time * 2);
      const lag = fraction(back ? time * 0.45 - progress : progress - time * 0.45);
      place(
        Math.cos(angle) * size,
        (point.seed - 0.5) * 0.12,
        Math.sin(angle) * size,
        back ? 1.15 : 0.95,
        clamp(1 - lag * 4),
      );
      return;
    }
    // Work in progress: three rings turn against each other like gears.
    case "act": {
      const gear = index % 3;
      const y = (gear - 1) * 0.5;
      const progress = Math.floor(index / 3) / Math.ceil(DOTS / 3);
      const spin = time * (gear === 1 ? -0.9 : 0.9);
      const tooth = Math.floor(progress * 12) % 2 ? 0.06 : 0;
      const size = Math.sqrt(1 - y * y) * 0.86 + tooth;
      const angle = progress * TURN + spin;
      place(Math.cos(angle) * size, y, Math.sin(angle) * size, 0.42, tooth ? 0.45 : 0);
      return;
    }
    // Speaking without a face: five bands swing as far as the voice is loud.
    case "speak": {
      const band = index % 5;
      const angle = (Math.floor(index / 5) / (DOTS / 5)) * TURN + time * 0.5;
      const swing = Math.sin(angle * 3 + time * 5 + band * 0.55);
      const y = (band - 2) * 0.3 + swing * (0.03 + level * 0.15);
      const ring = Math.sqrt(Math.max(0, 1 - y * y));
      place(
        Math.cos(angle) * ring,
        y,
        Math.sin(angle) * ring,
        0.31,
        clamp(swing) * (0.2 + level * 0.6),
      );
      return;
    }
    case "face":
      placeFace(index, time, level);
      return;
    // At rest like a closed lid: a thin, still lens.
    case "muted":
      place(
        Math.cos(point.angle) * point.ring,
        point.y * 0.1,
        Math.sin(point.angle) * point.ring,
        0.12,
        0,
      );
      at.depth *= 0.75;
      return;
    // Two halves that no longer meet.
    case "error": {
      const half = point.y > 0 ? 1 : -1;
      place(
        Math.cos(point.angle) * point.ring * 0.9 + half * 0.09,
        point.y * 0.82 + half * 0.1,
        Math.sin(point.angle) * point.ring * 0.9,
        0.31,
        0,
      );
      at.depth *= 0.8;
      return;
    }
  }
}

export type VoiceOrb = {
  /** Advances by `seconds` toward `state`. `rms` is the loudness of whoever is speaking. */
  step(seconds: number, state: VoiceCallArtworkState, rms: number, face: boolean): void;
  /** Goes straight to the still picture of `state`, for reduced motion and the first frame. */
  settle(state: VoiceCallArtworkState, face: boolean): void;
  /** Whether the shape of `state` is reached and does not move, so the frame loop can stop. */
  still(state: VoiceCallArtworkState, face: boolean): boolean;
  /** Whether only the slow drift of the idle shape is left, so fewer frames look the same. */
  resting(state: VoiceCallArtworkState, face: boolean): boolean;
  paint(context: CanvasRenderingContext2D, size: number, ink: string): void;
};

export function createVoiceOrb(): VoiceOrb {
  const weights: Record<Shape, number> = {
    rest: 1,
    listen: 0,
    transcribe: 0,
    think: 0,
    connect: 0,
    reconnect: 0,
    act: 0,
    speak: 0,
    face: 0,
    muted: 0,
    error: 0,
  };
  const shapes = Object.keys(weights) as Shape[];
  const xs = new Float32Array(DOTS);
  const ys = new Float32Array(DOTS);
  const sizes = new Float32Array(DOTS);
  const shades = new Uint8Array(DOTS);
  let target: Shape = "rest";
  let time = 2.4;
  let level = 0;
  // `target` belongs to the last step, so a state that has just changed is not reached yet.
  const reached = (state: VoiceCallArtworkState, face: boolean) =>
    orbShape(state, face) === target && weights[target] === 1 && level === 0;

  return {
    step(seconds, state, rms, face) {
      target = orbShape(state, face);
      time += seconds;
      const loudness = voiceLoudness(rms);
      level +=
        (loudness - level) * (1 - Math.exp(-seconds / (loudness > level ? ATTACK : RELEASE)));
      if (level < 0.002) level = 0;
      const pull = 1 - Math.exp(-seconds / MORPH);
      let total = 0;
      for (const shape of shapes) {
        weights[shape] += ((shape === target ? 1 : 0) - weights[shape]) * pull;
        if (weights[shape] < 0.002) weights[shape] = 0;
        total += weights[shape];
      }
      for (const shape of shapes) weights[shape] /= total;
    },
    settle(state, face) {
      target = orbShape(state, face);
      for (const shape of shapes) weights[shape] = shape === target ? 1 : 0;
      time = 2.4;
      level = 0;
    },
    still: (state, face) => reached(state, face) && (target === "muted" || target === "error"),
    resting: (state, face) => reached(state, face) && target === "rest",
    paint(context, size, ink) {
      const center = size / 2;
      const radius = size * 0.4;
      for (let index = 0; index < DOTS; index++) {
        let x = 0;
        let y = 0;
        let depth = 0;
        let glow = 0;
        for (const shape of shapes) {
          const weight = weights[shape];
          if (!weight) continue;
          placeShape(shape, index, time, level);
          x += at.x * weight;
          y += at.y * weight;
          depth += at.depth * weight;
          glow += at.glow * weight;
        }
        xs[index] = center + x * radius;
        ys[index] = center - y * radius;
        sizes[index] = Math.max(0.52, size * (0.0032 + depth * 0.0034 + glow * 0.0042));
        const alpha = clamp(0.16 + depth * 0.52 + glow * 0.5);
        shades[index] = Math.min(SHADES - 1, Math.floor(alpha * SHADES));
      }
      context.fillStyle = ink;
      for (let shade = 0; shade < SHADES; shade++) {
        context.globalAlpha = (shade + 1) / SHADES;
        context.beginPath();
        for (let index = 0; index < DOTS; index++) {
          if (shades[index] !== shade) continue;
          const dot = sizes[index]!;
          context.moveTo(xs[index]! + dot, ys[index]!);
          context.arc(xs[index]!, ys[index]!, dot, 0, TURN);
        }
        context.fill();
      }
      context.globalAlpha = 1;
    },
  };
}
