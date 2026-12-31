import {
  composeToolTitle,
  isAgentTool,
  isEditTool,
  isExecuteTool,
  isReadTool,
  isSearchTool,
  isWeakToolTitle,
  stripExecutePrefix,
} from "../../../integrations/harness/core/preview";
import {
  inferShellIntent,
  shellCommandName,
  shellCommandPath,
} from "../../../integrations/harness/core/shellIntent";
import { modelDisplayName } from "./modelDisplayName";
import { leafName } from "../../files/public/fileName";
import { t as translate } from "../../../shared/i18n/core";
import { displayPath, pathKey, resolveWorkspacePath } from "../../../shared/lib/paths";
import { delegatedChildIdOf } from "./delegatedBlockId";
import { isTurnInterruptMessage } from "./inFlight";
import { isOwnerStopNotice } from "./turnInterruption";
import { isSessionErrorBlock } from "./sessionIssue";
import { compactingText, isRunningCompaction } from "./compactionStatus";
import { isStartupStatusBlock } from "./startupStatus";
import type { AgentStep, Block, ToolPreview } from "./session";
import { bycodaWorkSummary } from "./bycodaToolCall";
import { streamingBlockUpdate } from "./stableBlocks";
import { isWebSearchBlock } from "./searchSources";
const groupedSources = new WeakMap<Block[][], { blocks: Block[]; managed: boolean }>();
const groupedPositions = new WeakMap<Block[][], Map<string, number>>();
function rememberGrouping(turns: Block[][], blocks: Block[], managed: boolean): void {
  groupedSources.set(turns, { blocks, managed });
  const positions = new Map<string, number>();
  turns.forEach((turn, index) =>
    turn.forEach((block) => positions.set(block.id, positions.has(block.id) ? -1 : index)),
  );
  groupedPositions.set(turns, positions);
}

export type ToolCallState = "pending" | "accepted" | "rejected";

type Translate = typeof translate;

/** How a run or command the user stopped reads, lower case for a status line. */
export const STOPPED_BY_YOU = "stopped by you";

export type TurnItem =
  | { type: "block"; block: Block }
  | { type: "images"; blocks: Block[] }
  | { type: "activity"; blocks: Block[] }
  /** Delegated runs spawned together, kept out of the folding work trail. */
  | { type: "subagents"; blocks: Block[] };

export function needsApproval(block: Block): boolean {
  return !!block.approval && !block.approval.decided;
}

/** Statuses a provider uses for a call that did not work. */
export function isFailedStatus(status?: string): boolean {
  const value = status?.toLowerCase() ?? "";
  return value === "failed" || value === "error" || value === "cancelled" || value === "canceled";
}

/**
 * A call the user ended from the activity dock or the agent panel. Not a
 * failure, and not a completion: the work was cut short on purpose.
 */
export function isStoppedStatus(status?: string): boolean {
  return status?.toLowerCase() === "stopped";
}

export function isStoppedBlock(block: Block): boolean {
  return isStoppedStatus(block.tool?.status);
}

export function toolCallState(block: Block): ToolCallState {
  const status = block.tool?.status?.toLowerCase() ?? "";
  const decided = block.approval?.decided;

  if (decided === "deny") return "rejected";
  if (isFailedStatus(status)) return "rejected";
  if (needsApproval(block)) return "pending";
  // Settled, and not red: what it did before the stop stays readable.
  if (
    status === "completed" ||
    status === "success" ||
    status === "stopped" ||
    status === "interrupted"
  ) {
    return "accepted";
  }
  if (block.streaming || status === "in_progress" || status === "pending" || status === "running") {
    return "pending";
  }
  if (decided === "allow" || decided === "cancelled" || !status) {
    return "accepted";
  }
  return "pending";
}

/** Blocks are immutable: a live turn re-classifies the same calls on every streamed
 * frame, so the cwd-free label and the category are remembered per block. */
const labels = new WeakMap<Block, string>();
const categories = new WeakMap<Block, ActivityWorkKind>();

/**
 * Readable parts of an MCP tool call: the tool as plain words and the server as secondary context.
 * Accepts the bare id (`mcp__server__tool_name`), the id with its recorded arguments
 * (`mcp__server__tool_name: {...}`) and the `server:tool_name: {...}` form some harnesses record.
 * The arguments stay in the call's details. Undefined for anything else.
 */
