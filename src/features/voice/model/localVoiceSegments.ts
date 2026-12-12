import type { LocalVoiceTranscript } from "./localVoiceClient";

/** The Host recognizes 30 s at most; leave room for the resampling rounding. */
const SEGMENT_SECONDS = 25;
/** Where the cut may move back to find a pause between words. */
const SEARCH_SECONDS = 5;
/** A last piece shorter than this joins the one before it; the recognizer refuses tiny clips. */
const MIN_TAIL_SECONDS = 0.5;
const WINDOW_SECONDS = 0.1;

/**
 * Audio cut for recognition, in order and without losing a sample. Each piece fits the Host's audio
 * limit and ends at the quietest moment near the limit, so a long manual turn is not cut through a word.
 */
export function splitForRecognition(audio: Int16Array, rate: number): Int16Array[] {
  const limit = Math.round(rate * SEGMENT_SECONDS);
  const tail = Math.round(rate * MIN_TAIL_SECONDS);
  if (audio.length <= limit + tail) return [audio];
  const parts: Int16Array[] = [];
  let start = 0;
  while (audio.length - start > limit + tail) {
    const cut = quietestCut(
      audio,
      rate,
      start + limit - Math.round(rate * SEARCH_SECONDS),
      start + limit,
    );
    parts.push(audio.subarray(start, cut));
    start = cut;
  }
  parts.push(audio.subarray(start));
  return parts;
}

/** Centre of the quietest 100 ms window between `from` and `to`; later windows win a tie. */
function quietestCut(audio: Int16Array, rate: number, from: number, to: number): number {
  const window = Math.round(rate * WINDOW_SECONDS);
  const hop = Math.max(1, window >> 1);
  let best = to;
  let quietest = Infinity;
  for (let at = from; at + window <= to; at += hop) {
    let energy = 0;
    for (let i = at; i < at + window; i++) energy += audio[i] * audio[i];
    if (energy <= quietest) {
      quietest = energy;
      best = at + (window >> 1);
    }
  }
  return best;
}

/** One transcript from the recognized pieces of a turn; the longest piece decides the language. */
export function joinTranscripts(parts: LocalVoiceTranscript[]): LocalVoiceTranscript {
  let language = "";
  let longest = -1;
  let inferenceMs = 0;
  const words: string[] = [];
  for (const part of parts) {
    const text = part.text.trim();
    inferenceMs += part.inferenceMs;
    if (!text) continue;
    words.push(text);
    if (text.length > longest) {
      longest = text.length;
      language = part.language;
    }
  }
  return { text: words.join(" "), language, inferenceMs };
}
