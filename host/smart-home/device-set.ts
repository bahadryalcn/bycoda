import type {
  SmartHomeControlAction,
  SmartHomeDomain,
} from "../../src/shared/model/host-contracts/smart-home";
import {
  foldSmartHomeText,
  isDisjoint,
  MAX_AMBIGUOUS_CANDIDATES,
  resolveSmartHomeEntity,
  scoreSmartHomeNameMatch,
  stripIgnorableCharacters,
  tokenForms,
  type MatchableSmartHomeEntity,
} from "./name-matcher";

/*
 * Resolves "salondaki ışıkları" into devices. One principle keeps a request from growing: nothing
 * in it is dropped silently. Every word and symbol must be the room, the device type, part of a
 * device's name, an action word or one of very few fillers. Otherwise the caller is asked.
 */

type Matchable = MatchableSmartHomeEntity & { deviceClass?: string };

export type SmartHomeTargetQuery = {
  entityId?: string;
  name?: string;
  area?: string;
  domain?: SmartHomeDomain;
  /** The caller means every match, in any language. */
  all?: boolean;
  action?: SmartHomeControlAction;
  /** Tell whether "kıs" (dim) and "kapat" (off) agree with the action. */
  brightnessPct?: number;
  hvacMode?: string;
};

export type SmartHomeTarget<T extends Matchable> =
  | { kind: "matched"; entity: T }
  /** `rooms` is set when the room, not the device, is unclear. It lists similar rooms. */
  | { kind: "ambiguous"; candidates: T[]; rooms?: string[] }
  | { kind: "not_found"; leftOut: T[] }
  /** `leftOut` look like they belong to the set but were not addressed for certain. */
  | { kind: "set"; entities: T[]; leftOut: T[] }
  /** Room and type are missing, or `words` could not be accounted for. */
  | { kind: "unclear"; words: string[] };

type DeviceType = {
  /** Folded singular words. */
  words: readonly string[];
  domain: SmartHomeDomain;
  /** Only these device classes, or devices named with one of the words. */
  classes?: readonly string[];
  /** First half of a two-word type such as "air conditioner". */
  prefix?: string;
};

const type = (words: string, domain: SmartHomeDomain, classes?: string, prefix?: string) =>
  ({
    words: words.split(" "),
    domain,
    ...(classes ? { classes: classes.split(" ") } : {}),
    ...(prefix ? { prefix } : {}),
  }) satisfies DeviceType;

/**
 * Turkish and English device types. Other languages reach a set with `all` and `domain`.
 * shortcut: two languages only, add words here when a language needs plurals without `all`.
 */
const DEVICE_TYPES: readonly DeviceType[] = [
  type("isik lamba aydinlatma ampul light lamp bulb", "light"),
  type("perde", "cover", "curtain shade blind"),
  type("curtain drape", "cover", "curtain"),
  type("panjur shutter", "cover", "shutter"),
  type("stor jaluzi blind shade", "cover", "blind shade"),
  type("kapi door", "cover", "door garage gate"),
  type("kapi door kilit lock", "lock"),
  type("klima termostat thermostat", "climate"),
  type("conditioner", "climate", undefined, "air"),
  type("televizyon tv television", "media_player", "tv"),
  type("hoparlor speaker", "media_player", "speaker"),
  type("vantilator fan", "fan"),
  type("supurge vacuum", "vacuum", undefined, "robot"),
  type("priz anahtar plug socket outlet switch", "switch"),
];
const LIGHT_TYPE = DEVICE_TYPES[0]!;

/** What "everything in this room" switches off. Plugs may feed a fridge, so they are left out. */
const ROOM_DOMAINS: ReadonlySet<string> = new Set(["light", "fan", "climate", "media_player"]);
const RELAY_DOMAINS: ReadonlySet<string> = new Set(["switch", "input_boolean"]);
/** One named thing with its own effect: never picked as a set. */
const NEVER_SET_DOMAINS: ReadonlySet<string> = new Set(["scene", "script", "alarm_control_panel"]);