export function mcpToolDisplay(raw: string): { tool: string; server: string } | undefined {
  const text = raw.trim();
  const match =
    /^mcp__(.+?)__([^\s:]+)(?::\s[\s\S]*)?$/.exec(text) ??
    /^([\w.-]+):([\w.-]+):\s*[{[][\s\S]*$/.exec(text);
  if (!match) return undefined;
  const words = (value: string) => value.replace(/[_-]+/g, " ").trim();
  const rawTool = words(match[2]);
  const server = words(match[1]);
  const redundantPrefix = `${server.toLowerCase()} `;
  const tool =
    server && rawTool.toLowerCase().startsWith(redundantPrefix)
      ? rawTool.slice(redundantPrefix.length).trim() || rawTool
      : rawTool;
  return tool ? { tool, server } : undefined;
}

export function toolCallLabel(block: Block, cwd?: string): string {
  if (cwd === undefined) {
    let label = labels.get(block);
    if (label === undefined) labels.set(block, (label = composeToolCallLabel(block)));
    return label;
  }
  return composeToolCallLabel(block, cwd);
}

function composeToolCallLabel(block: Block, cwd?: string): string {
  const preview = block.tool?.preview;
  const path = preview?.path ? displayPath(preview.path, cwd) : preview?.fileName;
  return (
    composeToolTitle({
      kind: block.tool?.kind,
      title: block.text || block.tool?.title,
      path,
      query: preview?.query,
      previewKind: preview?.kind,
      cwd,
    }) || "Working"
  );
}

export function isIncompleteTool(block: Block, label: string, state: ToolCallState): boolean {
  if (state !== "pending") return false;
  const kind = block.tool?.kind?.toLowerCase();
  if (kind && kind !== "other") return false;
  if (
    block.tool?.preview?.path ||
    block.tool?.preview?.query ||
    block.tool?.preview?.lines?.length
  ) {
    return false;
  }
  return !label || isWeakToolTitle(label);
}

export function isHiddenTool(block: Block): boolean {
  if (block.role !== "tool" && block.role !== "approval") return false;
  // Harnesses also publish todo mutations as ordinary tool calls. The
  // canonical tasks block is the user-facing representation, so keep the
  // provider-internal call out of the activity stack.
  if (block.tool?.kind?.toLowerCase() === "tasks") return true;
  if (isEditTool(block.tool?.kind, block.text || block.tool?.title, block.tool?.preview)) {
    return false;
  }
  const state = toolCallState(block);
  return isIncompleteTool(block, toolCallLabel(block), state);
}

/**
 * A system row the reader must not miss — an error, or the note that a quit
 * cut the turn short. Sessions persisted before the `notice` tag still carry
 * the interrupt's literal text, so it is recognised by content as well.
 */
export function isNoticeBlock(block: Block): boolean {
  return (
    block.role === "system" &&
    (!!block.notice ||
      isSessionErrorBlock(block) ||
      isOwnerStopNotice(block) ||
      isTurnInterruptMessage(block.text))
  );
}

/** Turn chrome the trail absorbed: a status ping, not a notice. */
function isStatusStep(block: Block): boolean {
  return block.role === "system" && !block.interjection;
}

/**
 * Foldable work: tool calls, thinking, and edits. An edit still awaiting
 * approval stays out — you cannot judge a diff you cannot see.
 *
 * A status row ("Advisor reviewed this turn") is turn chrome, not transcript
 * text: it joins the work around it instead of splitting the group. An
 * interjection stays a standalone block while the turn is live — the reader
 * should see it land — and joins the trail only once the turn settles, which
 * is the caller's branch to make. A notice — an error, an interruption — is
 * neither work nor chrome, so it keeps its own row live and settled alike.
 */
export function isActivityBlock(block: Block): boolean {
  if (block.inlineVisual) return false;
  if (isThinkingBlock(block)) return true;
  if (block.role === "system") {
    // A command the user ran or a model switch is theirs, not the agent's work: it keeps its row.
    return (
      !block.interjection &&
      !block.shell &&
      !block.modelSwitch &&
      !block.branchOrigin &&
      !isNoticeBlock(block)
    );
  }
  if (block.role !== "tool" && block.role !== "approval") return false;
  if (
    isEditTool(block.tool?.kind, block.text || block.tool?.title, block.tool?.preview) &&
    needsApproval(block)
  ) {
    return false;
  }
  return !isHiddenTool(block);
}

/** Reasoning the agent streams while it works. */
export function isThinkingBlock(block: Block): boolean {
  return block.role === "reasoning" && !!block.text.trim();
}

export function isToolBlock(block: Block): boolean {
  return block.role === "tool" || block.role === "approval";
}

/** Assistant prose with something in it. */
export function isProseBlock(block: Block): boolean {
  return block.role === "assistant" && !!block.text.trim();
}

export function hasReadableText(text: string): boolean {
  return /[^\s\p{P}]/u.test(text);
}

const FENCE = "```";

function countFences(text: string, from: number, to: number): number {
  let count = 0;
  for (let at = text.indexOf(FENCE, from); at >= 0 && at + FENCE.length <= to;) {
    count++;
    at = text.indexOf(FENCE, at + FENCE.length);
  }
  return count;
}

/** The first non-empty paragraph of `text`, outside code fences. */
function firstParagraph(text: string): string {
  const boundary = /\n\s*\n/g;
  // Only text up to a blank line can matter, so a long streaming reply is not
  // scanned in full. A blank line inside a fence is not a paragraph break.
  let fences = 0;
  let counted = 0;
  for (let match = boundary.exec(text); match; match = boundary.exec(text)) {
    // A fence marker never spans whitespace, so each stretch is counted once.
    fences += countFences(text, counted, match.index);
    counted = match.index;
    if (fences % 2 !== 0) continue;
    const head = text.slice(0, match.index);
    const paragraph = head
      .replace(/```[\s\S]*?(?:```|$)/g, " ")
      .split(/\n\s*\n/)
      .map((part) => part.trim())
      .find(Boolean);
    if (paragraph) return paragraph;
  }
  return (
    text
      .replace(/```[\s\S]*?(?:```|$)/g, " ")
      .split(/\n\s*\n/)
      .map((part) => part.trim())
      .find(Boolean) ?? ""
  );
}

/** First paragraph of a folded prose block, stripped to one plain line. */
export function proseSummary(text: string): string {
  return firstParagraph(text)
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(\*|_)(.+?)\1/g, "$2")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Canonical verb for a write-preview row, so edits read as "Edit src/app.ts"
 * alongside "Read" and "Find". Harnesses phrase these in past tense, hence the
 * doubled-up forms.
 */
export function editVerb(label: string): string {
  const word = label.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  if (/^(delete|deleted|remove|removed)$/.test(word)) return "Delete";
  if (/^(move|moved|rename|renamed)$/.test(word)) return "Move";
  if (/^(create|created|add|added|new)$/.test(word)) return "Create";
  if (/^(write|wrote|writing)$/.test(word)) return "Write";
  return "Edit";
}

export type ToolCallDisplay = {
  action?: string;
  target?: string;
  fileName: string;
  filePath?: string;
  isFile: boolean;
  /**
   * False when a write preview's own path resolves to a different file than
   * `filePath` - the label showed one file, but the preview would diff
   * another. A row like this must fall back to the plain file control rather
   * than a diff for the wrong file.
   */
  previewMatchesFile: boolean;
};

/** The command a shell row ran, when the preview still holds it rather than a rewritten label. */
export function shellCommandText(preview: ToolPreview | undefined): string | undefined {
  if (preview?.kind !== "shell") return undefined;
  if (preview.inspection?.kind === "command") return preview.inspection.text;
  return /^(?:Read|Find|List|Edit|Write)\s/.test(preview.title ?? "") ? undefined : preview.title;
}

/** `target` stays short on screen; a command that starts with `cd` names it from that folder. */
function shellTargetPath(preview: ToolPreview | undefined, target: string, cwd?: string) {
  const command = shellCommandText(preview);
  const named = command ? (preview?.path ?? inferShellIntent(command)?.path) : undefined;
  if (!command || !named || displayPath(named, cwd) !== target)
    return resolveWorkspacePath(target, cwd);
  const path = shellCommandPath(command, named);
  return path ? resolveWorkspacePath(path, cwd) : undefined;
}

