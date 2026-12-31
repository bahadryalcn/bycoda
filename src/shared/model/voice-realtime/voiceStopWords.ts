const STOP_VERBS = ["dur", "durdur", "dursana"];
const STOP_COMPANIONS =
  "tamam lütfen hemen artık hayır please işi işini bunu onu şunu hepsini".split(" ");

/**
 * Whole-utterance words that must work without a model. "stop" ends the owner's running work.
 * "quiet" only silences the voice: someone who says "wait" wants to think or talk, and the work
 * that they asked for goes on.
 */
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
  // Every word has to belong to the order: "müziği durdur" is a request, not a stop.
  const words = text.replace(/yaptığın işi|her şeyi/g, "hepsini").split(" ");
  if (
    words.some((word) => STOP_VERBS.includes(word)) &&
    words.every((word) => STOP_VERBS.includes(word) || STOP_COMPANIONS.includes(word))
  )
    return "stop";
  if (
    /^(?:(?:ok|okay|no|please|now|just|stop) )*stop(?: (?:it|that|this|everything|working|(?:the|your) (?:work|task|job)|now|please|stop))*$/.test(
      text,
    )
  )
    return "stop";
  if (
    /^(?:lütfen |please )?(?:dur bakayım|bekle|biraz bekle|bir (?:saniye|dakika) dur|dur bir (?:saniye|dakika)|wait|hold on)(?: lütfen| please)?$/.test(
      text,
    )
  )
    return "quiet";
  return /^(bir saniye|bir dakika|düşünüyorum|bir saniye düşünüyorum|bir dakika düşünüyorum|one moment|one second|wait a moment|wait a (?:sec|second|minute)|hold on a (?:sec|second|minute|moment)|let me think)$/.test(
    text,
  )
    ? "quiet"
    : undefined;
}
