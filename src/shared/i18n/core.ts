import { dateTimeFormat } from "../lib/intl";
import { numberFormat } from "./numberFormat";
import english from "./en-overrides.json";
import { NATIVE_LABEL_KEYS } from "./nativeLabelKeys";

import {
  isLocale,
  localeDirection,
  resolveLocale,
  type Locale,
  type LanguagePreference,
} from "./languages";
export { LANGUAGES, isLocale, resolveLocale } from "./languages";
export type { Locale, LanguagePreference } from "./languages";
export const LANGUAGE_STORAGE_KEY = "bycoda.language";
export type LanguageDomain = "git" | "technical";
export type DomainLanguagePreference = Locale | "app";
export const DOMAIN_LANGUAGE_STORAGE_KEYS = {
  git: "bycoda.language.git",
  technical: "bycoda.language.technical",
} as const;
function readDomainPreference(domain: LanguageDomain): DomainLanguagePreference {
  if (typeof window === "undefined") return "en";
  try {
    const stored = localStorage.getItem(DOMAIN_LANGUAGE_STORAGE_KEYS[domain]);
    return stored === "app" || isLocale(stored) ? stored : "en";
  } catch {
    return "en";
  }
}
const domainPreferences = {
  git: readDomainPreference("git"),
  technical: readDomainPreference("technical"),
};
const domainRequests = { git: 0, technical: 0 };
declare const __BYCODA_HOST_BUNDLE__: boolean | undefined;
type Catalog = Record<string, string>;
declare const __BYCODA_SPOKEN_CATALOGS__: Partial<Record<Locale, Catalog>>;
// Headless Host bundles stay in English; dead-code eliminate browser UI locale catalogs there.
const loaders: Partial<Record<Exclude<Locale, "en">, () => Promise<{ default: Catalog }>>> =
  typeof __BYCODA_HOST_BUNDLE__ !== "undefined" && __BYCODA_HOST_BUNDLE__
    ? {}
    : {
        tr: async () => ({
          default: JSON.parse((await import("./locales/tr.json?raw")).default) as Catalog,
        }),
        de: async () => ({
          default: JSON.parse((await import("./locales/de.json?raw")).default) as Catalog,
        }),
        fr: async () => ({
          default: JSON.parse((await import("./locales/fr.json?raw")).default) as Catalog,
        }),
        es: async () => ({
          default: JSON.parse((await import("./locales/es.json?raw")).default) as Catalog,
        }),
        "es-419": async () => {
          const [base, regional] = await Promise.all([
            loadCatalog("es"),
            import("./locales/es-419.json?raw"),
          ]);
          return { default: { ...base, ...JSON.parse(regional.default) } };
        },
        pt: async () => ({
          default: JSON.parse((await import("./locales/pt.json?raw")).default) as Catalog,
        }),
        "pt-BR": async () => {
          const [base, regional] = await Promise.all([
            loadCatalog("pt"),
            import("./locales/pt-BR.json?raw"),
          ]);
          return { default: { ...base, ...JSON.parse(regional.default) } };
        },
        "zh-CN": async () => ({
          default: JSON.parse((await import("./locales/zh-CN.json?raw")).default) as Catalog,
        }),
        "zh-Hant": async () => ({
          default: JSON.parse((await import("./locales/zh-Hant.json?raw")).default) as Catalog,
        }),
        pl: async () => ({
          default: JSON.parse((await import("./locales/pl.json?raw")).default) as Catalog,
        }),
        hi: async () => ({
          default: JSON.parse((await import("./locales/hi.json?raw")).default) as Catalog,
        }),
        it: async () => ({
          default: JSON.parse((await import("./locales/it.json?raw")).default) as Catalog,
        }),
        id: async () => ({
          default: JSON.parse((await import("./locales/id.json?raw")).default) as Catalog,
        }),
        ar: async () => ({
          default: JSON.parse((await import("./locales/ar.json?raw")).default) as Catalog,
        }),
        vi: async () => ({
          default: JSON.parse((await import("./locales/vi.json?raw")).default) as Catalog,
        }),
        uk: async () => ({
          default: JSON.parse((await import("./locales/uk.json?raw")).default) as Catalog,
        }),
        ru: async () => ({
          default: JSON.parse((await import("./locales/ru.json?raw")).default) as Catalog,
        }),
        ko: async () => ({
          default: JSON.parse((await import("./locales/ko.json?raw")).default) as Catalog,
        }),
        nl: async () => ({
          default: JSON.parse((await import("./locales/nl.json?raw")).default) as Catalog,
        }),
        ja: async () => ({
          default: JSON.parse((await import("./locales/ja.json?raw")).default) as Catalog,
        }),
      };
