export type VoiceVisualState =
  | "off"
  | "connecting"
  | "listening"
  | "user"
  | "thinking"
  | "assistant"
  | "connected"
  | "muted"
  | "error";

export type VoiceCallPhase = "listening" | "speaking" | "transcribing" | "replying";

export function voiceReplyPending(phase: VoiceCallPhase, playback: boolean) {
  // Realtime replies stream audio while their response is still open: audible speech wins.
  return !playback && (phase === "replying" || phase === "transcribing");
}

/** Live output and pending replies take priority over the microphone state. */
export function voiceVisualState(value: {
  status: "idle" | "connecting" | "live" | "reconnecting" | "sleeping" | "ready";
  phase: VoiceCallPhase;
  muted: boolean;
  playback: boolean;
  error: string;
}): VoiceVisualState {
  if (value.error) return "error";
  if (value.status === "idle") return "off";
  if (value.status === "connecting" || value.status === "reconnecting") return "connecting";
  if (value.status === "sleeping" || value.status === "ready") return "muted";
  if (voiceReplyPending(value.phase, value.playback)) return "thinking";
  if (value.playback) return "assistant";
  if (value.muted) return "connected";
  if (value.phase === "speaking") return "user";
  return "listening";
}
