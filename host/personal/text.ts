import { truncateCodeUnits, truncateGraphemes } from "@bycoda/core/text";

/** One grapheme can hold any number of combining marks, so the code units are limited as well. */
export const shorten = (text: string, max: number) =>
  truncateGraphemes(truncateCodeUnits(text, max * 4), max);
