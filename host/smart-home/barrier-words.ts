import { foldSmartHomeText, stripIgnorableCharacters } from "./name-matcher";

export type BarrierWordCategory = "access" | "alarm";

export type BarrierMatchResult = {
  hasAccessBarrier: boolean;
  hasAlarmOrSiren: boolean;
  matchedCategories: BarrierWordCategory[];
};

/*
 * Door, gate, garage, lock and alarm words in the languages of `src/shared/i18n/locales/`.
 * This list only tightens the gate: relays ask without it, unless the owner marked them. A match
 * asks for approval; a missing word never grants anything. Words that name an entrance area
 * ("Giriş", "Eingang", "玄関") are left out: they describe where a lamp hangs, not a barrier.
 */

/** Short words that mean something else inside longer ones. */
const ACCESS_WORDS = new Set(
  [
    "gate gates lock locks slot sloten latch barrier hek hekken", // en, nl
    "puerta puertas cancela reja verja gache porte portes porta portas", // es, fr, it, pt
    "portao portoes tranca trava sbarra riegel", // pt, it, de
    "brama bramy bramie bramka bramki wrota furtka furtki", // pl
    "cua cong khoa gara palang замок замка", // vi, id, ru, uk
  ].flatMap((line) => line.split(" ")),
);

/** Distinctive anywhere in a word: compounds and inflections such as "dışkapısını". */
const ACCESS_PARTS =
  /door|garag|garaj|garaz|garasi|deadbolt|kapi|kilit|kilid|bariyer|kepen[kg]|schloss|schranke|portail|portillon|porton|serrur|verrou|cerradur|cerroj|cochera|barrer|barrier|cancell[oie]|serratur|lucchett|fechadur|deur|poort|slagboom|grendel|drzwi|zamek|zamk|szlaban|pintu|gerbang|kunci|gembok|двер|гараж|калитк|хвіртк|шлагбаум/;
const ACCESS_STARTS = /^(?:gate|lock|latch|furtk|ворот|воріт|замк)/;
const ACCESS_ENDS = /(?:gate|lock|slot|puerta)$/;
/** German "Tür" and "Tor" are too short to match freely ("Kultur", "Motor", "Turuncu"). */
const GERMAN_BARRIER =
  /^(?:haus|garten|garagen|hof|hinter|vorder|keller|balkon|terrassen|wohnungs|eingangs|neben|seiten|schiebe|roll|einfahrts?|sektional|schwenk|dreh)?(?:tue?r(?:en|e)?|tore?)(?:oe?ffner|antrieb|motor|relais|schalter|steuerung)?$/;
/** Ordinary words that merely start like a barrier word. The rest of the word still counts. */
const ORDINARY_STARTS = /^(?:outdoor|indoor|clock|block|gateway)/;

const ALARM_PARTS =
  /alarm|allarm|siren|sirine|syren|guvenli[kg]|сигнализац|сигналізац|сирен|тревог|тривог/;

const fold = (words: string) => words.split(" ").map(foldSmartHomeText);

/** Scripts written without spaces, and phrases. Compared after folding. */
const ACCESS_CUES = [
  ...fold("باب بواب كراج جراج مرأب قفل اقفال"),
  ...fold("दरवाज द्वार गेट गैरेज गैराज ताला लॉक"),
  ...fold("ドア 扉 門 ゲート ガレージ シャッター 車庫 鍵 ロック 錠"),
  ...fold("대문 차고 게이트 자물쇠 도어 잠금"),
  ...fold("门 闸 车库 锁 鎖"),
  "nha xe",
];
const ALARM_CUES = [
  ...fold("انذار صفار سارين अलार्म सायरन"),
  ...fold("アラーム 警報 サイレン 防犯 알람 경보 사이렌 보안 警报 报警 報警 警笛 安防"),
  "bao dong",
  "coi hu",
  "chuong bao",
];
/** Outdoor, indoor, clock, block and gateway again, only where a Japanese or Korean word starts. */
const ORDINARY_CUES = new RegExp(
  `(?<!\\p{L})(?:${fold("アウトドア インドア クロック ブロック ゲートウェイ 아웃도어 인도어 게이트웨이").join("|")})`,
  "gu",
);
const KOREAN_DOOR = foldSmartHomeText("문");
const KOREAN_DOOR_OPEN = foldSmartHomeText("문열");

/** Latin mixed with Cyrillic or Greek lookalikes in one word is a disguise ("gаrage"). */
const MIXED_SCRIPT_WORD =
  /(?=\p{L}*\p{Script=Latin})(?=\p{L}*(?:\p{Script=Cyrillic}|(?![μω])\p{Script=Greek}))\p{L}+/u;

function wordsOf(text: string): string[] {
  const plain = stripIgnorableCharacters(text.normalize("NFKC"));
  const split = plain
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2");
  // Both spellings: "FrontDoorRelay" needs the split, "GaRage" needs the joined word.
  return [plain, split].flatMap((variant) => foldSmartHomeText(variant).match(/\p{L}+/gu) ?? []);
}

function isAccessWord(word: string): boolean {
  const rest = word.replace(ORDINARY_STARTS, "");
  return (
    ACCESS_WORDS.has(rest) ||
    ACCESS_PARTS.test(rest) ||
    ACCESS_STARTS.test(rest) ||
    ACCESS_ENDS.test(rest) ||
    GERMAN_BARRIER.test(rest) ||
    rest.endsWith(KOREAN_DOOR) ||
    rest.startsWith(KOREAN_DOOR_OPEN)
  );
}

/**
 * Checks whether an entity's ID, name, area or device class suggests a door, gate, garage or lock,
 * or an alarm or siren. Pass the complete text, not a shortened label.
 */
export function detectBarrierWords(input: {
  entityId?: string;
  friendlyName?: string;
  area?: string;
  deviceClass?: string;
}): BarrierMatchResult {
  let hasAccessBarrier = false;
  let hasAlarmOrSiren = false;
  const objectId = input.entityId?.slice(input.entityId.indexOf(".") + 1);
  for (const field of [objectId, input.friendlyName, input.area, input.deviceClass]) {
    if (!field) continue;
    const words = wordsOf(field);
    const folded = foldSmartHomeText(field).replace(ORDINARY_CUES, " ");
    hasAccessBarrier ||=
      words.some((word) => MIXED_SCRIPT_WORD.test(word) || isAccessWord(word)) ||
      ACCESS_CUES.some((cue) => folded.includes(cue));
    hasAlarmOrSiren ||=
      words.some((word) => ALARM_PARTS.test(word)) ||
      ALARM_CUES.some((cue) => folded.includes(cue));
  }
  const matchedCategories: BarrierWordCategory[] = [];
  if (hasAccessBarrier) matchedCategories.push("access");
  if (hasAlarmOrSiren) matchedCategories.push("alarm");
  return { hasAccessBarrier, hasAlarmOrSiren, matchedCategories };
}
