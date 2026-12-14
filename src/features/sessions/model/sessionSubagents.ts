import { dockAgent, type DockAgent } from "./activityDock";
import type { Block } from "./session";
import { isQuestionAnswer, isSubagentBlock } from "./transcriptActivity";

/**
 * Every subagent of the session, past and running, as dock rows: native
 * subagent blocks of all turns plus delegated child sessions. Running first,
 * then newest first; runs without a start time keep transcript order, latest
 * on top. Background commands are not subagents and are left out.
 */
export function sessionSubagents(
  blocks: readonly Block[],
  busy: boolean,
  delegatedAgents: readonly DockAgent[] = [],
): DockAgent[] {
  let lastUser = blocks.length - 1;
  while (
    lastUser >= 0 &&
    (blocks[lastUser].internal ||
      blocks[lastUser].role !== "user" ||
      isQuestionAnswer(blocks[lastUser]))
  )
    lastUser--;
  // Only the latest turn can still be running; an earlier unfinished call was cut off.
  const native: DockAgent[] = [];
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index];
    if (block.internal || !isSubagentBlock(block)) continue;
    const [agent] = dockAgent(block, busy && index > lastUser);
    if (agent?.kind === "agent") native.push(agent);
  }
  const seen = new Set<string>();
  const merged = [...native, ...delegatedAgents].filter((agent) => {
    if (seen.has(agent.blockId)) return false;
    seen.add(agent.blockId);
    return true;
  });
  return merged
    .reverse()
    .sort(
      (a, b) =>
        Number(b.status === "running") - Number(a.status === "running") ||
        (b.startedAt ?? 0) - (a.startedAt ?? 0),
    );
}
