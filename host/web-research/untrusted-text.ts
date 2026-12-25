import { truncateCodeUnits, truncateGraphemes } from "../../src/shared/lib/text/truncate";

/**
 * Characters a reader cannot see but a model can: zero-width marks, bidirectional overrides and
 * Unicode tags. The joiners U+200C and U+200D stay, because Persian text and emoji need them.
 */
const INVISIBLE =
  /[\u00AD\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]/gu;
/** Every control character except line feed and tab. */
const CONTROL = /[^\P{Cc}\n\t]/gu;

export const stripUnsafeCharacters = (text: string): string =>
  text.replace(/\r/g, "").replace(CONTROL, " ").replace(INVISIBLE, "");

/**
 * Keeps at most `maxGraphemes` visible characters and `maxUnits` UTF-16 units. The second limit
 * matters because one visible character can carry any number of combining marks.
 */
export const boundText = (text: string, maxGraphemes: number, maxUnits: number): string =>
  truncateGraphemes(truncateCodeUnits(text, maxUnits), maxGraphemes, "");
