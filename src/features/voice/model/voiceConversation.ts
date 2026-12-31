import { voiceReplyModel } from "./voiceReplyModel";
import { canRunHarnessTextPrompt, warmupHarnessText } from "../../../integrations/harness";
import { nativeModelId } from "../../sessions/model/models";
import { sessionWorkCwd, type Session } from "../../sessions/model/session";
import { isRemoteProjectPath } from "../../projects/model/recents";
import { homeDir } from "../../../platform/tauri/fs";

/** Removes markup that a voice would read aloud literally. */
export function speakable(text: string): string {
  return text
    .replace(/[`*_#>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Words whose trailing period does not end a sentence (Turkish and English). */
const ABBREVIATION =
  /(?:^|[\s(])(?:vb|vs|örn|bkz|yak|sn|dr|prof|doç|av|mr|mrs|ms|st|etc|e\.g|i\.e|no|nr|[a-zçğıöşü])\.$/i;

function sentenceEnd(text: string, from: number): number {
  for (let index = from; index < text.length; index++) {
    const char = text[index];
    if (char === "\n") return index + 1;
    if (!".!?…".includes(char)) continue;
    let end = index + 1;
    while (end < text.length && `.!?…"'”’)`.includes(text[end])) end++;
    // Needs following whitespace: keeps "3.5", "v2.1" and file names together.
    if (end >= text.length || !/\s/.test(text[end])) {
      index = end - 1;
      continue;
    }
    const before = text.slice(0, index + 1);
    if (char === "." && (ABBREVIATION.test(before) || /(?:^|\s)\d+\.$/.test(before))) continue;
    return end;
  }
  return -1;
}

/** Splits streamed reply text into sentences that can be spoken as they complete. */
export class SentenceStream {
  private buffer = "";
  private scanned = 0;
  push(text: string): string[] {
    this.buffer += text;
    return this.take(false);
  }
  /** Returns whatever remains, including an unterminated last sentence. */
  end(): string[] {
    return this.take(true);
  }
  private take(final: boolean): string[] {
    const sentences: string[] = [];
    for (let cut = sentenceEnd(this.buffer, this.scanned); cut >= 0;) {
      const sentence = speakable(this.buffer.slice(0, cut));
      this.buffer = this.buffer.slice(cut);
      if (sentence) sentences.push(sentence);
      cut = sentenceEnd(this.buffer, 0);
    }
    // A trailing terminator may still be followed by more of the same token.
    this.scanned = Math.max(0, this.buffer.length - 2);
    if (final) {
      const rest = speakable(this.buffer);
      this.buffer = "";
      this.scanned = 0;
      if (rest) sentences.push(rest);
    }
    return sentences;
  }
}

/** Spoken replies favor latency: keep the session's model but drop extended
 * thinking and lower any reasoning effort it sets. */
export function voiceModelSettings(
  settings?: Record<string, string>,
): Record<string, string> | undefined {
  if (!settings) return undefined;
  const { thinking: _thinking, ...rest } = settings;
  return {
    ...rest,
    ...(rest.effort ? { effort: "low" } : {}),
    ...(rest.reasoningEffort ? { reasoningEffort: "low" } : {}),
  };
}

export async function voiceRequest(session: Session) {
  const target = await voiceReplyModel(session, "fast");
  if (!canRunHarnessTextPrompt(target.harness))
    throw new Error("Select a signed-in provider that supports voice side conversations.");
  return {
    ...target,
    cwd: isRemoteProjectPath(session.cwd) ? await homeDir() : sessionWorkCwd(session),
    model: nativeModelId(target.model),
    modelSettings: voiceModelSettings(target.modelSettings),
  };
}

const warming = new WeakMap<Session, Promise<void>>();

/** Starts the side-reply process ahead of speech. A cold provider start costs
 * about ten seconds; each reply consumes the warm process, so call this again
 * after every reply. Failures only mean the next reply starts cold. */
export function warmVoiceReply(session: Session): Promise<void> {
  const pending = warming.get(session);
  if (pending) return pending;
  const started = prepareVoiceReply(session).finally(() => warming.delete(session));
  warming.set(session, started);
  return started;
}

async function prepareVoiceReply(session: Session) {
  try {
    const { harness, cwd, ...options } = await voiceRequest(session);
    await warmupHarnessText(harness, cwd, options);
  } catch {
    /* Warmup failure leaves the next spoken turn cold. */
  }
}
