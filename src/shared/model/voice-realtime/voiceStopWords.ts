const STOP_VERBS = ["dur", "durdur", "dursana"];
const STOP_COMPANIONS =
  "tamam lutfen hemen artik hayir please isi isini bunu onu sunu hepsini".split(" ");

/**
 * Whole-utterance words that must work without a model. "stop" ends the owner's running work.
 * "quiet" only silences the voice: someone who says "wait" wants to think or talk, and the work
 * that they asked for goes on.
 *
 * Speech recognition often drops Turkish marks ("isi" for "işi"), so both sides are compared
 * without them.
 */
export function voicePauseKind(transcript: string): "stop" | "quiet" | undefined {
  const text = transcript
    .toLocaleLowerCase("tr")
    .replace(/ı/g, "i")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[.,!?…]/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
  if (
    /^(?:tamam |lutfen )?(?:konusma|sus|sessiz ol|beni dinle|sadece dinle|sus artik|konusmayi kes)(?: lutfen)?$/.test(
      text,
    ) ||
    /^(?:please )?(?:stop talking|stop speaking|be quiet|just listen|listen to me)$/.test(text)
  )
    return "quiet";
  // Every word has to belong to the order: "müziği durdur" is a request, not a stop.
  const words = text.replace(/yaptigin isi|her seyi/g, "hepsini").split(" ");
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
    /^(?:lutfen |please )?(?:dur bakayim|bekle|biraz bekle|bir (?:saniye|dakika) dur|dur bir (?:saniye|dakika)|wait|hold on)(?: lutfen| please)?$/.test(
      text,
    )
  )
    return "quiet";
  return /^(bir saniye|bir dakika|dusunuyorum|bir saniye dusunuyorum|bir dakika dusunuyorum|one moment|one second|wait a moment|wait a (?:sec|second|minute)|hold on a (?:sec|second|minute|moment)|let me think)$/.test(
    text,
  )
    ? "quiet"
    : undefined;
}
