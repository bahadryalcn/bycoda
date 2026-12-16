import type { ToolVisibility } from "../../settings/public/appearance";
import type { Block } from "./session";
import {
  isAdvisorBlock,
  isProseBlock,
  isSubagentBlock,
  toolCallState,
  type TurnItem,
} from "./transcriptActivity";

function keepBlock(block: Block, mode: ToolVisibility) {
  if (block.role !== "tool" && block.role !== "reasoning") return true;
  if (
    block.approval ||
    block.inlineVisual ||
    block.plan ||
    block.taskList ||
    block.interjection ||
    block.attachments?.length ||
    block.image ||
    isSubagentBlock(block) ||
    isAdvisorBlock(block)
  )
    return true;
  const state = toolCallState(block);
  return (
    mode === "hide-successful" &&
    (state !== "accepted" ||
      !!block.shell?.timedOut ||
      !!block.shell?.exitCode ||
      !!block.streaming)
  );
}

/** Filter presentation only. Keep the original turn for receipts, search, sources and actions. */
export function visibleTurnItems(
  items: TurnItem[],
  mode: ToolVisibility,
  settled: boolean,
): TurnItem[] {
  if (mode === "all") return items;
  const summary = mode === "zen" && settled;
  const result: TurnItem[] = [];
  let answered = false;
  let liveStep = mode === "zen" && !settled;
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (item.type === "activity") {
      const blocks = item.blocks.filter(
        (block, at) => keepBlock(block, mode) || (liveStep && at === item.blocks.length - 1),
      );
      liveStep = false;
      if (blocks.length)
        result.push(blocks.length === item.blocks.length ? item : { ...item, blocks });
      continue;
    }
    if (item.type === "block") {
      const block = item.block;
      if (!keepBlock(block, mode)) continue;
      if (block.role === "user") answered = false;
      if (
        summary &&
        isProseBlock(block) &&
        !block.plan &&
        !block.taskList &&
        !block.inlineVisual &&
        !block.image &&
        !block.attachments?.length &&
        !block.approval &&
        !isAdvisorBlock(block)
      ) {
        if (answered) continue;
        answered = true;
      }
    }
    result.push(item);
  }
  return result.reverse();
}