/**
 * Parses a tool call row's label into the action/target shown on screen, and
 * resolves the file path a click should open. The opened path is always
 * derived from `target` (what the user reads), never from `preview.path` on
 * its own - those two can disagree (e.g. two files sharing a SKILL.md name,
 * one under the project and one under a provider's own skills folder), and
 * opening a path the label never showed is confusing at best.
 */
export function resolveToolCallDisplay(
  label: string,
  preview: ToolPreview | undefined,
  cwd: string | undefined,
): ToolCallDisplay {
  const parts = label.match(/^(Read|Find|Skill|List|Edit|Write)\s+(.+)$/);
  const labelVerb = parts?.[1];
  const labelTarget = parts?.[2];
  // A write preview carries the path itself, so edits get the same verb + file
  // chip as reads rather than falling through to a raw label.
  const writeTarget =
    preview?.kind === "write"
      ? preview.path
        ? displayPath(preview.path, cwd)
        : preview.fileName
      : undefined;
  const isFileVerb = (verb: string | undefined) =>
    verb === "Read" || verb === "List" || verb === "Edit" || verb === "Write";
  // A file-verb's captured target is only trustworthy as a path when it
  // looks like one. Harnesses sometimes phrase these in plain English (e.g.
  // "Edit dependency versions"), and treating that phrase itself as a
  // filename both fails to resolve and shoulders out a real path the write
  // preview already has.
  const trustedLabelTarget =
    labelTarget && (!isFileVerb(labelVerb) || !!resolveWorkspacePath(labelTarget, cwd))
      ? labelTarget
      : undefined;
  const action =
    labelVerb ??
    (writeTarget ? editVerb(label) : undefined) ??
    (/^read$/i.test(label.trim()) && (preview?.path || preview?.fileName)
      ? "Read"
      : /^find$/i.test(label.trim()) && preview?.query
        ? "Find"
        : /^list$/i.test(label.trim()) && (preview?.path || preview?.fileName)
          ? "List"
          : /^skill$/i.test(label.trim())
            ? "Skill"
            : undefined);
  const target =
    trustedLabelTarget ??
    writeTarget ??
    (action === "Read" || action === "List" || action === "Edit" || action === "Write"
      ? preview?.path
        ? displayPath(preview.path, cwd)
        : preview?.fileName
      : action === "Find"
        ? preview?.query
        : undefined);
  if (!action || !target) {
    return { fileName: "file", isFile: false, previewMatchesFile: true };
  }
  const isFile = action !== "Find" && action !== "Skill";
  const fileName =
    preview?.fileName ||
    target
      .replace(/[/\\]+$/, "")
      .split(/[/\\]/)
      .filter(Boolean)
      .pop() ||
    "file";
  // Resolve from `target`, not `preview.path`, so the file that opens always
  // matches the path the row displays.
  const filePath = isFile
    ? shellTargetPath(preview, target, cwd)
    : resolveWorkspacePath(target, cwd);
  // A write preview's own path can still disagree with `target` (e.g. two
  // files sharing a SKILL.md name). When it does, the preview would render a
  // diff for a file other than the one the row opens, so callers must not
  // show it as this row's diff.
  const hasWritePreviewPath = preview?.kind === "write" && !!preview.path;
  const previewPath = hasWritePreviewPath
    ? resolveWorkspacePath(displayPath(preview.path as string, cwd), cwd)
    : undefined;
  // A write preview with a path that failed to resolve, or a target that
  // failed to resolve, is not a confirmed match - it is unknown, and an
  // unknown match must not render as if it were one. Only "no write preview
  // path at all" defaults to true, since there is then nothing to disagree.
  const previewMatchesFile = !hasWritePreviewPath
    ? true
    : !!previewPath && !!filePath && pathKey(previewPath) === pathKey(filePath);
  return { action, target, fileName, filePath, isFile, previewMatchesFile };
}

/**
 * The user's answer to the agent's own question. It continues the running turn
 * instead of starting one, so it is never a prompt: grouping, prompt anchors
 * and edit/rewind targets all skip it.
 */
export function isQuestionAnswer(block: Block): boolean {
  return block.role === "user" && !!block.questionAnswers?.length;
}

/**
 * User turns, with handoff dividers sitting on their own row. `managed` is for
 * a worker's own transcript, where the app-written turns are the orchestrator
 * talking to it — the whole prompt side of that conversation, and the only
 * thing its replies are answering.
 */
export function groupTurns(blocks: Block[], managed = false): Block[][] {
  const turns: Block[][] = [];
  let current: Block[] = [];
  for (const block of blocks) {
    // A turn the app wrote to keep an orchestration moving is not a user
    // message. Dropping it here folds the reply into the turn above, so a
    // supervised run reads as one conversation.
    if (block.internal && !managed) continue;
    if (block.role === "handoff") {
      if (current.length > 0) turns.push(current);
      turns.push([block]);
      current = [];
      continue;
    }
    if (block.role === "user" && !isQuestionAnswer(block) && current.length > 0) {
      turns.push(current);
      current = [];
    }
    current.push(block);
  }
  if (current.length > 0) turns.push(current);
  return turns;
}

/**
 * The last turn `groupTurns(blocks, managed)` would produce, found by scanning
 * back to its boundary instead of grouping the whole transcript.
 */
export function lastTurn(blocks: Block[], managed = false): Block[] {
  const reversed: Block[] = [];
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index];
    if (block.internal && !managed) continue;
    if (block.role === "handoff") {
      // A handoff divider is a turn on its own; it only ends the scan.
      return reversed.length === 0 ? [block] : reversed.reverse();
    }
    reversed.push(block);
    if (block.role === "user" && !isQuestionAnswer(block)) break;
  }
  return reversed.reverse();
}

/**
 * `groupTurns`, reusing the previous result's turn arrays where a turn holds
 * the same block objects in the same order. Streamed content changes one
 * block, so only its containing turn needs a new array.
 */
