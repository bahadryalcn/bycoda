import { errorText } from "../../../shared/lib/errors";
import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import { voiceEngineMessage } from "./voiceEngineMessages";

/** Interim speech delay: stay quiet for fast turns, reassure on slow multi-step ones. */
export const VOICE_PROGRESS_AFTER_MS = 6000;

const TURKISH =
  /[çğıöşüÇĞİÖŞÜ]|\b(bir|ve|bu|şu|için|yap|devam|not|oluştur|başlat|lütfen|evet|hayır)\b/i;
/** The owner's language (language lock or accepted speech) decides; the regex only guesses when none is known. */
export const isTurkish = (transcript: string, language?: string) =>
  language ? language.toLocaleLowerCase().startsWith("tr") : TURKISH.test(transcript);

export function voiceProgressText(transcript: string, language?: string) {
  return isTurkish(transcript, language) ? "Hâlâ üzerindeyim…" : "Working on it…";
}

/** Spoken once while a tool waits for the owner's approval on the screen. */
export function voiceOwnerWaitText(transcript: string, language?: string) {
  return isTurkish(transcript, language)
    ? "Ekranda onayını bekliyorum."
    : "I'm waiting for your approval on the screen.";
}

/** One short, plain reason: no stack frames, no line breaks, at most 200 characters. */
export function voiceErrorReason(error: unknown) {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const line =
    raw
      .split(/\r?\n/)
      .map((part) => part.trim())
      .find((part) => part && !/^at\s/.test(part)) ?? "";
  const reason = truncateGraphemes(line.replace(/\s+/g, " ").replace(/[.\s]+$/, ""), 200);
  return reason || "an unexpected error occurred";
}

export function voiceFailureReply(transcript: string, error: unknown, language?: string) {
  const reason = voiceErrorReason(error);
  return isTurkish(transcript, language)
    ? `Bunu tamamlayamadım: ${reason}.`
    : `I couldn't finish that: ${reason}.`;
}

/** Used only when the final no-tools summary call itself yields no usable reply. */
export function voiceLimitFallback(transcript: string, language?: string) {
  return isTurkish(transcript, language)
    ? 'Bu istek için adım sınırına ulaştım. Devam etmemi istersen "devam et" de.'
    : 'I reached the step limit for this request. Say "continue" and I’ll pick up from there.';
}

/** The step limit when an earlier change is unconfirmed: check first, never a blind "continue". */
export function voiceLimitUncertainFallback(transcript: string, language?: string) {
  return isTurkish(transcript, language)
    ? "Bu istek için adım sınırına ulaştım. Bir adımın sonucunu doğrulayamadım; iki kez yapılmasın diye devam etmeden önce onu kontrol et."
    : "I reached the step limit for this request. One step's result couldn't be confirmed; check it before going on so nothing is done twice.";
}

export function observedRequestIds(observations: readonly unknown[]) {
  const ids = new Set<string>();
  for (const item of observations) {
    const args = (item as { args?: { requestId?: unknown } } | null)?.args;
    if (typeof args?.requestId === "string" && args.requestId) ids.add(args.requestId);
  }
  return [...ids];
}

/** Host RPC rejections arrive as strings; translate known engine sentences and keep other reasons instead of the fallback. */
export function voiceError(cause: unknown, fallback: string): string {
  const message = cause == null ? "" : errorText(cause).trim();
  return message && message !== "[object Object]" ? voiceEngineMessage(message) : fallback;
}
