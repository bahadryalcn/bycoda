import { callInk } from "./voiceCallArtwork";
import { createCallMotion, type VoiceCallArt, type VoiceCallShape } from "./voiceCallMotion";

/**
 * The call orb: one field of particles that flows between shapes. Every state has a shape, and the
 * drawn position of a particle is the weighted mix of the shapes in play, so a change that comes
 * halfway through another one continues from where the particles are. Nothing is allocated while
 * it runs.
 */

const TURN = Math.PI * 2;
const DOTS = 520;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
/** Opacity steps. Particles of one step are filled together. */
const SHADES = 10;
/** Particles this highlighted take the state colour; the others keep the text ink. */
const TINTED = 0.2;
/** How far the light of the body reaches, in orb radii. The canvas ends at 1.25. */
const BODY_REACH = 1.24;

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

function placeShape(shape: VoiceCallShape, index: number, time: number, level: number) {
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

export function createVoiceOrb(face: boolean): VoiceCallArt {
  const { motion, shapes, weights, tone, now } = createCallMotion(face);
  const xs = new Float32Array(DOTS);
  const ys = new Float32Array(DOTS);
  const sizes = new Float32Array(DOTS);
  const shades = new Uint8Array(DOTS);

  /** A glass body: a lit centre, a clear middle, a thin rim and a halo that swells with the voice. */
  const paintBody = (context: CanvasRenderingContext2D, center: number, radius: number) => {
    const { level } = now;
    const solid = weights.rest + weights.listen + weights.speak + weights.think + weights.face;
    const strength = 0.3 + solid * 0.7;
    const reach = radius * BODY_REACH;
    const light = context.createRadialGradient(center, center, 0, center, center, reach);
    const stops: [number, number][] = [
      [0, 0.14 + level * 0.14],
      [0.4, 0.08 + level * 0.09],
      [0.66, 0.07 * solid + level * 0.07],
      [0.78, 0.15 * solid + level * 0.09],
      [0.84, 0.11 * solid + level * 0.08],
      [0.92, 0.03 * solid + level * 0.03],
      [1, 0],
    ];
    for (const [offset, alpha] of stops)
      light.addColorStop(offset, callInk(tone, Math.min(1, alpha)));
    context.globalAlpha = strength;
    context.fillStyle = light;
    context.fillRect(0, 0, center * 2, center * 2);
  };

  return {
    ...motion,
    paint(context, size, ink) {
      const center = size / 2;
      const radius = size * 0.4;
      paintBody(context, center, radius);
      for (let index = 0; index < DOTS; index++) {
        let x = 0;
        let y = 0;
        let depth = 0;
        let glow = 0;
        for (const shape of shapes) {
          const weight = weights[shape];
          if (!weight) continue;
          placeShape(shape, index, now.time, now.level);
          x += at.x * weight;
          y += at.y * weight;
          depth += at.depth * weight;
          glow += at.glow * weight;
        }
        xs[index] = center + x * radius;
        ys[index] = center - y * radius;
        sizes[index] = Math.max(0.45, size * (0.0022 + depth * 0.0028 + glow * 0.004));
        const alpha = clamp(0.16 + depth * 0.52 + glow * 0.5);
        shades[index] =
          Math.min(SHADES - 1, Math.floor(alpha * SHADES)) + (glow > TINTED ? SHADES : 0);
      }
      const quiet = callInk(ink);
      const lit = callInk(tone);
      for (let shade = 0; shade < SHADES * 2; shade++) {
        context.fillStyle = shade < SHADES ? quiet : lit;
        context.globalAlpha = ((shade % SHADES) + 1) / SHADES;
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
