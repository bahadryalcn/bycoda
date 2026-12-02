import { executionUserIndex } from "./executionTurn";
import type { Block, Session } from "./session";

type TurnNotice = { role?: unknown; notice?: unknown; text?: unknown };

/** The owner stopped the latest turn and no later prompt has started a new one. */
export function isOwnerStoppedLatestTurn(session: Session): boolean {
  if (session.busy || session.continuingElsewhere || session.worktreeRemoved) return false;
  const blocks = session.blocks.filter((block) => !block.draft);
  const owner = executionUserIndex(blocks);
  if (owner < 0 || blocks[owner].turnOutcome !== "stopped") return false;
  // A later prompt that is not a steer or answer started another turn.
  return !blocks.slice(owner + 1).some((block) => block.role === "user" && !block.continuationOf);
}

/** Older transcripts used the same notice kind for owner Stop and lost execution. */
export function isOwnerStopNotice(block: TurnNotice | null | undefined): boolean {
  return (
    block?.role === "system" &&
    typeof block.text === "string" &&
    /^Stopped by you\.?$/i.test(block.text.trim())
  );
}

/** Place a metadata-only stop after the last response in its execution, including steers. */
export function stoppedReplyIdsWithoutNotice(turns: Block[][]): ReadonlySet<string> {
  const replies = new Map<string, string>();
  for (const turn of turns) {
    const prompt = turn[0];
    if (prompt.role !== "user" || prompt.draft) continue;
    const owner = prompt.continuationOf ?? prompt.id;
    if (prompt.turnOutcome !== "stopped" && !replies.has(owner)) continue;
    if (turn.some(isOwnerStopNotice)) replies.delete(owner);
    else replies.set(owner, prompt.id);
  }
  return new Set(replies.values());
}

/** A former quit handler could append its marker after an already completed Stop. */
export function isOwnerStoppedTurn(blocks: readonly TurnNotice[]): boolean {
  const last = blocks[blocks.length - 1];
  return (
    isOwnerStopNotice(last) ||
    (last?.role === "system" &&
      (last.text === "Turn interrupted when bycoda quit." ||
        last.text === "Turn interrupted when Bycoda quit.") &&
      isOwnerStopNotice(blocks[blocks.length - 2]))
  );
}

/** A deliberate Stop is terminal, but must not advertise interruption or auto-resume. */
export function isTurnInterruptionNotice(block: TurnNotice | null | undefined): boolean {
  return (
    block?.role === "system" &&
    !isOwnerStopNotice(block) &&
    (block.notice === "interrupt" ||
      block.text === "Turn interrupted when bycoda quit." ||
      block.text === "Turn interrupted when Bycoda quit.")
  );
}
