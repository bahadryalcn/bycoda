import { HostDomainRefusalError } from "../domains/context";
import type { Session } from "../../src/features/sessions/model/session";

/**
 * A chat whose worktree was removed keeps the project folder as its `cwd`, but the owner never
 * chose to work there. Nothing runs until they choose a folder (`worktrees.reattach`).
 */
export function assertSessionFolder(session: Pick<Session, "worktreeRemoved">): void {
  if (session.worktreeRemoved)
    throw new HostDomainRefusalError(
      "COMMAND_INVALID",
      "conflict",
      false,
      "This chat's worktree was removed. Choose where to continue, then send the message again.",
    );
}
