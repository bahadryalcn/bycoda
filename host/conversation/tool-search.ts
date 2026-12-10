const MIN_PREFIX_LENGTH = 3;
const MAX_TOKENIZE_CHARS = 8_192;
const MAX_COMPOUND_WORD_LEN = 64;

const ONE_WAY_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  auth: ["login", "token", "credential"],
  cfg: ["setting"],
  cmd: ["exec", "shell"],
  db: ["sql", "query"],
  dir: ["folder", "path"],
  doc: ["documentation"],
  pr: ["pull", "request"],
};

const BIDIRECTIONAL_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["auth", "oauth"],
  ["cfg", "config"],
  ["cmd", "command"],
  ["db", "database"],
  ["dir", "directory"],
  ["doc", "document"],
  ["env", "environment"],
  ["k8s", "kubernetes"],
  ["msg", "message"],
  ["repo", "repository"],
];

const SYNONYM_MAP: ReadonlyMap<string, readonly string[]> = (() => {
  const map = new Map<string, Set<string>>();
  const add = (from: string, to: string) => {
    let set = map.get(from);
    if (!set) {
      set = new Set();
      map.set(from, set);
    }
    set.add(to);
  };
  for (const [key, values] of Object.entries(ONE_WAY_SYNONYMS)) {
    for (const value of values) add(key, value);
  }
  for (const [left, right] of BIDIRECTIONAL_PAIRS) {
    add(left, right);
    add(right, left);
  }
  return new Map([...map].map(([key, set]) => [key, [...set]]));
})();

function normalizeToken(token: string): string {
  if (token.length > 4 && token.endsWith("ies")) return `${token.slice(0, -3)}y`;
  if (token.length > 4 && /(?:ch|sh|x|ss|zz|tus|ias|bus)es$/.test(token)) return token.slice(0, -2);
  if (token.length > 3 && /[^su]s$/.test(token)) return token.slice(0, -1);
  return token;
}

