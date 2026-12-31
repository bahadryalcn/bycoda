import { voicePauseKind } from "../../../shared/model/voice-realtime/voiceStopWords";

export { voicePauseKind };

/** Conservative whole-utterance policy. Unknown speech always reaches the normal route. */
export function shouldWaitForVoice(transcript: string): boolean {
  return !!voicePauseKind(transcript);
}
