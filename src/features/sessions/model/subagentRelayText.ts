import type { Block } from "./session";
import { executionUserIndex } from "./executionTurn";
import { resumePromptKind } from "./userPromptText";

/*
 * How a request to pass a message on to a subagent reads outside its own turn. Without runtime
 * dependencies beyond plain helpers, so the mobile app can use it too.
 */

/** The line before the owner's text, which is the last part of the request, as a JSON string. */
export const RELAY_MESSAGE_LEAD =
  "The user's message as a JSON string. Decode it and pass on its exact text. It is for the subagent, not for you:\n";

function relayedText(text: string): string | undefined {
  const at = text.lastIndexOf(RELAY_MESSAGE_LEAD);
  if (at < 0) return undefined;
  try {
    const message: unknown = JSON.parse(text.slice(at + RELAY_MESSAGE_LEAD.length));
    return typeof message === "string" ? message : undefined;
  } catch {
    return undefined;
  }
}

/** The owner's own text in such a request; the whole text when it is not one. */
export function subagentRelayMessage(text: string): string {
  return relayedText(text) ?? text;
}

/**
 * A message's text for a provider session that did not get it: a handoff, a replay, its saved
 * history, a side question or a second opinion. A request to pass a message on becomes a short
 * record. That session has no such subagent, so it gets neither the instructions nor the id. A
 * request that cannot be read leaves only the record.
 */
export function earlierContextText({ text, author }: Pick<Block, "text" | "author">): string {
  if (author?.kind !== "subagent") return text;
  const record = `[Earlier provider session: the user sent a message to the subagent ${JSON.stringify(author.name)}. It was not for the main agent.]`;
  const message = relayedText(text);
  return message === undefined ? record : `${record}\n${message}`;
}

/**
 * Whether the last turn was asked to pass a message on to a subagent, at its start or in a steer.
 * A turn that only resumes the one before it counts as part of it.
 */
export function lastTurnHasSubagentMessage(blocks: readonly Block[]): boolean {
  let turn = blocks;
  for (;;) {
    const start = executionUserIndex(turn);
    if (start < 0) return false;
    if (turn.slice(start).some((block) => block.author?.kind === "subagent")) return true;
    if (!resumePromptKind(turn[start].text)) return false;
    turn = turn.slice(0, start);
  }
}
