import type { QueuedMessage, Session } from "../../src/features/sessions/model/session";
import { wasTurnInterrupted } from "../../src/features/sessions/model/inFlight";
import { isOwnerStoppedTurn } from "../../src/features/sessions/model/turnInterruption";

/**
 * A report from a subagent: a completion notice or an agent message. A `session_control_` row is
 * a deliberate `sessions.message` from another conversation or the assistant, not a report.
 */
export function isSubagentReport(row: QueuedMessage | undefined): boolean {
  return !!row && (row.author?.kind === "delegation" || row.id.startsWith("agent_message_"));
}

/**
 * Whether a queue waits for the owner: the conversation was stopped (or cut short) and every
 * queued row is a subagent report. A report never wakes it; once any other message is queued,
 * the queue runs in order again.
 */
export async function waitsForOwner(
  rows: readonly QueuedMessage[],
  stopped: () => Promise<boolean>,
): Promise<boolean> {
  return rows.length > 0 && rows.every(isSubagentReport) && (await stopped());
}

/** The owner stopped this conversation, or a restart cut its turn short. */
export function isStoppedConversation(status: string, session: Pick<Session, "blocks">): boolean {
  return (
    status === "interrupted" ||
    isOwnerStoppedTurn(session.blocks) ||
    wasTurnInterrupted(session as Session)
  );
}

/**
 * Whether the owner stopped this conversation or a restart cut its turn short. A subagent report
 * (a child's result) never wakes such a conversation: it goes out after the owner's next
 * message. Read again only after the conversation moved.
 */
export function createStoppedProbe(deps: {
  revision(id: string): Promise<number | string | undefined>;
  session(id: string): Promise<{ status: string; session: Pick<Session, "blocks"> }>;
}): (id: string) => Promise<boolean> {
  const known = new Map<string, { key: string; stopped: boolean }>();
  return async (id) => {
    const key = `${(await deps.revision(id)) ?? ""}`;
    const memo = known.get(id);
    if (memo?.key === key) return memo.stopped;
    const { status, session } = await deps.session(id);
    const stopped = isStoppedConversation(status, session);
    known.delete(id);
    known.set(id, { key, stopped });
    while (known.size > 256) known.delete(known.keys().next().value!);
    return stopped;
  };
}
