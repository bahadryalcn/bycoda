/** Conservative whole-utterance policy. Unknown speech always reaches the normal route. */
export function shouldWaitForVoice(transcript: string): boolean {
  return !!voicePauseKind(transcript);
}

/** Silence alone does not cancel the owner's computer work. */
export function voicePauseKind(transcript: string): "stop" | "quiet" | undefined {
  const text = transcript
    .toLocaleLowerCase("tr")
    .normalize("NFC")
    .replace(/[.,!?…]/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
  if (
    /^(?:tamam |lütfen )?(?:konuşma|sus|sessiz ol|beni dinle|sadece dinle|sus artık|konuşmayı kes)(?: lütfen)?$/.test(
      text,
    ) ||
    /^(?:please )?(?:stop talking|stop speaking|be quiet|just listen|listen to me)$/.test(text)
  )
    return "quiet";
  if (
    /^(?:lütfen |please )?(?:dur|dur bakayım|bekle|biraz bekle|bir (?:saniye|dakika) dur|dur bir (?:saniye|dakika)|stop|wait|hold on)(?: lütfen| please)?$/.test(
      text,
    )
  )
    return "stop";
  return /^(bir saniye|bir dakika|düşünüyorum|bir saniye düşünüyorum|bir dakika düşünüyorum|one moment|one second|wait a moment|wait a (?:sec|second|minute)|hold on a (?:sec|second|minute|moment)|let me think)$/.test(
    text,
  )
    ? "quiet"
    : undefined;
}

const OFFER_TR =
  /istersen|isterseniz|ister misin|ister misiniz|[ae]y[ıi]m m[ıiuü]|[ae]bilir[iı]m|yapay[ıi]m|başlatay[ıi]m|başlat[ıi]r[ıi]m|yapar[ıi]m/u;
const OFFER_EN =
  /\bif you(?:['’]d)? (?:want|like|wish)\b|\bshall i\b|\bshould i\b|\bwant me to\b|\bwould you like\b|\bdo you want\b|\bi (?:can|could)\b/u;
/** An answer that ends in an offer turns a bare "ok" into a yes the model must see. */
function endsInOffer(text: string): boolean {
  const tail = text.slice(-240);
  return (
    OFFER_TR.test(tail.toLocaleLowerCase("tr").normalize("NFC")) ||
    OFFER_EN.test(tail.toLowerCase().normalize("NFC"))
  );
}

export function shouldSilentlyAcknowledgeVoice(input: {
  transcript: string;
  lastDeliveredAssistant?: string | null;
  pendingQuestion?: boolean;
  pendingChoice?: boolean;
  speaking?: boolean;
}): boolean {
  if (/[?？]/u.test(input.transcript)) return false;
  const text = input.transcript
    .toLocaleLowerCase("tr")
    .normalize("NFC")
    .replace(/^[\s.,!?…]+|[\s.,!?…]+$/gu, "")
    .replace(/\s+/g, " ");
  if (input.pendingQuestion || input.pendingChoice) return false;
  // A listening signal during the first answer also preserves the speaker's
  // floor; bare confirmations need a completed prior answer.
  if (input.speaking && /^(hı hı|hıhı|uh huh|mm hmm)$/.test(text)) return true;
  if (!input.lastDeliveredAssistant?.trim()) return false;
  if (endsInOffer(input.lastDeliveredAssistant)) return false;
  return /^(tamam|anladım|teşekkürler|teşekkür ederim|sağ ol|sağ olun|hı hı|hıhı|evet anladım|okay|ok|got it|understood|thanks|thank you|uh huh|mm hmm|d'accord|merci|entendido|gracias|verstanden|danke)$/.test(
    text,
  );
}
