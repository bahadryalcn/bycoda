import type { Block } from "../../sessions";
import { hasMessageCards, messageCardBlock, messageCards } from "./messageCards";
import type { HostCommand } from "./protocol";
import type { OptimisticTurn } from "./remoteSessionTypes";

/** A message that was not sent and could not go back to the composer, with the reason. */
export type UnsentMessage = { turn: OptimisticTurn; reason: string };

/**
 * Keeps every message that was not sent, oldest first. A later failure or send never replaces an
 * earlier one, and each keeps its own reason: the pane's error is cleared by the next request.
 * Keeping the same message again without a reason leaves the one it has.
 */
export function keepUnsent(
  list: readonly UnsentMessage[],
  turn: OptimisticTurn,
  reason: string,
): UnsentMessage[] {
  return list.some((item) => item.turn.commandId === turn.commandId)
    ? list.map((item) =>
        item.turn.commandId === turn.commandId ? { turn, reason: reason || item.reason } : item,
      )
    : [...list, { turn, reason }];
}

export function dropUnsent(list: readonly UnsentMessage[], commandId: string): UnsentMessage[] {
  return list.filter((item) => item.turn.commandId !== commandId);
}

/** The id of the message a request sends, which is also the id of its block. */
export function commandMessageId(command: HostCommand, followup?: HostCommand): string {
  return command.type === "create"
    ? (command.firstTurn?.commandId ?? followup?.commandId ?? command.commandId)
    : command.commandId;
}

/**
 * The message of a saved request, for a refusal that reaches no live submission (after a restart
 * or in a closed pane). A queued row still has its own text. Its files are already on the Host.
 */
export function refusedCommandTurn(
  command: HostCommand,
  followup: HostCommand | undefined,
  environmentId: string,
  turnModel: OptimisticTurn["turnModel"],
): OptimisticTurn | undefined {
  const message = command.type === "create" ? (command.firstTurn ?? followup) : command;
  if (
    message?.type !== "send" &&
    message?.type !== "steer" &&
    message?.type !== "draft" &&
    message?.type !== "compact"
  )
    return undefined;
  if ("queued" in message && message.queued) return undefined;
  const turn = {
    commandId: message.commandId,
    authorityGeneration: message.authorityGeneration,
    startedAt: Date.now(),
    turnModel,
    refused: true,
  };
  if (message.type === "compact")
    return { ...turn, text: "/compact", attachments: [], intent: "default" };
  const attachments = (message.attachments ?? []).map((file) => ({
    ...file,
    hostEnvironmentId: environmentId,
  }));
  if (message.type !== "send")
    return {
      ...turn,
      text: message.text,
      attachments,
      intent: "default",
      draft: message.type === "draft",
    };
  return {
    ...turn,
    text: message.text,
    attachments,
    intent: message.intent ?? "default",
    draftBlockId: message.draftBlockId,
    planBlockId: message.planBlockId,
    ciContext: message.ciContext,
    ...messageCards(message),
  };
}

/** Whether a message is only text. A composer cannot take back anything else it goes out with. */
export function isPlainMessage(turn: OptimisticTurn): boolean {
  return (
    !!turn.text &&
    !turn.attachments.length &&
    turn.intent === "default" &&
    !hasMessageCards(messageCards(turn)) &&
    !turn.ciContext &&
    !turn.onTurnEnded &&
    !turn.draft &&
    !turn.draftBlockId &&
    !turn.planBlockId
  );
}

/** How a message that is not on the Host shows in the transcript. */
export function unsentBlock(turn: OptimisticTurn): Block {
  return {
    id: turn.commandId,
    role: "user",
    text: turn.text,
    attachments: turn.attachments,
    ...messageCardBlock(turn),
    ...(turn.ciContext ? { ciContext: turn.ciContext } : {}),
    startedAt: turn.startedAt,
    turnModel: turn.turnModel,
  };
}
