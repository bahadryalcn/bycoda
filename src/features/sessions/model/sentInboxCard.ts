import { composeInboxMessage } from "../../../shared/model/host-contracts/inbox-cards";
import type { InboxComposerCard } from "../../inbox/public/inboxCard";
import type { Block } from "./session";
import { earlierContextText } from "./subagentRelayText";

/** A sent message or queued row, which may have an inbox item. */
type MessageWithInboxCard = { text: string; inboxCard?: InboxComposerCard };

export function inboxCardOf(message: MessageWithInboxCard): InboxComposerCard | undefined {
  return message.inboxCard;
}

/**
 * What a message said, with its inbox item. Only for text that quotes the message (a handoff, a
 * replay, a second opinion): commands and skills named in it must not run, and a request to pass
 * a message on to a subagent is only a record there. Pass the author along with the text.
 */
export function quotedMessageText(message: MessageWithInboxCard & Pick<Block, "author">): string {
  const text = earlierContextText(message);
  return message.inboxCard ? composeInboxMessage(message.inboxCard, text) : text;
}
