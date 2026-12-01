import { isUserConversation } from "../../../shared/model/host-contracts/delegation";
import { formatSessionTitle, sessionDisplayTitle, type Block, type Session } from "./session";

/** Why a reply cannot be branched. Each code has one sentence in the UI. */
export type BranchBlockedReason =
  | "host"
  | "managed"
  | "removed"
  | "loading"
  | "approval"
  | "unavailable";

/** Mark kept in a branch's title so it reads apart from its source in lists and tabs. */
export const BRANCH_TITLE_MARK = "↳";

/**
 * What the pane can already tell about a reply. It may hold only the latest part of a long chat,
 * so the Host that owns the chat makes the branch and checks its whole history again.
 */
export function branchBlockedReason(
  session: Session,
  turn: readonly Block[],
): BranchBlockedReason | undefined {
  if (session.inboxAsk || session.orchestrationLeadId || !isUserConversation(session))
    return "unavailable";
  if (session.worktreeRemoved) return "removed";
  if (turn.some((block) => block.approval && !block.approval.decided)) return "approval";
  if (!turn.length || turn.some((block) => block.streaming)) return "unavailable";
  return undefined;
}

export function branchTitle(source: Pick<Session, "title" | "harness">): string {
  const display = sessionDisplayTitle(source.title, source.harness);
  const base = display === "New session" ? "" : display.replace(/^↳\s*/, "");
  return formatSessionTitle(source.harness, `${BRANCH_TITLE_MARK} ${base}`.trim());
}
