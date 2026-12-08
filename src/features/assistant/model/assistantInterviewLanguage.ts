import { LANGUAGES, type Locale } from "../../../shared/i18n/languages";

/** Interview-only copy per app language: name aliases and the first question. Tags come from the shared list. */
const INTERVIEW_COPY: Record<Locale, { aliases: readonly string[]; question: string }> = {
  tr: {
    aliases: ["tr", "turkish", "türkçe"],
    question: "Asistanınızın ne yapmasını veya neyi değiştirmesini istersiniz?",
  },
  en: {
    aliases: ["en", "english"],
    question: "What would you like your assistant to do or change?",
  },
  de: {
    aliases: ["de", "german", "deutsch"],
    question: "Was soll Ihr Assistent tun oder ändern?",
  },
  fr: {
    aliases: ["fr", "french", "français"],
    question: "Que souhaitez-vous que votre assistant fasse ou change ?",
  },
  es: {
    aliases: ["es", "spanish", "español"],
    question: "¿Qué le gustaría que hiciera o cambiara su asistente?",
  },
  "es-419": {
    aliases: ["latin american spanish", "español latinoamericano"],
    question: "¿Qué te gustaría que hiciera o cambiara tu asistente?",
  },
  pt: {
    aliases: ["pt", "portuguese", "português"],
    question: "O que gostaria que o seu assistente fizesse ou mudasse?",
  },
  "pt-BR": {
    aliases: ["brazilian portuguese", "português do brasil", "português brasileiro"],
    question: "O que você gostaria que seu assistente fizesse ou mudasse?",
  },
  "zh-CN": { aliases: ["zh", "chinese", "中文"], question: "您希望助手做什么或改变什么？" },
  "zh-Hant": {
    aliases: ["zh-tw", "zh-hk", "zh-mo", "traditional chinese", "繁體中文"],
    question: "你希望助理做什麼，或有什麼想調整的地方？",
  },
  pl: {
    aliases: ["pl", "polish", "polski"],
    question: "Co Twój asystent ma zrobić lub zmienić?",
  },
  hi: {
    aliases: ["hi", "hindi", "हिन्दी", "हिंदी"],
    question: "आप अपने सहायक से क्या करवाना या बदलवाना चाहते हैं?",
  },
  it: {
    aliases: ["it", "italian", "italiano"],
    question: "Che cosa vorresti che il tuo assistente facesse o cambiasse?",
  },
  id: {
    aliases: ["id", "indonesian", "bahasa indonesia"],
    question: "Apa yang Anda ingin asisten lakukan atau ubah?",
  },
  ar: {
    aliases: ["ar", "arabic", "العربية"],
    question: "ماذا تريد من مساعدك أن يفعل أو يغيّر؟",
  },
  vi: {
    aliases: ["vi", "vietnamese", "tiếng việt"],
    question: "Bạn muốn trợ lý làm gì hoặc thay đổi điều gì?",
  },
  uk: {
    aliases: ["uk", "ukrainian", "українська"],
    question: "Що має зробити або змінити ваш асистент?",
  },
  ru: {
    aliases: ["ru", "russian", "русский"],
    question: "Что бы вы хотели, чтобы ассистент сделал или изменил?",
  },
  ko: {
    aliases: ["ko", "korean", "한국어"],
    question: "어시스턴트가 무엇을 하거나 바꾸면 좋을까요?",
  },
  nl: {
    aliases: ["nl", "dutch", "nederlands"],
    question: "Wat wil je dat je assistent doet of verandert?",
  },
  ja: {
    aliases: ["ja", "japanese", "日本語"],
    question: "アシスタントに何をしてほしいですか、または何を変えてほしいですか？",
  },
};

const languages = LANGUAGES.map(({ value, tag }) => ({ tag, ...INTERVIEW_COPY[value] }));

function matchLanguage(value: string | undefined) {
  const normalized = value?.trim().toLowerCase().replace(/_/g, "-") ?? "";
  return (
    languages.find((item) => item.tag.toLowerCase() === normalized) ??
    languages.find((item) =>
      item.aliases.some((alias) => alias === normalized || alias === normalized.split("-")[0]),
    )
  );
}

export function resolveInterviewLanguage(
  profileLanguage: string | undefined,
  appLocale: string,
): string {
  return (matchLanguage(profileLanguage) ?? matchLanguage(appLocale) ?? languages[1]).tag;
}

export function interviewFirstQuestion(language: string): string {
  return (matchLanguage(language) ?? languages[1]).question;
}