export function groupTurnsStable(
  blocks: Block[],
  managed: boolean,
  previous: Block[][],
): Block[][] {
  const source = groupedSources.get(previous);
  if (source?.blocks === blocks && source.managed === managed) return previous;
  const updateIndex = source ? streamingBlockUpdate(source.blocks, blocks)?.index : undefined;
  if (source?.managed === managed && updateIndex !== undefined) {
    const oldBlock = source.blocks[updateIndex];
    const turnIndex = groupedPositions.get(previous)?.get(oldBlock.id);
    if (turnIndex === undefined) {
      groupedSources.set(previous, { blocks, managed });
      return previous;
    }
    if (turnIndex >= 0) {
      const result = previous.slice();
      result[turnIndex] = previous[turnIndex].map((block) =>
        block === oldBlock ? blocks[updateIndex] : block,
      );
      groupedSources.set(result, { blocks, managed });
      const positions = groupedPositions.get(previous)!;
      // Mapping belongs to the stable grouping topology; text-only updates do not change it.
      groupedPositions.set(result, positions);
      return result;
    }
  }
  const next = groupTurns(blocks, managed);
  if (previous.length === 0) {
    rememberGrouping(next, blocks, managed);
    return next;
  }
  const byStart = new Map<string, Block[]>();
  for (const turn of previous) byStart.set(turn[0].id, turn);
  let unchanged = next.length === previous.length;
  const result = next.map((turn, index) => {
    const old = byStart.get(turn[0].id);
    if (old && old.length === turn.length && old.every((block, i) => block === turn[i])) {
      if (previous[index] !== old) unchanged = false;
      return old;
    }
    unchanged = false;
    return turn;
  });
  const stable = unchanged ? previous : result;
  rememberGrouping(stable, blocks, managed);
  return stable;
}

/**
 * Fold contiguous runs of tool calls and reasoning into activity groups.
 * Assistant prose always stands on its own, including progress updates between
 * groups, so the readable transcript never disappears into activity chrome.
 *
 * A settled turn puts every kind of process into the trail: interjections and
 * delegated runs, which keep their own rows while the turn is live so the
 * reader sees them land and knows where to watch, fold in once there is
 * nothing left to watch — what remains is the prompt, the work, and the answer.
 */
export function groupTurnItems(blocks: Block[], options?: { settled?: boolean }): TurnItem[] {
  const settled = options?.settled ?? false;
  // The answered question card stands where the tool call was, so the raw call row is dropped.
  let lastAnswer = blocks.length - 1;
  while (lastAnswer >= 0 && !isQuestionAnswer(blocks[lastAnswer])) lastAnswer -= 1;
  const visible = withoutSupersededInitialThinking(
    blocks.filter(
      (block, index) =>
        !isIgnoredTurnBlock(block) &&
        !isHiddenTool(block) &&
        !isSupersededUnansweredAdvisor(blocks, index) &&
        !(index < lastAnswer && block.role === "tool" && isQuestionTool(block)),
    ),
  );
  const items: TurnItem[] = [];
  let activity: Block[] = [];
  const flush = () => {
    if (activity.length > 0) {
      items.push({ type: "activity", blocks: activity });
    }
    activity = [];
  };
  visible.forEach((block) => {
    // The built-in advisor's second opinion is part of the answer, not process: it keeps
    // its own row, live and settled, instead of folding into the activity trail.
    if (isAdvisorBlock(block)) {
      flush();
      items.push({ type: "block", block });
      return;
    }
    // Delegated runs keep their own rows while the turn is live. Once settled
    // they fold in, except a run that died and a Crew member's own conversation.
    // Every run of the turn joins its first group, so a second batch started after
    // more prose or work lands beside the first instead of under a second set of cards.
    if (isSubagentBlock(block) && (!settled || ownsRow(block))) {
      const group = items.find((item) => item.type === "subagents");
      if (group) {
        group.blocks.push(block);
        return;
      }
      flush();
      items.push({ type: "subagents", blocks: [block] });
      return;
    }
    if (isActivityBlock(block) || (settled && !!block.interjection)) {
      activity.push(block);
      return;
    }
    flush();
    if (block.role === "image" && !block.remoteContent && (block.image || block.imageGeneration)) {
      const previous = items[items.length - 1];
      if (previous?.type === "images") previous.blocks.push(block);
      else items.push({ type: "images", blocks: [block] });
      return;
    }
    items.push({ type: "block", block });
  });
  flush();
  return items;
}

/**
 * Some harnesses publish private reasoning before their first assistant text.
 * Keep it around only while that text has not arrived; if a tool starts first,
 * the reasoning belongs to that activity group and remains visible there.
 */
function withoutSupersededInitialThinking(blocks: Block[]): Block[] {
  let start = 0;
  while (
    start < blocks.length &&
    (blocks[start].role === "user" || blocks[start].role === "system")
  ) {
    start += 1;
  }

  let end = start;
  while (end < blocks.length && isThinkingBlock(blocks[end])) end += 1;
  if (end === start) return blocks;

  const following = blocks.slice(end);
  const proseIndex = following.findIndex(isProseBlock);
  if (proseIndex < 0) return blocks;
  const toolIndex = following.findIndex(isToolBlock);
  if (toolIndex >= 0 && toolIndex < proseIndex) return blocks;

  return [...blocks.slice(0, start), ...blocks.slice(end)];
}

/** The leading reasoning-only activity shown before the first response arrives. */
export function initialThinkingIndex(items: TurnItem[]): number {
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item.type === "block" && (item.block.role === "user" || item.block.role === "system")) {
      continue;
    }
    if (item.type === "activity" && item.blocks.length > 0 && item.blocks.every(isThinkingBlock)) {
      return index;
    }
    return -1;
  }
  return -1;
}

function isIgnoredTurnBlock(block: Block): boolean {
  // The live activity line names the start-up phase; it is never history.
  if (isStartupStatusBlock(block)) return true;
  // Keep thinking as a step in the group, so a long think does not read as
  // the agent having stalled.
  if (block.role === "reasoning") return !block.text.trim();
  return block.role === "assistant" && !block.text.trim();
}

/** Text the user actually reads: assistant prose, tasks, and plans, not tool chrome. */
export function hasTurnCopyText(blocks: Block[]): boolean {
  return blocks.some(
    (block) =>
      (block.role === "assistant" || block.role === "tasks" || block.role === "plan") &&
      block.text.trim() !== "",
  );
}

