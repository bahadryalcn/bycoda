import type { ClipOptions } from "../../../src/features/social/model/publishingKit";
import { replaceControlCharacters } from "../../../src/shared/lib/controlCharacters";
import { CLIP_FORMATS } from "./clip-ffmpeg";
import type { ClipSegment, TranscriptPiece } from "./clip-segments";

export type CaptionCue = { start: number; end: number; text: string };

/** Font size, bottom margin and characters per caption (two lines) for each shape. */
const LAYOUT: Record<
  ClipOptions["aspectRatio"],
  { size: number; bottom: number; characters: number }
> = {
  // The bottom fifth of a vertical video is covered by the apps' own controls.
  "9:16": { size: 78, bottom: 430, characters: 38 },
  "1:1": { size: 62, bottom: 90, characters: 50 },
  "16:9": { size: 60, bottom: 80, characters: 76 },
};
const MIN_CUE_SECONDS = 0.1;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Words, with a run longer than a caption (or a script without spaces) cut between characters. */
function words(text: string, maximum: number): { text: string; joined: boolean }[] {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .flatMap((word) => {
      if (word.length <= maximum) return [{ text: word, joined: false }];
      const parts: { text: string; joined: boolean }[] = [];
      for (const { segment } of graphemes.segment(word)) {
        const last = parts.at(-1);
        if (last && last.text.length + segment.length <= maximum) last.text += segment;
        else parts.push({ text: segment, joined: parts.length > 0 });
      }
      return parts;
    });
}

/**
 * Captions of one clip, timed from its start. The recognizer gives a time per window only, so the
 * window's time is shared among its captions by their length.
 */
export function clipCaptions(
  pieces: TranscriptPiece[],
  segment: Pick<ClipSegment, "start" | "end">,
  aspectRatio: ClipOptions["aspectRatio"],
): CaptionCue[] {
  const maximum = LAYOUT[aspectRatio].characters;
  const cues: CaptionCue[] = [];
  for (const piece of pieces) {
    if (piece.end <= segment.start || piece.start >= segment.end) continue;
    const lines: string[] = [];
    for (const word of words(piece.text, maximum)) {
      const last = lines.at(-1);
      const gap = word.joined ? "" : " ";
      if (last !== undefined && last.length + gap.length + word.text.length <= maximum)
        lines[lines.length - 1] = last + gap + word.text;
      else lines.push(word.text);
    }
    const letters = lines.reduce((sum, line) => sum + line.length, 0);
    let spoken = 0;
    for (const text of lines) {
      const at = (share: number) =>
        Math.min(
          segment.end,
          Math.max(
            segment.start,
            piece.start + ((piece.end - piece.start) * share) / Math.max(1, letters),
          ),
        ) - segment.start;
      const start = at(spoken);
      spoken += text.length;
      const end = at(spoken);
      if (end - start >= MIN_CUE_SECONDS) cues.push({ start, end, text });
    }
  }
  return cues;
}

/**
 * Text for an ASS dialogue line. Braces open style commands and a backslash starts one, and ASS has
 * no escape every renderer honours, so they become look-alikes that carry no meaning.
 */
export function assText(value: string): string {
  return replaceControlCharacters(value, " ")
    .replaceAll("\\", "/")
    .replaceAll("{", "(")
    .replaceAll("}", ")")
    .replace(/\s+/g, " ")
    .trim();
}

function assTime(seconds: number): string {
  const total = Math.max(0, Math.round(seconds * 100));
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${Math.floor(total / 360_000)}:${pad(Math.floor(total / 6_000) % 60)}:${pad(Math.floor(total / 100) % 60)}.${pad(total % 100)}`;
}

export function assDocument(cues: CaptionCue[], aspectRatio: ClipOptions["aspectRatio"]): string {
  const { width, height } = CLIP_FORMATS[aspectRatio];
  const { size, bottom } = LAYOUT[aspectRatio];
  const side = Math.round(width * 0.07);
  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    // Encoding -1 lets libass find the reading direction, so Arabic and Hebrew are laid out right.
    `Style: Caption,Arial,${size},&H00FFFFFF,&H00FFFFFF,&H00101010,&H80000000,-1,0,0,0,100,100,0,0,1,${Math.round(size / 13)},1,2,${side},${side},${bottom},-1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...cues.map(
      (cue) =>
        `Dialogue: 0,${assTime(cue.start)},${assTime(cue.end)},Caption,,0,0,0,,${assText(cue.text)}`,
    ),
    "",
  ].join("\n");
}