/*
 * These words are compared before accents are folded: "ön" (front) is not "on". Keep the lists
 * this small. A word that can mean anything else, such as "her" or "both", must not be here.
 */
const FILLER_WORDS: ReadonlySet<string> = new Set(["the", "of", "in"]);
const ALL_WORDS: ReadonlySet<string> = new Set(
  "bütün butun tüm tum tümü tümünü tumunu hepsi hepsini all every everything herşey herşeyi".split(
    " ",
  ),
);
const THING_WORDS: ReadonlySet<string> = new Set(["şey", "şeyi", "şeyleri"]);
const isOff = ({ action, hvacMode }: SmartHomeTargetQuery) =>
  action === "turn_off" || (action === "set_hvac_mode" && hvacMode === "off");
const isOn = ({ action, hvacMode }: SmartHomeTargetQuery) =>
  action === "turn_on" || (action === "set_hvac_mode" && !!hvacMode && hvacMode !== "off");
/** Whether each action word agrees with the requested action. */
const ACTION_WORDS: Readonly<Record<string, (query: SmartHomeTargetQuery) => boolean>> = {
  kapat: (query) => isOff(query) || query.action === "close",
  aç: (query) => isOn(query) || query.action === "open",
  // Without a level, turn_on would not dim anything.
  kıs: ({ action, brightnessPct }) =>
    action === "volume_down" || (action === "turn_on" && brightnessPct !== undefined),
  kilitle: ({ action }) => action === "lock",
  close: ({ action }) => action === "close",
  open: ({ action }) => action === "open",
  off: isOff,
  on: isOn,
};

/** The whole home. Only together with "all" and a type, see `parseRequest`. */
const HOME_WORDS: ReadonlySet<string> = new Set(
  "ev evin evde evdeki evimin evimde evimdeki evimizin evimizde evimizdeki house home".split(" "),
);

/** "Dışında" (except) without its ending would be "dış" (outer), so these are checked first. */
const EXCEPTION = /^(?:disinda[a-z]*|haric(?:inde[a-z]*)?|except|excluding|but|without)$/;

/** Rooms are called "bedroom" or "living room", so these alone never name one. */
const ROOM_NOUNS: ReadonlySet<string> = new Set(["oda", "room", "kat", "floor"]);

type Token = {
  /** Lower case with accents, for the lists above. */
  raw: string;
  /** Folded text without inflection removed. */
  text: string;
  isWord: boolean;
};

