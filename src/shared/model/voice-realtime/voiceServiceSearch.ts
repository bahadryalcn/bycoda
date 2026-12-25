/**
 * Everyday Turkish and English words for mail, calendar, home, web and repair tools.
 * Search only: these words never authorize an operation. All words are already normalized
 * (lower case, dotless i as i, no marks).
 */

/** Plural, possessive and case endings in their order, such as -ler-im-i in "maillerimi". */
const SUFFIX =
  /^(?:l[ae]r)?(?:[iu]m[iu]z|[iu]n[iu]z|[iu]?m|[iu]n|s?[iu])?(?:[ny]?[aeiu]|n?[dt][ae]n?|[ny]?[iu]n|yl[ae])?$/;
const stem = (words: readonly string[]) => (word: string) =>
  words.some(
    (base) => word === base || (word.startsWith(base) && SUFFIX.test(word.slice(base.length))),
  );
const exact = (words: readonly string[]) => (word: string) => words.includes(word);

type Verb = [action: string, matches: (word: string) => boolean];
type Service = {
  noun: (word: string) => boolean;
  /** First match wins; `fallback` answers a request that names only the thing. */
  verbs: Verb[];
  fallback: string;
};

const services: Service[] = [
  {
    noun: stem(["mail", "mails", "email", "emails", "eposta", "gmail"]),
    verbs: [
      ["mail.markRead", exact(["okundu"])],
      ["mail.draft", stem(["taslak", "taslag", "draft"])],
      ["mail.reply", exact(["reply", "yanitla", "cevapla", "answer"])],
      ["mail.archive", exact(["archive", "arsivle"])],
      ["mail.send", exact(["send", "write", "gonder", "yolla", "at", "yaz"])],
      ["mail.search", exact(["search", "find", "ara", "bul"])],
    ],
    fallback: "mail.list",
  },
  {
    noun: stem([
      "takvim",
      "ajanda",
      "toplanti",
      "randevu",
      "calendar",
      "calendars",
      "meeting",
      "meetings",
      "appointment",
      "appointments",
    ]),
    verbs: [
      ["calendar.delete", exact(["delete", "remove", "cancel", "sil", "iptal"])],
      [
        "calendar.update",
        exact(["update", "move", "change", "reschedule", "tasi", "ertele", "degistir", "guncelle"]),
      ],
      [
        "calendar.create",
        exact([
          "add",
          "create",
          "new",
          "schedule",
          "book",
          "ekle",
          "olustur",
          "koy",
          "ayarla",
          "yeni",
        ]),
      ],
      ["calendar.free", exact(["free", "available", "musait", "bos"])],
    ],
    fallback: "calendar.events",
  },
  {
    noun: stem([
      "isik",
      "isig",
      "lamba",
      "termostat",
      "klima",
      "kapi",
      "perde",
      "panjur",
      "akilliev",
      "light",
      "lights",
      "lamp",
      "lamps",
      "thermostat",
      "door",
      "doors",
      "curtain",
      "curtains",
      "blinds",
      "smarthome",
    ]),
    verbs: [
      ["home.scenes", stem(["sahne", "scene", "scenes"])],
      [
        "home.control",
        exact([
          "turn",
          "switch",
          "set",
          "dim",
          "open",
          "close",
          "lock",
          "unlock",
          "kapat",
          "ac",
          "yak",
          "sondur",
          "kis",
          "kilitle",
          "ayarla",
          "artir",
          "azalt",
          "yap",
        ]),
      ],
    ],
    fallback: "home.devices",
  },
  {
    noun: stem(["internet", "weather", "google", "web"]),
    verbs: [],
    fallback: "web.search",
  },
];

/** The word after "google" when it names a product instead of the act of searching. */
const googleProduct = exact(["chrome", "drive", "docs", "sheets", "meet", "maps", "play", "cloud"]);
const searching = stem(["search", "ara", "arama", "look", "bul", "find", "it"]);
/** "Dark light mode" and "light theme" are about the application's own look. */
const appearance = stem(["theme", "tema", "mode", "mod", "dark", "koyu"]);

export function serviceSearchAction(
  value: string,
  /** True for a word that names another part of the application, such as an automation. */
  otherFeature: (word: string) => boolean,
): string | undefined {
  // A tool ID was looked up as such.
  if (/^[a-z]+(?:\.[a-z]+)+$/u.test(value)) return undefined;
  if (
    /\b(?:neden|niye|nicin) (?:calismiyor|olmuyor|acilmiyor)\b|\bsorun ne\b|\bne sorun var\b|\bwhat'?s wrong\b|\bwhat is wrong\b|\bwhy (?:isn'?t|is|does|doesn'?t) .*\bwork(?:ing)?\b/u.test(
      value,
    )
  )
    return "tools.diagnose";
  if (/^(?:tamir et|onar|duzelt|(?:repair|fix)(?: it| that)?)$/u.test(value)) return "tools.repair";
  if (/\bhava (?:durumu|nasil)\b/u.test(value)) return "web.search";
  const words =
    value
      .replace(/\be-(?=posta|mail)/gu, "e")
      .replace(/\bakilli ev/gu, "akilliev")
      .replace(/\bsmart home\b/gu, "smarthome")
      // The ending after an apostrophe belongs to a name: "google'da".
      .replace(/['\u2019]\p{L}+/gu, "")
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  const smartHome = words.some(stem(["akilliev", "smarthome"]));
  if (!smartHome && words.some(otherFeature)) return undefined;
  for (const [index, word] of words.entries()) {
    const service = services.find((entry) => entry.noun(word));
    if (!service) continue;
    if (service.fallback === "home.devices" && words.some(appearance)) return undefined;
    if (service.fallback === "web.search") {
      if (googleProduct(words[index + 1] ?? "")) return undefined;
      // "web" alone is too wide: it also names pages, servers and sockets.
      if (stem(["web"])(word) && !words.some(searching)) continue;
      // A calendar or mailbox at Google is still a calendar or mailbox.
      if (words.some((item) => services.slice(0, 3).some((entry) => entry.noun(item)))) continue;
    }
    // "yeni mail var mi" asks what is there.
    const asks = words.some(exact(["var", "neler", "any", "what", "show", "goster"]));
    const verb = service.verbs.find(([, matches]) => words.some(matches));
    return verb && !asks ? verb[0] : service.fallback;
  }
  return undefined;
}

/** The suggested tool first, then the rest of its family. */
export function serviceSearchOrder<T extends { action: string }>(
  tools: readonly T[],
  action: string,
): T[] {
  const first = tools.filter((tool) => tool.action === action);
  if (!first.length) return [];
  const family = action.startsWith("tools.")
    ? ["tools.diagnose", "tools.repair"]
    : [`${action.split(".")[0]}.`];
  return [
    ...first,
    ...tools.filter(
      (tool) =>
        tool.action !== action &&
        family.some((entry) =>
          entry.endsWith(".") ? tool.action.startsWith(entry) : tool.action === entry,
        ),
    ),
  ];
}
