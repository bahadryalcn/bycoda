import type { Block } from "../../sessions";
import { isAppRequestId } from "../../../shared/lib/id/appRequestId";
import { agentTextMark } from "./agentText";
import { hasMessageCards, messageCardBlock, messageCards } from "./messageCards";
import type { HostCommand } from "./protocol";
import type { OptimisticTurn } from "./remoteSessionTypes";

/**
 * A message that was not sent and could not go back to the composer, with the reason. Each has
 * its own reason, and its own `saveError` while its latest change is only in this window. A
 * `returning` one was put into the composer: it may still be there, or sent from there.
 */
export type UnsentMessage = {
  turn: OptimisticTurn;
  reason: string;
  saveError?: string;
  returning?: true;
};

/** Whether a request sends a message, so it may have an unsent row. */
export const sendsMessage = (command: HostCommand): boolean =>
  ["create", "send", "steer", "draft", "compact", "shell"].includes(command.type);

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
    message?.type !== "compact" &&
    message?.type !== "shell"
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
  if (message.type === "shell")
    return {
      ...turn,
      text: `!${message.line}`,
      attachments: [],
      intent: "default",
      command: true,
    };
  const attachments = (message.attachments ?? []).map((file) => ({
    ...file,
    hostEnvironmentId: environmentId,
  }));
  const mark = message.type === "steer" ? {} : agentTextMark(message);
  if (message.type !== "send")
    return {
      ...turn,
      ...mark,
      text: message.text,
      attachments,
      intent: "default",
      draft: message.type === "draft",
    };
  return {
    ...turn,
    ...mark,
    text: message.text,
    attachments,
    intent: message.intent ?? "default",
    draftBlockId: message.draftBlockId,
    planBlockId: message.planBlockId,
    ciContext: message.ciContext,
    ...messageCards(message),
  };
}

/**
 * Whether a message is only the owner's text. A composer cannot take back anything else it goes
 * out with, and text in a composer counts as the owner's.
 */
export function isPlainMessage(turn: OptimisticTurn): boolean {
  return (
    !!turn.text &&
    !turn.agentText &&
    !isAppRequestId(turn.commandId) &&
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
    ...agentTextMark(turn),
    startedAt: turn.startedAt,
    turnModel: turn.turnModel,
  };
}
