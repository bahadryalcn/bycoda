import { errorText } from "../../../shared/lib/errors";
import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import { voiceEngineMessage } from "./voiceEngineMessages";

const isTurkish = (language?: string) => language?.toLowerCase().startsWith("tr");

export function voiceProgressText(language?: string) {
  return isTurkish(language) ? "Hâlâ üzerindeyim…" : "Working on it…";
}

/** Spoken once while a tool waits for the owner's approval on the screen. */
export function voiceOwnerWaitText(language?: string) {
  return isTurkish(language)
    ? "Ekranda onayını bekliyorum."
    : "I'm waiting for your approval on the screen.";
}

/** Said instead of an answer that this voice may not tell now, or that never came. */
export function voiceAnswerGapText(gap: "hidden" | "no_reply", language?: string) {
  if (gap === "hidden")
    return isTurkish(language)
      ? "Cevap şu an gösterilmeyen bir projeyle ilgili olabilir. Onu kendi sohbetinde bulabilirsin."
      : "The answer may be about a project that is not shown now. You can find it in its own conversation.";
  return isTurkish(language)
    ? "Bir cevap gelmedi. Ne olduğuna sohbetten bakabilirsin."
    : "No answer came back. You can check the conversation for what happened.";
}

/** The owner asked for a stop, and it is not known whether the work stopped. */
export function voiceStopUnconfirmedText(language?: string) {
  return isTurkish(language)
    ? "Durdurduğumu doğrulayamadım, iş hâlâ sürüyor olabilir. İstersen yeniden dur de."
    : "I couldn't confirm the stop, so the work may still be running. Say stop to try again.";
}

/** Codes and advice that the connection adds around a reason. They are for the app, not the owner. */
const TRANSPORT_PREFIX = /^(?:Error: |Host rejected request: |\[?RPC_[A-Z_]+\]?:? )+/;
const TRANSPORT_ADVICE = / The operation outcome is unknown; .*$/;
/** The Host keeps the cause of an unexpected failure in its own log. */
const UNNAMED_FAILURE =
  /^(?:The Host operation could not be confirmed|The original Host instance changed)\b/;
/** OpenCode names no cause either; it points at the log of its own server. */
const MODEL_FAILURE = /^Unexpected server error\b/;
const MODEL_REASON = "the selected model did not answer";
const UNNAMED_REASON = "something went wrong in bycoda, and it may not have been done";
/** The Host's words for a request of which it does not know how it ended, with advice for the app. */
const UNCERTAIN_REASON = /\b(?:uncertain outcome|outcome is uncertain)\b/;
/** The owner revoked this app on its Host, or the Host could not enroll it. Nothing ran. */
const UNTRUSTED_APP = /^NATIVE_ADMISSION_UNENROLLED\b/;
const UNTRUSTED_REASON = "this app may not use your projects on this computer's Host yet";
/** The Host restarted and the app has not told it again which projects it shows. Nothing ran. */
const UNCONFIRMED_SCOPE = /^NATIVE_VISIBILITY_UNQUALIFIED\b/;
const UNCONFIRMED_REASON =
  "access to your projects is still being confirmed, so try again in a moment";

/** One short, plain reason: no error codes, stack frames or line breaks, at most 200 characters. */
export function voiceErrorReason(error: unknown) {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const line =
    raw
      .split(/\r?\n/)
      .map((part) => part.trim())
      .find((part) => part && !/^at\s/.test(part)) ?? "";
  const said = line
    .replace(/\s+/g, " ")
    .replace(TRANSPORT_PREFIX, "")
    .replace(TRANSPORT_ADVICE, "")
    .replace(/[.\s]+$/, "");
  if (UNNAMED_FAILURE.test(said)) return UNNAMED_REASON;
  if (UNTRUSTED_APP.test(said)) return UNTRUSTED_REASON;
  if (UNCONFIRMED_SCOPE.test(said)) return UNCONFIRMED_REASON;
  if (MODEL_FAILURE.test(said)) return MODEL_REASON;
  return truncateGraphemes(said, 200) || "an unexpected error occurred";
}

export function voiceFailureReply(error: unknown, language?: string) {
  const named = voiceErrorReason(error);
  const reason = UNCERTAIN_REASON.test(named) ? UNNAMED_REASON : named;
  if (isTurkish(language) && reason === UNNAMED_REASON)
    return "bycoda'da bir sorun çıktı, bu iş yapılmamış olabilir.";
  if (isTurkish(language) && reason === UNTRUSTED_REASON)
    return "Bu uygulamanın projelerine erişmesine henüz izin verilmemiş, o yüzden bunu yapamadım.";
  if (isTurkish(language) && reason === UNCONFIRMED_REASON)
    return "Projelerine erişim yeniden doğrulanıyor, o yüzden bunu henüz yapamadım. Birazdan yeniden dene.";
  if (isTurkish(language) && reason === MODEL_REASON)
    return "Seçili model cevap vermedi. Yeniden dene ya da başka bir model seç.";
  return isTurkish(language)
    ? `Bunu tamamlayamadım: ${reason}.`
    : `I couldn't finish that: ${reason}.`;
}

/** Host RPC rejections arrive as strings; translate known engine sentences and keep other reasons instead of the fallback. */
export function voiceError(cause: unknown, fallback: string): string {
  const message = cause == null ? "" : errorText(cause).trim();
  return message && message !== "[object Object]" ? voiceEngineMessage(message) : fallback;
}
