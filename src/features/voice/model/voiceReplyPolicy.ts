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

function normalize(text: string) {
  return text
    .toLowerCase()
    .normalize("NFC")
    .replace(/i\u0307/gu, "i")
    .replace(/[.,!…]+/gu, " ")
    .trim()
    .replace(/\s+/gu, " ");
}

/** Only exact, final, standalone commands. Embedded or quoted requests stay with the assistant. */
export function directVoiceCommand(text: string) {
  const command = normalize(text);
  if (
    /^(?:bundan sonra )?(?:sessiz çalış|sessiz moda geç|sesli yanıtları kapat|silent mode|turn off spoken replies)$/u.test(
      command,
    )
  )
    return "silent";
  if (
    /^(?:bundan sonra )?(?:hep konuş|her zaman konuş|sesli yanıtları aç|always speak|turn on spoken replies)$/u.test(
      command,
    )
  )
    return "always";
  if (
    /^(?:bundan sonra )?(?:sadece gerektiğinde konuş|akıllı moda geç|speak only when needed|automatic replies)$/u.test(
      command,
    )
  )
    return "auto";
  if (/^(?:tam ekrana geç|tam ekran yap|go full screen|go fullscreen)$/u.test(command))
    return "fullscreen";
  if (/^(?:tam ekrandan çık|exit full screen|exit fullscreen)$/u.test(command)) return "window";
  if (/^(?:miniye geç|mini moda geç|switch to mini)$/u.test(command)) return "mini";
  return undefined;
}

/** This policy controls delivery only. Unknown and conversational input still gets speech. */
export function speakVoiceTurn(
  text: string,
  mode: VoiceReplyMode = "auto",
  needsAttention = false,
): boolean {
  if (mode === "silent") return false;
  const words = normalize(text);
  if (
    /(?:^| )(?:sessizce|sessiz çalış|sesli cevap verme|sesli yanıt verme|cevap verme|konuşmadan|silently|quietly|without speaking|no spoken reply|don't speak)(?: |[?？]|$)/u.test(
      words,
    )
  )
    return false;
  if (mode === "always" || needsAttention) return true;
  if (
    /[?？]/u.test(words) ||
    /(?:^| )(?:neden|niye|nasıl|ne|nedir|hangi|kaç|kim|anlat|açıkla|sesli oku|sesli söyle|bana söyle|why|what|where|how|explain|read aloud|tell me)(?: |$)/u.test(
      words,
    )
  )
    return true;
  return !(
    /^(?:please )?bring .+ to (?:the )?front$/u.test(words) ||
    /^(?:please )?(?:open|close|launch|scroll|move|select|click|start|stop|run|fix|build|create|save|switch|show|play|pause|send|write|schedule|copy|delete|investigate|find|summari[sz]e) /u.test(
      words,
    ) ||
    /(?:^| )(?:öne getir|aç|kapat|kaydır|seç|tıkla|başlat|durdur|çalıştır|düzelt|yap|oluştur|kaydet|göster|oynat|gönder|yaz|kopyala|sil|araştır|bul|özetle|geç|halle(t|tsene)|çal)(?: lütfen)?$/u.test(
      words,
    )
  );
}
