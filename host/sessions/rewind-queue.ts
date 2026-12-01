import { rowsBesideReports } from "../../src/features/sessions/model/subagentReports";
import type { SessionQueues } from "./session-queue";

/** What a rewind needs from the queue. */
export type RewindQueue = Pick<SessionQueues, "get" | "hold" | "holdReports">;

/** Why a rewind is refused while other messages wait. The same for every kind of rewind. */
export const QUEUED_REWIND_REFUSAL = "Clear the queued messages before rewinding the conversation.";

/**
 * Whether a rewind may start: nothing waits, or only subagent reports that `holdReports` can hold.
 * Read-only: the reports are held in the commit of the rewind, so a refused one changes nothing.
 */
export async function onlyReportsWait(
  queue: Pick<RewindQueue, "get">,
  sessionId: string,
): Promise<boolean> {
  const { messages, claim, editingId } = await queue.get(sessionId);
  return !messages.length || (!rowsBesideReports(messages).length && !claim && !editingId);
}
