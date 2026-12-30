import { executionUserIndex } from "./executionTurn";
import type { Block } from "./session";
import { isProseBlock, isToolBlock, needsApproval } from "./transcriptActivity";

/**
 * The part of a finished delegated run that its card and dock row show: the briefs, the latest
 * round's calls without their output, its notices and the last reply. A conversation can own
 * hundreds of finished runs whose whole transcripts are over 100 MB; an opened run reads its own
 * from the Host (`DelegatedSessionRequests`). Never a base for a sync delta, never saved.
 */
export function settledRunBlocks(blocks: readonly Block[]): Block[] {
  // The card's round starts at an undelivered message too; the run's outcome is read from before it.
  const latest = Math.min(
    executionUserIndex(blocks),
    executionUserIndex(blocks, (block) => !block.draft),
  );
  let reply = -1;
  // An internal reply can still name the turn's outcome, but is never the card's report.
  let report = -1;
  blocks.forEach((block, index) => {
    if (!isProseBlock(block)) return;
    reply = index;
    if (!block.internal) report = index;
  });
  return blocks.flatMap((block, index) => {
    if (block.role === "user") return block;
    if (block.role === "assistant") return index === reply || index === report ? block : [];
    if (isToolBlock(block))
      return index > latest || needsApproval(block) ? callWithoutOutput(block) : [];
    return index > latest ? block : [];
  });
}

function callWithoutOutput({ id, role, text, internal, approval, tool }: Block): Block {
  return {
    id,
    role,
    text,
    ...(internal ? { internal } : {}),
    ...(approval ? { approval } : {}),
    ...(tool
      ? {
          tool: { callId: tool.callId, title: tool.title, kind: tool.kind, status: tool.status },
        }
      : {}),
  };
}
