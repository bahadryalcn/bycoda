import { composeInboxMessage, type InboxComposerCard } from "../../inbox/public/inboxCard";

/** A sent message or queued row, which may have an inbox item. */
type MessageWithInboxCard = { text: string; inboxCard?: InboxComposerCard };

export function inboxCardOf(message: MessageWithInboxCard): InboxComposerCard | undefined {
  return message.inboxCard;
}

/**
 * What a message said, with its inbox item. Only for text that quotes the message (a handoff, a
 * replay, a second opinion): commands and skills named in it must not run.
 */
export function quotedMessageText(message: MessageWithInboxCard): string {
  return message.inboxCard ? composeInboxMessage(message.inboxCard, message.text) : message.text;
}
