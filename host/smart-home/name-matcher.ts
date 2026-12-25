import { replaceControlCharacters } from "../../src/shared/lib/controlCharacters";
import { truncateCodeUnits, truncateGraphemes } from "../../src/shared/lib/text/truncate";
import type { SmartHomeDomain } from "../../src/shared/model/host-contracts/smart-home";

/** Minimal entity metadata needed for multilingual name and area matching. */
export type MatchableSmartHomeEntity = {
  entityId: string;
  domain: SmartHomeDomain;
  friendlyName: string;
  area?: string;
  state: string;
};

export type SmartHomeEntityResolution<
  T extends MatchableSmartHomeEntity = MatchableSmartHomeEntity,
> = { kind: "matched"; entity: T } | { kind: "ambiguous"; candidates: T[] } | { kind: "not_found" };

export const MAX_AMBIGUOUS_CANDIDATES = 12;

/**
 * Removes characters that are invisible or change how the text around them is displayed: format
 * and bidirectional controls, C1 controls and blank fillers. Keeps the joiner inside emoji.
 */
export function stripIgnorableCharacters(text: string): string {
  return text
    .replace(/(?<!\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)\u200D/gu, "")
    .replace(/(?!\u200D)[\p{Cf}\u0080-\u009F\u115F\u1160\u3164\uFFA0]/gu, "");
}

/**
 * Cleans an external Home Assistant string (friendly_name, area, state, source) into one line of
 * plain text of at most `maxLength` graphemes and UTF-16 units, so it always fits its schema.
 */
export function sanitizeUntrustedLabel(value: unknown, maxLength = 160): string {
  if (typeof value !== "string") return "";
  // Bound the work first: a hostile label can be megabytes long.
  const visible = stripIgnorableCharacters(truncateCodeUnits(value, maxLength * 20));
  const cleaned = replaceControlCharacters(visible, " ").replace(/\s+/g, " ").trim();
  return truncateCodeUnits(truncateGraphemes(cleaned, maxLength), maxLength);
}

/**
 * Case- and diacritic-insensitive fold across scripts, preserving Turkish I/İ/ı/ç/ğ/ö/ş/ü
 * alongside Latin accents (NFKC + NFD combining-mark removal) and non-Latin Unicode scripts.
 */
export function foldSmartHomeText(text: string): string {
  const normalized = stripIgnorableCharacters(text.normalize("NFKC"))
    // Handle letters that do not decompose via NFD (Turkish I/İ/ı, Vietnamese đ/Đ, Polish ł/Ł, German ß).
    .replace(/[İIı]/g, "i")
    .replace(/[đĐ]/g, "d")
    .replace(/[łŁ]/g, "l")
    .replace(/ß/g, "ss")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
  return normalized.trim();
}

type TokenRole =
  /** Query word before the last one: "Ali'nin", "odasındaki". Never dative or accusative. */
  | "query-modifier"
  /** Last query word, which carries the case of the sentence: "lambasını". */
  | "query-head"
  /** The only query word: "klimayı". */
  | "query-single"
  | "target-modifier"
  | "target-head";

/** Folded Turkish suffixes. The number is the shortest stem that may remain. */
const GENITIVE = [
  ["nin", 2],
  ["nun", 2],
  ["in", 2],
  ["un", 2],
] as const;
const RELATIVE = ["ndaki", "ndeki", "daki", "deki", "taki", "teki"].map((s) => [s, 2] as const);
const LOCATIVE = ["nda", "nde", "da", "de", "ta", "te"].map((s) => [s, 3] as const);
const ACCUSATIVE = [
  ["ni", 2],
  ["nu", 2],
  ["yi", 2],
  ["yu", 2],
  ["i", 3],
  ["u", 3],
] as const;
const ABLATIVE = ["ndan", "nden", "dan", "den", "tan", "ten"].map((s) => [s, 3] as const);
const DATIVE = ["na", "ne", "ya", "ye", "a", "e"].map((s) => [s, 3] as const);
const PLURAL = [
  ["ler", 2],
  ["lar", 2],
] as const;
/** "odası", "lambası": safe anywhere, because hardly any proper name ends like this. */
const POSSESSIVE_AFTER_VOWEL = [
  ["si", 3],
  ["su", 3],
] as const;
/** "ışığı": only for the last word, or "Nuri" would become "Nur". */
const POSSESSIVE_AFTER_CONSONANT = [
  ["i", 3],
  ["u", 3],
] as const;
const FIRST_PERSON = ["imiz", "umuz", "miz", "muz", "im", "um", "m"].map((s) => [s, 2] as const);

