import type { Session } from "./session";
import { rowsBesideReports } from "./subagentReports";

export function canRewindConversation(session: Session, blockId: string): boolean {
  if (
    session.busy ||
    session.continuingElsewhere ||
    session.inboxAsk ||
    session.worktreeRemoved ||
    session.orchestrationLeadId ||
    session.automationId ||
    session.worktreePreparing ||
    session.historyPartial ||
    session.historyLoading ||
    session.pendingQuestion ||
    session.pendingSwitch ||
    session.editingQueuedMessageId ||
    rowsBesideReports(session.queuedMessages ?? []).length > 0 ||
    session.blocks.some((block) => block.approval && !block.approval.decided)
  )
    return false;
  // An answer to the agent's question replays the question as its text; rewind to the prompt.
  return session.blocks.some(
    (block) =>
      block.id === blockId &&
      block.role === "user" &&
      !block.draft &&
      !block.internal &&
      !block.questionAnswers?.length,
  );
}
