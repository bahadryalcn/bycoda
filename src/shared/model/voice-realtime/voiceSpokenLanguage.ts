import type { AssistantRequest, AssistantResponse } from "../host-contracts/assistant";
export const SPOKEN_LANGUAGES = {
  tr: "tr-TR",
  en: "en-US",
  de: "de-DE",
  fr: "fr-FR",
  es: "es-ES",
  pt: "pt-PT",
  zh: "zh-CN",
  ja: "ja-JP",
} as const;
export type SpokenLanguage = (typeof SPOKEN_LANGUAGES)[keyof typeof SPOKEN_LANGUAGES];
type RecordRequest = Extract<AssistantRequest, { op: "voice.language.record" }>;
const aliases: Partial<Record<string, keyof typeof SPOKEN_LANGUAGES>> = {
  turkish: "tr",
  english: "en",
  german: "de",
  french: "fr",
  spanish: "es",
  portuguese: "pt",
  chinese: "zh",
  japanese: "ja",
};
/** Persist only the recognizer's metadata. Speech and UI language are never evidence. */
export function acceptedVoiceLanguage(asrLanguage?: string): SpokenLanguage | undefined {
  if (!asrLanguage) return;
  const raw = asrLanguage.trim().toLowerCase();
  const code: string = aliases[raw] ?? raw.split(/[-_]/)[0];
  if (Object.prototype.hasOwnProperty.call(SPOKEN_LANGUAGES, code))
    return SPOKEN_LANGUAGES[code as keyof typeof SPOKEN_LANGUAGES];
}
const KEY = "bycoda.voice.language-pending.v1";
/** Best-effort metadata delivery; retries keep the original accepted timestamp and ID. */
export class VoiceSpokenLanguageWrites {
  private pending?: RecordRequest;
  private saving?: Promise<void>;
  constructor(private request: (input: AssistantRequest) => Promise<AssistantResponse>) {
    try {
      const value = JSON.parse(localStorage.getItem(KEY) ?? "null");
      if (
        value &&
        Object.values(SPOKEN_LANGUAGES).includes(value.language) &&
        typeof value.requestId === "string" &&
        value.requestId.length <= 200 &&
        Number.isSafeInteger(value.observedAt) &&
        value.observedAt >= 0
      )
        this.pending = {
          op: "voice.language.record",
          language: value.language,
          requestId: value.requestId,
          observedAt: value.observedAt,
        };
    } catch {
      /* Invalid drafts cannot choose a language. */
    }
  }
  record(asrLanguage?: string, observedAt = Date.now()) {
    const language = acceptedVoiceLanguage(asrLanguage);
    if (!language) return this.retry();
    this.pending = {
      op: "voice.language.record",
      language,
      requestId: crypto.randomUUID(),
      observedAt,
    };
    localStorage.setItem(KEY, JSON.stringify(this.pending));
    return this.retry();
  }
  retry(): Promise<void> {
    if (this.saving) return this.saving;
    this.saving = (async () => {
      while (this.pending) {
        const current = this.pending;
        await this.request(current);
        if (this.pending === current) {
          this.pending = undefined;
          localStorage.removeItem(KEY);
        }
      }
    })().finally(() => {
      this.saving = undefined;
    });
    return this.saving;
  }
}
