import { useCallback, useState } from "react";
import type { TranscriptUtterance } from "../../model/liveTranscript";
import type { VoiceChatTurn } from "./voiceCompanionTypes";

/** Enough recent lines for a glance back; older turns stay in the transcript history. */
export const VOICE_CHAT_LIMIT = 16;
let sequence = 0;

/**
 * Adds one line to the chat. A reply that is still growing (streamed text) updates its own
 * bubble instead of adding a new one, and a repeat of the last line is ignored. A `fresh`
 * line is a new utterance and always gets its own bubble, whatever its words.
 */
export function appendVoiceChatTurn(
  turns: readonly VoiceChatTurn[],
  role: VoiceChatTurn["role"],
  text: string,
  fresh = false,
): VoiceChatTurn[] {
  const clean = text.trim();
  if (!clean) return [...turns];
  const last = turns[turns.length - 1];
  if (!fresh && last?.role === role) {
    if (last.text === clean) return [...turns];
    if (clean.startsWith(last.text) || last.text.startsWith(clean))
      return [...turns.slice(0, -1), { ...last, text: clean }];
  }
  return [...turns, { id: ++sequence, role, text: clean }].slice(-VOICE_CHAT_LIMIT);
}

type ChatInput = {
  transcript: string;
  message: string;
  visible: boolean;
  ownerTurn: number;
  /** The owner's words so far. They stay out of `transcript`, which is accepted speech. */
  partial?: TranscriptUtterance;
  /** Id of the provider response in `message`, where the provider names one. */
  replyId?: string;
};

/** The chat lines after one change of the live inputs. `ownerTurn` advances with every
 * accepted owner utterance, so the same words spoken again are a new line. */
export function nextVoiceChatTurns(
  turns: readonly VoiceChatTurn[],
  seen: Partial<ChatInput>,
  now: ChatInput,
): VoiceChatTurn[] {
  if (!now.visible) return [];
  const shown = seen.visible !== now.visible;
  const spoke = seen.ownerTurn !== now.ownerTurn;
  let next = [...turns];
  const draft = next.findIndex((turn) => turn.utterance);
  if (!shown && spoke && draft >= 0 && !now.partial && now.transcript.trim())
    // The same line becomes final, so it does not jump.
    next[draft] = { id: next[draft].id, role: "owner", text: now.transcript.trim() };
  else if (shown || spoke || seen.transcript !== now.transcript)
    next = appendVoiceChatTurn(next, "owner", now.transcript, spoke && !shown);
  if (shown || seen.message !== now.message || seen.replyId !== now.replyId) {
    if (now.replyId) next = showReply(next, now.replyId, now.message);
    else
      next =
        !shown && !seen.replyId && seen.message?.trim() && now.message.startsWith(seen.message)
          ? growReply(next, now.message)
          : appendVoiceChatTurn(next, "assistant", now.message);
  }
  return showPartial(next, now.partial);
}

/** Keeps at most one faded line, for the utterance that is still changing. */
function showPartial(
  turns: readonly VoiceChatTurn[],
  partial: TranscriptUtterance | undefined,
): VoiceChatTurn[] {
  const text = partial?.text.trim();
  const kept = turns.filter((turn) => !turn.utterance || (text && turn.utterance === partial?.id));
  if (!partial || !text) return kept;
  if (kept.some((turn) => turn.utterance))
    return kept.map((turn) => (turn.utterance ? { ...turn, text } : turn));
  return [...kept, { id: ++sequence, role: "owner" as const, text, utterance: partial.id }].slice(
    -VOICE_CHAT_LIMIT,
  );
}

/** A response with an id keeps its line, also after `message` was cleared in between. */
function showReply(
  turns: readonly VoiceChatTurn[],
  reply: string,
  message: string,
): VoiceChatTurn[] {
  const text = message.trim();
  if (!text) return [...turns];
  if (turns.some((turn) => turn.reply === reply))
    return turns.map((turn) => (turn.reply === reply ? { ...turn, text } : turn));
  return [...turns, { id: ++sequence, role: "assistant" as const, text, reply }].slice(
    -VOICE_CHAT_LIMIT,
  );
}

/**
 * A reply that is still streaming stays one line, also when the owner spoke in between: it
 * updates its own entry instead of being added again below the owner's words.
 */
function growReply(turns: readonly VoiceChatTurn[], message: string): VoiceChatTurn[] {
  const index = turns.map((turn) => turn.role).lastIndexOf("assistant");
  if (index < 0) return appendVoiceChatTurn(turns, "assistant", message);
  return turns.map((turn, at) => (at === index ? { ...turn, text: message.trim() } : turn));
}

/** The owner's latest line as state, with a counter that advances on every set: setting
 * the same text again must still reach the chat as a new utterance. */
export function useVoiceTranscript() {
  const [state, setState] = useState({ text: "", turn: 0 });
  const set = useCallback(
    (text: string) => setState((current) => ({ text, turn: current.turn + 1 })),
    [],
  );
  return [state.text, set, state.turn] as const;
}

/**
 * Chat bubbles from the live owner transcript and assistant reply. Lines are kept only while
 * the body is visible: a lock, a scope change or a hidden history binding clears them.
 */
export function useVoiceChatTurns(
  transcript: string,
  message: string,
  visible: boolean,
  ownerTurn: number,
  partial?: TranscriptUtterance,
  replyId?: string,
): VoiceChatTurn[] {
  const [turns, setTurns] = useState<VoiceChatTurn[]>([]);
  // Adjusted during render: each input change maps to one update of the lines.
  const [seen, setSeen] = useState<Partial<ChatInput>>({});
  if (
    seen.transcript !== transcript ||
    seen.message !== message ||
    seen.visible !== visible ||
    seen.ownerTurn !== ownerTurn ||
    seen.partial !== partial ||
    seen.replyId !== replyId
  ) {
    const now = { transcript, message, visible, ownerTurn, partial, replyId };
    setSeen(now);
    setTurns(nextVoiceChatTurns(turns, seen, now));
  }
  return turns;
}
