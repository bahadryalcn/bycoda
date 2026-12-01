import type { Session } from "../../src/features/sessions/model/session";
import { RELAY_MESSAGE_LEAD } from "../../src/features/sessions/model/subagentRelayText";
import { HostDomainRefusalError } from "../domains/context";

/**
 * Refuses a message without an author that repeats this chat's request for a subagent. An older
 * phone's Retry sends the text of the failed turn as the owner's, sometimes joined with the steers
 * after it. That text would reach any main agent as the owner's own, and the subagent could get
 * it twice. A message that only quotes a part of the request is fine.
 */
export function refuseRelayResend(text: string, session: Pick<Session, "blocks">): void {
  if (!text.includes(RELAY_MESSAGE_LEAD)) return;
  if (
    session.blocks.some(
      (block) => block.author?.kind === "subagent" && text.includes(block.text.trim()),
    )
  )
    throw new HostDomainRefusalError(
      "CONTEXT_CHANGED",
      "conflict",
      false,
      "This message was for a subagent and cannot be sent again as yours. Open the subagent and write to it there.",
    );
}
