import type { DictationDictionaryEntry } from "./voiceSettings";
import { removeSpeechFillers } from "./voiceTranscript";

export type DictationProcessingOptions = {
  dictionary?: readonly DictationDictionaryEntry[];
  projectId?: string;
  removeFillers?: boolean;
  silenceFilter?: boolean;
  language?: string;
  correctionCue?: string;
  cleanup?: {
    enabled: boolean;
    model: string;
    instructions: string;
    correctionCue: string;
    translateToEnglish: boolean;
  };
};
const escapePattern = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const boundary = (pattern: string) => `(?<![\\p{L}\\p{N}_])(?:${pattern})(?![\\p{L}\\p{N}_])`;

/** Only the newly recognized phrase is processed, never the surrounding draft. */
export function processDictationText(text: string, options: DictationProcessingOptions): string {
  const aliases = new Map<string, string>();
  const entries = (options.dictionary ?? []).filter(
    (entry) => !entry.projectId || entry.projectId === options.projectId,
  );
  // Project entries override shared entries for the same spoken alias.
  for (const entry of [
    ...entries.filter((item) => !item.projectId),
    ...entries.filter((item) => item.projectId),
  ]) {
    for (const alias of [entry.term, ...entry.aliases])
      if (alias.trim()) aliases.set(alias.trim().toLocaleLowerCase(), entry.term);
  }
  const words = [...aliases.keys()].sort((a, b) => b.length - a.length);
  let result = text;
  if (words.length) {
    result = result.replace(
      new RegExp(boundary(words.map(escapePattern).join("|")), "giu"),
      (match) => aliases.get(match.toLocaleLowerCase()) ?? match,
    );
  }
  if (options.removeFillers)
    result = removeSpeechFillers(result, {
      language: options.language,
      keep: options.correctionCue,
    });
  return result;
}

/** Only for ambiguous fillers in dictated drafts when the recognizer omits language.
 * Never persist this estimate or pass it to the voice agent. */
export function dictationFillerLanguage(text: string) {
  if ((text.match(/[\u3040-\u30ff]/g) ?? []).length >= 2) return "ja-JP";
  if (
    (text.match(/\p{Script=Han}/gu) ?? []).length >= 4 &&
    (text.match(/[的是我请你在了这]/g) ?? []).length >= 2
  )
    return "zh-CN";
  const words =
    text
      .toLocaleLowerCase()
      .normalize("NFC")
      .match(/[\p{L}’']+/gu) ?? [];
  const dictionary: Record<string, readonly string[]> = {
    tr: [
      "merhaba",
      "lütfen",
      "teşekkür",
      "sözümü",
      "kesme",
      "nasılsın",
      "bugün",
      "istiyorum",
      "yapmanı",
      "durdur",
      "notlarımı",
      "işleri",
      "bunu",
    ],
    en: [
      "hello",
      "thanks",
      "please",
      "would",
      "could",
      "this",
      "that",
      "your",
      "with",
      "don't",
      "never",
      "stop",
      "all",
      "job",
      "work",
    ],
    de: [
      "hallo",
      "bitte",
      "danke",
      "nicht",
      "möchte",
      "aufgabe",
      "guten",
      "morgen",
      "arbeiten",
      "diese",
      "heute",
    ],
    fr: [
      "bonjour",
      "merci",
      "veuillez",
      "pas",
      "cette",
      "travail",
      "aujourd'hui",
      "je",
      "voudrais",
      "vous",
      "plaît",
    ],
    es: [
      "hola",
      "gracias",
      "por",
      "favor",
      "quiero",
      "trabajo",
      "esta",
      "hoy",
      "tarea",
      "buenos",
      "días",
    ],
    pt: [
      "olá",
      "obrigado",
      "obrigada",
      "por",
      "favor",
      "quero",
      "trabalho",
      "esta",
      "hoje",
      "tarefa",
      "bom",
      "dia",
    ],
  };
  const strong = new Set([
    "merhaba",
    "hello",
    "hallo",
    "bonjour",
    "hola",
    "olá",
    "obrigado",
    "obrigada",
    "gracias",
  ]);
  const scores = Object.entries(dictionary)
    .map(([code, vocabulary]) => ({
      code,
      score: [...new Set(words)].reduce(
        (sum, word) => sum + (vocabulary.includes(word) ? (strong.has(word) ? 5 : 2) : 0),
        0,
      ),
    }))
    .sort((a, b) => b.score - a.score);
  if (scores[0].score >= 4 && scores[0].score - scores[1].score >= 3) return scores[0].code;
}