export function turnCopyText(blocks: Block[]): string {
  return blocks
    .filter(
      (block) => block.role === "assistant" || block.role === "tasks" || block.role === "plan",
    )
    .map((block) => block.text.replace(/\r\n?/g, "\n").trim())
    .filter(Boolean)
    .join("\n\n");
}

/**
 * The activity group a settled turn hangs its "Worked for" line on: the last
 * one, which sits right above the final answer.
 */
export function lastActivityIndex(items: TurnItem[]): number {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (items[index].type === "activity") return index;
  }
  return -1;
}

/** True while a tool in this turn is still running or waiting on the user. */
export function activityStillRunning(blocks: Block[]): boolean {
  return blocks.some(
    (block) =>
      (isToolBlock(block) && !isHiddenTool(block) && toolCallState(block) === "pending") ||
      needsApproval(block),
  );
}

const ownsRow = (b: Block) => toolCallState(b) === "rejected" || !!delegatedChildIdOf(b.id);

export function hasRunningSubagent(blocks: Block[]): boolean {
  return blocks.some((block) => isSubagentBlock(block) && toolCallState(block) === "pending");
}

/**
 * A delegated run: the tool call that spawned a subagent. One still waiting on
 * you is not one yet — it stays in the work trail, where its approval controls
 * are.
 */
/** A call to the provider's own advisor (Claude Code's server-side advisor tool). */
export function isAdvisorBlock(block: Block): boolean {
  return isToolBlock(block) && block.tool?.kind === "advisor";
}

/**
 * A built-in advisor call Claude went on without is dead noise once a later advisor
 * call runs in the same turn; keep it only when it is the turn's last advisor call.
 */
export function isSupersededUnansweredAdvisor(blocks: readonly Block[], index: number): boolean {
  const block = blocks[index];
  if (
    !block ||
    !isAdvisorBlock(block) ||
    block.tool?.status?.toLowerCase() !== "interrupted" ||
    block.tool?.detail?.trim()
  ) {
    return false;
  }
  for (let i = index + 1; i < blocks.length; i += 1) {
    if (isAdvisorBlock(blocks[i])) return true;
  }
  return false;
}

export function isSubagentBlock(block: Block): boolean {
  return (
    isToolBlock(block) &&
    !needsApproval(block) &&
    isAgentTool(block.tool?.kind, block.text || block.tool?.title)
  );
}

/**
 * The whole brief a run was spawned with. Providers put the instructions here,
 * so this can be a paragraph; it belongs on a tooltip, not on a row.
 */
export function subagentBrief(block: Block): string {
  const name = block.agentRun?.name?.trim() || (block.text || block.tool?.title || "").trim();
  const stripped = name.replace(/^(?:agent|task|subagent)\b[\s:·-]*/i, "").trim();
  return stripped || "Subagent";
}

/** Past this a name stops being a name and starts being the brief again. */
const MAX_SUBAGENT_NAME = 56;

/**
 * What to call a run on its row. A row is one line next to a live status, so
 * take the brief's first sentence and cap it on a word — the full text stays
 * one hover away.
 */
export function subagentName(block: Block): string {
  const brief = subagentBrief(block);
  const sentence = (brief.match(/^.*?[.!?](?=\s|$)/s)?.[0] ?? brief).trim();
  const name = sentence || brief;
  if (name.length <= MAX_SUBAGENT_NAME) return name;
  const cut = name.slice(0, MAX_SUBAGENT_NAME);
  const space = cut.lastIndexOf(" ");
  const trimmed = space > MAX_SUBAGENT_NAME / 2 ? cut.slice(0, space) : cut;
  return `${trimmed.replace(/[\s,;:]+$/, "")}\u2026`;
}

export function subagentModelName(block: Block): string | undefined {
  const id = block.agentRun?.model?.trim();
  if (!id || /^(?:auto|default|inherit|unspecified)$/i.test(id)) return undefined;
  return modelDisplayName(id);
}

/**
 * What a delegated run handed back: its report, or the reason it died. The
 * provider puts both in the tool result, so a finished run always has the one
 * thing worth reading at the end of its trail.
 */
export function subagentReport(block: Block): string | undefined {
  if (toolCallState(block) === "pending") return undefined;
  return block.tool?.detail?.trim() || undefined;
}

/**
 * A run is counted, never narrated. Echoing the call in flight put a second
 * scrolling command line on every row — the shimmer on the name already says
 * the agent is working, and the count says how far it has got.
 */
export function subagentStatusLine(block: Block, steps: AgentStep[], t: Translate): string {
  return subagentStatusParts(block, steps, t)
    .map((part) => part.text)
    .join(", ");
}

export type SubagentStatusPart = {
  text: string;
  tone?: "danger" | "warning" | "success" | "accent";
};

/** Keep step failures separate from the run's lifecycle and neutral step count. */
export function subagentStatusParts(
  block: Block,
  steps: AgentStep[],
  t: Translate,
): SubagentStatusPart[] {
  if (toolCallState(block) === "rejected") return [{ text: t("failed"), tone: "danger" }];
  if (block.tool?.status?.toLowerCase() === "interrupted") {
    return [{ text: t("interrupted"), tone: "warning" }];
  }
  const tools = steps.filter((step) => step.kind === "tool").length;
  const count = tools === 1 ? t("1 step") : t("{p0} steps", { p0: tools });
  if (isStoppedBlock(block)) {
    return [...(tools ? [{ text: count }] : []), { text: t("stopped by you"), tone: "warning" }];
  }
  if (tools === 0) return [];
  // A step that failed inside a run that went on to finish still has to say so
  // here, or the row reads clean until someone opens the trail.
  const failed = steps.filter((step) => step.kind === "tool" && isFailedStatus(step.status)).length;
  return [
    { text: count },
    ...(failed ? [{ text: t("{p0} failed", { p0: failed }), tone: "danger" as const }] : []),
  ];
}

/** A failed delegated call must stay visible even when the work trail folds. */
export function subagentFailureSummary(blocks: Block[], t = translate): string | undefined {
  const failed = blocks.filter(
    (block) =>
      isToolBlock(block) &&
      isAgentTool(block.tool?.kind, block.text || block.tool?.title) &&
      toolCallState(block) === "rejected",
  ).length;
  if (failed === 0) return undefined;
  return failed === 1 ? t("Subagent failed") : t("{p0} subagents failed", { p0: failed });
}

