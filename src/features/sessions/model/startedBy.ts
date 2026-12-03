import { STARTED_BY_KEY } from "../../../shared/model/host-contracts/delegation";
import type { Session } from "./session";

/** The session whose agent started this one; the session itself is an ordinary one. */
export function sessionStartedBy(session: Pick<Session, "modelSettings">): string | undefined {
  return session.modelSettings?.[STARTED_BY_KEY] || undefined;
}
