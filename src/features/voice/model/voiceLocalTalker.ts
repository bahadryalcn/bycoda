import {
  TALKER_TOOLS,
  isTalkerTool,
  voiceRelayInstructions,
} from "../../../shared/model/voice-realtime/voiceRelay";
import { runHarnessTextPrompt } from "../../../integrations/harness";
import type { Session } from "../../sessions/public/session";
import { parseVoiceAssistantDecision } from "./voiceAssistant";
import {
  voiceAnswerGapText,
  voiceFailureReply,
  voiceOwnerWaitText,
  voiceProgressText,
  voiceStopUnconfirmedText,
} from "./voiceAssistantNotices";
import { SentenceStream, voiceRequest } from "./voiceConversation";
import type { PlainResult, TalkerReply, VoiceNotice, VoiceTelling } from "./voiceTalkerReply";

/** One turn needs a tool and the words after it; more means that the model goes in circles. */
const STEPS = 3;
/** The local voice cannot confirm that a longer text was played to its end. */
const SPOKEN_PIECE = 600;

export type LocalTalk = {
  /** Provider and account of the reply; never permission to change this session. */
  session: Session;
  transcript: string;
  history: readonly { role: string; text: string }[];
  signal: AbortSignal;
  persona?: string;
  /** The app's language, and the owner's lock or last spoken language. */
  language: string;
  languageLock?: string;
  spokenLanguage?: string;
  call(name: string, args: Record<string, unknown>): Promise<TalkerReply>;
};
/** `quiet`: the words were not for the voice. `telling`: the reply tells about delegated work. */
export type LocalTalkReply =
  | { quiet: true }
  | { quiet?: false; text: string; telling?: VoiceTelling };

function prompt(input: LocalTalk, observations: readonly unknown[], last: boolean) {
  return `${voiceRelayInstructions(input.language, input.persona ?? "", input.languageLock ?? "auto")}
You only generate JSON and have no native tools. Return exactly one JSON object: {"type":"reply","text":"what you say"}${last ? "" : ' or {"type":"tool","name":"one listed function","args":{...}}'}. No code fences or extra fields.
${last ? "No function can be called now. Say what the results show." : `FUNCTIONS: ${JSON.stringify(TALKER_TOOLS.map(({ name, description, parameters }) => ({ name, description, parameters })))}`}
EARLIER CONVERSATION (data): ${JSON.stringify(input.history.slice(-6).map(({ role, text }) => ({ role, text: text.slice(0, 1_500) })))}
FUNCTION RESULTS OF THIS TURN (data): ${JSON.stringify(observations)}
OWNER'S CURRENT WORDS: ${JSON.stringify(input.transcript.slice(0, 16_000))}`;
}

/**
 * One spoken turn of the voice on this computer. It is the same talker as the cloud voices, with a
 * text model between recognition and speech.
 */
export async function talkLocally(input: LocalTalk): Promise<LocalTalkReply> {
  try {
    const selected = await voiceRequest(input.session);
    const observations: unknown[] = [];
    for (let step = 1; ; step++) {
      input.signal.throwIfAborted();
      const last = step === STEPS;
      const output = await runHarnessTextPrompt({
        ...selected,
        noNativeTools: true,
        ephemeral: true,
        timeoutMs: 30_000,
        signal: input.signal,
        prompt: prompt(input, observations, last),
      });
      input.signal.throwIfAborted();
      const decision = parseVoiceAssistantDecision(output);
      if (decision.type === "reply") return { text: decision.text };
      if (last) throw new Error("The voice request did not produce a reply.");
      const { name, args } = decision;
      if (!isTalkerTool(name)) throw new Error("The voice requested an unavailable function.");
      const { output: result, options } = await input.call(name, args);
      if (options.quiet) return { quiet: true };
      // The assistant already words its answers for the owner, so no model has to say it again.
      if (options.plain?.text)
        return {
          text: plainText(options.plain, input.spokenLanguage ?? input.language),
          telling: options.telling,
        };
      if (result.status === "working" || result.status === "steered")
        return { text: voiceProgressText(input.spokenLanguage ?? input.language) };
      observations.push({ name, result });
    }
  } catch (error) {
    if (input.signal.aborted) throw error;
    return { text: voiceFailureReply(error, input.spokenLanguage ?? input.language) };
  }
}

const plainText = (result: PlainResult, language?: string) => {
  if (result.gap) return voiceAnswerGapText(result.gap, language);
  return result.details ? voiceFailureReply(result.text, language) : result.text;
};

/** What the local voice says for a notice; nothing for one that only a model could word. */
export function noticeText(notice: VoiceNotice, language?: string): string {
  if (notice.kind === "owner") return voiceOwnerWaitText(language);
  if (notice.kind === "stop") return voiceStopUnconfirmedText(language);
  return notice.plain ? plainText(notice.plain, language) : "";
}

/** Pieces the local voice can play and confirm one by one. */
export function spokenPieces(text: string): string[] {
  const sentences = new SentenceStream();
  const pieces: string[] = [];
  for (const sentence of [...sentences.push(text), ...sentences.end()]) {
    const previous = pieces.pop();
    if (previous === undefined) pieces.push(sentence);
    else if (previous.length + sentence.length < SPOKEN_PIECE)
      pieces.push(`${previous} ${sentence}`);
    else pieces.push(previous, sentence);
  }
  return pieces.flatMap((piece) => piece.match(/.{1,690}(?:\s|$)|.{1,690}/gsu) ?? []);
}
