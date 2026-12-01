import { briefingChunks } from "./briefingChunks";
import { previewVoice } from "./voicePreview";
import type { VoiceSettings } from "./voiceSettings";

/** Playback remains sequential; cancellation never starts a later chunk. */
export async function previewBriefing(
  settings: VoiceSettings,
  language: string,
  name: string,
  signal: AbortSignal,
  played: () => void,
  text: string,
  playback: (active: boolean) => void,
  options: { complete?: boolean; languageHint?: string },
) {
  for (const chunk of briefingChunks(text)) {
    if (signal.aborted) return;
    await previewVoice(settings, language, name, signal, played, chunk, playback, options);
  }
}
