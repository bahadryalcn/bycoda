import type { Attachment, Block, ComposerTurnOptions } from "../../sessions";
import { t } from "../../../shared/i18n";
import type { HostCommand } from "./protocol";

/** A Host that announces this keeps the mark, and gives marked text none of the owner's rights. */
export const AGENT_TEXT_CAPABILITY = "sessions.agentText.v1";

/**
 * Says that an AI wrote the text of a message. Only the code that receives an agent's or a Room's
 * request sets it, never the request itself. It can only take the owner's rights away.
 */
export type AgentTextMark = { agentText?: true };

/** What a sender outside the composer can add to a message. */
export type AgentTextOptions = ComposerTurnOptions &
  AgentTextMark & {
    /** Called with the reason when the pane refuses the message at once. */
    onRefused?: (reason: string) => void;
    /** The saved id of an unsent message. It is sent under this id, never queued or run as a command. */
    unsentId?: string;
  };

export const agentTextMark = (from: AgentTextMark | undefined): AgentTextMark =>
  from?.agentText ? { agentText: true } : {};

/** The pane's action that saves a draft on the Host. */
export type SaveDraftAction = (
  text: string,
  attachments: Attachment[],
  mark?: AgentTextMark,
) => boolean | void;

/** Whether this sends a saved draft of an agent unchanged. Edited text is the owner's. */
export function sendsAgentDraft(
  block: (Pick<Block, "text"> & AgentTextMark) | undefined,
  text: string,
): boolean {
  return !!block?.agentText && block.text === text;
}

/** Whether a request, or the message of a new chat, carries the mark. */
export function hasAgentText(command: HostCommand | undefined): boolean {
  if (command?.type === "create") return !!command.firstTurn?.agentText;
  return (command?.type === "send" || command?.type === "draft") && !!command.agentText;
}

export const takesAgentText = (capabilities: readonly string[] | undefined): boolean =>
  !!capabilities?.includes(AGENT_TEXT_CAPABILITY);

export const agentTextUnsupported = (): string =>
  t("Update the Host so it can take messages written by an AI. Nothing was sent.");

/** Why the pane cannot take marked text now. A steer or a queued row would lose the mark. */
export function agentTextRefusal(
  text: string,
  pane: { capabilities: readonly string[] | undefined; busy: boolean },
): string | undefined {
  // Without an answer from the Host yet, the check before the dispatch decides.
  if (pane.capabilities && !takesAgentText(pane.capabilities)) return agentTextUnsupported();
  if (/^\s*\/(clear|compact)\s*$/i.test(text)) return t("Chat commands cannot be sent this way.");
  return pane.busy ? t("This conversation is busy. Your message is kept.") : undefined;
}
