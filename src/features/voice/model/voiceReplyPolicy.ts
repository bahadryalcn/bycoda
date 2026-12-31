export type VoiceReplyMode = "auto" | "silent" | "always";
export type VoiceUpdateEvent = "started" | "progress" | "completed" | "attention";
export type VoiceAutoSpeechPreferences = Record<VoiceUpdateEvent, boolean>;

export const VOICE_UPDATE_EVENTS: readonly VoiceUpdateEvent[] = [
  "started",
  "progress",
  "completed",
  "attention",
];

export const DEFAULT_VOICE_AUTO_SPEECH: Readonly<VoiceAutoSpeechPreferences> = {
  started: false,
  progress: false,
  completed: true,
  attention: true,
};

export type VoiceUpdateSpeechSettings = {
  replyMode?: VoiceReplyMode;
  replyAutoSpeech?: Partial<VoiceAutoSpeechPreferences>;
};

export function normalizeVoiceAutoSpeech(value: unknown): VoiceAutoSpeechPreferences {
  const raw =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Partial<Record<VoiceUpdateEvent, unknown>>)
      : undefined;
  return {
    started: typeof raw?.started === "boolean" ? raw.started : DEFAULT_VOICE_AUTO_SPEECH.started,
    progress:
      typeof raw?.progress === "boolean" ? raw.progress : DEFAULT_VOICE_AUTO_SPEECH.progress,
    completed:
      typeof raw?.completed === "boolean" ? raw.completed : DEFAULT_VOICE_AUTO_SPEECH.completed,
    attention:
      typeof raw?.attention === "boolean" ? raw.attention : DEFAULT_VOICE_AUTO_SPEECH.attention,
  };
}

export function isDefaultVoiceAutoSpeech(
  value: Partial<VoiceAutoSpeechPreferences> | null | undefined,
): boolean {
  const normalized = normalizeVoiceAutoSpeech(value);
  return VOICE_UPDATE_EVENTS.every(
    (event) => normalized[event] === DEFAULT_VOICE_AUTO_SPEECH[event],
  );
}

/** Whether a background or status notice should be spoken under the saved reply preferences. */
export function shouldSpeakVoiceUpdate(
  settings: VoiceUpdateSpeechSettings | null | undefined,
  event: VoiceUpdateEvent,
): boolean {
  const mode = settings?.replyMode ?? "auto";
  if (mode === "silent") return false;
  if (mode === "always") return true;
  return normalizeVoiceAutoSpeech(settings?.replyAutoSpeech)[event];
}
