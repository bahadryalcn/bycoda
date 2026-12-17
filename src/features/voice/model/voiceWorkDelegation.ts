/**
 * Spoken delegation: the owner hands work off to run on its own (background, long-running,
 * several independent pieces, or pieces in a fixed order). Input is text already passed through
 * `normalizeVoiceSearch` (lower case, Turkish dotless i folded, diacritics removed).
 *
 * These patterns only widen what counts as a work request. They never authorize work alone: a
 * marker needs a work verb in the same utterance, and questions about state or deliberation
 * ("should we…", "…yapsak mı") stay conversation.
 */

// Work runs on its own, keeps going, or reports back later.
const background =
  /\b(?:arka ?plan(?:da|a)?|background|uzun sur(?:ecek|en|er)\w*|long[- ]running|takes? (?:a while|long|hours)|ben yokken|while i(?:'m| am)? (?:away|gone|out|busy|asleep)|while i (?:sleep|work)|overnight|gece boyunca|kendi kendine|on (?:its|their) own|without me|bana sormadan|sormadan devam\w*|haber ver\w*|report back|let me know when|notify me when|follow(?:ing)? up|takip et\w*|takipli|until (?:it'?s|they'?re|they are|it is|everything is|all (?:is|are)) (?:done|finished|complete)|bitene kadar|bitince|tamamlaninca|keep (?:going|working|at it)|devam etsin|ilerlesin|ilerlet\w*)\b/;

// Several independent pieces at once.
const independent =
  /\b(?:ayri ayri|paralel(?:de)?|in parallel|at the same time|ayni anda|separately|independently|bagimsiz\w*|(?:iki|uc|dort|bes|birkac|\d+) (?:is|isi|gorev|tane)\w*|(?:two|three|four|five|several|multiple|\d+) (?:separate )?(?:tasks|jobs|things|pieces|items|changes|fixes|issues)|these (?:two|three|four|tasks|jobs|things|issues)|bunlari|bunlarin (?:hepsini|her birini)|hepsini|her birini|all of (?:them|these)|each of (?:them|these))\b/;

// Pieces that must wait for one another.
const ordered =
  /\b(?:once\b.{1,160}\bsonra|first\b.{1,160}\b(?:then|after that|afterwards)|one after (?:another|the other)|sirayla|sirasiyla|in (?:that )?order|bittikten sonra|tamamlandiktan sonra|once (?:that|it)(?:'s| is)? (?:done|finished)|when (?:that|it)(?:'s| is) (?:done|finished))\b/;

// Verbs that ask for work to be done, never verbs that only show or open something.
const delegatedVerb =
  /\b(?:hallet\w*|yurut\w*|devret\w*|arastir\w*|incele\w*|analiz et\w*|guncelle\w*|duzelt\w*|ekle\w*|calistir\w*|bitir\w*|tamamla\w*|kontrol et\w*|test et\w*|uygula\w*|gelistir\w*|yaz(?:ar|in|iniz|sin|sana|abilir\w*)?|yap(?:ar|in|iniz|sin|sana|abilir\w*|iver)?|olustur\w*|hazirla\w*|handle|run|do|research|investigate|look into|analy[sz]e|update|migrate|bump|fix|finish|complete|take care of|work on|check|review|test|build|write|implement|refactor|add|create|prepare)\b/;

// The owner asks about existing work, not for new work.
export const voiceWorkStateQuestion =
  /\b(?:ne durumda|ne oldu|ne yaptin\w*|ne calistirdin\w*|neler (?:var|yapiliyor|calisiyor)|hangi (?:is|gorev)\w*|bitti mi|(?:hallet|yurut|devret|arastir|incele|guncelle|duzelt|calistir|bitir|tamamla|basla|yap)\w*(?:din|tin|diniz|tiniz) mi|what(?:['’]s| is| are) (?:running|happening|left|the status)|what (?:ran|finished|completed|did you)\b|status of|is (?:it|that|anything) (?:done|running|finished)|are (?:they|these) (?:done|running|finished)|how (?:is|are) (?:it|they|the)\b)/;

// "Araştırma" and "güncelleme" can also be nouns before "yap". Local speech
// recognition can drop a doubled consonant in "güncelleme".
const negativeResearchOrUpdate =
  /\b(?:arastirma|guncell?eme)(?:y[ai]n(?:iz)?|s[ai]n(?:lar)?)?\b(?!\s+yap(?:ar|in|iniz|abilir\w*)?\b)/;
const negativeWorkVerb =
  /\b(?:hallet|yurut|devret|incele|duzelt|duzelttir|ekle|calistir|bitir|tamamla|uygula|gelistir|yaz|yap|yaptir|olustur|hazirla|basla|baslat|(?:analiz|kontrol|test|devam) et)m[ae](?:y[ai]n(?:iz)?|s[ai]n(?:lar)?)?\b/;
const withdrawnWork =
  /\b(?:do not|don['’]?t|never)\s+(?:\w+\s+){0,2}(?:handle|run|do|research|investigate|look into|analy[sz]e|update|migrate|bump|finish|complete|take care of|work on|check|review|test|write|add|prepare|continue|execute|send)\b|\b(?:vazgec\w*|istemiyorum|gerek yok|bos ?ver|never ?mind|forget it|i (?:cancell?ed|(?:do not|don['’]?t) want))\b|^(?:(?:please|lutfen)\s+)?(?:cancel\b|iptal(?: et\w*)?\b|stop(?: (?:it|working|running|the work|the request))?\s*[.!?]*$)/;

// Short interruptions can otherwise look like answers to the last project choice.
const pauseOrStop =
  /^(?:lutfen |please )?(?:dur(?:dur)?|bekle|yeter|simdi degil|wait|hold on|not now)(?: bir saniye| bir dakika| lutfen| please)?[.!?,\s]*$/;

export function voiceWorkWithdrawn(speech: string) {
  return (
    pauseOrStop.test(speech) ||
    negativeResearchOrUpdate.test(speech) ||
    negativeWorkVerb.test(speech) ||
    withdrawnWork.test(speech)
  );
}

export const voiceWorkConsideration =
  /\b(?:dusunuyorum|dusunuyoruz|i(?:['’]m| am) (?:thinking|considering)|we(?:['’]re| are) (?:thinking|considering))\b/;

/** Deliberation about whether to do work: it asks the assistant's opinion, it does not ask for work. */
export const voiceDeliberation =
  /\b(?:should (?:we|i)|shall (?:we|i)|would it (?:be|make sense)|is it (?:worth|better)|what do you think|ne dersin\w*|\w+(?:sak|sek) mi\w*|mi \w+(?:sak|sek)\b|\w+(?:mali|meli) mi\w*)/;

/** True when the speech asks for background, multi-part or ordered delegated work. */
export function voiceDelegationRequested(speech: string) {
  return (
    (background.test(speech) || independent.test(speech) || ordered.test(speech)) &&
    delegatedVerb.test(speech) &&
    !voiceWorkStateQuestion.test(speech) &&
    !voiceDeliberation.test(speech)
  );
}

/** A delegation preference without its own work ("arka planda", "ayrı ayrı", "one after another"). */
export function voiceDelegationPreference(speech: string) {
  return (
    (background.test(speech) || independent.test(speech) || ordered.test(speech)) &&
    !voiceWorkStateQuestion.test(speech) &&
    !voiceDeliberation.test(speech)
  );
}
