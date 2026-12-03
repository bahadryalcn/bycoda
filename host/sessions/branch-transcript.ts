import { randomUUID } from "node:crypto";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { stopStreaming } from "../../src/integrations/harness/core/apply";
import { branchTitle } from "../../src/features/sessions/model/conversationBranch";
import {
  buildConversationReplay,
  replayResetFields,
} from "../../src/features/sessions/model/conversationRewind";
import { executionUserIndex } from "../../src/features/sessions/model/executionTurn";
import { withPlaceNote, type OriginPlace } from "../../src/features/sessions/model/originPlace";
import {
  sessionDisplayTitle,
  type Attachment,
  type Block,
  type Session,
} from "../../src/features/sessions/model/session";
import {
  BACKGROUND_OWNER_KEY,
  CREW_MEMBER_KEY,
  CREW_TOOLS_KEY,
  DELEGATION_CHAT_ONLY_KEY,
  DELEGATION_PARENT_KEY,
  DELEGATION_PROVIDER_HISTORY_KEY,
  STARTED_BY_KEY,
} from "../../src/shared/model/host-contracts/delegation";
import type { BranchCommand } from "../../src/shared/model/host-contracts/session-branch";
import { HostDomainRefusalError } from "../domains/context";
import { isOpenStatus, isWorkOpen } from "./open-work";
import { originText, withoutPlace } from "./origin-row";

/** A conversation another one owns. Its settings also limit it, so a copy must not drop them. */
const OWNED_KEYS = [
  DELEGATION_PARENT_KEY,
  DELEGATION_CHAT_ONLY_KEY,
  CREW_MEMBER_KEY,
  CREW_TOOLS_KEY,
];
/** Set by the Host for the source alone. */
const SOURCE_KEYS = new Set<string>([
  BACKGROUND_OWNER_KEY,
  DELEGATION_PROVIDER_HISTORY_KEY,
  // The owner branches it; the copied first message still names the conversation that wrote it.
  STARTED_BY_KEY,
]);

const invalid = (message: string) =>
  new HostDomainRefusalError("COMMAND_INVALID", "validation", false, message);
const busy = (message: string) =>
  new HostDomainRefusalError("COMMAND_BUSY", "conflict", false, message);
export const branchChanged = (message: string, cause?: unknown) =>
  new HostDomainRefusalError("CONTEXT_CHANGED", "conflict", false, message, { cause });

/** A user message that never reached the model, or may not have. */
const unsent = (block: Block) =>
  block.draft || block.followUpDelivery || block.workspacePreparationPending;
const unfinished = (block: Block) =>
  block.streaming || isWorkOpen(block) || block.imageGeneration?.status === "running";

/** The history a branch keeps. Throws, before anything is written, when it may not be copied. */
export function branchHistory(source: HostSession, command: BranchCommand): Block[] {
  const { session } = source;
  if (
    OWNED_KEYS.some((key) => session.modelSettings?.[key] !== undefined) ||
    session.orchestrationLeadId ||
    session.inboxAsk
  )
    throw invalid("Other work owns this conversation, so it cannot be branched.");
  if (session.worktreeRemoved)
    throw invalid("This conversation's checkout was removed, so it cannot be branched.");
  const end = session.blocks.findIndex((block) => block.id === command.blockId);
  const reply = session.blocks[end];
  // Other turns may move the revision, so the reply's own last change is what counts.
  const changedAt = source.blockRevisions?.[command.blockId] ?? source.revision;
  if (!reply || command.expectedRevision > source.revision || changedAt > command.expectedRevision)
    throw branchChanged("This reply changed. Review it and try again.");
  if (
    !["assistant", "plan", "tasks"].includes(reply.role) ||
    unsent(reply) ||
    reply.internal ||
    !reply.text.trim()
  )
    throw invalid("Select a completed reply from this conversation.");
  const kept = session.blocks.slice(0, end + 1);
  if (kept.some((block) => block.approval && !block.approval.decided))
    throw busy("Answer the open approval before branching from this reply.");
  if (
    reply.streaming ||
    kept.some((block) => block.shell?.running) ||
    (source.status === "running" &&
      (end > executionUserIndex(session.blocks) || kept.some(unfinished)))
  )
    throw busy("Wait for the work up to this reply to finish, then try again.");
  return kept.filter((block) => !unsent(block) && block.handoff?.status !== "preparing");
}

/** The annotation names the conversation that holds it, so a resend of the copy stays possible. */
const copiedAttachment = (file: Attachment, sessionId: string): Attachment =>
  file.browserAnnotation
    ? { ...file, browserAnnotation: { ...file.browserAnnotation, sessionId } }
    : file;

