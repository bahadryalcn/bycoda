import type { AskResult, StopResult } from "./talkerWork";
import { voicePauseKind } from "./voiceStopWords";

/** What is known about the turn that the talker wants to leave without an answer. */
export type SilentTurn = {
  /** Typed words and a wake phrase are always meant for the voice. */
  addressed: boolean;
  /** An approval or a question of the assistant is open. */
  awaitsOwner: boolean;
  /** What the owner last heard from the voice. */
  lastReply?: string;
  /** The owner's words, when they are already known. */
  transcript?: string;
};

/** A question the owner heard last is still open, in any language the voices speak. */
const endsInQuestion = (text: string) => /[?？؟][\s"'”’»)\]]*$/u.test(text);

/** Why `stay_silent` may not swallow this turn; undefined when it may. */
export function silenceRefusal(turn: SilentTurn): string | undefined {
  if (turn.addressed) return "The owner addressed you. Answer them.";
  if (turn.transcript && voicePauseKind(turn.transcript) === "stop")
    return "The owner asked you to stop. Call stop_work.";
  if (turn.awaitsOwner || (turn.lastReply && endsInQuestion(turn.lastReply)))
    return "The owner may be answering an open question. Take it as their answer.";
  return undefined;
}

/** The `ask_assistant` output. `field` names the text that may be shortened to fit. */
export function askOutput(asked: AskResult): {
  payload: Record<string, string>;
  field?: "reply" | "error";
  text?: string;
} {
  if (asked.status !== "result")
    return {
      payload: {
        status: asked.status,
        taskId: asked.taskId,
        next: "Not finished. Its result arrives as an application notice.",
      },
    };
  const { status, text, details } = asked.result;
  // A call that failed has recovery facts; everything else is the assistant's own reply.
  return details
    ? { payload: { status, ...details }, field: "error", text }
    : { payload: { status }, field: "reply", text };
}

export function stopOutput(stopped: StopResult): {
  payload: Record<string, string>;
  field?: "reply";
  text?: string;
} {
  if (stopped.status !== "stopped") return { payload: { status: stopped.status } };
  if (!stopped.result) return { payload: { status: "stopped" } };
  const { status, text } = stopped.result;
  return { payload: { status }, field: "reply", text };
}