const catalogs = new Map<Locale, Catalog>([["en", english]]);
// The build embeds only the sentences that the Host says to the owner itself.
if (typeof __BYCODA_HOST_BUNDLE__ !== "undefined" && __BYCODA_HOST_BUNDLE__)
  for (const [language, catalog] of Object.entries(__BYCODA_SPOKEN_CATALOGS__))
    catalogs.set(language as Locale, catalog);
const loads = new Map<Locale, Promise<Catalog>>();
const listeners = new Set<() => void>();
let revision = 0;
let request = 0;

function systemLocale(): Locale {
  return resolveLocale(
    typeof window === "undefined" || typeof navigator === "undefined"
      ? []
      : navigator.languages?.length
        ? navigator.languages
        : // React Native's navigator has no language; fall back to the default locale there.
          [navigator.language].filter((value) => typeof value === "string"),
  );
}
function readPreference(): LanguagePreference {
  if (typeof window === "undefined") return "system";
  try {
    const stored = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    return isLocale(stored) ? stored : "system";
  } catch {
    return "system";
  }
}
let preference = readPreference();
let locale: Locale = preference === "system" ? systemLocale() : preference;

async function loadCatalog(next: Locale): Promise<Catalog> {
  const cached = catalogs.get(next);
  if (cached) return cached;
  let pending = loads.get(next);
  if (!pending && next !== "en") {
    const loader = loaders[next];
    if (!loader) return english;
    pending = loader()
      .then((module) => {
        catalogs.set(next, module.default);
        return module.default;
      })
      .finally(() => loads.delete(next));
    loads.set(next, pending);
  }
  return pending ?? english;
}
/** App locale last sent to the native menu from this window. */
let nativeLabelsLocale: Locale | undefined;
function notify() {
  revision++;
  searchLocale = undefined;
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale;
    document.documentElement.dir = localeDirection(locale);
  }
  for (const listener of listeners) listener();
  if (
    typeof window !== "undefined" &&
    "__TAURI_INTERNALS__" in window &&
    nativeLabelsLocale !== locale
  ) {
    const sentLocale = locale;
    nativeLabelsLocale = sentLocale;
    // Only the messages the native shell renders cross IPC, not the whole catalog.
    void import("@tauri-apps/api/core")
      .then(({ invoke }) => {
        // A slower previous import must not overwrite the newest language.
        if (nativeLabelsLocale !== sentLocale) return;
        const labels = Object.fromEntries(
          NATIVE_LABEL_KEYS.map((key) => [key, translateAt(sentLocale, key)]),
        );
        return invoke("native_language_set", { labels });
      })
      .catch((error) => {
        if (nativeLabelsLocale === sentLocale) nativeLabelsLocale = undefined;
        console.warn("Could not update native menu language", error);
      });
  }
}
async function applyPreference(next: LanguagePreference, persist: boolean, valid?: () => boolean) {
  const id = ++request;
  const nextLocale = next === "system" ? systemLocale() : next;
  await loadCatalog(nextLocale);
  if (valid && !valid()) throw new Error("Language preference source changed.");
  if (id !== request) return;
  preference = next;
  locale = nextLocale;
  if (persist) {
    try {
      localStorage.setItem(LANGUAGE_STORAGE_KEY, next);
    } catch {
      /* Session-only when storage is unavailable. */
    }
  }
  notify();
}
export function setLanguagePreference(
  next: LanguagePreference,
  valid?: () => boolean,
): Promise<void> {
  if (next !== "system" && !isLocale(next))
    return Promise.reject(new Error("Unsupported language"));
  return applyPreference(next, true, valid);
}
export const getLanguagePreference = () => preference;
export const getDomainLanguagePreference = (domain: LanguageDomain) => domainPreferences[domain];
export const getLocale = (domain?: LanguageDomain): Locale => {
  const selected = domain ? domainPreferences[domain] : "app";
  return selected === "app" ? locale : selected;
};
async function applyDomainPreference(
  domain: LanguageDomain,
  next: DomainLanguagePreference,
  persist: boolean,
) {
  const id = ++domainRequests[domain];
  if (next !== "app") await loadCatalog(next);
  if (id !== domainRequests[domain]) return;
  domainPreferences[domain] = next;
  if (persist) {
    try {
      localStorage.setItem(DOMAIN_LANGUAGE_STORAGE_KEYS[domain], next);
    } catch {
      /* Session-only. */
    }
  }
  notify();
}
export function setDomainLanguagePreference(
  domain: LanguageDomain,
  next: DomainLanguagePreference,
): Promise<void> {
  if (next !== "app" && !isLocale(next)) return Promise.reject(new Error("Unsupported language"));
  return applyDomainPreference(domain, next, true);
}
export function subscribeLocale(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

let bound: { revision: number; translate: typeof t } | undefined;
export function boundTranslator(): typeof t {
  if (bound?.revision !== revision) {
    const selected = locale;
    bound = {
      revision,
      translate: (message, values) => translateAt(selected, message, values),
    };
  }
  return bound.translate;
}

/** Only application-owned copy may be passed here; never provider/user content. */
export function t(message: string, values?: Record<string, unknown>): string {
  return translateAt(locale, message, values);
}
/** Translates app-owned copy into one locale regardless of the window language; the Host speaks in the owner's language. */
export async function translateInLocale(
  selected: Locale,
  message: string,
  values?: Record<string, unknown>,
): Promise<string> {
  await loadCatalog(selected);
  return translateAt(selected, message, values);
}
export function translateAt(
  selected: Locale,
  message: string,
  values?: Record<string, unknown>,
): string {
  const translated = catalogs.get(selected)?.[message] ?? message;
  // Replace slots in one pass so a value containing {p1} cannot inject a slot.
  return values
    ? translated.replace(/\{(p\d+)\}/g, (match, key: string) =>
        Object.prototype.hasOwnProperty.call(values, key) ? String(values[key] ?? "") : match,
      )
    : translated;
}
export function formatNumber(value: number, options?: Intl.NumberFormatOptions) {
  return numberFormat(locale, options).format(value);
}
export function formatDate(value: Date | number, options?: Intl.DateTimeFormatOptions) {
  return dateTimeFormat(locale, options).format(value);
}

let searchLocale: Locale | undefined;
let sourceLookup = new Map<string, string[]>();
function ensureSourceLookup(): void {
  if (searchLocale === locale) return;
  sourceLookup = new Map();
  // Non-English catalogs already carry their English source keys. Identity
  // English text is its own search alias; the full source catalog adds nothing.
  for (const message of Object.keys(catalogs.get(locale) ?? english)) {
    const value = t(message);
    const matches = sourceLookup.get(value) ?? [];
    matches.push(message);
    sourceLookup.set(value, matches);
  }
  searchLocale = locale;
}
/** Builds the reverse lookup for the current language ahead of a search keystroke. */
export function warmSourceMessages(): void {
  ensureSourceLookup();
}
/** Keep English search terms available alongside translated settings labels. */
export function sourceMessages(translated: string): readonly string[] {
  ensureSourceLookup();
  return sourceLookup.get(translated) ?? (locale === "en" ? [translated] : []);
}

export const languageReady = Promise.all([
  applyPreference(preference, false).catch(() => {
    locale = "en";
    notify();
  }),
  ...(["git", "technical"] as const).map((domain) =>
    applyDomainPreference(domain, domainPreferences[domain], false).catch(() =>
      applyDomainPreference(domain, "en", false),
    ),
  ),
]);
// React Native defines `window` without DOM events; the mobile app reaches this through shared models.
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("storage", (event) => {
    for (const domain of ["git", "technical"] as const) {
      if (event.key === DOMAIN_LANGUAGE_STORAGE_KEYS[domain] || event.key === null) {
        void applyDomainPreference(domain, readDomainPreference(domain), false).catch(
          () => undefined,
        );
      }
    }
    if (event.key === LANGUAGE_STORAGE_KEY || event.key === null) {
      void applyPreference(readPreference(), false).catch(() => undefined);
    }
  });
  window.addEventListener("languagechange", () => {
    if (preference === "system") void applyPreference("system", false).catch(() => undefined);
  });
}

/** Snapshot for React adapters; translation consumers have no React dependency. */
export const localeRevision = () => revision;