/**
 * What a run of tool calls was for. Reads and searches are one thing — looking
 * around — so a grep followed by the file it turned up stays one group.
 */
export type ActivityWorkKind = "research" | "edit" | "run" | "agent" | "other";

/** A work kind, or a group the agent only narrated: a thought, or a note. */
export type ActivityPhaseKind = ActivityWorkKind | "think" | "note";

/**
 * One chunk of a turn: the line the agent wrote before it started ("now I need
 * to find the theme provider"), and the calls that line introduced.
 */
export type ActivityPhase = {
  id: string;
  kind: ActivityPhaseKind;
  /** The agent's own words for this run, when it wrote some. */
  headline?: Block;
  steps: Block[];
};

/** Ties break towards the kind that changed the most: an edit outranks a read. */
const WORK_KIND_ORDER: ActivityWorkKind[] = ["edit", "run", "agent", "research", "other"];

export function toolCategory(block: Block): ActivityWorkKind {
  let category = categories.get(block);
  if (category === undefined) categories.set(block, (category = classifyTool(block)));
  return category;
}

function classifyTool(block: Block): ActivityWorkKind {
  const kind = block.tool?.kind;
  const title = block.text || block.tool?.title;
  const preview = block.tool?.preview;
  const label = toolCallLabel(block);
  if (isAgentTool(kind, title)) return "agent";
  if (isEditTool(kind, title, preview)) return "edit";
  if (isSearchTool(kind, title, preview)) return "research";
  if (isReadTool(kind, title, preview)) return "research";
  if (/^(?:Edit|Write)\s+\S/i.test(label)) return "edit";
  if (/^(?:Read|List|Find)\b/i.test(label)) return "research";
  if (isExecuteTool(kind, title)) return "run";
  return "other";
}

/**
 * Splits a turn's activity into labelled groups. Only the agent saying what it
 * is about to do starts a new one: a run of work is one group however many
 * shapes it takes, so a read, two edits and a test run read as one thing done
 * rather than three rows of chrome.
 */
export function buildActivityPhases(blocks: Block[]): ActivityPhase[] {
  const phases: ActivityPhase[] = [];
  let current: ActivityPhase | undefined;
  const counts = new Map<ActivityWorkKind, number>();

  const open = (kind: ActivityPhaseKind, headline?: Block) => {
    current = { id: headline?.id ?? "", kind, headline, steps: [] };
    counts.clear();
    phases.push(current);
    return current;
  };

  for (const block of blocks) {
    // Reasoning is a step, never a header. The agent's own words title a
    // group; the thinking behind them belongs inside it, where it reads as
    // working out rather than as another thing the agent said.
    if (isThinkingBlock(block)) {
      if (!current) current = open("think");
      current.steps.push(block);
      if (!current.id) current.id = block.id;
      continue;
    }
    if (isProseBlock(block)) {
      const narrating = current?.kind === "think" || current?.kind === "note";
      // A line after work has started is the title of what comes next, not a
      // footnote to what just happened.
      if (!current || !narrating) {
        current = open("note", block);
      } else if (!current.headline) {
        // A group that opened on a thought takes the agent's words as its
        // title, keeping the id it already has so the group is not remounted.
        current.headline = block;
        current.kind = "note";
      } else {
        current.steps.push(block);
      }
      continue;
    }
    // Status rows and interjections are steps, never headlines: a note the
    // turn absorbed joins the group it landed in rather than titling one.
    if (block.role === "system") {
      if (!current) current = open("note");
      current.steps.push(block);
      if (!current.id) current.id = block.id;
      continue;
    }
    if (!current) current = open(toolCategory(block));
    current.steps.push(block);
    // Count each call once. Rescanning the growing group here makes long
    // tool runs quadratic, including work hidden behind a transcript fold.
    if (isToolBlock(block)) {
      const kind = toolCategory(block);
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
      current.kind = dominantCountedWorkKind(counts) ?? current.kind;
    }
    if (!current.id) current.id = block.id;
  }

  return phases;
}

