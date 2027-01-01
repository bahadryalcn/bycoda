/**
 * The packaged Host carries no locale catalogs. These are the only sentences it says in the
 * owner's language, so the build embeds just their translations.
 */
import { readFileSync, readdirSync } from "node:fs";

const LOCALES = new URL("../../../src/shared/i18n/locales/", import.meta.url);
/** A regional catalog holds only its differences. */
const BASE = { "es-419": "es", "pt-BR": "pt" };

export const SPOKEN_SENTENCES = [
  "Stopped.",
  "Stopped. The last action may already have taken effect. Check it before asking for it again.",
  "I stopped because this request reached its limit. The work is not finished.",
  "I stopped because this request reached its limit. The work is not finished, and the last action may already have taken effect.",
  "I could not verify the result.",
  "I did not carry out any action for this request.",
  "No answer came back for this request. Check what was already done before asking for it again.",
  "I did not get to your latest words:",
  "The {p2} {p1} in the {p0} project finished.",
  "The {p2} {p1} in the {p0} project failed.",
  "The {p2} {p1} in the {p0} project needs your input.",
  "The {p2} {p1} in the {p0} project has stalled.",
  "tracked session",
  "tracked epic",
  "tracked task",
  "tracked crew run",
  "tracked job",
  "tracked automation run",
];

/** Every translation of the spoken sentences, by locale. */
export function spokenCatalogs() {
  const read = (locale) => JSON.parse(readFileSync(new URL(`${locale}.json`, LOCALES), "utf8"));
  const catalogs = {};
  for (const file of readdirSync(LOCALES)) {
    const locale = file.replace(/\.json$/, "");
    if (locale === file || locale === "en") continue;
    const all = { ...(BASE[locale] ? read(BASE[locale]) : {}), ...read(locale) };
    catalogs[locale] = Object.fromEntries(
      SPOKEN_SENTENCES.filter((sentence) => all[sentence]).map((sentence) => [
        sentence,
        all[sentence],
      ]),
    );
  }
  return catalogs;
}
