import {
  inboxAskPrompt,
  inboxCardContext,
  type InboxAskContext,
  type InboxComposerCard,
} from "../../src/features/inbox/public/inboxCard";
import type { NoteComposerCard } from "../../src/features/notes/notes";
import { noteReferences } from "../../src/features/notes/public/noteContext";
import { extractChatCitations } from "../../src/features/sessions/model/chatCitation";

type ContextCards = { noteCard?: NoteComposerCard; inboxCard?: InboxComposerCard };

/** The typed text, or what to do with the cards when nothing was typed. */
export function cardRequest(text: string, { noteCard, inboxCard }: ContextCards): string {
  if (text.trim()) return text;
  if (inboxCard) return "Work on the attached inbox item.";
  return noteCard ? "Use this note." : text;
}

/**
 * What the model reads of a message's cards. Add it after commands and skills expand: a note or
 * an issue may name them, but only the owner's own text runs them.
 */
export function cardContext({ noteCard, inboxCard }: ContextCards): string[] {
  return [
    ...(inboxCard ? [inboxCardContext(inboxCard)] : []),
    ...(noteCard ? [noteReferences([noteCard])] : []),
  ];
}

/**
 * A discussion's item and rules go with each message, also after skills and references. A
 * provider's own command has to stay first, so it goes out without them.
 */
export function withInboxAsk(ask: InboxAskContext | undefined, prompt: string): string {
  return /^\s*\/[A-Za-z0-9][\w.:-]*(?=\s|$)/.test(prompt) ? prompt : inboxAskPrompt(ask, prompt);
}

/**
 * Where a provider may look for skills (`skillText`): the message itself, without the text it
 * quotes and without anything the Host adds to it.
 */
export function messageSkillText(text: string): string {
  return extractChatCitations(text).text;
}