function dominantWorkKind(steps: Block[]): ActivityWorkKind | undefined {
  const counts = new Map<ActivityWorkKind, number>();
  for (const block of steps) {
    if (!isToolBlock(block)) continue;
    const kind = toolCategory(block);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return dominantCountedWorkKind(counts);
}

function dominantCountedWorkKind(
  counts: ReadonlyMap<ActivityWorkKind, number>,
): ActivityWorkKind | undefined {
  let best: ActivityWorkKind | undefined;
  for (const kind of WORK_KIND_ORDER) {
    const count = counts.get(kind) ?? 0;
    if (count > 0 && (!best || count > (counts.get(best) ?? 0))) best = kind;
  }
  return best;
}

type PhaseTally = {
  /** The kinds of work in the group, in the order the agent first did them. */
  order: ActivityWorkKind[];
  reads: Set<string>;
  edits: Set<string>;
  searches: number;
  webSearches: number;
  runs: number;
  /** Commands the agent left running when it yielded, and how many still are. */
  background: number;
  backgroundLive: number;
  agents: number;
  others: number;
  /** Interjections the turn absorbed. Status rows count nowhere. */
  notes: number;
};

function tallySteps(steps: Block[]): PhaseTally {
  const tally: PhaseTally = {
    order: [],
    reads: new Set(),
    edits: new Set(),
    searches: 0,
    webSearches: 0,
    runs: 0,
    background: 0,
    backgroundLive: 0,
    agents: 0,
    others: 0,
    notes: 0,
  };
  for (const block of steps) {
    if (block.interjection) {
      tally.notes += 1;
      continue;
    }
    if (!isToolBlock(block)) continue;
    const kind = block.tool?.kind;
    const title = block.text || block.tool?.title;
    const preview = block.tool?.preview;
    const label = toolCallLabel(block);
    const labelledTarget = label.match(/^(?:Read|List|Edit|Write)\s+(.+)$/i)?.[1];
    const target = preview?.path ?? preview?.fileName ?? labelledTarget ?? block.id;
    const category = toolCategory(block);
    if (!tally.order.includes(category)) tally.order.push(category);
    switch (category) {
      case "edit":
        tally.edits.add(target);
        break;
      case "agent":
        tally.agents += 1;
        break;
      case "run":
        // A background row is the same command again, waited on. It says
        // what the wait is, not one more command run.
        if (block.tool?.background) {
          tally.background += 1;
          if (toolCallState(block) === "pending") tally.backgroundLive += 1;
        } else tally.runs += 1;
        break;
      case "research":
        if (isWebSearchBlock(block)) tally.webSearches += 1;
        else if (/^Find\b/i.test(label) || isSearchTool(kind, title, preview)) {
          tally.searches += 1;
        } else tally.reads.add(target);
        break;
      default:
        tally.others += 1;
    }
  }
  return tally;
}

function singleFileName(paths: Set<string>): string | undefined {
  const [first] = paths;
  if (paths.size === 1 && first) return leafName(first) || first;
  return undefined;
}

/** What the calls of one kind add up to: "Edited 2 files", "Ran 3 commands". */
function workSummary(
  kind: ActivityWorkKind,
  tally: PhaseTally,
  live: boolean,
  t: Translate,
): string {
  switch (kind) {
    case "edit": {
      const single = singleFileName(tally.edits);
      if (single) {
        return live ? t("Editing {p0}", { p0: single }) : t("Edited {p0}", { p0: single });
      }
      return live
        ? t("Editing {p0} files", { p0: tally.edits.size })
        : t("Edited {p0} files", { p0: tally.edits.size });
    }
    case "research": {
      // Only web searches: the agent looked outside the project.
      if (tally.webSearches > 0 && tally.searches === 0 && tally.reads.size === 0) {
        return live ? t("Searching the web") : t("Searched the web");
      }
      if (tally.reads.size > 0 && tally.searches === 0 && tally.webSearches === 0) {
        const single = singleFileName(tally.reads);
        if (single) {
          return live ? t("Reading {p0}", { p0: single }) : t("Read {p0}", { p0: single });
        }
        return live
          ? t("Reading {p0} files", { p0: tally.reads.size })
          : t("Read {p0} files", { p0: tally.reads.size });
      }
      if (tally.reads.size === 0) {
        return live ? t("Searching the project") : t("Searched the project");
      }
      return live ? t("Exploring the project") : t("Explored the project");
    }
    case "run":
      if (tally.backgroundLive > 0) return t("Running in background");
      if (tally.runs === 0 && tally.background > 0) {
        return t("Finished in background");
      }
      return tally.runs === 1
        ? live
          ? t("Running a command")
          : t("Ran a command")
        : live
          ? t("Running {p0} commands", { p0: tally.runs })
          : t("Ran {p0} commands", { p0: tally.runs });
    case "agent":
      return tally.agents === 1
        ? live
          ? t("Running a subagent")
          : t("Ran a subagent")
        : live
          ? t("Running {p0} subagents", { p0: tally.agents })
          : t("Ran {p0} subagents", { p0: tally.agents });
    default:
      return tally.others === 1
        ? live
          ? t("Running a tool")
          : t("Ran a tool")
        : live
          ? t("Running {p0} tools", { p0: tally.others })
          : t("Ran {p0} tools", { p0: tally.others });
  }
}

/** The call a live group is on: the newest one still running, else its most recent one. */
function currentCall(steps: Block[]): Block | undefined {
  let latest: Block | undefined;
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const step = steps[index];
    if (!isToolBlock(step)) continue;
    if (toolCallState(step) === "pending") return step;
    latest ??= step;
  }
  return latest;
}

/** The kind of work a live group is in the middle of. */
export function currentWorkKind(steps: Block[]): ActivityWorkKind | undefined {
  const call = currentCall(steps);
  return call && toolCategory(call);
}

/** What one running call does, by name: "Reading App.tsx", "Running git status". */
function currentCallTitle(call: Block, t: Translate): string {
  const kind = toolCategory(call);
  const preview = call.tool?.preview;
  const title = call.text || call.tool?.title || "";
  if (kind === "run" && !call.tool?.background) {
    const command =
      preview?.inspection?.kind === "command"
        ? preview.inspection.text
        : (preview?.kind === "shell" && preview.title) || stripExecutePrefix(title);
    // A call that has not sent its command yet is still titled "Bash".
    const name = isWeakToolTitle(command) ? undefined : shellCommandName(command);
    if (name) return t("Running {p0}", { p0: name });
  }
  if (kind === "research" && !isWebSearchBlock(call)) {
    const query = /^Find\s+(.+)$/i.exec(toolCallLabel(call))?.[1];
    if (query) return t("Searching for {p0}", { p0: query });
  }
  if (kind === "other") {
    const mcp = mcpToolDisplay(title);
    if (mcp) return t("Using {p0}", { p0: mcp.tool });
  }
  return workSummary(kind, tallySteps([call]), true, t);
}

/**
 * What a run of work adds up to, one clause per kind: "Read 3 files, Edited 2
 * files, Ran a command". A live run is folded, so its line names the call in
 * flight instead ("Running git status") and settles to the totals.
 * Interjections the turn absorbed ride along as a trailing "N notes" clause; a
 * group holding nothing but notes is just that clause.
 */
export function workSummaryLine(steps: Block[], live = false): string {
  // While context compacts, say so instead of a bare "Working"/"Thinking".
  if (live && steps.length > 0 && isRunningCompaction(steps[steps.length - 1])) {
    return compactingText();
  }
  return summarizeWork(steps, live, translate);
}

export function settledWorkSummaryLine(steps: Block[], t: Translate): string {
  return summarizeWork(steps, false, t);
}

function summarizeWork(steps: Block[], live: boolean, t: Translate): string {
  const appSummary = bycodaWorkSummary(steps, live, t);
  if (appSummary) return appSummary;
  const call = live ? currentCall(steps) : undefined;
  if (call) return currentCallTitle(call, t);
  const tally = tallySteps(steps);
  const notes =
    tally.notes === 1 ? t("1 note") : tally.notes > 1 ? t("{p0} notes", { p0: tally.notes }) : "";
  if (tally.order.length === 0) {
    if (notes) return notes;
    if (steps.length > 0 && steps.every(isStatusStep)) return t("Status update");
    return live ? t("Thinking") : t("Thought");
  }
  return [
    ...tally.order.map((kind) => workSummary(kind, tally, false, t)),
    ...(notes ? [notes] : []),
  ].join(", ");
}

