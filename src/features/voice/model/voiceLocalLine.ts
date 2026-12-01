import { playRenderedSpeech, shouldRenderSystemSpeech } from "./systemSpeechRender";

/**
 * Plays one short app-owned line through a local system voice, for when the realtime model
 * could not deliver a notice. Never uses a network voice. False means nothing was spoken, also
 * because `mayStart` forbids it at that moment. On Windows it plays on the chosen speaker.
 */
export async function speakLocalLine(
  text: string,
  language: string,
  mayStart: () => boolean = () => true,
): Promise<boolean> {
  const synthesis = globalThis.speechSynthesis;
  if (!synthesis || !text.trim()) return false;
  const code = language.toLowerCase().split("-")[0];
  const voice = synthesis
    .getVoices()
    .find(
      (candidate) => candidate.localService && candidate.lang.toLowerCase().split("-")[0] === code,
    );
  if (!voice) return false;
  if (shouldRenderSystemSpeech()) {
    // The call already gave its notice about the speaker. Without this sound the line still
    // has to be heard, so it falls back to the system default below.
    const playing = await playRenderedSpeech(text, code, {
      signal: new AbortController().signal,
      notice: () => {},
      mayStart,
    }).catch(() => undefined);
    if (playing) return true;
  }
  if (!mayStart()) return false;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.voice = voice;
  utterance.lang = voice.lang;
  if (synthesis.paused) synthesis.resume();
  synthesis.speak(utterance);
  return true;
}
