import type { Block, HarnessId } from "./session";
import { sessionErrorPresentation } from "./sessionErrorPresentation";
import { isSessionErrorBlock } from "./sessionIssue";

const ERROR_ECHO_PREFIX = /^(?:[\u26a0\u274c\u26d4]\ufe0f?\s*|error:\s*)/i;

function normalizeErrorEcho(text: string): string {
  return text.trim().replace(ERROR_ECHO_PREFIX, "").trim();
}

function isPlainErrorEchoCandidate(block: Block): boolean {
  if (block.role === "assistant") {
    return (
      !block.tool &&
      !block.agentRun &&
      !block.attachments?.length &&
      !block.inlineVisual &&
      !block.image &&
      !block.imageGeneration &&
      block.text.trim().length > 0
    );
  }
  if (block.role === "system") {
    return (
      !isSessionErrorBlock(block) &&
      !block.shell &&
      !block.branchOrigin &&
      !block.modelSwitch &&
      !block.interjection &&
      block.text.trim().length > 0
    );
  }
  return false;
}

/** Find an immediately preceding plain block in the same attempt that echoes the error notice. */
function precedingEchoIndex(
  blocks: readonly Block[],
  errorIndex: number,
  hidden: ReadonlySet<number>,
  summaryText: string,
  rawText: string,
): number | undefined {
  for (let i = errorIndex - 1; i >= 0; i -= 1) {
    if (hidden.has(i)) continue;
    const prev = blocks[i];
    if (
      prev.role === "reasoning" ||
      (prev.role === "assistant" && !prev.text.trim() && !prev.tool && !prev.agentRun)
    ) {
      continue;
    }
    if (!isPlainErrorEchoCandidate(prev)) return undefined;
    const normalized = normalizeErrorEcho(prev.text);
    if (normalized && (normalized === summaryText || normalized === rawText)) return i;
    return undefined;
  }
  return undefined;
}

/** Find an immediately following plain system or warning-prefixed echo of the error notice. */
function followingEchoIndex(
  blocks: readonly Block[],
  errorIndex: number,
  hidden: ReadonlySet<number>,
  summaryText: string,
  rawText: string,
): number | undefined {
  for (let i = errorIndex + 1; i < blocks.length; i += 1) {
    if (hidden.has(i)) continue;
    const next = blocks[i];
    if (
      next.role === "reasoning" ||
      (next.role === "assistant" && !next.text.trim() && !next.tool && !next.agentRun)
    ) {
      continue;
    }
    if (!isPlainErrorEchoCandidate(next)) return undefined;
    // Only collapse a trailing assistant block when it carries an explicit warning/error prefix,
    // so genuine assistant prose quoting the error text stays visible.
    if (next.role === "assistant" && !ERROR_ECHO_PREFIX.test(next.text.trim())) return undefined;
    const normalized = normalizeErrorEcho(next.text);
    if (normalized && (normalized === summaryText || normalized === rawText)) return i;
    return undefined;
  }
  return undefined;
}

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
    const echo = precedingEchoIndex(
      blocks,
      index,
      hidden,
      normalizeErrorEcho(message.summary ?? block.text),
      normalizeErrorEcho(block.text),
    );
    if (echo !== undefined) hidden.add(echo);
    const trailingEcho = followingEchoIndex(
      blocks,
      index,
      hidden,
      normalizeErrorEcho(message.summary ?? block.text),
      normalizeErrorEcho(block.text),
    );
    if (trailingEcho !== undefined) hidden.add(trailingEcho);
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