function splitCamelWord(word: string): string[] {
  // Fixed-width character classes guarantee O(N) execution even on long uppercase runs.
  const split = word
    .replace(/([A-Z][A-Z])s(?=$|[^a-z])/g, "$1 ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .toLowerCase();
  return (split.match(/[\p{L}\p{N}]+/gu) ?? []).map(normalizeToken);
}

/** Splits camelCase, snake_case, kebab-case and prose into normalized lowercase search tokens. */
export function tokenizeSearchText(value: string): string[] {
  const bounded = value.length > MAX_TOKENIZE_CHARS ? value.slice(0, MAX_TOKENIZE_CHARS) : value;
  const words = bounded.match(/[\p{L}\p{N}]+/gu) ?? [];
  const result: string[] = [];
  for (const word of words) {
    for (const part of splitCamelWord(word)) result.push(part);
  }
  return result;
}

/**
 * Indexes document text into both split sub-tokens and whole normalized compound words so
 * mixed-case identifiers such as `GitHub`, `OAuth`, `iOS`, and `devServers` match both
 * compound (`github`, `oauth`, `ios`) and split (`git`, `hub`, `dev`, `server`) queries.
 */
function indexSearchText(value: string): string[] {
  const bounded = value.length > MAX_TOKENIZE_CHARS ? value.slice(0, MAX_TOKENIZE_CHARS) : value;
  const words = bounded.match(/[\p{L}\p{N}]+/gu) ?? [];
  const result: string[] = [];
  for (const word of words) {
    const parts = splitCamelWord(word);
    for (const part of parts) result.push(part);
    if (parts.length > 1 && word.length <= MAX_COMPOUND_WORD_LEN) {
      const whole = normalizeToken(word.toLowerCase());
      if (whole && !parts.includes(whole)) result.push(whole);
    }
  }
  return result;
}

export type SearchDocument = {
  exactKeys?: readonly string[];
  identity: string;
  aliases?: string;
  parameters?: readonly string[];
  prose: string;
  /** Optional raw text checked by substring fallback when short queries match no full token. */
  fallbackText?: string;
};

export type SearchScore = {
  exact: boolean;
  score: number;
};

function hasPrefix(tokens: readonly string[], term: string): boolean {
  if (term.length < MIN_PREFIX_LENGTH) return false;
  return tokens.some((token) => token.startsWith(term));
}

function scoreTerm(
  term: string,
  identityList: readonly string[],
  identitySet: ReadonlySet<string>,
  aliasList: readonly string[],
  aliasSet: ReadonlySet<string>,
  paramList: readonly string[],
  paramSet: ReadonlySet<string>,
  proseList: readonly string[],
  proseSet: ReadonlySet<string>,
): number {
  if (identitySet.has(term)) return 6;
  if (aliasSet.has(term)) return 5;
  if (hasPrefix(identityList, term) || hasPrefix(aliasList, term)) return 3;
  if (paramSet.has(term)) return 3;
  if (proseSet.has(term)) return 2;
  if (hasPrefix(paramList, term) || hasPrefix(proseList, term)) return 1;
  const synonyms = SYNONYM_MAP.get(term);
  if (synonyms) {
    if (synonyms.some((syn) => identitySet.has(syn) || aliasSet.has(syn))) return 2;
    if (synonyms.some((syn) => paramSet.has(syn) || proseSet.has(syn))) return 1;
  }
  return 0;
}

/** Scores a tool or server document against a query with identity, alias, parameter, prose and prefix matching. */
export function scoreSearchDocument(query: string, doc: SearchDocument): SearchScore {
  const rawQuery = query.trim();
  if (!rawQuery) return { exact: false, score: 0 };
  const normalizedQuery = rawQuery.toLocaleLowerCase("en");

  const exact = !!doc.exactKeys?.some((key) => key.toLowerCase() === normalizedQuery);
  const rawWords = rawQuery.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!rawWords.length) {
    const matched =
      exact || (!!doc.fallbackText && doc.fallbackText.toLowerCase().includes(normalizedQuery));
    return { exact, score: matched ? 1 : 0 };
  }

  const identityList = indexSearchText(doc.identity);
  const identitySet = new Set(identityList);
  const aliasList = doc.aliases ? indexSearchText(doc.aliases) : [];
  const aliasSet = new Set(aliasList);
  const paramList = doc.parameters?.length ? indexSearchText(doc.parameters.join(" ")) : [];
  const paramSet = new Set(paramList);
  const proseList = indexSearchText(doc.prose);
  const proseSet = new Set(proseList);

  const seenTerms = new Set<string>();
  let score = 0;
  for (const word of rawWords) {
    const parts = [...new Set(splitCamelWord(word))];
    const whole = normalizeToken(word.toLowerCase());
    if (parts.length > 1) {
      if (seenTerms.has(whole)) continue;
      seenTerms.add(whole);
      const wholeScore = scoreTerm(
        whole,
        identityList,
        identitySet,
        aliasList,
        aliasSet,
        paramList,
        paramSet,
        proseList,
        proseSet,
      );
      let splitScore = 0;
      for (const part of parts) {
        if (seenTerms.has(part)) continue;
        seenTerms.add(part);
        splitScore += scoreTerm(
          part,
          identityList,
          identitySet,
          aliasList,
          aliasSet,
          paramList,
          paramSet,
          proseList,
          proseSet,
        );
      }
      score += Math.max(wholeScore, splitScore);
    } else if (parts[0] && !seenTerms.has(parts[0])) {
      seenTerms.add(parts[0]);
      score += scoreTerm(
        parts[0],
        identityList,
        identitySet,
        aliasList,
        aliasSet,
        paramList,
        paramSet,
        proseList,
        proseSet,
      );
    }
  }

  if (
    score === 0 &&
    !exact &&
    doc.fallbackText &&
    doc.fallbackText.toLowerCase().includes(normalizedQuery)
  ) {
    score = 1;
  }

  return { exact, score };
}

/** Ranks an unindexed connection name against a search query, supporting exact and prefix matches. */
export function rankConnectionName(name: string, query: string): number {
  const rawQuery = query.trim();
  if (!rawQuery) return 0;
  if (name.toLowerCase() === rawQuery.toLowerCase()) return 100;
  const tokens = indexSearchText(name);
  const tokenSet = new Set(tokens);
  const seen = new Set<string>();
  let score = 0;
  for (const word of rawQuery.match(/[\p{L}\p{N}]+/gu) ?? []) {
    const parts = [...new Set(splitCamelWord(word))];
    const whole = normalizeToken(word.toLowerCase());
    const candidates = parts.length > 1 ? [whole, ...parts] : parts;
    let best = 0;
    for (const term of candidates) {
      if (seen.has(term)) continue;
      seen.add(term);
      if (tokenSet.has(term)) best = Math.max(best, 2);
      else if (hasPrefix(tokens, term)) best = Math.max(best, 1);
    }
    score += best;
  }
  return score;
}
