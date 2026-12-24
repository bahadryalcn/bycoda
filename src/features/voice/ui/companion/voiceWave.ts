import { callInk } from "./voiceCallArtwork";
import { createCallMotion, type VoiceCallArt, type VoiceCallShape } from "./voiceCallMotion";

/**
 * The call wave: one row of fine upright lines whose lengths follow the voice. Every state has a
 * shape, and a line is drawn at the weighted mix of the shapes in play, so a change that comes
 * halfway through another one continues from where the lines are. Nothing is allocated per state.
 */

const LINES = 44;
/** Half the width and the height unit of the wave, in canvas sides. */
const REACH = 0.46;
const RISE = 0.36;
/** Share of a line's slot that is drawn, and the narrowest slot that still reads as lines. */
const WEIGHT = 0.42;
const MIN_SLOT = 3.5;

const fraction = (value: number) => value - Math.floor(value);
const clamp = (value: number) => Math.max(0, Math.min(1, value));

/** The line being placed: its middle (down is positive), half its length and its highlight. */
const at = { x: 0, y: 0, half: 0, glow: 0 };

function place(x: number, y: number, half: number, glow: number) {
  at.x = x;
  at.y = y;
  at.half = half;
  at.glow = glow;
}

/** A soft pulse around `distance` 0 that is gone at `width`. */
function pulse(distance: number, width: number) {
  const near = clamp(1 - Math.abs(distance) / width);
  return near * near * (3 - 2 * near);
}

function placeShape(shape: VoiceCallShape, index: number, time: number, level: number) {
  const x = ((index + 0.5) / LINES) * 2 - 1;
  const round = Math.sqrt(1 - x * x);
  switch (shape) {
    // A calm lens with a slow sheen passing over it.
    case "rest": {
      const sheen = Math.max(0, Math.sin(x * 2.2 - time * 0.9));
      place(x, 0, round * (0.3 + 0.08 * Math.sin(x * 3.2 + time * 0.8)), sheen * sheen * 0.45);
      return;
    }
    // Attentive: a ribbon that turns and widens with the owner's voice.
    case "listen": {
      const voice = Math.sin(x * 7.5 - time * 2.6);
      place(
        x,
        round * Math.sin(x * 4.2 + time * 2.1) * (0.1 + level * 0.22),
        round * (0.26 + level * 0.3 + (0.1 + level * 0.26) * voice),
        (0.5 + voice / 2) * (0.35 + level * 0.6),
      );
      return;
    }
    // One pulse travels in reading direction, over and over.
    case "think": {
      const near = pulse(fraction((x + 1) / 2 - time * 0.45) - 0.5, 0.26);
      place(x, 0, round * (0.18 + 0.6 * near), near);
      return;
    }
    // Pulses leave the middle while connecting and gather there again while reconnecting.
    case "connect":
    case "reconnect": {
      const run = shape === "connect" ? -time : time;
      const near = pulse(fraction(Math.abs(x) + run * 0.6) - 0.5, 0.3);
      place(x, 0, round * (0.07 + 0.3 * near), near * 0.9);
      return;
    }
    // The reply swings evenly around the middle, as far as the voice is loud.
    case "speak":
    case "face": {
      const slow = 0.5 + 0.5 * Math.sin(x * 6 + time * 4);
      const quick = 0.5 + 0.5 * Math.sin(x * 13 - time * 6.1);
      place(
        x,
        0,
        round * (0.26 + level * 0.2 + (0.12 + level * 0.5) * (slow * 0.65 + quick * 0.35)),
        0.25 + slow * (0.15 + level * 0.6),
      );
      return;
    }

    // A still row of points.
    case "muted":
      place(x, 0, 0, 0);
      return;
    // A line that broke in the middle.
    case "error":
      place(x, 0, Math.abs(x) < 0.13 ? 0 : round * 0.12, 0);
      return;
  }
}

export function createVoiceWave(): VoiceCallArt {
  const { motion, shapes, weights, tone, now } = createCallMotion();
  const shade: [number, number, number] = [128, 128, 128];
  return {
    ...motion,
    paint(context, size, ink) {
      const slot = (size * REACH * 2) / LINES;
      // A very small canvas has no room for every line, so it draws fewer and wider ones.
      const every = Math.max(1, Math.ceil(MIN_SLOT / slot));
      const width = slot * every * WEIGHT;
      for (let index = every >> 1; index < LINES; index += every) {
        let x = 0;
        let y = 0;
        let half = 0;
        let glow = 0;
        for (const shape of shapes) {
          const weight = weights[shape];
          if (!weight) continue;
          placeShape(shape, index, now.time, now.level);
          x += at.x * weight;
          y += at.y * weight;
          half += at.half * weight;
          glow += at.glow * weight;
        }
        for (let channel = 0; channel < 3; channel++)
          shade[channel] =
            tone[channel]! + (ink[channel]! - tone[channel]!) * (0.1 + clamp(glow) * 0.4);
        // Lines fade toward both ends of the row.
        const alpha = 0.45 + 0.55 * Math.max(clamp(glow), 0.6 * Math.sqrt(Math.max(0, 1 - x * x)));
        const reach = Math.max(width / 2, half * RISE * size);
        context.fillStyle = callInk(shade, alpha);
        context.beginPath();
        context.roundRect(
          size / 2 + x * REACH * size - width / 2,
          size / 2 + y * RISE * size - reach,
          width,
          reach * 2,
          width / 2,
        );
        context.fill();
      }
    },
  };
}