/** Every visible part of a text: words, and each symbol or emoji on its own. */
function scan(text: string): Token[] {
  const visible = stripIgnorableCharacters(text.normalize("NFKC"));
  const parts =
    visible.match(
      /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:['\u2019][\p{L}\p{N}\p{M}]+)*|[^\s\p{M}\u200D]/gu,
    ) ?? [];
  return parts.map((part) => ({
    raw: part.replace(/İ/g, "i").toLowerCase(),
    text: foldSmartHomeText(part),
    isWord: /^[\p{L}\p{N}]/u.test(part),
  }));
}

type Role = Parameters<typeof tokenForms>[1];
/** Room names keep their number: "Kız Odası" and "Kızlar Odası" are two rooms. */
const formsOf = (token: Token, role: Role, isRoom = false) =>
  token.isWord ? tokenForms(token.text, role, isRoom) : new Set([token.text]);

const targetRole = (i: number, length: number): Role =>
  i > 0 && i === length - 1 ? "target-head" : "target-modifier";
const queryRole = (i: number, length: number): Role =>
  i === length - 1 ? "query-head" : "query-modifier";

/** The words of a device: its name and its ID, each as one phrase. */
const deviceTexts = (entity: Matchable) =>
  [
    entity.friendlyName,
    entity.entityId.slice(entity.entityId.indexOf(".") + 1).replace(/_/g, " "),
  ].map((text) =>
    scan(text).map((token, i, all) => ({
      token,
      forms: formsOf(token, targetRole(i, all.length)),
    })),
  );

type RoomMatch = { room: string; start: number; length: number; exact: boolean };

/**
 * Rooms whose complete name appears in the tokens. A symbol in a room name may be left unsaid only
 * when no room fits completely.
 */
function matchRooms(tokens: readonly Token[], rooms: readonly string[]): RoomMatch[] {
  const query = tokens.map((token, i) => formsOf(token, queryRole(i, tokens.length), true));
  const match = (wordsOnly: boolean) =>
    rooms.flatMap((room): RoomMatch[] => {
      const name = scan(room).filter(
        (token) => !FILLER_WORDS.has(token.raw) && (token.isWord || !wordsOnly),
      );
      if (name.length === 0) return [];
      const forms = name.map((token, i) => formsOf(token, targetRole(i, name.length), true));
      return tokens.flatMap((_, start) =>
        start + name.length <= tokens.length &&
        forms.every((form, i) => !isDisjoint(form, query[start + i]!))
          ? {
              room,
              start,
              length: name.length,
              exact: name.every((token, i) => token.text === tokens[start + i]!.text),
            }
          : [],
      );
    });
  const complete = match(false);
  return complete.length > 0 ? complete : match(true);
}

/** The longest name wins, then the exact one. Two rooms that fit equally well are a tie. */
function chooseRoom(tokens: readonly Token[], rooms: readonly string[]): RoomMatch[] {
  const matches = matchRooms(tokens, rooms);
  const length = Math.max(0, ...matches.map((item) => item.length));
  const longest = matches.filter((item) => item.length === length);
  const exact = longest.filter((item) => item.exact);
  return exact.length > 0 ? exact : longest;
}

/** Rooms sharing a word with the tokens, to offer when asking. */
function similarRooms(tokens: readonly Token[], rooms: readonly string[]): string[] {
  const query = tokens.map((token) => formsOf(token, "query-head"));
  return rooms.filter((room) =>
    scan(room).some(
      (token) =>
        !FILLER_WORDS.has(token.raw) &&
        query.some((form) => !isDisjoint(form, formsOf(token, "target-head"))),
    ),
  );
}

function typeWord(token: Token, deviceType: DeviceType): string | undefined {
  const forms = formsOf(token, "query-head");
  return deviceType.words.find((word) => forms.has(word));
}

/** "ışıklarını", "TV'leri", "switches": a plural ending right after the type word. */
const isPlural = ({ text }: Token, word: string) => {
  const plain = text.replace(/['\u2019]/g, "");
  return plain.startsWith(word) && /^(?:l[ae]r|e?s$)/.test(plain.slice(word.length));
};

const isNamedAs = (entity: Matchable, deviceType: DeviceType) =>
  deviceTexts(entity).some((text) =>
    text.some(({ token }) => typeWord(token, deviceType) !== undefined),
  );

/**
 * "bodrumdaki", "odasında", or "banyosunun" (of its bathroom): the word names a place, so it is
 * never taken for part of a device's name.
 */
const isPlace = (token: Token) => /(?:[dt][ae]ki|nd[ae]|[iu]n[iu]n)$/.test(token.text);

/** "Dışında", "except", "other than": a set with exceptions is never controlled. */
const exceptionWords = (words: readonly Token[]) =>
  words.flatMap(({ raw, text }, i) =>
    EXCEPTION.test(text)
      ? [raw]
      : raw === "other" && words[i + 1]?.raw === "than"
        ? ["other than"]
        : [],
  );

/**
 * Takes the action words out of a request. `contradicting` are those that name another action.
 * "On" and "off" count only after "turn" or "switch" or at the end: "on bahçe" is "ön bahçe" typed
 * without its dots. "Switch" is a verb only in front, because it is also a device.
 */
function readActionWords(words: readonly Token[], query: SmartHomeTargetQuery) {
  const end = words.at(-1)?.raw === "." ? words.length - 1 : words.length;
  const isParticle = (i: number) => words[i]?.raw === "on" || words[i]?.raw === "off";
  const isVerb = (i: number) => {
    const raw = words[i]?.raw;
    if (raw === "turn") return isParticle(i + 1) || isParticle(end - 1);
    const next = words[i + 1]?.raw ?? "";
    return (
      raw === "switch" &&
      i === 0 &&
      (isParticle(1) || (isParticle(end - 1) && (FILLER_WORDS.has(next) || ALL_WORDS.has(next))))
    );
  };
  const rest: Token[] = [];
  const contradicting: Token[] = [];
  for (const [i, word] of words.slice(0, end).entries()) {
    if (query.action !== undefined && isVerb(i)) continue;
    const isAction =
      query.action !== undefined &&
      Object.hasOwn(ACTION_WORDS, word.raw) &&
      (!isParticle(i) || i === end - 1 || (i > 0 && isVerb(i - 1)));
    if (!isAction) rest.push(word);
    else if (!ACTION_WORDS[word.raw]!(query)) contradicting.push(word);
  }
  return { rest, contradicting };
}

type Request = {
  all: boolean;
  /** "All" or `all: true` was given, not only a plural. */
  saidAll: boolean;
  deviceType?: DeviceType;
  room?: string;
  /** Rooms that fit equally well, or similar ones when the room is unknown. */
  unclearRooms?: string[];
  /** Neither room, type, action nor filler. Must be part of the name of each device. */
  rest: Token[];
  /** Words that cannot be part of a device's name because of where they stand. */
  misplaced: Token[];
  /** "2 ışığı": a count or a device's number, which only the owner knows. */
  count?: Token;
  /** Fillers only: the caller meant something that did not arrive. */
  empty: boolean;
};

/** Only locks can be locked, so "kapıyı kilitle" never means a lamp called "Kapı". */
const domainOf = ({ domain, action }: SmartHomeTargetQuery) =>
  domain ?? (action === "lock" || action === "unlock" ? "lock" : undefined);

/** `words` are the words of the name without action words. */
function parseRequest(
  words: readonly Token[],
  query: SmartHomeTargetQuery,
  rooms: readonly string[],
): Request {
  let saidAll = query.all === true;
  let namedAll = false;
  let tokens: Token[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    const isEverything = word.raw === "her" && THING_WORDS.has(words[i + 1]?.raw ?? "");
    if (isEverything) i++;
    if (isEverything || ALL_WORDS.has(word.raw)) namedAll = true;
    else if (!FILLER_WORDS.has(word.raw)) tokens.push(word);
  }
  saidAll ||= namedAll;

  const chosen = chooseRoom(tokens, rooms);
  const found = chosen[0];
  let namedHome = false;
  let unclearRooms: string[] | undefined;
  let beforeRoom: Token | undefined;
  let afterRoom = 0;
  if (found) {
    // Another room among the other words, such as "salon mutfak", is a tie as well.
    const others = [...tokens.slice(0, found.start), ...tokens.slice(found.start + found.length)];
    const tied = new Set([
      ...chosen.map(({ room }) => room),
      ...matchRooms(others, rooms).map(({ room }) => room),
    ]);
    if (chosen.length > 1 || tied.size > 1) unclearRooms = [...tied];
    beforeRoom = tokens[found.start - 1];
    afterRoom = found.start;
    tokens = others;
  }

  const domain = domainOf(query);
  const types = DEVICE_TYPES.filter((item) => !domain || item.domain === domain);
  let all = saidAll;
  let deviceType: DeviceType | undefined;
  let typeToken: Token | undefined;
  let count: Token | undefined;
  // The last type word is the device: "TV lights" are lights, "light switches" are switches.
  for (let i = tokens.length - 1; i >= 0 && !deviceType; i--) {
    for (const item of types) {
      const word = typeWord(tokens[i]!, item);
      if (!word) continue;
      deviceType = item;
      typeToken = tokens[i]!;
      all ||= isPlural(typeToken, word);
      const hasPrefix = item.prefix !== undefined && tokens[i - 1]?.text === item.prefix;
      const start = hasPrefix ? i - 1 : i;
      if (/^\d+$/.test(tokens[start - 1]?.text ?? "")) count = tokens[start - 1];
      if (start < afterRoom) afterRoom -= i + 1 - start;
      tokens = [...tokens.slice(0, start), ...tokens.slice(i + 1)];
      break;
    }
  }

  // "Evdeki tüm ışıkları" is the whole home, unless a room is itself called "Ev".
  if (!found && saidAll && tokens.length > 0) {
    namedHome = tokens.every(
      (token) =>
        HOME_WORDS.has(token.raw) &&
        !rooms.some((room) => formsOf(token, "query-head").has(foldSmartHomeText(room))),
    );
    if (namedHome) tokens = [];
  }

  // "yatak odası" when only "Oda" exists: a word in front of the room belongs to its name.
  const misplaced = tokens.filter(
    (token, i) =>
      found &&
      ((token === beforeRoom && token !== typeToken) || (i >= afterRoom && isPlace(token))),
  );
  if (!found && tokens.length > 0) {
    const similar = similarRooms(tokens, rooms);
    const isRoomNoun = (token: Token) =>
      [...formsOf(token, "query-head")].some((form) => ROOM_NOUNS.has(form));
    const namesUnknownRoom =
      rooms.length > 0
        ? tokens.some((token) => isRoomNoun(token) || isPlace(token))
        : tokens.length === 1 && isRoomNoun(tokens[0]!);
    if (similar.length > 0 || namesUnknownRoom) unclearRooms = similar;
  }
  return {
    all,
    saidAll,
    ...(deviceType ? { deviceType } : {}),
    ...(found ? { room: found.room } : {}),
    ...(unclearRooms ? { unclearRooms } : {}),
    rest: tokens,
    misplaced,
    ...(count ? { count } : {}),
    empty:
      query.name !== undefined &&
      !namedAll &&
      !namedHome &&
      !deviceType &&
      !found &&
      tokens.length === 0,
  };
}

/** The room an `area` argument names. All of it must fit one room. */
function resolveArea(
  area: string,
  rooms: readonly string[],
): { room: string } | { rooms: string[] } {
  const tokens = scan(area).filter((token) => !FILLER_WORDS.has(token.raw));
  const chosen = chooseRoom(tokens, rooms);
  const [match] = chosen;
  return chosen.length === 1 && match!.length === tokens.length
    ? { room: match!.room }
    : { rooms: similarRooms(tokens, rooms) };
}

const uniqueWords = (tokens: readonly Token[]) => [...new Set(tokens.map(({ raw }) => raw))];

/**
 * Resolves a spoken target. A plural, "all" or `all: true` means every device of one type; a
 * singular with several matches stays ambiguous. A type word never selects another domain. The
 * whole home is a set only when "all" and a type are given and nothing else.
 */
export function resolveSmartHomeTarget<T extends Matchable>(
  entities: readonly T[],
  query: SmartHomeTargetQuery,
  rooms: readonly string[],
): SmartHomeTarget<T> {
  const startsWithRoom = (entity: T, room: string) => {
    if (entity.area) return false;
    return deviceTexts(entity).some((text) =>
      chooseRoom(
        text.map(({ token }) => token),
        rooms,
      ).some((match) => match.start === 0 && match.room === room),
    );
  };
  /** One device by its name. An unassigned device may count for the room in its own name. */
  const byName = (name: string | undefined, room: string | undefined): SmartHomeTarget<T> => {
    const pool = room
      ? entities.filter((entity) => entity.area === room || startsWithRoom(entity, room))
      : entities;
    const result = resolveSmartHomeEntity(pool, {
      entityId: query.entityId,
      name,
      domain: domainOf(query),
    });
    if (result.kind === "not_found") return { kind: "not_found", leftOut: [] };
    // The matcher compares words only, so account for symbols here.
    const symbols = scan(name ?? "").filter((token) => !token.isWord);
    const matches = result.kind === "matched" ? [result.entity] : result.candidates;
    const missing = symbols.filter(({ text }) =>
      matches.some(
        (entity) =>
          ![...scan(entity.friendlyName), ...scan(entity.area ?? "")].some(
            (token) => token.text === text,
          ),
      ),
    );
    if (missing.length > 0) return { kind: "unclear", words: uniqueWords(missing) };
    // "Mutfağı" is not "Mutfak Geçiş" in the hallway when the kitchen is called "Kitchen".
    const isPartial = matches.some(
      (entity) => entity.area && scoreSmartHomeNameMatch(entity, name ?? "") < 300,
    );
    return !room && rooms.length > 0 && isPartial
      ? { kind: "ambiguous", candidates: matches, rooms: [] }
      : result;
  };

  if (query.entityId) return resolveById(entities, query);
  const words = scan(query.name ?? "");
  const scoreOf = (entity: T, name: string) => scoreSmartHomeNameMatch(entity, name);
  const exceptions = exceptionWords(words);
  if (
    exceptions.length > 0 &&
    !entities.some((entity) => scoreOf(entity, query.name ?? "") >= 400)
  ) {
    return { kind: "unclear", words: [...new Set(exceptions)] };
  }
  let areaRoom: string | undefined;
  if (query.area !== undefined) {
    const area = resolveArea(query.area, rooms);
    if ("rooms" in area) return { kind: "ambiguous", candidates: [], rooms: area.rooms };
    areaRoom = area.room;
  }
  if (query.action === "activate" || query.action === "run") return byName(query.name, areaRoom);
  if (query.domain && NEVER_SET_DOMAINS.has(query.domain)) {
    return query.all ? { kind: "unclear", words: [] } : byName(query.name, areaRoom);
  }

  // A device may be called "All off", so the name as given comes before the one without the
  // action words.
  const spoken = readActionWords(words, query);
  const plainName = spoken.rest
    .filter(({ raw }) => !FILLER_WORDS.has(raw))
    .map(({ raw }) => raw)
    .join(" ");
  const isFullName = entities.some((entity) => scoreOf(entity, query.name ?? "") >= 300);
  const name = isFullName ? query.name : plainName;
  if (spoken.contradicting.length > 0 && !isFullName) {
    return { kind: "unclear", words: uniqueWords(spoken.contradicting) };
  }
  const request = parseRequest(spoken.rest, query, rooms);
  const { all, deviceType, rest } = request;
  const named = byName(name, areaRoom);
  const best =
    named.kind === "matched"
      ? named.entity
      : named.kind === "ambiguous"
        ? named.candidates[0]
        : undefined;
  const nameScore = best ? scoreOf(best, name ?? "") : 0;
  const isElsewhere = best?.area && request.room && best.area !== request.room;
  // A device may be called "All off" or "Salon Işığı". In another room than its name says, only
  // the literal name counts, and "2 lambayı" may mean two lamps instead of "Lamba 2".
  const isExactName = nameScore >= (isElsewhere || request.count ? 400 : 300);
  const domain = deviceType?.domain ?? query.domain;
  if (isExactName && (!all || (!domain && !query.all))) return named;

  if (request.count) return { kind: "unclear", words: [request.count.raw] };
  if (request.unclearRooms) {
    return { kind: "ambiguous", candidates: [], rooms: request.unclearRooms };
  }
  if (areaRoom && request.room && areaRoom !== request.room) {
    return { kind: "ambiguous", candidates: [], rooms: [areaRoom, request.room] };
  }
  const room = areaRoom ?? request.room;
  if (!all && !deviceType) return byName(name, room);
  if (request.empty) return { kind: "unclear", words: [] };
  if (request.misplaced.length > 0) {
    return { kind: "unclear", words: uniqueWords(request.misplaced) };
  }

  let isWanted: (entity: T) => boolean;
  let looksWanted: (entity: T) => boolean;
  if (domain) {
    isWanted = (entity) =>
      entity.domain === domain &&
      (!deviceType?.classes ||
        deviceType.classes.includes(entity.deviceClass?.toLowerCase() ?? "") ||
        isNamedAs(entity, deviceType));
    looksWanted = (entity) =>
      domain === "light" && RELAY_DOMAINS.has(entity.domain) && isNamedAs(entity, LIGHT_TYPE);
  } else {
    if (!room || rest.length > 0 || query.action !== "turn_off") {
      return { kind: "unclear", words: uniqueWords(rest) };
    }
    isWanted = (entity) => ROOM_DOMAINS.has(entity.domain);
    looksWanted = (entity) => RELAY_DOMAINS.has(entity.domain);
  }
  if (all && !room && rest.length === 0 && !request.saidAll) return { kind: "unclear", words: [] };

  const restForms = rest.map((token, i) => formsOf(token, queryRole(i, rest.length)));
  /** Where the remaining words stand next to each other in a device's name or ID. */
  const phraseStarts = (entity: T) =>
    deviceTexts(entity).flatMap((text) =>
      text.flatMap((_, start) =>
        restForms.every(
          (form, i) => text[start + i] !== undefined && !isDisjoint(form, text[start + i]!.forms),
        )
          ? [start]
          : [],
      ),
    );
  const hasWord = (entity: T, form: ReadonlySet<string>) =>
    deviceTexts(entity).some((text) => text.some((part) => !isDisjoint(form, part.forms)));
  const fitsRest = (entity: T) =>
    rest.length === 0 ||
    (room ? restForms.every((form) => hasWord(entity, form)) : phraseStarts(entity).length > 0);

  const isHere = (entity: T) => !room || entity.area === room;
  const reachable = entities.filter((entity) => isWanted(entity) && isHere(entity));
  const found = reachable.filter(fitsRest);
  // With known rooms and none of them named, the words may be a room under another name:
  // "mutfağın ışıklarını" is not the "Mutfak Geçiş" lamp in the hallway. Only one device whose
  // complete name was said is certain.
  const isWholeName = (entity: T) =>
    foldSmartHomeText(entity.friendlyName) === rest.map(({ text }) => text).join(" ");
  const mayBeElsewhere =
    !room &&
    rooms.length > 0 &&
    rest.length > 0 &&
    found.some((entity) => entity.area && (all || !isWholeName(entity)));
  if (mayBeElsewhere) {
    return {
      kind: "ambiguous",
      candidates: found.slice(0, MAX_AMBIGUOUS_CANDIDATES),
      rooms: [],
    };
  }
  // Assignment decides. A name that only starts with the room is mentioned, not controlled.
  const leftOut = entities.filter(
    (entity) =>
      fitsRest(entity) &&
      ((looksWanted(entity) && isHere(entity)) ||
        (room !== undefined &&
          (isWanted(entity) || looksWanted(entity)) &&
          startsWithRoom(entity, room))),
  );

  if (!all) {
    // "salon ışığı" may also be a device of another type that is called that.
    if (found.length === 0) {
      const other = byName(name, room);
      if (other.kind !== "not_found") return other;
    }
    if (found.length === 1) return { kind: "matched", entity: found[0]! };
    if (found.length > 1) {
      return { kind: "ambiguous", candidates: found.slice(0, MAX_AMBIGUOUS_CANDIDATES) };
    }
  }
  if (found.length === 0) {
    if (rest.length === 0) return { kind: "not_found", leftOut };
    const unknown = rest.filter(
      (_, i) => !reachable.some((entity) => hasWord(entity, restForms[i]!)),
    );
    return { kind: "unclear", words: uniqueWords(unknown.length > 0 ? unknown : rest) };
  }
  // Without a known room the words may name one, and "Ebeveyn Yatak Odası" also contains "Yatak
  // Odası". A match in the middle of a name may be another room.
  if (!room && rest.length > 0 && found.some((entity) => !phraseStarts(entity).includes(0))) {
    return {
      kind: "ambiguous",
      candidates: found.slice(0, MAX_AMBIGUOUS_CANDIDATES),
      rooms: [],
    };
  }
  return { kind: "set", entities: found, leftOut };
}

function resolveById<T extends Matchable>(
  entities: readonly T[],
  query: SmartHomeTargetQuery,
): SmartHomeTarget<T> {
  const result = resolveSmartHomeEntity(entities, query);
  return result.kind === "not_found" ? { kind: "not_found", leftOut: [] } : result;
}
