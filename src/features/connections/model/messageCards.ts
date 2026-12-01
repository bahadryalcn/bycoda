import { queuedInboxCardWaitsForTurn } from "../../inbox/public/inboxCard";
import { noteCardMeta } from "../../notes";
import type { Block, ComposerTurnOptions, QueuedMessage, Session } from "../../sessions";
import { handoffTurnCard } from "../../sessions/public/handoff";
import {
  queuedHandoffWaitsForTurn,
  queuedNoteWaitsForTurn,
} from "../../sessions/public/messageQueue";
import type { ContextualSessionInput, HostDescriptor } from "./protocol";

/**
 * The cards a message takes from its conversation. The composer names them, the message owns them
 * while it is being sent, and they go back to the conversation when the message does. A second
 * opinion is not attached to a conversation: whoever sends it keeps it until it is accepted.
 */
export type MessageCards = Pick<QueuedMessage, "inboxCard" | "noteCard" | "handoffCard"> &
  Pick<ComposerTurnOptions, "secondOpinion">;

const CAPABILITY = {
  inboxCard: "sessions.inboxCard.v1",
  noteCard: "sessions.noteContext.v1",
  handoffCard: "sessions.handoffCard.v1",
  secondOpinion: "sessions.secondOpinion.v1",
} as const satisfies Record<keyof MessageCards, string>;

/** What a Host needs to take the message that this context is made for. */
export function contextCapability(mode: ContextualSessionInput["mode"]): string {
  return CAPABILITY[mode === "handoff" ? "handoffCard" : "secondOpinion"];
}

/** A queue row cannot mark its text as a second opinion, so that message only starts a turn. */
export function cardsCanQueue(cards: MessageCards | undefined): boolean {
  return !cards?.secondOpinion;
}

/** Only the cards that are set, so they can be spread into a command or a queue row. */
export function messageCards(from: MessageCards | undefined): MessageCards {
  return {
    ...(from?.inboxCard ? { inboxCard: from.inboxCard } : {}),
    ...(from?.noteCard ? { noteCard: from.noteCard } : {}),
    ...(from?.handoffCard ? { handoffCard: from.handoffCard } : {}),
    ...(from?.secondOpinion ? { secondOpinion: from.secondOpinion } : {}),
  };
}

/** Cards go with the message they were sent with, never with a saved draft or a plan. */
export function submittedCards(
  options: ComposerTurnOptions | undefined,
  { asDraft, planBlockId }: { asDraft: boolean; planBlockId?: string },
): MessageCards {
  return asDraft || planBlockId || options?.draftBlockId ? {} : messageCards(options);
}

export function hasMessageCards(cards: MessageCards | undefined): boolean {
  return !!cards && Object.keys(messageCards(cards)).length > 0;
}

/** An older Host refuses unknown fields, so a card waits for a Host that takes it. */
export function hostTakesCards(
  descriptor: Pick<HostDescriptor, "capabilities"> | undefined,
  cards: MessageCards | undefined,
): boolean {
  return (Object.keys(messageCards(cards)) as (keyof MessageCards)[]).every((card) =>
    descriptor?.capabilities.includes(CAPABILITY[card]),
  );
}

/**
 * What an unconfirmed message shows of its cards. Notes, summaries and links stay out of the block.
 * An inbox item stays whole, like on the Host: a handoff, a replay and Retry need its text.
 */
export function messageCardBlock(
  cards: MessageCards | undefined,
): Pick<Block, "noteCard" | "inboxCard" | "secondOpinion"> {
  if (cards?.secondOpinion) {
    const { source: _source, ...secondOpinion } = cards.secondOpinion;
    return { secondOpinion };
  }
  return {
    ...(cards?.inboxCard ? { inboxCard: cards.inboxCard } : {}),
    ...(cards?.noteCard ? { noteCard: noteCardMeta(cards.noteCard) } : {}),
    ...(cards?.handoffCard ? { secondOpinion: handoffTurnCard(cards.handoffCard) } : {}),
  };
}

/** Why a queued message with a card cannot join the running turn. */
export function cardsWaitForTurn(cards: MessageCards | undefined): string | undefined {
  if (cards?.handoffCard) return queuedHandoffWaitsForTurn();
  if (cards?.inboxCard) return queuedInboxCardWaitsForTurn();
  return cards?.noteCard ? queuedNoteWaitsForTurn() : undefined;
}

/**
 * Attaches the cards of a message that went back to the composer. Each is a copy, because the
 * composer does not send a card object it already handed over. A newer card stays.
 */
export function withReturnedCards(session: Session, cards: MessageCards | undefined): Session {
  const inboxCard = session.inboxCard ? undefined : cards?.inboxCard;
  const noteCard = session.noteCard ? undefined : cards?.noteCard;
  const handoffCard = session.handoffCard ? undefined : cards?.handoffCard;
  return inboxCard || noteCard || handoffCard
    ? {
        ...session,
        ...(inboxCard ? { inboxCard: { ...inboxCard } } : {}),
        ...(noteCard ? { noteCard: { ...noteCard } } : {}),
        ...(handoffCard ? { handoffCard: { ...handoffCard } } : {}),
      }
    : session;
}
