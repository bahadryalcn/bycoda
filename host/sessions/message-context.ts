import {
  inboxCardContext,
  type InboxComposerCard,
} from "../../src/features/inbox/public/inboxCard";
import type { NoteComposerCard } from "../../src/features/notes/notes";
import { noteReferences } from "../../src/features/notes/public/noteContext";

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
