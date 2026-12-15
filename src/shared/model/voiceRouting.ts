/** Only a preference among already eligible models. Never an action or permission. */
export type VoicePriority = "fast" | "deep";
export const VOICE_ROUTING_CAPABILITY = "voice.routing.v1";

/** Clear cases stay off the decision model's critical path. Ambiguity keeps the saved order. */
export function voicePriority(text: string): VoicePriority | undefined {
  const words = text
    .toLowerCase()
    .replace(/i\u0307/gu, "i")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  if (
    /(?:^| )(?:root cause|debug|investigate|architecture|diagnose|deep dive|security review|trade offs|kök neden\p{L}*|araştır\p{L}*|mimari\p{L}*|analiz et|detaylı incele|neden|hata ayıkla)(?: |$)/u.test(
      words,
    )
  )
    return "deep";
  // Match short, direct UI instructions, not product names or open-ended writing tasks.
  if (
    words.length <= 120 &&
    !/(?:^| )(?:ve|sonra|and|then)(?: |$)/u.test(words) &&
    (/(?:^| )(?:aç|tıkla|kaydır|odaklan|yapıştır|kopyala|tam ekrana al)$/u.test(words) ||
      /^(?:open|launch|click|scroll|paste|focus) .+/u.test(words) ||
      / (?:e|a|ye|ya|alanına|kutusuna|hücresine|satırına|belgeye) .+ (?:yaz|ekle)$/u.test(words))
  )
    return "fast";
  if (
    /(?:^| )(?:summari[sz]e|summary|list|translate|quickly|briefly|özetle\p{L}*|listele\p{L}*|çevir|kısaca|hızlıca)(?: |$)/u.test(
      words,
    )
  )
    return "fast";
  return undefined;
}
