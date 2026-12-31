import { voiceLanguageCode } from "../../../shared/model/voice-realtime/voiceLanguage";
import { isSameSpokenName } from "../../../shared/model/voice-realtime/voicePhoneticMatch";

/** Wake and sleep phrase defaults per language; `{name}` is the assistant's saved name. */
const DEFAULT_PHRASES: Record<string, { wake: string; sleep: string }> = {
  tr: { wake: "Hey {name}", sleep: "Görüşürüz" },
  en: { wake: "Hey {name}", sleep: "Goodbye" },
  de: { wake: "Hey {name}", sleep: "Tschüss" },
  fr: { wake: "Salut {name}", sleep: "Au revoir" },
  es: { wake: "Hola {name}", sleep: "Hasta luego" },
  pt: { wake: "Olá {name}", sleep: "Até logo" },
  ja: { wake: "ねえ {name}", sleep: "またね" },
  zh: { wake: "嘿 {name}", sleep: "再见" },
};
export const WAKE_PHRASE_LIMITS = { min: 2, max: 40 };
const FALLBACK_NAME = "bycoda";

export type WakePhrases = { wake: string; sleep: string };
type WakeSettings = { wakeEnabled?: boolean; wakePhrase?: string; sleepPhrase?: string };

/** The voice language when fixed, otherwise the interface language; unknown falls back to English. */
function phraseLanguage(voiceLanguage: string | undefined, locale: string) {
  const code = voiceLanguageCode(voiceLanguage ?? "") ?? locale.split("-")[0];
  return code in DEFAULT_PHRASES ? code : "en";
}

function withName(phrase: string, name: string) {
  return phrase.replace(/{name}/g, () => name.trim() || FALLBACK_NAME);
}

/** Defaults for a language, computed so a language change updates them until the owner types their own. */
export function defaultWakePhrases(
  voiceLanguage: string | undefined,
  locale: string,
  name: string,
): WakePhrases {
  const found = DEFAULT_PHRASES[phraseLanguage(voiceLanguage, locale)];
  return { wake: withName(found.wake, name), sleep: found.sleep };
}

/** Owner-typed phrases win; a typed `{name}` still resolves to the assistant's name. */
export function resolveWakePhrases(
  settings: WakeSettings,
  voiceLanguage: string | undefined,
  locale: string,
  name: string,
): WakePhrases {
  const defaults = defaultWakePhrases(voiceLanguage, locale, name);
  return {
    wake: settings.wakePhrase ? withName(settings.wakePhrase, name) : defaults.wake,
    sleep: settings.sleepPhrase ? withName(settings.sleepPhrase, name) : defaults.sleep,
  };
}

/** Lowercase (Turkish İ/ı folded), accent-insensitive, punctuation removed, single spaces. */
export function normalizeWakeText(text: string): string {
  return text
    .toLocaleLowerCase("tr")
    .replace(/ı/g, "i")
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function distanceAtMostOne(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  const first = [...a],
    second = [...b];
  let i = 0;
  while (i < first.length && i < second.length && first[i] === second[i]) i++;
  const restA = first.slice(i + 1),
    restB = second.slice(i + 1);
  const same = (x: string[], y: string[]) => x.length === y.length && x.every((c, k) => c === y[k]);
  return same(restA, restB) || same(first.slice(i), restB) || same(restA, second.slice(i));
}

const words = (text: string) => normalizeWakeText(text).split(" ").filter(Boolean);

/** A word of four or more letters may differ by one edit (recognizer slips). */
const sameWord = (heard: string, wanted: string) =>
  [...wanted].length >= 4 ? distanceAtMostOne(heard, wanted) : heard === wanted;

/**
 * One run of phrase words, such as the assistant's name, may be spelled by ear if it sounds
 * the same ("Baykudağ" for "Bycoda"). The words around it must still match as written.
 */
function soundsLikePhrase(transcript: string, phrase: string): boolean {
  const spoken = (text: string): string[] => text.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const raw = spoken(transcript),
    target = spoken(phrase),
    heard = raw.map(normalizeWakeText),
    wanted = target.map(normalizeWakeText),
    most = Math.min(heard.length, wanted.length);
  let before = 0;
  while (before < most && sameWord(heard[before], wanted[before])) before++;
  let after = 0;
  while (
    after < most - before &&
    sameWord(heard[heard.length - 1 - after], wanted[wanted.length - 1 - after])
  )
    after++;
  // A longer phrase needs at least one word that matched, so a name alone never passes.
  if (wanted.length > 1 && !before && !after) return false;
  return isSameSpokenName(
    raw.slice(before, raw.length - after).join(" "),
    target.slice(before, target.length - after).join(" "),
  );
}

/**
 * The whole utterance is the wake phrase: word by word with small slips, or with one part
 * that sounds the same. Shorter words must match exactly.
 */
export function matchesWakePhrase(transcript: string, phrase: string): boolean {
  const heard = words(transcript),
    wanted = words(phrase);
  if (!wanted.length) return false;
  if (heard.length === wanted.length && wanted.every((word, i) => sameWord(heard[i], word)))
    return true;
  // Scripts written without spaces ("ねえbycoda") are compared as one word.
  if (heard.length !== wanted.length && heard.join("") === wanted.join("")) return true;
  return soundsLikePhrase(transcript, phrase);
}
