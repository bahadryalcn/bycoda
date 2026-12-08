import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import en from "../../../../shared/i18n/locales/en.json";
import { LANGUAGES } from "../../../../shared/i18n/languages";
import { RECORDED_ACTION_IDS, recordedActionLabel } from "./recordedActionLabels";

// English is the source locale, so each label is also its own catalog key.
const labels = [...RECORDED_ACTION_IDS.map(recordedActionLabel), recordedActionLabel("unknown.id")];

function readCatalog(locale: string): Record<string, string> {
  return JSON.parse(
    readFileSync(
      new URL(`../../../../shared/i18n/locales/${locale}.json`, import.meta.url),
      "utf8",
    ),
  ) as Record<string, string>;
}

describe("recorded action labels locale parity", () => {
  it("translates every recorded action label in every supported locale", () => {
    const missing: string[] = [];
    for (const { value: locale } of LANGUAGES) {
      const base =
        locale === "es-419" ? readCatalog("es") : locale === "pt-BR" ? readCatalog("pt") : {};
      const catalog = { ...base, ...readCatalog(locale) };
      for (const label of labels) if (!catalog[label]?.trim()) missing.push(`${locale}: ${label}`);
    }
    expect(missing).toEqual([]);
  });

  it("keeps the English source catalog equal to the source copy", () => {
    for (const label of labels) expect(en[label as keyof typeof en]).toBe(label);
  });
});
