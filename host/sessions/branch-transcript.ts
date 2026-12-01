import { randomUUID } from "node:crypto";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { branchTitle } from "../../src/features/sessions/model/conversationBranch";
import {
  buildConversationReplay,
  replayResetFields,
} from "../../src/features/sessions/model/conversationRewind";
import { executionUserIndex } from "../../src/features/sessions/model/executionTurn";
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
} from "../../src/shared/model/host-contracts/delegation";
import type { BranchCommand } from "../../src/shared/model/host-contracts/session-branch";
import { HostDomainRefusalError } from "../domains/context";

/** A conversation another one owns. Its settings also limit it, so a copy must not drop them. */
const OWNED_KEYS = [
  DELEGATION_PARENT_KEY,
  DELEGATION_CHAT_ONLY_KEY,
  CREW_MEMBER_KEY,
  CREW_TOOLS_KEY,
];
/** Set by the Host for the source alone. */
const SOURCE_KEYS = new Set<string>([BACKGROUND_OWNER_KEY, DELEGATION_PROVIDER_HISTORY_KEY]);

const invalid = (message: string) =>
  new HostDomainRefusalError("COMMAND_INVALID", "validation", false, message);
const busy = (message: string) =>
  new HostDomainRefusalError("COMMAND_BUSY", "conflict", false, message);
export const branchChanged = (message: string) =>
  new HostDomainRefusalError("CONTEXT_CHANGED", "conflict", false, message);

/** A user message that never reached the model, or may not have. */
const unsent = (block: Block) =>
  block.draft || block.followUpDelivery || block.workspacePreparationPending;
const unfinished = (block: Block) =>
  block.streaming ||
  ["running", "in_progress", "pending"].includes(block.tool?.status ?? "") ||
  (!!block.agentRun && !block.agentRun.unstarted && block.agentRun.endedAt === undefined) ||
  block.imageGeneration?.status === "running";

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

/** The address names the provider conversation that can reach the subagent: the source's. */
function copiedAgentRun(run: NonNullable<Block["agentRun"]>): Block["agentRun"] {
  const { address: _address, ...copy } = run as typeof run & { address?: unknown };
  return copy;
}

/**
 * One kept block without what belongs to the source alone: provider conversations to resume,
 * request ids, approval scopes, orchestration controls, and the start times and tokens that usage
 * reports count. The author stays, so text an agent wrote never becomes the owner's.
 */
function branchBlock(original: Block, sessionId: string): Block {
  const {
    providerTurnId: _turn,
    appRequestId: _request,
    startedAt: _started,
    turnMetrics: _metrics,
    orchestration: _orchestration,
    streaming: _streaming,
    ...block
  } = original;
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
 * gives the model the kept history with the first message, as after a rewind.
 */
export function branchedSession(
  created: Session,
  source: Session,
  kept: readonly Block[],
  blockId: string,
): Session {
  const blocks = kept.map((block) => branchBlock(block, created.id));
  const title = sessionDisplayTitle(source.title, source.harness) || "New session";
  return {
    ...created,
    ...replayResetFields(buildConversationReplay(blocks)),
    title: branchTitle(source),
    blocks: [
      {
        id: randomUUID(),
        role: "system",
        // Plain-text fallback for surfaces that do not draw the origin row.
        text: `Branched from ${title}`,
        branchOrigin: { sessionId: source.id, blockId, title },
      },
      ...blocks,
    ],
  };
}
