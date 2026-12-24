/** Colour stops of the effort scale, from calm to hot. */
export const EFFORT_HEAT_STOPS = 6;

const HEAT: Record<string, number> = {
  none: 0,
  minimal: 0,
  low: 1,
  medium: 2,
  high: 3,
  xhigh: 4,
  "extra-high": 4,
  max: 5,
};

/**
 * Colour stop of one reasoning level. A known level has the same colour on every model; a level
 * the app has not seen before takes the colour of its place on the scale.
 */
export function effortHeat(value: string, index: number, count: number): number {
  const known = HEAT[value.toLowerCase()];
  if (known !== undefined) return known;
  return 1 + Math.round((index / Math.max(1, count - 1)) * (EFFORT_HEAT_STOPS - 2));
}

/** The level under a pointer at `fraction` (0 to 1) of a scale with `count` levels. */
export function effortStepAt(fraction: number, count: number): number {
  return Math.min(count - 1, Math.max(0, Math.floor(fraction * count)));
}