type Suffixes = readonly (readonly [string, number])[];

/** The given words plus each word without one of the suffixes, with "ğ, d, b" hardened back. */
function withoutSuffix(words: ReadonlySet<string>, ...groups: Suffixes[]): Set<string> {
  const out = new Set(words);
  for (const word of words) {
    for (const [suffix, minStem] of groups.flat()) {
      if (!word.endsWith(suffix) || word.length - suffix.length < minStem) continue;
      const stem = word.slice(0, -suffix.length);
      if (suffix === "m" && !/[aeiou]$/.test(stem)) continue;
      out.add(stem);
      if (!/^[iu]/.test(suffix) || stem.length < 3) continue;
      if (stem.endsWith("g")) out.add(`${stem.slice(0, -1)}k`);
      else if (stem.endsWith("d")) out.add(`${stem.slice(0, -1)}t`);
      else if (stem.endsWith("b")) out.add(`${stem.slice(0, -1)}p`);
    }
  }
  return out;
}

/**
 * Word forms under which a token may match. A device name is not inflected for the sentence, so
 * "Aliye" there is never "to Ali". A spoken word loses only the endings its position allows, and
 * an apostrophe marks where a proper name ends. Never compares by edit distance. `isRoom` is for
 * room names: "Kızlar Odası" is not "Kız Odası", and "Ekin" is not "Ek" plus an ending.
 */
