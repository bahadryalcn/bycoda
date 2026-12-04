import type { Block, HarnessId } from "./session";
import { sessionErrorPresentation } from "./sessionErrorPresentation";
import { isSessionErrorBlock } from "./sessionIssue";

/** Keep each submitted attempt and show the latest notice for a repeated weekly reset. */
export function collapseTranscriptErrors(blocks: Block[]): Block[] {
  const seen = new Set<string>();
  const hidden = new Set<number>();
  let weekly: { reset: string; index: number } | undefined;
  let harness: HarnessId | undefined;
  for (const [index, block] of blocks.entries()) {
    if (block.role === "handoff" || block.modelSwitch) {
      seen.clear();
      weekly = undefined;
      harness = undefined;
    }
    if (block.role === "user") {
      seen.clear();
      if (block.turnModel && !block.internal && !block.draft) {
        if (harness && harness !== block.turnModel.harness) weekly = undefined;
        harness = block.turnModel.harness;
      }
    }
    if (!isSessionErrorBlock(block)) continue;
    const message = sessionErrorPresentation(block.text);
    const reset = message.weekly && message.summary?.match(/^resets\s+(.+)/i)?.[1];
    if (reset) {
      if (weekly?.reset === reset) hidden.add(weekly.index);
      weekly = { reset, index };
      continue;
    }
    weekly = undefined;
    const key = JSON.stringify([message.usageLimit ?? false, message.summary ?? block.text]);
    if (seen.has(key)) hidden.add(index);
    seen.add(key);
  }
  return hidden.size ? blocks.filter((_, index) => !hidden.has(index)) : blocks;
}
