import { citationPlainText } from "./citationTokens";
import { reviewedRequest } from "./secondOpinionPrompt";
import { quotedMessageText } from "./sentInboxCard";
import type { Block } from "./session";

/**
 * A sent message as a person reads it, with its inbox item. For text that names or shortens the
 * message: a quote or terminal result is only named, never an encoded marker that a cut could
 * break. Quotes become readable first, because a marker inside the item is not the owner's.
 * A second opinion's text is its hidden prompt, so only the request it reviews is used.
 */
export function readableMessageText(
  message: Pick<Block, "text" | "inboxCard" | "author" | "secondOpinion">,
): string {
  const card = message.secondOpinion;
  if (card && card.kind !== "handoff") return reviewedRequest(card, message.text);
  return quotedMessageText({ ...message, text: citationPlainText(message.text) })
    .replace(/\r\n?/g, "\n")
    .trim();
}

/**
 * The part of a message that its row shows, for search and find. A second opinion shows only its
 * card, so the prompt with the quoted data stays out of results and snippets.
 */
export function shownMessageText(block: Pick<Block, "role" | "text" | "secondOpinion">): string {
  if (block.role !== "user") return block.text;
  const card = block.secondOpinion;
  return card && card.kind !== "handoff" ? (card.request ?? "") : citationPlainText(block.text);
}
