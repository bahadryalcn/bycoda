/** One concentric ring of the AI core drawn by `asciiMask.ts`. */
export type CoreRing = {
  /** Radius as a share of the core's radius. */
  radius: number;
  /** ASCII marks repeated around the ring; empty for a ring of dots. */
  glyphs: string;
  /** Dot size in CSS pixels; 0 draws the glyphs. */
  dot: number;
  /** Alpha at rest. */
  tone: number;
  /** Peak alpha the travelling light adds. */
  light: number;
  /** Turns per second; the sign is the direction. */
  speed: number;
  /** Splits the ring into this many arcs with gaps between them. */
  segments?: number;
  /** The lens has no travelling light: it breathes as a whole. */
  lens?: boolean;
  /** Left out of small thumbnails, where neighbouring rings would merge. */
  fine?: boolean;
};

const lens = (radius: number, dot: number, tone: number, fine = true): CoreRing => ({
  radius,
  glyphs: "",
  dot,
  tone,
  light: 0,
  speed: 0,
  lens: true,
  fine,
});

export const CORE_RINGS: readonly CoreRing[] = [
  lens(0, 5.4, 1, false),
  lens(0.032, 5, 1),
  lens(0.064, 4.4, 0.95),
  lens(0.096, 3.7, 0.85, false),
  lens(0.128, 3, 0.72),
  lens(0.16, 2.4, 0.58),
  lens(0.192, 1.8, 0.45, false),
  { radius: 0.27, glyphs: "o", dot: 0, tone: 0.55, light: 0.8, speed: 0.045 },
  { radius: 0.38, glyphs: "", dot: 1.8, tone: 0.4, light: 0.7, speed: -0.035, fine: true },
  { radius: 0.5, glyphs: "01", dot: 0, tone: 0.42, light: 0.85, speed: 0.03, segments: 4 },
  { radius: 0.62, glyphs: "", dot: 1.9, tone: 0.42, light: 0.7, speed: -0.028, fine: true },
  { radius: 0.8, glyphs: "+", dot: 0, tone: 0.5, light: 0.9, speed: 0.026 },
  { radius: 0.9, glyphs: "", dot: 2.2, tone: 0.5, light: 0.8, speed: -0.024, fine: true },
  { radius: 1, glyphs: "", dot: 2.8, tone: 0.6, light: 0.9, speed: -0.022 },
];

/** Repeated outward at a growing radius until the pane's sides are framed. */
export const FLANK_RINGS: readonly CoreRing[] = [
  { radius: 1, glyphs: "01", dot: 0, tone: 0.5, light: 0.9, speed: 0.02, segments: 8 },
  { radius: 1, glyphs: "", dot: 2.8, tone: 0.55, light: 0.9, speed: -0.018 },
  { radius: 1, glyphs: "+", dot: 0, tone: 0.48, light: 0.9, speed: 0.016 },
  { radius: 1, glyphs: "", dot: 2.2, tone: 0.5, light: 0.8, speed: -0.015 },
];
