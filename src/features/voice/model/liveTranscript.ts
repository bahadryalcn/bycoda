/**
 * One stretch of speech from one source. Its text may change until `final` is true; every
 * update keeps the same `id`. Nothing here is stored.
 */
export type TranscriptUtterance = {
  id: string;
  /** Where the sound came from. Nothing records system audio today. */
  source: "microphone" | "system";
  /** Who spoke. Any name or number, so there can be more than two speakers. */
  speaker?: string;
  text: string;
  final: boolean;
  /** Final dictation text as it was recognized, before the dictionary, cleanup or translation. */
  raw?: string;
};

/**
 * Applies one update. The same id keeps its place, a final text never becomes partial
 * again, and an empty text removes its utterance (a sound that was not speech).
 */
export function updateTranscript(
  utterances: readonly TranscriptUtterance[],
  next: TranscriptUtterance,
): readonly TranscriptUtterance[] {
  const index = utterances.findIndex((item) => item.id === next.id);
  const current = utterances[index];
  if (current?.final && !next.final) return utterances;
  if (!next.text.trim())
    return current ? utterances.filter((item) => item !== current) : utterances;
  if (!current) return [...utterances, next];
  return utterances.map((item) => (item === current ? { ...item, ...next } : item));
}
