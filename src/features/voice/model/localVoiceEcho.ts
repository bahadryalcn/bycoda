// The app targets ES2020 typings. Older webviews can still compare space-separated words.
type WordSegmenter = { segment(text: string): Iterable<{ segment: string; isWordLike: boolean }> };
const Segmenter = (
  Intl as unknown as {
    Segmenter?: new (locale: undefined, options: { granularity: "word" }) => WordSegmenter;
  }
).Segmenter;
const words = Segmenter && new Segmenter(undefined, { granularity: "word" });

function wordKeys(text: string): string[] {
  const keys: string[] = [];
  const normalized = text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  if (!words) return normalized.match(/[\p{L}\p{N}]+/gu) ?? [];
  for (const part of words.segment(normalized)) if (part.isWordLike) keys.push(part.segment);
  return keys;
}

/** Shorter turns are answers ("stop", "yes please"), never evidence of an echo. */
const MIN_WORDS = 4;

/**
 * Whether a transcript heard while the assistant was speaking is that speech coming back through
 * the microphone. Require a contiguous match of the whole transcript. Even one extra word
 * can be a correction or a request to stop.
 */
export function isEchoOfSpeech(transcript: string, spoken: readonly string[]): boolean {
  const heard = wordKeys(transcript);
  if (heard.length < MIN_WORDS) return false;
  const phrase = ` ${heard.join(" ")} `;
  return spoken.some((text) => ` ${wordKeys(text).join(" ")} `.includes(phrase));
}
