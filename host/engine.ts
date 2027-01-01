import { resolveCanonicalProject } from "./domains/projects/work-visibility";
import { sessionCompactSettings } from "../src/features/sessions/model/autoCompact";
import { composeCommandAdmission } from "./execution/command-admission";
import { unprotectedTurnNotice } from "./sessions/unprotected-turn";
import { EngineOperations } from "./engine-operations";
import { hostCompactionEvents } from "./sessions/compaction-events";
import { admitRunDuration, finishRunDuration } from "./execution/run-duration";
import {
  AssistantTurnPolicyDeferredError,
  recordDeferredAssistantTurn,
} from "./assistant/core/assistant-turn-policy";
import { hostQuestionToken } from "./sessions/question-source";
import {
  parseQuestionReply,
  resolveAuthorizedQuestionAttachments,
} from "./sessions/question-reply";
import { AsyncLocalStorage } from "node:async_hooks";
import type { QueuedMessage, SessionMessageAuthor } from "../src/features/sessions/model/session";
import {
  QueuedCommandReferenceSchema,
  type CommandReceipt as ContractReceipt,
} from "../src/shared/model/host-contracts/session-commands";
import { writtenByAgent } from "../src/features/sessions/model/agentText";
import { resumePromptKind } from "../src/features/sessions/model/userPromptText";
import { isWorkOpen } from "./sessions/open-work";
import { onlyReportsWait, QUEUED_REWIND_REFUSAL, type RewindQueue } from "./sessions/rewind-queue";
import type { SteerQueue } from "./sessions/session-queue";
import {
  expandOwnerCommand,
  readOutsideReferences,
  withReferences,
  type MessageReferences,
  type OwnerMessage,
} from "./sessions/owner-message";
import {
  isHeldCommand,
  readOwnerTask,
  runOwnerTask,
  type ComposeWork,
} from "./sessions/owner-task";
import { assertNoOpenOwnerEpic, runOwnerEpic } from "./orchestration/owner-epic";
import { isOperatorMessage, readOperatorMessage } from "./operator/operator-access";
import { assertOperatorMessage, endOperatorForStop } from "./operator/operator-control";
import { beginOperatorRun, endOperatorRun, isOperatorRun } from "./operator/operator-grant";
import { assertOperatorLimit } from "./operator/operator-limit";
import { t } from "../src/shared/i18n/core";
import { isStoppedConversation } from "./sessions/queue-ready";
import { executionUserIndex } from "../src/features/sessions/model/executionTurn";
import { HostRunWriters } from "./execution/run-writers";
import type { HostRunHandle } from "../src/integrations/harness/core/hostRun";
import { HostAuthorityFenceError } from "./storage/authority-fence";
import {
  isStorageConstraintFailure,
  persistenceRetryDelay,
  RECOVERY_REVISION_GAP,
  reportPersistenceFailure,
  SessionRevisionConflictError,
} from "./storage/session-revision";
import {
  preserveLiveBatch,
  rebaseLiveBatch,
  resolveRevisionConflict,
  type LiveBatch,
} from "./sessions/live-batch-recovery";
import { createHash, randomUUID } from "node:crypto";
import { isApprovalOccurrenceId } from "../src/shared/model/approvalOccurrence";
import { CLAUDE_WORKSPACE_GLOB } from "../src/shared/model/sessionApprovalGrant";
import { SessionApprovalGrants, sessionApprovalOwner } from "./approvals/session-approval-grants";
import { parseProviderAccountId } from "../src/features/providers/model/providerAccountId";
import { assertHostProviderAccount } from "./providers/provider-accounts";
import type { CurrentChatTarget } from "./providers/current-target";
import { mkdir, readFile, realpath, stat } from "node:fs/promises";
import { sanitizeThreadTitle } from "@bycoda/core/session-title";
import { basename, isAbsolute, dirname, join, relative } from "node:path";
import { HostCheckpoints } from "./checkpoints/checkpoints";
import { workspacePath } from "./workspaces/workspace";
import type { TurnGitHistory } from "./workspaces/workspace-service-contracts";
import type { ConversationRewindAdapter } from "./sessions/session-rewind";
import { durableWrite, refComponent } from "./git/turn-git-history";
import { previewContextualSession } from "./sessions/contextual-session";
import { modelSettings } from "./sessions/command-model-settings";
import { clientMessageCommand } from "./sessions/client-message-id";
import { noteContextMeta, readNoteContext } from "../src/features/notes/noteContext";
import {
  inboxAskPrompt,
  inboxCardTitle,
  readInboxAsk,
  readInboxCard,
} from "../src/features/inbox/public/inboxCard";
import { readLinkedWorkItem } from "./sessions/linked-work-item";
import {
  agentMessageSources,
  cardContext,
  cardRequest,
  messageSkillText,
  withAgentSender,
  withInboxAsk,
} from "./sessions/message-context";
import { isEditTool } from "../src/integrations/harness/core/preview";
import { homedir } from "node:os";
import { HandoffHistoryStore } from "./tasks/handoff-history";
import { dropContextWindow } from "../src/features/sessions/model/contextUsage";
import { buildBudgetedHandoff, handoffHistory } from "../src/features/sessions/model/handoffBudget";
import { renameHostWorktreeBranch, resolveHostWorktreeAsync } from "./git/git-worktrees";
import { PROJECTLESS_PROJECT_ID } from "../src/shared/model/host-contracts/projectless-sessions";
import {
  assertProjectlessCreate,
  isProjectlessScope,
  projectlessSessionCwd,
} from "./sessions/projectless-scope";
import {
  applyHarnessEvent,
  promoteLastAssistantToPlan,
  setQuestionAnswerSource,
  stopStreaming,
} from "../src/integrations/harness/core/apply";
import {
  approvedPlanForMessage,
  buildPlanPrompt,
  isBuildablePlan,
  planTurnPrompt,
} from "../src/features/sessions/model/plan";
import { changedBlocks, type BlockChanges } from "../src/features/sessions/model/blockChanges";
import { isBackgroundOnly } from "../src/features/sessions/model/activityDock";
import {
  modelBelongsToHarness,
  modelContextWindow,
  resolveModel,
} from "../src/features/sessions/model/models";
import {
  appendNextHandoff,
  appendReadyHandoff,
  buildDeterministicHandoff,
  finishHandoffDelivery,
  holdHandoff,
  pendingHandoff,
  planComposerSwitch,
  settleHandoffDelivery,
  startHandoffDelivery,
} from "../src/features/sessions/model/handoff";
import { isVisionImage } from "../src/features/sessions/model/attachmentPrompt";
import { stripAttachmentTokens } from "../src/features/sessions/model/attachmentTokens";
import { hostModelRoutingService } from "./model-routing/runtime";
import { readModelRouting } from "./model-routing/storage";
import { usageLimitAfterTargetChange } from "../src/features/sessions/model/usageLimit";
import { LeaseHeldError } from "./execution/lease-held";
import { HostDomainRefusalError, refuseHost } from "./domains/context";
import { createLogger } from "./diagnostics/logger";
import { collectGitTimings, emptyGitTimings, gitTimingFields } from "./git/git-exec-pool";
import {
  beginAgentStartup,
  markAgentStartup,
  timeAgentStartupWait,
} from "../src/integrations/harness/core/agentStartup";
import { CodexWriterRetirementRefusal } from "../src/integrations/harness/providers/codex/codex";
import type {
  HarnessEvent,
  HarnessSessionInput,
  HarnessOperationContext,
  SendTurnInput,
} from "../src/integrations/harness/core/types";
import { TurnNotReadyError } from "../src/integrations/harness/core/types";
import {
  HARNESS_LABEL,
  RUNTIME_MODES,
  canReplaceSessionTitle,
  formatSessionTitle,
  harnessSupportsAttachments,
  titleFromPrompt,
  type Attachment,
  type Session,
} from "../src/features/sessions/model/session";
import { namedWorktreeBranch } from "../src/features/source-control/model/worktreeBranchName";
import {
  isRemoteProvider,
  type HostCommand,
  type HostSession,
  type CommandReceipt,
  type RemoteProvider,
  type ContextualSessionInput,
} from "../src/features/connections/model/protocol";
import type { HostProvider } from "./providers/providers";
import { withTimeout } from "../src/shared/lib/withTimeout";
import type {
  WorkspaceRpcRequest,
  WorkspaceRpcResponse,
} from "./workspaces/workspace-rpc-contracts";
import {
  installHostAdditionalDirsResolver,
  setSessionAdditionalDirs,
  validateAdditionalDirs,
} from "./sessions/session-additional-dirs";
import {
  ProviderActivityRetirements,
  stopCapturedProvider,
  type ProviderActivityRetirement,
} from "./providers/provider-activity-retirement";
import { HostStore } from "./store";
import { isSessionRunActivity } from "./sessions/session-run-activity";
import { registerCompletionNotice } from "./sessions/session-completion-notice";
import {
  BATCHED,
  drainPendingEvents,
  FLUSH_MS,
  isLiveToolOutput,
  markUnsaved,
  PendingEvents,
  trackToolBaseline,
} from "./engine-support/event-batch";
import {
  findRunningMcpExecuteBlock,
  isRunningToolBlock,
  type McpExecuteProgressReporter,
  type McpExecuteProgressTarget,
} from "./engine-support/mcp-execute-progress";
import { parseRemoteAttachments, resolveAttachments } from "./attachments/attachments";
import { runHostShell } from "./execution/shell";
import {
  assertShellOwnershipAvailable,
  hasShellPhysicalOwner,
  reconcileShellOwnership,
  reserveShellOwnership,
} from "./execution/shell-ownership";
import { isTaskWorktreeRemoving } from "./tasks/task-worktree-cleanup";
import { prepareHostSkillPrompt } from "./skills/prompt-skills";
import {
  commandWithContextRefusal,
  hostProviderCommand,
  providerCommandFrom,
  readSavedCommands,
} from "./skills/provider-command";
import { savedPromptWords } from "./sessions/saved-prompt";
import {
  CROSS_ADVISOR_KEY,
  CROSS_DELEGATION_KEYS,
  DELEGATION_CHAT_ONLY_KEY,
  DELEGATION_PARENT_KEY,
  decodeDelegationParent,
} from "../src/shared/model/host-contracts/delegation";
import { IMAGE_MODELS_KEY } from "../src/shared/model/host-contracts/image-models";
import {
  delegatedChatOnlyHistory,
  privateDelegateDirectory,
  privateDelegateReplay,
} from "./delegation/child-native";
import {
  extractChatCitations,
  projectChatCitationsForProvider,
} from "../src/features/sessions/model/chatCitation";
import { bycodaMcpOnly, nativeReadOnly } from "../src/integrations/harness/core/nativeToolLimits";
import { bykitHint } from "./bykit/bykit-hint";
import { nativeSearchHint } from "./bykit/bykit-profile";
import {
  forgetRuntimeHint,
  harnessRuntimeHints,
  type RuntimeToolCapabilities,
  markRuntimeHintDelivered,
  pendingRuntimeHint,
  prepareRuntimeHint,
  resetCompactedRuntimeHint,
} from "../src/integrations/harness/core/runtimeGuidance";
import { additionalDirsFor } from "../src/integrations/harness/core/additionalDirs";
import {
  appendRuntimeAndWorkspace,
  prependOwnerPreferences,
} from "../src/integrations/harness/core/runtimeContext";
import {
  canRewindConversation,
  markConversationTurnStopped,
  buildConversationReplay,
  conversationReplayPrompt,
  rewindConversationBeforeMessage,
  withCurrentDrafts,
} from "../src/features/sessions/model/conversationRewind";
import { conversationRewindStrategy } from "../src/features/sessions/model/conversationRewindStrategy";
import {
  canClearConversation,
  clearConversation,
} from "../src/features/sessions/model/clearConversation";
import { isClearSessionCommand } from "../src/features/sessions/model/newSessionCommand";
import {
  SHELL_COMMAND_LIMIT,
  finishShellBlock,
  interruptShellBlock,
  pendingShellRuns,
  shellBlock,
  withShellContext,
  type ShellResult,
} from "../src/features/sessions/model/shellRun";
import { newRequestId } from "../src/shared/lib/id/requestId";
import { errorText } from "../src/shared/lib/errors";
import { assertSessionFolder } from "./sessions/session-folder";
import { sentHandoffMeta, withHandoffCard } from "./sessions/handoff-card";
import { takeHostCompaction } from "./sessions/host-compaction";
import { humanizeModelId } from "../src/shared/model/modelNameFromId";
import { COMPACTION_STATUS_KEY } from "../src/shared/model/compactionStatus";
import { compactedText, compactingText } from "../src/features/sessions/model/compactionStatus";
import { compactionFailedText } from "../src/integrations/harness/core/providerNotices";
import {
  secondOpinionFits,
  secondOpinionMeta,
  shownSecondOpinion,
} from "./sessions/second-opinion-meta";
import { shownMessageText } from "../src/features/sessions/model/messageText";
import { ORIGIN_PLACE_NOTES } from "../src/features/sessions/model/originPlace";
import { previousContextBlock } from "../src/features/sessions/model/quotedData";
import { originPlace, withOriginRow } from "./sessions/origin-row";
import { relayProviderSession, requeueUnsentRelay } from "./sessions/subagent-relay-run";
import { SECOND_OPINION_TITLE } from "../src/features/sessions/model/secondOpinion";
import { readHandoffCard } from "../src/features/sessions/model/handoffCard";
import { utilityCompletionProof } from "./sessions/utility-completion-proof";
import { mcpAppModelContexts } from "./mcp/hub/app-model-context";

function assertModelProvider(harness: RemoteProvider, model: string): void {
  if (!modelBelongsToHarness(harness, model))
    throw new HostDomainRefusalError(
      "COMMAND_INVALID",
      "validation",
      false,
      `Model "${model}" does not belong to provider "${harness}". Select a matching provider and model.`,
    );
}

const text = (value: unknown, label: string, max = 128): string => {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0"))
    throw new Error(`Invalid ${label}`);
  return value;
};

function contextualInput(v: Record<string, unknown>): ContextualSessionInput {
  if (
    !isRemoteProvider(v.harness) ||
    !["handoff", "secondOpinion"].includes(String(v.mode)) ||
    !Number.isSafeInteger(v.expectedRevision) ||
    Number(v.expectedRevision) < 0
  )
    throw new Error("Invalid contextual session request");
  if (
    v.providerAccountId !== undefined ||
    (v.account !== undefined && v.account !== "host-default")
  )
    throw new Error("Only the host default account is supported for contextual sessions");
  return {
    sessionId: text(v.sessionId, "source session ID"),
    sourceBlockId: text(v.sourceBlockId, "source reply ID"),
    expectedRevision: Number(v.expectedRevision),
    mode: v.mode as ContextualSessionInput["mode"],
    harness: v.harness,
    model: text(v.model, "model", 200),
    modelSettings: modelSettings(v.modelSettings),
  };
}

function isStoppableRunningItem(block: Session["blocks"][number] | undefined): boolean {
  if (!block?.tool) return false;
  if (!["running", "in_progress", "pending"].includes(block.tool.status ?? "")) return false;
  if (block.approval && !block.approval.decided) return false;
  if (block.agentRun) return block.agentRun.endedAt === undefined;
  return block.tool.background === true;
}

const LIVE_DELEGATION_SETTINGS_KEYS = new Set<string>([...CROSS_DELEGATION_KEYS, IMAGE_MODELS_KEY]);

function isDelegationOnlyConfigure(
  session: HostSession["session"],
  command: Extract<HostCommand, { type: "configure" }>,
): boolean {
  const harness = command.harness ?? session.harness;
  if (harness !== session.harness) return false;
  if (command.model !== session.model) return false;
  if (command.runtimeMode !== session.runtimeMode) return false;
  if (
    command.providerAccountId !== undefined &&
    (command.providerAccountId ?? "default") !== (session.providerAccountId ?? "default")
  )
    return false;
  const prev = session.modelSettings ?? {};
  const next = command.modelSettings ?? {};
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
  let changedDelegation = false;
  for (const key of keys) {
    if (LIVE_DELEGATION_SETTINGS_KEYS.has(key)) {
      if (prev[key] !== next[key]) changedDelegation = true;
      continue;
    }
    if (prev[key] === next[key]) continue;
    if (key === "advisor" && next.advisor === "off" && next[CROSS_ADVISOR_KEY] === "null") continue;
    return false;
  }
  return changedDelegation;
}

export function parseCommand(input: unknown): HostCommand {
  input = clientMessageCommand(input);
  let command = parseCommandBody(input);
  // A steer of a queued row names that row; the Host marks it instead of adding another.
  const queued = (input as Record<string, unknown>).queued;
  if (command.type === "steer" && queued !== undefined)
    command = { ...command, queued: QueuedCommandReferenceSchema.parse(queued) };
  const value = (input as Record<string, unknown>).authorityGeneration;
  if (value === undefined) return command;
  if (!Number.isSafeInteger(value) || Number(value) < 1)
    throw new Error("Invalid authority generation");
  return { ...command, authorityGeneration: Number(value) };
}
/**
 * The queue row a send names. It is not part of the parsed command: a retry after the queue
 * changed names another revision, and it must still get its receipt.
 */
const sentRowId = (raw: unknown): string | undefined =>
  QueuedCommandReferenceSchema.optional().parse((raw as { queued?: unknown }).queued)?.id;
function parseCommandBody(input: unknown): HostCommand {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Invalid command");
  const v = input as Record<string, unknown>;
  const commandId = text(v.commandId, "command ID");
  if (
    v.noteCard !== undefined &&
    (v.type !== "send" ||
      typeof v.text !== "string" ||
      /^\s*\/(?:clear|compact|new|plan)(?:\s|$)/i.test(v.text))
  )
    throw new Error("Send note context as a new regular message");
  if (
    v.inboxCard !== undefined &&
    (v.type !== "send" ||
      typeof v.text !== "string" ||
      /^\s*\/(?:clear|compact|new|plan)(?:\s|$)/i.test(v.text))
  )
    throw new Error("Send an inbox item as a new regular message");
  if (
    v.handoffCard !== undefined &&
    (v.type !== "send" ||
      typeof v.text !== "string" ||
      /^\s*\/(?:clear|compact|new|plan)(?:\s|$)/i.test(v.text))
  )
    throw new Error("Send a handoff summary as a new regular message");
  if (v.type === "create") {
    if (
      v.workspaceMode !== undefined &&
      v.workspaceMode !== "current" &&
      v.workspaceMode !== "worktree"
    )
      throw new Error("Invalid workspace mode");
    if (!isRemoteProvider(v.harness) || !RUNTIME_MODES.includes(v.runtimeMode as never))
      throw new Error("Invalid provider or permission mode");
    if (
      v.autoWorktreeBranch !== undefined &&
      (v.worktreeCwd === undefined ||
        typeof v.autoWorktreeBranch !== "string" ||
        !/^by\/[a-z0-9]{8}$/.test(v.autoWorktreeBranch))
    )
      throw new Error("Invalid automatically created worktree branch");
    if (v.projectId === PROJECTLESS_PROJECT_ID) assertProjectlessCreate(v);
    return {
      type: "create",
      commandId,
      projectId: text(v.projectId, "project ID"),
      ...(v.sessionId !== undefined ? { sessionId: text(v.sessionId, "session ID", 128) } : {}),
      ...(v.workspaceId !== undefined ? { workspaceId: text(v.workspaceId, "workspace ID") } : {}),
      ...(v.workspaceMode !== undefined
        ? { workspaceMode: v.workspaceMode as "current" | "worktree" }
        : {}),
      ...(v.worktreeCwd !== undefined
        ? { worktreeCwd: text(v.worktreeCwd, "working copy", 4096) }
        : {}),
      ...(v.autoWorktreeBranch !== undefined
        ? { autoWorktreeBranch: v.autoWorktreeBranch as string }
        : {}),
      ...(v.inboxAsk === undefined ? {} : { inboxAsk: readInboxAsk(v.inboxAsk) }),
      ...(v.linkedWorkItem === undefined
        ? {}
        : { linkedWorkItem: readLinkedWorkItem(v.linkedWorkItem) }),
      harness: v.harness,
      ...(v.providerAccountId === undefined
        ? {}
        : { providerAccountId: parseProviderAccountId(v.providerAccountId, v.harness) }),
      model: text(v.model, "model", 200),
      ...(v.modelSettings !== undefined ? { modelSettings: modelSettings(v.modelSettings) } : {}),
      runtimeMode: v.runtimeMode as Session["runtimeMode"],
    };
  }
  const sessionId = text(v.sessionId, "session ID");
  if (v.type === "regenerateTitle") {
    if (!isRemoteProvider(v.harness)) throw new Error("Invalid provider");
    if (typeof v.expectedTitle !== "string" || v.expectedTitle.length > 4096)
      throw new Error("Invalid expected session title");
    return {
      type: "regenerateTitle",
      commandId,
      sessionId,
      expectedTitle: v.expectedTitle,
      harness: v.harness,
      model: text(v.model, "model", 200),
      ...(v.modelSettings === undefined ? {} : { modelSettings: modelSettings(v.modelSettings) }),
      ...(v.providerAccountId === undefined
        ? {}
        : {
            providerAccountId: parseProviderAccountId(v.providerAccountId, v.harness),
          }),
    };
  }
  if (v.type === "contextual")
    return {
      type: "contextual",
      commandId,
      ...contextualInput(v),
      previewDigest: text(v.previewDigest, "reviewed context digest", 64),
    };
  if (v.type === "configure") {
    if (
      v.expectedRevision !== undefined &&
      (!Number.isSafeInteger(v.expectedRevision) || Number(v.expectedRevision) < 0)
    )
      throw new Error("Invalid expected session revision");
    if (v.harness !== undefined && !isRemoteProvider(v.harness))
      throw new Error("Invalid provider");
    if (!RUNTIME_MODES.includes(v.runtimeMode as never)) throw new Error("Invalid permission mode");
    return {
      type: "configure",
      commandId,
      sessionId,
      ...(v.expectedRevision === undefined ? {} : { expectedRevision: Number(v.expectedRevision) }),
      ...(v.harness !== undefined ? { harness: v.harness as RemoteProvider } : {}),
      // With an omitted harness this is only the account ID syntax check. The
      // actual persisted target provider/profile is checked before mutation.
      ...(v.providerAccountId === undefined
        ? {}
        : {
            providerAccountId:
              v.providerAccountId === null
                ? null
                : parseProviderAccountId(
                    v.providerAccountId,
                    v.harness === undefined ? "codex" : String(v.harness),
                  ),
          }),
      model: text(v.model, "model", 200),
      modelSettings: modelSettings(v.modelSettings),
      runtimeMode: v.runtimeMode as Session["runtimeMode"],
    };
  }
  if (v.resumeAtReset !== undefined && typeof v.resumeAtReset !== "boolean")
    throw new Error("Invalid resume at reset setting");
  const resumeAtReset =
    (v.type === "send" || v.type === "compact") && typeof v.resumeAtReset === "boolean"
      ? { resumeAtReset: v.resumeAtReset }
      : {};
  if (v.type === "compact") return { type: "compact", commandId, sessionId, ...resumeAtReset };
  if (v.type === "usageLimit") {
    if (!["arm", "disarm", "dismiss"].includes(String(v.action)))
      throw new Error("Invalid usage limit action");
    return {
      type: "usageLimit",
      commandId,
      sessionId,
      action: v.action as "arm" | "disarm" | "dismiss",
    };
  }
  if (v.type === "send" || v.type === "draft" || v.type === "steer") {
    if (v.agentText !== undefined && (v.agentText !== true || v.type === "steer"))
      throw new Error("Invalid agent text mark");
    if (
      v.type === "draft" &&
      v.expectedRevision !== undefined &&
      (!Number.isSafeInteger(v.expectedRevision) || Number(v.expectedRevision) < 0)
    )
      throw new Error("Invalid expected session revision");
    if (
      v.noteCard !== undefined &&
      (v.type !== "send" ||
        (v.intent && v.intent !== "default" && v.intent !== "plan") ||
        v.planBlockId ||
        v.draftBlockId ||
        v.secondOpinion)
    )
      throw new Error("Send note context as a new regular message");
    const noteCard = v.noteCard === undefined ? undefined : readNoteContext(v.noteCard);
    if (
      v.inboxCard !== undefined &&
      ((v.intent && v.intent !== "default" && v.intent !== "plan") ||
        v.planBlockId ||
        v.draftBlockId ||
        v.secondOpinion)
    )
      throw new Error("Send an inbox item as a new regular message");
    const inboxCard = v.inboxCard === undefined ? undefined : readInboxCard(v.inboxCard);
    if (
      v.handoffCard !== undefined &&
      ((v.intent && v.intent !== "default" && v.intent !== "plan") ||
        v.planBlockId ||
        v.draftBlockId ||
        v.secondOpinion ||
        v.ciContext)
    )
      throw new Error("Send a handoff summary as a new regular message");
    const handoffCard = v.handoffCard === undefined ? undefined : readHandoffCard(v.handoffCard);
    if (
      v.ciContext !== undefined &&
      (v.type !== "send" ||
        (v.intent && v.intent !== "default") ||
        noteCard ||
        inboxCard ||
        v.planBlockId ||
        v.draftBlockId ||
        v.secondOpinion)
    )
      throw new Error("Send CI context as a new regular message");
    const ciContext =
      v.ciContext === undefined ? undefined : text(v.ciContext, "CI context", 24_000);
    const attachments = parseRemoteAttachments(v.attachments);
    if (
      typeof v.text !== "string" ||
      v.text.length > 256_000 ||
      v.text.includes("\0") ||
      (!v.text.trim() &&
        !noteCard &&
        !inboxCard &&
        !handoffCard &&
        attachments.length === 0 &&
        // Without a list the draft's own files are sent.
        !(v.type === "send" && v.draftBlockId !== undefined && v.attachments === undefined))
    )
      throw new Error("Invalid prompt");
    if (
      v.type === "send" &&
      v.intent !== undefined &&
      !["default", "plan", "build", "orchestrate"].includes(String(v.intent))
    )
      throw new Error("Invalid turn intent");
    if (v.planBlockId !== undefined && (v.type !== "send" || v.intent !== "build"))
      throw new Error("Invalid plan build");
    if (
      v.expectedPlanText !== undefined &&
      (v.type !== "send" ||
        v.intent !== "build" ||
        !v.planBlockId ||
        typeof v.expectedPlanText !== "string" ||
        v.expectedPlanText.length > 256_000 ||
        v.expectedPlanText.includes("\0") ||
        v.draftBlockId !== undefined ||
        attachments.length > 0)
    )
      throw new Error("Invalid reviewed plan");
    if (v.type === "steer")
      return {
        type: "steer",
        commandId,
        sessionId,
        runId: text(v.runId, "run ID"),
        text: v.text,
        ...(attachments.length ? { attachments } : {}),
      };
    return {
      type: v.type,
      commandId,
      sessionId,
      ...(v.type === "draft" && v.expectedRevision !== undefined
        ? { expectedRevision: Number(v.expectedRevision) }
        : {}),
      ...resumeAtReset,
      text: v.text,
      ...(v.type === "send" && v.contextReplay !== undefined
        ? { contextReplay: text(v.contextReplay, "conversation context", 24_000) }
        : {}),
      // With a draft, an empty list says that its files were removed. No list keeps them.
      ...(attachments.length ||
      (v.type === "send" && v.draftBlockId !== undefined && v.attachments !== undefined)
        ? { attachments }
        : {}),
      ...(v.type === "send" && v.intent
        ? { intent: v.intent as Extract<HostCommand, { type: "send" }>["intent"] }
        : {}),
      ...(v.type === "send" && v.draftBlockId !== undefined
        ? { draftBlockId: text(v.draftBlockId, "draft block ID") }
        : {}),
      ...(v.type === "send" && v.planBlockId !== undefined
        ? { planBlockId: text(v.planBlockId, "plan block ID") }
        : {}),
      ...(v.type === "send" && v.expectedPlanText !== undefined
        ? { expectedPlanText: v.expectedPlanText as string }
        : {}),
      ...(v.type === "send" && v.secondOpinion !== undefined
        ? { secondOpinion: secondOpinionMeta(v.secondOpinion) }
        : {}),
      ...(v.type === "send" && noteCard ? { noteCard } : {}),
      ...(v.type === "send" && inboxCard ? { inboxCard } : {}),
      ...(v.type === "send" && handoffCard ? { handoffCard } : {}),
      ...(v.type === "send" && ciContext ? { ciContext } : {}),
      ...(v.agentText === true ? { agentText: true as const } : {}),
      ...(v.type === "send" && v.additionalDirs !== undefined
        ? {
            additionalDirs: Array.isArray(v.additionalDirs)
              ? (v.additionalDirs as string[])
              : (() => {
                  throw new Error("Invalid additional folders");
                })(),
          }
        : {}),
    };
  }
  if (v.type === "removeDraft")
    return {
      type: "removeDraft",
      commandId,
      sessionId,
      draftBlockId: text(v.draftBlockId, "draft block ID"),
    };
  if (v.type === "rewind") {
    if (
      v.expectedRevision !== undefined &&
      (!Number.isSafeInteger(v.expectedRevision) || Number(v.expectedRevision) < 0)
    )
      throw new Error("Invalid expected session revision");
    return {
      type: "rewind",
      commandId,
      sessionId,
      blockId: text(v.blockId, "message block ID"),
      ...(v.expectedRevision === undefined ? {} : { expectedRevision: Number(v.expectedRevision) }),
    };
  }
  if (v.type === "shell")
    return {
      type: "shell",
      commandId,
      sessionId,
      line: text(v.line, "shell command", SHELL_COMMAND_LIMIT),
    };
  const runId = text(v.runId, "run ID");
  if (v.type === "stopItem") {
    if (v.blockId === undefined && v.callId === undefined)
      return { type: "stopItem", commandId, sessionId, runId };
    return {
      type: "stopItem",
      commandId,
      sessionId,
      runId,
      blockId: text(v.blockId, "agent block ID"),
      callId: text(v.callId, "agent call ID"),
    };
  }
  if (v.type === "cancel") return { type: "cancel", commandId, sessionId, runId };
  if (!Number.isSafeInteger(v.requestId) || Number(v.requestId) < 0)
    throw new Error("Invalid request ID");
  const requestId = Number(v.requestId);
  if (v.type === "approve" && (v.decision === "allow" || v.decision === "deny")) {
    if (v.allowForSession !== undefined && (v.allowForSession !== true || v.decision !== "allow"))
      throw new Error("Invalid session approval decision");
    if (!isApprovalOccurrenceId(v.approvalOccurrenceId))
      throw new Error(
        "Approval request identity is missing or invalid. Refresh this request before responding.",
      );
    return {
      type: "approve",
      commandId,
      sessionId,
      runId,
      requestId,
      approvalOccurrenceId: v.approvalOccurrenceId,
      decision: v.decision,
      ...(v.allowForSession === true ? { allowForSession: true } : {}),
    };
  }
  if (v.type === "answer") {
    const reply = parseQuestionReply(v.reply);
    return { type: "answer", commandId, sessionId, runId, requestId, reply };
  }
  throw new Error("Unsupported command");
}

/** Upper bound for generating a branch name before the temporary one is kept. */
const BRANCH_NAME_DEADLINE_MS = 20_000;

/** S1 supplies registry identity; S2 supplies capture and the durable recovery fence.
 * The resolver must reject unknown/broken managed ownership rather than return legacy.
 */
export interface ManagedTurnHistoryAdapter {
  /** Exact snapshots and writer admission are experimental and opt-in per Host. */
  exactGitRewindEnabled?(): boolean | Promise<boolean>;
  history: TurnGitHistory;
  workspaceForSession(value: HostSession): Promise<{ workspaceId: string; path?: string } | null>;
  /** Renames the workspace's temporary `by/<8hex>` branch; the Host registry owns the rename. */
  renameBranch?(
    request: WorkspaceRpcRequest<"workspaces.renameBranch">,
  ): Promise<WorkspaceRpcResponse<"workspaces.renameBranch">>;
  assertWritable(workspaceId: string): Promise<void>;
  prepareWorkspaceForCreate?(request: {
    projectId: string;
    sessionId: string;
    idempotencyKey: string;
    workspaceMode?: "current" | "worktree";
  }): Promise<{ workspaceId: string } | null>;
  workspaceForCreate?(request: {
    projectId: string;
    workspaceId: string;
    worktreeCwd?: string;
  }): Promise<{
    workspaceId: string;
    path: string;
    branchRef: string;
    revision: number;
    /** A session-owned workspace was prepared against this stable identity. */
    sessionId?: string;
  }>;
  /** The shared reservation gate holds this activity until the process settles. */
  startActivity?(value: HostSession, kind: "provider" | "shell"): Promise<() => Promise<void>>;
  /** Resolve contextual policy; missing preparation must never imply Current. */
  prepareContextualWorkspace?(request: {
    source: HostSession;
    sessionId: string;
    idempotencyKey: string;
  }): Promise<{ workspaceId: string } | { workspaceMode: "current"; path: string }>;
  /** Marks workspaces prepared for a refused conversation unused. Never call it owning the writer. */
  releasePrepared?(sessionId: string): Promise<void>;
}

/** The folder a create asked for, or why it was refused, for the project folder it was checked in. */
type CreationCheckout = { projectCwd: string } & ({ cwd: string } | { error: unknown });
/** What a create prepares before it takes the writer. */
export type EarlyCreation =
  | { value: { workspaceId: string } | undefined; checkout?: CreationCheckout }
  | { error: unknown };
type ContextualWorkspace = Awaited<
  ReturnType<NonNullable<ManagedTurnHistoryAdapter["prepareContextualWorkspace"]>>
>;
/** What a contextual command prepares before it takes the writer, and the folder it checked. */
type EarlyContextual =
  | {
      workspace: ContextualWorkspace | undefined;
      checkout?: { worktreeCwd: string; value: CreationCheckout | undefined };
    }
  | { error: unknown };

type ManagedTurnBoundary = {
  workspaceId: string;
  sessionId: string;
  userBlockId: string;
  runId: string;
};

/** How long a provider that gave its first event may stay unready before waiting steers queue. */
const STEER_READY_LIMIT_MS = 15_000;

/**
 * Builds the prepared message again with earlier context that leaves room for `details`, which
 * are read after the message is accepted. `notice` says that the context no longer fits.
 */
type FitHandoff = (details: string) => { prompt: string; notice?: string };

const handoffBlock = (text?: string) => (text ? previousContextBlock(text) : "");

