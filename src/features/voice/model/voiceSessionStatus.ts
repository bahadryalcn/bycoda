import { turnOutcome } from "../../notifications/public/attention";
import { sessionNeedsInput, type Session } from "../../sessions/public/session";

/** What the work ledger needs to know about a session: did its turn fail, does it wait for the owner. */
export function voiceSessionStatus(session: Session) {
  return {
    failed: !session.busy && turnOutcome(session) === "failed",
    needsInput: sessionNeedsInput(session),
  };
}