/** The icon a run of work answers to: whatever it did most of. */
export function workKind(steps: Block[]): ActivityPhaseKind {
  return (
    dominantWorkKind(steps) ??
    (steps.some((block) => block.interjection) || (steps.length > 0 && steps.every(isStatusStep))
      ? "note"
      : "think")
  );
}

/**
 * The group's header: the agent's own line if it wrote one, otherwise what the
 * calls add up to.
 */
export function activityPhaseTitle(phase: ActivityPhase, live = false, t = translate): string {
  const failure = subagentFailureSummary(phase.steps);
  if (failure) return failure;
  if (phase.headline) {
    const summary = proseSummary(phase.headline.text);
    if (hasReadableText(summary)) return summary;
    if (!summary) return phase.headline.role === "reasoning" ? t("Thinking") : t("Working");
  }
  return workSummaryLine(phase.steps, live);
}

/** The span of a turn that folds away once the agent has answered for it. */
export type WorkFold = { start: number; end: number };

/**
 * The work a turn can put away: everything from the first thing the agent did
 * up to the last group it has already narrated past, leaving the user's
 * message above and the answer that summarised the work below.
 *
 * Prose following a group puts its work away, except for calls still awaiting
 * approval. As the turn streams, each new paragraph folds the work and running
 * commentary before it, leaving the final answer visible. A late approval can
 * reopen that boundary so its controls remain available.
 *
 * Persisted interjections (system blocks with interjection chrome) are neither
 * prose nor work, so while the turn is live they stand on their own and stop
 * the fold: an answer the harness already showed never folds behind an
 * interjection that arrived after it. A settled turn groups them into the
 * trail itself, where the fold simply spans them.
 *
 * The message the agent yielded with, while work it left in the background
 * was still running, is its answer to the prompt. Whatever a finished task
 * wakes it up to say afterwards comes below that answer, not in its place.
 */
export function foldableWork(
  items: TurnItem[],
  options?: { settled?: boolean },
): WorkFold | undefined {
  const keepRunning = !options?.settled;
  let end = -1;
  let answered = false;
  for (let index = yieldedAt(items) - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item.type === "activity") {
      if (answered && isFoldableItem(item, keepRunning)) {
        end = index;
        break;
      }
      continue;
    }
    if (item.type === "block" && isProseBlock(item.block)) answered = true;
  }
  if (end < 0) return undefined;
  // Only work and the agent's commentary on it fold. A plan, a task list or a
  // call waiting on approval or still running stays where the agent put it.
  let start = end;
  while (start > 0 && isFoldableItem(items[start - 1], keepRunning)) start -= 1;
  return { start, end };
}

/**
 * Where the fold has to stop: the first group of background rows, which sits
 * right under the message the agent yielded with. The whole turn when there
 * is none.
 */
function yieldedAt(items: TurnItem[]): number {
  const index = items.findIndex((item, at) => {
    const before = items[at - 1];
    return (
      item.type === "activity" &&
      item.blocks.some((block) => !!block.tool?.background) &&
      before?.type === "block" &&
      isProseBlock(before.block)
    );
  });
  return index < 0 ? items.length : index;
}

function isFoldableItem(item: TurnItem, keepRunning = false): boolean {
  // A stack of delegated runs is work, so the fold reaches across it and the
  // turn's status line stays at the top. The rows themselves never collapse —
  // the transcript pins them outside the fold's body.
  if (item.type === "subagents") return true;
  if (item.type === "activity") {
    if (item.blocks.some(needsApproval)) return false;
    if (keepRunning && activityStillRunning(item.blocks)) return false;
    return true;
  }
  if (item.type === "images") return false;
  return isProseBlock(item.block) || isQuestionAnswer(item.block);
}

const PROGRESS_NOTE_LIMIT = 300;
/** Structure or media a reader may be looking for: headings, lists, quotes, tables, code, images. */
const STRUCTURED_PROSE = /^\s*(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\|)|```|!\[/m;

/**
 * True for a short, plain paragraph the agent wrote on the way ("Trying the other config.").
 * Anything that asks a question, carries structure or runs longer may be an answer in itself, and
 * nothing in the stream says which, so it does not count as a progress note.
 */
export function isProgressNote(block: Block): boolean {
  if (!isProseBlock(block)) return false;
  const text = block.text.trim();
  return (
    text.length <= PROGRESS_NOTE_LIMIT &&
    !/\n\s*\n/.test(text) &&
    !/[?？؟]/u.test(text) &&
    !STRUCTURED_PROSE.test(text)
  );
}

/** Calls in a run of work that ended in an error. */
export function failedWorkCount(steps: readonly Block[]): number {
  return steps.filter((block) => block.role === "tool" && toolCallState(block) === "rejected")
    .length;
}

function isQuestionTool(block: Block): boolean {
  return block.tool?.kind?.toLowerCase() === "askuserquestion";
}

/**
 * Where a turn's work begins, fold or no fold: the line the work folds behind
 * has a place to sit from the start, so it fades in rather than appearing
 * under the reader's eye and shoving the answer down.
 */
export function firstFoldableIndex(items: TurnItem[]): number {
  return items.findIndex((item) => isFoldableItem(item));
}

/** Every block inside a fold, work and commentary alike. */
export function foldedBlocks(items: TurnItem[], fold: WorkFold): Block[] {
  return items.slice(fold.start, fold.end + 1).flatMap((item) =>
    item.type === "block"
      ? [item.block]
      : // Delegated runs keep their own rows, so they are not part of what
        // the fold summarises.
        item.type === "subagents"
        ? []
        : item.blocks,
  );
}

/** True when a nested scroller should consume this wheel, not the parent. */
export function nestedScrollAbsorbsWheel(
  el: { scrollTop: number; scrollHeight: number; clientHeight: number },
  deltaY: number,
): boolean {
  if (el.scrollHeight <= el.clientHeight + 1) return false;
  const atTop = el.scrollTop <= 0;
  const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
  return (deltaY < 0 && !atTop) || (deltaY > 0 && !atBottom);
}