type ActiveHostTurn = {
  runId: string;
  priorBlockIds: Set<string>;
  ready: Promise<void>;
  accepted?: boolean;
  steers: Promise<void>;
  /** The one promotion pass of waiting steers in flight, and a request to run it again. */
  steerLoop?: Promise<void>;
  steerAgain?: boolean;
  steerTimer?: ReturnType<typeof setTimeout>;
  controls: Promise<void>;
  done: Promise<void>;
  cancelled: boolean;
  childStopRequested?: boolean;
  ending: boolean;
  persistenceFailed: boolean;
  authorityGeneration?: number;
  approvalCwd?: string;
  grantableApprovals?: Set<string>;
  filePreparation?: Promise<void>;
  resumeAtReset?: boolean;
  managedTurns: ManagedTurnBoundary[];
  filesTurn: boolean;
  managed: boolean;
  provider: HostProvider;
  providerEntered: boolean;
  /** The agent may have got the owner's text or other work. Its process can run before this. */
  promptReleased?: boolean;
  activity?: ProviderActivityRetirement;
  /** Provider admission was refused before anything was acquired or entered. */
  admissionRefused?: boolean;
  cleanup?: Promise<void>;
  failureStage: "provider" | "retirement" | "delivery" | "persistence" | "callback";
  failure?: unknown;
  hostRun?: HostRunHandle;
  operationContext?: HarnessOperationContext;
};

function retainWarmActivity(activity: ProviderActivityRetirement | undefined): void {
  if (!activity) return;
  void activity.retainWarm().catch((reason) => {
    activity.recordFailure(reason);
    console.error("Original warm provider activity release failed:", reason);
  });
}

/** An accepted turn whose provider dispatch has not installed its active run yet. */
type DispatchingRun = {
  runId: string | undefined;
  settled: Promise<void>;
  /** A Stop for this run arrived before it started: the dispatch must not start it. */
  stopped?: boolean;
};

/** Only original writer authority survives a successfully settled warm turn. */
type RetainedWriterTurn = Pick<
  ActiveHostTurn,
  "provider" | "activity" | "operationContext" | "authorityGeneration" | "cleanup"
> & { reportedRetirementReason?: WriterRetirementReason; recoveryScheduled?: boolean };

type WriterRetirementReason =
  | CodexWriterRetirementRefusal["reason"]
  | "owner_receipt_missing"
  | "cleanup_failed"
  | "waiting_for_original";

const writerRetirementLog = createLogger("host.writer-retirement");
const agentStartLog = createLogger("host.agent-start");

function writerRetirementRefusal(
  original: RetainedWriterTurn,
  reason: WriterRetirementReason,
  deleting: boolean,
  cause?: unknown,
): HostDomainRefusalError {
  const pending = reason === "waiting_for_original";
  const code = pending ? "HOST_WRITER_RETIREMENT_PENDING" : "HOST_WRITER_RETIREMENT_FAILED";
  if (original.reportedRetirementReason !== reason) {
    original.reportedRetirementReason = reason;
    const fields = { code, reason, operation: deleting ? "delete" : "transfer" };
    if (pending) writerRetirementLog.info("Waiting for original provider retirement", fields);
    else writerRetirementLog.warn("Original provider retirement could not be confirmed", fields);
  }
  const text = pending
    ? deleting
      ? "The original Host writer is still stopping; the session was not deleted."
      : "The previous Host provider writer is still stopping. Your message was not sent."
    : deleting
      ? "The original Host writer could not be retired; the session was not deleted."
      : "The previous Host writer could not be retired. Your message was not sent.";
  return new HostDomainRefusalError(code, "conflict", pending, `${code}: ${text}`, { cause });
}

function writerRetirementFailureReason(error: unknown): WriterRetirementReason {
  const outcomes = error instanceof AggregateError ? error.errors : [error];
  return (
    outcomes.find(
      (entry): entry is CodexWriterRetirementRefusal =>
        entry instanceof CodexWriterRetirementRefusal,
    )?.reason ?? "cleanup_failed"
  );
}

export type EngineCommandAdmission = {
  check: (stage: {
    phase: "command" | "provider";
    sessionId: string;
    runId?: string;
  }) => Promise<void>;
  onAccepted?: (receipt: CommandReceipt) => Promise<void>;
};
export class HostEngine {
  private readonly commandAdmissions = new AsyncLocalStorage<EngineCommandAdmission | undefined>();
  /** Internal captured execution authority; this is never part of a client command. */
  withCommandAdmission<T>(admission: EngineCommandAdmission, work: () => Promise<T>): Promise<T> {
    return this.commandAdmissions.run(
      composeCommandAdmission(this.commandAdmissions.getStore(), admission),
      work,
    );
  }
  private readonly messageAuthors = new AsyncLocalStorage<SessionMessageAuthor>();
  withMessageAuthor<T>(author: SessionMessageAuthor, work: () => Promise<T>): Promise<T> {
    return this.messageAuthors.run(structuredClone(author), work);
  }
  /** Host-composed owner preferences; this never changes execution authority. */
  ownerInstructions?: () => Promise<string>;
  /** Host-owned scheduling fence. Never supplied by a provider or client command. */
  beforeProviderTurn?: (input: {
    sessionId: string;
    runId?: string;
    author?: SessionMessageAuthor;
  }) => Promise<void>;
  private async checkProviderSchedule(sessionId: string, runId?: string) {
    const author = this.messageAuthors.getStore();
    try {
      await this.beforeProviderTurn?.({
        sessionId,
        runId,
        ...(author ? { author: structuredClone(author) } : {}),
      });
    } catch (error) {
      if (error instanceof AssistantTurnPolicyDeferredError && runId && author?.kind === "task")
        await recordDeferredAssistantTurn(
          this.store,
          sessionId,
          runId,
          author.id,
          () => !this.running.get(sessionId)?.promptReleased,
        ).catch(() => undefined);
      throw error;
    }
  }
  private readonly operations = new EngineOperations(() => this.store.db.ownsScope);
  /** Provider events not yet applied; one queued drain applies them as a batch. */
  private readonly pendingEvents = new PendingEvents();
  private readonly sessionApprovalGrants = new SessionApprovalGrants();
  private switchingProjects = new Set<string>();
  private readonly deferredManagedBindings = new Map<
    string,
    {
      projectId: string;
      revision: number;
      workspaceId: string;
      providerSessionId: string | null;
      harness: string | null;
      cwd: string | null;
      environmentId: string;
    }
  >();
  private running = new Map<string, ActiveHostTurn>();
  /**
   * Where accepted steers wait: every steer is a queue row the engine promotes into its run.
   * Set by the Host's queue wiring.
   */
  steerQueue?: SteerQueue & RewindQueue;
  /** Acts on what the owner's messages refer to (`@note/…`, `@file`, `@crew`). Set by the Host's wiring. */
  messageReferences?: MessageReferences;
  /** Creates the task of an owner's `/task`. Set by the Host's wiring once tasks have started. */
  composeWork?: ComposeWork;
  /** The run each session has steers waiting for. In memory: no run survives a restart. */
  private readonly parkedRuns = new Map<string, string>();
  /**
   * Budget checks of steers that wait, run again when the Host writes them. An entry lives only
   * while its row waits for its run: it goes when the row is settled and when the run ends.
   */
  private readonly steerAdmissions = new Map<
    string,
    { runId: string; admission: EngineCommandAdmission }
  >();
  /** How long a provider may stay unready, after its first event, before waiting steers give up. */
  steerReadyLimitMs = STEER_READY_LIMIT_MS;
  private readonly questionReplyAuthors = new Map<
    string,
    { runId: string; token: string; reply: unknown; author: SessionMessageAuthor }
  >();
  /** Accepted turns whose provider dispatch has not yet installed their active run. */
  private dispatching = new Map<string, DispatchingRun>();
  private readonly providerActivities = new ProviderActivityRetirements();
  private readonly deletingSessions = new Set<string>();
  /**
   * Whether messages may start Orchestrator. The Host announces its capability exactly while
   * this is on. Set it before the Host accepts requests, and only once every client part is in.
   */
  orchestratorOn = false;
  /** The same for Operator, with its own capability. Each mode needs its own review. */
  operatorOn = false;
  private readonly activityProviders = new Map<
    ProviderActivityRetirement,
    { id: string; provider: HostProvider }
  >();
  /** Running sessions, including streamed events not yet written to disk. */
  private live = new Map<string, LiveBatch & { timer?: ReturnType<typeof setTimeout> }>();
  /** Tool callIds currently claimed by an active `mcp.execute` / `mcp.workflow` progress emitter. */
  private activeProgressClaims = new Map<string, Set<string>>();
  private retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private recoveryWork = new Map<string, Promise<void>>();
  /** File-history captures of turns that already settled; shutdown waits for them. */
  private fileHistoryCaptures = new Set<Promise<unknown>>();
  /** Pending first-turn title routing lookups; shutdown waits before closing SQL. */
  private titleRoutingWork = new Set<Promise<void>>();
  /** Warm lightweight providers still belong to this engine and drain at shutdown. */
  private retainedProviders = new Map<string, Set<HostProvider>>();
  /** Original turn receipts retained for an explicit Host-to-desktop transfer. */
  private retainedWriterTurns = new Map<string, RetainedWriterTurn>();

  hasRetainedProviderWriter(id: string): boolean {
    return this.retainedWriterTurns.has(id);
  }

