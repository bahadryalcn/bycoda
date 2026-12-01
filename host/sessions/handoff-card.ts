import { randomUUID } from "node:crypto";
import type { HandoffComposerCard } from "../../src/features/sessions/model/handoff";
import {
  appendReadyHandoff,
  consumeHandoff,
  handoffTurnCard,
  pendingHandoff,
} from "../../src/features/sessions/model/handoff";
import type { SecondOpinionMeta, Session } from "../../src/features/sessions/model/session";

/**
 * Hands the summary of a sent card to the session's ordinary handoff: the same turn then puts it
 * in the provider's prompt and marks it used, so an accepted message sends it exactly once. A
 * provider switch that waits for the same message goes along instead of being replaced. The first
 * message also gets a row that links back to the source conversation.
 */
export function withHandoffCard(session: Session, card: HandoffComposerCard): Session {
  // A window that closed right after sending may still show the card under a new request id.
  if (
    session.blocks.some(
      (block) =>
        block.role === "handoff" && !block.handoff?.pending && block.text.startsWith(card.brief),
    )
  )
    throw new Error(
      "This conversation already received this handoff summary. Remove the card and send again.",
    );
  const waiting = pendingHandoff(session);
  const linked =
    card.source && !session.blocks.some((block) => !block.draft)
      ? {
          ...session,
          blocks: [
            ...session.blocks,
            {
              id: randomUUID(),
              role: "system" as const,
              // Plain-text fallback for surfaces that do not draw the origin row.
              text: `Handed off from ${card.source.title}`,
              branchOrigin: { ...card.source, kind: "handoff" as const },
            },
          ],
        }
      : session;
  return appendReadyHandoff(
    waiting ? consumeHandoff(linked) : linked,
    card.from,
    session.harness,
    [card.brief, waiting?.text].filter(Boolean).join("\n\n"),
  );
}

/** What the message shows of its card. The conversation may have changed provider since. */
export function sentHandoffMeta(
  card: HandoffComposerCard,
  harness: Session["harness"],
): SecondOpinionMeta {
  return handoffTurnCard({ ...card, to: harness });
}
