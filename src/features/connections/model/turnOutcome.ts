import type { Block, TurnOutcome } from "../../sessions";
import {
  isOwnerStopNotice,
  isSessionErrorBlock,
  isTurnInterruptionNotice,
} from "../../sessions/public/sessionIssue";
import type { HostSession } from "./protocol";

/** How the turn a message started has ended, or `undefined` while it is still running or unseen. */
export function turnOutcome(
  host: Pick<HostSession, "status" | "runId"> & { session: { blocks: readonly Block[] } },
  turn: { runId: string; blockId: string },
): TurnOutcome | undefined {
  const { blocks } = host.session;
  const start = blocks.findIndex((block) => block.id === turn.blockId);
  if (start < 0 || (host.status === "running" && host.runId === turn.runId)) return undefined;
  const after = blocks.slice(start + 1);
  // A steered message joins this turn; any other message starts the next one.
  const next = after.findIndex((block) => block.role === "user" && !block.continuationOf);
  const output = next < 0 ? after : after.slice(0, next);
  if (
    output.some((block) => isOwnerStopNotice(block) || isTurnInterruptionNotice(block)) ||
    (next < 0 && host.status === "interrupted")
  )
    return "cancelled";
  const error = output.map(isSessionErrorBlock).lastIndexOf(true);
  const recovered = output
    .slice(error + 1)
    .some((block) => block.role === "assistant" && block.text.trim());
  return error >= 0 && !recovered ? "failed" : "completed";
}