  /** Idle is not physical retirement. Keep the session operation locked until
   * the original provider has acknowledged cleanup and the caller grants its lease. */
  async withRetiredProviderWriter<T>(
    id: string,
    grant: () => Promise<T>,
    admitted?: () => Promise<void>,
    options?: { rebind?: boolean },
  ): Promise<T> {
    await this.ready;
    return this.operations.run(id, async () => {
      await admitted?.();
      if (this.closing || this.hasActiveRun(id))
        throw refuseHost(new LeaseHeldError("host"), "LEASE_HELD", "conflict", true);
      const original = this.retainedWriterTurns.get(id);
      if (original) {
        const deleting = options?.rebind === false;
        if (!original.cleanup) {
          // Providers without an exact hook retire through the same owner-bound stop a
          // failed or cancelled turn uses; the persisted resume identity is rebound below.
          const retire = original.provider.retireOriginal ?? original.provider.stop;
          const context = original.operationContext;
          if (!context || !original.activity)
            throw writerRetirementRefusal(original, "owner_receipt_missing", deleting);
          original.cleanup = this.store.db.outsideScope(() =>
            original.activity!.retire(
              async () => {
                await this.store.assertAuthority(id, original.authorityGeneration);
                await retire.call(original.provider, id, context);
              },
              { waitForOriginal: true },
            ),
          );
          void original.cleanup.catch(() => {});
        }
        const released = original.cleanup.then(() => original.activity?.release());
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            released,
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () => reject(writerRetirementRefusal(original, "waiting_for_original", deleting)),
                20_000,
              );
            }),
          ]);
        } catch (error) {
          if (
            error instanceof HostDomainRefusalError &&
            error.code === "HOST_WRITER_RETIREMENT_PENDING"
          ) {
            if (!deleting) this.recoverRetiredWriter(id, original, released);
            throw error;
          }
          throw writerRetirementRefusal(
            original,
            writerRetirementFailureReason(error),
            deleting,
            error,
          );
        } finally {
          clearTimeout(timer);
        }
        if (!(await this.finishRetiredWriter(id, original, deleting)))
          throw new LeaseHeldError("host");
      }
      if (this.closing) throw new LeaseHeldError("host");
      await admitted?.();
      return grant();
    });
  }

  private recoverRetiredWriter(
    id: string,
    original: RetainedWriterTurn,
    released: Promise<void | undefined>,
  ): void {
    if (original.recoveryScheduled) return;
    original.recoveryScheduled = true;
    this.store.db.outsideScope(() => {
      void released
        .then(async () => {
          const recovered = await this.operations.enqueue(id, () =>
            this.finishRetiredWriter(id, original, false),
          );
          if (recovered && !this.closing) this.onUnblocked?.();
        })
        .catch((error: unknown) => {
          if (this.retainedWriterTurns.get(id) === original)
            writerRetirementRefusal(original, writerRetirementFailureReason(error), false, error);
        });
    });
  }

  private async finishRetiredWriter(
    id: string,
    original: RetainedWriterTurn,
    deleting: boolean,
  ): Promise<boolean> {
    const ownsRetirement = () => !this.closing && this.retainedWriterTurns.get(id) === original;
    return await this.store.db.scope(async () => {
      if (!ownsRetirement()) return false;
      if (!deleting) {
        await this.store.assertAuthority(id, original.authorityGeneration);
        const { session } = await this.store.session(id);
        if (!ownsRetirement()) return false;
        // Keep the persisted resume identity only for this original provider.
        if (
          session.providerSessionId &&
          this.providers[session.harness as RemoteProvider] === original.provider
        )
          original.provider.bind(
            id,
            session.providerSessionId,
            session.cwd,
            session.providerAccountId,
          );
      }
      this.retainedWriterTurns.delete(id);
      this.forgetRetiredProvider(id, original.provider);
      return true;
    });
  }
  /** Deletion may not discard another retained provider cohort or rebind a retired writer. */
  async withRetiredProviderWriterForDeletion<T>(
    id: string,
    remove: () => Promise<T>,
    admitted: () => Promise<void>,
  ): Promise<T> {
    let held = false;
    try {
      return await this.withRetiredProviderWriter(
        id,
        async () => {
          const result = await remove();
          this.sessionApprovalGrants.end(id);
          // Admission is checked twice and may still refuse. Only a deleted parent loses children.
          this.store.db.outsideScope(() =>
            this.onParentStopped?.(id).catch((error) =>
              console.warn("Subagent stop failed:", error),
            ),
          );
          return result;
        },
        async () => {
          if (!held) {
            this.deletingSessions.add(id);
            held = true;
          }
          await admitted();
          const writer = this.retainedWriterTurns.get(id);
          const otherActivity = [...this.activityProviders].some(
            ([activity, owner]) => owner.id === id && activity !== writer?.activity,
          );
          const otherProvider = [...(this.retainedProviders.get(id) ?? [])].some(
            (provider) => provider !== writer?.provider,
          );
          if (otherActivity || otherProvider)
            throw new Error(
              "HOST_WRITER_RETIREMENT_FAILED: Other original provider work remains; the session was not deleted.",
            );
        },
        { rebind: false },
      );
    } finally {
      if (held) this.deletingSessions.delete(id);
    }
  }
  /** Stops every child of a parent turn that was cancelled or whose session is deleted. */
  onParentStopped?: (sessionId: string) => Promise<void>;
  runtimeToolCapabilities?: (
    session: Session,
    role: "owner" | "child",
  ) => Promise<RuntimeToolCapabilities>;
  /** The desktop part of the capabilities alone. The rest reads the model catalog, which starts CLIs. */
  desktopToolEnabled?: (session: Session) => Promise<boolean>;
  /**
   * Names of enabled skills the agent's own list lacks. A child keeps its short guidance, and a
   * size estimate goes without the names because reading them scans every skill folder.
   */
  skillNames?: (session: Session) => Promise<string>;
  /**
   * `counted` is for a size estimate inside a transaction: it assumes every selected tool is
   * available, because asking reads the model catalog, which starts CLIs for up to 30 seconds.
   */
  private async turnHint(
    session: Session,
    counted = false,
  ): Promise<{ hint: string; ownerInstructions: string; launchMemory?: string }> {
    // A delegated child never gets the owner's persona and style: it does not talk to the owner.
    const child = !!session.modelSettings?.[DELEGATION_PARENT_KEY];
    const delegation = decodeDelegationParent(session.modelSettings?.[DELEGATION_PARENT_KEY]);
    const chatOnly = session.modelSettings?.[DELEGATION_CHAT_ONLY_KEY] === "on";
    const bykitRole =
      nativeReadOnly(session.modelSettings) || bycodaMcpOnly(session.modelSettings)
        ? null
        : !child
          ? "owner"
          : !chatOnly && delegation?.kind !== "advisor"
            ? "child"
            : null;
    const [runtime, kit, owner, skillNames] = await Promise.all([
      harnessRuntimeHints(
        session.id,
        session.modelSettings,
        session,
        true,
        counted
          ? undefined
          : (role) => this.runtimeToolCapabilities?.(session, role) ?? Promise.resolve({}),
      ),
      bykitRole
        ? bykitHint(this.store, undefined, undefined, undefined, {
            role: bykitRole,
            harness: session.harness,
            providerAccountId: session.providerAccountId,
            cwd: session.worktreeCwd || session.cwd,
          })
        : Promise.resolve(""),
      child ? Promise.resolve("") : Promise.resolve(this.ownerInstructions?.() ?? ""),
      child || counted
        ? ""
        : this.skillNames?.(session).catch((error: unknown) => {
            console.warn("[host] could not list the enabled skills:", error);
            return "";
          }),
    ]);
    const ownerInstructions = owner?.trim() ?? "";
    const shell = kit || (bykitRole ? await nativeSearchHint(session.harness) : "");
    // Claude keeps to this text more reliably as a `CLAUDE.md`, where `bykit setup` puts it for
    // Claude Code, than in its system prompt.
    const launchMemory = session.harness === "claude" ? shell : undefined;
    const baseHint = [runtime, skillNames, launchMemory === undefined ? shell : ""]
      .filter(Boolean)
      .join("\n");
    // Codex attaches runtime/workspace blocks in turn/start.additionalContext;
    // all other harnesses receive them with trusted session guidance.
    // Owner preferences always stay out of system/developer prompts across all harnesses.
    const hint =
      session.harness === "codex"
        ? baseHint
        : appendRuntimeAndWorkspace(baseHint, {
            harness: session.harness,
            cwd: session.worktreeCwd ?? session.cwd,
            model: session.model,
            effort:
              session.modelSettings?.reasoningEffort ??
              session.modelSettings?.effort ??
              session.modelSettings?.variant,
            additionalDirs: additionalDirsFor(session.id),
          });
    return { hint, ownerInstructions, ...(launchMemory === undefined ? {} : { launchMemory }) };
  }
  private closing = false;
  private closePromise?: Promise<void>;
  /** A turn ended and the session is idle again, and how it ended (the host drains its queue). */
  onSettled?: (
    sessionId: string,
    outcome: { cancelled?: boolean; error?: string; interrupted?: boolean; reason?: string },
  ) => void | Promise<void>;
  /** A session was archived, by any path (`sessionArchived`); the Host ends its PR watches. */
  onArchived?: (sessionId: string) => void | Promise<void>;
  /** Conversations whose turn was found running at startup and settled as interrupted. */
  readonly recoveredInterrupted: string[] = [];
  /** A rewind, clear or branch switch ended: conversations waiting on it may go on. */
  onUnblocked?: () => void;
  /** Where a conversation continues when its saved model was turned off or its account removed. */
  currentTarget?: (
    value: Pick<HostSession, "projectId" | "session">,
  ) => Promise<CurrentChatTarget | undefined>;
  /** A failed lookup keeps the saved target; the provider then reports what is wrong with it. */
  private async readCurrentTarget(value: Pick<HostSession, "projectId" | "session">) {
    return await this.currentTarget?.(value).catch((error: unknown) => {
      console.warn("Current model lookup failed:", error);
      return undefined;
    });
  }
  /**
   * Moves an idle conversation to its current model and account before a turn starts, and says
   * so in the transcript. The Host decides this, so a client's grant to send is enough.
   */
  private async followCurrentTarget(sessionId: string, commandId: string): Promise<void> {
    // A nested send belongs to a creation, which already asked.
    if (!this.currentTarget || this.store.transactionActive) return;
    const seen = await this.store.session(sessionId).catch(() => undefined);
    if (!seen || seen.status === "running" || seen.archived) return;
    const target = await this.readCurrentTarget(seen);
    if (!target) return;
    await this.commandAdmissions.run(undefined, () =>
      this.store.transaction(async () => {
        const { session, status } = await this.store.session(sessionId);
        if (
          status === "running" ||
          session.model !== seen.session.model ||
          session.providerAccountId !== seen.session.providerAccountId
        )
          return;
        await this.command({
          type: "configure",
          commandId: `${commandId}:current-target`,
          sessionId,
          harness: session.harness,
          model: target.model,
          modelSettings: target.modelSettings,
          runtimeMode: session.runtimeMode,
          ...(target.providerAccountId ? { providerAccountId: target.providerAccountId } : {}),
        });
        const moved = await this.store.session(sessionId);
        await this.store.save(
          {
            ...moved,
            revision: moved.revision + 1,
            updatedAt: Date.now(),
            session: {
              ...moved.session,
              blocks: [
                ...moved.session.blocks,
                {
                  id: randomUUID(),
                  role: "system",
                  notice: "info",
                  text: target.note,
                  streaming: false,
                },
              ],
            },
          },
          { type: "session.currentTarget" },
        );
      }, "critical"),
    );
  }
  /** Why a turn cannot start in this conversation right now, apart from one running in it. */
  async busyReason(sessionId: string): Promise<string | undefined> {
    await this.ready;
    if (this.closing) return "Host is stopping";
    if (this.retainedWriterTurns.get(sessionId)?.cleanup)
      return "The previous Host writer retirement is pending or failed. Complete the ownership transfer before continuing.";
    if (this.rewinding.has(sessionId)) return "A conversation change is in progress";
    try {
      const value = await this.store.session(sessionId);
      assertSessionFolder(value.session);
      await this.managedWorkspace(value);
      if (this.switchingProjects.has(value.projectId)) return "A branch switch is in progress";
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    return undefined;
  }
  private rewinding = new Set<string>();
  readonly checkpoints: HostCheckpoints;

  constructor(
    readonly store: HostStore,
    private readonly providers: Partial<Record<RemoteProvider, HostProvider>>,
    private readonly shell: (cwd: string, command: string) => Promise<ShellResult> = runHostShell,
    private managedTurns?: ManagedTurnHistoryAdapter,
    private readonly runWriters = new HostRunWriters(),
  ) {
    installHostAdditionalDirsResolver(
      join(dirname(store.attachmentDir), "session-additional-dirs.json"),
    );
    // Adapters read agent defaults (Claude hooks) from the in-process snapshot this fills.
    void readHostAgentDefaults(store).catch(() => undefined);
    const checkpointRoot = join(dirname(store.attachmentDir), "checkpoints");
    this.checkpoints = new HostCheckpoints(
      checkpointRoot,
      process.env.VITEST ? undefined : join(homedir(), ".bycoda-host", "checkpoint-active"),
      async (sessionId, generation) => {
        await store.assertAuthority(sessionId, generation);
      },
      // A workspace can contain the Host's own storage; turn history never captures it
      // (the checkpoint root itself is always excluded).
      store.ownedPaths,
    );
    this.ready = this.initialize();
  }

  readonly ready: Promise<void>;

  /** Server composition attaches the one shared service graph before accepting writes. */
  setManagedTurnHistoryAdapter(adapter: ManagedTurnHistoryAdapter): void {
    if (this.running.size || this.managedTurns)
      throw new Error("Managed execution services are already attached or running");
    this.managedTurns = adapter;
  }

  /** Run only after durable workspace recovery, before starting schedulers/transports. */
  async recoverManagedStartup(): Promise<void> {
    await this.ready;
    await this.initialize(true);
  }

  private async exactGitRewindEnabled(): Promise<boolean> {
    return (await this.managedTurns?.exactGitRewindEnabled?.()) === true;
  }

  private async executionActivity(value: HostSession, kind: "provider" | "shell") {
    await assertShellOwnershipAvailable(this.store, value.session.worktreeCwd ?? value.session.cwd);
    if (isTaskWorktreeRemoving(value.session.worktreeCwd ?? value.session.cwd))
      throw new Error("The task checkout is being removed; wait before starting work");
    const workspace = await this.managedWorkspace(value);
    const exactGitRewind = await this.exactGitRewindEnabled();
    const executionCwd = workspace?.path ?? value.session.worktreeCwd ?? value.session.cwd;
    await assertShellOwnershipAvailable(this.store, executionCwd);
    if (isTaskWorktreeRemoving(executionCwd))
      throw new Error("The task checkout is being removed; wait before starting work");
    if (!exactGitRewind) return undefined;
    return this.managedTurns?.startActivity?.(value, kind);
  }
  private reserveProviderActivity(id: string, provider: HostProvider): ProviderActivityRetirement {
    if (this.deletingSessions.has(id)) throw new Error("Session deletion is in progress");
    const original = this.providerActivities.reserve(id, () =>
      this.activityProviders.delete(original),
    );
    this.activityProviders.set(original, { id, provider });
    return original;
  }

  private retainProvider(id: string, provider: HostProvider): void {
    const retained = this.retainedProviders.get(id) ?? new Set<HostProvider>();
    retained.add(provider);
    this.retainedProviders.set(id, retained);
  }

  private forgetRetiredProvider(id: string, provider: HostProvider): void {
    const retained = this.retainedProviders.get(id);
    if (!retained) return;
    retained.delete(provider);
    if (retained.size === 0) this.retainedProviders.delete(id);
  }

  private stopTurnChildren(id: string, turn: ActiveHostTurn): void {
    if (turn.childStopRequested) return;
    turn.childStopRequested = true;
    this.store.db.outsideScope(() =>
      this.onParentStopped?.(id).catch((error) => console.warn("Subagent stop failed:", error)),
    );
  }

  private stopOriginalTurn(id: string, original: ActiveHostTurn): Promise<void> {
    if (original.cleanup) return original.cleanup;
    if (!original.activity) return Promise.resolve(); // No provider admission occurred for this turn.
    const stop = original.provider.stop;
    original.cleanup = this.store.db.outsideScope(() =>
      original.activity!.retire(async () => {
        if (!original.providerEntered) return;
        await this.store.assertAuthority(id, original.authorityGeneration);
        return original.operationContext
          ? stop.call(original.provider, id, original.operationContext)
          : stop.call(original.provider, id);
      }),
    );
    void original.cleanup.catch(() => {});
    return original.cleanup;
  }

  private async retainTurnFailure(
    id: string,
    original: ActiveHostTurn,
    error: unknown,
  ): Promise<unknown> {
    original.failure = error;
    original.activity?.recordFailure(error);
    const retirements: Promise<void>[] = [];
    if (original.hostRun) retirements.push(this.runWriters.finish(original.hostRun));
    // An old callback may report its failure; it cannot newly stop replacement B.
    if (
      !(
        (this.running.get(id) !== original || original.failureStage === "callback") &&
        !original.cleanup
      )
    )
      retirements.push(this.stopOriginalTurn(id, original));
    const outcomes = await Promise.allSettled(retirements);
    const failures = outcomes.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (failures.length) {
      original.failure = new AggregateError(
        [...new Set([error, ...failures])],
        "Session work and original provider retirement failed",
      );
      original.activity?.recordFailure(original.failure);
    }
    return original.failure;
  }

  private async managedWorkspace(value: HostSession) {
    const session = value.session as Session & {
      workspaceId?: string;
      managedWorkspaceId?: string;
    };
    const managedId = session.managedWorkspaceId ?? session.workspaceId;
    const workspace = await this.managedTurns?.workspaceForSession(value);
    if (managedId && workspace?.workspaceId !== managedId)
      throw new Error(
        "Managed workspace execution requires its authoritative turn-history adapter",
      );
    if (workspace && (await this.exactGitRewindEnabled()))
      await this.managedTurns!.assertWritable(workspace.workspaceId);
    const deferred = this.deferredManagedBindings.get(value.session.id);
    if (deferred) {
      const current = await this.store.session(value.session.id);
      const identity = await this.store.sessionStartupIdentity(value.session.id);
      if (
        !identity ||
        this.store.environmentId !== deferred.environmentId ||
        identity.revision !== deferred.revision ||
        identity.projectId !== deferred.projectId ||
        identity.workspaceId !== deferred.workspaceId ||
        identity.providerSessionId !== deferred.providerSessionId ||
        identity.harness !== deferred.harness ||
        identity.cwd !== deferred.cwd ||
        current.revision !== deferred.revision ||
        current.projectId !== deferred.projectId ||
        current.session.workspaceId !== deferred.workspaceId ||
        current.revision !== value.revision ||
        current.projectId !== value.projectId ||
        current.authorityGeneration !== value.authorityGeneration ||
        current.session.workspaceId !== value.session.workspaceId ||
        current.session.worktreeCwd !== value.session.worktreeCwd ||
        current.session.providerSessionId !== value.session.providerSessionId ||
        current.session.harness !== value.session.harness ||
        current.session.providerAccountId !== value.session.providerAccountId
      ) {
        // Retire the stale attempt. A later explicit attempt may validate a
        // coherent replacement, but this operation never binds that replacement.
        if (
          identity?.workspaceId &&
          this.store.environmentId === deferred.environmentId &&
          identity.projectId === current.projectId &&
          identity.revision === current.revision &&
          identity.workspaceId === current.session.workspaceId &&
          identity.providerSessionId === (current.session.providerSessionId || null) &&
          identity.harness === current.session.harness &&
          identity.cwd === current.session.cwd
        )
          this.deferredManagedBindings.set(value.session.id, {
            ...identity,
            workspaceId: identity.workspaceId,
            environmentId: deferred.environmentId,
          });
        throw new Error("Session identity changed before deferred provider binding");
      }
      await this.store.assertAuthority(value.session.id, value.authorityGeneration);
      if (value.session.providerSessionId)
        this.provider(value.session.harness).bind(
          value.session.id,
          value.session.providerSessionId,
          workspace?.path ?? value.session.cwd,
          value.session.providerAccountId,
        );
      this.deferredManagedBindings.delete(value.session.id);
    }
    return workspace;
  }

  private async beginManagedTurn(value: HostSession, userBlockId: string) {
    if (!(await this.exactGitRewindEnabled())) return undefined;
    const workspace = await this.managedWorkspace(value);
    if (!workspace) return undefined;
    const boundary = {
      workspaceId: workspace.workspaceId,
      sessionId: value.session.id,
      userBlockId,
      runId: value.runId!,
    };
    const record = await this.managedTurns!.history.begin({
      ...boundary,
      conversationRevision: value.revision,
    });
    if (record.before.status !== "complete")
      throw new Error(
        `Turn Git capture blocked: ${record.before.reason}. Retry after resolving it.`,
      );
    return boundary;
  }

  /** Local HostStore side of the same protocol used by the native receipt bridge.
   * Rescue files stay outside materialized workspaces; receipts do not expire with RPC receipts.
   */
  conversationRewindAdapter(
    rescueRoot = join(dirname(this.store.attachmentDir), "rewind-transcripts"),
  ): ConversationRewindAdapter {
    let schema: Promise<void> | undefined;
    const initialize = () =>
      (schema ??= this.store.db
        .scope(() =>
          this.store.db.exec(`
      CREATE TABLE IF NOT EXISTS managed_rewind_receipts (
        operation_id TEXT PRIMARY KEY, session_id TEXT NOT NULL,
        signature TEXT NOT NULL, revision INTEGER NOT NULL
      )`),
        )
        .catch((error) => {
          schema = undefined;
          throw error;
        }));
    const path = (operationId: string) => join(rescueRoot, `${refComponent(operationId)}.json`);
    const receipt = async (operationId: string) => {
      await initialize();
      const row = await this.store.db.scope(() =>
        this.store.db
          .prepare("SELECT revision FROM managed_rewind_receipts WHERE operation_id=?")
          .get(operationId),
      );
      return row ? { revision: Number(row.revision) } : null;
    };
    return {
      read: async (sessionId, authorityGeneration) => {
        await this.ready;
        await this.store.assertAuthority(sessionId, authorityGeneration);
        await this.flush(sessionId);
        await this.store.assertAuthority(sessionId, authorityGeneration);
        const value = await this.store.session(sessionId);
        return {
          revision: value.revision,
          userBlockIds: value.session.blocks
            .filter((block) => block.role === "user" && !block.draft && !block.internal)
            .map((block) => block.id),
        };
      },
      settle: async (sessionId, authorityGeneration) => {
        await this.ready;
        await this.store.assertAuthority(sessionId, authorityGeneration);
        // The gate refuses new commands, and this also waits for the ones already accepted.
        await this.flush(sessionId);
        await this.store.assertAuthority(sessionId, authorityGeneration);
        const latest = await this.store.session(sessionId);
        // Stopping a turn changes the revision that the preview needs. The rewind would then be
        // refused, after the turn and its waiting results were lost.
        if (latest.status === "running" || this.hasActiveRun(sessionId))
          throw new Error("Stop the current turn before rewinding the conversation");
        if (
          latest.session.blocks.some(
            (block) => block.shell?.running || block.shell?.terminationFailed,
          ) ||
          (latest.session.backgroundTasks?.length ?? 0) > 0 ||
          (latest.session.backgroundAgents ?? 0) > 0 ||
          (latest.session.queuedMessages?.length ?? 0) > 0
        )
          throw new Error("Settle background writers, shells and queued messages before rewinding");
        const assertNothingQueued = async () => {
          if (this.steerQueue && !(await onlyReportsWait(this.steerQueue, sessionId)))
            throw new Error(QUEUED_REWIND_REFUSAL);
        };
        await assertNothingQueued();
        await this.store.assertAuthority(sessionId, authorityGeneration);
        await this.provider(latest.session.harness).stop(sessionId);
        await this.store.assertAuthority(sessionId, authorityGeneration);
        // A message can be queued while the provider stops. Git is still unchanged.
        await assertNothingQueued();
      },
      withSessionGate: async (sessionId, work, authorityGeneration) => {
        await this.ready;
        await this.store.assertAuthority(sessionId, authorityGeneration);
        if (this.rewinding.has(sessionId))
          throw new Error("Another conversation change is in progress");
        this.rewinding.add(sessionId);
        try {
          await this.flush(sessionId);
          await this.store.assertAuthority(sessionId, authorityGeneration);
          return await work();
        } finally {
          this.rewinding.delete(sessionId);
          this.onUnblocked?.();
        }
      },
      rescue: async (operationId, sessionId, expectedRevision, authorityGeneration) => {
        await this.ready;
        await this.store.assertAuthority(sessionId, authorityGeneration);
        await this.flush(sessionId);
        await this.store.assertAuthority(sessionId, authorityGeneration);
        const value = await this.store.session(sessionId);
        if (value.revision !== expectedRevision)
          throw new Error("The conversation changed before transcript rescue");
        const existing = await readFile(path(operationId), "utf8").catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return undefined;
            throw error;
          },
        );
        if (existing) {
          const saved = JSON.parse(existing) as { operationId: string; value: HostSession };
          if (saved.operationId !== operationId || saved.value.session.id !== sessionId)
            throw new Error("Transcript rescue ownership mismatch");
          if (saved.value.revision !== expectedRevision)
            throw new Error("Transcript rescue revision does not match the operation");
          if (saved.value.authorityGeneration !== authorityGeneration)
            throw new Error("Transcript rescue authority does not match the operation");
          return operationId;
        }
        await this.store.assertAuthority(sessionId, authorityGeneration);
        await durableWrite(path(operationId), JSON.stringify({ operationId, value }));
        return operationId;
      },
      restore: async (input) => {
        const request = Object.freeze({ ...input });
        await this.ready;
        await initialize();
        const signature = createHash("sha256").update(JSON.stringify(request)).digest("hex");
        const recorded = await this.store.db.scope(() =>
          this.store.db
            .prepare(
              "SELECT session_id, signature, revision FROM managed_rewind_receipts WHERE operation_id=?",
            )
            .get(request.operationId),
        );
        if (recorded) {
          if (recorded.session_id !== request.sessionId || recorded.signature !== signature)
            throw new Error("Rewind operation ID was already used with a different payload");
          return { revision: Number(recorded.revision) };
        }
        await this.store.assertAuthority(request.sessionId, request.authorityGeneration);
        const rescued =
          request.direction === "undo"
            ? (JSON.parse(await readFile(path(request.transcriptRescueId ?? ""), "utf8")) as {
                operationId: string;
                value: HostSession;
              })
            : undefined;
        if (
          rescued &&
          (rescued.operationId !== request.transcriptRescueId ||
            rescued.value.session.id !== request.sessionId)
        )
          throw new Error("Transcript rescue ownership mismatch");
        let committedValue: HostSession | undefined;
        const result = await this.store.transaction(async () => {
          const existing = await this.store.db
            .prepare(
              "SELECT session_id, signature, revision FROM managed_rewind_receipts WHERE operation_id=?",
            )
            .get(request.operationId);
          if (existing) {
            if (existing.session_id !== request.sessionId || existing.signature !== signature)
              throw new Error("Rewind operation ID was already used with a different payload");
            return { revision: Number(existing.revision) };
          }
          await this.store.assertAuthority(request.sessionId, request.authorityGeneration);
          const latest = await this.store.session(request.sessionId);
          if (
            latest.revision !== request.expectedRevision ||
            latest.status === "running" ||
            this.running.has(request.sessionId)
          )
            throw new Error("The conversation changed; reconcile before rewinding");
          const session = rescued
            ? {
                ...latest.session,
                blocks: withCurrentDrafts(rescued.value.session.blocks, latest.session.blocks),
                rewindHistory: rescued.value.session.rewindHistory,
                providerSessionId: undefined,
                pendingContextReplay:
                  buildConversationReplay(rescued.value.session.blocks) || undefined,
                context: undefined,
                usage: undefined,
                usageLimit: undefined,
                retryMessage: undefined,
                pendingQuestion: undefined,
                submittedQuestions: undefined,
                pendingSwitch: undefined,
                queueStatus: undefined,
                queuedMessages: rescued.value.session.queuedMessages,
                editingQueuedMessageId: undefined,
                backgroundTasks: undefined,
                backgroundAgents: undefined,
                runningModelTarget: undefined,
                busy: false,
              }
            : rewindConversationBeforeMessage(latest.session, request.userBlockId, Date.now(), {
                managedWorkspace: true,
                operationId: request.operationId,
              });
          if (session === latest.session)
            throw new Error("This conversation cannot be rewound at the selected message");
          const saved = await this.save(
            {
              ...latest,
              authorityGeneration: request.authorityGeneration,
              session,
              status: "idle",
              runId: undefined,
            },
            {
              type: "conversation.gitRewound",
              operationId: request.operationId,
              direction: request.direction,
            },
          );
          committedValue = saved;
          // Git is already restored, so this must not refuse: a message queued since `settle` is
          // held as well, until the owner resumes.
          if (this.steerQueue && !(await this.steerQueue.holdReports(request.sessionId)))
            await this.steerQueue.hold(request.sessionId, "stopped");
          await this.store.db
            .prepare(
              "INSERT INTO managed_rewind_receipts (operation_id, session_id, signature, revision) VALUES (?, ?, ?, ?)",
            )
            .run(request.operationId, request.sessionId, signature, saved.revision);
          return { revision: saved.revision };
        });
        if (committedValue) {
          forgetRuntimeHint(request.sessionId);
          const live = this.live.get(request.sessionId);
          if (live && live.value.authorityGeneration === request.authorityGeneration)
            live.value = committedValue;
        }
        return result;
      },
      receipt,
    };
  }

  private async initialize(managedOnly = false): Promise<void> {
    await this.store.ready;
    const store = this.store;
    if (!managedOnly) await reconcileShellOwnership(store);
    const exactGitRewind = await this.exactGitRewindEnabled();
    // Provider dispatch is not transactional with SQLite. Never replay a send
    // automatically after a crash; its external effects may already exist.
    // Only sessions that need rewriting are parsed; the rest are bound from
    // mirror columns and their snapshot loads on first access.
    for (const state of await store.startupStates()) {
      if (!this.managedTurns && state.workspaceId) continue;
      if (managedOnly && !state.workspaceId) continue;
      // An idle or interrupted managed conversation needs no provider until an explicit
      // operation. Its exact workspace and authority are validated when that operation loads it.
      // Authority heads persist across restarts, so they must not force a parse here.
      if (this.managedTurns && state.workspaceId && !state.running && !state.shellRunning) {
        this.deferredManagedBindings.set(state.id, {
          projectId: state.projectId,
          revision: state.revision,
          workspaceId: state.workspaceId,
          providerSessionId: state.providerSessionId,
          harness: state.harness,
          cwd: state.cwd,
          environmentId: store.environmentId,
        });
        continue;
      }
      const snapshot =
        this.managedTurns || state.running || state.shellRunning
          ? await store.session(state.id)
          : undefined;
      // The CLI creates the engine before the shared recovery graph. Never run legacy
      // recovery against a durable managed conversation in that interval.
      if (!this.managedTurns && snapshot?.session.workspaceId) continue;
      const managedValue = this.managedTurns ? snapshot : undefined;
      let managed:
        | Awaited<ReturnType<ManagedTurnHistoryAdapter["workspaceForSession"]>>
        | undefined;
      try {
        managed = managedValue
          ? await this.managedTurns!.workspaceForSession(managedValue)
          : undefined;
      } catch {
        // A retired directory or unresolved ownership remains readable and fenced.
        // Never rewrite its transcript or bind a provider to a legacy fallback cwd.
        // A later explicit operation reports the authoritative resolution failure.
        continue;
      }
      if (managedOnly && !managed) continue;
      if (managed && exactGitRewind) {
        try {
          await this.managedTurns!.assertWritable(managed.workspaceId);
        } catch {
          // Cross-store rewind recovery owns this transcript until reconciled.
          continue;
        }
      }
      if (!state.shellRunning && !state.running) {
        if (state.providerSessionId && state.harness)
          this.provider(state.harness).bind(
            state.id,
            state.providerSessionId,
            managed?.path ?? state.cwd ?? "",
          );
        continue;
      }
      let value = managedValue ?? (await store.session(state.id));
      // Stale shell ownership records from earlier Host instances were reconciled above.
      // Mark running shell blocks interrupted, and clear any prior terminationFailed lock
      // once its physical owner has been proven retired.
      const hasRunningShell = value.session.blocks.some((block) => block.shell?.running);
      const canClearTerminationFailure =
        value.session.blocks.some((block) => block.shell?.terminationFailed) &&
        !(await hasShellPhysicalOwner(store, "session", value.session.id));
      const shellUpdated =
        hasRunningShell || canClearTerminationFailure
          ? {
              ...value,
              session: {
                ...value.session,
                blocks: value.session.blocks.map((block) => {
                  if (block.shell?.running)
                    return interruptShellBlock(
                      block,
                      "Host restarted before this command finished.",
                    );
                  if (canClearTerminationFailure && block.shell?.terminationFailed) {
                    const { terminationFailed: _retired, ...rest } = block.shell;
                    return { ...block, shell: rest };
                  }
                  return block;
                }),
              },
            }
          : value;
      if (shellUpdated.status === "running") {
        if (!managed) {
          void this.checkpoints
            .recover(shellUpdated.session.id, shellUpdated.session.cwd, shellUpdated.runId)
            .catch((error) => console.warn("Checkpoint recovery failed", error));
        } else if (exactGitRewind) {
          for (const record of await this.managedTurns!.history.list(
            managed.workspaceId,
            shellUpdated.session.id,
          )) {
            if (!record.after && record.before.status === "complete")
              await this.managedTurns!.history.end({
                workspaceId: managed.workspaceId,
                sessionId: shellUpdated.session.id,
                userBlockId: record.userBlockId,
                runId: record.runId,
              });
          }
        }
        const settled = this.settled(
          shellUpdated,
          "interrupted",
          "Host restarted. This turn was interrupted; inspect its work before continuing.",
          shellUpdated.updatedAt,
        );
        // Live output and streamed text reached readers at revisions the crash lost. Skip past
        // every revision a reader may hold and restamp each block, so any such reader reloads.
        // Combine shell interruption and turn interruption into a single snapshot write.
        value = await this.store.save(
          {
            ...settled,
            revision: value.revision + RECOVERY_REVISION_GAP,
            updatedAt: Date.now(),
          },
          { type: "interrupted" },
          {
            revisionGap: RECOVERY_REVISION_GAP,
            blockChanges: new Map(settled.session.blocks.map((block) => [block.id, block])),
          },
        );
        this.recoveredInterrupted.push(value.session.id);
      } else if (hasRunningShell || canClearTerminationFailure) {
        value = await this.save(shellUpdated, { type: "shell.interrupted" });
      }
      if (value.session.providerSessionId)
        this.provider(value.session.harness).bind(
          value.session.id,
          value.session.providerSessionId,
          value.session.cwd,
          value.session.providerAccountId,
        );
    }
  }

  async openProject(path: string, explicitlyOpened = false) {
    await this.ready;
    if (!isAbsolute(path) || path.includes("\0"))
      throw new HostDomainRefusalError(
        "COMMAND_INVALID",
        "validation",
        false,
        "Choose an absolute directory path on the host",
      );
    const cwd = await realpath(path);
    if (!(await stat(cwd)).isDirectory())
      throw new HostDomainRefusalError(
        "COMMAND_INVALID",
        "validation",
        false,
        "Project path is not a directory",
      );
    return await this.store.addProject(cwd, basename(cwd), explicitlyOpened);
  }

  async withIdleProject<T>(projectId: string, action: () => Promise<T>): Promise<T> {
    await this.ready;
    // Both refusals happen before the action, so clients must not report an unknown outcome.
    if (this.switchingProjects.has(projectId))
      throw new HostDomainRefusalError(
        "COMMAND_BUSY",
        "conflict",
        false,
        "A branch switch is already in progress",
      );
    this.switchingProjects.add(projectId);
    try {
      if (await this.store.hasRunning(projectId))
        throw new HostDomainRefusalError(
          "COMMAND_BUSY",
          "conflict",
          false,
          "Wait for running sessions in this project to finish, then try again.",
        );
      await this.store.db.checkAuthorization();
      return await action();
    } finally {
      this.switchingProjects.delete(projectId);
      this.onUnblocked?.();
    }
  }

  /** Git work that leaves working files alone may overlap agents, but never a branch switch. */
  async withStableCheckout<T>(projectId: string, action: () => Promise<T>): Promise<T> {
    await this.ready;
    if (this.switchingProjects.has(projectId))
      throw new HostDomainRefusalError(
        "COMMAND_BUSY",
        "conflict",
        false,
        "A branch switch is already in progress",
      );
    await this.store.db.checkAuthorization();
    return await action();
  }

  supportsSteer(id: RemoteProvider): boolean {
    const provider = this.providers[id];
    return !!provider?.steer && provider.steerSupported?.() !== false;
  }

  private provider(id: string): HostProvider {
    const provider = this.providers[id as RemoteProvider];
    if (!provider) throw new Error(`${id} is not available on this host`);
    return provider;
  }

  /** Whether this engine still owns a live turn for the session (a stored "running" may be stale). */
  hasActiveRun(sessionId: string): boolean {
    return this.running.has(sessionId) || this.dispatching.has(sessionId);
  }

  /** The turns a stop would cut short now. */
  runningTurns(): { sessionId: string; runId: string }[] {
    return [...this.running].flatMap(([sessionId, { runId, cancelled }]) =>
      runId && !cancelled ? [{ sessionId, runId }] : [],
    );
  }

  supportsItemStop(harness: RemoteProvider): boolean {
    return typeof this.providers[harness]?.stopItem === "function";
  }

  /** Best-effort live control: the control was applied, so reply with a non-durable receipt. */
  private async emergencyControl(
    command: Extract<HostCommand, { type: "cancel" | "stopItem" }>,
  ): Promise<CommandReceipt> {
    await this.store.db.checkAuthorization();
    await this.store.assertAuthority(command.sessionId, command.authorityGeneration);
    const value =
      this.live.get(command.sessionId)?.value ?? (await this.store.session(command.sessionId));
    const active = this.running.get(command.sessionId);
    if (
      !active ||
      active.runId !== command.runId ||
      value.runId !== command.runId ||
      value.status !== "running"
    )
      throw new Error("Emergency control requires a verified current Host-owned run.");
    const provider = this.provider(value.session.harness);
    if (command.type === "cancel") {
      active.cancelled = true;
      await provider.cancel(command.sessionId);
    } else {
      if (!provider.stopItem || active.ending || active.cancelled)
        throw new Error("This provider cannot stop an individual task.");
      if (command.blockId !== undefined || command.callId !== undefined) {
        const block = value.session.blocks.find((entry) => entry.id === command.blockId);
        if (
          !isStoppableRunningItem(block) ||
          block!.tool?.callId !== command.callId ||
          active.priorBlockIds.has(block!.id) ||
          value.session.blocks.filter((entry) => entry.tool?.callId === command.callId).length !== 1
        )
          throw new Error("This task changed or is no longer running.");
      }
      await this.store.assertAuthority(command.sessionId, command.authorityGeneration);
      await provider.stopItem(command.sessionId, command.callId);
    }
    console.warn(
      "Live Stop control was sent, but its durable receipt could not be recorded (storage is blocked).",
    );
    return {
      commandId: command.commandId,
      sessionId: command.sessionId,
      revision: value.revision,
      ...(value.authorityGeneration === undefined
        ? {}
        : { authorityGeneration: value.authorityGeneration }),
      runId: command.runId,
    };
  }

  async previewContextual(raw: Record<string, unknown>, source?: HostSession) {
    await this.ready;
    const input = contextualInput(raw);
    this.provider(input.harness);
    return previewContextualSession(source ?? (await this.store.session(input.sessionId)), input);
  }

  /** The reviewed source of a contextual command, checked against what the owner reviewed. */
  private async contextualSource(command: Extract<HostCommand, { type: "contextual" }>) {
    if (this.rewinding.has(command.sessionId) || this.running.has(command.sessionId))
      throw new Error("Wait for the source conversation to finish before transferring context");
    this.provider(command.harness);
    await this.flush(command.sessionId);
    const source = await this.store.session(command.sessionId);
    const preview = previewContextualSession(source, contextualInput(command));
    if (preview.digest !== command.previewDigest)
      throw new Error("The reviewed context changed. Review it again before continuing.");
    await this.managedWorkspace(source);
    return { source, preview };
  }

  /** The folder the new conversation asks for, unless it gets a managed workspace or none. */
  private contextualFolder(
    source: HostSession,
    preview: { cwd: string },
    workspace: ContextualWorkspace | undefined,
  ): string | undefined {
    if (isProjectlessScope(source.projectId) || (workspace && "workspaceId" in workspace))
      return undefined;
    return workspace?.path ?? preview.cwd;
  }

  /** The stable identity of a contextual command's new conversation and its workspace. */
  private contextualSessionId(commandId: string): string {
    return createHash("sha256")
      .update(`contextual-session:${commandId}`)
      .digest("hex")
      .slice(0, 32);
  }

  /**
   * Creating the new conversation's worktree runs Git for seconds and waits for the repository's
   * Git gate, and its creation journal must commit before Git runs so recovery can find it. Do
   * it before this command takes the writer, like a create. Preparation is idempotent by command
   * id; the transaction re-verifies the reviewed context and the workspace's ownership.
   * Unparsable input and a repeated command are left for the command itself to answer.
   */
  private async prepareContextualEarly(
    raw: unknown,
    admission: EngineCommandAdmission | undefined,
  ): Promise<EarlyContextual | undefined> {
    if (!raw || typeof raw !== "object" || (raw as Record<string, unknown>).type !== "contextual")
      return undefined;
    let command: Extract<HostCommand, { type: "contextual" }>;
    try {
      const parsed = parseCommand(raw);
      if (parsed.type !== "contextual") return undefined;
      command = parsed;
      const signature = createHash("sha256").update(JSON.stringify(parsed)).digest("hex");
      if (this.closing || (await this.store.receipt(command.commandId, signature, parsed)))
        return undefined;
    } catch {
      return undefined;
    }
    try {
      // Admission precedes workspace preparation.
      if (admission) await admission.check({ phase: "command", sessionId: command.sessionId });
      await this.store.assertAuthority(command.sessionId, command.authorityGeneration);
      const { source, preview } = await this.contextualSource(command);
      // Without a project there is no policy or checkout: the new chat gets its own Host folder.
      const workspace =
        this.managedTurns && !isProjectlessScope(source.projectId)
          ? await this.managedTurns.prepareContextualWorkspace?.({
              source,
              // Stable across a crash between workspace creation and transcript acceptance.
              sessionId: this.contextualSessionId(command.commandId),
              idempotencyKey: `contextual:${command.commandId}:workspace`,
            })
          : undefined;
      const worktreeCwd = this.contextualFolder(source, preview, workspace);
      return {
        workspace,
        ...(worktreeCwd === undefined
          ? {}
          : {
              checkout: {
                worktreeCwd,
                value: await this.checkCreationCheckout({
                  projectId: source.projectId,
                  worktreeCwd,
                }),
              },
            }),
      };
    } catch (error) {
      return { error };
    }
  }

  /** Runs Git, so never call it owning the writer. A refusal of the command never keeps a worktree. */
  private releaseContextualWorkspace(commandId: string): void {
    const release = this.managedTurns?.releasePrepared;
    if (!release) return;
    this.store.db.outsideScope(() => {
      void release
        .call(this.managedTurns, this.contextualSessionId(commandId))
        .catch((cause: unknown) =>
          console.warn("An unused contextual workspace could not be released", cause),
        );
    });
  }

  private async contextualCommand(
    command: Extract<HostCommand, { type: "contextual" }>,
    signature: string,
    early: EarlyContextual | undefined,
  ): Promise<CommandReceipt> {
    const { source, preview } = await this.contextualSource(command);
    // Never prepared here: Git must not run while this command owns the writer.
    if (!early) throw new Error("The new conversation's workspace was not prepared. Try again.");
    if ("error" in early) throw early.error;
    const projectless = isProjectlessScope(source.projectId);
    const contextualWorkspace = early.workspace;
    if (this.managedTurns && !projectless && !contextualWorkspace)
      throw new Error(
        "Prepare a separate managed workspace before starting this contextual session",
      );
    const currentWorkspace =
      contextualWorkspace && "workspaceMode" in contextualWorkspace
        ? contextualWorkspace
        : undefined;
    const preserveSourceWorkspace =
      !projectless &&
      (!contextualWorkspace ||
        (currentWorkspace?.path === preview.cwd && !source.session.workspaceId));
    const worktreeCwd = this.contextualFolder(source, preview, contextualWorkspace);
    // The folder checked before the writer was taken, unless the source moved since.
    const checkout =
      worktreeCwd !== undefined && early.checkout?.worktreeCwd === worktreeCwd
        ? early.checkout.value
        : undefined;
    await this.store.assertAuthority(command.sessionId, command.authorityGeneration);
    return await this.store.transaction(async () => {
      const created = await this.command(
        {
          type: "create",
          commandId: `${command.commandId}:create`,
          projectId: source.projectId,
          ...(contextualWorkspace && "workspaceId" in contextualWorkspace
            ? { workspaceId: contextualWorkspace.workspaceId }
            : worktreeCwd === undefined
              ? {}
              : {
                  worktreeCwd,
                  ...(currentWorkspace ? { workspaceMode: "current" as const } : {}),
                }),
          harness: command.harness,
          model: command.model,
          modelSettings: command.modelSettings,
          runtimeMode: source.session.runtimeMode,
        },
        undefined,
        {
          early: {
            value:
              contextualWorkspace && "workspaceId" in contextualWorkspace
                ? { workspaceId: contextualWorkspace.workspaceId }
                : undefined,
            ...(checkout ? { checkout } : {}),
          },
        },
      );
      const destination = await this.store.session(created.sessionId);
      const session =
        command.mode === "handoff"
          ? appendReadyHandoff(
              destination.session,
              preview.sourceProvider,
              command.harness,
              preview.contextText,
            )
          : destination.session;
      const prepared = await this.save(
        {
          ...destination,
          session: {
            ...session,
            title: formatSessionTitle(
              command.harness,
              command.mode === "handoff" ? "Handoff" : "Second opinion",
            ),
            ...(preserveSourceWorkspace && source.session.worktreeCwd
              ? { worktreeCwd: source.session.worktreeCwd }
              : {}),
            ...(preserveSourceWorkspace && source.session.branch
              ? { branch: source.session.branch }
              : {}),
          },
        },
        {
          type: "session.contextualOrigin",
          sourceSessionId: source.session.id,
          sourceBlockId: command.sourceBlockId,
          sourceRevision: command.expectedRevision,
          previewDigest: preview.digest,
          mode: command.mode,
        },
      );
      const result =
        command.mode === "secondOpinion"
          ? await this.command({
              type: "send",
              commandId: `${command.commandId}:send`,
              sessionId: created.sessionId,
              text: preview.contextText,
              secondOpinion: preview.secondOpinion && {
                ...preview.secondOpinion,
                model: command.model,
              },
            })
          : {
              commandId: command.commandId,
              sessionId: created.sessionId,
              revision: prepared.revision,
            };
      const receipt = { ...result, commandId: command.commandId };
      await this.store.recordReceipt(signature, receipt);
      return receipt;
    }, "critical");
  }

  private async save(
    value: HostSession,
    event: unknown,
    deferred = false,
    blockChanges?: BlockChanges,
    journal = false,
    volatile = false,
  ): Promise<HostSession> {
    // HostStore owns the durability boundary. A second outer transaction would
    // prevent a storage adapter's legitimate hard-save fallback from selecting FULL.
    return this.store.save(
      { ...value, revision: value.revision + 1, updatedAt: Date.now() },
      event,
      { deferred, blockChanges, journal, volatile },
    );
  }

  /** Binds sessions written straight into the store (the desktop import) to their providers.
   * Sessions present at startup are bound by `initialize`; this covers a later import. */
  async bindImported(ids: readonly string[]): Promise<void> {
    await this.ready;
    for (const id of ids) {
      const value = await this.store.session(id);
      if (value.status === "running" || !value.session.providerSessionId) continue;
      this.provider(value.session.harness).bind(
        id,
        value.session.providerSessionId,
        value.session.cwd,
        value.session.providerAccountId,
      );
    }
  }

  /**
   * A title waits for a model reply, often for seconds. The caller holds only this
   * conversation's operation key, never the writer: validation and the commit each take
   * a short session scope, so other conversations' events and commands are not held behind
   * the provider. The key still orders this conversation's sends, events and deletion.
   */
  private async regenerateTitleCommand(
    raw: unknown,
    admission: EngineCommandAdmission | undefined,
  ): Promise<CommandReceipt> {
    const prepared = await this.sessionScope(
      String((raw as { sessionId: unknown }).sessionId),
      () => this.prepareTitleRegeneration(raw, admission),
    );
    if (prepared.receipt) return prepared.receipt;
    const { command, signature, original, value, message, provider, providerAccountId } = prepared;
    const id = command.sessionId;
    const activity = this.reserveProviderActivity(id, provider);
    let generated;
    let entered = false;
    const utilityProof = utilityCompletionProof();
    try {
      await activity.start(() => this.executionActivity(value, "provider"), command.harness);
      entered = true;
      generated = await this.withProviderRun(
        value,
        (operationContext) =>
          provider.generateTitle!({
            sessionId: id,
            cwd: value.session.cwd,
            message,
            model: command.model,
            modelSettings: command.modelSettings,
            providerAccountId,
            operationContext,
          }),
        true,
        utilityProof,
      );
      if (!utilityProof.completed) this.retainProvider(id, provider);
    } catch (error) {
      if (entered) this.retainProvider(id, provider);
      activity.recordFailure(error);
      throw error;
    } finally {
      void activity.retainWarm().catch((error) => activity.recordFailure(error));
      activity.bookkeepingFinished();
    }
    if (!generated) {
      throw new Error("Could not generate a conversation title. Try again.");
    }
    const title = generated.title;
    return this.sessionScope(id, async () => {
      if (this.closing) throw new Error("Host is stopping");
      await this.store.db.checkAuthorization();
      await this.store.assertAuthority(id, original.authorityGeneration);
      await this.flush(id);
      const current = await this.store.session(id);
      await this.managedWorkspace(current);
      if (current.session.title !== command.expectedTitle)
        throw new Error("Conversation title changed. Try again.");
      return this.store.transaction(async () => {
        const saved = await this.save(
          {
            ...current,
            session: {
              ...current.session,
              title: formatSessionTitle(current.session.harness, title),
            },
          },
          { type: "session.regeneratedTitle", commandId: command.commandId },
        );
        const receipt = {
          commandId: command.commandId,
          sessionId: id,
          revision: saved.revision,
          ...(saved.authorityGeneration === undefined
            ? {}
            : { authorityGeneration: saved.authorityGeneration }),
        };
        await this.store.recordReceipt(signature, receipt);
        const live = this.live.get(id);
        if (live) live.value = saved;
        return receipt;
      }, "critical");
    });
  }

  /** Validates a title command and reads its transcript inside one short session scope. */
  private async prepareTitleRegeneration(
    raw: unknown,
    admission: EngineCommandAdmission | undefined,
  ) {
    const rawId = String((raw as { sessionId: unknown }).sessionId);
    if (admission) await admission.check({ phase: "command", sessionId: rawId });
    if (this.closing) throw new Error("Host is stopping");
    const command = parseCommand(raw);
    if (command.type !== "regenerateTitle") throw new Error("Invalid title command");
    await this.store.assertAuthority(command.sessionId, command.authorityGeneration);
    this.store.db.assertWriteAdmission();
    const signature = createHash("sha256").update(JSON.stringify(command)).digest("hex");
    const previous = await this.store.receipt(command.commandId, signature);
    if (previous) return { receipt: previous };
    const id = command.sessionId;
    if (this.rewinding.has(id)) throw new Error("A conversation change is in progress");
    await this.flush(id);
    const original = await this.store.session(id);
    if (original.session.title !== command.expectedTitle)
      throw new Error("Conversation title changed. Try again.");
    const workspace = await this.managedWorkspace(original);
    assertModelProvider(command.harness, command.model);
    const providerAccountId =
      command.providerAccountId === undefined
        ? undefined
        : await assertHostProviderAccount(command.harness, command.providerAccountId);
    const provider = this.provider(command.harness);
    if (!provider.generateTitle)
      throw new Error("This provider cannot generate conversation titles.");
    const message = original.session.blocks
      .filter(
        (block) =>
          (block.role === "user" || block.role === "assistant") &&
          !block.draft &&
          !block.internal &&
          block.text?.trim(),
      )
      .flatMap((block) => {
        // A second opinion's prompt is hidden. Without a request, only its name is left.
        const shown =
          shownMessageText(block).trim() ||
          (block.secondOpinion && block.secondOpinion.kind !== "handoff"
            ? SECOND_OPINION_TITLE
            : "");
        return shown ? [`${block.role}: ${shown}`] : [];
      })
      .join("\n\n")
      .slice(-24000);
    if (!message.trim()) throw new Error("Conversation has no messages to generate a title from.");
    const value = {
      ...original,
      session: {
        ...original.session,
        harness: command.harness,
        cwd: workspace?.path ?? original.session.cwd,
      },
    };
    return { command, signature, original, value, message, provider, providerAccountId };
  }

  async updateSession(
    id: string,
    patch: Parameters<HostStore["updateSession"]>[1],
    authorityGeneration?: number,
  ) {
    await this.ready;
    const commit = (validateWorkspace: boolean) =>
      this.sessionScope(id, async () => {
        await this.store.assertAuthority(id, authorityGeneration);
        if (this.rewinding.has(id)) throw new Error("A conversation change is in progress");
        if (validateWorkspace) await this.managedWorkspace(await this.store.session(id));
        if (patch.archived === true && this.hasActiveRun(id))
          throw new HostDomainRefusalError(
            "COMMAND_BUSY",
            "conflict",
            false,
            "Stop this session before archiving it",
          );
        await this.flush(id);
        const updated = await this.store.updateSession(id, patch, authorityGeneration);
        const live = this.live.get(id);
        if (live) live.value = await this.store.session(id);
        return updated;
      });
    const summary = this.store.db.ownsScope
      ? await commit(true)
      : await this.operations.run(id, async () => {
          // Validate managed workspace identity (filesystem/Git I/O) under only this session's
          // operation lock so slow workspace checks never hold the global SQLite writer.
          const current = await this.sessionScope(id, async () => {
            await this.store.assertAuthority(id, authorityGeneration);
            if (this.rewinding.has(id)) throw new Error("A conversation change is in progress");
            return await this.store.session(id);
          });
          await this.managedWorkspace(current);
          return await commit(false);
        });
    if (patch.archived === true) await this.sessionArchived(id);
    return summary;
  }

  /**
   * The one place every archive path ends what an archived session holds, whoever archived it
   * (owner update, account-platform settle archive, automatic archive): its approval grants
   * and, through `onArchived`, its pull request watches. A failing hook keeps the archive.
   */
  async sessionArchived(id: string): Promise<void> {
    this.sessionApprovalGrants.end(id);
    try {
      await this.onArchived?.(id);
    } catch (error) {
      console.warn("Archived session cleanup failed:", error);
    }
  }

  async sessionApprovalGrantList(
    input: { sessionId: string; authorityGeneration?: number; grantId?: string },
    authorize: () => Promise<void>,
  ) {
    await this.ready;
    const id = input.sessionId;
    return this.sessionScope(id, async () => {
      await authorize();
      await this.store.assertAuthority(id, input.authorityGeneration);
      const value = await this.store.session(id);
      await authorize();
      const owner = sessionApprovalOwner(value, value.session.worktreeCwd ?? value.session.cwd);
      if (input.grantId) this.sessionApprovalGrants.revoke(id, owner, input.grantId);
      return this.sessionApprovalGrants.list(id, owner);
    });
  }

  /** Orders a store-owned session write (assistant attribution, pins) with this session's
   * turn and rebases the live turn on it. Written directly, the live turn stays one
   * revision behind and the store refuses the next event of the running turn. */
  async sessionStoreWrite<T>(id: string, write: () => Promise<T>): Promise<T> {
    await this.ready;
    return this.sessionScope(id, async () => {
      await this.flush(id);
      const result = await write();
      const live = this.live.get(id);
      if (live) live.value = await this.store.session(id);
      return result;
    });
  }

  /** Internal task continuation. Transcript identity and execution ownership stay
   * fixed; the ordinary handoff dispatcher retires and resets provider history. */
  async continueSessionHistory(input: {
    sessionId: string;
    requestId: string;
    source: {
      projectId: string;
      executionCwd: string;
      authorityGeneration?: number;
      runId?: string;
    };
    text: string;
    brief: string;
    author: SessionMessageAuthor;
    signal: AbortSignal;
    admitted: () => Promise<void>;
    /** Canonical task owner rebinds its exact run in this acceptance transaction. */
    onAccepted: (receipt: CommandReceipt) => Promise<void>;
  }): Promise<CommandReceipt> {
    await this.ready;
    const { sessionId, requestId } = input;
    text(requestId, "continuation request ID", 100);
    text(input.text, "continuation request", 32000);
    text(input.brief, "continuation packet", 32000);
    const signature = createHash("sha256")
      .update(
        JSON.stringify({
          type: "task.history.continue",
          sessionId,
          requestId,
          source: input.source,
          text: input.text,
          brief: input.brief,
          author: input.author,
        }),
      )
      .digest("hex");
    return this.operations.run(sessionId, async () => {
      const previous = await this.store.receipt(requestId, signature);
      if (previous) return previous;
      const check = async () => {
        input.signal.throwIfAborted();
        if (this.closing || this.rewinding.has(sessionId) || this.hasActiveRun(sessionId))
          throw new Error("Wait for the original worker turn to finish before continuation.");
        await this.store.db.checkAuthorization();
        await input.admitted();
        input.signal.throwIfAborted();
        await this.store.assertAuthority(sessionId, input.source.authorityGeneration);
        const current = await this.store.session(sessionId);
        const session = current.session;
        if (
          current.status !== "idle" ||
          current.projectId !== input.source.projectId ||
          (session.worktreeCwd ?? session.cwd) !== input.source.executionCwd ||
          current.authorityGeneration !== input.source.authorityGeneration ||
          current.runId !== input.source.runId
        )
          throw new Error("The original worker execution identity changed before continuation.");
        if (
          session.pendingQuestion ||
          session.pendingSwitch ||
          pendingHandoff(session) ||
          session.queuedMessages?.length ||
          session.blocks.some(
            (block) =>
              block.draft ||
              (!!block.approval && !block.approval.decided) ||
              block.followUpDelivery === "uncertain" ||
              block.followUpDelivery === "pending" ||
              isWorkOpen(block) ||
              block.shell?.running ||
              block.shell?.terminationFailed,
          )
        )
          throw new Error("Resolve the worker's pending input before continuing its history.");
        return current;
      };
      await check();
      return this.withRetiredProviderWriter(sessionId, async () => {
        // Retirement may wait for an exact physical writer. Recheck owner Stop,
        // current attempt and captured authority after that asynchronous boundary.
        await this.flush(sessionId);
        await check();
        return this.store.transaction(async () => {
          const current = await check();
          await this.managedWorkspace(current);
          await check();
          await this.save(
            {
              ...current,
              session: appendReadyHandoff(
                {
                  ...current.session,
                  providerSessionId: undefined,
                  context: undefined,
                },
                current.session.harness,
                current.session.harness,
                input.brief,
              ),
            },
            {
              type: "session.taskContinuation",
              operationId: requestId,
              sourceRunId: input.source.runId,
            },
          );
          input.signal.throwIfAborted();
          const sent = await this.withCommandAdmission(
            {
              check: async (stage) => {
                input.signal.throwIfAborted();
                await input.admitted();
                const latest = await this.store.session(sessionId);
                if (
                  stage.sessionId !== sessionId ||
                  latest.projectId !== input.source.projectId ||
                  (latest.session.worktreeCwd ?? latest.session.cwd) !==
                    input.source.executionCwd ||
                  latest.authorityGeneration !== input.source.authorityGeneration ||
                  latest.runId !== (stage.phase === "command" ? input.source.runId : stage.runId)
                )
                  throw new Error(
                    "The continued worker's captured source changed before dispatch.",
                  );
                input.signal.throwIfAborted();
              },
            },
            () =>
              this.withMessageAuthor(input.author, () =>
                this.command({
                  type: "send",
                  commandId: `${requestId}-send`,
                  sessionId,
                  text: input.text,
                  authorityGeneration: input.source.authorityGeneration,
                }),
              ),
          );
          const receipt = { ...sent, commandId: requestId };
          await input.onAccepted(receipt);
          await this.store.recordReceipt(signature, receipt);
          return receipt;
        }, "critical");
      });
    });
  }

  private async flush(id: string): Promise<void> {
    return this.sessionScope(id, async () => {
      const live = this.live.get(id);
      if (!live) return;
      clearTimeout(live.timer);
      live.timer = undefined;
      if (!live.events.length) {
        if (live.volatile) await this.publishLiveOutput(id, live);
        return;
      }
      const events = live.events;
      const deferred = events.every((event) => BATCHED.has(event.type));
      // Only batched streaming deltas may wait for the store checkpoint; a batch
      // holding anything else (tool start, approval, question, ...) is written now.
      try {
        live.value = await this.save(
          live.value,
          { type: "events", events },
          deferred,
          live.blockChanges,
          !deferred,
        );
      } catch (error) {
        if (!(error instanceof SessionRevisionConflictError)) throw error;
        const written = await resolveRevisionConflict(
          live,
          await this.store.session(id),
          dirname(this.store.attachmentDir),
          (value, event) => this.save(value, event, false, undefined, true),
        );
        const original = this.running.get(id);
        if (written || !original) return;
        // The preserved batch is missing from the transcript: the turn ends interrupted.
        original.persistenceFailed = true;
        void this.retainTurnFailure(id, original, error).catch(() => {});
        return;
      }
      live.events = [];
      live.blockChanges = new Map();
      live.volatile = false;
    });
  }

  /**
   * Hands live tool output to readers and subscribers through the store's memory: a new
   * revision without an event row, a block write or a checkpoint. A refused revision rebases
   * onto the newer head, or drops the output; the provider's next chunk carries it again.
   */
  private async publishLiveOutput(id: string, live: LiveBatch): Promise<void> {
    const event = { type: "events", events: [] };
    // The store writes after all once memory runs `UNWRITTEN_REVISION_LIMIT` revisions ahead,
    // bounding what a crash can lose to what `RECOVERY_REVISION_GAP` skips.
    const save = (value: HostSession) =>
      this.save(value, event, false, live.blockChanges, false, true);
    try {
      live.value = await save(live.value);
    } catch (error) {
      if (!(error instanceof SessionRevisionConflictError)) throw error;
      const head = await this.store.session(id);
      const rebased = rebaseLiveBatch(live, head);
      live.value = head;
      if (rebased)
        try {
          live.value = await save(rebased);
        } catch (retry) {
          if (!(retry instanceof SessionRevisionConflictError)) throw retry;
          live.value = await this.store.session(id);
        }
    }
    live.base = undefined;
    live.blockChanges = new Map();
    live.volatile = false;
  }

  private async scheduledFlush(id: string, original: ActiveHostTurn): Promise<void> {
    if (this.running.get(id) !== original) return;
    try {
      await this.flush(id);
    } catch (error) {
      original.persistenceFailed = true;
      console.error(
        "Session persistence failed; stopping its provider:",
        error instanceof Error ? error.message : "unknown error",
      );
      await this.retainTurnFailure(id, original, error);
    }
  }

  private retrySettlement(id: string, original: ActiveHostTurn, attempt = 0): void {
    if (
      this.closing ||
      this.retryTimers.has(id) ||
      this.recoveryWork.has(id) ||
      this.store.db.restartRequired ||
      this.running.get(id) !== original
    )
      return;
    const timer = this.store.db.outsideScope(() =>
      setTimeout(() => {
        this.retryTimers.delete(id);
        if (this.closing) return;
        let retry = false;
        const work = (async () => {
          try {
            original.failureStage = "retirement";
            await this.stopOriginalTurn(id, original);
            original.failureStage = "persistence";
            await this.store.assertAuthority(id, original.authorityGeneration);
            const before = await this.store.session(id);
            if (this.running.get(id) !== original || before.runId !== original.runId) return;
            if (original.filesTurn || !original.managed)
              await (
                original.filesTurn
                  ? this.checkpoints.finishFilesTurn(id, before.session.cwd, original.runId, true)
                  : this.checkpoints.finish(id, before.session.cwd, original.runId)
              ).catch((error) => console.warn("Workspace checkpoint failed", error));
            await this.sessionScope(id, async () => {
              if (this.running.get(id) !== original) return;
              await this.flush(id);
              const latest = await this.store.session(id);
              if (latest.runId !== original.runId) return;
              if (latest.status === "running") {
                await this.save(
                  this.settled(
                    latest,
                    "interrupted",
                    "Session storage failed during this turn. Inspect its work before continuing.",
                    latest.updatedAt,
                    "interrupt",
                    !original.promptReleased,
                  ),
                  { type: "interrupted", reason: "persistence failure" },
                );
              }
              original.failureStage = "retirement";
              await original.activity?.release();
              original.failureStage = "callback";
              await this.onSettled?.(id, {
                interrupted: true,
                reason:
                  "Session storage failed during this turn. Inspect its work before continuing.",
              });
              const persisted = await this.store.session(id);
              if (persisted.session.providerSessionId)
                original.provider.bind(
                  id,
                  persisted.session.providerSessionId,
                  persisted.session.cwd,
                  persisted.session.providerAccountId,
                );
              original.activity?.bookkeepingFinished();
              if (this.running.get(id) === original) {
                this.live.delete(id);
                this.activeProgressClaims.delete(id);
                this.forgetRetiredProvider(id, original.provider);
                this.running.delete(id);
              }
            });
          } catch (error) {
            // A refused constraint cannot succeed on a retry; other failures back off.
            const refused = isStorageConstraintFailure(error);
            reportPersistenceFailure(
              `Session ${id} ${original.failureStage} recovery failed${refused ? " and is not retried" : ""}; retaining original cleanup: ${
                error instanceof Error ? error.message : "unknown error"
              }`,
            );
            original.failure = error;
            original.activity?.recordFailure(error);
            retry =
              original.failureStage === "persistence" &&
              !refused &&
              !this.store.db.restartRequired &&
              !(error instanceof HostAuthorityFenceError);
            if (refused) await this.preserveHeldBatch(id, "storage-constraint").catch(() => {});
            throw error;
          }
        })();
        this.recoveryWork.set(id, work);
        const completed = () => {
          if (this.recoveryWork.get(id) === work) this.recoveryWork.delete(id);
          if (retry) this.retrySettlement(id, original, attempt + 1);
        };
        void work.then(completed, completed);
      }, persistenceRetryDelay(attempt)),
    );
    timer.unref?.();
    this.retryTimers.set(id, timer);
  }

  /** A held turn's unwritten batch exists only in memory; it is never dropped unpreserved. */
  private async preserveHeldBatch(id: string, reason: "storage-constraint" | "shutdown") {
    const live = this.live.get(id);
    if (live?.events.length)
      await preserveLiveBatch(dirname(this.store.attachmentDir), live, reason);
  }

  private async prepareCreation(command: Extract<HostCommand, { type: "create" }>) {
    if (isProjectlessScope(command.projectId)) return undefined;
    if (command.workspaceId) return { workspaceId: command.workspaceId };
    // Adapter-less engines are legacy embeddings. Production attaches the managed
    // runtime before accepting transports; configured managed engines fail closed.
    if (!this.managedTurns || command.workspaceMode === "current") return undefined;
    const project = await this.store.project(command.projectId);
    // An explicitly selected existing legacy worktree retains its identity without
    // being silently adopted into automatic lifecycle management.
    if (
      command.worktreeCwd &&
      command.workspaceMode !== "worktree" &&
      (await resolveHostWorktreeAsync(project.cwd, command.worktreeCwd)) !== project.cwd
    )
      return undefined;
    const prepared = await this.managedTurns.prepareWorkspaceForCreate?.({
      projectId: command.projectId,
      sessionId:
        command.sessionId ??
        createHash("sha256").update(`host-session:${command.commandId}`).digest("hex").slice(0, 32),
      idempotencyKey: `host-session:${command.commandId}:workspace`,
      workspaceMode: command.workspaceMode,
    });
    // Only an authoritative current policy result may skip managed preparation.
    if (prepared === null) return undefined;
    if (!prepared)
      throw new Error("Managed session creation requires workspace preparation; update this Host");
    return prepared;
  }

  /**
   * Creating a worktree runs git for seconds. Do it before this command takes the store
   * queue, so unrelated reads, heartbeats and writes are not held behind it. Preparation
   * is idempotent by command id and the transaction re-verifies workspace ownership.
   * The requested checkout is looked up here too, for the same reason.
   * Failures and unparsable input are left for the command itself to raise in order.
   */
  private async prepareCreationEarly(
    raw: unknown,
    start?: import("./conversation/conversation-session-start").ConversationStart,
  ): Promise<EarlyCreation | undefined> {
    if (!raw || typeof raw !== "object" || (raw as Record<string, unknown>).type !== "create")
      return undefined;
    let create: Extract<HostCommand, { type: "create" }>;
    try {
      const input = raw as Record<string, unknown>;
      let signed: unknown;
      if (input.firstTurn !== undefined) {
        const parsed = parseCommand({ ...input, firstTurn: undefined });
        const first = parseCommand({ ...(input.firstTurn as object), sessionId: "pending" });
        if (parsed.type !== "create" || (first.type !== "send" && first.type !== "draft"))
          return undefined;
        create = parsed;
        signed = { create, first, start };
      } else {
        const parsed = parseCommand(raw);
        if (parsed.type !== "create") return undefined;
        create = parsed;
        signed = parsed;
      }
      const signature = createHash("sha256").update(JSON.stringify(signed)).digest("hex");
      if (this.closing || (await this.store.receipt(create.commandId, signature, signed)))
        return undefined;
    } catch {
      return undefined;
    }
    try {
      const value = await this.prepareCreation(create);
      return { value, checkout: value ? undefined : await this.checkCreationCheckout(create) };
    } catch (error) {
      return { error };
    }
  }

  /**
   * For a caller that runs `command` inside its own transaction: the same preparation, done
   * before that transaction and handed over as `early`.
   */
  async prepareCreate(raw: unknown): Promise<EarlyCreation | undefined> {
    await this.ready;
    return this.prepareCreationEarly(clientMessageCommand(raw));
  }

  /** Runs git, so never call it while owning the writer. A refusal is kept for the command. */
  private async checkCreationCheckout(
    command: Pick<Extract<HostCommand, { type: "create" }>, "projectId" | "worktreeCwd">,
  ): Promise<CreationCheckout | undefined> {
    if (isProjectlessScope(command.projectId)) return undefined;
    const project = await this.store.project(command.projectId).catch(() => undefined);
    if (!project) return undefined;
    try {
      const cwd = await resolveHostWorktreeAsync(project.cwd, command.worktreeCwd);
      return { projectCwd: project.cwd, cwd };
    } catch (error) {
      return { projectCwd: project.cwd, error };
    }
  }

  /** The checkout found before the writer was taken, unless the project moved since. */
  private async creationCwd(
    projectCwd: string,
    command: Extract<HostCommand, { type: "create" }>,
    early: EarlyCreation | undefined,
  ): Promise<string> {
    const checkout = early && "value" in early ? early.checkout : undefined;
    if (checkout?.projectCwd !== projectCwd)
      return await resolveHostWorktreeAsync(projectCwd, command.worktreeCwd);
    if ("error" in checkout) throw checkout.error;
    return checkout.cwd;
  }

  private async preparedCreation(
    early: EarlyCreation | undefined,
    command: Extract<HostCommand, { type: "create" }>,
  ) {
    if (early && "error" in early) throw early.error;
    return early ? early.value : await this.prepareCreation(command);
  }

  /**
   * `ownerClient` is set only by the command service, for a command an owner's client sent. Never
   * read from the command itself: a steer that no owner's client sent is run-only, and a Stop
   * for a run that already ended is refused instead of answered.
   * `ownerRow` is set only by the queue's drain: the id of a row the owner typed. `agentText` is
   * set only by the command service: somebody else wrote the text an owner's client sends. Only
   * the owner's own text expands commands and acts on references, never another author's.
   * `early` is set only by this method, for the create inside a create with its first turn or
   * inside a contextual command, by `branchSession`, for the create inside a branch, and by the
   * command service, which prepares a create before its own transaction.
   */
  async command(
    raw: unknown,
    validateQuestionAttachments?: () => Promise<void>,
    options: {
      ownerClient?: true;
      ownerRow?: string;
      agentText?: true;
      early?: EarlyCreation;
      conversationStart?: import("./conversation/conversation-session-start").ConversationStart;
    } = {},
  ): Promise<CommandReceipt> {
    raw = clientMessageCommand(raw);
    // Before anything that can wait or fail. Nothing turns it on again for this run.
    endOperatorForStop(this.store, raw);
    const admission = this.commandAdmissions.getStore();
    await this.ready;
    // Admission precedes workspace preparation and all provider side effects.
    // Stop requests keep their existing control path; SQL still enforces its own gate.
    const stopping =
      raw &&
      typeof raw === "object" &&
      "type" in raw &&
      (raw.type === "cancel" || raw.type === "stopItem");
    if (!stopping) this.store.db.assertWriteAdmission();
    const early =
      options.early ?? (await this.prepareCreationEarly(raw, options.conversationStart));
    const operationKey =
      typeof raw === "object" && raw !== null && "sessionId" in raw
        ? String(raw.sessionId)
        : `create:${typeof raw === "object" && raw !== null && "commandId" in raw ? raw.commandId : newRequestId()}`;
    // Waits for a model reply: hold this conversation's key, and the writer only briefly.
    if ((raw as { type?: unknown } | null)?.type === "regenerateTitle")
      return this.operations.run(operationKey, () => this.regenerateTitleCommand(raw, admission));
    const contextual = await this.prepareContextualEarly(raw, admission);
    const accepted = this.sessionScope(
      operationKey,
      // An owner can revoke a durable grant while an earlier session operation is pending.
      async () => {
        if (admission && !stopping)
          await admission.check({
            phase: "command",
            sessionId:
              typeof raw === "object" && raw !== null && "sessionId" in raw
                ? String(raw.sessionId)
                : "",
          });
        if (
          raw &&
          typeof raw === "object" &&
          (raw as Record<string, unknown>).type === "create" &&
          (raw as Record<string, unknown>).firstTurn !== undefined
        ) {
          const input = raw as Record<string, unknown>;
          const create = parseCommand({ ...input, firstTurn: undefined });
          if (create.type !== "create") throw new Error("Invalid session creation");
          const first = parseCommand({ ...(input.firstTurn as object), sessionId: "pending" });
          if (first.type !== "send" && first.type !== "draft")
            throw new Error("Invalid first turn");
          const signed = { create, first, start: options.conversationStart };
          const signature = createHash("sha256").update(JSON.stringify(signed)).digest("hex");
          const previous = await this.store.receipt(create.commandId, signature, signed);
          if (previous) return previous;
          const prepared = await this.preparedCreation(early, create);
          const target = this.store.transactionActive
            ? undefined
            : await this.readCurrentTarget({
                projectId: create.projectId,
                session: {
                  harness: create.harness,
                  model: create.model,
                  modelSettings: create.modelSettings ?? {},
                  ...(create.providerAccountId
                    ? { providerAccountId: create.providerAccountId }
                    : {}),
                } as Session,
              });
          return await this.store.transaction(async () => {
            const created = await this.command(
              {
                ...create,
                ...(target
                  ? {
                      model: target.model,
                      modelSettings: target.modelSettings,
                      ...(target.providerAccountId
                        ? { providerAccountId: target.providerAccountId }
                        : {}),
                    }
                  : {}),
                ...(prepared ? { workspaceId: prepared.workspaceId, worktreeCwd: undefined } : {}),
                commandId: `${create.commandId}:create`,
              },
              undefined,
              { early: early ?? { value: prepared } },
            );
            const sent = await this.command(
              { ...first, sessionId: created.sessionId },
              undefined,
              options.ownerClient
                ? { ownerClient: true, agentText: options.agentText }
                : { conversationStart: options.conversationStart },
            );
            const receipt = { ...sent, commandId: create.commandId };
            if (options.conversationStart?.notifyOnCompletion)
              await registerCompletionNotice(
                this.store,
                created.sessionId,
                options.conversationStart.starter,
              );
            await this.store.recordReceipt(signature, receipt);
            return receipt;
          }, "critical");
        }
        if (this.closing) throw new Error("Host is stopping");
        const command = parseCommand(raw);
        if (command.type !== "create")
          await this.store.assertAuthority(command.sessionId, command.authorityGeneration);
        if (
          (command.type === "cancel" || command.type === "stopItem") &&
          this.store.db.persistenceHealth().state !== "ready"
        )
          return this.emergencyControl(command);
        if (command.type !== "cancel" && command.type !== "stopItem")
          this.store.db.assertWriteAdmission();
        if (command.type === "rewind")
          throw new Error("Rewind commands must use the asynchronous rewind handler");
        const signature = createHash("sha256").update(JSON.stringify(command)).digest("hex");
        const previous = await this.store.receipt(command.commandId, signature, command);
        if (previous) return previous;
        if (command.type === "send" || command.type === "compact")
          await this.followCurrentTarget(command.sessionId, command.commandId);
        const resumeAtReset =
          command.type === "send" || command.type === "compact"
            ? (command.resumeAtReset ??
              (await readHostAgentDefaults(this.store).then(
                (defaults) => defaults.version > 0 && defaults.resumeAtReset,
              )))
            : undefined;
        // Trust boundary: the client names folders on this Host; reject before any state changes.
        const additionalDirs =
          command.type === "send" && command.additionalDirs !== undefined
            ? await validateAdditionalDirs(
                command.additionalDirs,
                await this.store
                  .session(command.sessionId)
                  .then(({ session: s }) => s.worktreeCwd ?? s.cwd),
              ).catch((cause: unknown) => {
                // Nothing was written: a deleted folder must not leave the message undecided.
                throw new HostDomainRefusalError(
                  "COMMAND_INVALID",
                  "validation",
                  false,
                  errorText(cause),
                  { cause },
                );
              })
            : undefined;
        // Reads folders, so never inside the transaction below. A missing chat is refused there.
        const savedCommands =
          command.type === "send" && /^\s*\//.test(command.text)
            ? await this.store
                .session(command.sessionId)
                .then(({ session }) => readSavedCommands(command.text, session))
                .catch(() => undefined)
            : undefined;
        if (command.type === "contextual")
          return await this.contextualCommand(command, signature, contextual);
        if (command.type === "regenerateTitle") throw new Error("Invalid title command");
        const prepared =
          command.type === "create" ? await this.preparedCreation(early, command) : undefined;
        if (command.type !== "create" && this.rewinding.has(command.sessionId))
          throw new HostDomainRefusalError(
            "COMMAND_BUSY",
            "conflict",
            true,
            "A conversation change is in progress",
          );
        // Commands apply to the latest state, including batched stream output.
        if (command.type !== "create") await this.flush(command.sessionId);
        if (command.type !== "create" && command.type !== "cancel" && command.type !== "stopItem")
          await this.managedWorkspace(await this.store.session(command.sessionId));
        let effect: ((saved: HostSession) => void) | undefined;
        let steerWait: { runId: string; rowId: string } | undefined;
        let delegationOnlyConfigure = false;
        const { receipt, saved } = await this.store.transaction(async () => {
          let value: HostSession;
          if (command.type === "create") {
            assertModelProvider(command.harness, command.model);
            const projectless = isProjectlessScope(command.projectId);
            const project = projectless
              ? await this.store.ensureProjectlessScope()
              : await resolveCanonicalProject(this.store, command.projectId);
            if (this.switchingProjects.has(project.id))
              throw new HostDomainRefusalError(
                "COMMAND_BUSY",
                "conflict",
                true,
                "Wait for the branch switch to finish",
              );
            this.provider(command.harness);
            const workspaceId = prepared?.workspaceId ?? command.workspaceId;
            const managed = workspaceId
              ? await this.managedTurns?.workspaceForCreate?.({
                  projectId: project.id,
                  workspaceId,
                  worktreeCwd: command.workspaceId ? command.worktreeCwd : undefined,
                })
              : undefined;
            if (workspaceId && managed?.workspaceId !== workspaceId)
              throw new Error(
                "Managed session creation requires authoritative workspace ownership",
              );
            if (managed && (await this.exactGitRewindEnabled()))
              await this.managedTurns!.assertWritable(managed.workspaceId);
            if (command.sessionId && managed?.sessionId && command.sessionId !== managed.sessionId)
              throw new Error("Requested session identity does not own this workspace");
            const cwd = projectless
              ? await projectlessSessionCwd(command.commandId)
              : (managed?.path ?? (await this.creationCwd(project.cwd, command, early)));
            const sessionId = managed?.sessionId ?? command.sessionId ?? randomUUID();
            await this.store.assertAuthority(sessionId, command.authorityGeneration);
            if (await this.store.sessionAuthority(sessionId))
              throw new Error("This managed workspace already has its session; resume it instead");
            const now = Date.now();
            value = {
              projectId: project.id,
              autoWorktreeBranch: managed ? undefined : command.autoWorktreeBranch,
              revision: 0,
              status: "idle",
              createdAt: now,
              updatedAt: now,
              session: {
                id: sessionId,
                cwd,
                ...(!managed ? { workspaceMode: "current" as const } : {}),
                ...(managed
                  ? {
                      workspaceId: managed.workspaceId,
                      workspaceRevision: managed.revision,
                      worktreeCwd: managed.path,
                      branch: managed.branchRef.replace(/^refs\/heads\//, ""),
                    }
                  : {}),
                harness: command.harness,
                ...(command.providerAccountId === undefined
                  ? {}
                  : { providerAccountId: command.providerAccountId }),
                model: command.model,
                runtimeMode: command.runtimeMode,
                modelSettings: command.modelSettings ?? {},
                // Clients supply the localized title until the session is named.
                title: "",
                ...(!managed && command.autoWorktreeBranch
                  ? { branch: command.autoWorktreeBranch, worktreeCwd: cwd }
                  : {}),
                ...(command.inboxAsk ? { inboxAsk: command.inboxAsk } : {}),
                ...(command.linkedWorkItem ? { linkedWorkItem: command.linkedWorkItem } : {}),
                blocks: [],
              },
            };
          } else {
            value = await this.store.session(command.sessionId);
            if (value.archived && ["send", "steer", "draft", "compact"].includes(command.type))
              throw new HostDomainRefusalError(
                "COMMAND_INVALID",
                "validation",
                false,
                "Session is archived",
              );
            if (
              (command.type === "configure" || command.type === "draft") &&
              command.expectedRevision !== undefined &&
              value.revision !== command.expectedRevision
            )
              throw new HostDomainRefusalError(
                "CONTEXT_CHANGED",
                "conflict",
                false,
                "The conversation changed. Read it again before changing settings or adding a draft.",
              );
            if (
              (command.type === "send" || command.type === "steer" || command.type === "draft") &&
              command.attachments?.some(
                (file) =>
                  file.browserAnnotation &&
                  (file.browserAnnotation.projectId !== value.projectId ||
                    file.browserAnnotation.sessionId !== value.session.id),
              )
            )
              throw new HostDomainRefusalError(
                "COMMAND_INVALID",
                "validation",
                false,
                "Browser selection belongs to another project or conversation",
              );
            if (
              (command.type === "send" || command.type === "compact") &&
              this.switchingProjects.has(value.projectId)
            )
              throw new HostDomainRefusalError(
                "COMMAND_BUSY",
                "conflict",
                true,
                "Wait for the branch switch to finish",
              );
            if (command.type === "send" || command.type === "compact" || command.type === "shell")
              assertSessionFolder(value.session);
            const provider = this.provider(value.session.harness);
            if (command.type === "configure") {
              if (value.status === "running") {
                if (!isDelegationOnlyConfigure(value.session, command))
                  throw new HostDomainRefusalError(
                    "COMMAND_BUSY",
                    "conflict",
                    true,
                    "Wait for the current turn before changing settings",
                  );
                delegationOnlyConfigure = true;
                value = {
                  ...value,
                  session: {
                    ...value.session,
                    modelSettings: command.modelSettings,
                  },
                };
              } else {
                const harness = command.harness ?? value.session.harness;
                assertModelProvider(harness, command.model);
                this.provider(harness);
                const plan = planComposerSwitch(value.session, harness);
                const changedHarness = value.session.harness !== harness;
                const inheritedAccount =
                  plan.kind === "revert"
                    ? plan.restoreProviderAccountId
                    : changedHarness
                      ? undefined
                      : value.session.providerAccountId;
                const selectedAccount =
                  command.providerAccountId === undefined
                    ? inheritedAccount
                    : command.providerAccountId === null
                      ? undefined
                      : // Keeping a removed account is no choice of it; the next turn replaces it.
                        !changedHarness &&
                          command.providerAccountId === value.session.providerAccountId
                        ? command.providerAccountId
                        : await assertHostProviderAccount(harness, command.providerAccountId);
                const changedAccount =
                  command.providerAccountId !== undefined &&
                  (selectedAccount ?? "default") !== (inheritedAccount ?? "default");
                const configured = value.session;
                value = {
                  ...value,
                  session: {
                    ...value.session,
                    harness,
                    model: command.model,
                    modelSettings: command.modelSettings,
                    runtimeMode: command.runtimeMode,
                    // The window belongs to the model; the next turn reports it again.
                    ...(configured.model === command.model
                      ? {}
                      : { context: dropContextWindow(configured.context) }),
                    ...(changedHarness
                      ? {
                          providerSessionId: undefined,
                          providerAccountId: undefined,
                          context: undefined,
                          usageLimit: undefined,
                        }
                      : {}),
                    ...(plan.kind === "arm" ? { pendingSwitch: plan.pending } : {}),
                    ...(plan.kind === "empty" ? { pendingSwitch: undefined } : {}),
                    ...(plan.kind === "revert"
                      ? {
                          pendingSwitch: undefined,
                          providerSessionId: plan.restoreProviderSessionId,
                          providerAccountId: plan.restoreProviderAccountId,
                        }
                      : {}),
                    ...(command.providerAccountId === undefined
                      ? {}
                      : { providerAccountId: selectedAccount }),
                    ...(changedAccount
                      ? { providerSessionId: undefined, context: undefined, usageLimit: undefined }
                      : {}),
                  },
                };
                // A limit kept across a model change on the same account belongs to the model
                // it stopped: record that origin so the notice offers to continue now instead
                // of resuming at the reset. Switching back to the limited model drops it again.
                if (value.session.usageLimit)
                  value = {
                    ...value,
                    session: {
                      ...value.session,
                      usageLimit: usageLimitAfterTargetChange(configured, value.session),
                    },
                  };
                if (
                  changedAccount &&
                  !changedHarness &&
                  !value.session.pendingSwitch &&
                  value.session.blocks.some((block) => block.role === "user") &&
                  // A handoff that already waits for a new provider session serves this account too.
                  (configured.providerSessionId || !pendingHandoff(value.session))
                ) {
                  value = {
                    ...value,
                    session: appendNextHandoff(
                      value.session,
                      harness,
                      harness,
                      buildDeterministicHandoff(value.session),
                    ),
                  };
                }
                if (plan.kind === "revert" && plan.restoreProviderSessionId && !changedAccount) {
                  effect = (saved) =>
                    this.provider(saved.session.harness).bind(
                      saved.session.id,
                      plan.restoreProviderSessionId!,
                      saved.session.cwd,
                      saved.session.providerAccountId,
                    );
                }
              }
            } else if (command.type === "draft") {
              if (value.status === "running" || value.session.blocks.some((block) => block.draft))
                throw new Error("This session cannot save another draft right now");
              const attachments = await resolveAttachments(this.store, command.attachments ?? []);
              value = {
                ...value,
                session: {
                  ...value.session,
                  title:
                    !value.session.title && !value.session.blocks.length
                      ? titleFromPrompt(command.text, value.session.harness, attachments)
                      : value.session.title,
                  blocks: [
                    ...value.session.blocks,
                    {
                      id: command.commandId,
                      role: "user",
                      ...(this.messageAuthors.getStore()
                        ? { author: this.messageAuthors.getStore() }
                        : {}),
                      ...(command.agentText || options.agentText || !options.ownerClient
                        ? { agentText: true as const }
                        : {}),
                      text: command.text,
                      ...(attachments.length ? { attachments } : {}),
                      draft: true,
                    },
                  ],
                },
              };
            } else if (command.type === "usageLimit") {
              const limit = value.session.usageLimit;
              if (limit) {
                const { usageLimit: _dismissed, ...rest } = value.session;
                value = {
                  ...value,
                  session:
                    command.action === "dismiss"
                      ? rest
                      : {
                          ...value.session,
                          usageLimit: {
                            ...limit,
                            resumeAtReset: command.action === "arm",
                          },
                        },
                };
              }
            } else if (command.type === "removeDraft") {
              const draft = value.session.blocks.find(
                (block) => block.id === command.draftBlockId && block.draft,
              );
              if (!draft) throw new Error("Draft not found");
              if (
                draft.followUpDelivery === "pending" ||
                (value.status === "running" && draft.followUpDelivery)
              )
                throw new Error("Follow-up delivery is still active");
              value = {
                ...value,
                session: {
                  ...value.session,
                  blocks: value.session.blocks.filter((block) => block.id !== draft.id),
                },
              };
            } else if (command.type === "shell") {
              // No model turn: the block is the whole effect, so it is allowed
              // while a turn runs.
              value = {
                ...value,
                session: {
                  ...value.session,
                  blocks: [...value.session.blocks, shellBlock(command.commandId, command.line)],
                },
              };
              effect = (saved) =>
                this.runShell(
                  saved.session.id,
                  command.commandId,
                  saved.session.cwd,
                  command.line,
                  saved.authorityGeneration,
                );
            } else if (command.type === "send" || command.type === "compact") {
              if (this.retainedWriterTurns.get(command.sessionId)?.cleanup)
                throw new Error(
                  "HOST_WRITER_RETIREMENT_PENDING: The previous Host writer retirement is pending or failed. Your message was not sent; complete the ownership transfer before continuing.",
                );
              // Legacy storage may contain a mixed provider/model identity.
              // Refuse it before consuming handoff/replay or dispatching a turn.
              assertModelProvider(value.session.harness, value.session.model);
              // Nothing has run. A plain error would be an unknown outcome, which the app may never
              // send again. Callers inside the Host match this text.
              if (value.status === "running")
                throw new HostDomainRefusalError(
                  "COMMAND_BUSY",
                  "conflict",
                  true,
                  "This session is already running",
                );
              if (command.type === "compact" && !provider.compact)
                throw new Error("Context compaction is unavailable for this provider");
              const draft =
                command.type === "send" && command.draftBlockId
                  ? value.session.blocks.find(
                      (block) => block.id === command.draftBlockId && block.draft,
                    )
                  : undefined;
              if (command.type === "send" && command.draftBlockId && !draft)
                throw new Error("Draft not found");
              const ciContext = command.type === "send" ? command.ciContext : undefined;
              const secondOpinion = command.type === "send" ? command.secondOpinion : undefined;
              // CI logs and quoted replies are not the owner's words: no command, skill or
              // reference in them runs.
              const quoted = !!ciContext || !!secondOpinion;
              // A queued row is the owner's only if the stored row says so, whoever sends it.
              const rowId =
                options.ownerRow ?? (command.type === "send" ? sentRowId(raw) : undefined);
              const agentText =
                options.agentText ||
                (command.type === "send" &&
                  (command.agentText === true ||
                    // Text that the owner changed is theirs. Other callers never are the owner.
                    (!!draft &&
                      writtenByAgent(draft) &&
                      draft.text.trim() === command.text.trim()))) ||
                (rowId !== undefined &&
                  !(await this.steerQueue?.rowSource(command.sessionId, rowId))?.owner);
              // The assistant's own compaction tool has an author, but it is not text.
              if (command.type === "compact" && agentText)
                throw new HostDomainRefusalError(
                  "COMMAND_INVALID",
                  "validation",
                  false,
                  "Only your own message can compact the conversation.",
                );
              const fromOwner =
                !agentText &&
                (options.ownerClient || options.ownerRow !== undefined) &&
                !this.messageAuthors.getStore();
              // Only these are the owner's own words. Nothing else may start Build by its text.
              const ownerWords = command.type === "send" && !quoted && fromOwner;
              const plan =
                command.type === "send" && command.planBlockId
                  ? value.session.blocks.find(
                      (block) => block.id === command.planBlockId && block.role === "plan",
                    )
                  : ownerWords &&
                      command.type === "send" &&
                      (command.intent ?? "default") === "default" &&
                      !command.draftBlockId &&
                      !command.attachments?.length
                    ? approvedPlanForMessage(value.session, command.text)
                    : undefined;
              const turnIntent = plan
                ? "build"
                : command.type === "send"
                  ? (command.intent as "default" | "plan" | "build" | "orchestrate" | undefined)
                  : undefined;
              if (
                command.type === "send" &&
                (command.planBlockId || command.intent === "build") &&
                (!plan || !isBuildablePlan(plan))
              )
                throw new Error("Plan is not ready to build");
              if (
                command.type === "send" &&
                command.expectedPlanText !== undefined &&
                plan?.text !== command.expectedPlanText
              )
                throw new Error(
                  "The reviewed plan changed. Review the current plan before building.",
                );
              const approvedPlanText =
                plan && command.type === "send" && command.expectedPlanText !== undefined
                  ? command.text
                  : plan?.text;
              // A list replaces the draft's files, also an empty one. Without a list they stay.
              const savedFile = (id: string) => draft?.attachments?.find((file) => file.id === id);
              const sentFiles =
                command.type === "send"
                  ? await resolveAttachments(
                      this.store,
                      (command.attachments ?? []).filter((file) => !savedFile(file.id)),
                    )
                  : [];
              const attachments =
                command.type !== "send"
                  ? []
                  : command.attachments || !draft
                    ? (command.attachments ?? []).map(
                        (file) =>
                          savedFile(file.id) ?? sentFiles.find((sent) => sent.id === file.id)!,
                      )
                    : (draft.attachments ?? []);
              if (
                attachments.some(
                  (file) =>
                    file.browserAnnotation &&
                    (file.browserAnnotation.projectId !== value.projectId ||
                      file.browserAnnotation.sessionId !== value.session.id),
                )
              )
                throw new Error("Browser selection belongs to another project or conversation");
              if (
                command.type === "send" &&
                command.secondOpinion &&
                !secondOpinionFits(command.secondOpinion, value.session)
              )
                throw new Error("The second opinion target does not match this conversation");
              const shellRuns =
                command.type === "send" ? pendingShellRuns(value.session.blocks) : [];
              const owner: OwnerMessage | undefined =
                ownerWords && command.type === "send" && !plan
                  ? {
                      id: rowId ?? command.commandId,
                      text: command.text,
                    }
                  : undefined;
              // Drained and hand-sent rows set the author. These are the access and folders the
              // run will use. A prompt that only continues earlier work keeps that work's limits.
              if (command.type === "send")
                await assertOperatorLimit(
                  this.store,
                  value.session,
                  command.text,
                  this.messageAuthors.getStore(),
                  additionalDirs,
                );
              const orchestrate = turnIntent === "orchestrate";
              if (orchestrate && !this.orchestratorOn)
                throw new HostDomainRefusalError(
                  "COMMAND_INVALID",
                  "validation",
                  false,
                  t("Orchestrator is off. Edit or remove this message."),
                );
              if (orchestrate && !owner)
                throw new HostDomainRefusalError(
                  "COMMAND_INVALID",
                  "validation",
                  false,
                  t("Orchestrator takes only your own messages."),
                );
              const operator =
                this.operatorOn && owner && !orchestrate
                  ? await readOperatorMessage(this.store, value, owner.text, turnIntent)
                  : undefined;
              // A saved draft has no certain author.
              if (operator && draft)
                throw new HostDomainRefusalError(
                  "COMMAND_INVALID",
                  "validation",
                  false,
                  t("Send Operator requests from the composer, not from a saved draft."),
                );
              if (owner && operator && command.type === "send") {
                await assertOperatorMessage(this.store, value, {
                  id: owner.id,
                  text: command.text,
                  context: !!(
                    command.noteCard ||
                    command.handoffCard ||
                    command.inboxCard ||
                    command.contextReplay
                  ),
                });
                owner.text = operator.text;
              }
              const sentText =
                owner !== undefined
                  ? expandOwnerCommand(owner.text, turnIntent, value.session.harness)
                  : command.type === "send"
                    ? withAgentSender(this.messageAuthors.getStore(), ciContext ?? command.text)
                    : "";
              const cards =
                command.type === "send"
                  ? { noteCard: command.noteCard, inboxCard: command.inboxCard }
                  : {};
              // Added after skills and references, so nothing named in a card runs.
              const context = [...cardContext(cards), ...(operator ? [operator.context] : [])];
              let turnText =
                command.type === "send"
                  ? plan
                    ? buildPlanPrompt(approvedPlanText ?? plan.text)
                    : turnIntent === "plan"
                      ? planTurnPrompt(cardRequest(sentText, cards))
                      : cardRequest(sentText, cards)
                  : "";
              // Only the owner's own message and saved prompts may start anything. An agent wrote
              // the text of a plan, and approving it is not typing it.
              // Of a saved prompt, only the words the owner saved count: the rest can hold a
              // reviewer's findings, check output or another agent's summary.
              const savedWords =
                command.type === "send" && !fromOwner
                  ? savedPromptWords(command.commandId)
                  : undefined;
              const typed =
                command.type === "send" &&
                !quoted &&
                !plan &&
                !agentText &&
                (fromOwner || savedWords !== undefined);
              const skillText =
                typed && command.type === "send"
                  ? messageSkillText(savedWords ?? operator?.text ?? command.text)
                  : "";
              // A command has to be the first of the saved words too, not only of the prompt.
              const mayCommand = typed && (savedWords === undefined || /^\s*\//.test(savedWords));
              const codexGoal =
                mayCommand &&
                command.type === "send" &&
                value.session.harness === "codex" &&
                /^\s*\/goal(?=\s|$)/.test(command.text) &&
                (savedWords === undefined || /^\s*\/goal(?=\s|$)/.test(savedWords));
              // `turnText` is what goes out: without a bycoda command, which is already replaced,
              // and with the plan instructions in front, after which no command runs.
              const nativeCommand = codexGoal
                ? "yes"
                : mayCommand
                  ? providerCommandFrom(turnText, value.session, savedCommands)
                  : "no";
              let handoffPromptPrepared = false;
              let prepareSendPolicy:
                | ((input: SendTurnInput) => SendTurnInput | Promise<SendTurnInput>)
                | undefined;
              // Read before the turn's own block lands after them.
              let handoffText: string | undefined;
              let handoffFrom: RemoteProvider | undefined;
              let fitHandoff: FitHandoff | undefined;
              if (command.type === "send" && command.contextReplay) {
                const context = [
                  ...new Set(
                    [value.session.pendingContextReplay, command.contextReplay].filter(Boolean),
                  ),
                ].join("\n\n");
                if (context.length > 24_000) throw new Error("Conversation context is too long");
                value = { ...value, session: { ...value.session, pendingContextReplay: context } };
              }
              const taskRequest =
                owner && command.type === "send" && !orchestrate
                  ? readOwnerTask(owner.text, {
                      plan: turnIntent === "plan",
                      attachments: attachments.length > 0,
                      cards: !!(command.noteCard || command.handoffCard || command.inboxCard),
                    })
                  : undefined;
              // Codex `/goal` takes cards as separate instructions. Elsewhere a card or a quote
              // would become the command's argument.
              if (
                command.type === "send" &&
                !orchestrate &&
                taskRequest === undefined &&
                nativeCommand !== "no" &&
                ((value.session.harness !== "codex" && (command.noteCard || command.inboxCard)) ||
                  extractChatCitations(command.text).citations.length > 0)
              )
                throw new HostDomainRefusalError(
                  "COMMAND_INVALID",
                  "validation",
                  false,
                  commandWithContextRefusal(),
                );
              if (owner && command.type === "send" && (orchestrate || taskRequest !== undefined)) {
                // No turn starts. The work, its row and the receipt commit together or not at all.
                const { session, projectId } = value;
                const request = taskRequest ?? owner.text;
                // Either this sees the deletion, or the deletion's later check sees the epic.
                if (this.deletingSessions.has(command.sessionId))
                  throw new HostDomainRefusalError(
                    "COMMAND_BUSY",
                    "conflict",
                    true,
                    "Session deletion is in progress",
                  );
                const workFiles = parseRemoteAttachments(attachments).map(
                  ({ browserAnnotation: _annotation, ...file }) => file,
                );
                const row = orchestrate
                  ? await runOwnerEpic(this.composeWork, {
                      store: this.store,
                      value,
                      messageId: owner.id,
                      blockId: command.commandId,
                      request,
                      attachments: workFiles,
                      cards: !!(command.noteCard || command.handoffCard || command.inboxCard),
                    })
                  : await runOwnerTask(this.composeWork, {
                      session,
                      projectId,
                      messageId: owner.id,
                      blockId: command.commandId,
                      request,
                      attachments: workFiles,
                    });
                const untitled =
                  !session.blocks.some((block) => !block.draft) &&
                  (!session.title ||
                    canReplaceSessionTitle(
                      session.title,
                      session.harness,
                      HARNESS_LABEL[session.harness],
                    ));
                const saved = await this.store.save(
                  {
                    ...value,
                    revision: value.revision + 1,
                    updatedAt: Date.now(),
                    session: {
                      ...session,
                      title: untitled ? titleFromPrompt(request, session.harness) : session.title,
                      blocks: [...session.blocks.filter((block) => block.id !== draft?.id), row],
                    },
                  },
                  { type: "command", command },
                );
                // No `runId`: the saved one belongs to an earlier turn. The mark says that nothing
                // is left to wait for or stop.
                const result = {
                  commandId: command.commandId,
                  sessionId: saved.session.id,
                  revision: saved.revision,
                  turn: "none" as const,
                  ...(saved.authorityGeneration === undefined
                    ? {}
                    : { authorityGeneration: saved.authorityGeneration }),
                } satisfies ContractReceipt;
                if (admission?.onAccepted) await admission.onAccepted(result);
                await this.store.recordReceipt(signature, result);
                return { receipt: result, saved };
              }
              const rewindReplay =
                command.type === "send" ? conversationReplayPrompt(value.session) : "";
              if (command.type === "send" && value.session.pendingSwitch) {
                const from = value.session.pendingSwitch.from;
                const brief = buildDeterministicHandoff(value.session, command.text);
                value = {
                  ...value,
                  session: appendNextHandoff(
                    { ...value.session, pendingSwitch: undefined },
                    from,
                    value.session.harness,
                    brief,
                  ),
                };
              }
              // The rows a handoff card adds do not make this a later turn.
              const firstTurn =
                command.type === "send" && !value.session.blocks.some((block) => !block.draft);
              const handoffCard = command.type === "send" ? command.handoffCard : undefined;
              const place = await originPlace(
                this.store,
                value,
                (handoffCard ?? secondOpinion)?.source,
              );
              if (handoffCard)
                value = { ...value, session: withHandoffCard(value.session, handoffCard, place) };
              if (secondOpinion) {
                value = {
                  ...value,
                  session: withOriginRow(
                    value.session,
                    secondOpinion.source,
                    "secondOpinion",
                    place,
                  ),
                };
                if (place && !handoffCard) turnText += `\n\n${ORIGIN_PLACE_NOTES[place]}`;
              }
              const runId = randomUUID();
              if (command.type === "send") {
                const handoff = pendingHandoff(value.session);
                handoffText = handoff?.text;
                handoffFrom = handoff?.from as RemoteProvider | undefined;
                if (handoffText) {
                  // A new conversation has no earlier messages to save or point the model at.
                  const history = handoffHistory(value.session);
                  const archive =
                    history.messages.length || history.retainedContext
                      ? await new HandoffHistoryStore(dirname(this.store.attachmentDir)).save(
                          history,
                        )
                      : undefined;
                  // Budget the actual outgoing request once. Skill bodies and runtime
                  // hints are model input too, but must not be added to the request twice.
                  const request = codexGoal ? command.text : withShellContext(shellRuns, turnText);
                  turnText =
                    !codexGoal &&
                    !quoted &&
                    (request.includes("bycoda-citation:") ||
                      /(^|\s)[/$][A-Za-z0-9][A-Za-z0-9_.:-]*(?=\s|$)/.test(request))
                      ? await prepareHostSkillPrompt(
                          request,
                          value.session.worktreeCwd ?? value.session.cwd,
                          undefined,
                          value.session.id,
                          value.session.harness,
                          skillText,
                        )
                      : projectChatCitationsForProvider(request);
                  handoffPromptPrepared = true;
                  // A handoff starts a new provider thread, so its hint is sent again.
                  const counted = await this.turnHint(value.session, true);
                  const hint = [counted.hint, counted.launchMemory].filter(Boolean).join("\n");
                  const body = [rewindReplay, turnText].filter(Boolean).join("\n\n");
                  const codex = value.session.harness === "codex";
                  // The same wrapper as `handoffBlock`, so the budget counts all of it.
                  const handoffEnvelope = previousContextBlock("");
                  const runtimeInstructions = [
                    hint,
                    codexGoal ? handoffEnvelope : "",
                    codexGoal ? withShellContext(shellRuns, context.join("\n\n")) : "",
                  ]
                    .filter(Boolean)
                    .join("\n\n");
                  // Machine restrictions are appended by the provider wrapper. Capture
                  // its trusted preparation so accounting and dispatch use them once.
                  prepareSendPolicy = provider.prepareSendPolicy?.();
                  const budgetInput: SendTurnInput = {
                    sessionId: value.session.id,
                    cwd: value.session.worktreeCwd ?? value.session.cwd,
                    model: value.session.model,
                    modelSettings: value.session.modelSettings,
                    runtimeMode: value.session.runtimeMode,
                    onEvent: () => {},
                    text: codexGoal
                      ? body
                      : handoffEnvelope +
                        (codex ? body : [hint, body].filter(Boolean).join("\n\n")),
                    skillText,
                    ...(codex && runtimeInstructions ? { runtimeInstructions } : {}),
                  };
                  const preparedBudget = await (prepareSendPolicy?.(budgetInput) ?? budgetInput);
                  const budgetRequest = [
                    preparedBudget.text,
                    preparedBudget.runtimeInstructions,
                    // Added to the request when it is sent; the list of files is too short to count.
                    owner && !codexGoal ? await this.messageReferences?.notes(owner.text) : "",
                    ...(codexGoal ? [] : [...context, inboxAskPrompt(value.session.inboxAsk, "")]),
                  ]
                    .filter(Boolean)
                    .join("\n\n");
                  // After a rewind, the replay already has the conversation. A client's own
                  // context may be something else, so with that the handoff stays complete.
                  const source =
                    rewindReplay && command.type === "send" && !command.contextReplay
                      ? { ...value.session, blocks: [] }
                      : value.session;
                  const brief = handoffText;
                  const pack = (request: string) =>
                    buildBudgetedHandoff(source, {
                      contextWindow: modelContextWindow(source.model, source.harness),
                      request,
                      brief,
                      historyPath: archive?.path,
                    });
                  const packet = pack(budgetRequest);
                  // Work item details take seconds to read, so never inside this transaction.
                  // The run reads them once and counts that same text here.
                  if (!codexGoal) {
                    const message = turnText;
                    fitHandoff = (details) => {
                      const fitted = pack(`${budgetRequest}\n\n${details}`);
                      return {
                        prompt: projectChatCitationsForProvider(
                          `${handoffBlock(fitted.text)}${message}`,
                        ),
                        notice: packet.notice ? undefined : fitted.notice,
                      };
                    };
                  }
                  handoffText = packet.text;
                  const consumed = holdHandoff(value.session, runId);
                  value = {
                    ...value,
                    session: packet.notice
                      ? {
                          ...consumed,
                          blocks: [
                            ...consumed.blocks,
                            {
                              id: randomUUID(),
                              role: "system",
                              notice: "info",
                              text: packet.notice,
                            },
                          ],
                        }
                      : consumed,
                  };
                }
              }
              await admitRunDuration(this.store, value.session.id, runId);
              const placeholderTitle =
                !value.session.title ||
                canReplaceSessionTitle(
                  value.session.title,
                  value.session.harness,
                  HARNESS_LABEL[value.session.harness],
                );
              // A handed-off conversation keeps the title of the one it continues. A second
              // opinion's request is not a title.
              const givenTitle = secondOpinion
                ? SECOND_OPINION_TITLE
                : (options.conversationStart?.title ?? handoffCard?.source?.title.trim());
              const titleText =
                command.type === "send"
                  ? command.text ||
                    handoffCard?.request ||
                    (command.inboxCard ? inboxCardTitle(command.inboxCard) : "")
                  : "";
              const model = resolveModel(value.session.harness, value.session.model);
              // A new turn answers the last usage limit, so its notice (and any
              // armed resume) must not outlive it.
              const { usageLimit: _answered, ...current } = value.session;
              value = {
                ...value,
                status: "running",
                runId,
                runActivity: { runId, lastActivityAt: Date.now() },
                session: {
                  ...current,
                  busy: true,
                  pendingQuestion: undefined,
                  submittedQuestions: undefined,
                  title:
                    firstTurn && placeholderTitle
                      ? givenTitle
                        ? (options.conversationStart?.title ??
                          formatSessionTitle(value.session.harness, givenTitle))
                        : titleFromPrompt(titleText, value.session.harness, attachments)
                      : value.session.title,
                  blocks: [
                    ...value.session.blocks
                      // Only the draft this message sends goes. Any other stays until it is sent
                      // or removed.
                      .filter((block) => block.id !== draft?.id)
                      .map((block) =>
                        block === plan
                          ? {
                              ...block,
                              text: approvedPlanText ?? block.text,
                              plan: {
                                ...(block.plan ?? { status: "ready" as const }),
                                status: "building" as const,
                                approvedText: approvedPlanText ?? block.text,
                                ...(approvedPlanText !== block.text
                                  ? {
                                      originalText: block.plan?.originalText ?? block.text,
                                      edited: true,
                                    }
                                  : {}),
                              },
                            }
                          : block,
                      ),
                    {
                      id: command.commandId,
                      role: "user",
                      ...(this.messageAuthors.getStore()
                        ? { author: this.messageAuthors.getStore() }
                        : {}),
                      ...(owner && owner.id !== command.commandId
                        ? { ownerMessageId: owner.id }
                        : {}),
                      // Without other proof, text that the Host quotes for the owner and its own
                      // fixed resume text are no agent's. Known agent text always keeps the mark.
                      ...(command.type === "send" &&
                      (agentText || (!fromOwner && !quoted && !resumePromptKind(command.text)))
                        ? { agentText: true as const }
                        : {}),
                      text: command.type === "compact" ? "/compact" : command.text,
                      // The mode this turn ran in, so the transcript and a failed-turn Retry
                      // on desktop and the phone send it again as a plan turn.
                      ...(turnIntent === "plan" ? { intent: "plan" as const } : {}),
                      ...(secondOpinion
                        ? { secondOpinion: shownSecondOpinion(secondOpinion) }
                        : {}),
                      ...(handoffCard
                        ? { secondOpinion: sentHandoffMeta(handoffCard, value.session.harness) }
                        : {}),
                      ...(command.type === "send" && command.noteCard
                        ? { noteCard: noteContextMeta(command.noteCard) }
                        : {}),
                      ...(command.type === "send" && command.inboxCard
                        ? { inboxCard: command.inboxCard }
                        : {}),
                      ...(ciContext ? { ciContext } : {}),
                      ...(attachments.length ? { attachments } : {}),
                      startedAt: Date.now(),
                      turnModel: {
                        harness: value.session.harness,
                        id: value.session.model,
                        name:
                          model.id === value.session.model
                            ? model.name
                            : humanizeModelId(value.session.model),
                      },
                    },
                  ],
                },
              };
              effect = async (saved) =>
                this.sessionScope(saved.session.id, async () => {
                  await this.store.assertAuthority(saved.session.id, saved.authorityGeneration);
                  const current = await this.store.session(saved.session.id);
                  if (
                    this.closing ||
                    current.runId !== saved.runId ||
                    current.status !== "running" ||
                    current.authorityGeneration !== saved.authorityGeneration ||
                    // The Operator limit was checked against this access.
                    current.session.runtimeMode !== saved.session.runtimeMode
                  )
                    throw new Error("Accepted provider turn changed before dispatch");
                  const pending = this.dispatching.get(saved.session.id);
                  if (pending && pending.runId === saved.runId && pending.stopped)
                    throw new Error("The turn was stopped before it started");
                  // Naming can commit after acceptance but before this callback.
                  // Seed the same accepted run from its current revision while holding
                  // both owners; nothing may interleave before run installs live state.
                  const earlier = handoffBlock(handoffText);
                  // Install synchronously while the owners are held, but let the
                  // provider's async lifetime start outside this short SQL scope.
                  this.store.db.outsideScope(() => {
                    if (additionalDirs) setSessionAdditionalDirs(command.sessionId, additionalDirs);
                    beginOperatorRun(this.store, command.sessionId, current.runId, !!operator);
                    // Codex parses /goal only as the first token; context travels separately.
                    this.run(
                      current,
                      command.type === "compact"
                        ? null
                        : codexGoal
                          ? command.text
                          : handoffPromptPrepared
                            ? `${earlier}${turnText}`
                            : withShellContext(shellRuns, `${earlier}${turnText}`),
                      // An Orchestrator message never reaches a run.
                      turnIntent === "orchestrate" ? undefined : turnIntent,
                      attachments,
                      resumeAtReset,
                      handoffFrom,
                      rewindReplay,
                      codexGoal
                        ? withShellContext(shellRuns, `${earlier}${context.join("\n\n")}`).trim()
                        : "",
                      command.commandId,
                      handoffPromptPrepared || quoted,
                      prepareSendPolicy,
                      owner,
                      codexGoal ? [] : context,
                      skillText,
                      fitHandoff,
                      nativeCommand,
                    );
                    if (firstTurn && command.type === "send") {
                      const cleanedTitleText =
                        stripAttachmentTokens(titleText, attachments).trim() || titleText;
                      this.generateFirstTurnNames(
                        current,
                        cleanedTitleText,
                        placeholderTitle && !givenTitle,
                      );
                    }
                  });
                });
            } else {
              // An owner's steer whose turn ended or is ending: it is queued as an ordinary row.
              let late = false;
              if (value.runId !== command.runId || value.status !== "running") {
                if (command.type === "cancel" && options.ownerClient) {
                  // The run this owner's Stop names has ended (or a newer one replaced it): a
                  // definite answer, not an unknown outcome. There is nothing to stop and the
                  // newer run is never touched. The session is not rewritten, so it keeps its
                  // place. Other callers are refused below: they would report it as stopped.
                  const result = {
                    commandId: command.commandId,
                    sessionId: value.session.id,
                    revision: value.revision,
                    ...(value.authorityGeneration === undefined
                      ? {}
                      : { authorityGeneration: value.authorityGeneration }),
                  };
                  if (admission?.onAccepted) await admission.onAccepted(result);
                  await this.store.recordReceipt(signature, result);
                  return { receipt: result, saved: value };
                }
                if (command.type !== "steer")
                  throw new Error("This request belongs to a finished or replaced turn");
                // An owner's steer that lost the race with the end of its turn runs from the
                // queue, never in the turn that replaced it. After a Stop it is refused.
                late = !!options.ownerClient && !isStoppedConversation(value.status, value.session);
                if (!late)
                  throw new HostDomainRefusalError(
                    "CONTEXT_CHANGED",
                    "conflict",
                    true,
                    "This request belongs to a finished or replaced turn",
                  );
              }
              if (command.type === "cancel") {
                const original = this.running.get(command.sessionId);
                const cancel = provider.cancel;
                // Freeze the transcript at Stop. Keep the run occupied until its writer exits.
                value = {
                  ...value,
                  session: { ...stopStreaming(value.session), busy: value.session.busy },
                };
                effect = () => {
                  if (original && original.runId === command.runId) original.cancelled = true;
                  if (original?.runId === command.runId && original.hostRun)
                    this.runWriters.closeAdmission(original.hostRun);
                  let cancellation: Promise<void>;
                  try {
                    cancellation = Promise.resolve(
                      original?.runId === command.runId && original.operationContext
                        ? cancel.call(provider, command.sessionId, original.operationContext)
                        : cancel.call(provider, command.sessionId),
                    );
                  } catch (error) {
                    cancellation = Promise.reject(error);
                  }
                  const controlled = cancellation.catch(async (error) => {
                    // No owned turn is not permission to discover/stop a replacement later.
                    if (
                      !original ||
                      original.runId !== command.runId ||
                      (this.running.get(command.sessionId) !== original && !original.cleanup)
                    )
                      throw error;
                    await this.store.assertAuthority(
                      command.sessionId,
                      command.authorityGeneration,
                    );
                    await this.stopOriginalTurn(command.sessionId, original);
                  });
                  if (original && original.runId === command.runId) {
                    // A blocked send may need its child to exit before it can return.
                    // Start the same cleanup the finalizer joins, after dispatching cancel.
                    if (this.running.get(command.sessionId) === original) {
                      if (original.providerEntered)
                        void this.stopOriginalTurn(command.sessionId, original).catch((error) =>
                          original.activity?.recordFailure(error),
                        );
                      this.stopTurnChildren(command.sessionId, original);
                    }
                    const prior = original.controls;
                    original.controls = Promise.allSettled([prior, controlled]).then((results) => {
                      const errors = results.flatMap((result) =>
                        result.status === "rejected" ? [result.reason] : [],
                      );
                      if (errors.length)
                        throw new AggregateError(errors, "Original provider control failed");
                    });
                    void original.controls.catch((error) =>
                      original.activity?.recordFailure(error),
                    );
                  }
                  void controlled.catch((error) =>
                    console.error("Original provider cancel remains unconfirmed:", error),
                  );
                };
              } else if (command.type === "stopItem") {
                const active = this.running.get(command.sessionId);
                if (!provider.stopItem)
                  throw new Error("This provider cannot stop an individual task");
                if (!active || active.runId !== command.runId || active.cancelled || active.ending)
                  throw new Error("Only an active host-owned turn can stop an individual task");
                const targetingOne = command.blockId !== undefined || command.callId !== undefined;
                if (targetingOne) {
                  const block = value.session.blocks.find((entry) => entry.id === command.blockId);
                  if (
                    !isStoppableRunningItem(block) ||
                    block!.tool?.callId !== command.callId ||
                    active.priorBlockIds.has(block!.id) ||
                    value.session.blocks.filter((entry) => entry.tool?.callId === command.callId)
                      .length !== 1
                  )
                    throw new Error("This subagent changed or is no longer running");
                }
                effect = () => {
                  void active.ready
                    .then(async () => {
                      if (
                        this.running.get(command.sessionId) !== active ||
                        active.cancelled ||
                        active.ending
                      )
                        return;
                      await this.flush(command.sessionId);
                      const current = await this.store.session(command.sessionId);
                      if (current.runId !== command.runId) return;
                      if (targetingOne) {
                        const target = current.session.blocks.find(
                          (entry) => entry.id === command.blockId,
                        );
                        if (
                          !isStoppableRunningItem(target) ||
                          target!.tool?.callId !== command.callId
                        )
                          return;
                      }
                      await this.store.assertAuthority(
                        command.sessionId,
                        command.authorityGeneration,
                      );
                      await provider.stopItem!(
                        command.sessionId,
                        command.callId,
                        active.operationContext,
                      );
                    })
                    .catch((reason) => {
                      if (this.running.get(command.sessionId) === active)
                        this.event(command.sessionId, command.runId, {
                          type: "status",
                          text: `Could not confirm the background stop request. Inspect its current status before taking further action: ${String(reason)}`,
                        });
                    });
                };
              } else if (command.type === "steer") {
                assertModelProvider(value.session.harness, value.session.model);
                if (!provider.steer)
                  throw new HostDomainRefusalError(
                    "COMMAND_INVALID",
                    "validation",
                    false,
                    "This provider cannot steer an active turn",
                  );
                const active = late ? undefined : this.running.get(command.sessionId);
                if (active?.ending && !active.cancelled && options.ownerClient) late = true;
                // A turn that was accepted but has not installed its run yet is still starting.
                if (!late && (active ? active.cancelled || active.ending : this.closing))
                  throw new HostDomainRefusalError(
                    "CONTEXT_CHANGED",
                    "conflict",
                    true,
                    "This turn was stopped",
                  );
                if (!this.steerQueue) throw new Error("This Host cannot queue a steer");
                // Fail now, before the message is accepted, on a file that is not there.
                await resolveAttachments(this.store, command.attachments ?? []);
                const author = this.messageAuthors.getStore();
                // A `/task` or `/operator` never joins a turn: it waits as an ordinary row. A
                // command that is refused stays with its sender.
                if (
                  options.ownerClient &&
                  !options.agentText &&
                  !author &&
                  (!command.queued ||
                    (await this.steerQueue.rowSource(command.sessionId, command.queued.id))
                      .owner) &&
                  ((this.operatorOn && isOperatorMessage(command.text)) ||
                    readOwnerTask(command.text, {
                      plan: false,
                      attachments: !!command.attachments?.length,
                      cards: false,
                    }) !== undefined)
                )
                  late = true;
                // The Host owns the message from here on: a durable queue row that steers this
                // run as soon as it can take it. Only an owner's client may have it run next from
                // the queue; any other steer (delegation, the assistant, Work) is run-only, because
                // a queue turn would start work its sender never admitted.
                if (command.queued) {
                  if (!options.ownerClient)
                    throw new HostDomainRefusalError(
                      "COMMAND_INVALID",
                      "validation",
                      false,
                      "Only an owner's client can steer a queued message",
                    );
                  // Its turn is over: the row stays queued, in its place.
                  if (!late)
                    await this.steerQueue.markSteer(
                      command.sessionId,
                      command.queued.id,
                      command.runId,
                    );
                } else
                  await this.steerQueue.park(
                    command.sessionId,
                    late ? undefined : command.runId,
                    {
                      id: command.commandId,
                      text: command.text,
                      attachments: command.attachments ?? [],
                      ...(command.authorityGeneration === undefined
                        ? {}
                        : { authorityGeneration: command.authorityGeneration }),
                      ...(author ? { author } : {}),
                    },
                    { runOnly: !options.ownerClient, agentText: options.agentText },
                  );
                // Registered only once the transaction is committed: a rollback leaves no trace.
                if (!late) {
                  steerWait = {
                    runId: command.runId,
                    rowId: command.queued?.id ?? command.commandId,
                  };
                  effect = () => this.kickSteers(command.sessionId);
                }
              } else if (command.type === "approve") {
                const pending = value.session.blocks.filter(
                  (block) =>
                    block.approval?.requestId === command.requestId && !block.approval.decided,
                );
                if (pending.length !== 1)
                  throw new Error("Approval is already resolved or ambiguous");
                const occurrenceId = command.approvalOccurrenceId;
                if (
                  !isApprovalOccurrenceId(occurrenceId) ||
                  pending[0].approval?.occurrenceId !== occurrenceId
                )
                  throw new Error("This approval request changed. Refresh it before responding.");
                const active = this.running.get(command.sessionId);
                const liveOwner = this.live.get(command.sessionId);
                if (
                  !active ||
                  active.runId !== command.runId ||
                  active.cancelled ||
                  active.ending ||
                  !liveOwner
                )
                  throw new Error("This request belongs to a finished or replaced turn");
                const grantOwner =
                  active.approvalCwd && sessionApprovalOwner(value, active.approvalCwd);
                if (
                  command.allowForSession &&
                  (!grantOwner || !active.grantableApprovals?.has(occurrenceId))
                )
                  throw new Error("This request cannot be allowed for the session");
                const blockId = pending[0].id;
                const authorityGeneration = value.authorityGeneration;
                value = {
                  ...value,
                  session: applyHarnessEvent(value.session, {
                    type: "approval.resolved",
                    requestId: command.requestId,
                    occurrenceId,
                    decision: command.decision,
                  }),
                };
                effect = async () => {
                  if (command.decision === "allow" && active.filePreparation) {
                    await active.filePreparation;
                    await this.store.assertAuthority(command.sessionId, authorityGeneration);
                  }
                  const current = this.live.get(command.sessionId);
                  const requests = current?.value.session.blocks.filter(
                    (block) =>
                      block.id === blockId && block.approval?.requestId === command.requestId,
                  );
                  if (
                    this.running.get(command.sessionId) !== active ||
                    active.cancelled ||
                    active.ending ||
                    current !== liveOwner ||
                    current.value.runId !== command.runId ||
                    current.value.status !== "running" ||
                    current.value.authorityGeneration !== authorityGeneration ||
                    this.provider(current.value.session.harness) !== provider ||
                    requests?.length !== 1 ||
                    requests[0].approval?.occurrenceId !== occurrenceId ||
                    requests[0].approval?.decided !== command.decision ||
                    current.value.session.blocks.some(
                      (block) =>
                        block.approval?.requestId === command.requestId && !block.approval.decided,
                    )
                  )
                    throw new Error(
                      "The original approval source changed before provider dispatch",
                    );
                  if (
                    command.allowForSession &&
                    (!active.approvalCwd ||
                      grantOwner !== sessionApprovalOwner(current.value, active.approvalCwd) ||
                      !active.grantableApprovals?.has(occurrenceId))
                  )
                    throw new Error(
                      "The original session grant scope changed before provider dispatch",
                    );
                  // No await between the final original-source guard and the callback.
                  const answered = provider.approve(
                    command.sessionId,
                    command.requestId,
                    command.decision,
                    occurrenceId,
                    ...(command.allowForSession ? ([CLAUDE_WORKSPACE_GLOB] as const) : []),
                  );
                  active.grantableApprovals?.delete(occurrenceId);
                  if (command.allowForSession && grantOwner && answered === true)
                    this.sessionApprovalGrants.allow(
                      command.sessionId,
                      grantOwner,
                      CLAUDE_WORKSPACE_GLOB,
                      occurrenceId,
                    );
                };
              } else {
                if (value.session.pendingQuestion?.requestId !== command.requestId)
                  throw new Error("Question is already resolved");
                const resolvingOwner = this.live.get(command.sessionId);
                const resolvingToken = hostQuestionToken(value);
                let answerReply = command.reply;
                if (command.reply.kind === "answered" && command.reply.attachments) {
                  const attachments = await resolveAuthorizedQuestionAttachments(
                    this.store,
                    value.session.pendingQuestion.questions,
                    command.reply.attachments,
                    validateQuestionAttachments,
                  );
                  answerReply = { ...command.reply, attachments };
                  if (
                    this.live.get(command.sessionId) !== resolvingOwner ||
                    !resolvingOwner ||
                    resolvingOwner.value.session.pendingQuestion?.requestId !== command.requestId ||
                    hostQuestionToken(resolvingOwner.value) !== resolvingToken
                  )
                    throw new Error("Question changed while resolving attachments");
                }
                if (
                  ["sending", "queued", "unknown"].includes(
                    value.session.pendingQuestion.delivery ?? "",
                  )
                )
                  throw new Error("Question answer is already pending delivery");
                const questionToken = hostQuestionToken(value),
                  liveOwner = this.live.get(command.sessionId),
                  active = this.running.get(command.sessionId),
                  author = this.messageAuthors.getStore(),
                  // The command service sets `ownerClient` for every caller, so it proves nothing alone.
                  fromAgent = !!author || !options.ownerClient || options.agentText === true;
                if (
                  !active ||
                  active.runId !== command.runId ||
                  active.cancelled ||
                  active.ending ||
                  !liveOwner
                )
                  throw new Error("This question belongs to a finished or replaced turn");
                value = {
                  ...value,
                  // Saved with the question, so its message keeps it however late it is confirmed.
                  session: setQuestionAnswerSource(
                    applyHarnessEvent(value.session, {
                      type: "question.updated",
                      requestId: command.requestId,
                      delivery: "sending",
                    }),
                    command.requestId,
                    fromAgent,
                  ),
                };
                effect = () => {
                  const current = this.live.get(command.sessionId);
                  if (
                    this.running.get(command.sessionId) !== active ||
                    active.cancelled ||
                    active.ending ||
                    current !== liveOwner ||
                    current.value.runId !== command.runId ||
                    current.value.authorityGeneration !== value.authorityGeneration ||
                    this.provider(current.value.session.harness) !== provider ||
                    current.value.session.pendingQuestion?.requestId !== command.requestId ||
                    (questionToken !== undefined &&
                      hostQuestionToken(current.value) !== questionToken)
                  )
                    throw new Error(
                      "The original question source changed before provider dispatch",
                    );
                  if (author && questionToken && answerReply.kind === "answered")
                    this.questionReplyAuthors.set(command.sessionId, {
                      runId: command.runId,
                      token: questionToken,
                      reply: structuredClone(answerReply),
                      author: structuredClone(author),
                    });
                  if (fromAgent) endOperatorRun(this.store, command.sessionId);
                  try {
                    provider.answer(
                      command.sessionId,
                      command.requestId,
                      answerReply,
                      ...(fromAgent ? [] : [true]),
                    );
                  } catch {
                    this.event(command.sessionId, command.runId, {
                      type: "question.updated",
                      requestId: command.requestId,
                      delivery: "unknown",
                      error:
                        "Answer delivery could not be confirmed. Check the connection before continuing.",
                    });
                  }
                };
              }
            }
          }
          const saved = await this.store.save(
            {
              ...value,
              revision: value.revision + 1,
              // Creation already initialized both timestamps from the same clock read.
              updatedAt: command.type === "create" ? value.updatedAt : Date.now(),
            },
            { type: "command", command },
          );
          const result = {
            commandId: command.commandId,
            sessionId: saved.session.id,
            revision: saved.revision,
            ...(saved.authorityGeneration === undefined
              ? {}
              : { authorityGeneration: saved.authorityGeneration }),
            ...((command.type === "send" || command.type === "compact") && saved.runId
              ? { runId: saved.runId }
              : {}),
          };
          if (admission?.onAccepted) await admission.onAccepted(result);
          await this.store.recordReceipt(signature, result);
          return { receipt: result, saved };
        }, "critical");
        if (command.type === "cancel") {
          const active = this.running.get(saved.session.id);
          const pending = this.dispatching.get(saved.session.id);
          if (active?.runId === command.runId) active.cancelled = true;
          // Still dispatching (the session key is held here, so it cannot start meanwhile):
          // the provider has nothing to stop yet, so the dispatch must not start the turn.
          else if (!active && pending && pending.runId === command.runId) pending.stopped = true;
        }
        if (steerWait) {
          this.parkedRuns.set(saved.session.id, steerWait.runId);
          if (admission)
            this.steerAdmissions.set(steerWait.rowId, { runId: steerWait.runId, admission });
        }
        const live = this.live.get(saved.session.id);
        if (live) live.value = saved;
        if (command.type === "configure" && !delegationOnlyConfigure)
          this.sessionApprovalGrants.end(saved.session.id);
        // A receipt means durable host acceptance, not provider completion.
        if (effect) {
          const dispatch = async () => {
            try {
              await this.store.assertAuthority(saved.session.id, saved.authorityGeneration);
              if (admission && !stopping)
                await admission.check({
                  phase: "provider",
                  sessionId: saved.session.id,
                  runId: saved.runId,
                });
              if (!stopping) await this.checkProviderSchedule(saved.session.id, saved.runId);
              await this.commandAdmissions.run(admission, () => effect!(saved));
            } catch (error) {
              await this.settleUnstarted(saved.session.id, saved.runId);
              throw error;
            }
          };
          this.store.afterCommit(() =>
            command.type === "send" || command.type === "compact" || command.type === "steer"
              ? this.trackDispatch(saved.session.id, saved.runId, dispatch)
              : dispatch(),
          );
        }
        return receipt;
      },
    );
    if (!contextual || !("workspace" in contextual) || !contextual.workspace) return accepted;
    // The rollback left a worktree no conversation uses. Release checks that again itself.
    return accepted.catch((error: unknown) => {
      if (!this.closing)
        this.releaseContextualWorkspace(String((raw as { commandId: unknown }).commandId));
      throw error;
    });
  }

  /** Registers an accepted turn's dispatch so waitForRun can wait for it to start. */
  private trackDispatch(
    sessionId: string,
    runId: string | undefined,
    dispatch: () => Promise<void>,
  ): Promise<void> {
    const work = dispatch();
    const entry: DispatchingRun = {
      runId,
      settled: work.then(
        () => {},
        () => {},
      ),
    };
    this.dispatching.set(sessionId, entry);
    void entry.settled
      .then(() => {
        if (this.dispatching.get(sessionId) === entry) this.dispatching.delete(sessionId);
      })
      .catch((error) => console.error("Could not clear a settled dispatch:", error));
    return work.catch(async (error) => {
      if (this.dispatching.get(sessionId) === entry) this.dispatching.delete(sessionId);
      await this.settleUnstarted(sessionId, runId, entry.stopped);
      throw error;
    });
  }

  /**
   * An accepted send whose dispatch failed must not stay "running" with no active run.
   * `stopped`: a Stop reached it before it started, so it settles as stopped by the user.
   */
  private async settleUnstarted(
    id: string,
    runId: string | undefined,
    stopped = false,
  ): Promise<void> {
    if (!runId) return;
    try {
      await this.store.db.outsideScope(() =>
        this.sessionScope(
          id,
          async () => {
            if (this.hasActiveRun(id)) return;
            const latest = await this.store.session(id);
            if (latest.runId !== runId || latest.status !== "running") return;
            this.live.delete(id);
            this.activeProgressClaims.delete(id);
            if (stopped) {
              const settled = this.settled(
                latest,
                "idle",
                "Stopped by you.",
                Date.now(),
                "interrupt",
                true,
              );
              await this.save(
                { ...settled, session: markConversationTurnStopped(settled.session) },
                { type: "interrupted", reason: "stopped before start" },
              );
              return;
            }
            await this.save(
              this.settled(
                latest,
                "interrupted",
                "Interrupted: the turn could not start. Send it again.",
                Date.now(),
                "error",
              ),
              { type: "interrupted", reason: "could not start" },
            );
          },
          true,
        ),
      );
      // Steers that waited for this run stay queued; the failed start holds the queue.
      if (!this.hasActiveRun(id) && (await this.releaseSteers(id, runId)))
        await this.onSettled?.(
          id,
          stopped
            ? { interrupted: true, reason: "Stopped by you." }
            : { error: "Interrupted: the turn could not start." },
        );
      // A subagent that never started no longer holds its parent's queue.
      else this.onUnblocked?.();
    } catch (error) {
      console.warn("Could not settle a turn whose dispatch failed:", error);
    }
  }

  /** /clear uses the existing send transport but never dispatches a model turn. */
  async clearConversation(raw: unknown): Promise<CommandReceipt> {
    await this.ready;
    this.store.db.assertWriteAdmission();
    if (this.closing) throw new Error("Host is stopping");
    const command = parseCommand(raw);
    if (command.type !== "create")
      await this.store.assertAuthority(command.sessionId, command.authorityGeneration);
    if (
      command.type !== "send" ||
      !isClearSessionCommand(command.text) ||
      command.attachments?.length
    )
      throw new Error("Invalid clear command");
    const signature = createHash("sha256").update(JSON.stringify(command)).digest("hex");
    const previous = await this.store.receipt(command.commandId, signature);
    if (previous) return previous;
    if (this.rewinding.has(command.sessionId))
      throw new Error("A conversation change is in progress");
    this.rewinding.add(command.sessionId);
    try {
      await this.flush(command.sessionId);
      const initial = await this.store.session(command.sessionId);
      // A new epic adds a row, so the revision check in the commit below covers a later one.
      await assertNoOpenOwnerEpic(this.store, command.sessionId);
      await this.managedWorkspace(initial);
      if (
        initial.status === "running" ||
        this.running.has(command.sessionId) ||
        !canClearConversation(initial.session)
      )
        throw new Error(
          "Stop the current turn and resolve pending messages before clearing the conversation",
        );
      await this.store.assertAuthority(command.sessionId, command.authorityGeneration);
      await this.provider(initial.session.harness).stop(command.sessionId);
      if (
        initial.session.pendingSwitch &&
        initial.session.pendingSwitch.from !== initial.session.harness
      )
        await this.provider(initial.session.pendingSwitch.from).stop(command.sessionId);
      return await this.store.transaction(async () => {
        const latest = await this.store.session(command.sessionId);
        if (latest.revision !== initial.revision)
          throw new Error("The conversation changed while clearing");
        const saved = await this.save(
          { ...latest, session: clearConversation(latest.session), status: "idle" },
          { type: "conversation.cleared", commandId: command.commandId },
        );
        this.sessionApprovalGrants.end(command.sessionId);
        const live = this.live.get(command.sessionId);
        if (live) live.value = saved;
        const receipt = {
          commandId: command.commandId,
          sessionId: command.sessionId,
          revision: saved.revision,
          ...(saved.authorityGeneration === undefined
            ? {}
            : { authorityGeneration: saved.authorityGeneration }),
        };
        await this.store.recordReceipt(signature, receipt);
        return receipt;
      }, "critical");
    } finally {
      this.rewinding.delete(command.sessionId);
      this.onUnblocked?.();
    }
  }

  /** Stop the provider binding before atomically committing a rewind. */
  async rewind(raw: unknown): Promise<CommandReceipt> {
    await this.ready;
    this.store.db.assertWriteAdmission();
    if (this.closing) throw new Error("Host is stopping");
    const command = parseCommand(raw);
    if (command.type !== "create")
      await this.store.assertAuthority(command.sessionId, command.authorityGeneration);
    if (command.type !== "rewind") throw new Error("Invalid rewind command");
    const signature = createHash("sha256").update(JSON.stringify(command)).digest("hex");
    const previous = await this.store.receipt(command.commandId, signature);
    if (previous) return previous;
    if (this.rewinding.has(command.sessionId))
      throw new Error("Another conversation change is in progress");
    this.rewinding.add(command.sessionId);
    let nativeRewindApplied = false;
    let nativeProvider: HostProvider | undefined;
    try {
      await this.flush(command.sessionId);
      const initial = await this.store.session(command.sessionId);
      // A new epic adds a row, so the revision check in the commit below covers a later one.
      await assertNoOpenOwnerEpic(this.store, command.sessionId);
      const workspace = await this.managedWorkspace(initial);
      const exactGitRewind = await this.exactGitRewindEnabled();
      if (workspace && exactGitRewind)
        throw new Error(
          "Managed workspaces require sessions.rewind.plan/apply; preview the Git rewind first",
        );
      if (command.expectedRevision !== undefined && initial.revision !== command.expectedRevision)
        throw new Error("The conversation changed; refresh before rewinding");
      if (initial.status === "running" || this.running.has(command.sessionId))
        throw new Error("Stop the current turn before rewinding the conversation");
      if (!canRewindConversation(initial.session, command.blockId))
        throw new Error("This conversation cannot be rewound at the selected message");
      const revision = initial.revision;
      const provider = this.provider(initial.session.harness);
      nativeProvider = provider;
      const strategy = conversationRewindStrategy(
        initial.session,
        command.blockId,
        // Provider rewind APIs may restore files (for example OpenCode revert).
        // Lightweight managed rewind is explicitly transcript-only, even if a
        // persisted snapshot is missing its managed-workspace metadata.
        exactGitRewind && !workspace && !!provider.rewind && !!initial.session.providerSessionId,
        !!workspace,
      );
      let nativeProviderSessionId: string | undefined;
      await this.store.assertAuthority(command.sessionId, command.authorityGeneration);
      // The removed turns may have carried the runtime hint; resend it next turn.
      forgetRuntimeHint(command.sessionId);
      if (strategy.preserveProviderBinding && provider.rewind) {
        const rewindInput: Parameters<NonNullable<typeof provider.rewind>>[0] = {
          sessionId: command.sessionId,
          cwd: initial.session.cwd ?? "",
          model: initial.session.model,
          modelSettings: initial.session.modelSettings,
          delegateHistoryDirectory: await privateDelegateDirectory(
            initial.session,
            dirname(this.store.attachmentDir),
          ),
          providerAccountId: initial.session.providerAccountId,
          runtimeMode: initial.session.runtimeMode,
          providerTurnId: strategy.providerTurnId,
          // Native providers can emit a new binding (Pi/OMP fork to a child).
          // Capture that id while keeping all transcript events out of the host
          // until the archive and block removal commit together.
          onEvent: (event) => {
            if (event.type === "session.providerBound")
              nativeProviderSessionId = event.providerSessionId;
          },
        };
        const preparedRewind = await (provider.prepareOperationPolicy?.(rewindInput) ??
          rewindInput);
        const preparedState = await this.store.session(command.sessionId);
        if (
          preparedState.revision !== revision ||
          preparedState.status === "running" ||
          this.running.has(command.sessionId)
        )
          throw new Error("The conversation changed while rewind was preparing");
        await this.store.assertAuthority(command.sessionId, command.authorityGeneration);
        if (this.closing) throw new Error("Host is stopping");
        await this.withProviderRun(initial, async (operationContext) => {
          Object.assign(preparedRewind, { operationContext });
          return provider.rewind!(preparedRewind);
        });
        nativeRewindApplied = true;
      } else {
        // Fresh-session replay prevents all providers from reusing the old id.
        await provider.stop(command.sessionId);
      }
      const current = await this.store.session(command.sessionId);
      if (
        current.revision !== revision ||
        current.status === "running" ||
        this.running.has(command.sessionId)
      )
        throw new Error("The conversation changed while rewind was preparing");
      if (!canRewindConversation(current.session, command.blockId))
        throw new Error("This conversation cannot be rewound at the selected message");
      const rewound = rewindConversationBeforeMessage(
        current.session,
        strategy.blockId,
        Date.now(),
        { preserveProviderBinding: strategy.preserveProviderBinding },
      );
      if (rewound === current.session) throw new Error("This conversation cannot be rewound");
      if (strategy.preserveProviderBinding && nativeProviderSessionId)
        rewound.providerSessionId = nativeProviderSessionId;
      const { receipt, saved } = await this.store.transaction(async () => {
        const latest = await this.store.session(command.sessionId);
        if (latest.revision !== revision || latest.status === "running")
          throw new Error("The conversation changed while rewind was preparing");
        const value = await this.store.save(
          { ...latest, session: rewound, revision: latest.revision + 1, updatedAt: Date.now() },
          { type: "conversation.rewound", commandId: command.commandId, blockId: command.blockId },
        );
        // In this commit, so a refused rewind never holds them. A message queued meanwhile stops
        // it. The provider may have rewound already, so this is not a "nothing happened" refusal.
        if (this.steerQueue && !(await this.steerQueue.holdReports(command.sessionId)))
          throw new Error("The queue changed while rewind was preparing");
        const receipt = {
          commandId: command.commandId,
          sessionId: value.session.id,
          revision: value.revision,
          ...(value.authorityGeneration === undefined
            ? {}
            : { authorityGeneration: value.authorityGeneration }),
        };
        await this.store.recordReceipt(signature, receipt);
        return { receipt, saved: value };
      }, "critical");
      const live = this.live.get(saved.session.id);
      if (live) live.value = saved;
      await this.checkpoints
        .forgetFilesFromMessage(saved.session.id, saved.session.cwd, strategy.blockId)
        .catch((error) => console.warn("Rewound file history retirement failed", error));
      return receipt;
    } catch (error) {
      // If the provider mutated successfully but the durable transcript commit
      // failed, invalidate the now-stale native binding and replay the intact
      // visible transcript on the next send. Never archive/remove messages here.
      if (error instanceof HostAuthorityFenceError) throw error;
      if (nativeRewindApplied && nativeProvider) {
        try {
          await nativeProvider.stop(command.sessionId);
        } catch {
          // The fresh-session binding is still cleared durably below.
        }
        try {
          await this.sessionScope(command.sessionId, async () => {
            const latest = await this.store.session(command.sessionId);
            const replay = buildConversationReplay(latest.session.blocks);
            const saved = await this.save(
              {
                ...latest,
                session: {
                  ...latest.session,
                  providerSessionId: undefined,
                  pendingContextReplay: replay || undefined,
                },
              },
              { type: "conversation.rewindRecovery", commandId: command.commandId },
            );
            const live = this.live.get(command.sessionId);
            if (live) live.value = saved;
          });
        } catch {
          // Keep the original rewind error; no transcript mutation was committed.
        }
      }
      throw error;
    } finally {
      this.rewinding.delete(command.sessionId);
      this.onUnblocked?.();
    }
  }

  /**
   * Returns the active run and session when only background commands hold the turn open and the
   * provider can take a steer, so the Host queue drainer can steer a waiting follow-up into it.
   */
  async backgroundSteerRun(id: string): Promise<{ runId: string; session: Session } | undefined> {
    const active = this.running.get(id);
    if (
      !active ||
      active.cancelled ||
      active.ending ||
      !active.provider.steer ||
      this.rewinding.has(id)
    )
      return undefined;
    const session = this.live.get(id)?.value.session ?? (await this.store.session(id)).session;
    if (
      !isBackgroundOnly(true, session.backgroundTasks, session.backgroundAgents) ||
      session.usageLimit ||
      session.pendingQuestion
    )
      return undefined;
    return { runId: active.runId, session };
  }

  /** Marks an existing queued row to steer the active run and wakes steer promotion. */
  async steerQueuedRow(id: string, runId: string, rowId: string): Promise<boolean> {
    const active = this.running.get(id);
    if (
      !active ||
      active.runId !== runId ||
      active.cancelled ||
      active.ending ||
      !active.provider.steer ||
      !this.steerQueue
    )
      return false;
    await this.steerQueue.markSteer(id, rowId, runId);
    this.parkedRuns.set(id, runId);
    this.kickSteers(id);
    return true;
  }

  /** Wakes the promotion of steers waiting for this session's turn; cheap when none wait. */
  kickSteers(id: string): void {
    const active = this.running.get(id);
    if (!active || this.parkedRuns.get(id) !== active.runId || active.cancelled || active.ending)
      return;
    if (active.steerLoop) {
      active.steerAgain = true;
      return;
    }
    // A provider event or a queue change calls this from inside some other database scope.
    const loop = this.store.db.outsideScope(async () => {
      try {
        do {
          active.steerAgain = false;
          await this.promoteSteers(id, active);
        } while (active.steerAgain && this.parkedRuns.get(id) === active.runId);
      } catch (error) {
        console.warn("Steer promotion failed:", error);
      } finally {
        active.steerLoop = undefined;
      }
    });
    active.steerLoop = loop;
    // The turn retires only after its steers have settled.
    active.steers = Promise.allSettled([active.steers, loop]).then(() => undefined);
  }

  /** Whether the provider can take a written steer right now. Never before its first event. */
  private steerable(id: string, active: ActiveHostTurn): boolean {
    return (
      active.accepted === true && (!active.provider.steerReady || active.provider.steerReady(id))
    );
  }

  /**
   * Promotes the rows that wait to steer this run, one at a time and in queue order, each at
   * most once. It stops at the first one that was not delivered.
   */
  private async promoteSteers(id: string, active: ActiveHostTurn): Promise<void> {
    const queue = this.steerQueue;
    if (!queue) return;
    for (;;) {
      if (
        this.running.get(id) !== active ||
        active.cancelled ||
        active.ending ||
        this.parkedRuns.get(id) !== active.runId
      )
        return;
      if (!this.steerable(id, active)) {
        // Another provider event asks again. A provider that stays unready past the limit
        // leaves an owner's rows queued (they run next, in their place) and drops the rest.
        if (active.accepted && !active.steerTimer) this.armSteerLimit(id, active);
        return;
      }
      // The provider can take a steer: the limit no longer applies, and a timer that fired in the
      // middle of a delivery would clear the marks of the rows still waiting behind it.
      this.clearSteerLimit(active);
      const next = await queue.nextParked(id, active.runId);
      if (next.kind === "none") {
        this.endSteers(id, active);
        return;
      }
      if (next.kind === "blocked") return;
      const outcome = await this.deliverSteer(id, active, next.row, next.ownerText);
      await queue.settleParked(id, next.token, outcome);
      this.steerAdmissions.delete(next.row.id);
      // `own_turn` took only that row out of the batch. The others still steer.
      if (outcome !== "delivered" && outcome !== "own_turn") {
        this.endSteers(id, active);
        return;
      }
    }
  }

  /** Waits `steerReadyLimitMs` for a provider that gave its first event but cannot take a steer yet. */
  private armSteerLimit(id: string, active: ActiveHostTurn): void {
    const timer = setTimeout(() => {
      // A timer that was cleared or replaced never ends a newer wait.
      if (active.steerTimer !== timer) return;
      active.steerTimer = undefined;
      if (this.steerable(id, active)) {
        this.kickSteers(id);
        return;
      }
      this.endSteers(id, active);
      void this.steerQueue
        ?.clearRun(id, active.runId)
        .catch((error) => console.warn("Could not release waiting steers:", error));
    }, this.steerReadyLimitMs);
    timer.unref?.();
    active.steerTimer = timer;
  }

  private clearSteerLimit(active: ActiveHostTurn): void {
    clearTimeout(active.steerTimer);
    active.steerTimer = undefined;
  }

  /** No steer waits for this run any more. */
  private endSteers(id: string, active: ActiveHostTurn): void {
    this.clearSteerLimit(active);
    if (this.parkedRuns.get(id) === active.runId) this.parkedRuns.delete(id);
    this.dropAdmissions(active.runId);
  }

  /** The budget checks of this run's waiting steers are not needed any more. */
  private dropAdmissions(runId: string): void {
    for (const [rowId, entry] of this.steerAdmissions)
      if (entry.runId === runId) this.steerAdmissions.delete(rowId);
  }

  /**
   * Acts on what the owner's message refers to and adds it as context. Called after skills
   * expand, so a name inside a note never runs one. A provider's own command (`/review …`)
   * goes out exactly as typed. It can wait seconds for other programs, so call it outside every
   * database scope. `null` when `current` turned false: the message must not be sent.
   */
  private async addReferences(
    prompt: string,
    owner: OwnerMessage | undefined,
    { id, cwd, worktreeCwd, harness }: Pick<Session, "id" | "cwd" | "worktreeCwd" | "harness">,
    projectId: string,
    /** How many files the message already has. */
    attached: number,
    current: () => boolean,
    nativeCommand: "yes" | "no" | "maybe",
    fitHandoff?: FitHandoff,
    /** Settles when work for this message may change the folder. */
    beforeWork?: () => Promise<void>,
  ): Promise<{ prompt: string; images: Attachment[] } | null> {
    const lookup = this.messageReferences;
    // With earlier context in front, a command is not first and does not run.
    if (!owner || !lookup || (nativeCommand !== "no" && /^\s*\//.test(prompt)))
      return { prompt, images: [] };
    const folder = worktreeCwd ?? cwd;
    // The project's files and crews are extras: the message goes out without them.
    const optional = (what: string, found: Promise<string>) =>
      found.catch((error) => {
        console.warn(`Could not read the ${what} a message refers to:`, error);
        return "";
      });
    const files = await optional("files", lookup.files(owner.text, folder));
    const notes = await lookup.notes(owner.text);
    const found = await lookup.noteImages(owner.text, attached);
    const canAttach = harnessSupportsAttachments(harness);
    const imageNote =
      canAttach || !found.files.length
        ? found.note
        : "This provider takes no attachments, so the images of the mentioned notes were not sent. Tell the owner.";
    const chat = { id, cwd: folder, harness, projectId };
    const outside = await readOutsideReferences(lookup, owner.text, chat, current);
    // Stopped during the wait: no crew may start for this message.
    if (!outside) return null;
    const { servers, workItems } = outside;
    const fitted = workItems ? fitHandoff?.(workItems) : undefined;
    if (fitted?.notice) this.showNotice(id, fitted.notice);
    // Last: crews start work, so nothing after them may stop the message.
    const crews = await optional(
      "crews",
      lookup.crews(owner, { id, projectId, cwd: folder, isCurrent: current, beforeWork }),
    );
    return {
      prompt: withReferences(fitted?.prompt ?? prompt, [
        files,
        notes,
        imageNote,
        servers,
        workItems,
        crews,
      ]),
      images: canAttach ? found.files : [],
    };
  }

  /** Shows the owner a status row in the running turn. */
  showNotice(id: string, text: string): void {
    const active = this.running.get(id);
    if (active) this.event(id, active.runId, { type: "status", text });
  }

  /**
   * Streams volatile live progress into the running `mcp.execute` / `mcp.workflow` tool block
   * of `sessionId` without writing event rows to SQLite or overwriting settled outcomes.
   */
  beginMcpExecuteProgress(
    sessionId: string,
    target: McpExecuteProgressTarget,
  ): McpExecuteProgressReporter {
    let bound: { runId: string; callId: string; previousDetail?: string } | undefined;
    let lastEmittedDetail: string | undefined;
    let pendingDetail: string | undefined;
    let bindScheduled = false;
    let released = false;

    const tryBind = (): typeof bound => {
      if (bound || released) return bound;
      const active = this.running.get(sessionId);
      const live = this.live.get(sessionId);
      if (
        !active ||
        active.cancelled ||
        active.ending ||
        !live ||
        live.value.runId !== active.runId ||
        live.value.status !== "running"
      )
        return undefined;
      const claims = this.activeProgressClaims.get(sessionId);
      const block = findRunningMcpExecuteBlock(live.value.session.blocks, target, claims);
      const callId = block?.tool?.callId;
      if (!callId || !live.toolBaselines?.has(callId)) return undefined;
      const set = claims ?? new Set<string>();
      set.add(callId);
      if (!claims) this.activeProgressClaims.set(sessionId, set);
      bound = { runId: active.runId, callId, previousDetail: block.tool?.detail };
      return bound;
    };

    const emitToBound = (current: NonNullable<typeof bound>, detail: string) => {
      const active = this.running.get(sessionId);
      const live = this.live.get(sessionId);
      if (
        !active ||
        active.runId !== current.runId ||
        active.cancelled ||
        active.ending ||
        !live ||
        live.value.runId !== current.runId ||
        live.value.status !== "running"
      )
        return;
      lastEmittedDetail = detail;
      this.store.db.outsideScope(() =>
        this.event(
          sessionId,
          current.runId,
          { type: "tool.updated", callId: current.callId, detail },
          undefined,
          Date.now(),
          true,
        ),
      );
    };

    return {
      update: (detail: string) => {
        if (released) return;
        const current = tryBind();
        if (current) {
          pendingDetail = undefined;
          emitToBound(current, detail);
          return;
        }
        // `tool.started` may still be draining in `sessionScope`; wait one turn on that queue.
        pendingDetail = detail;
        if (bindScheduled || !this.running.get(sessionId)) return;
        bindScheduled = true;
        void this.store.db
          .outsideScope(() =>
            this.sessionScope(
              sessionId,
              async () => {
                bindScheduled = false;
                if (released || pendingDetail === undefined) return;
                const next = pendingDetail;
                pendingDetail = undefined;
                const resolved = tryBind();
                if (resolved) emitToBound(resolved, next);
              },
              true,
            ),
          )
          .catch(() => {
            bindScheduled = false;
          });
      },
      clear: (replacement?: string) => {
        pendingDetail = undefined;
        if (!bound || lastEmittedDetail === undefined) return;
        const snapshot = bound;
        const expected = lastEmittedDetail;
        lastEmittedDetail = undefined;
        this.clearLiveToolProgress(
          sessionId,
          snapshot.runId,
          snapshot.callId,
          expected,
          replacement ?? snapshot.previousDetail,
        );
      },
      release: () => {
        if (released) return;
        released = true;
        pendingDetail = undefined;
        if (!bound) return;
        const claims = this.activeProgressClaims.get(sessionId);
        claims?.delete(bound.callId);
        if (claims && claims.size === 0) this.activeProgressClaims.delete(sessionId);
      },
    };
  }

  private clearLiveToolProgress(
    id: string,
    runId: string,
    callId: string,
    expectedDetail: string,
    nextDetail: string | undefined,
  ): void {
    const active = this.running.get(id);
    if (!active || active.runId !== runId || active.ending) return;
    void this.store.db
      .outsideScope(() =>
        this.sessionScope(
          id,
          async () => {
            const currentActive = this.running.get(id);
            const live = this.live.get(id);
            if (
              !currentActive ||
              currentActive.runId !== runId ||
              currentActive.cancelled ||
              currentActive.ending ||
              !live ||
              live.value.runId !== runId ||
              live.value.status !== "running"
            )
              return;
            const index = live.value.session.blocks.findIndex(
              (block) => block.tool?.callId === callId,
            );
            if (index < 0) return;
            const block = live.value.session.blocks[index];
            if (!block.tool || !isRunningToolBlock(block) || block.tool.detail !== expectedDetail)
              return;
            const nextTool = { ...block.tool };
            if (nextDetail) nextTool.detail = nextDetail;
            else delete nextTool.detail;
            const updated = { ...block, tool: nextTool };
            const blocks = live.value.session.blocks.slice();
            blocks[index] = updated;
            if (live.blockChanges) live.blockChanges.set(updated.id, updated);
            markUnsaved(live);
            live.value = { ...live.value, session: { ...live.value.session, blocks } };
            live.volatile = true;
            this.scheduleFlush(id, runId);
          },
          true,
        ),
      )
      .catch(() => {});
  }

  /** The turn ended (or never started): its owner's steers stay queued, the others are dropped. */
  private async releaseSteers(
    id: string,
    runId: string,
    active?: ActiveHostTurn,
  ): Promise<boolean> {
    const waiting = this.parkedRuns.get(id) === runId;
    if (active) this.endSteers(id, active);
    else {
      if (waiting) this.parkedRuns.delete(id);
      this.dropAdmissions(runId);
    }
    if (!this.steerQueue) return false;
    // Cheap when nothing waited: the queue is read only if a steer was ever accepted for this run.
    if (waiting || active?.steerLoop) await this.steerQueue.clearRun(id, runId);
    return waiting;
  }

  /**
   * Writes one claimed steer into the running turn. `not_delivered`: nothing was written, the
   * row stays queued. `own_turn`: the same, but only for this row. `unknown`: it may have been
   * written, so it is never sent again.
   */
  private async deliverSteer(
    id: string,
    active: ActiveHostTurn,
    row: QueuedMessage,
    ownerText: boolean,
  ): Promise<"delivered" | "not_delivered" | "unknown" | "own_turn"> {
    const progress = { blockAdded: false };
    const outcome = await this.attemptSteer(id, active, row, ownerText, progress);
    // Certainly not written: its transcript block goes too, whatever became of the run. Only a
    // possibly written message leaves a block behind, and that one is `uncertain`.
    if (outcome === "not_delivered" && progress.blockAdded)
      await this.dropSteerBlock(id, row.id).catch((error) =>
        console.warn("Could not remove the block of a steer that was not sent:", error),
      );
    return outcome;
  }

  private async attemptSteer(
    id: string,
    active: ActiveHostTurn,
    row: QueuedMessage,
    ownerText: boolean,
    progress: { blockAdded: boolean },
  ): Promise<"delivered" | "not_delivered" | "unknown" | "own_turn"> {
    const runId = active.runId;
    const admission = this.steerAdmissions.get(row.id)?.admission;
    const current = () => !active.cancelled && !active.ending && this.running.get(id) === active;
    let written = false;
    try {
      if (!current()) return "not_delivered";
      // A row marked earlier. Its send runs or refuses the command after this turn.
      if (
        row.intent === "orchestrate" ||
        (ownerText &&
          ((this.operatorOn && isOperatorMessage(row.text)) ||
            isHeldCommand(row.text, {
              plan: row.intent === "plan",
              attachments: !!row.attachments?.length,
            })))
      )
        return "own_turn";
      const { session, projectId } = await this.store.session(id);
      const steerText = ownerText ? messageSkillText(row.text) : "";
      const sentText = ownerText
        ? expandOwnerCommand(row.text, row.intent, session.harness)
        : withAgentSender(row.author, row.text);
      const nativeCommand = ownerText ? await hostProviderCommand(sentText, session) : "no";
      // Its own send refuses it with the reason, before anything runs.
      if (nativeCommand !== "no" && extractChatCitations(row.text).citations.length)
        return "own_turn";
      await assertOperatorLimit(this.store, session, row.text, row.author);
      const attachments = await resolveAttachments(this.store, row.attachments ?? []);
      const owner = session.blocks[executionUserIndex(session.blocks)];
      await this.changeSteerBlocks(id, runId, (blocks) => [
        ...blocks,
        {
          id: row.id,
          role: "user",
          ...(owner ? { continuationOf: owner.id } : {}),
          ...(row.author ? { author: row.author } : {}),
          ...(ownerText ? { ownerSubmittedAt: Date.now() } : { agentText: true as const }),
          text: row.text,
          attachments,
          draft: true,
          followUpDelivery: "pending",
        },
      ]);
      progress.blockAdded = true;
      const expanded = await prepareHostSkillPrompt(
        sentText,
        session.cwd,
        undefined,
        session.id,
        session.harness,
        steerText,
      );
      const steerBase = {
        sessionId: id,
        ...(row.author?.kind === "subagent"
          ? { requiredProviderSessionId: relayProviderSession(row.author, session) }
          : {}),
        cwd: session.cwd,
        model: session.model,
        modelSettings: session.modelSettings,
        skillText: steerText,
        operationContext: active.operationContext,
      };
      // Refuses a typed skill that is off for this provider before any crew starts.
      if (steerText)
        await active.provider.prepareOperationPolicy?.({ ...steerBase, text: steerText });
      const references = await this.addReferences(
        expanded,
        ownerText ? { id: row.id, text: row.text } : undefined,
        session,
        projectId,
        attachments.length,
        () => !this.closing && current(),
        nativeCommand,
      );
      if (!references) return "not_delivered";
      const { prompt: referenced, images } = references;
      const files = await Promise.all(
        [...attachments, ...images].map(async (file) =>
          isVisionImage(file.mimeType) && file.path && file.size <= 20 * 1024 * 1024
            ? { ...file, data: (await readFile(file.path)).toString("base64") }
            : file,
        ),
      );
      if (!current()) return "not_delivered";
      const managedBoundary = await this.beginManagedTurn(await this.store.session(id), row.id);
      if (managedBoundary) active.managedTurns.push(managedBoundary);
      const steerInput: Parameters<NonNullable<HostProvider["steer"]>>[0] = {
        ...steerBase,
        text: withInboxAsk(
          session.inboxAsk,
          referenced,
          nativeCommand === "yes" && /^\s*\//.test(referenced),
        ),
        attachments: files,
      };
      const prepared = await (active.provider.prepareOperationPolicy?.(steerInput) ?? steerInput);
      if (!current()) return "not_delivered";
      // The fence: nothing is written unless the block says `uncertain` first.
      if (!(await this.followUpDelivery(id, runId, row.id, "uncertain"))) return "not_delivered";
      await this.store.assertAuthority(id, active.authorityGeneration);
      if (admission) await admission.check({ phase: "provider", sessionId: id, runId });
      await this.checkProviderSchedule(id, runId);
      // The conversation may have changed while the steer was prepared.
      if (row.author?.kind === "subagent")
        relayProviderSession(row.author, (await this.store.session(id)).session);
      // The run was replaced or retired after the fence: nothing was written, and the block goes.
      if (!current()) return "not_delivered";
      // Before the provider gets text the owner did not write.
      if (!ownerText) endOperatorRun(this.store, id);
      written = true;
      await active.provider.steer!(prepared);
      // Cancellation can resolve a provider's steer without submitting it.
      // A retired owner therefore cannot establish successful delivery.
      if (!current()) return "unknown";
      return (await this.followUpDelivery(id, runId, row.id)) ? "delivered" : "unknown";
    } catch (reason) {
      if (this.running.get(id) !== active) return written ? "unknown" : "not_delivered";
      const doubt = written && !(reason instanceof TurnNotReadyError);
      this.event(id, runId, {
        type: "status",
        text: doubt
          ? `Could not confirm delivery of the follow-up. It stays in the queue; inspect the provider's work before retrying: ${String(reason)}`
          : `The follow-up was not sent: ${String(reason)}`,
      });
      return doubt ? "unknown" : "not_delivered";
    }
  }

  /**
   * The steer certainly was not written: its transcript block goes, also when its run was replaced
   * or retired meanwhile, so no `pending` or `uncertain` block is left that nothing will settle.
   */
  private async dropSteerBlock(id: string, blockId: string): Promise<void> {
    return this.sessionScope(id, async () => {
      await this.flush(id);
      const current = await this.store.session(id);
      if (!current.session.blocks.some((block) => block.id === blockId && block.followUpDelivery))
        return;
      const saved = await this.save(
        {
          ...current,
          session: {
            ...current.session,
            blocks: current.session.blocks.filter(
              (block) => block.id !== blockId || !block.followUpDelivery,
            ),
          },
        },
        { type: "followUp.delivery", blockId, outcome: "withdrawn" },
      );
      const live = this.live.get(id);
      if (live) live.value = saved;
    });
  }

  private async changeSteerBlocks(
    id: string,
    runId: string,
    change: (blocks: Session["blocks"]) => Session["blocks"],
  ): Promise<void> {
    return this.sessionScope(id, async () => {
      const active = this.running.get(id);
      if (!active || active.runId !== runId) return;
      await this.store.assertAuthority(id, active.authorityGeneration);
      await this.flush(id);
      const current = await this.store.session(id);
      if (current.runId !== runId) return;
      const blocks = change(current.session.blocks);
      const saved = await this.save(
        { ...current, session: { ...current.session, blocks } },
        { type: "followUp.delivery", blockId: blocks.at(-1)?.id, outcome: "pending" },
      );
      const live = this.live.get(id);
      if (live) live.value = saved;
    });
  }

  private async followUpDelivery(
    id: string,
    runId: string,
    blockId: string,
    outcome?: "uncertain",
  ): Promise<boolean> {
    return this.sessionScope(id, async () => {
      const active = this.running.get(id);
      if (!active || active.runId !== runId) return false;
      await this.store.assertAuthority(id, active.authorityGeneration);
      await this.flush(id);
      const current = await this.store.session(id);
      if (current.runId !== runId) return false;
      const block = current.session.blocks.find((entry) => entry.id === blockId);
      if (!block?.followUpDelivery) return false;
      const saved = await this.save(
        {
          ...current,
          session: {
            ...current.session,
            blocks: current.session.blocks.map((entry) =>
              entry.id !== blockId
                ? entry
                : {
                    ...entry,
                    draft: outcome ? true : undefined,
                    followUpDelivery: outcome,
                  },
            ),
          },
        },
        { type: "followUp.delivery", blockId, outcome: outcome ?? "delivered" },
      );
      const live = this.live.get(id);
      if (live) live.value = saved;
      return true;
    });
  }

  private runShell(
    id: string,
    blockId: string,
    cwd: string,
    command: string,
    authorityGeneration?: number,
  ): void {
    void (async (): Promise<ShellResult> => {
      let release: (() => Promise<void>) | undefined;
      let ownership: Awaited<ReturnType<typeof reserveShellOwnership>> | undefined;
      let physicalUnknown = false;
      try {
        await this.store.assertAuthority(id, authorityGeneration);
        const value = await this.store.session(id);
        assertSessionFolder(value.session);
        release = await this.executionActivity(value, "shell");
        await this.store.assertAuthority(id, authorityGeneration);
        // Resolve once more at admission; never execute a renderer-supplied cwd.
        const originalCwd = value.session.worktreeCwd ?? value.session.cwd ?? cwd;
        ownership = await reserveShellOwnership(this.store, originalCwd, "session", id, command);
        physicalUnknown = true;
        const result =
          this.shell === runHostShell
            ? await runHostShell(
                originalCwd,
                command,
                undefined,
                undefined,
                undefined,
                undefined,
                (identity, isAlive) => ownership!.observe(identity, isAlive),
              )
            : await this.shell(originalCwd, command);
        if (result.terminationFailed) {
          physicalUnknown = true;
          await ownership.unknown(result.terminationFailed, result.physicalIdentity);
        } else {
          await ownership.complete();
          physicalUnknown = false;
        }
        return result;
      } catch (error) {
        if (ownership && physicalUnknown) {
          const message = error instanceof Error ? error.message : String(error);
          await ownership
            .unknown(message)
            .catch((failure) =>
              console.error("Could not persist shell retirement failure:", failure),
            );
          return { output: message, exitCode: null, timedOut: false, terminationFailed: message };
        }
        return {
          output: error instanceof Error ? error.message : String(error),
          exitCode: null,
          timedOut: false,
        };
      } finally {
        if (!physicalUnknown) await release?.();
      }
    })()
      .then((result) => {
        if (this.closing) return;
        return this.sessionScope(id, async () => {
          if (this.closing) return;
          await this.store.assertAuthority(id, authorityGeneration);
          await this.flush(id);
          const current = await this.store.session(id);
          const saved = await this.save(
            {
              ...current,
              session: {
                ...current.session,
                blocks: current.session.blocks.map((block) =>
                  block.id === blockId ? finishShellBlock(block, result) : block,
                ),
              },
            },
            { type: "shell.finished", blockId },
          );
          const live = this.live.get(id);
          if (live) live.value = saved;
        });
      })
      // The conversation may have been deleted while the command ran.
      .catch((error) => console.debug("[bycoda] remote shell command", error));
  }

  private async withProviderRun<T>(
    value: HostSession,
    effect: (context: HarnessOperationContext) => Promise<T>,
    auxiliary = false,
    utilityProof?: ReturnType<typeof utilityCompletionProof>,
  ): Promise<T> {
    const sessionId = value.session.id;
    const generation = value.authorityGeneration;
    const owner = Object.freeze({ effect });
    let owned = true;
    const hostRun = this.runWriters.reserve({
      owner,
      sessionId: auxiliary ? `host.text.${value.session.harness}` : sessionId,
      auxiliary,
      runId: randomUUID(),
      authorityGeneration: generation,
      isCurrent: () => owned,
      validateAuthority: async () => {
        await this.store.assertAuthority(sessionId, generation);
      },
    });
    const context: HarnessOperationContext = Object.freeze({
      operation: owner,
      hostRun,
      hostControlRun: this.runWriters.controlRun(hostRun),
      ...utilityProof?.observe(() => owned),
    });
    let result!: T;
    let failed = false;
    let failure: unknown;
    try {
      await this.runWriters.setExecutionCwd(hostRun, value.session.cwd);
      result = await effect(context);
    } catch (error) {
      failed = true;
      failure = error;
    }
    try {
      const finishing = this.runWriters.finish(hostRun);
      owned = false;
      await finishing;
    } catch (error) {
      if (failed)
        throw new AggregateError(
          [failure, error],
          "Provider operation and writer retirement failed",
        );
      throw error;
    }
    if (failed) throw failure;
    return result;
  }

  private backgroundProviderWork<T>(
    value: HostSession,
    provider: HostProvider,
    effect: (context: HarnessOperationContext) => Promise<T>,
    apply: (result: T) => Promise<void>,
    harness: RemoteProvider = value.session.harness,
  ): void {
    if (this.closing) return;
    const parentId = value.session.id;
    const generation = value.authorityGeneration;
    const owner = Object.freeze({ effect, apply, parentId, runId: value.runId });
    let owned = true;
    let hostRun: HostRunHandle | undefined;
    let activity: ProviderActivityRetirement;
    try {
      hostRun = this.runWriters.reserve({
        owner,
        sessionId: `host.text.${harness}`,
        runId: randomUUID(),
        auxiliary: true,
        authorityGeneration: generation,
        isCurrent: () => owned,
        validateAuthority: async () => {
          await this.store.assertAuthority(parentId, generation);
        },
      });
      activity = this.reserveProviderActivity(value.session.id, provider);
    } catch (error) {
      if (hostRun) {
        const finishing = this.runWriters.finish(hostRun);
        owned = false;
        void finishing.catch((reason) =>
          console.debug("[bycoda] original hint writer admission cleanup", reason),
        );
      }
      console.debug("[bycoda] provider hint admission refused", error);
      return;
    }
    const utilityProof = utilityCompletionProof();
    const context: HarnessOperationContext = Object.freeze({
      operation: owner,
      hostRun,
      hostControlRun: this.runWriters.controlRun(hostRun),
      ...utilityProof.observe(() => owned),
    });
    let executed = false;
    const work = (async () => {
      let failed = false;
      let failure: unknown;
      let result: T | undefined;
      try {
        await activity.start(() => this.executionActivity(value, "provider"), harness);
        if (!this.closing) {
          executed = true;
          result = await effect(context);
        }
      } catch (error) {
        failed = true;
        failure = error;
      }
      try {
        await this.runWriters.finish(hostRun!);
      } catch (error) {
        owned = false;
        if (executed) this.retainProvider(parentId, provider);
        activity.recordFailure(error);
        throw failed
          ? new AggregateError([failure, error], "Original hint work and writer retirement failed")
          : error;
      }
      owned = false;
      void activity.retainWarm().catch((error) => activity.recordFailure(error));
      if (failed) throw failure;
      if (executed && !utilityProof.completed) this.retainProvider(parentId, provider);
      if (executed) {
        try {
          await apply(result as T);
        } catch (error) {
          // A conversation deleted while its hint ran has no target left: the discarded
          // hint is not cleanup uncertainty and must not fail a later shutdown.
          if (
            await this.store.sessionAuthority(parentId).then(
              (found) => !!found,
              () => true,
            )
          )
            throw error;
          console.debug("[bycoda] retained provider hint", error);
        }
      }
    })()
      .then(() => activity.bookkeepingFinished())
      .catch((error) => {
        if (executed) this.retainProvider(parentId, provider);
        activity.recordFailure(error);
        throw error;
      });
    activity.trackBookkeeping(work);
    void work.catch((error) => console.debug("[bycoda] retained provider hint", error));
  }

  /** Use the session title route without opening a conversation or starting a work run. */
  async generateWorkTitle(input: {
    projectId: string;
    harness: RemoteProvider;
    providerAccountId?: string;
    message: string;
  }): Promise<string | undefined> {
    const target = await this.resolveFirstTurnTitleTarget(input);
    if (!target?.provider.generateTitle || this.closing) return;
    const cwd = input.projectId
      ? (await this.store.project(input.projectId)).cwd
      : join(dirname(this.store.attachmentDir), "room-automation-workspace");
    if (!input.projectId) await mkdir(cwd, { recursive: true, mode: 0o700 });
    await this.store.db.checkAuthorization();
    if (this.closing) return;
    const generated = await target.provider.generateTitle({
      sessionId: randomUUID(),
      cwd,
      message: input.message,
      model: target.model,
      modelSettings: target.modelSettings,
      providerAccountId: target.providerAccountId,
    });
    const title = generated && sanitizeThreadTitle(generated.title);
    return title && title.length <= 200 ? title : undefined;
  }

  private async resolveFirstTurnTitleTarget(
    session: Pick<HostSession["session"], "harness" | "providerAccountId">,
  ): Promise<
    | {
        harness: RemoteProvider;
        provider: HostProvider;
        model?: string;
        modelSettings?: Record<string, string>;
        providerAccountId?: string;
      }
    | undefined
  > {
    if (this.closing) return undefined;
    try {
      const routing = await readModelRouting(this.store);
      if (this.closing) return undefined;
      if (routing.roles["text.title"]) {
        const resolution = await hostModelRoutingService(this.store).resolve({
          role: "text.title",
        });
        if (this.closing) return undefined;
        if (resolution.ok) {
          const routedHarness = resolution.target.harness as RemoteProvider;
          const routedProvider = this.providers[routedHarness];
          if (routedProvider?.generateTitle) {
            return {
              harness: routedHarness,
              provider: routedProvider,
              model: resolution.target.model,
              modelSettings: resolution.target.modelSettings,
              providerAccountId: resolution.target.providerAccountId,
            };
          }
        }
      }
    } catch (error) {
      console.debug("[bycoda] title model routing fallback", error);
    }
    const fallback = this.providers[session.harness];
    if (!fallback?.generateTitle) return undefined;
    return {
      harness: session.harness,
      provider: fallback,
      providerAccountId: session.providerAccountId,
    };
  }

  private generateFirstTurnNames(
    value: HostSession,
    message: string,
    generateTitle: boolean,
  ): void {
    const provider = this.provider(value.session.harness);
    const { id, cwd, title } = value.session;
    if (generateTitle) {
      const runTitle = (target: {
        harness: RemoteProvider;
        provider: HostProvider;
        model?: string;
        modelSettings?: Record<string, string>;
        providerAccountId?: string;
      }) => {
        const generate = target.provider.generateTitle;
        if (!generate || this.closing) return;
        this.backgroundProviderWork(
          value,
          target.provider,
          async (operationContext) => {
            const workspace = await this.managedWorkspace(value);
            await this.store.assertAuthority(id, value.authorityGeneration);
            await this.runWriters.setExecutionCwd(
              operationContext.hostRun!,
              workspace?.path ?? cwd,
            );
            if (this.closing) return null;
            return await generate.call(target.provider, {
              sessionId: id,
              cwd: workspace?.path ?? cwd,
              message,
              ...(target.model ? { model: target.model } : {}),
              ...(target.modelSettings ? { modelSettings: target.modelSettings } : {}),
              providerAccountId: target.providerAccountId,
              operationContext,
            });
          },
          async (generated) => {
            if (this.closing || !generated) return;
            return this.sessionScope(id, async () => {
              if (this.closing) return;
              await this.store.assertAuthority(id, value.authorityGeneration);
              if (this.rewinding.has(id)) return;
              await this.flush(id);
              const current = await this.store.session(id);
              await this.managedWorkspace(current);
              if (current.session.title !== title) return;
              const saved = await this.save(
                {
                  ...current,
                  session: {
                    ...current.session,
                    title: formatSessionTitle(current.session.harness, generated.title),
                  },
                },
                { type: "session.generatedTitle" },
              );
              const live = this.live.get(id);
              if (live) live.value = saved;
            });
          },
          target.harness,
        );
      };
      const routingWork = this.resolveFirstTurnTitleTarget(value.session)
        .then((target) => {
          if (target) runTitle(target);
        })
        .catch((error) => console.debug("[bycoda] title routing failed", error))
        .finally(() => {
          this.titleRoutingWork.delete(routingWork);
        });
      this.titleRoutingWork.add(routingWork);
    }
    const managedId = value.session.workspaceId;
    const renameManaged = this.managedTurns?.renameBranch?.bind(this.managedTurns);
    if (managedId && renameManaged && provider.generateBranchName) {
      const generate = provider.generateBranchName;
      this.backgroundProviderWork(
        value,
        provider,
        async (operationContext) => {
          const workspace = await this.store.managedWorkspace(managedId);
          // Only a temporary `by/<8hex>` branch is renamed; task and already-named branches stay.
          if (!workspace || !/^refs\/heads\/by\/[0-9a-f]{8}$/.test(workspace.branchRef))
            return null;
          await this.store.assertAuthority(id, value.authorityGeneration);
          await this.runWriters.setExecutionCwd(operationContext.hostRun!, workspace.path);
          if (this.closing) return null;
          // A slow provider keeps the temporary name; the name is cosmetic.
          return await withTimeout(
            generate.call(provider, workspace.path, message, operationContext),
            BRANCH_NAME_DEADLINE_MS,
            "Branch name generation",
          );
        },
        async (fragment) => {
          if (this.closing || !fragment) return;
          await this.store.assertAuthority(id, value.authorityGeneration);
          const workspace = await this.store.managedWorkspace(managedId);
          if (!workspace) return;
          const result = await renameManaged({
            workspaceId: managedId,
            expectedRevision: workspace.revision,
            fragment,
            idempotencyKey: `branch-name:${managedId}`,
          }).catch((error: unknown) => {
            // Active, upstream or delivery-pending workspaces keep the temporary name.
            console.debug("[bycoda] managed branch rename skipped", error);
            return null;
          });
          if (!result?.renamed || this.closing) return;
          const branchName = result.branchRef.replace(/^refs\/heads\//, "");
          await this.sessionScope(id, async () => {
            if (this.closing) return;
            await this.store.assertAuthority(id, value.authorityGeneration);
            await this.flush(id);
            const current = await this.store.session(id);
            const saved = await this.save(
              {
                ...current,
                session: {
                  ...current.session,
                  branch: branchName,
                  workspaceRevision: result.revision,
                },
              },
              { type: "session.generatedBranch", branch: branchName },
            );
            const live = this.live.get(id);
            if (live) live.value = saved;
          });
        },
      );
    }
    const temporary = value.autoWorktreeBranch;
    if (temporary && !value.session.workspaceId && provider.generateBranchName) {
      const generate = provider.generateBranchName;
      this.backgroundProviderWork(
        value,
        provider,
        async (operationContext) => {
          await this.store.assertAuthority(id, value.authorityGeneration);
          await this.runWriters.setExecutionCwd(operationContext.hostRun!, cwd);
          if (this.closing) return null;
          return generate.call(provider, cwd, message, operationContext);
        },
        async (fragment) => {
          const branch = fragment ? namedWorktreeBranch(fragment) : null;
          if (this.closing || !branch) return;
          await this.store.assertAuthority(id, value.authorityGeneration);
          // A title/branch request may finish after the conversation was deleted.
          const currentBeforeRename = await this.store.session(id);
          if (this.closing || currentBeforeRename.autoWorktreeBranch !== temporary) return;
          const project = await this.store.project(value.projectId);
          if (this.closing) return;
          await renameHostWorktreeBranch(
            project.cwd,
            cwd,
            temporary,
            branch,
            async () =>
              !this.closing && (await this.store.session(id)).autoWorktreeBranch === temporary,
          );
          if (this.closing) return;
          await this.sessionScope(id, async () => {
            if (this.closing) return;
            await this.store.assertAuthority(id, value.authorityGeneration);
            await this.flush(id);
            const current = await this.store.session(id);
            if (current.autoWorktreeBranch !== temporary) return;
            const saved = await this.save(
              {
                ...current,
                autoWorktreeBranch: undefined,
                session: { ...current.session, branch },
              },
              { type: "session.generatedBranch", branch },
            );
            const live = this.live.get(id);
            if (live) live.value = saved;
          });
        },
      );
    }
  }

  private async consumeContextReplay(id: string, runId: string, replay: string): Promise<void> {
    return this.sessionScope(id, async () => {
      const latest = await this.store.session(id);
      if (
        latest.runId !== runId ||
        latest.status !== "running" ||
        latest.session.pendingContextReplay !== replay
      )
        return;
      const saved = await this.save(
        { ...latest, session: { ...latest.session, pendingContextReplay: undefined } },
        { type: "conversation.replayAccepted", runId },
      );
      const live = this.live.get(id);
      if (live) live.value = saved;
    });
  }

  /** Saves how far a run's handoff got. False when the run is no longer current. */
  private async saveHandoffDelivery(
    id: string,
    runId: string,
    change: (session: Session, runId: string) => Session,
  ): Promise<boolean> {
    return this.sessionScope(id, async () => {
      const active = this.running.get(id);
      if (!active || active.runId !== runId) return false;
      await this.store.assertAuthority(id, active.authorityGeneration);
      await this.flush(id);
      const latest = await this.store.session(id);
      if (latest.runId !== runId || latest.status !== "running") return false;
      const session = change(latest.session, runId);
      if (session === latest.session) return true;
      const saved = await this.save(
        { ...latest, session },
        { type: "conversation.handoffDelivery", runId },
      );
      const live = this.live.get(id);
      if (live) live.value = saved;
      return true;
    });
  }

  private run(
    value: HostSession,
    prompt: string | null,
    intent?: "default" | "plan" | "build",
    attachments: Session["blocks"][number]["attachments"] = [],
    resumeAtReset?: boolean,
    resetConversationFrom?: RemoteProvider,
    rewindReplay = "",
    /** Shell/handoff context kept out of a leading Codex /goal command. */
    goalContext = "",
    userBlockId?: string,
    promptPrepared = false,
    prepareSendPolicy?: (input: SendTurnInput) => SendTurnInput | Promise<SendTurnInput>,
    /** This message, when the owner wrote it: the Host acts on its references. */
    owner?: OwnerMessage,
    /** Notes and inbox items. They follow skills and references, so nothing in them runs. */
    context: string[] = [],
    skillText?: string,
    fitHandoff?: FitHandoff,
    /** Whether the owner's message starts with one of the provider's own commands. */
    nativeCommand: "yes" | "no" | "maybe" = "no",
  ): void {
    this.store.db.assertWriteAdmission();
    let session = value.session;
    const { runId } = value;
    const provider = this.provider(session.harness);
    let ready!: () => void;
    let replayConsumed = false;
    let handoffOpen = session.blocks.some((block) => block.handoff?.delivery?.runId === runId);
    const acceptReplay = async () => {
      // Every later streamed event repeats this; once accepted it has nothing left to do.
      if (active.accepted && !handoffOpen && (!rewindReplay || replayConsumed)) {
        // A steer that waits for the provider asks again on each of its events.
        if (this.parkedRuns.has(session.id)) this.kickSteers(session.id);
        return;
      }
      await this.store.assertAuthority(session.id, value.authorityGeneration);
      active.accepted = true;
      this.store.changes.notify();
      ready();
      if (this.parkedRuns.has(session.id)) this.kickSteers(session.id);
      if (handoffOpen) {
        handoffOpen = false;
        await this.saveHandoffDelivery(session.id, runId!, finishHandoffDelivery);
      }
      if (!rewindReplay || replayConsumed) return;
      replayConsumed = true;
      await this.consumeContextReplay(session.id, runId!, rewindReplay);
    };
    const readyPromise = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const active: ActiveHostTurn = {
      runId: runId!,
      priorBlockIds: new Set(session.blocks.map((block) => block.id)),
      ready: readyPromise,
      steers: Promise.resolve(),
      controls: Promise.resolve(),
      done: Promise.resolve(),
      cancelled: false,
      ending: false,
      persistenceFailed: false,
      authorityGeneration: value.authorityGeneration,
      resumeAtReset,
      managedTurns: [] as ManagedTurnBoundary[],
      filesTurn: false,
      provider,
      providerEntered: false,
      failureStage: "provider",
      // Resolver failures are unknown ownership, never permission to use legacy restore.
      managed: !!this.managedTurns,
    };
    let writerAdmitted = false;
    let writerAdmissionFailure: unknown;
    try {
      active.hostRun = this.runWriters.reserve({
        owner: active,
        sessionId: session.id,
        runId: runId!,
        authorityGeneration: value.authorityGeneration,
        // Cancellation/closing may still need the original protocol control.
        // Explicit finish closes writes; replacement always fails this gate.
        isCurrent: () => this.running.get(session.id) === active,
        validateAuthority: async () => {
          await this.store.assertAuthority(session.id, active.authorityGeneration);
        },
      });
      active.operationContext = Object.freeze({
        operation: Object.freeze({}),
        hostRun: active.hostRun,
        hostControlRun: this.runWriters.controlRun(active.hostRun),
      });
      writerAdmitted = true;
    } catch (reason) {
      writerAdmissionFailure = reason;
    }
    // A failed finite reservation must not replace a predecessor's routes.
    if (writerAdmitted) {
      this.running.set(session.id, active);
      this.live.set(session.id, { value, events: [], blockChanges: new Map() });
    }
    active.done = Promise.resolve()
      .then(async () => {
        let error: string | undefined;
        let failure: unknown;
        const gitTimings = emptyGitTimings();
        const startup = beginAgentStartup(session.id, (outcome, fields) =>
          agentStartLog.info("agent start", {
            provider: session.harness,
            session: session.id,
            outcome,
            ...fields,
            ...gitTimingFields(gitTimings),
          }),
        );
        try {
          if (!writerAdmitted)
            throw writerAdmissionFailure ?? new Error("Host run writer admission failed.");
          await this.store.assertAuthority(session.id, active.authorityGeneration);
          if (!this.closing && !active.cancelled) {
            active.activity = this.reserveProviderActivity(session.id, provider);
            try {
              await active.activity.start(() => {
                assertSessionFolder(value.session);
                return this.executionActivity(value, "provider");
              }, session.harness);
            } catch (reason) {
              active.admissionRefused = true;
              throw reason;
            }
            const workspace = await this.managedWorkspace(value);
            active.managed = !!workspace;
            if (workspace?.path)
              session = { ...session, cwd: workspace.path, worktreeCwd: workspace.path };
            await this.runWriters.setExecutionCwd(active.hostRun!, session.cwd);
            active.approvalCwd = session.cwd;
            if (this.closing || active.cancelled) throw new Error("Turn cancelled");
            const managedBoundary = active.managed
              ? await this.beginManagedTurn(value, userBlockId!)
              : undefined;
            if (managedBoundary) active.managedTurns.push(managedBoundary);
            // A subagent message may only go to the session it was checked against.
            const requiredProviderSessionId = relayProviderSession(
              value.session.blocks.find((block) => block.id === userBlockId)?.author,
              session,
              !!resetConversationFrom,
            );
            // A provider may still have the binding from an earlier stint in
            // this chat. A handoff starts a new conversation with its recap.
            if (resetConversationFrom) {
              forgetRuntimeHint(session.id);
              if (resetConversationFrom !== session.harness)
                await this.provider(resetConversationFrom).stop(session.id);
              await provider.stop(session.id);
            }
            // Requests count for the run that started the provider's process, so Operator needs
            // a new one. If the old one cannot be stopped, this run fails before it sends.
            const operatorRun = isOperatorRun(this.store, session.id, runId!);
            if (operatorRun && !resetConversationFrom) await provider.stop(session.id);
            if (this.closing || active.cancelled) throw new Error("Turn cancelled");
            // Message file history is independent of experimental whole-tree rewind.
            // Current checkouts and lightweight worktrees share the bounded journal.
            active.filesTurn = active.managed || !(await this.exactGitRewindEnabled());
            let checkpointing = Promise.resolve();
            let unprotected: string | undefined;
            if (active.filesTurn || !active.managed) {
              markAgentStartup(session.id, "checkpointStarted");
              checkpointing = collectGitTimings(gitTimings, () =>
                active.filesTurn
                  ? this.checkpoints.beginFilesTurn(
                      session.id,
                      session.cwd,
                      runId!,
                      userBlockId,
                      // Stop during startup must not wait for a read of every workspace file.
                      () => active.cancelled || this.closing,
                    )
                  : this.checkpoints.begin(session.id, session.cwd, runId!, userBlockId),
              ).then(
                (reason) => {
                  unprotected = reason;
                  markAgentStartup(session.id, "checkpointed");
                },
                (error) => {
                  // Lease publish I/O failures/timeouts (`checkpoint-coordination:`) are
                  // not a competing writer (publish marks overlap as shared and never
                  // refuses): warn and run without a baseline, like the renderer.
                  console.warn("Workspace checkpoint failed", error);
                  unprotected = error instanceof Error ? error.message : String(error);
                  markAgentStartup(session.id, "checkpointed");
                },
              );
            }
            // The message is prepared and the provider's process starts while the checkpoint
            // runs. Nothing that can change the folder for this turn (the prompt, a compaction,
            // a crew) starts before this settles.
            const checkpointed = async () => {
              await timeAgentStartupWait(session.id, "checkpointWaitMs", () => checkpointing);
              if (this.closing || active.cancelled || this.running.get(session.id) !== active)
                throw new Error("Turn cancelled");
              if (unprotected === undefined) return;
              const notice = unprotectedTurnNotice(unprotected, session.blocks);
              unprotected = undefined;
              if (notice) {
                this.event(session.id, runId!, { type: "status", text: notice, notice: "info" });
                // Saved before the prompt goes out, whatever becomes of the turn.
                await this.flush(session.id);
              }
            };
            // Whether this turn may still reach its provider. The checkpoint can take a while,
            // so this runs before the process starts and again before the prompt goes out.
            const admission = this.commandAdmissions.getStore();
            const admitSend = async () => {
              if (active.managedTurns[0])
                await this.managedTurns!.assertWritable(active.managedTurns[0].workspaceId);
              await this.store.assertAuthority(session.id, active.authorityGeneration);
              if (this.closing || active.cancelled) throw new Error("Turn cancelled");
              if (admission)
                await admission.check({ phase: "provider", sessionId: session.id, runId });
              await this.checkProviderSchedule(session.id, runId);
              if (this.closing || active.cancelled) throw new Error("Turn cancelled");
            };
            const releasePrompt = async () => {
              if (active.promptReleased) return;
              await checkpointed();
              await admitSend();
              active.promptReleased = true;
            };
            if (this.closing || active.cancelled) throw new Error("Turn cancelled");
            // A stop forgets the provider's thread, also one for a rewind or clear that was then
            // refused. Only a committed one removes the saved id, so that id decides.
            if (!resetConversationFrom && session.providerSessionId) {
              provider.bind(
                session.id,
                session.providerSessionId,
                session.cwd,
                session.providerAccountId,
              );
              // The provider's task map is gone after a stop or Host restart; the panel is not.
              provider.restoreTaskLists?.(
                session.id,
                session.blocks.flatMap((block) =>
                  block.role === "tasks" && block.taskList ? [block.taskList] : [],
                ),
              );
            }
            const contextEvents = hostCompactionEvents(prompt === null, (event, accepted) => {
              if (accepted) markAgentStartup(session.id, "firstEvent");
              if (this.running.get(session.id) === active)
                resetCompactedRuntimeHint(session.id, event);
              this.event(session.id, runId!, event, accepted ? acceptReplay : undefined);
            });
            const input: HarnessSessionInput = {
              sessionId: session.id,
              cwd: session.cwd,
              model: session.model,
              modelSettings: sessionCompactSettings(session),
              delegateHistoryDirectory: await privateDelegateDirectory(
                session,
                dirname(this.store.attachmentDir),
              ),
              providerAccountId: session.providerAccountId,
              runtimeMode: session.runtimeMode,
              intent,
              operationContext: active.operationContext,
              onEvent: contextEvents.onEvent,
            };
            if (prompt === null) {
              await checkpointed();
              const compactInput = await (provider.prepareOperationPolicy?.(input) ?? input);
              if (this.closing || active.cancelled || this.running.get(session.id) !== active)
                throw new Error("Turn cancelled");
              await admitSend();
              active.providerEntered = true;
              active.promptReleased = true;
              await provider.compact!(compactInput);
              contextEvents.complete();
              forgetRuntimeHint(session.id);
            } else {
              const chatOnlyHistory = delegatedChatOnlyHistory(session, userBlockId);
              if (chatOnlyHistory !== undefined && attachments?.length)
                throw new Error("This chat-only provider accepts text without attachments.");
              if (
                provider.compact &&
                chatOnlyHistory === undefined &&
                !resetConversationFrom &&
                takeHostCompaction(session)
              ) {
                await checkpointed();
                await this.compactBeforeSend(active, input);
              }
              // Codex runs `/goal` only as the first token, and only the owner's may run.
              const codexGoal =
                session.harness === "codex" &&
                nativeCommand === "yes" &&
                /^\s*\/goal(?=\s|$)/.test(prompt);
              const expandedPrompt =
                chatOnlyHistory === undefined &&
                !promptPrepared &&
                (prompt.includes("bycoda-citation:") ||
                  /(^|\s)[/$][A-Za-z0-9][A-Za-z0-9_.:-]*(?=\s|$)/.test(prompt)) &&
                !codexGoal
                  ? await prepareHostSkillPrompt(
                      prompt,
                      session.cwd,
                      undefined,
                      session.id,
                      session.harness,
                      skillText,
                    )
                  : projectChatCitationsForProvider(prompt);
              // Refuses a typed skill that is off for this provider before any crew starts.
              if (owner && skillText && chatOnlyHistory === undefined)
                await provider.prepareOperationPolicy?.({ ...input, text: skillText, skillText });
              const references =
                chatOnlyHistory === undefined
                  ? await this.addReferences(
                      expandedPrompt,
                      owner,
                      session,
                      value.projectId,
                      attachments?.length ?? 0,
                      () => !this.closing && !active.cancelled,
                      nativeCommand,
                      fitHandoff,
                      checkpointed,
                    )
                  : { prompt: expandedPrompt, images: [] };
              // It holds a copy of the conversation, and this turn can run for hours.
              fitHandoff = undefined;
              if (!references) throw new Error("Turn cancelled");
              const { prompt: referencedPrompt, images } = references;
              // MCP App views' context goes with this turn once. After a provider command it
              // would become the command's argument, so it waits for the next turn.
              const message = withReferences(
                referencedPrompt,
                nativeCommand === "no"
                  ? [...context, ...mcpAppModelContexts.take(session.id)]
                  : context,
              );
              const sentFiles = images.length ? [...(attachments ?? []), ...images] : attachments;
              if (this.closing || active.cancelled) throw new Error("Turn cancelled");
              const thread = {
                harness: session.harness,
                providerAccountId: session.providerAccountId,
              };
              const {
                hint: latestHint,
                ownerInstructions,
                launchMemory,
              }: Awaited<ReturnType<HostEngine["turnHint"]>> = chatOnlyHistory === undefined
                ? await this.turnHint(session)
                : { hint: "", ownerInstructions: "" };
              const hint = pendingRuntimeHint(session.id, thread, latestHint);
              const codex = session.harness === "codex";
              const messageSources = codex
                ? agentMessageSources(session.blocks, userBlockId, runId)
                : undefined;
              // A goal gets replayed context as runtime instructions, so it stays first. Other
              // text gets a discussion's rules before all earlier context. A command goes out
              // without them, unless something is in front of it: then it does not run.
              const body = codexGoal
                ? message
                : withInboxAsk(
                    session.inboxAsk,
                    [rewindReplay, message].filter(Boolean).join("\n\n"),
                    nativeCommand === "yes" && !rewindReplay && /^\s*\//.test(message),
                  );
              const {
                text: preparedText,
                launchInstructions,
                delivers: deliversHint,
              } = prepareRuntimeHint(session.harness, body, hint, latestHint);
              const ownerHintKey = `${session.id}\0owner`;
              const pendingOwner = codex
                ? ""
                : pendingRuntimeHint(ownerHintKey, thread, ownerInstructions);
              const text = pendingOwner
                ? prependOwnerPreferences(pendingOwner, preparedText)
                : preparedText;
              const deliversOwner = !codex && pendingOwner !== "" && text !== preparedText;
              const runtimeInstructions = [
                launchInstructions ? "" : hint,
                codexGoal ? goalContext : "",
                codexGoal ? rewindReplay : "",
              ]
                .filter(Boolean)
                .join("\n\n");
              const markHint = () => {
                if (deliversHint) markRuntimeHintDelivered(session.id, thread, hint);
                if (deliversOwner) markRuntimeHintDelivered(ownerHintKey, thread, pendingOwner);
              };
              const providerInput: SendTurnInput = {
                ...input,
                ...(requiredProviderSessionId === undefined ? {} : { requiredProviderSessionId }),
                ...(chatOnlyHistory === undefined ? {} : { chatOnlyHistory }),
                ...(!rewindReplay
                  ? { privateDelegateReplay: privateDelegateReplay(session, userBlockId) }
                  : {}),
                onAccepted: () => {
                  markAgentStartup(session.id, "promptSent");
                  markHint();
                  this.queueEvent(session.id, acceptReplay, active);
                },
                beforePrompt: async () => {
                  markAgentStartup(session.id, "sessionReady");
                  await releasePrompt();
                },
                text,
                skillText,
                ...(messageSources ? { messageSources } : {}),
                ...(launchInstructions !== undefined
                  ? { launchInstructions, launchInstructionsPending: deliversHint }
                  : {}),
                ...(launchMemory === undefined ? {} : { launchMemory }),
                ...(ownerInstructions ? { ownerInstructions } : {}),
                ...(codex && runtimeInstructions ? { runtimeInstructions } : {}),
                // Async so a 20 MB image does not stall every other RPC.
                attachments:
                  sentFiles &&
                  (await Promise.all(
                    sentFiles.map(async (file) =>
                      isVisionImage(file.mimeType) && file.path && file.size <= 20 * 1024 * 1024
                        ? {
                            ...file,
                            data: (await readFile(file.path)).toString("base64"),
                          }
                        : file,
                    ),
                  )),
              };
              const finalProviderInput = await (prepareSendPolicy?.(providerInput) ??
                provider.prepareOperationPolicy?.(providerInput) ??
                providerInput);
              if (this.running.get(session.id) !== active) throw new Error("Turn cancelled");
              if (this.closing || active.cancelled) throw new Error("Turn cancelled");
              // Saved first: after a crash, the handoff counts as maybe sent. The checks below
              // still run, and if one fails, `promptReleased` shows that nothing was sent.
              if (
                handoffOpen &&
                !(await this.saveHandoffDelivery(session.id, runId!, startHandoffDelivery))
              )
                throw new Error("Turn cancelled");
              await admitSend();
              markAgentStartup(session.id, "prepared");
              // A resumed Codex thread may go on with its goal without a prompt.
              if (!provider.awaitsBeforePrompt || session.providerGoal?.status === "active")
                await releasePrompt();
              active.providerEntered = true;
              await provider.send(finalProviderInput);
              markHint();
              endOperatorRun(this.store, session.id, runId);
              active.ending = true;
              await this.sessionScope(session.id, acceptReplay, true);
            }
          }
        } catch (reason) {
          failure = reason;
          error = reason instanceof Error ? reason.message : String(reason);
        }
        startup.end(!error ? "ok" : active.cancelled ? "cancelled" : "failed");
        endOperatorRun(this.store, session.id, runId);
        active.ending = true;
        ready();
        // Exact after-capture needs process retirement. Lightweight worktrees retain
        // the provider's warm binding after success. Failed/cancelled turns still
        // settle their writer before a follow-up can start.
        const cold =
          !active.filesTurn ||
          active.managedTurns.length ||
          this.closing ||
          active.cancelled ||
          active.persistenceFailed ||
          error;
        // Cleanup is best effort: a failure is a warning plus a recorded failure on the
        // activity, never a reason to leave the session "running" or lose the reply.
        let cleanupFailed = false;
        const soft = async (stage: ActiveHostTurn["failureStage"], work: () => unknown) => {
          active.failureStage = stage;
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            const pending = work();
            if (stage === "retirement") {
              await Promise.race([
                pending,
                new Promise<never>((_, reject) => {
                  timer = setTimeout(
                    () =>
                      reject(
                        new Error(
                          "Provider retirement is still pending; replacement remains guarded.",
                        ),
                      ),
                    20_000,
                  );
                }),
              ]);
            } else await pending;
          } catch (reason) {
            cleanupFailed = true;
            console.warn(`Session ${stage} cleanup failed; settling anyway:`, reason);
            active.activity?.recordFailure(reason);
          } finally {
            clearTimeout(timer);
          }
        };
        active.failureStage = "retirement";
        if (cold && active.admissionRefused && active.activity) {
          // A refused admission acquired nothing and never entered the provider: there is
          // nothing to stop or release. Warn and discard the record instead of letting it
          // fail every later shutdown.
          if (active.hostRun) this.runWriters.closeAdmission(active.hostRun);
          console.warn(`Provider admission refused for session ${session.id}:`, error);
          active.cleanup = Promise.resolve();
          active.activity.evict();
        } else if (cold) {
          if (active.hostRun) this.runWriters.closeAdmission(active.hostRun);
          if (active.activity) {
            this.retainProvider(session.id, provider);
            this.retainedWriterTurns.set(session.id, active);
          }
          await soft("retirement", () => this.stopOriginalTurn(session.id, active));
        } else {
          this.retainProvider(session.id, provider);
          this.retainedWriterTurns.set(session.id, active);
        }
        active.failureStage = "persistence";
        await this.store.assertAuthority(session.id, active.authorityGeneration);
        // Retire outstanding delivery work before exposing an idle session.
        await soft("delivery", () => active.steers);
        await soft("delivery", () => active.controls);
        if (active.hostRun) await soft("retirement", () => this.runWriters.finish(active.hostRun!));
        if (!cold) retainWarmActivity(active.activity);
        active.failureStage = "persistence";
        if (active.managed) {
          // Keep each accepted boundary independently; compaction never prunes this map.
          for (const boundary of active.managedTurns) {
            try {
              const record = await this.managedTurns!.history.end(boundary);
              if (record.after?.status !== "complete")
                throw new Error(
                  `Turn Git capture blocked: ${record.after?.status === "blocked" ? record.after.reason : "missing after capture"}`,
                );
            } catch (reason) {
              error = reason instanceof Error ? reason.message : String(reason);
            }
          }
        }
        // The file-history capture reads the whole workspace, which takes seconds on a large
        // checkout. Its writer is retired, so it is queued here and the session settles without
        // waiting for it. The checkpoint queue is first-in-first-out per session: the next
        // turn's baseline, a revert and a rewind all run after this capture.
        let fileHistoryCapture: Promise<unknown> | undefined;
        if (active.filesTurn) {
          const capture = this.checkpoints
            .finishFilesTurn(
              session.id,
              session.cwd,
              runId!,
              !!error || active.cancelled,
              // A turn stopped before its agent got any work changed nothing: settle without
              // rescanning.
              !active.promptReleased,
            )
            .catch((reason) => console.warn("Workspace checkpoint failed", reason))
            .finally(() => this.fileHistoryCaptures.delete(capture));
          this.fileHistoryCaptures.add(capture);
          fileHistoryCapture = capture;
        } else if (!active.managed) {
          await this.checkpoints
            .finish(session.id, session.cwd, runId!)
            .catch((reason) => console.warn("Workspace checkpoint failed", reason));
        }
        await this.sessionScope(
          session.id,
          async () => {
            await this.flush(session.id);
            if (this.running.get(session.id) === active) {
              this.live.delete(session.id);
              this.activeProgressClaims.delete(session.id);
            }
            const latest = await this.store.session(session.id);
            if (latest.runId === runId) {
              // Before the run settles as failed: that failure holds the queue with its reason.
              const requeued = await requeueUnsentRelay(this.steerQueue, latest, {
                runId: runId!,
                userBlockId,
                failure,
                stopped: active.cancelled,
              });
              const message = this.closing
                ? "Host stopped. This turn was interrupted."
                : active.persistenceFailed
                  ? "Session storage failed during this turn. Inspect its work before continuing."
                  : active.cancelled
                    ? "Stopped by you."
                    : error;
              const finalized =
                intent === "plan" && !message
                  ? {
                      ...requeued,
                      session: promoteLastAssistantToPlan(
                        stopStreaming(requeued.session),
                        `plan:${runId}`,
                      ),
                    }
                  : requeued;
              const settled = this.settled(
                finalized,
                this.closing || active.persistenceFailed ? "interrupted" : "idle",
                message,
                Date.now(),
                active.cancelled || this.closing ? "interrupt" : "error",
                !active.promptReleased,
              );
              await this.save(
                active.cancelled
                  ? { ...settled, session: markConversationTurnStopped(settled.session) }
                  : settled,
                { type: "settled", error, cancelled: active.cancelled },
              );
              await finishRunDuration(this.store, session.id, runId!);
            }
            // The settled state is saved: whatever happens next, drop the running entry.
            let bookkeepingComplete = false;
            try {
              if (cold) await soft("retirement", () => active.activity?.release());
              active.failureStage = "callback";
              // Steers still waiting for this run stay queued as ordinary rows, before the
              // queue is looked at again.
              await this.releaseSteers(session.id, runId!, active).catch((error) =>
                console.warn("Could not release waiting steers:", error),
              );
              if (active.cancelled) this.stopTurnChildren(session.id, active);
              await this.onSettled?.(session.id, {
                ...(active.cancelled ? { cancelled: true } : {}),
                ...(this.closing || active.persistenceFailed
                  ? {
                      interrupted: true,
                      reason: this.closing
                        ? "Host stopped. This turn was interrupted."
                        : "Session storage failed during this turn. Inspect its work before continuing.",
                    }
                  : {}),
                ...(!active.cancelled && !this.closing && error ? { error } : {}),
              });
              // stop/forget releases callbacks and native resources; bind only retained
              // provider conversation identity for an explicit future follow-up.
              const persisted = (await this.store.session(session.id)).session;
              if (persisted.providerSessionId)
                provider.bind(
                  session.id,
                  persisted.providerSessionId,
                  persisted.cwd,
                  persisted.providerAccountId,
                );
              if (!cleanupFailed) {
                active.activity?.bookkeepingFinished();
                bookkeepingComplete = true;
              }
            } finally {
              if (this.running.get(session.id) === active) {
                if (cold && active.activity && !cleanupFailed)
                  this.forgetRetiredProvider(session.id, provider);
                if (cold && !cleanupFailed && this.retainedWriterTurns.get(session.id) === active)
                  this.retainedWriterTurns.delete(session.id);
                if (
                  !cold &&
                  bookkeepingComplete &&
                  this.retainedWriterTurns.get(session.id) === active
                ) {
                  this.retainedWriterTurns.set(session.id, {
                    provider: active.provider,
                    activity: active.activity,
                    operationContext: active.operationContext,
                    authorityGeneration: active.authorityGeneration,
                    cleanup: active.cleanup,
                  });
                }
                this.running.delete(session.id);
              }
            }
          },
          // Persist earlier provider events before clearing their live state.
          true,
        );
        // The run itself ends only once its file history is complete.
        await fileHistoryCapture;
      })
      .catch(async (error) => {
        clearTimeout(this.live.get(session.id)?.timer);
        if (error instanceof HostAuthorityFenceError && !active.providerEntered) {
          // This source was refused before invoking a provider. Retire only its
          // own admission; never write the new generation or discover its child.
          await this.runWriters.finish(active.hostRun!);
          await this.stopOriginalTurn(session.id, active);
          active.activity?.bookkeepingFinished();
          await active.activity?.release();
          if (this.running.get(session.id) === active) {
            this.running.delete(session.id);
            if (this.live.get(session.id)?.value.runId === active.runId) {
              this.live.delete(session.id);
              this.activeProgressClaims.delete(session.id);
            }
          }
          return;
        }
        if (active.failureStage === "persistence") active.persistenceFailed = true;
        console.error(
          `Session ${active.failureStage} failed; retaining original cleanup:`,
          error instanceof Error ? error.message : "unknown error",
        );
        const failure = await this.retainTurnFailure(session.id, active, error);
        if (
          active.failureStage === "persistence" &&
          !(error instanceof HostAuthorityFenceError) &&
          failure === error &&
          !this.closing &&
          !this.store.db.restartRequired
        ) {
          this.retrySettlement(session.id, active);
          // Keep the existing recovery waiter contract: the original run is still held.
          return;
        }
        throw failure;
      });
    // Fire-and-forget dispatch has an observer; waitForRun/close still receive the real rejection.
    void active.done.catch(() => {});
  }

  /**
   * Compacts inside a message's run, before that message goes out. It is its own provider
   * operation, so a Stop reaches it and the message's own operation stays unused. A failure is
   * shown and the message is still sent: the provider keeps its own limit.
   */
  private async compactBeforeSend(
    active: ActiveHostTurn,
    input: HarnessSessionInput,
  ): Promise<void> {
    const { sessionId } = input;
    const { provider } = active;
    const assertCurrent = () => {
      if (this.closing || active.cancelled || this.running.get(sessionId) !== active)
        throw new Error("Turn cancelled");
    };
    const emit = (event: HarnessEvent) => {
      if (this.running.get(sessionId) !== active) return;
      resetCompactedRuntimeHint(sessionId, event);
      this.event(sessionId, active.runId, event);
    };
    const status = (running: boolean, text: string) =>
      emit({ type: "status", key: COMPACTION_STATUS_KEY, running, text });
    const events = hostCompactionEvents(true, emit);
    const sendContext = active.operationContext;
    const operationContext =
      sendContext && Object.freeze({ ...sendContext, operation: Object.freeze({}) });
    const base = { ...input, operationContext, onEvent: events.onEvent };
    const compactInput = await (provider.prepareOperationPolicy?.(base) ?? base);
    if (active.managedTurns[0])
      await this.managedTurns!.assertWritable(active.managedTurns[0].workspaceId);
    await this.store.assertAuthority(sessionId, active.authorityGeneration);
    const admission = this.commandAdmissions.getStore();
    if (admission) await admission.check({ phase: "provider", sessionId, runId: active.runId });
    await this.checkProviderSchedule(sessionId, active.runId);
    assertCurrent();
    active.operationContext = operationContext;
    active.providerEntered = true;
    status(true, compactingText());
    try {
      await provider.compact!(compactInput);
      assertCurrent();
      events.complete();
      status(false, compactedText());
    } catch (reason) {
      status(false, "");
      assertCurrent();
      console.warn("Compaction before a message failed:", reason);
      emit({
        type: "status",
        text: compactionFailedText(reason instanceof Error ? reason.message : undefined),
      });
    }
    active.operationContext = sendContext;
  }

  /** The writer scope for one session's work, never held while that session is busy. */
  private sessionScope<T>(id: string, work: () => T | Promise<T>, queued = false): Promise<T> {
    return this.operations.admit(id, (scoped) => this.store.db.scope(scoped), work, queued);
  }

  /**
   * One transaction around a command of this conversation and what belongs to it. It waits for the
   * conversation before it takes the writer: work that has the conversation may still have to write.
   */
  async commandTransaction<T>(id: string, work: () => Promise<T>): Promise<T> {
    await this.ready;
    return this.sessionScope(id, () => this.store.transaction(work, "critical"));
  }

  private queueEvent(id: string, work: () => Promise<void>, original: ActiveHostTurn): void {
    void this.sessionScope(id, work, true).catch(async (error) => {
      original.persistenceFailed = true;
      console.error("Session event persistence failed:", error);
      await this.retainTurnFailure(id, original, error);
    });
  }

  private event(
    id: string,
    runId: string,
    event: HarnessEvent,
    before?: () => Promise<void>,
    observedAt = Date.now(),
    liveOnly = false,
  ): void {
    const original = this.running.get(id);
    if (!original || original.runId !== runId) return;
    if (
      this.pendingEvents.add(id, {
        runId,
        event,
        observedAt,
        before,
        ...(liveOnly ? { liveOnly: true } : {}),
      })
    )
      this.queueEvent(id, () => this.drainEvents(id), original);
  }

  /** One authority check and one transcript copy per burst of deltas, not per token. */
  private drainEvents(id: string): Promise<void> {
    const pending = this.pendingEvents.take(id);
    const active = this.running.get(id);
    // Include events queued while the Stop transaction was committing. Keep billing,
    // resume identity and file attribution without reopening stopped output.
    const events = active?.cancelled
      ? pending.filter(
          ({ event, liveOnly }) =>
            !liveOnly &&
            (event.type === "usage" ||
              event.type === "turn.metrics" ||
              event.type === "session.started" ||
              event.type === "session.providerBound" ||
              event.type === "tool.updated"),
        )
      : pending;
    return drainPendingEvents(events, {
      live: () => this.live.get(id),
      assertAuthority: (generation) => this.store.assertAuthority(id, generation),
      applyOne: (item) =>
        this.applyEvent(id, item.runId, item.event, item.observedAt, item.liveOnly),
      recorded: (runId) => this.scheduleFlush(id, runId),
    });
  }

  private scheduleFlush(id: string, runId: string) {
    const live = this.live.get(id);
    const original = this.running.get(id);
    if (live && original?.runId === runId)
      live.timer ??= this.store.db.outsideScope(() =>
        setTimeout(() => {
          void this.scheduledFlush(id, original).catch((error) =>
            console.error("Could not save streamed output:", error),
          );
        }, FLUSH_MS),
      );
  }

  private async applyEvent(
    id: string,
    runId: string,
    event: HarnessEvent,
    observedAt: number,
    liveOnly = false,
  ): Promise<void> {
    const live = this.live.get(id);
    if (!live || live.value.runId !== runId || live.value.status !== "running") return;
    await this.store.assertAuthority(id, live.value.authorityGeneration);
    if (liveOnly) {
      if (event.type !== "tool.updated") return;
      const active = this.running.get(id);
      if (
        !active ||
        active.runId !== runId ||
        active.cancelled ||
        active.ending ||
        !isLiveToolOutput(live, event)
      )
        return;
      const callId = event.callId;
      const target = live.value.session.blocks.find((block) => block.tool?.callId === callId);
      if (!isRunningToolBlock(target)) return;
    }
    this.captureEventFiles(id, live.value.session.cwd, runId, event);
    if (event.type === "tool.updated" && this.running.get(id)?.cancelled) return;
    const automaticApproval =
      event.type === "approval.requested"
        ? await this.sessionToolApproval(live.value, event, observedAt)
        : undefined;
    if (automaticApproval === "deferred") return;
    if (event.type === "approval.requested" && event.sessionApprovalScope && !automaticApproval) {
      if (
        !event.occurrenceId ||
        !this.running.get(id)?.grantableApprovals?.has(event.occurrenceId)
      ) {
        const { sessionApprovalScope: _scope, ...request } = event;
        event = request;
      }
    }
    if (event.type === "approval.resolved" && event.occurrenceId)
      this.running.get(id)?.grantableApprovals?.delete(event.occurrenceId);
    // The host cannot read the desktop's settings; the turn carried them.
    if (event.type === "question.asked") {
      event = { ...event, occurrenceId: randomUUID() };
      this.questionReplyAuthors.delete(id);
    }
    const questionAuthor =
      event.type === "question.resolved" && event.decision === "answered"
        ? this.questionReplyAuthors.get(id)
        : undefined;
    const acceptedAuthor =
      questionAuthor &&
      questionAuthor.runId === runId &&
      questionAuthor.token === hostQuestionToken(live.value) &&
      JSON.stringify(questionAuthor.reply) ===
        JSON.stringify(event.type === "question.resolved" ? event.reply : undefined)
        ? questionAuthor.author
        : undefined;
    let session = applyHarnessEvent(live.value.session, event, {
      resumeAtReset: this.running.get(id)?.resumeAtReset ?? false,
    });
    if (automaticApproval) session = applyHarnessEvent(session, automaticApproval);
    if (acceptedAuthor && session.blocks.length > live.value.session.blocks.length) {
      const blocks = [...session.blocks],
        last = blocks.length - 1;
      blocks[last] = { ...blocks[last], author: acceptedAuthor };
      session = { ...session, blocks };
    }
    if (event.type === "question.resolved") this.questionReplyAuthors.delete(id);
    const activity = isSessionRunActivity(event, session !== live.value.session);
    if (session === live.value.session && !activity) return;
    const liveOutput = !automaticApproval && isLiveToolOutput(live, event);
    if (live.blockChanges) {
      const changed = changedBlocks(live.value.session.blocks, session.blocks);
      if (changed === undefined) live.blockChanges = undefined;
      else for (const [blockId, block] of changed) live.blockChanges.set(blockId, block);
    }
    markUnsaved(live);
    live.value = {
      ...live.value,
      session,
      ...(activity
        ? {
            runActivity: {
              runId,
              lastActivityAt: Math.max(
                observedAt,
                live.value.runActivity?.runId === runId
                  ? live.value.runActivity.lastActivityAt
                  : observedAt,
              ),
            },
          }
        : {}),
    };
    if (liveOutput) {
      // Live output: subscribers see it at the next flush window; nothing is written for it.
      live.volatile = true;
      this.scheduleFlush(id, runId);
      return;
    }
    trackToolBaseline(live, event);
    live.events.push(event);
    if (automaticApproval) live.events.push(automaticApproval);
    if (!BATCHED.has(event.type)) await this.flush(id);
    else this.scheduleFlush(id, runId);
    if (event.type === "background.updated" && event.tasks.length > 0 && event.agents === 0)
      this.onUnblocked?.();
  }

  // The checkpoint queue owns evidence and serializes it with finish/revert. Enqueue
  // before persisting the event, then let the file reads run without a database owner.
  private captureEventFiles(id: string, cwd: string, runId: string, event: HarnessEvent): void {
    const workspacePaths = () => {
      if (event.type !== "tool.started" && event.type !== "tool.updated") return [];
      const candidates = [
        ...(event.paths ?? []),
        ...(event.preview?.path ? [event.preview.path] : []),
      ];
      const inside: string[] = [];
      for (const candidate of candidates) {
        if (typeof candidate !== "string" || candidate.split(/[\\/]/).includes("..")) continue;
        try {
          const resolved = workspacePath(cwd, candidate);
          const rel = relative(cwd, resolved);
          if (rel) inside.push(rel);
        } catch {
          // Provider tools legitimately touch files outside the checkout (plans, scratch,
          // other repos); checkpoint attribution only tracks files inside the workspace.
        }
      }
      return inside;
    };
    if (
      event.type === "tool.started" &&
      event.fileChanges === undefined &&
      isEditTool(event.kind, event.title, event.preview)
    ) {
      const paths = workspacePaths();
      const active = this.running.get(id);
      if (paths.length && active?.runId === runId) {
        const preparation = this.store.db
          .outsideScope(() => this.checkpoints.prepareFilesTurn(id, cwd, runId, paths))
          .catch((error) => console.warn("File history edit preparation failed", error))
          .finally(() => {
            if (active.filePreparation === preparation) active.filePreparation = undefined;
          });
        active.filePreparation = preparation;
      }
    }
    if (
      event.type === "tool.updated" &&
      (event.status === "completed" || event.status === "success") &&
      (event.fileChanges !== undefined || isEditTool(event.kind, event.title, event.preview))
    ) {
      if (event.fileChanges !== undefined) {
        const changes = event.fileChanges;
        void this.store.db
          .outsideScope(() =>
            this.checkpoints.claimFilesProof(id, cwd, runId, event.callId, changes),
          )
          .catch((error) => console.warn("File history provider proof failed", error));
      } else {
        const paths = workspacePaths();
        if (paths.length)
          void this.store.db
            .outsideScope(() => this.checkpoints.claim(id, cwd, runId, paths))
            .catch((error) => console.warn("Checkpoint tool attribution failed", error));
      }
    }
  }

  private async sessionToolApproval(
    value: HostSession,
    event: Extract<HarnessEvent, { type: "approval.requested" }>,
    observedAt: number,
  ): Promise<Extract<HarnessEvent, { type: "approval.resolved" }> | "deferred" | undefined> {
    const id = value.session.id;
    const active = this.running.get(id);
    const occurrence = event.occurrenceId;
    if (
      event.sessionApprovalScope !== CLAUDE_WORKSPACE_GLOB ||
      !isApprovalOccurrenceId(occurrence) ||
      !active?.approvalCwd ||
      active.cancelled ||
      active.ending ||
      this.closing ||
      value.session.blocks.some(
        ({ approval }) =>
          approval?.occurrenceId === occurrence ||
          (approval?.requestId === event.requestId && !approval.decided),
      )
    )
      return undefined;
    const owner = sessionApprovalOwner(value, active.approvalCwd);
    if (!owner) return undefined;
    if (!this.sessionApprovalGrants.allows(id, owner, CLAUDE_WORKSPACE_GLOB)) {
      (active.grantableApprovals ??= new Set()).add(occurrence);
      return undefined;
    }
    const preparation = active.filePreparation;
    if (preparation) {
      // Pause this approval outside the writer, then recheck the original run and grant.
      this.store.db.outsideScope(() => {
        void preparation
          .then(() => this.event(id, active.runId, event, undefined, observedAt))
          .catch((error) => console.warn("Could not resume deferred tool approval", error));
      });
      return "deferred";
    }
    // Use the same scheduling, authority and original-provider checks as an explicit approval.
    try {
      await this.checkProviderSchedule(id, active.runId);
      await this.store.assertAuthority(id, active.authorityGeneration);
    } catch {
      return undefined;
    }
    if (
      this.closing ||
      this.running.get(id) !== active ||
      this.live.get(id)?.value !== value ||
      active.cancelled ||
      active.ending ||
      !this.sessionApprovalGrants.allows(id, owner, CLAUDE_WORKSPACE_GLOB) ||
      active.provider.approve(id, event.requestId, "allow", occurrence, CLAUDE_WORKSPACE_GLOB) !==
        true
    )
      return undefined;
    return {
      type: "approval.resolved",
      requestId: event.requestId,
      occurrenceId: occurrence,
      decision: "allow",
    };
  }

  private settled(
    value: HostSession,
    status: "idle" | "interrupted",
    message?: string,
    endedAt = Date.now(),
    notice: "error" | "interrupt" = "interrupt",
    /** The caller knows that the provider was never called. */
    unsent = false,
  ): HostSession {
    const stopped = stopStreaming(
      value.session,
      endedAt,
      notice === "error" && !!message,
      notice === "error" ? "failed" : "stopped",
    );
    const handoff = settleHandoffDelivery(stopped, value.runId, unsent);
    const session = {
      ...handoff.session,
      // A steer that was never written has no place in the transcript: its queue row runs next.
      blocks: handoff.session.blocks
        .filter((block) => block.followUpDelivery !== "pending")
        .map((block) =>
          block.role === "plan" && block.plan?.status === "building"
            ? {
                ...block,
                plan: {
                  ...block.plan,
                  status: status === "idle" && !message ? ("built" as const) : ("ready" as const),
                },
              }
            : block,
        ),
    };
    if (handoff.notice)
      session.blocks.push({
        id: randomUUID(),
        role: "system",
        notice: "info",
        text: handoff.notice,
      });
    if (message)
      session.blocks.push({
        id: randomUUID(),
        role: "system",
        notice,
        text: message,
        streaming: false,
      });
    return { ...value, status, session };
  }

  /** Wait only for the owned turn, including provider and checkpoint cleanup. */
  async commandDelivery(
    sessionId: string,
    runId: string | undefined,
    commandId: string,
    steer: boolean,
    signal: AbortSignal,
  ): Promise<"delivered" | "not_delivered" | "unknown"> {
    const pending = this.dispatching.get(sessionId);
    if (pending && pending.runId === runId) await pending.settled;
    const active = this.running.get(sessionId);
    const original = active?.runId === runId ? active : undefined;
    if (steer) return this.steerDelivery(sessionId, commandId, original, signal);
    const deadline = Date.now() + 10_000;
    while (!signal.aborted && Date.now() < deadline) {
      const version = this.store.changes.version;
      const current = await this.store.session(sessionId);
      const block = current.session.blocks.find((item) => item.id === commandId);
      if (!block) return "unknown";
      if (original?.accepted) return "delivered";
      if (current.runId !== runId || current.status !== "running") return "unknown";
      await this.store.changes.wait(deadline, () => signal.aborted, version, signal);
    }
    return "unknown";
  }

  /**
   * Waits for a steer that no owner's client sent (run-only) to be written or to become certainly
   * undeliverable. `not_delivered` only when the message can no longer be written: its run ended,
   * the Host dropped it, or the sender gave up (deadline or abort) while it was still unclaimed
   * and the row was withdrawn in one atomic step. A row the Host claimed is `unknown`.
   */
  private async steerDelivery(
    sessionId: string,
    commandId: string,
    original: ActiveHostTurn | undefined,
    signal: AbortSignal,
  ): Promise<"delivered" | "not_delivered" | "unknown"> {
    let steersSettled = !original;
    if (original) {
      const settled = () => {
        steersSettled = true;
        this.store.changes.notify();
      };
      void original.steers.then(settled, settled);
    }
    const deadline = Date.now() + 10_000;
    for (;;) {
      const version = this.store.changes.version;
      const queue = await this.steerQueue?.get(sessionId);
      // The block is read after the queue: a row is removed only after its block was written.
      const block = (await this.store.session(sessionId)).session.blocks.find(
        (item) => item.id === commandId,
      );
      if (block) {
        if (!block.followUpDelivery && !block.draft) return "delivered";
        if (block.followUpDelivery === "uncertain" && steersSettled) return "unknown";
      } else {
        const row = queue?.messages.find((entry) => entry.id === commandId);
        // Gone with no block: it was never written (dropped at the end of its run, withdrawn,
        // refused by the provider, or removed by the owner).
        if (!row) return "not_delivered";
        if (row.deliveryUnknown) return "unknown";
      }
      if (signal.aborted || Date.now() >= deadline) {
        const withdrawn = await this.steerQueue?.withdrawRunOnly(sessionId, commandId);
        if (withdrawn === "withdrawn") return "not_delivered";
        // It was claimed in the meantime (or its block appeared): look once more, then give up.
        if (withdrawn === "gone" || withdrawn === undefined) {
          const written = (await this.store.session(sessionId)).session.blocks.find(
            (item) => item.id === commandId,
          );
          return written && !written.followUpDelivery && !written.draft
            ? "delivered"
            : written
              ? "unknown"
              : "not_delivered";
        }
        return "unknown";
      }
      await this.store.changes.wait(
        Math.min(deadline, Date.now() + 100),
        () => signal.aborted,
        version,
        signal,
      );
    }
  }
  /** A provider question-resolved event proves submission, not model consumption. */
  async questionAnswerDelivery(
    sessionId: string,
    runId: string,
    operationId: string,
    signal: AbortSignal,
  ): Promise<{
    delivery: "submitted" | "unknown";
    answeredBlockId?: string;
    turnBlockId?: string;
  }> {
    const deadline = Date.now() + 10000;
    while (!signal.aborted && Date.now() < deadline) {
      const version = this.store.changes.version,
        current = await this.store.session(sessionId);
      const block = current.session.blocks.find(
        (item) =>
          item.author?.kind === "assistant" &&
          item.author.reason === "answer" &&
          item.author.operationId === operationId &&
          !!item.questionAnswers?.length,
      );
      if (block && current.runId === runId)
        return {
          delivery: "submitted",
          answeredBlockId: block.id,
          ...(block.continuationOf ? { turnBlockId: block.continuationOf } : {}),
        };
      if (
        current.runId !== runId ||
        current.status !== "running" ||
        current.session.pendingQuestion?.delivery === "unknown" ||
        current.session.pendingQuestion?.delivery === "failed"
      )
        return { delivery: "unknown" };
      await this.store.changes.wait(deadline, () => signal.aborted, version, signal);
    }
    return { delivery: "unknown" };
  }
  async waitForRun(sessionId: string, runId: string | undefined): Promise<void> {
    await this.ready;
    // An accepted turn may not have installed its active run yet; its receipt names it.
    const dispatch = this.dispatching.get(sessionId);
    if (dispatch && runId !== undefined && dispatch.runId === runId) await dispatch.settled;
    const active = this.running.get(sessionId);
    if (!active) return;
    if (active.runId !== runId) throw new Error("The session has a different active turn.");
    await active.done;
    // A follow-up turn may already run while this one finished its file history.
    if (this.running.get(sessionId) === active)
      throw new Error("Session cleanup is still pending.");
  }

  close(): Promise<void> {
    return (this.closePromise ??= this.closeOwned());
  }

  private async closeOwned(): Promise<void> {
    this.closing = true;
    this.checkpoints.close();
    for (const id of this.running.keys()) endOperatorRun(this.store, id);
    this.sessionApprovalGrants.clear();
    // Revoke every original scope immediately; process shutdown can stay held.
    this.runWriters.seal();
    await this.ready;
    for (const timer of this.retryTimers.values()) clearTimeout(timer);
    this.retryTimers.clear();
    const failures: unknown[] = [];
    const join = async (work: Iterable<Promise<unknown>>) => {
      for (const result of await Promise.allSettled(work)) {
        if (result.status === "rejected") failures.push(result.reason);
      }
    };
    const originals = [...this.running];
    const stops = new Map<HostProvider, Map<string, Promise<void>>>();
    const retainStop = (id: string, provider: HostProvider, start: () => Promise<void>) => {
      const owned = stops.get(provider) ?? new Map<string, Promise<void>>();
      if (owned.has(id)) return;
      stops.set(provider, owned);
      let work: Promise<void>;
      try {
        work = start();
      } catch (error) {
        work = Promise.reject(error);
      }
      owned.set(id, work);
      void work.catch(() => {});
    };
    // Capture every original cohort and method before awaiting any stop/store call.
    for (const [id, active] of originals)
      if (active.activity) retainStop(id, active.provider, () => this.stopOriginalTurn(id, active));
    const remaining = [
      ...[...this.retainedProviders].flatMap(([id, providers]) =>
        [...providers].map((provider) => ({ id, provider })),
      ),
      ...this.activityProviders.values(),
    ];
    for (const { id, provider } of remaining) {
      const stop = provider.stop;
      retainStop(id, provider, () =>
        this.store.db.outsideScope(() => stopCapturedProvider(id, () => stop.call(provider, id))),
      );
    }
    await join(
      [...stops].flatMap(([provider, owned]) =>
        [...owned].map(async ([id, work]) => {
          await work;
          this.forgetRetiredProvider(id, provider);
        }),
      ),
    );
    await join(originals.map(([, active]) => active.done));
    await join([...this.fileHistoryCaptures]);
    await join([...this.titleRoutingWork]);
    await join(this.recoveryWork.values());
    await join([this.operations.drain()]);
    await join([this.providerActivities.drain()]);
    await join([this.runWriters.drain()]);
    // A turn still held by persistence recovery gets one last write; a batch that still
    // cannot be written is preserved as evidence before the process ends.
    await join(
      [...this.live.keys()].map((id) =>
        this.flush(id).catch(async (error) => {
          await this.preserveHeldBatch(id, "shutdown");
          throw error;
        }),
      ),
    );
    await join([this.store.flushAll()]);
    if (failures.length) throw new AggregateError(failures, "Host session shutdown failed.");
  }
}
import { readHostAgentDefaults } from "./settings-defaults/read-defaults";
