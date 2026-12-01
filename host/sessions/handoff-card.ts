import type { HandoffComposerCard } from "../../src/features/sessions/model/handoff";
import {
  appendReadyHandoff,
  consumeHandoff,
  handoffTurnCard,
  pendingHandoff,
} from "../../src/features/sessions/model/handoff";
import {
  ORIGIN_PLACE_NOTES,
  type OriginPlace,
} from "../../src/features/sessions/model/originPlace";
import type { SecondOpinionMeta, Session } from "../../src/features/sessions/model/session";
import { withOriginRow } from "./origin-row";

/**
 * Hands the summary of a sent card to the session's ordinary handoff: the same turn then puts it
 * in the provider's prompt and marks it used, so an accepted message sends it exactly once. A
 * provider switch that waits for the same message goes along instead of being replaced. The first
 * message also gets a row that links back to the source conversation. `place` says that the files
 * can differ from the source's, in that row and after the summary.
 */
export function withHandoffCard(
  session: Session,
  card: HandoffComposerCard,
  place?: OriginPlace,
): Session {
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
  // Its message ended before the provider got it, so this summary already waits.
  if (waiting?.text.startsWith(card.brief.trim())) return session;
  const linked = withOriginRow(session, card.source, "handoff", place);
  return appendReadyHandoff(
    waiting ? consumeHandoff(linked) : linked,
    card.from,
    session.harness,
    [card.brief, place && ORIGIN_PLACE_NOTES[place], waiting?.text].filter(Boolean).join("\n\n"),
  );
}

/** What the message shows of its card. The conversation may have changed provider since. */
export function sentHandoffMeta(
  card: HandoffComposerCard,
  harness: Session["harness"],
): SecondOpinionMeta {
  return handoffTurnCard({ ...card, to: harness });
}
