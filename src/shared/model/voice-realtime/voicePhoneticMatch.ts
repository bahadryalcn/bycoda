/**
 * Compares a name as the recognizer wrote it with names that exist right now (projects,
 * windows, apps, the product). It suggests a candidate; it never rewrites the owner's words
 * and never grants anything.
 */

/** How spelling is read aloud. A recognizer spells a name by ear in the spoken language. */
type Reading = "tr" | "en";
const READINGS: Reading[] = ["tr", "en"];

export type SpokenNameMatch<T> = {
  candidate: T;
  /** 1 sounds the same; a suggestion is never below `SUGGESTION_SCORE`. */
  score: number;
  /** Another candidate is about as likely, so the caller must not pick one silently. */
  ambiguous: boolean;
};

const SUGGESTION_SCORE = 0.78;
/** A second candidate this close to the best one makes the match ambiguous. */
const AMBIGUITY_MARGIN = 0.08;
/** One whole word run of a longer name ("chrome" in "Google Chrome") scores this. */
const PART_SCORE = 0.9;
const VOWELS = "aeiou";
/** Sounds recognizers commonly swap. Capitals: C = ch, S = sh, J = c/j. */
const NEAR = ["bp", "dt", "gk", "sz", "fv", "CS", "CJ", "SJ", "iy"];

function wordsOf(text: string): string[] {
  // Turkish writes suffixes of a name after an apostrophe ("Bycoda'yı").
  return text.replace(/['’]\p{L}+/gu, "").match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

const unmarked = (text: string) => text.normalize("NFD").replace(/\p{M}+/gu, "");

/** A rough sound spelling of one word. */
function soundOf(word: string, reading: Reading): string {
  let sound: string;
  if (reading === "tr") {
    sound = unmarked(
      word
        .toLocaleLowerCase("tr")
        .replace(/ç/g, "C")
        .replace(/ş/g, "S")
        .replace(/[cj]/g, "J")
        .replace(/ğ/g, "")
        .replace(/ı/g, "i"),
    );
  } else {
    sound = unmarked(word.toLowerCase())
      .replace(/ı/g, "i")
      .replace(/^by(?![aeiou])/, "bay")
      .replace(/fy$/, "fay")
      .replace(/igh/g, "ay")
      .replace(/ph/g, "f")
      .replace(/ch(?=r)/g, "k")
      .replace(/ch/g, "C")
      .replace(/sh/g, "S")
      .replace(/th/g, "t")
      .replace(/c(?=[eiy])/g, "s")
      .replace(/ck|c/g, "k")
      .replace(/oo/g, "u")
      .replace(/ee/g, "i")
      .replace(/i(?=[bdfgklmnpstvz][ao])/g, "ay") // "pilot"
      .replace(/i([bdfgklmnpstvz])e$/, "ay$1") // "bike"
      .replace(/j/g, "J");
    if (sound.length > 3) sound = sound.replace(/(?<![aeiou])e$/, ""); // "code"
  }
  return sound
    .replace(/q/g, "k")
    .replace(/w/g, "v")
    .replace(/x/g, "ks")
    .replace(/([aeou])i/g, "$1y")
    .replace(/(.)\1+/g, "$1");
}

const soundsOf = (words: string[], reading: Reading) =>
  words.map((word) => soundOf(word, reading)).join("");

/** The heard words as written in the spoken language; both readings while it is unknown. */
function heardSounds(words: string[], language?: string) {
  const code = language?.slice(0, 2).toLowerCase();
  const readings: Reading[] = code === "tr" ? ["tr"] : code ? ["en"] : READINGS;
  return readings.map((reading) => soundsOf(words, reading));
}
/** A listed name can be Turkish or English whatever the conversation language is. */
const nameSounds = (words: string[]) => READINGS.map((reading) => soundsOf(words, reading));

const gap = (sound: string) => (VOWELS.includes(sound) || sound === "h" ? 0.5 : 1);
function swap(a: string, b: string): number {
  if (a === b) return 0;
  if (VOWELS.includes(a) && VOWELS.includes(b)) return 0.5;
  return NEAR.includes(a + b) || NEAR.includes(b + a) ? 0.5 : 1;
}

/** Edit distance over sounds; vowels and commonly swapped consonants cost half. */
function distance(a: string, b: string): number {
  let row = [0];
  for (let j = 0; j < b.length; j++) row.push(row[j] + gap(b[j]));
  for (let i = 0; i < a.length; i++) {
    const next = [row[0] + gap(a[i])];
    for (let j = 0; j < b.length; j++)
      next.push(Math.min(row[j] + swap(a[i], b[j]), row[j + 1] + gap(a[i]), next[j] + gap(b[j])));
    row = next;
  }
  return row[b.length];
}

function similarity(heard: string[], names: string[]): number {
  let best = 0;
  for (const a of heard)
    for (const b of names) {
      if (!a || !b) continue;
      // Three sounds or fewer: one difference is another word.
      const score =
        a === b
          ? 1
          : Math.min(a.length, b.length) <= 3
            ? 0
            : 1 - distance(a, b) / Math.max(a.length, b.length);
      if (score > best) best = score;
    }
  return best;
}

/** Whether a run of the name's words, not all of them, sounds exactly like what was heard. */
function saysPart(heard: string[], words: string[]): boolean {
  for (let length = 1; length < words.length; length++)
    for (let start = 0; start + length <= words.length; start++) {
      const run = nameSounds(words.slice(start, start + length));
      if (run.some((sound) => sound.length >= 4 && heard.includes(sound))) return true;
    }
  return false;
}

/** The candidate whose name sounds most like `heard`, if any is close enough to suggest. */
export function matchSpokenName<T extends { name: string }>(
  heard: string,
  candidates: readonly T[],
  language?: string,
): SpokenNameMatch<T> | undefined {
  const sounds = heardSounds(wordsOf(heard), language);
  let best: T | undefined,
    score = 0,
    second = 0;
  for (const candidate of candidates) {
    const words = wordsOf(candidate.name);
    let found = similarity(sounds, nameSounds(words));
    if (found < PART_SCORE && saysPart(sounds, words)) found = PART_SCORE;
    if (found > score) {
      second = score;
      score = found;
      best = candidate;
    } else if (found > second) second = found;
  }
  if (!best || score < SUGGESTION_SCORE) return undefined;
  return { candidate: best, score, ambiguous: second > score - AMBIGUITY_MARGIN };
}

/**
 * Strict form for acting without a question, such as a wake phrase: at most one near sound
 * differs in a name of 5 to 7 sounds (two halves at 8 or more), none in a shorter one.
 */
export function isSameSpokenName(heard: string, name: string, language?: string): boolean {
  const names = nameSounds(wordsOf(name));
  return heardSounds(wordsOf(heard), language).some((a) =>
    names.some((b) => {
      if (!a || !b) return false;
      const allowed = b.length <= 4 ? 0 : Math.floor(b.length / 4) / 2;
      return distance(a, b) <= allowed;
    }),
  );
}
