import { CORE_RINGS, FLANK_RINGS, type CoreRing } from "./asciiMaskArt";
import { tempo } from "./calmSignal";
import { accentInk } from "./dotGrid";
import type { LiveBackgroundPalette, LiveBackgroundScene } from "./types";

/**
 * An AI core seen head on: a softly lit lens of dots inside concentric rings of ASCII marks.
 * Marks sit at exact polar positions and never move, so the rings stay perfectly round and
 * steady; rotation is a soft light travelling around each ring, alternating direction, and
 * the lens breathes slowly. Larger rings continue past the core and frame both flanks, while
 * everything behind the reading column is held back.
 */
const MAX_MARKS = 1500;
/** Radius of the whole core as a share of the pane's shorter side. */
const CORE_SHARE = 0.46;
const FLANK_GROWTH = 1.13;
/** Distance between marks along a ring, in CSS pixels. */
const SPACING = 11;
const FONT = 13;
const COMPACT_MAX_DIM = 240;
/** x, y, rest alpha, dot size (0 draws the glyph), ring index, turn (0-1), light weight. */
const STRIDE = 7;
/** Light around a ring, in turns: soft leading edge, then a long decay behind it. */
const LEAD = 0.07;
const DECAY = 5.5;
const BREATH_SECONDS = 12;
/** Multiplies the ring speeds: slower lights read as a still picture. */
const PACE = 1.8;
/** At rest the lights stay parked and dim, like a core on standby. */
const REST_LIGHT = 0.35;

const clamp01 = (value: number) => (value < 0 ? 0 : value > 1 ? 1 : value);
const smoothstep = (from: number, to: number, value: number) => {
  const t = clamp01((value - from) / (to - from));
  return t * t * (3 - 2 * t);
};

export function createAsciiMaskScene(palette: LiveBackgroundPalette): LiveBackgroundScene {
  let width = 0;
  let height = 0;
  let clock = 0;
  let font = "";
  let marks = new Float32Array(0);
  let chars: string[] = [];
  let rings: CoreRing[] = [];
  let heads = new Float32Array(0);
  const ink = accentInk(palette);

  /** Places every ring at a mark spacing; returns the number of marks inside the pane. */
  const layout = (scale: number): number => {
    const minDim = Math.min(width, height);
    const compact = Math.max(width, height) <= COMPACT_MAX_DIM;
    const radius = minDim * CORE_SHARE;
    const unit = compact ? 0.42 : Math.min(1.5, Math.max(0.8, radius / 368)) * scale;
    const spacing = SPACING * unit;
    const reading = Math.min(width * 0.28, 380);
    rings = CORE_RINGS.filter((ring) => !compact || !ring.fine);
    for (let r = FLANK_GROWTH, n = 0; r * radius < width / 2; r *= FLANK_GROWTH, n++) {
      rings.push({ ...FLANK_RINGS[n % FLANK_RINGS.length]!, radius: r });
    }
    heads = new Float32Array(rings.length);
    const data: number[] = [];
    const text: string[] = [];
    rings.forEach((ring, index) => {
      const r = ring.radius * radius;
      // Multiples of 8 keep the ring symmetric and every segment gap aligned on the axes.
      const around = (Math.PI * 2 * r) / spacing;
      const count = r < 1 ? 1 : ring.lens ? Math.round(around) : Math.round(around / 8) * 8;
      for (let k = 0; k < count; k++) {
        const turn = (k + 0.5) / count;
        if (ring.segments && Math.abs(((turn * ring.segments) % 1) - 0.5) > 0.4) continue;
        const x = width / 2 + Math.cos(turn * Math.PI * 2) * r;
        const y = height / 2 + Math.sin(turn * Math.PI * 2) * r;
        if (x < 2 || y < 2 || x > width - 2 || y > height - 2) continue;
        const side = compact
          ? 1
          : smoothstep(reading * 0.5, reading * 1.15, Math.abs(x - width / 2));
        const weight = 0.3 + 0.7 * side;
        // Ring dots stay visible in thumbnails; lens dots shrink fully or they would merge.
        const dot = ring.dot * (ring.lens ? unit : Math.max(unit, 0.6));
        data.push(x, y, ring.tone * weight, dot, index, turn, weight);
        text.push(ring.glyphs[k % ring.glyphs.length] ?? "");
        if (text.length > MAX_MARKS) return;
      }
    });
    marks = Float32Array.from(data);
    chars = text;
    font = `${Math.max(4, FONT * unit)}px ${palette.monoFont}`;
    return text.length;
  };

  return {
    resize(nextWidth, nextHeight) {
      width = Math.max(0, nextWidth);
      height = Math.max(0, nextHeight);
      clock = 0;
      marks = new Float32Array(0);
      chars = [];
      if (width < 2 || height < 2) return;
      let scale = 1;
      while (layout(scale) > MAX_MARKS) scale *= 1.1;
    },
    draw(ctx, _time, delta, signal) {
      ctx.clearRect(0, 0, width, height);
      if (!chars.length) return;
      const presence = clamp01(signal.presence);
      const energy = clamp01(signal.energy ?? 0);
      const dt = Number.isFinite(delta) ? Math.max(0, Math.min(delta, 0.1)) : 0;
      // Integrated from presence, so a pause parks the lights instead of making them jump.
      clock += dt * PACE * tempo(presence) * (1 + 0.2 * energy);
      const breath = 0.5 - 0.5 * Math.cos((clock / BREATH_SECONDS) * Math.PI * 2);
      const level = (REST_LIGHT + (1 - REST_LIGHT) * presence) * ink.gain;
      rings.forEach((ring, index) => {
        heads[index] = 1 + index * 0.381966 + clock * ring.speed;
      });
      ctx.font = font;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (let pass = 0; pass < 2; pass++) {
        const lit = pass === 1;
        ctx.fillStyle = lit ? ink.color : palette.content;
        for (let c = 0, i = 0; c < chars.length; c++, i += STRIDE) {
          const index = marks[i + 4]!;
          const ring = rings[index]!;
          let alpha: number;
          if (ring.lens) {
            if (!lit) continue;
            // The lens stays recognisable on standby, unlike the lights that only travel.
            alpha = marks[i + 2]! * (0.35 + 0.65 * level) * (0.7 + 0.45 * breath);
          } else if (lit) {
            const direction = ring.speed < 0 ? -1 : 1;
            let behind = (heads[index]! - marks[i + 5]!) * direction;
            behind -= Math.floor(behind);
            const light = smoothstep(0, LEAD, behind) * Math.exp(-DECAY * behind);
            alpha = light * level * marks[i + 6]! * ring.light;
          } else {
            alpha = marks[i + 2]!;
          }
          if (alpha < 0.008) continue;
          ctx.globalAlpha = alpha > 1 ? 1 : alpha;
          const size = marks[i + 3]!;
          if (size > 0) ctx.fillRect(marks[i]! - size / 2, marks[i + 1]! - size / 2, size, size);
          else ctx.fillText(chars[c]!, marks[i]!, marks[i + 1]!);
        }
      }
      ctx.globalAlpha = 1;
    },
  };
}