/**
 * A subagent run, and the ones inside it. The address names the provider conversation that can
 * reach the subagent: the source's. No end time is made up for a run that was still going.
 */
function copiedAgentRun(run: NonNullable<Block["agentRun"]>): NonNullable<Block["agentRun"]> {
  const { address: _address, ...copy } = run;
  return {
    ...copy,
    steps: copy.steps.map((step) => ({
      ...step,
      ...(isOpenStatus(step.status) ? { status: "interrupted" } : {}),
      ...(step.agentRun ? { agentRun: copiedAgentRun(step.agentRun) } : {}),
    })),
  };
}

/** Work that still ran in the source does not run in the copy, also while the copy has a turn. */
function copiedTool(block: Block): Pick<Block, "tool"> {
  const { tool } = block;
  if (!tool || !(isOpenStatus(tool.status) || (block.streaming && !tool.status))) return {};
  // On an advisor call, "interrupted" would mean that the model went on without an answer.
  const status = tool.kind?.toLowerCase() === "advisor" ? "cancelled" : "interrupted";
  return { tool: { ...tool, status } };
}

/**
 * One kept block without what belongs to the source alone: provider conversations to resume,
 * approval scopes, orchestration controls, and the start times and tokens that usage reports
 * count. The author stays, so text an agent wrote never becomes the owner's.
 */
function branchBlock(original: Block, sessionId: string): Block {
  const {
    ownerMessageId: _ownerMessage,
    providerTurnId: _turn,
    startedAt: _started,
    turnMetrics: _metrics,
    orchestration: _orchestration,
    streaming: _streaming,
    ...block
  } = withoutPlace(original);
  return {
    ...block,
    ...(block.attachments
      ? { attachments: block.attachments.map((file) => copiedAttachment(file, sessionId)) }
      : {}),
    ...(block.approval
      ? { approval: { requestId: block.approval.requestId, decided: block.approval.decided } }
      : {}),
    // Its source could resume the old provider conversation; the replay replaces its summary.
    ...(block.handoff
      ? { handoff: { ...block.handoff, source: undefined, pending: undefined } }
      : {}),
    // The process that may still run belongs to the source. The output still says so.
    ...(block.shell ? { shell: { ...block.shell, terminationFailed: undefined } } : {}),
    ...copiedTool(original),
    ...(block.agentRun ? { agentRun: copiedAgentRun(block.agentRun) } : {}),
    ...(block.taskList ? { taskList: { ...block.taskList, providerSessionId: undefined } } : {}),
    ...(block.btwThreads
      ? {
          btwThreads: block.btwThreads
            .filter((thread) => thread.status === "ready")
            .map((thread) => ({
              ...thread,
              providerThreadId: undefined,
              pendingBlocks: undefined,
            })),
        }
      : {}),
  };
}

/** The settings a branch takes from its source. Its folder belongs to the new conversation. */
export function branchSettings(source: Session) {
  return {
    harness: source.harness,
    model: source.model,
    modelSettings: Object.fromEntries(
      Object.entries(source.modelSettings ?? {}).filter(([key]) => !SOURCE_KEYS.has(key)),
    ),
    runtimeMode: source.runtimeMode,
    ...(source.providerAccountId ? { providerAccountId: source.providerAccountId } : {}),
  };
}

/**
 * `created` as a branch of `source`. Only `created` and the copied blocks reach the result, so no
 * run, queue, question, goal, limit or provider conversation of the source can. The bounded replay
 * gives the model the kept history with the first message, as after a rewind. `place` is set when
 * the files can differ from the source's, so both the row and the replay say so.
 */
export function branchedSession(
  created: Session,
  source: Session,
  kept: readonly Block[],
  blockId: string,
  place?: OriginPlace,
): Session {
  // Also settles images, plans, tasks and compaction that were still in progress.
  const { blocks } = stopStreaming({
    ...created,
    blocks: kept.map((block) => branchBlock(block, created.id)),
  });
  const title = sessionDisplayTitle(source.title, source.harness) || "New session";
  return {
    ...created,
    ...replayResetFields(withPlaceNote(buildConversationReplay(blocks), place)),
    title: branchTitle(source),
    blocks: [
      {
        id: randomUUID(),
        role: "system",
        text: originText(`Branched from ${title}`, place),
        branchOrigin: { sessionId: source.id, blockId, title, ...(place ? { place } : {}) },
      },
      ...blocks,
    ],
  };
}
