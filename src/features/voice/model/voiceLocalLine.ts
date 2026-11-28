/**
 * Plays one short app-owned line through a local system voice, for when the realtime model
 * could not deliver a notice. Never uses a network voice; false means nothing could be spoken.
 */
export function speakLocalLine(text: string, language: string): boolean {
  const synthesis = globalThis.speechSynthesis;
  if (!synthesis || !text.trim()) return false;
  const code = language.toLowerCase().split("-")[0];
  const voice = synthesis
    .getVoices()
    .find(
      (candidate) => candidate.localService && candidate.lang.toLowerCase().split("-")[0] === code,
    );
  if (!voice) return false;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.voice = voice;
  utterance.lang = voice.lang;
  synthesis.speak(utterance);
  return true;
}