export function tokenForms(rawToken: string, role: TokenRole, isRoom = false): ReadonlySet<string> {
  const folded = foldSmartHomeText(rawToken);
  if (!folded) return new Set();
  const apostrophe = folded.search(/['\u2019]/);
  if (apostrophe >= 2) {
    const stem = withoutSuffix(new Set([folded.slice(0, apostrophe)]), POSSESSIVE_AFTER_VOWEL);
    return isRoom ? stem : withoutSuffix(stem, PLURAL);
  }
  const base = folded.replace(/['\u2019]/g, "");
  let forms = new Set([base]);
  if (!/^[a-z]+$/.test(base)) return forms;

  if (role === "query-modifier") {
    forms = withoutSuffix(forms, GENITIVE, RELATIVE, LOCATIVE);
  } else if (role === "query-head") {
    forms = withoutSuffix(forms, GENITIVE, RELATIVE, LOCATIVE, ACCUSATIVE, ABLATIVE, DATIVE);
  } else if (role === "query-single") {
    forms = withoutSuffix(forms, GENITIVE, RELATIVE, LOCATIVE, ACCUSATIVE, ABLATIVE);
  } else {
    // "Mutfağın Işığı" as a device name; longer stems keep "Selin" and "Metin" whole.
    forms = withoutSuffix(
      forms,
      GENITIVE.map(([suffix]) => [suffix, 4] as const),
    );
  }
  if (role.startsWith("query")) forms = withoutSuffix(forms, FIRST_PERSON);
  forms = withoutSuffix(forms, POSSESSIVE_AFTER_VOWEL);
  if (role !== "query-modifier" && role !== "target-modifier") {
    forms = withoutSuffix(forms, POSSESSIVE_AFTER_CONSONANT);
  }
  if (isRoom) return new Set([...forms].filter((form) => form === base || form.length >= 3));
  forms = withoutSuffix(forms, PLURAL);

  // English plurals ("lights", "switches").
  if (base.length >= 5 && base.endsWith("es")) forms.add(base.slice(0, -2));
  if (base.length >= 4 && base.endsWith("s") && !base.endsWith("ss")) forms.add(base.slice(0, -1));
  return forms;
}

/** Every stem a spoken token may have as the last word of a request, e.g. "ışığını" as "isik". */
export function expandSmartHomeTokenStems(rawToken: string): ReadonlySet<string> {
  return tokenForms(rawToken, "query-head");
}

/** Splits text into normalized word tokens while keeping apostrophe suffixes attached. */
export function tokenizeSmartHomeText(text: string): string[] {
  const folded = foldSmartHomeText(text);
  if (!folded) return [];
  return folded.match(/[\p{L}\p{N}]+(?:['\u2019][\p{L}\p{N}]+)*/gu) ?? [];
}

export type TokenForms = readonly ReadonlySet<string>[];

export function queryForms(text: string, isRoom = false): TokenForms {
  const tokens = tokenizeSmartHomeText(text);
  const last = tokens.length === 1 ? "query-single" : "query-head";
  return tokens.map((token, i) =>
    tokenForms(token, i === tokens.length - 1 ? last : "query-modifier", isRoom),
  );
}

export function targetForms(text: string | undefined, isRoom = false): TokenForms {
  const tokens = tokenizeSmartHomeText(text ?? "");
  return tokens.map((token, i) =>
    tokenForms(token, i > 0 && i === tokens.length - 1 ? "target-head" : "target-modifier", isRoom),
  );
}

export const isDisjoint = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  ![...a].some((form) => b.has(form));

/** Every token of `a` has a matching token in `b`. */
export function allTokensMatch(a: TokenForms, b: TokenForms): boolean {
  return a.length > 0 && a.every((form) => b.some((other) => !isDisjoint(form, other)));
}

export function sameTokens(a: TokenForms, b: TokenForms): boolean {
  return a.length === b.length && allTokensMatch(a, b) && allTokensMatch(b, a);
}

/** Part of a word counts only where words are not separated by spaces: "Ali" is not "Aliye". */
const UNSPACED_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;

/** True when an entity's area matches a spoken or typed area filter. */
export function matchSmartHomeArea(entityArea: string | undefined, queryArea: string): boolean {
  if (!entityArea) return false;
  const qFolded = foldSmartHomeText(queryArea);
  const aFolded = foldSmartHomeText(entityArea);
  if (!qFolded || !aFolded) return false;
  return (
    qFolded === aFolded ||
    allTokensMatch(queryForms(queryArea, true), targetForms(entityArea, true)) ||
    (UNSPACED_SCRIPT.test(qFolded) && aFolded.includes(qFolded))
  );
}

/** Entities in the queried area. A room called exactly that wins: "oda" is not "yatak odası". */
export function filterBySmartHomeArea<T extends { area?: string }>(
  entities: readonly T[],
  queryArea: string,
): T[] {
  const query = queryForms(queryArea, true);
  const matching = entities.filter((entity) => matchSmartHomeArea(entity.area, queryArea));
  const exact = matching.filter((entity) => sameTokens(query, targetForms(entity.area, true)));
  return exact.length > 0 ? exact : matching;
}

/**
 * Scores how specifically an entity matches a spoken/typed name query.
 * Higher score wins; ties at the highest score are reported as ambiguous.
 * 0 = no match.
 */
export function scoreSmartHomeNameMatch(
  entity: MatchableSmartHomeEntity,
  queryName: string,
): number {
  const qFolded = foldSmartHomeText(queryName);
  if (!qFolded) return 0;

  // Tier 5: exact entity_id match.
  if (entity.entityId.toLowerCase() === qFolded) return 500;

  const objectId = entity.entityId.includes(".")
    ? entity.entityId.slice(entity.entityId.indexOf(".") + 1)
    : entity.entityId;
  const friendlyFolded = foldSmartHomeText(entity.friendlyName);
  const areaFolded = entity.area ? foldSmartHomeText(entity.area) : "";
  const combinedFolded = areaFolded ? `${areaFolded} ${friendlyFolded}` : friendlyFolded;

  // Tier 4: exact folded friendly name or exact "<area> <friendlyName>" or exact object_id.
  if (
    friendlyFolded === qFolded ||
    combinedFolded === qFolded ||
    objectId.toLowerCase() === qFolded
  ) {
    return 400;
  }

  // Room words follow the stricter rules for rooms, so their forms are kept apart by a mark.
  const asRoom = (forms: ReadonlySet<string>) => [...forms].map((form) => `@${form}`);
  const roomQuery = queryForms(queryName, true);
  const query = queryForms(queryName).map(
    (forms, i) => new Set([...forms, ...asRoom(roomQuery[i]!)]),
  );
  const friendly = targetForms(entity.friendlyName);
  const area = targetForms(entity.area, true).map((forms) => new Set(asRoom(forms)));
  const object = targetForms(objectId.replace(/_/g, " "));

  // Tier 3: exact stemmed token set match against friendlyName or "<area> <friendlyName>".
  if (
    sameTokens(query, friendly) ||
    (area.length > 0 && sameTokens(query, [...area, ...friendly])) ||
    sameTokens(query, object)
  ) {
    return 300;
  }

  // Tier 2: all query tokens match target tokens (via exact or Turkish/plural stems).
  if (allTokensMatch(query, [...area, ...friendly, ...object])) {
    return 200;
  }

  // Tier 1: part of an unspaced label, or the end of a compound ("Lampe" in "Stehlampe").
  if (
    (qFolded.length >= 2 && UNSPACED_SCRIPT.test(qFolded) && combinedFolded.includes(qFolded)) ||
    (/^[a-z]{5,}$/.test(qFolded) &&
      tokenizeSmartHomeText(entity.friendlyName).some((token) => token.endsWith(qFolded)))
  ) {
    return 100;
  }

  return 0;
}

/**
 * Resolves a single entity by exact entityId or spoken/typed name with optional area and domain
 * filters. Returns `ambiguous` with bounded candidates whenever multiple entities tie at the top
 * match tier so the caller does nothing instead of guessing.
 */
export function resolveSmartHomeEntity<T extends MatchableSmartHomeEntity>(
  entities: readonly T[],
  query: {
    entityId?: string;
    name?: string;
    area?: string;
    domain?: SmartHomeDomain;
  },
): SmartHomeEntityResolution<T> {
  let pool = entities.slice();
  if (query.domain) {
    pool = pool.filter((entity) => entity.domain === query.domain);
  }
  if (query.entityId) {
    const targetId = query.entityId.trim().toLowerCase();
    const exact = pool.find((entity) => entity.entityId.toLowerCase() === targetId);
    if (!exact) return { kind: "not_found" };
    if (query.area && !matchSmartHomeArea(exact.area, query.area)) return { kind: "not_found" };
    return { kind: "matched", entity: exact };
  }
  if (query.area) pool = filterBySmartHomeArea(pool, query.area);
  if (!query.name) return { kind: "not_found" };

  let bestScore = 0;
  let bestMatches: T[] = [];
  for (const entity of pool) {
    const score = scoreSmartHomeNameMatch(entity, query.name);
    if (score <= 0) continue;
    if (score > bestScore) {
      bestScore = score;
      bestMatches = [entity];
    } else if (score === bestScore) {
      bestMatches.push(entity);
    }
  }
  if (bestMatches.length === 0) return { kind: "not_found" };
  if (bestMatches.length === 1) return { kind: "matched", entity: bestMatches[0]! };
  return {
    kind: "ambiguous",
    candidates: bestMatches.slice(0, MAX_AMBIGUOUS_CANDIDATES),
  };
}
