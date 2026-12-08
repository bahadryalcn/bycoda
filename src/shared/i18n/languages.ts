/**
 * Shared offline language contract for desktop and mobile. `value` is the app locale;
 * `tag` is the regional tag saved by assistant profiles and interview content.
 */
export const LANGUAGES = [
  { value: "tr", tag: "tr-TR", label: "Türkçe" },
  { value: "en", tag: "en-US", label: "English" },
  { value: "de", tag: "de-DE", label: "Deutsch" },
  { value: "fr", tag: "fr-FR", label: "Français" },
  { value: "es", tag: "es-ES", label: "Español" },
  { value: "es-419", tag: "es-419", label: "Español (Latinoamérica)" },
  { value: "pt", tag: "pt-PT", label: "Português" },
  { value: "pt-BR", tag: "pt-BR", label: "Português (Brasil)" },
  { value: "zh-CN", tag: "zh-CN", label: "简体中文" },
  { value: "zh-Hant", tag: "zh-Hant", label: "繁體中文" },
  { value: "ja", tag: "ja-JP", label: "日本語" },
  { value: "nl", tag: "nl-NL", label: "Nederlands" },
  { value: "ko", tag: "ko-KR", label: "한국어" },
  { value: "ru", tag: "ru-RU", label: "Русский" },
  { value: "uk", tag: "uk-UA", label: "Українська" },
  { value: "vi", tag: "vi-VN", label: "Tiếng Việt" },
  { value: "ar", tag: "ar-SA", label: "العربية" },
  { value: "id", tag: "id-ID", label: "Bahasa Indonesia" },
  { value: "it", tag: "it-IT", label: "Italiano" },
  { value: "hi", tag: "hi-IN", label: "हिन्दी" },
  { value: "pl", tag: "pl-PL", label: "Polski" },
] as const;
export type Locale = (typeof LANGUAGES)[number]["value"];
export type LanguagePreference = Locale | "system";
export function localeDirection(locale: Locale): "ltr" | "rtl" {
  return locale === "ar" ? "rtl" : "ltr";
}
export function isLocale(value: unknown): value is Locale {
  return LANGUAGES.some((language) => language.value === value);
}
export function isLanguagePreference(value: unknown): value is LanguagePreference {
  return value === "system" || isLocale(value);
}
export function resolveLocale(languages: readonly string[]): Locale {
  for (const language of languages) {
    const normalized = language.replace(/_/g, "-").toLowerCase();
    if (/^pt-(?:[a-z]{4}-)?br(?:-|$)/.test(normalized)) return "pt-BR";
    if (
      /^es-(?:[a-z]{4}-)?(?:419|ar|bo|cl|co|cr|cu|do|ec|gt|hn|mx|ni|pa|pe|pr|py|sv|us|uy|ve)(?:-|$)/.test(
        normalized,
      )
    )
      return "es-419";
    if (/^zh-(?:hant(?:-|$)|(?:tw|hk|mo)(?:-|$))/.test(normalized)) return "zh-Hant";
    const [base] = normalized.split("-");
    if (base === "zh") return "zh-CN";
    if (base === "in") return "id";
    if (isLocale(base)) return base;
  }
  return "en";
}
