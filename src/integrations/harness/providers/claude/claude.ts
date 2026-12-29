import { bykitLaunchChanged } from "../../core/bykitLaunch";
import { errorText } from "../../../../shared/lib/errors";
import {
  queueProviderOperation,
  retireProviderEpoch,
  assertProviderOperation,
  observeProviderProcess,
  finishProviderOperation,
  cancelQueuedOperation,
  ownsOperation,
  processTarget,
  operationContext,
  type HarnessOperationContext,
  captureByteTurnWriter,
  type ByteTurnWriter,
} from "../turnWriter";

import { killChild } from "../../core/child";
import {
  conversationToolsBridge,
  hubPermissionScope,
  hubToolIdentity,
  type ConversationToolsBridge,
} from "../../core/conversationToolsBridge";
import { formatPreToolHookCommand } from "../../core/preToolHookCommand";
import { ClaudeQueryFence } from "./claudeQueryFence";
import { ClaudeCommandLedger } from "./claudeCommandLedger";
import { isReplayableRecord, timestampOf, userPromptText } from "./claudeTranscriptRecords";
import {
  announceSlowProviderStartup,
  PROVIDER_STARTUP_TIMEOUT_MS,
} from "../../core/providerStartupStatus";
import {
  createProviderRetirementLedger,
  preserveProviderFailure,
} from "../../core/providerRetirement";
import {
  createApprovalOccurrenceId,
  isApprovalOccurrenceId,
} from "../../../../shared/model/approvalOccurrence";
import {
  CLAUDE_WORKSPACE_GLOB,
  type SessionApprovalScope,
} from "../../../../shared/model/sessionApprovalGrant";
import {
  runNativeOutputWork,
  nativeOutputSink,
  captureNativeOutputWork,
  captureNativeOutputCurrentEvent,
  scheduleNativeOutputCallback,
  cancelNativeOutputCallback,
} from "../../core/nativeOutputDelivery";
import { continueAfterFailure } from "../../../../shared/lib/promiseQueue";
import { deliverQuestionReply, type QuestionDelivery } from "../questionDelivery";
import { TurnLatch } from "../../../../shared/lib/turnLatch";
import { nativeModelId } from "../../../../features/sessions/model/models";
import { sessionErrorPresentation } from "../../../../shared/model/sessionErrorPresentation";
import type { SearchSource } from "../../../../shared/model/searchSources";
import { sameProviderAccountId } from "../../../../features/providers/model/providerAccounts";
import type {
  Attachment,
  RuntimeMode,
  TaskListItem,
  TaskListMeta,
  UsageLimit,
} from "../../../../features/sessions/model/session";
import { loadClaudeHooks } from "../../../../features/settings/model/claudeHooksSetting";
import {
  resolveClaudeBinary,
  spawnChild,
  watchChild,
  writeChild,
  readHarnessTaskOutput,
} from "../../core/child";
import { markAgentStartup } from "../../core/agentStartup";
import {
  loadClaudeWorkflowArtifacts,
  workflowReference,
  type ClaudeWorkflowReference,
} from "./claudeWorkflowArtifacts";
import { additionalDirsFor } from "../../core/additionalDirs";
import {
  askUserQuestionAllowInput,
  asRecord,
  assistantMessageId,
  assistantTextBlocks,
  errorFromAssistant,
  assistantThinkingBlocks,
  assistantToolUses,
  contextFromResult,
  usageFromResult,
  contextUsedFromAssistant,
  turnMetricsFromResult,
  buildClaudeSpawnArgs,
  buildClaudeUserMessage,
  claudeInitCommands,
  buildControlRequest,
  buildControlResponse,
  claudeAutoCompactSettings,
  claudeSettingsKey,
  extractAskUserQuestionTitle,
  extractExitPlanModePlan,
  inputJsonDeltaFromEvent,
  isAgentTaskType,
  isClaudeUltracodeEffort,
  claudeSessionApprovalScope,
  isReplayedTaskNotificationResult,
  isSubagentMessage,
  isTerminalAgentTaskStatus,
  isTodoTool,
  applyClaudeTaskTool,
  isUsageLimitResult,
  isUsageLimitText,
  claudeExitMessage,
  pushClaudeStderrTail,
  normalizeClaudeCliEffort,
  parseBackgroundTasks,
  parseControlCancelId,
  parseControlRequest,
  parseControlResponse,
  parseJsonLine,
  parseTaskNotification,
  parseTaskProgress,
  parseTaskStarted,
  parseTaskUpdated,
  parseToolProgress,
  taskListFromTodos,
  previewFromTool,
  resolveClaudeApiModelId,
  sessionIdFromMessage,
  statusTextFromSystem,
  retryFromSystem,
  streamDeltaFromEvent,
  stringField,
  summarizeToolRequest,
  toClaudePermissionResult,
  toolKindFromName,
  serverToolResultFromEvent,
  serverToolResultsFromAssistant,
  toolResultsFromUserMessage,
  toolStartFromEvent,
  toolTitle,
  createJsonRecordAccumulator,
  turnStatusFromResult,
  usageLimitFromRateLimitEvent,
  type ClaudeAgentTaskNotification,
  type ClaudeCliSettings,
  type ClaudeControlRequest,
} from "./claudeProtocol";
import { claudeNativeLaunch } from "./claudeNativeLaunch";
import {
  claudeMemory,
  claudeSkillDelivery,
  claudeSnapshotArgs,
  claudeSnapshotRefused,
  forgetClaudeSnapshot,
  observeClaudeSkills,
  resetClaudeSkillsForTest,
} from "./claudeSkills";
import type { ClaudeSkillDelivery } from "./claudeSpawnInput";
import { bycodaMcpOnly, leanContext } from "../../core/nativeToolLimits";
import { compactionPhaseFromSystem } from "./claudeCompaction";
import {
  compactingText,
  COMPACTION_STATUS_KEY,
} from "../../../../features/sessions/model/compactionStatus";
import {
  compactionFailedText,
  messageStoppedBeforeSentText,
  savedConversationUnavailableText,
  steerNotReadText,
  turnFinishedFollowUpText,
} from "../../core/providerNotices";
import { t } from "../../../../shared/i18n/core";
import { agentFallbackCallId, resolveStopTargets, settledTaskStatus } from "./claudeStopTask";
import { foregroundSubagents, moveAnswered, moveLimit } from "./claudeSubagentMove";
import { isAgentToolName } from "../../core/preview";
import { forgetSessionCommands, reportSessionCommands } from "../../core/reportedCommands";
import { snapshotRemainder } from "../../core/streamText";
import { withTimeout } from "../../../../shared/lib/withTimeout";
import {
  questionPromptTitle,
  questionsFromUnknown,
  type UserQuestionReply,
} from "../../../../features/sessions/model/userQuestion";
import type {
  ApprovalDecision,
  CompactContextInput,
  HarnessEvent,
  HarnessSessionInput,
  SendTurnInput,
  SteerTurnInput,
} from "../../core/types";
import { TurnNotReadyError } from "../../core/types";
import { requireProviderSession } from "../../core/providerSession";

/**
 * A PermissionRequest hook can decide before the user touches the prompt; Claude
 * then cancels the control request out from under us. That is not a rejection,
 * so it gets its own outcome instead of being folded into "deny".
 */
type ApprovalOutcome = ApprovalDecision | "cancelled" | SessionApprovalScope;

type PendingApproval = {
  responded?: true;
  sessionApprovalScope?: SessionApprovalScope;
  occurrenceId: string;
  requestId: string;
  input: Record<string, unknown>;
  resolve: (decision: ApprovalOutcome) => void;
};

type PendingQuestion = QuestionDelivery & {
  requestId: string;
  event: Extract<HarnessEvent, { type: "question.asked" }>;
  resolve: (reply: UserQuestionReply | "cancelled") => void;
};

type InFlightTool = {
  id: string;
  name: string;
  confirmedTopLevel?: boolean;
  input: Record<string, unknown>;
  inputJson: ReturnType<typeof createJsonRecordAccumulator>;
  title: string;
  outputPath?: string;
};

type LiveAgentTask = {
  taskId: string;
  toolUseId?: string;
  description: string;
  taskType: string;
  backgrounded: boolean;
  /** Spawned from inside another subagent; a steer never moves it. */
  nested: boolean;
  /**
   * A steer asked Claude to move this subagent to the background and the answer is not in yet.
   * Its Agent call may return at once with a launch notice or with its real report, so the
   * result is held until the answer says which (`heldResults`).
   */
  moveRequested?: boolean;
  heldResults?: HeldToolResult[];
};

type HeldToolResult = {
  rec: Record<string, unknown>;
  workflow: ReturnType<typeof workflowReference>;
  result: ReturnType<typeof toolResultsFromUserMessage>[number];
};

type BackgroundTask = {
  description: string;
  toolUseId?: string;
  outputPath?: string;
  taskType?: string;
};

import { createChildProcessHandle, type ChildProcessHandle } from "../../core/child";

const operationTailsBySession = new Map<string, Promise<unknown>>();

const retirements = createProviderRetirementLedger("claude.main", killChild);

type Live = {
  launchInstructions?: string;
  launchMemory?: string;
  /** What this process was started with, to compare with the list Claude reports. */
  skills?: ClaudeSkillDelivery;
  operation?: object;
  /** Transcript replay has no process; it must never acquire a current child. */
  handle?: ChildProcessHandle;
  cwd: string;
  claudeSessionId: string;
  providerAccountId?: string;
  runtimeMode: RuntimeMode;
  planning: boolean;
  settingsKey: string;
  privateDelegateHistory: boolean;
  privateDelegateReplayPending: boolean;
  onEvent: (event: HarnessEvent) => void;
  approvals: Map<number, PendingApproval>;
  questions: Map<number, PendingQuestion>;
  visibleQuestionId: number | null;
  nextApprovalUiId: number;
  nextControlId: number;
  /** Undefined before the first request, null after it settles. */
  contextWindowRequestId?: string | null;
  contextModel?: string;
  contextCapacity?: { model: string; window: number };
  toolsByIndex: Map<number, InFlightTool>;
  toolsById: Map<string, InFlightTool>;
  /** Server tools (advisor, web search) started and not yet answered, by call id. */
  openServerTools: Set<string>;
  /** The open server tools were called by an earlier message than the one now streaming. */
  serverToolsDeferred: boolean;
  agentTasks: Map<string, LiveAgentTask>;
  /** Answers to the `background_tasks` requests a steer sent, by control request id. */
  moveWaiters: Map<string, (payload: Record<string, unknown> | null) => void>;
  /** Stop was asked: a steer waiting on a move must not write after it. Set before any await. */
  stopRequested: boolean;
  /** Wakes a steer that waits on move answers, without settling them (Stop). */
  releaseMoveWait: (() => void) | null;
  /**
   * Every task Claude still runs for this session, by id: subagents, shells it
   * backgrounded, monitors. Each one ends in a notification that wakes Claude
   * for another turn, so the Bycoda turn stays open until they are done.
   */
  backgroundTasks: Map<string, BackgroundTask>;
  /** Rows shown for tasks still running when Claude yielded, by task id. */
  backgroundRows: Map<string, string>;
  outputWatches: Map<string, { stop: () => void; finish: () => void }>;
  workflowWatches: Map<string, { stop: () => void; finish: (status: string) => void }>;
  workflowOutcomes: Map<string, string>;
  /** Tasks the user asked to stop, and the calls that stand for them. */
  stoppedTasks: Set<string>;
  stoppedCalls: Set<string>;
  /** A task finished after Claude yielded; its follow-up turn is on the way. */
  awaitingResume: ReturnType<typeof setTimeout> | null;
  /**
   * A task finished while Claude was still working and Claude has not read its notification yet.
   * It reads it with its next tool result, or, when it replies without one, in a follow-up turn.
   */
  unreadTaskNotice: boolean;
  /** Last background list sent to the UI, to skip repeats. */
  backgroundKey: string;
  /** Finished-subagent notes held until Claude picks the thread back up. */
  taskNotes: string[];
  /** TaskCreate/TaskUpdate items, keyed by Claude's task id. */
  claudeTasks: Map<string, TaskListItem>;
  turnResultSeen: boolean;
  queryFence: ClaudeQueryFence;
  commands: ClaudeCommandLedger;
  queryGeneration: number | null;
  /** Latest `rate_limit_event` refused requests; reported when the turn ends. */
  usageLimit: Pick<UsageLimit, "resetsAt" | "reason"> | null;
  /** Claude's own limit wording from stderr, shown when it exits at the limit. */
  usageLimitText: string | null;
  /** Last stderr lines, kept to explain an unexpected exit. */
  stderrTail: string[];
  /** One failure can arrive as assistant, result and rejected promise in this turn. */
  reportedTurnErrors: Set<string>;
  cancelled: boolean;
  muteUpdates: boolean;
  turns: Promise<void>;
  turnDone: (() => void) | null;
  turnFailed: ((error: Error) => void) | null;
  turnEndPending: boolean;
  activeTurn: boolean;
  initDone: (() => void) | null;
  initialized: boolean;
  exitError: Error | null;
  emittedAssistant: string;
  emittedReasoning: string;
  pendingAssistantBoundary: boolean;
  manualCompaction: boolean;
  compactionConfirmed: boolean;
};

type Resume = {
  sessionId: string;
  cwd: string;
  providerAccountId?: string;
};

/**
 * Claude answers `initialize` in 2-6 s when idle. A cold start loads plugins, hooks and MCP servers
 * first, and one slow server alone may use the shared 30 s limit, so Claude gets twice that. A
 * process that exits is still reported at once.
 */
const INIT_TIMEOUT_MS = PROVIDER_STARTUP_TIMEOUT_MS * 2;
/** Claude is running but did not answer `initialize`. Nothing but that request was sent to it. */
class ClaudeInitializeTimeoutError extends Error {}
/**
 * How long a finished background task may take to wake Claude before the turn
 * is let go anyway. The follow-up turn normally starts within a second or two.
 */
const RESUME_GRACE_MS = 15_000;
const STOPPED_DETAIL = "Stopped by you.";

const liveByThread = new Map<string, Live>();
const startingByThread = new Map<
  string,
  { handle: ChildProcessHandle; operation?: object; live?: Live }
>();
const resumeByThread = new Map<string, Resume>();
/**
 * Claude task lists outlive a Live: a restart that resumes the conversation
 * keeps its task ids, so later TaskUpdate calls must find earlier tasks. Task
 * ids belong to one Claude conversation, so each map records which one.
 */
const tasksByThread = new Map<
  string,
  { providerSessionId: string; tasks: Map<string, TaskListItem> }
>();
/** Task-list block key for TaskCreate/TaskUpdate items. */
const CLAUDE_TASKS_KEY = "claude-tasks";
const cancelledThreads = new Set<string>();
const cancelEpochByThread = new Map<string, object>();

let resolveClaudeBinaryImpl: () => Promise<{ path: string }> = resolveClaudeBinary;

/** Test seam. */
export function setClaudeBinaryResolver(fn: () => Promise<{ path: string }>): void {
  resolveClaudeBinaryImpl = fn;
}

export async function sendClaudeTurn(input: SendTurnInput): Promise<void> {
  assertProviderOperation(input.operationContext);
  cancelledThreads.delete(input.sessionId);
  const cancelEpoch = cancelEpochByThread.get(input.sessionId);

  input = { ...input };

  try {
    const original = liveByThread.get(input.sessionId) ?? startingByThread.get(input.sessionId);
    if (original?.handle) observeProviderProcess(input, original.handle);
    return await queueProviderOperation(
      operationTailsBySession,
      input.sessionId,
      input.operationContext,
      async () => {
        let live: Live;
        try {
          live = await ensureLive(input);
          await input.beforePrompt?.();
          // It can exit during that wait, when no turn is there to report it.
          if (live.exitError) throw live.exitError;
        } catch (error) {
          cancelledThreads.delete(input.sessionId);
          throw error;
        }
        if (cancelledThreads.delete(input.sessionId)) {
          input.onEvent({ type: "status", text: messageStoppedBeforeSentText() });
          return;
        }

        if (live.handle) observeProviderProcess(input, live.handle);
        const bindWriter = captureByteTurnWriter(
          live.handle,
          input.nativeControlTurn,
          input.operationContext,
        );
        live.turns = continueAfterFailure(live.turns, async () => {
          const writer = await bindWriter();
          if (cancelEpochByThread.get(input.sessionId) !== cancelEpoch) {
            input.onEvent({ type: "status", text: messageStoppedBeforeSentText() });
            return;
          }
          requireProviderSession(input.requiredProviderSessionId, live.claudeSessionId);
          live.queryFence.assertReady();
          live.onEvent = input.onEvent;
          live.runtimeMode = input.runtimeMode;
          live.cancelled = false;
          live.stopRequested = false;
          live.muteUpdates = false;
          try {
            await runTurn(live, input, writer);
          } catch (error) {
            if (live.cancelled) return;
            throw error;
          }
        });
        await live.turns;
      },
    );
  } finally {
    finishProviderOperation(input.operationContext);
  }
}

export async function compactClaudeContext(input: CompactContextInput): Promise<void> {
  assertProviderOperation(input.operationContext);
  const cancelEpoch = cancelEpochByThread.get(input.sessionId);

  input = { ...input };

  try {
    const original = liveByThread.get(input.sessionId) ?? startingByThread.get(input.sessionId);
    if (original?.handle) observeProviderProcess(input, original.handle);
    return await queueProviderOperation(
      operationTailsBySession,
      input.sessionId,
      input.operationContext,
      async () => {
        const chrome = await chromeAccess(input);
        const bykitHook = await bykitHookCommand(input);
        // A delegated child gets its parent's wired Hub servers too, so it follows republishing.
        const bridge = await conversationToolsBridge(input.sessionId);
        const bycodaHook = await bycodaPreToolHookCommand(input, bridge);
        const mcpGeneration = bridge?.externalMcp?.generation;
        const skills = await claudeSkillDelivery(input);
        const settingsKey = settingsKeyFor(
          input,
          chrome,
          mcpGeneration,
          bykitHook,
          bycodaHook,
          skills?.key,
        );
        let live = liveByThread.get(input.sessionId);
        if (!live || live.cwd !== input.cwd || live.settingsKey !== settingsKey) {
          live = await ensureLive(input);
        }
        if (cancelledThreads.delete(input.sessionId)) {
          input.onEvent({ type: "status", text: messageStoppedBeforeSentText() });
          return;
        }

        if (live.handle) observeProviderProcess(input, live.handle);
        const bindWriter = captureByteTurnWriter(
          live.handle,
          input.nativeControlTurn,
          input.operationContext,
        );
        live.turns = continueAfterFailure(live.turns, async () => {
          const writer = await bindWriter();
          if (cancelEpochByThread.get(input.sessionId) !== cancelEpoch) {
            input.onEvent({ type: "status", text: messageStoppedBeforeSentText() });
            return;
          }
          live.queryFence.assertReady();
          live.onEvent = input.onEvent;
          live.runtimeMode = input.runtimeMode;
          live.cancelled = false;
          live.stopRequested = false;
          live.muteUpdates = false;
          live.manualCompaction = true;
          live.compactionConfirmed = false;
          try {
            await runTurn(
              live,
              {
                ...input,
                modelSettings: undefined,
                text: "/compact",
                attachments: [],
              },
              writer,
            );
            if (!live.compactionConfirmed) {
              throw new Error("Claude Code did not confirm context compaction");
            }
          } catch (error) {
            if (live.cancelled) return;
            throw error;
          } finally {
            live.manualCompaction = false;
          }
        });
        await live.turns;
      },
    );
  } finally {
    finishProviderOperation(input.operationContext);
  }
}

/** A Host receipt must not accept a follow-up the live CLI cannot track. */
export function claudeSteerReady(sessionId: string): boolean {
  const live = liveByThread.get(sessionId);
  return !!live?.activeTurn && !live.cancelled && live.commands.tracksCommands;
}

export async function steerClaudeTurn(input: SteerTurnInput): Promise<void> {
  assertProviderOperation(input.operationContext);

  input = { ...input };

  const live = liveByThread.get(input.sessionId);
  if (!live?.activeTurn) throw new TurnNotReadyError(turnFinishedFollowUpText());
  if (!ownsOperation(input.operationContext, live.handle, live.operation))
    throw new TurnNotReadyError("Provider operation replaced before steer");

  // Without a command lifecycle a result cannot be tied to its input, so the
  // composer keeps the message queued until the current turn has settled.
  const notReady = "Claude follow-up is waiting for the current query to finish.";
  if (!live.commands.tracksCommands) throw new TurnNotReadyError(notReady);
  const writer = await captureByteTurnWriter(
    live.handle,
    input.nativeControlTurn,
    input.operationContext,
  )();
  // Before anything is written, also the move below. It is checked again after that wait.
  requireProviderSession(input.requiredProviderSessionId, live.claudeSessionId);
  // A subagent still in the foreground would hold the steer until it returns: ask Claude to move
  // it to the background first (at most `moveLimit.ms` in total, and the steer goes out whatever
  // the answers). Never a command, a nested task or one already in the background.
  await moveForegroundSubagents(live, writer);
  // A turn that ended meanwhile would make this message an untracked query; a Stop that came
  // during the wait wins, and nothing is written.
  if (!live.activeTurn || live.cancelled || live.stopRequested)
    throw new TurnNotReadyError(notReady);
  if (!ownsOperation(input.operationContext, live.handle, live.operation))
    throw new TurnNotReadyError("Provider operation replaced before steer");
  requireProviderSession(input.requiredProviderSessionId, live.claudeSessionId);
  const { text, skillText, attachments } = input;
  const message = buildClaudeUserMessage({
    text,
    skillText,
    attachments,
    effort: input.modelSettings?.effort,
    // Never "now": it makes Claude Code cancel the tool calls in flight. A steer waits behind them.
    priority: "next",
  });
  if ((message.message as { content: unknown[] }).content.length === 0) return;
  const uuid = crypto.randomUUID();
  message.uuid = uuid;
  live.commands.track(uuid);
  await writeJson(live, message, writer).catch((error: unknown) => {
    live.commands.forget(uuid);
    throw error;
  });
}

export function respondClaudeApproval(
  sessionId: string,
  requestId: number,
  decision: ApprovalDecision,
  approvalOccurrenceId?: string,
  scope?: SessionApprovalScope,
): boolean {
  const live = liveByThread.get(sessionId);
  const pending = live?.approvals.get(requestId);
  if (
    !live ||
    live.cancelled ||
    live.muteUpdates ||
    !pending ||
    pending.responded ||
    (scope !== undefined && (decision !== "allow" || pending.sessionApprovalScope !== scope)) ||
    !isApprovalOccurrenceId(approvalOccurrenceId) ||
    pending.occurrenceId !== approvalOccurrenceId
  )
    return false;
  pending.responded = true;
  pending.resolve(scope ?? decision);
  return true;
}

export function respondClaudeQuestion(
  sessionId: string,
  requestId: number,
  reply: UserQuestionReply,
): boolean {
  const live = liveByThread.get(sessionId);
  const pending = live?.questions.get(requestId);
  // Nothing is waiting for this answer (the question was resolved or the turn ended).
  if (!live || !pending) return false;
  deliverQuestionReply(
    pending,
    requestId,
    reply,
    live.onEvent,
    () => live.questions.get(requestId) === pending && !live.cancelled && !live.muteUpdates,
    () => pending.resolve(reply),
  );
  return true;
}

export async function cancelClaudeTurn(
  sessionId: string,
  context?: HarnessOperationContext,
): Promise<void> {
  if (cancelQueuedOperation(context)) return;

  const live = liveByThread.get(sessionId);
  const preparing = startingByThread.get(sessionId);
  // A captured cancellation must not affect a newer operation.
  if (
    !ownsOperation(
      context,
      live?.handle ?? preparing?.handle,
      live?.operation ?? preparing?.operation,
    )
  )
    return;
  cancelEpochByThread.set(sessionId, {});
  if (preparing) {
    cancelledThreads.add(sessionId);
    await stopClaudeSession(sessionId, context ?? preparing.handle);
    return;
  }
  if (!live) return;
  // Before any await: a steer that waits for a subagent move must not write after this.
  live.stopRequested = true;
  live.releaseMoveWait?.();
  const backgroundTaskIds = [...live.backgroundTasks.keys()];
  const writer = context
    ? await captureByteTurnWriter(live.handle, context.nativeControlTurn, context, "control")()
    : undefined;
  if (!ownsOperation(context, live.handle, live.operation)) return;
  for (const [, pending] of live.approvals) pending.resolve("deny");
  live.approvals.clear();
  for (const [, pending] of live.questions) pending.resolve({ kind: "skipped" });
  live.questions.clear();
  // Stop means the whole run, including what Claude left going in the
  // background. Otherwise it finishes later and wakes Claude up again.
  for (const taskId of backgroundTaskIds) {
    await writeJson(
      live,
      buildControlRequest(nextControlId(live), {
        subtype: "stop_task",
        task_id: taskId,
      }),
      writer,
    );
  }
  await writeJson(live, buildControlRequest(nextControlId(live), { subtype: "interrupt" }), writer);
  // A failed write leaves the turn active and observable so Stop can retry.
  if (!ownsOperation(context, live.handle, live.operation)) return;
  if (live.queryGeneration !== null) live.queryFence.interrupt(live.queryGeneration);
  else if (live.backgroundTasks.size > 0 || live.awaitingResume) live.queryFence.hold();
  // An unstarted Steer still runs after the interrupt; its result must not end a later turn.
  if (live.commands.stopUnstarted()) live.queryFence.hold();
  live.cancelled = true;
  stopOutputWatches(live);
  live.muteUpdates = true;
  finishActiveTurn(live, [{ type: "message.completed" }, { type: "reasoning.completed" }]);
}

/**
 * Stops one task (`callId` is the call its row stands for) or all of them,
 * through Claude's own `stop_task` request: the task is killed by Claude, the
 * turn goes on, and Claude reports the end like any other. Nothing here
 * touches a process.
 */
export async function stopClaudeBackgroundWork(
  sessionId: string,
  callId?: string,
  context?: HarnessOperationContext,
): Promise<void> {
  const live = liveByThread.get(sessionId);
  if (!live || !ownsOperation(context, live.handle, live.operation)) return;
  const targets = resolveStopTargets(live, callId).map((target) => ({
    ...target,
    callIds: [...target.callIds],
  }));
  const writer = context
    ? await captureByteTurnWriter(live.handle, context.nativeControlTurn, context, "control")()
    : undefined;
  if (!ownsOperation(context, live.handle, live.operation)) return;
  for (const { taskId, callIds } of targets) {
    if (!ownsOperation(context, live.handle, live.operation)) return;
    live.stoppedTasks.add(taskId);
    for (const id of callIds) live.stoppedCalls.add(id);
    await writeJson(
      live,
      buildControlRequest(nextControlId(live), {
        subtype: "stop_task",
        task_id: taskId,
      }),
      writer,
    ).catch((error: unknown) => {
      // Never sent, so the end that follows is not the user's.
      live.stoppedTasks.delete(taskId);
      for (const id of callIds) live.stoppedCalls.delete(id);
      throw error;
    });
  }
}

export async function stopClaudeSession(
  sessionId: string,
  target?: ChildProcessHandle | HarnessOperationContext,
): Promise<void> {
  const context = operationContext(target);
  if (cancelQueuedOperation(context)) return;
  const expectedHandle = processTarget(target);

  if (!expectedHandle && !context) cancelledThreads.delete(sessionId);
  const preparing = startingByThread.get(sessionId);
  const startup =
    (!expectedHandle || preparing?.handle === expectedHandle) &&
    ownsOperation(context, preparing?.handle, preparing?.operation)
      ? preparing
      : undefined;
  const candidate = liveByThread.get(sessionId);
  const live =
    ((!expectedHandle || candidate?.handle === expectedHandle) &&
    ownsOperation(context, candidate?.handle, candidate?.operation)
      ? candidate
      : undefined) ?? startup?.live;
  if (candidate === live) liveByThread.delete(sessionId);
  if (startup) startingByThread.delete(sessionId);
  if (live) stopOutputWatches(live);
  if (live) {
    live.muteUpdates = true;
    for (const [, pending] of live.approvals) pending.resolve("deny");
    live.approvals.clear();
    for (const [, pending] of live.questions) pending.resolve({ kind: "skipped" });
    live.questions.clear();
    live.activeTurn = false;
    live.turnDone?.();
    live.turnDone = null;
    live.turnFailed = null;
    live.initDone?.();
    live.initDone = null;
  }
  const handles = new Set([live?.handle, startup?.handle, ...(!context ? [expectedHandle] : [])]);
  await (context || expectedHandle
    ? retirements.retire(handles)
    : retirements.retireOwner(sessionId, handles));
}

export async function forgetClaudeSession(
  sessionId: string,
  context?: HarnessOperationContext,
): Promise<void> {
  // Delete/switch must end the process: a context that no longer owns it falls
  // back to a by-session stop instead of returning with the process alive.
  resumeByThread.delete(sessionId);
  cancelEpochByThread.set(sessionId, {});
  tasksByThread.delete(sessionId);
  const queuedOnly = cancelQueuedOperation(context);
  const original = liveByThread.get(sessionId) ?? startingByThread.get(sessionId);
  const owned =
    !queuedOnly && (!original || ownsOperation(context, original.handle, original.operation));
  forgetSessionCommands(sessionId);
  await stopClaudeSession(sessionId, owned ? context : undefined);
  retireProviderEpoch(cancelEpochByThread, operationTailsBySession, sessionId);
}

export function bindClaudeSession(
  threadId: string,
  providerSessionId: string,
  cwd: string,
  providerAccountId?: string,
): void {
  const sessionId = providerSessionId.trim();
  if (!threadId || !sessionId || !cwd.trim()) return;
  resumeByThread.set(threadId, { sessionId, cwd, providerAccountId });
  // Task ids from another conversation mean nothing in this one.
  if (tasksByThread.get(threadId)?.providerSessionId !== sessionId) {
    tasksByThread.delete(threadId);
  }
}

/**
 * Seed the task map from a restored session's persisted panel. After an app
 * restart only the transcript survives, and a resumed conversation still
 * refers to its earlier task ids.
 */
export function restoreClaudeTaskLists(threadId: string, lists: TaskListMeta[]): void {
  if (!threadId || tasksByThread.has(threadId)) return;
  // Only a list produced by the conversation bound to this thread applies.
  const providerSessionId = resumeByThread.get(threadId)?.sessionId;
  if (!providerSessionId) return;
  let items: TaskListItem[] = [];
  for (const entry of lists) {
    if (entry.key !== CLAUDE_TASKS_KEY) continue;
    if (entry.providerSessionId !== providerSessionId) continue;
    items = entry.items.filter((item) => item.id);
  }
  if (items.length === 0) return;
  tasksByThread.set(threadId, {
    providerSessionId,
    tasks: new Map(items.map((item) => [item.id!, { ...item }])),
  });
}

/**
 * Rebuild a thread's transcript from a conversation Claude stored on disk.
 *
 * The stored records are the same shape as the ones the live process streams,
 * so they go through `handleLine` unchanged and produce the same events —
 * including tool rows and subagent steps. Passing the Bycoda thread id also
 * means `handleLine` records the resume binding on its own, from `cwd`, so that
 * has to be the directory the next turn will run in: the working copy, not the
 * project root a worktree session is filed under.
 */
export function replayClaudeSession(input: {
  sessionId: string;
  /** Directory the next turn runs in; the binding replay records is keyed to it. */
  cwd: string;
  providerAccountId?: string;
  runtimeMode: RuntimeMode;
  transcript: string;
  onEvent: (event: HarnessEvent) => void;
  /** A prompt someone typed. These are blocks, not events, so the caller adds
   * them to the transcript itself. */
  onPrompt: (text: string, at?: number, attachments?: Attachment[]) => void;
}): void {
  // Two things can leave a reply open. `handleLine` holds its own boundary for
  // a message carrying text, but a later tool-only record overwrites it; and
  // live the final reply is closed by the turn's `result` message, which a
  // stored conversation has no equivalent of. Watching what was actually
  // emitted covers both without closing the same message twice.
  let openReply = false;
  const emit = (event: HarnessEvent) => {
    if (event.type === "message.delta") openReply = true;
    if (event.type === "message.completed") openReply = false;
    input.onEvent(event);
  };

  const live = newLiveState({
    cwd: input.cwd,
    claudeSessionId: "",
    providerAccountId: input.providerAccountId,
    runtimeMode: input.runtimeMode,
    planning: false,
    settingsKey: "",
    onEvent: emit,
  });
  live.initialized = true;

  const finishReply = () => {
    closePendingAssistantMessage(live);
    if (openReply) emit({ type: "message.completed" });
  };

  for (const line of input.transcript.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let rec: Record<string, unknown>;
    try {
      rec = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (!isReplayableRecord(rec)) continue;

    const prompt = rec.type === "user" ? userPromptText(rec) : undefined;
    if (prompt) {
      // End the reply this prompt follows, so the turns stay separate blocks.
      finishReply();
      live.reportedTurnErrors.clear();
      input.onPrompt(prompt.text, timestampOf(rec), prompt.attachments);
      continue;
    }

    handleLine(input.sessionId, live, trimmed);
  }
  finishReply();
}

/**
 * Every field of a fresh `Live`. Shared so that replaying a stored transcript
 * runs against exactly the same state the live stream builds, rather than a
 * second copy that drifts as the streaming path grows.
 */
function newLiveState(input: {
  operation?: object;
  handle?: ChildProcessHandle;
  cwd: string;
  claudeSessionId: string;
  providerAccountId?: string;
  runtimeMode: RuntimeMode;
  planning: boolean;
  settingsKey: string;
  privateDelegateHistory?: boolean;
  onEvent: (event: HarnessEvent) => void;
  claudeTasks?: Map<string, TaskListItem>;
}): Live {
  return {
    operation: input.operation,
    handle: input.handle,
    cwd: input.cwd,
    claudeSessionId: input.claudeSessionId,
    providerAccountId: input.providerAccountId,
    runtimeMode: input.runtimeMode,
    planning: input.planning,
    settingsKey: input.settingsKey,
    privateDelegateHistory: input.privateDelegateHistory === true,
    privateDelegateReplayPending: input.privateDelegateHistory === true,
    onEvent: input.onEvent,
    approvals: new Map(),
    questions: new Map(),
    visibleQuestionId: null,
    nextApprovalUiId: 1,
    nextControlId: 1,
    toolsByIndex: new Map(),
    toolsById: new Map(),
    openServerTools: new Set(),
    serverToolsDeferred: false,
    agentTasks: new Map(),
    moveWaiters: new Map(),
    stopRequested: false,
    releaseMoveWait: null,
    backgroundTasks: new Map(),
    backgroundRows: new Map(),
    outputWatches: new Map(),
    workflowWatches: new Map(),
    workflowOutcomes: new Map(),
    stoppedTasks: new Set(),
    stoppedCalls: new Set(),
    awaitingResume: null,
    unreadTaskNotice: false,
    backgroundKey: "",
    taskNotes: [],
    claudeTasks: input.claudeTasks ?? new Map(),
    turnResultSeen: false,
    queryFence: new ClaudeQueryFence(),
    commands: new ClaudeCommandLedger(),
    queryGeneration: null,
    usageLimit: null,
    usageLimitText: null,
    stderrTail: [],
    reportedTurnErrors: new Set(),
    cancelled: false,
    muteUpdates: false,
    turns: Promise.resolve(),
    turnDone: null,
    turnFailed: null,
    turnEndPending: false,
    activeTurn: false,
    initDone: null,
    initialized: false,
    exitError: null,
    emittedAssistant: "",
    emittedReasoning: "",
    pendingAssistantBoundary: false,
    manualCompaction: false,
    compactionConfirmed: false,
  };
}

async function ensureLive(input: HarnessSessionInput, initRetried = false): Promise<Live> {
  assertProviderOperation(input.operationContext);

  const chrome = await chromeAccess(input);
  assertProviderOperation(input.operationContext);
  const bykitHook = await bykitHookCommand(input);
  assertProviderOperation(input.operationContext);
  const bridge = await conversationToolsBridge(input.sessionId);
  const bycodaHook = await bycodaPreToolHookCommand(input, bridge);
  const mcpGeneration = bridge?.externalMcp?.generation;
  assertProviderOperation(input.operationContext);
  const skills = await claudeSkillDelivery(input);
  assertProviderOperation(input.operationContext);
  const settingsKey = settingsKeyFor(
    input,
    chrome,
    mcpGeneration,
    bykitHook,
    bycodaHook,
    skills?.key,
  );
  const planning = input.intent === "plan";
  const existing = liveByThread.get(input.sessionId);
  const launchInstructions = input.launchInstructions ?? existing?.launchInstructions ?? "";
  const launchMemory = input.launchMemory ?? existing?.launchMemory ?? "";
  if (
    existing &&
    existing.cwd === input.cwd &&
    !bykitLaunchChanged(existing.handle) &&
    existing.settingsKey === settingsKey &&
    existing.planning === planning &&
    (existing.launchInstructions ?? "") === launchInstructions &&
    (existing.launchMemory ?? "") === launchMemory
  ) {
    if (existing.handle) observeProviderProcess(input, existing.handle);
    return existing;
  }
  // Natural exit marks the exact original for retirement after its delivery
  // handler. Join that actual work before a new admission; active owners are
  // untouched and failed retirement remains a failed admission.
  await retirements.drain(input.sessionId);
  assertProviderOperation(input.operationContext);
  if (input.requiredProviderSessionId !== undefined) {
    // Checked before the running process stops or its resume entry is dropped.
    const resume = resumeByThread.get(input.sessionId);
    const usable =
      !input.privateDelegateHistory &&
      (!existing || existing.cwd === input.cwd) &&
      resume?.cwd === input.cwd &&
      sameProviderAccountId(resume.providerAccountId, input.providerAccountId);
    requireProviderSession(input.requiredProviderSessionId, usable ? resume.sessionId : undefined);
  }
  const handle = retirements.admit(
    createChildProcessHandle(input.sessionId, input.nativeControlTurn),
  );
  const startup: { handle: ChildProcessHandle; operation?: object; live?: Live } = {
    handle,
    operation: input.operationContext?.operation,
  };
  startingByThread.set(input.sessionId, startup);
  // A start slower than a few seconds says so instead of looking stuck.
  const clearStartupNotice = announceSlowProviderStartup(input.onEvent, "Claude");
  try {
    observeProviderProcess(input, handle, "starting");
    if (existing) {
      // Model and launch-setting changes require a fresh Claude process, but
      // they must resume the same provider conversation. Only a cwd change
      // invalidates the stored session because Claude sessions are cwd-bound.
      if (existing.cwd !== input.cwd) resumeByThread.delete(input.sessionId);
      await stopClaudeSession(input.sessionId, existing.handle);
      if (startingByThread.get(input.sessionId) !== startup)
        throw new Error("Provider startup cancelled");
    }

    const resume = resumeByThread.get(input.sessionId);
    const canResume =
      !input.privateDelegateHistory &&
      resume != null &&
      resume.cwd === input.cwd &&
      sameProviderAccountId(resume.providerAccountId, input.providerAccountId);
    if (
      resume &&
      (input.privateDelegateHistory ||
        resume.cwd !== input.cwd ||
        !sameProviderAccountId(resume.providerAccountId, input.providerAccountId))
    ) {
      resumeByThread.delete(input.sessionId);
    }
    const { path } = await resolveClaudeBinaryImpl();
    const memory = leanContext(input.modelSettings)
      ? undefined
      : await claudeMemory(launchMemory, input.cwd, additionalDirsFor(input.sessionId));
    if (startingByThread.get(input.sessionId) !== startup)
      throw new Error("Provider startup cancelled");
    const liveRef: { current: Live | null } = { current: null };
    const claudeSessionId = canResume && resume ? resume.sessionId : crypto.randomUUID();
    const retained = tasksByThread.get(input.sessionId);
    const claudeTasks =
      retained?.providerSessionId === claudeSessionId
        ? retained.tasks
        : new Map<string, TaskListItem>();
    tasksByThread.set(input.sessionId, {
      providerSessionId: claudeSessionId,
      tasks: claudeTasks,
    });
    const launch = {
      ...launchOptions(input, canResume ? resume?.sessionId : undefined, claudeSessionId),
      chrome,
      ...(memory ? { memory } : {}),
      ...(bykitHook ? { bykitHookCommand: bykitHook } : {}),
      ...(bycodaHook ? { bycodaPreToolHookCommand: bycodaHook } : {}),
      ...(skills ? { skills } : {}),
    };

    const live: Live = newLiveState({
      operation: input.operationContext?.operation,
      handle,
      cwd: input.cwd,
      claudeSessionId,
      providerAccountId: input.providerAccountId,
      runtimeMode: input.runtimeMode,
      planning,
      settingsKey,
      privateDelegateHistory: input.privateDelegateHistory,
      onEvent: input.onEvent,
      claudeTasks,
    });
    live.launchInstructions = launchInstructions;
    live.launchMemory = launchMemory;
    live.skills = skills;
    liveRef.current = live;
    startup.live = live;

    watchChild(
      handle,
      (line) => {
        const current = liveRef.current;
        if (!current) return;
        handleLine(input.sessionId, current, line);
      },
      (code, reason) => {
        const current = liveRef.current;
        if (liveByThread.get(input.sessionId) === current) {
          liveByThread.delete(input.sessionId);
        }
        if (current) {
          stopOutputWatches(current);
          // Claude can stop at a refused usage window before it reports a result;
          // that is a usage limit, not a crash.
          if (!current.exitError && current.usageLimit && !current.cancelled) {
            current.exitError = new Error(current.usageLimitText ?? "Usage limit reached");
            if (!current.muteUpdates)
              current.onEvent({ type: "usage.limited", ...current.usageLimit });
          }
          current.usageLimit = null;
          current.exitError ??= new Error(reason || claudeExitMessage(code, current.stderrTail));
        }
        if (!current?.muteUpdates) {
          (current?.onEvent ?? input.onEvent)({ type: "session.ended", code });
        }
        if (current?.exitError) current.turnFailed?.(current.exitError);
        current?.initDone?.();
        if (current) {
          for (const pending of current.approvals.values()) pending.resolve("deny");
          current.approvals.clear();
          for (const pending of current.questions.values()) pending.resolve({ kind: "skipped" });
          current.questions.clear();
          current.turnDone = null;
          current.turnFailed = null;
          current.initDone = null;
        }
      },
      (line) => {
        const current = liveRef.current;
        if (!current) return;
        pushClaudeStderrTail(current.stderrTail, line);
        if (current.muteUpdates) return;
        // A limit printed on stderr is reported only if Claude then exits.
        if (isUsageLimitText(line)) {
          if (sessionErrorPresentation(line).modelCredits)
            current.usageLimit = { reason: "model-credits" };
          else current.usageLimit ??= {};
          current.usageLimitText = current.stderrTail[current.stderrTail.length - 1] ?? null;
        }
        // Only these explicit failures are actionable; ordinary CLI
        // diagnostics must not turn a successful conversation into an error.
        if (/No conversation found with session ID:/i.test(line)) {
          current.exitError = new Error(
            `${line.trim()}\nClaude could not restore the saved conversation in the current folder/account. Restore its Claude session file or start a new chat.`,
          );
        }
      },
    );

    liveByThread.set(input.sessionId, live);

    // Without its file the text still arrives, only in the place Claude follows less.
    const systemPrompt = [launchInstructions, memory ? "" : launchMemory]
      .filter(Boolean)
      .join("\n");
    await spawnChild(
      handle,
      path,
      [
        ...buildClaudeSpawnArgs(launch),
        ...(systemPrompt ? ["--append-system-prompt", systemPrompt] : []),
        ...claudeSnapshotArgs(input.sessionId, canResume && !!resume, systemPrompt),
      ],
      input.cwd,
      { provider: "claude", id: input.providerAccountId ?? "default" },
      "claude",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      bycodaMcpOnly(input.modelSettings),
    );
    if (live.exitError) throw live.exitError;
    const writer = await captureByteTurnWriter(
      handle,
      input.nativeControlTurn,
      input.operationContext,
    )();
    await writeJson(
      live,
      buildControlRequest(nextControlId(live), { subtype: "initialize" }),
      writer,
    );
    await waitForInit(live, INIT_TIMEOUT_MS);
    if (live.exitError) throw live.exitError;
    if (startingByThread.get(input.sessionId) !== startup)
      throw new Error("Provider startup cancelled");
    markAgentStartup(input.sessionId, "initialized");
    clearStartupNotice();
    live.onEvent({ type: "session.started" });
    return live;
  } catch (error) {
    clearStartupNotice();
    const failure = startup.live?.exitError ?? error;
    if (claudeSnapshotRefused(failure) && startingByThread.get(input.sessionId) === startup) {
      // The command line was refused before anything was sent, so a second start is safe.
      await stopClaudeSession(input.sessionId, handle);
      return ensureLive(input, initRetried);
    }
    if (
      /No conversation found with session ID:/i.test(String(failure)) &&
      resumeByThread.has(input.sessionId)
    ) {
      await stopClaudeSession(input.sessionId, handle);
      requireProviderSession(input.requiredProviderSessionId, undefined);
      resumeByThread.delete(input.sessionId);
      input.onEvent({
        type: "status",
        text: savedConversationUnavailableText(),
      });
      return ensureLive(input, initRetried);
    }
    // One restart is safe: the prompt goes out only after `initialize` is answered, and the
    // silent process is gone before the next one starts.
    if (
      failure instanceof ClaudeInitializeTimeoutError &&
      !initRetried &&
      startingByThread.get(input.sessionId) === startup
    ) {
      const retired = stopClaudeSession(input.sessionId, handle);
      // Stays registered so a Stop during the cleanup still finds this start and ends it.
      startingByThread.set(input.sessionId, startup);
      try {
        await retired;
      } catch {
        return preserveProviderFailure(failure, retired);
      }
      assertProviderOperation(input.operationContext);
      if (startingByThread.get(input.sessionId) !== startup)
        throw new Error("Provider startup cancelled");
      console.warn("[claude] initialize was not answered; starting Claude once more");
      return ensureLive(input, true);
    }
    return preserveProviderFailure(failure, stopClaudeSession(input.sessionId, handle));
  } finally {
    clearStartupNotice();
    if (startingByThread.get(input.sessionId) === startup) startingByThread.delete(input.sessionId);
  }
}

async function runTurn(live: Live, input: SendTurnInput, writer: ByteTurnWriter): Promise<void> {
  const effort = input.modelSettings?.effort;
  const message = buildClaudeUserMessage({
    text: input.text,
    skillText: input.skillText,
    attachments: input.attachments,
    effort,
  });
  const content = (message.message as { content: unknown[] }).content;
  if (content.length === 0) return;
  if (live.privateDelegateReplayPending && input.privateDelegateReplay) {
    content.unshift({
      type: "text",
      text:
        "Prior Bycoda conversation, quoted for context. The current request follows.\n" +
        JSON.stringify(input.privateDelegateReplay),
    });
  }
  // Claude reports a command lifecycle only for a message with its own uuid; Steer needs it.
  message.uuid = crypto.randomUUID();
  const queryGeneration = live.queryFence.begin();
  live.queryGeneration = queryGeneration;

  live.emittedAssistant = "";
  live.emittedReasoning = "";
  live.pendingAssistantBoundary = false;
  live.toolsByIndex.clear();
  live.toolsById.clear();
  live.openServerTools.clear();
  live.serverToolsDeferred = false;
  live.agentTasks.clear();
  live.backgroundTasks.clear();
  live.backgroundRows.clear();
  stopOutputWatches(live);
  live.stoppedTasks.clear();
  live.stoppedCalls.clear();
  clearAwaitingResume(live);
  live.unreadTaskNotice = false;
  live.backgroundKey = "";
  live.taskNotes = [];
  live.turnResultSeen = false;
  live.reportedTurnErrors.clear();
  live.commands.resetTurn();

  const turnPromise = new Promise<void>((resolve, reject) => {
    live.turnDone = resolve;
    live.turnFailed = reject;
  });
  // Exit can reject this while the user-message write is still pending.
  void turnPromise.catch(() => undefined);
  live.activeTurn = true;
  settlePendingTurn(live);

  try {
    try {
      await writeJson(live, message, writer);
      live.privateDelegateReplayPending = false;
    } catch (error) {
      live.queryFence.writeFailed(queryGeneration);
      throw error;
    }
    input.onAccepted?.();
    // Capacity is optional metadata. Keep it outside prompt admission and turn completion.
    if (live.contextWindowRequestId === undefined) {
      const requestId = nextControlId(live);
      live.contextWindowRequestId = requestId;
      void writeJson(
        live,
        buildControlRequest(requestId, { subtype: "get_context_usage" }),
        writer,
      ).catch(() => {
        live.contextWindowRequestId = null;
      });
    }
    settlePendingTurn(live);
    await turnPromise;
  } catch (error) {
    if (live.cancelled) return;
    const failure = live.exitError ?? error;
    reportTurnError(live, errorText(failure));
    throw failure;
  } finally {
    live.turnDone = null;
    live.turnFailed = null;
  }
}

function reportTurnError(live: Live, message: string): void {
  if (live.reportedTurnErrors.has(message)) return;
  live.reportedTurnErrors.add(message);
  live.onEvent({ type: "session.error", message });
}

function handleLine(sessionId: string, live: Live, line: string): void {
  const rec = parseJsonLine(line);
  if (!rec) return;

  const type = stringField(rec, "type");
  if (type === "keep_alive") return;

  const cancelId = parseControlCancelId(rec);
  if (cancelId) {
    for (const [uiId, pending] of live.approvals) {
      if (pending.requestId === cancelId) {
        pending.resolve("cancelled");
        live.approvals.delete(uiId);
      }
    }
    for (const [uiId, pending] of live.questions) {
      if (pending.requestId === cancelId) {
        pending.resolve("cancelled");
        live.questions.delete(uiId);
      }
    }
    return;
  }

  const control = parseControlRequest(rec);
  if (control) {
    const turn = live.turnDone;
    void runNativeOutputWork(async (work) => {
      try {
        await handleControlRequest(sessionId, live, control);
      } catch (error: unknown) {
        if (live.muteUpdates || live.turnDone !== turn) return;
        const failure = error instanceof Error ? error : new Error(String(error));
        if (live.turnFailed) {
          live.turnFailed(failure);
        } else {
          nativeOutputSink(work, () =>
            live.onEvent({ type: "session.error", message: failure.message }),
          )();
        }
      }
    });
    return;
  }

  if (live.commands.observe(rec) === "interrupt") {
    const interrupt = buildControlRequest(nextControlId(live), { subtype: "interrupt" });
    void writeJson(live, interrupt).catch(() => undefined); // The fence stays held either way.
  }
  // The CLI ended a steer it never read (cancelled, discarded or refused). Tell the owner once
  // and let a turn that was only waiting for it finish; the message is not written again.
  if (live.commands.takeDropped() > 0) {
    live.onEvent({ type: "status", text: steerNotReadText() });
    maybeFinishTurn(live);
  }

  if (type === "result" && !isSubagentMessage(rec) && !isReplayedTaskNotificationResult(rec)) {
    const resultSession = sessionIdFromMessage(rec);
    if (resultSession && resultSession !== live.claudeSessionId) {
      live.queryFence.hold();
      return;
    }
    const settled = live.queryFence.terminal();
    if (!settled) return;
    if (live.queryGeneration === settled.generation) live.queryGeneration = null;
    if (settled.interrupted || live.muteUpdates) return;
  }

  if (live.muteUpdates) return;

  const sessionIdFromLine = sessionIdFromMessage(rec);
  if (sessionIdFromLine) {
    const changed = sessionIdFromLine !== live.claudeSessionId;
    if (changed) {
      live.claudeSessionId = sessionIdFromLine;
      live.contextModel = undefined;
      // A different conversation starts with its own task ids.
      live.claudeTasks = new Map();
    }
    tasksByThread.set(sessionId, {
      providerSessionId: sessionIdFromLine,
      tasks: live.claudeTasks,
    });
    if (!live.privateDelegateHistory) {
      const unbound = resumeByThread.get(sessionId)?.sessionId !== sessionIdFromLine;
      resumeByThread.set(sessionId, {
        sessionId: sessionIdFromLine,
        cwd: live.cwd,
        providerAccountId: live.providerAccountId,
      });
      if (changed || unbound) {
        live.onEvent({
          type: "session.providerBound",
          providerSessionId: sessionIdFromLine,
        });
      }
    }
  }

  if (
    type === "system" &&
    (stringField(rec, "subtype") === "init" || stringField(rec, "subtype") === "initialized")
  ) {
    markInitialized(live);
    if (stringField(rec, "subtype") === "init") {
      reportSessionCommands(
        sessionId,
        observeClaudeSkills(claudeInitCommands(rec), live.skills, {
          cwd: live.cwd,
          providerAccountId: live.providerAccountId,
        }),
      );
      noteClaudeTurnStarted(live);
    }
  }

  if (type === "control_response") {
    markInitialized(live);
    const response = parseControlResponse(rec);
    if (response) live.moveWaiters.get(response.requestId)?.(response.ok ? response.payload : null);
    if (response && response.requestId === live.contextWindowRequestId) {
      live.contextWindowRequestId = null;
      const model = stringField(response.payload, "model");
      // maxTokens can reflect the configured compaction budget instead of model capacity.
      const window = response.payload?.rawMaxTokens;
      if (
        response.ok &&
        model &&
        typeof window === "number" &&
        Number.isSafeInteger(window) &&
        window > 0
      ) {
        live.contextCapacity = { model, window };
        if (model === live.contextModel) live.onEvent({ type: "context", window });
      }
    }
    return;
  }

  if (live.manualCompaction && type !== "system" && type !== "result") {
    return;
  }

  if (handleAgentLifecycle(live, rec)) return;
  if (type === "tool_progress") {
    handleToolProgress(live, rec);
    return;
  }
  if (type === "stream_event") {
    if (!isSubagentMessage(rec)) noteClaudeTurnStarted(live);
    handleStreamEvent(live, rec);
    return;
  }
  if (type === "assistant") {
    if (!isSubagentMessage(rec)) noteClaudeTurnStarted(live);
    handleAssistant(live, rec);
    return;
  }
  if (type === "user") {
    handleUser(live, rec);
    return;
  }
  if (type === "result") {
    handleResult(live, rec);
    return;
  }
  if (type === "rate_limit_event") {
    live.usageLimit = usageLimitFromRateLimitEvent(rec);
    return;
  }
  if (type === "system") {
    const compaction = compactionPhaseFromSystem(rec);
    if (compaction) {
      // One row follows the compaction: running here, settled by the boundary.
      if (compaction.phase === "running") {
        live.onEvent({
          type: "status",
          key: COMPACTION_STATUS_KEY,
          running: true,
          text: compactingText(),
        });
        return;
      }
      // The pass is over. A success is settled by `compact_boundary`; an
      // empty settle only closes a row that is still running.
      live.onEvent({ type: "status", key: COMPACTION_STATUS_KEY, running: false, text: "" });
      if (compaction.phase === "failed") {
        live.onEvent({
          type: "status",
          text: compactionFailedText(compaction.error || undefined),
        });
      }
      return;
    }
    const retry = retryFromSystem(rec, Date.now());
    if (retry) {
      live.onEvent({ type: "status", key: "provider-retry", ...retry });
      return;
    }
    const text = statusTextFromSystem(rec);
    if (text) {
      const compact = (stringField(rec, "subtype") ?? "").startsWith("compact");
      if (compact) {
        live.compactionConfirmed = true;
        forgetClaudeSnapshot(sessionId);
        live.contextModel = undefined;
      }
      live.onEvent(
        compact
          ? { type: "status", key: COMPACTION_STATUS_KEY, running: false, text }
          : { type: "status", text },
      );
    }
  }
}

function handleStreamEvent(live: Live, rec: Record<string, unknown>): void {
  const subagent = isSubagentMessage(rec);
  const event = asRecord(rec.event);
  if (event?.type === "content_block_start" && !subagent && live.serverToolsDeferred) {
    if (!serverToolResultFromEvent(rec).length) closeUnansweredServerTools(live);
  }
  if (event?.type === "message_start" && !subagent) {
    live.serverToolsDeferred = live.openServerTools.size > 0;
    reportAssistantContext(live, event);
  }
  const delta = streamDeltaFromEvent(rec);
  if (delta) {
    if (subagent) return;
    if (delta.kind === "assistant") {
      closePendingAssistantMessage(live);
      live.emittedAssistant += delta.text;
      live.onEvent({ type: "message.delta", text: delta.text });
    } else {
      live.emittedReasoning += delta.text;
      live.onEvent({ type: "reasoning.delta", text: delta.text });
    }
    return;
  }

  const serverResults = serverToolResultFromEvent(rec);
  if (serverResults.length) {
    if (!subagent) settleServerTools(live, serverResults);
    return;
  }

  const started = toolStartFromEvent(rec);
  if (started) {
    if (subagent) {
      noteSubagentTool(live, rec, started.id, started.name, started.input);
      return;
    }
    const tool: InFlightTool = {
      id: started.id,
      name: started.name,
      confirmedTopLevel: rec.parent_tool_use_id === null,
      input: started.input,
      inputJson: createJsonRecordAccumulator(),
      title: toolTitle(started.name, started.input),
    };
    if (started.index >= 0) live.toolsByIndex.set(started.index, tool);
    live.toolsById.set(started.id, tool);
    if (started.server) live.openServerTools.add(started.id);
    live.onEvent({
      type: "tool.started",
      callId: tool.id,
      title: tool.title,
      kind: toolKindFromName(tool.name),
      ...agentCallFields(tool.name, tool.input),
      status: isAgentToolName(tool.name) ? "in_progress" : "pending",
      preview: previewFromTool(tool.name, tool.input),
    });
    emitTaskListIfNeeded(live, tool.name, tool.input);
    return;
  }

  const jsonDelta = inputJsonDeltaFromEvent(rec);
  if (jsonDelta) {
    if (subagent) return;
    const tool = live.toolsByIndex.get(jsonDelta.index);
    if (!tool) return;
    const parsed = tool.inputJson.append(jsonDelta.partial);
    if (!parsed) return;
    tool.input = parsed;
    tool.title = toolTitle(tool.name, parsed);
    live.onEvent({
      type: "tool.updated",
      callId: tool.id,
      title: tool.title,
      kind: toolKindFromName(tool.name),
      ...agentCallFields(tool.name, tool.input),
      status: "pending",
      detail: summarizeToolRequest(tool.name, parsed),
      preview: previewFromTool(tool.name, parsed),
    });
    emitTaskListIfNeeded(live, tool.name, parsed);
    return;
  }
}

function reportAssistantContext(live: Live, rec: Record<string, unknown>): void {
  const model = stringField(asRecord(rec.message), "model");
  if (model) live.onEvent({ type: "turn.model", model });
  const used = contextUsedFromAssistant(rec);
  if (used === undefined) return;
  live.contextModel = model;
  const capacity = live.contextCapacity;
  live.onEvent({
    type: "context",
    used,
    ...(capacity && capacity.model === model ? { window: capacity.window } : {}),
  });
}

function handleAssistant(live: Live, rec: Record<string, unknown>): void {
  if (isSubagentMessage(rec)) {
    noteSubagentNarration(live, rec);
    for (const use of assistantToolUses(rec)) {
      noteSubagentTool(live, rec, use.id, use.name, use.input);
    }
    const agentUsed = contextUsedFromAssistant(rec);
    const parent = subagentParent(live, rec);
    if (agentUsed !== undefined && parent) {
      live.onEvent({ type: "agent.context", callId: parent.id, used: agentUsed });
    }
    return;
  }

  reportAssistantContext(live, rec);

  const snapshot = assistantTextBlocks(rec).join("");
  const failure = errorFromAssistant(rec);
  if (failure && !live.cancelled) {
    reportTurnError(live, failure);
    live.turnFailed?.(new Error(failure));
    return;
  }
  if (snapshot) closePendingAssistantMessage(live);
  const extra = snapshotRemainder(live.emittedAssistant, snapshot);
  if (extra) {
    live.emittedAssistant += extra;
    live.onEvent({ type: "message.delta", text: extra });
  }

  for (const use of assistantToolUses(rec)) {
    const streamed = live.toolsById.get(use.id);
    if (streamed) {
      // content_block_start often has an empty input. The input JSON delta may
      // never form a parseable object before the complete assistant snapshot.
      // Reconcile that snapshot instead of leaving the tool labelled "Shell".
      if (JSON.stringify(streamed.input) !== JSON.stringify(use.input)) {
        streamed.input = use.input;
        streamed.title = toolTitle(use.name, use.input);
        live.onEvent({
          type: "tool.updated",
          callId: streamed.id,
          title: streamed.title,
          kind: toolKindFromName(streamed.name),
          ...agentCallFields(streamed.name, use.input),
          status: isAgentToolName(streamed.name) ? "in_progress" : "pending",
          preview: previewFromTool(streamed.name, use.input),
        });
        emitTaskListIfNeeded(live, streamed.name, use.input);
      }
      if (use.name === "ExitPlanMode") {
        const plan = extractExitPlanModePlan(use.input);
        if (plan) live.onEvent({ type: "plan", text: plan });
      }
      continue;
    }
    const tool: InFlightTool = {
      id: use.id,
      name: use.name,
      confirmedTopLevel: rec.parent_tool_use_id === null,
      input: use.input,
      inputJson: createJsonRecordAccumulator(),
      title: toolTitle(use.name, use.input),
    };
    live.toolsById.set(use.id, tool);
    live.onEvent({
      type: "tool.started",
      callId: tool.id,
      title: tool.title,
      kind: toolKindFromName(tool.name),
      ...agentCallFields(tool.name, tool.input),
      status: isAgentToolName(tool.name) ? "in_progress" : "pending",
      preview: previewFromTool(tool.name, tool.input),
    });
    if (use.name === "ExitPlanMode") {
      const plan = extractExitPlanModePlan(use.input);
      if (plan) live.onEvent({ type: "plan", text: plan });
    }
    emitTaskListIfNeeded(live, tool.name, tool.input);
  }

  settleServerTools(live, serverToolResultsFromAssistant(rec));

  // Each assistant record is one Claude message. Wait until the next message
  // begins to close its UI block, so a backgrounded turn stays visibly live.
  live.pendingAssistantBoundary = !!(snapshot || live.emittedAssistant);
  live.emittedAssistant = "";
  live.emittedReasoning = "";
}

/** Server tools (advisor, ...) report inside the assistant message, not as a user tool_result. */
function settleServerTools(
  live: Live,
  results: Array<{ toolUseId: string; isError: boolean; text: string; sources?: SearchSource[] }>,
): void {
  for (const result of results) {
    const tool = live.toolsById.get(result.toolUseId);
    if (!tool) continue;
    live.openServerTools.delete(tool.id);
    const preview = previewFromTool(tool.name, tool.input, result.text);
    live.onEvent({
      type: "tool.updated",
      callId: tool.id,
      title: tool.title,
      kind: toolKindFromName(tool.name),
      status: result.isError ? "failed" : "completed",
      detail: result.text || undefined,
      preview:
        result.sources?.length && preview?.kind === "search"
          ? { ...preview, sources: result.sources }
          : preview,
    });
  }
}

/**
 * Closes server tools (advisor, web search) the provider went on without answering; nobody
 * stopped them. When a message also calls client tools, the API defers its server tools and their
 * results open the next message, so a call stays open until that message starts with anything
 * else or the turn completes. Claude Code can drop a deferred call from the next request, which
 * then never runs. `advisorPhase` reads this status as unanswered, so a stopped or failed turn
 * must not set it. A result that still arrives later replaces it.
 */
function closeUnansweredServerTools(live: Live): void {
  for (const id of live.openServerTools) {
    const tool = live.toolsById.get(id);
    if (!tool) continue;
    live.onEvent({
      type: "tool.updated",
      callId: tool.id,
      title: tool.title,
      kind: toolKindFromName(tool.name),
      status: "interrupted",
    });
  }
  live.openServerTools.clear();
  live.serverToolsDeferred = false;
}

function closePendingAssistantMessage(live: Live): void {
  if (!live.pendingAssistantBoundary) return;
  live.pendingAssistantBoundary = false;
  live.onEvent({ type: "message.completed" });
}

function handleUser(live: Live, rec: Record<string, unknown>): void {
  if (isSubagentMessage(rec)) {
    noteSubagentResults(live, rec);
    return;
  }
  const workflow = workflowReference(rec);
  if (
    workflow &&
    live.handle &&
    live.claudeSessionId &&
    live.toolsById.get(workflow.callId)?.name === "Workflow"
  ) {
    watchWorkflow(live, workflow);
  }
  const results = toolResultsFromUserMessage(rec);
  // The request that carries these results also carries every queued notification.
  if (results.length) live.unreadTaskNotice = false;
  for (const result of results) applyToolResult(live, rec, workflow, result);
}

function applyToolResult(
  live: Live,
  rec: Record<string, unknown>,
  workflow: ReturnType<typeof workflowReference>,
  result: ReturnType<typeof toolResultsFromUserMessage>[number],
): void {
  const tool = live.toolsById.get(result.toolUseId);
  if (!tool) return;
  if (workflow?.callId === tool.id && !result.isError) return;
  if (tool.name === "Bash") noteCommandOutputPath(live, rec, tool.id, result.text);
  if (isAgentToolName(tool.name) && holdAgentToolResult(live, tool.id, { rec, workflow, result }))
    return;
  live.onEvent({
    type: "tool.updated",
    callId: tool.id,
    title: tool.title,
    kind: toolKindFromName(tool.name),
    status: result.isError ? (live.stoppedCalls.has(tool.id) ? "stopped" : "failed") : "completed",
    detail: result.text || undefined,
    preview: previewFromTool(tool.name, tool.input, result.text),
  });
  if (
    !result.isError &&
    applyClaudeTaskTool(live.claudeTasks, tool.name, tool.input, result.text)
  ) {
    live.onEvent({
      type: "tasks.updated",
      key: CLAUDE_TASKS_KEY,
      // The map is the source of truth, so a TaskUpdate subject is a rename.
      authoritative: true,
      providerSessionId: live.claudeSessionId,
      items: [...live.claudeTasks.values()],
    });
  }
  // What a subagent hands back is the last thing it said, so it closes out
  // that agent's own trail rather than sitting on the parent row as detail.
  if (isAgentToolName(tool.name) && result.text.trim() && !result.isError) {
    live.onEvent({
      type: "agent.step",
      callId: tool.id,
      stepId: `${tool.id}:report`,
      kind: "message",
      text: result.text,
    });
  }
  if (isAgentToolName(tool.name)) settleInlineAgentTask(live, tool.id);
}

function watchWorkflow(live: Live, reference: ClaudeWorkflowReference): void {
  if (live.workflowWatches.has(reference.taskId)) return;
  const providerSessionId = live.claudeSessionId;
  const outputWork = captureNativeOutputWork({ additionalInput: true });
  const emit = nativeOutputSink(outputWork, live.onEvent);
  let stopped = false;
  let finalStatus: string | undefined;
  let reading = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const snapshotCache = new Map<string, string>();
  const poll = async () => {
    if (stopped || reading) return;
    reading = true;
    const final = finalStatus !== undefined;
    try {
      await loadClaudeWorkflowArtifacts({
        cwd: live.cwd,
        providerAccountId: live.providerAccountId,
        providerSessionId,
        runId: reference.runId,
        callId: reference.callId,
        snapshotCache,
        onEvent: (event) => {
          if (!stopped) emit(event);
        },
        ...(finalStatus !== undefined
          ? {
              status:
                finalStatus === "completed" ? ("completed" as const) : ("interrupted" as const),
            }
          : {}),
      });
    } catch {
      /* Artifact discovery is best effort; the workflow itself remains authoritative. */
    }
    reading = false;
    if (stopped) return;
    if (final) {
      live.workflowWatches.delete(reference.taskId);
      return;
    }
    if (finalStatus !== undefined) {
      void poll();
      return;
    }
    timer = scheduleNativeOutputCallback(() => {
      void poll();
    }, 2_000);
  };
  live.workflowWatches.set(reference.taskId, {
    stop: () => {
      stopped = true;
      cancelNativeOutputCallback(timer);
    },
    finish: (status) => {
      finalStatus = status;
      cancelNativeOutputCallback(timer);
      void poll();
    },
  });
  const outcome = live.workflowOutcomes.get(reference.taskId);
  if (outcome !== undefined) finalStatus = outcome;
  void poll();
}

/**
 * A subagent that was never backgrounded reports back on the parent's own tool
 * result, and Claude sends no task record for one that ended inline. Without
 * this its task would keep the turn open for good: the reply reads as finished
 * while the composer and the plan's Build button stay disabled until a restart.
 */
function settleInlineAgentTask(live: Live, toolUseId: string): void {
  let settled = false;
  for (const [taskId, task] of [...live.agentTasks]) {
    if (task.toolUseId !== toolUseId || task.backgrounded) continue;
    live.agentTasks.delete(taskId);
    live.backgroundTasks.delete(taskId);
    settled = true;
  }
  if (!settled) return;
  maybeFinishTurn(live);
  syncBackgroundWait(live);
}

function handleResult(live: Live, rec: Record<string, unknown>): void {
  if (isSubagentMessage(rec)) return;
  if (isReplayedTaskNotificationResult(rec)) {
    live.usageLimit = null;
    return;
  }
  // A turn cut short leaves its open calls pending: its end settles them as failed or interrupted.
  if (!live.stopRequested && turnStatusFromResult(rec).status === "completed")
    closeUnansweredServerTools(live);
  // A /compact result reports the summarizer call's usage, not the rebuilt
  // conversation level. The next real turn will provide the fresh reading.
  if (!live.manualCompaction) {
    const context = contextFromResult(rec, live.contextModel);
    if (context) {
      if (context.window !== undefined) {
        live.contextWindowRequestId = null;
        if (live.contextModel)
          live.contextCapacity = { model: live.contextModel, window: context.window };
      }
      live.onEvent({ type: "context", ...context });
    }
  }
  // Compaction is billed too, so its result counts.
  const usage = usageFromResult(rec);
  if (usage) live.onEvent({ type: "usage", ...usage });
  const metrics = turnMetricsFromResult(rec);
  if (metrics) live.onEvent({ type: "turn.metrics", ...metrics });

  const result = turnStatusFromResult(rec);
  if (result.status === "failed" && result.error && !live.cancelled) {
    reportTurnError(live, result.error);
  }
  // A refused window can still fall back to another model, so only a turn
  // that ended in error was stopped by it.
  const turnErrored = rec.is_error === true || result.status === "failed";
  const modelCredits = [...live.reportedTurnErrors].some(
    (error) => sessionErrorPresentation(error).modelCredits,
  );
  const usageLimit = modelCredits
    ? ({ reason: "model-credits" } as const)
    : (live.usageLimit ?? (isUsageLimitResult(rec) ? {} : null));
  live.usageLimit = null;
  if (usageLimit && turnErrored && !live.cancelled) {
    live.onEvent({ type: "usage.limited", ...usageLimit });
  }
  live.turnResultSeen = true;
  if (live.unreadTaskNotice) holdForFollowUp(live);
  maybeFinishTurn(live);
  showBackgroundRows(live);
  syncBackgroundWait(live);
}

async function handleControlRequest(
  sessionId: string,
  live: Live,
  control: ClaudeControlRequest,
): Promise<void> {
  return runNativeOutputWork(
    async (outputWork) => {
      const emitNative = nativeOutputSink(outputWork, (event: Parameters<Live["onEvent"]>[0]) =>
        live.onEvent(event),
      );
      if (control.subtype !== "can_use_tool" && control.subtype !== "permission") {
        await nativeOutputSink(outputWork, writeJson)(
          live,
          buildControlResponse(control.requestId, {}),
        );
        return;
      }

      const toolName = control.toolName ?? "tool";
      const input = control.input ?? {};

      if (live.cancelled || live.muteUpdates) {
        await nativeOutputSink(outputWork, writeJson)(
          live,
          buildControlResponse(control.requestId, toClaudePermissionResult("deny", input)),
        ).catch(() => undefined);
        return;
      }

      if (toolName === "AskUserQuestion") {
        const questions = questionsFromUnknown(input);
        const uiId = live.nextApprovalUiId++;
        const pending = nativeOutputSink(outputWork, waitQuestion)(
          live,
          uiId,
          control.requestId,
          {
            type: "question.asked",
            requestId: uiId,
            title: questionPromptTitle(questions) || extractAskUserQuestionTitle(input),
            questions,
            callId: control.toolUseId,
            behavior: "blocking",
            dismissAction: "cancel",
          },
          (reply) =>
            nativeOutputSink(outputWork, writeJson)(
              live,
              buildControlResponse(
                control.requestId,
                reply.kind === "answered"
                  ? { behavior: "allow", updatedInput: askUserQuestionAllowInput(input, reply) }
                  : { behavior: "deny", message: "User cancelled tool execution." },
              ),
            ),
        );
        nativeOutputSink(outputWork, showNextQuestion)(live);
        const outcome = await pending;
        const decision =
          outcome === "cancelled"
            ? "cancelled"
            : outcome.kind === "answered"
              ? "answered"
              : "skipped";
        emitNative({
          type: "question.resolved",
          requestId: uiId,
          decision,
          ...(outcome !== "cancelled" && outcome.kind === "answered" ? { reply: outcome } : {}),
        });
        nativeOutputSink(outputWork, showNextQuestion)(live);
        return;
      }

      if (toolName === "ExitPlanMode") {
        const plan = extractExitPlanModePlan(input);
        if (plan) emitNative({ type: "plan", text: plan });
        await nativeOutputSink(outputWork, writeJson)(
          live,
          buildControlResponse(control.requestId, {
            behavior: "deny",
            message: plan
              ? "The client captured your proposed plan. Stop here and wait for the user's feedback or implementation request in a later turn."
              : "The client has not received your plan text. Return the complete implementation plan as your final Markdown response with a heading and concrete steps, then stop. Do not implement it; the user can approve it with the client's Build action.",
          }),
        );
        return;
      }

      nativeOutputSink(outputWork, applyKnownToolInput)(live, toolName, input, control.toolUseId);

      const scope = hubPermissionScope(sessionId, toolName, input);
      const hubScope = scope instanceof Promise ? await scope : scope;
      if (hubScope === "read") {
        const decision = live.cancelled || live.muteUpdates ? "deny" : "allow";
        await nativeOutputSink(outputWork, writeJson)(
          live,
          buildControlResponse(control.requestId, toClaudePermissionResult(decision, input)),
        );
        return;
      }

      if (live.planning) {
        const kind = toolKindFromName(toolName);
        const hub = hubToolIdentity(toolName);
        const parentMessage =
          hub?.group === "conversation" &&
          hub.tool === "conversation_tools_call" &&
          input.id === "conversation:agents.send" &&
          asRecord(input.input)?.runId === "parent";
        const decision = kind === "read" || kind === "search" || parentMessage ? "allow" : "deny";
        await nativeOutputSink(outputWork, writeJson)(
          live,
          buildControlResponse(control.requestId, toClaudePermissionResult(decision, input)),
        );
        return;
      }

      if (live.runtimeMode === "full-access") {
        await nativeOutputSink(outputWork, writeJson)(
          live,
          buildControlResponse(control.requestId, toClaudePermissionResult("allow", input)),
        );
        return;
      }

      // The Host's MCP approval is the one prompt for a Hub-gated call. In auto mode this request
      // means Claude's reviewer wants a person, so this prompt stays and the Host then allows it.
      if (hubScope === "host" && live.runtimeMode !== "auto") {
        const decision = live.cancelled || live.muteUpdates ? "deny" : "allow";
        await nativeOutputSink(outputWork, writeJson)(
          live,
          buildControlResponse(control.requestId, toClaudePermissionResult(decision, input)),
        );
        return;
      }

      const tool = control.toolUseId ? live.toolsById.get(control.toolUseId) : undefined;
      const sessionApprovalScope = claudeSessionApprovalScope(
        control,
        tool?.confirmedTopLevel ? tool.name : undefined,
      );
      const uiId = live.nextApprovalUiId++;
      const pending = nativeOutputSink(outputWork, waitApproval)(
        live,
        uiId,
        control.requestId,
        input,
        sessionApprovalScope,
      );
      emitNative({
        type: "approval.requested",
        requestId: uiId,
        occurrenceId: pending.occurrenceId,
        title: toolTitle(toolName, input),
        kind: toolKindFromName(toolName),
        callId: control.toolUseId,
        preview: previewFromTool(toolName, input),
        ...(sessionApprovalScope ? { sessionApprovalScope } : {}),
      });
      const outcome = await pending;
      const scoped = outcome === CLAUDE_WORKSPACE_GLOB;
      const decision = scoped ? "allow" : outcome;
      emitNative({
        type: "approval.resolved",
        requestId: uiId,
        occurrenceId: pending.occurrenceId,
        decision,
      });
      if (decision === "cancelled" || !Array.from(liveByThread.values()).includes(live)) return;
      // Session grants are rooted in the admitted execution cwd even if Claude changed its cwd.
      const approvedInput = scoped ? { ...input, path: live.cwd } : input;
      await nativeOutputSink(outputWork, writeJson)(
        live,
        buildControlResponse(control.requestId, toClaudePermissionResult(decision, approvedInput)),
      );
    },
    { additionalInput: true },
  );
}

function applyKnownToolInput(
  live: Live,
  toolName: string,
  input: Record<string, unknown>,
  callId?: string,
): void {
  if (!callId || Object.keys(input).length === 0) return;
  const existing = live.toolsById.get(callId);
  if (existing) {
    existing.input = input;
    existing.title = toolTitle(toolName, input);
  }
  live.onEvent({
    type: "tool.updated",
    callId,
    title: toolTitle(toolName, input),
    kind: toolKindFromName(toolName),
    status: "pending",
    preview: previewFromTool(toolName, input),
  });
}

function waitApproval(
  live: Live,
  uiId: number,
  requestId: string,
  input: Record<string, unknown>,
  sessionApprovalScope?: SessionApprovalScope,
): Promise<ApprovalOutcome> & { occurrenceId: string } {
  const occurrenceId = createApprovalOccurrenceId();
  const promise = new Promise<ApprovalOutcome>((resolve) => {
    live.approvals.set(uiId, { requestId, input, occurrenceId, sessionApprovalScope, resolve });
  }).finally(() => {
    if (live.approvals.get(uiId)?.occurrenceId === occurrenceId) live.approvals.delete(uiId);
  });
  return Object.assign(promise, { occurrenceId });
}

function waitQuestion(
  live: Live,
  uiId: number,
  requestId: string,
  event: Extract<HarnessEvent, { type: "question.asked" }>,
  deliver: QuestionDelivery["deliver"],
): Promise<UserQuestionReply | "cancelled"> {
  captureNativeOutputCurrentEvent(event);
  return new Promise<UserQuestionReply | "cancelled">((resolve) => {
    live.questions.set(uiId, { requestId, event, deliver, resolve });
  }).finally(() => {
    live.questions.delete(uiId);
  });
}

function showNextQuestion(live: Live): void {
  if (live.muteUpdates || live.cancelled) return;
  if (live.visibleQuestionId !== null && live.questions.has(live.visibleQuestionId)) return;
  const next = live.questions.entries().next().value;
  live.visibleQuestionId = next?.[0] ?? null;
  if (next) live.onEvent(next[1].event);
}

function emitTaskListIfNeeded(live: Live, toolName: string, input: Record<string, unknown>): void {
  if (!isTodoTool(toolName)) return;
  const items = taskListFromTodos(input);
  if (items) live.onEvent({ type: "tasks.updated", items });
}

function handleAgentLifecycle(live: Live, rec: Record<string, unknown>): boolean {
  const started = parseTaskStarted(rec);
  if (started) {
    if (started.ambient) return true;
    live.backgroundTasks.set(started.taskId, {
      description: started.description,
      toolUseId: started.toolUseId,
      taskType: started.taskType,
      outputPath:
        stringField(rec, "output_file") ||
        (started.toolUseId ? live.toolsById.get(started.toolUseId)?.outputPath : undefined),
    });
    syncBackgroundWait(live);
    watchCommandOutput(live, started.taskId);
    if (!isAgentTaskType(started.taskType)) return true;
    live.agentTasks.set(started.taskId, {
      taskId: started.taskId,
      toolUseId: started.toolUseId,
      description: started.description,
      taskType: started.taskType,
      backgrounded: started.backgrounded,
      nested: started.nested,
    });
    upsertAgentTool(live, started.toolUseId, started.description, "in_progress");
    // SendMessage takes a local agent's task id. Only this event names both the id and the call
    // that started it, and the main agent can only reach the agents it started itself.
    if (
      started.taskType === "local_agent" &&
      started.toolUseId &&
      !started.nested &&
      rec.owned_by_subagent !== true
    )
      live.onEvent({
        type: "agent.address",
        callId: started.toolUseId,
        agentId: started.taskId,
      });
    return true;
  }

  const progress = parseTaskProgress(rec);
  if (progress) {
    const task = live.agentTasks.get(progress.taskId);
    const source = progress.toolUseId ? live.toolsById.get(progress.toolUseId) : undefined;
    if (!task && (!source || !isAgentToolName(source.name))) return true;
    const title = progress.description || task?.description || "Subagent";
    const detail =
      progress.summary ||
      progress.lastToolName ||
      (progress.subagentType
        ? `${progress.subagentType.replace(/[_-]+/g, " ")} subagent`
        : undefined);
    upsertAgentTool(live, progress.toolUseId ?? task?.toolUseId, title, "in_progress", detail);
    return true;
  }

  const updated = parseTaskUpdated(rec);
  if (updated) {
    const task = live.agentTasks.get(updated.taskId);
    if (task && updated.backgrounded !== undefined) {
      task.backgrounded = updated.backgrounded;
    }
    if (task && updated.description) task.description = updated.description;
    const background = live.backgroundTasks.get(updated.taskId);
    if (background && updated.description) {
      background.description = updated.description;
    }
    if (isTerminalAgentTaskStatus(updated.status)) {
      settleBackgroundRow(live, updated.taskId, updated.status ?? "completed", updated.error);
      settleWorkflow(live, updated.taskId, updated.status ?? "completed", updated.error);
      live.workflowWatches.get(updated.taskId)?.finish(updated.status ?? "completed");
      finishBackgroundTask(live, updated.taskId);
      completeAgentTask(
        live,
        updated.taskId,
        taskOutcome(live, updated.taskId, updated.status),
        updated.error,
      );
    }
    return true;
  }

  const notice = parseTaskNotification(rec);
  if (notice) {
    if (!notice.ambient) {
      noteTaskNotification(live, notice);
      settleWorkflow(live, notice.taskId, notice.status, notice.summary || undefined);
      live.workflowWatches.get(notice.taskId)?.finish(notice.status);
      finishBackgroundTask(live, notice.taskId);
      completeAgentTask(
        live,
        notice.taskId,
        taskOutcome(live, notice.taskId, notice.status),
        notice.summary || undefined,
      );
    }
    return true;
  }

  const allTasks = parseBackgroundTasks(rec);
  if (!allTasks) return false;
  const next = new Set(allTasks.map((task) => task.taskId));
  for (const id of [...live.backgroundTasks.keys()]) {
    if (next.has(id)) continue;
    settleBackgroundRow(live, id, "completed");
    finishBackgroundTask(live, id);
  }
  for (const row of allTasks) {
    if (!live.backgroundTasks.has(row.taskId)) {
      live.backgroundTasks.set(row.taskId, { description: row.description });
    }
  }
  const liveTasks = allTasks.filter((task) => isAgentTaskType(task.taskType));
  for (const id of [...live.agentTasks.keys()]) {
    if (!next.has(id)) completeAgentTask(live, id, "completed");
  }
  for (const row of liveTasks) {
    if (live.agentTasks.has(row.taskId)) continue;
    // The list carries no tool_use_id and often lands before task_started, so
    // find the Agent call that spawned it rather than opening a second row.
    const toolUseId = unclaimedAgentCall(live, row.description);
    live.agentTasks.set(row.taskId, {
      taskId: row.taskId,
      toolUseId,
      description: row.description,
      taskType: row.taskType,
      nested: false, // The list does not say; a task already in the list is background anyway.
      backgrounded: true,
    });
    upsertAgentTool(live, toolUseId, row.description, "in_progress");
  }
  maybeFinishTurn(live);
  syncBackgroundWait(live);
  return true;
}

function settleWorkflow(live: Live, taskId: string, status: string, detail?: string): void {
  const background = live.backgroundTasks.get(taskId);
  const callId = background?.taskType === "local_workflow" ? background.toolUseId : undefined;
  if (background?.taskType === "local_workflow") live.workflowOutcomes.set(taskId, status);
  if (!callId || live.muteUpdates) return;
  live.onEvent({
    type: "tool.updated",
    callId,
    status: taskOutcome(live, taskId, status),
    ...(detail ? { detail } : {}),
  });
}

function handleToolProgress(live: Live, rec: Record<string, unknown>): void {
  const progress = parseToolProgress(rec);
  if (!progress) return;
  const tool =
    live.toolsById.get(progress.toolUseId) ??
    (progress.parentToolUseId ? live.toolsById.get(progress.parentToolUseId) : undefined);
  if (!tool || !isAgentToolName(tool.name)) return;
  live.onEvent({
    type: "tool.updated",
    callId: tool.id,
    title: tool.title,
    kind: "agent",
    status: "in_progress",
  });
  // Progress names the call in flight. That is a step in the run, not the
  // result of it, so it goes to the panel rather than onto the Agent row.
  if (progress.toolName) {
    live.onEvent({
      type: "agent.step",
      callId: tool.id,
      stepId: progress.toolUseId,
      kind: "tool",
      text: progress.toolName,
      status: "in_progress",
      ...(progress.subagentType ? { agentType: progress.subagentType } : {}),
    });
  }
}

/**
 * What an Agent/Task call tells the transcript about the run it starts: the
 * model it asked for, and the prompt it hands the subagent.
 */
function agentCallFields(
  name: string,
  input: Record<string, unknown>,
): { agentModel?: string; agentPrompt?: string } {
  if (!isAgentToolName(name)) return {};
  const model = stringField(input, "model");
  const prompt = stringField(input, "prompt");
  return {
    ...(model ? { agentModel: model } : {}),
    ...(prompt ? { agentPrompt: prompt } : {}),
  };
}

/**
 * The Agent call a subagent message belongs to, or nothing when the message
 * came from somewhere the parent transcript has no row for.
 */
function subagentParent(live: Live, rec: Record<string, unknown>): InFlightTool | undefined {
  const parentId = stringField(rec, "parent_tool_use_id");
  if (!parentId) return undefined;
  const parent = live.toolsById.get(parentId);
  if (!parent || !isAgentToolName(parent.name)) return undefined;
  return parent;
}

/**
 * A call a subagent made, mirrored onto the Agent row that spawned it. The
 * parent keeps its own "still running" status; the step is what the panel
 * under that row reads back.
 */
function noteSubagentTool(
  live: Live,
  rec: Record<string, unknown>,
  id: string,
  name: string,
  input: Record<string, unknown>,
): void {
  const parent = subagentParent(live, rec);
  if (!parent) return;
  const title = toolTitle(name, input);
  // No detail: the Agent row's detail is the report the run hands back, and
  // writing the call of the moment there would leave whatever the subagent
  // happened to do last standing in as its result.
  live.onEvent({
    type: "tool.updated",
    callId: parent.id,
    title: parent.title,
    kind: "agent",
    status: "in_progress",
  });
  if (!id) return;
  const preview = previewFromTool(name, input);
  live.onEvent({
    type: "agent.step",
    callId: parent.id,
    stepId: id,
    kind: "tool",
    text: title,
    toolKind: toolKindFromName(name),
    status: "in_progress",
    ...(preview ? { preview } : {}),
  });
}

/**
 * What a subagent said and thought on its way through the work. Its prose
 * never joins the parent transcript — that would read as the main agent
 * talking — but it is the most legible thing in the panel for its own row.
 */
function noteSubagentNarration(live: Live, rec: Record<string, unknown>): void {
  const parent = subagentParent(live, rec);
  if (!parent) return;
  const model = stringField(asRecord(rec.message), "model");
  if (model)
    live.onEvent({
      type: "tool.updated",
      callId: parent.id,
      kind: "agent",
      agentModel: model,
    });
  const messageId = assistantMessageId(rec) ?? crypto.randomUUID();
  const thinking = assistantThinkingBlocks(rec).join("").trim();
  if (thinking) {
    live.onEvent({
      type: "agent.step",
      callId: parent.id,
      stepId: `${messageId}:thinking`,
      kind: "reasoning",
      text: thinking,
    });
  }
  const text = assistantTextBlocks(rec).join("").trim();
  if (text) {
    live.onEvent({
      type: "agent.step",
      callId: parent.id,
      stepId: `${messageId}:text`,
      kind: "message",
      text,
    });
  }
}

/** Settles the subagent's own tool rows once their results come back. */
function noteSubagentResults(live: Live, rec: Record<string, unknown>): void {
  const parent = subagentParent(live, rec);
  if (!parent) return;
  for (const result of toolResultsFromUserMessage(rec)) {
    live.onEvent({
      type: "agent.step",
      callId: parent.id,
      stepId: result.toolUseId,
      kind: "tool",
      text: "",
      status: result.isError ? "failed" : "completed",
      // A failure is shown open and in red from `detail`; a success keeps its
      // result as bounded `output` for the panel to expand.
      ...(result.isError && result.text ? { detail: result.text } : {}),
      ...(!result.isError && result.text ? { output: result.text } : {}),
    });
  }
}

/**
 * A backgrounded subagent's Agent call returns a launch notice, not its report: the card stays
 * open until the task ends. While a steer's move request for it is unanswered the result is held,
 * since it is either that notice or the real report; `settleMove` decides which.
 */
function holdAgentToolResult(live: Live, toolUseId: string, held: HeldToolResult): boolean {
  for (const task of live.agentTasks.values()) {
    if (task.toolUseId !== toolUseId) continue;
    if (task.backgrounded) return true;
    if (task.moveRequested) {
      (task.heldResults ??= []).push(held);
      return true;
    }
  }
  return false;
}

/** The answer to a move request (`null`: it failed, was refused or was given up on). */
function settleMove(
  live: Live,
  task: LiveAgentTask,
  payload: Record<string, unknown> | null,
): void {
  task.moveRequested = false;
  const held = task.heldResults ?? [];
  task.heldResults = undefined;
  if (payload && moveAnswered(payload)) {
    // Moved: what was held is the launch notice, which never closes the card.
    task.backgrounded = true;
    return;
  }
  // Not moved: the subagent still runs in the foreground and what was held is its real report.
  if (live.agentTasks.get(task.taskId) !== task) return;
  for (const entry of held) applyToolResult(live, entry.rec, entry.workflow, entry.result);
}

/**
 * Asks Claude to move every running top-level foreground subagent to the background, so a steer
 * is read at its next step instead of after they return. Waits at most `moveLimit.ms` in total;
 * whatever failed, timed out or was not answered, the steer is still written. Returns early when
 * Stop is asked, and the caller then writes nothing.
 */
async function moveForegroundSubagents(live: Live, writer: ByteTurnWriter): Promise<void> {
  const targets = foregroundSubagents(live.agentTasks.values());
  if (targets.length === 0) return;
  const answers: Promise<void>[] = [];
  const stopped = new Promise<void>((resolve) => {
    live.releaseMoveWait = resolve;
  });
  for (const task of targets) {
    if (live.stopRequested || live.cancelled || !live.activeTurn) break;
    const requestId = nextControlId(live);
    task.moveRequested = true;
    const answered = new Promise<void>((resolve) => {
      live.moveWaiters.set(requestId, (payload) => {
        live.moveWaiters.delete(requestId);
        settleMove(live, task, payload);
        resolve();
      });
    });
    answers.push(answered);
    await writeJson(
      live,
      buildControlRequest(requestId, { subtype: "background_tasks", tool_use_id: task.toolUseId }),
      writer,
    ).catch(() => live.moveWaiters.get(requestId)?.(null));
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, moveLimit.ms);
  });
  if (live.stopRequested) live.releaseMoveWait?.();
  await Promise.race([Promise.all(answers), limit, stopped]);
  clearTimeout(timer);
  live.releaseMoveWait = null;
  if (live.stopRequested) return;
  // Past the limit the subagent counts as a foreground one again; a late answer still moves it.
  for (const task of targets) if (task.moveRequested) settleMove(live, task, null);
}

/** The latest Agent call with this description that no task has claimed yet. */
function unclaimedAgentCall(live: Live, description: string): string | undefined {
  const claimed = new Set([...live.agentTasks.values()].map((task) => task.toolUseId));
  let match: string | undefined;
  for (const tool of live.toolsById.values()) {
    if (!isAgentToolName(tool.name) || claimed.has(tool.id)) continue;
    if (stringField(tool.input, "description") === description) match = tool.id;
  }
  return match;
}

function upsertAgentTool(
  live: Live,
  callId: string | undefined,
  title: string,
  status: string,
  detail?: string,
): void {
  const id = callId ?? agentFallbackCallId(title);
  const existing = live.toolsById.get(id);
  if (!existing) {
    live.toolsById.set(id, {
      id,
      name: "Agent",
      input: {},
      inputJson: createJsonRecordAccumulator(),
      title,
    });
    live.onEvent({
      type: "tool.started",
      callId: id,
      title,
      kind: "agent",
      status,
    });
    if (status !== "in_progress" && status !== "pending" && status !== "running") {
      live.onEvent({
        type: "tool.updated",
        callId: id,
        title,
        kind: "agent",
        status,
        ...(detail ? { detail } : {}),
      });
    }
    return;
  }
  if (title) existing.title = title;
  live.onEvent({
    type: "tool.updated",
    callId: id,
    title: existing.title,
    kind: "agent",
    status,
    ...(detail ? { detail } : {}),
  });
}

/** How a finished task reads in the transcript: done, stopped by you, or failed. */
function taskOutcome(
  live: Live,
  taskId: string,
  status?: string,
): "completed" | "stopped" | "failed" {
  const settled = settledTaskStatus(status ?? "completed", live.stoppedTasks.has(taskId));
  return settled === "completed" || settled === "stopped" ? settled : "failed";
}

function completeAgentTask(live: Live, taskId: string, status: string, detail?: string): void {
  const task = live.agentTasks.get(taskId);
  live.agentTasks.delete(taskId);
  if (task) {
    upsertAgentTool(
      live,
      task.toolUseId,
      task.description,
      status,
      status === "stopped"
        ? STOPPED_DETAIL
        : (detail ?? (status === "failed" ? "Subagent failed." : undefined)),
    );
  }
  maybeFinishTurn(live);
}

/**
 * A task is done and Claude gets a notification about it. If Claude had already
 * yielded, that starts a follow-up turn, so hold the Bycoda turn open for it
 * rather than settling in the gap between the two. While Claude still works,
 * its result decides whether the notification was read.
 */
function finishBackgroundTask(live: Live, taskId: string): void {
  if (!live.backgroundTasks.delete(taskId)) return;
  if (live.turnResultSeen) holdForFollowUp(live);
  else live.unreadTaskNotice = true;
  maybeFinishTurn(live);
  syncBackgroundWait(live);
}

/** Keeps the Bycoda turn open until the follow-up turn starts or the grace runs out. */
function holdForFollowUp(live: Live): void {
  live.unreadTaskNotice = false;
  if (!live.activeTurn || live.awaitingResume) return;
  live.awaitingResume = scheduleNativeOutputCallback(() => {
    live.awaitingResume = null;
    // Grace expired: stop waiting and clear the fence so the next message is admitted.
    live.queryFence.settle();
    maybeFinishTurn(live);
    syncBackgroundWait(live);
  }, RESUME_GRACE_MS);
}

/**
 * Claude began another turn inside this Bycoda turn: woken by a finished
 * task, or by a follow-up written in while it waited. Its own result, not the
 * earlier one, decides when the Bycoda turn ends.
 */
function noteClaudeTurnStarted(live: Live): void {
  if (!live.activeTurn || !live.turnResultSeen) return;
  live.queryGeneration = live.queryFence.begin();
  live.turnResultSeen = false;
  // A new message, not more of the last one: its snapshot must not be
  // compared against what the earlier turn streamed.
  live.emittedAssistant = "";
  live.emittedReasoning = "";
  live.pendingAssistantBoundary = false;
  // Close the message Claude left off with, so the reply starts its own and
  // the fold puts the earlier one away, the same as prose between tool calls.
  // A background command's row already sits between the two; a subagent's
  // report is noted in the trail to do the same.
  live.onEvent({ type: "message.completed" });
  live.onEvent({ type: "reasoning.completed" });
  for (const text of live.taskNotes) live.onEvent({ type: "status", text });
  live.taskNotes = [];
  clearAwaitingResume(live);
  syncBackgroundWait(live);
}

/**
 * Claude yielded with commands still running. Each gets a live row under the
 * message it left off with, like any call in flight, until it finishes.
 * Subagents already have a row of their own.
 */
function showBackgroundRows(live: Live): void {
  if (!live.activeTurn || live.cancelled) return;
  for (const [taskId, task] of live.backgroundTasks) {
    if (live.backgroundRows.has(taskId) || live.agentTasks.has(taskId)) continue;
    const source = task.toolUseId ? live.toolsById.get(task.toolUseId) : undefined;
    if (source && isAgentToolName(source.name)) continue;
    const callId = `background:${taskId}`;
    live.backgroundRows.set(taskId, callId);
    live.onEvent({
      type: "tool.started",
      callId,
      title: source ? toolTitle(source.name, source.input) : task.description,
      kind: source ? toolKindFromName(source.name) : "execute",
      status: "in_progress",
      background: true,
      ...(source ? { preview: previewFromTool(source.name, source.input) } : {}),
    });
    watchCommandOutput(live, taskId);
  }
}

/** Paths are taken only from a Bash result associated with this task. */
function noteCommandOutputPath(
  live: Live,
  rec: Record<string, unknown>,
  toolUseId: string,
  text: string,
): void {
  const result = asRecord(rec.tool_use_result);
  const path =
    stringField(result, "outputFile") ||
    stringField(result, "output_file") ||
    text.match(/Output is being written to:\s*([^\r\n]+)/i)?.[1]?.trim();
  if (!path) return;
  const tool = live.toolsById.get(toolUseId);
  if (tool) tool.outputPath = path;
  for (const [taskId, task] of live.backgroundTasks) {
    if (task.toolUseId !== toolUseId) continue;
    task.outputPath = path;
    watchCommandOutput(live, taskId);
  }
}

function stopOutputWatches(live: Live): void {
  for (const watch of live.outputWatches.values()) watch.stop();
  live.outputWatches.clear();
  for (const watch of live.workflowWatches.values()) watch.stop();
  live.workflowWatches.clear();
}

/** Consecutive missing-file polls (about a second each) before the row says it is still waiting. */
const OUTPUT_WAIT_REPORT_AFTER = 30;
/** Extra attempts after the last read of a finished task fails. */
const OUTPUT_FINAL_RETRIES = 3;
/** Poll interval while output keeps changing, and the cap it backs off to while it stays unchanged. */
const OUTPUT_POLL_MIN_MS = 1_000;
const OUTPUT_POLL_MAX_MS = 5_000;
/** One stalled read (a remote Host that stopped answering) must not stop later polls. */
const OUTPUT_READ_TIMEOUT_MS = 15_000;

/** Back off while a running command prints nothing new; the task notification still finishes at once. */
export function nextOutputPollDelay(current: number, changed: boolean): number {
  return changed ? OUTPUT_POLL_MIN_MS : Math.min(OUTPUT_POLL_MAX_MS, Math.round(current * 1.5));
}

function watchCommandOutput(live: Live, taskId: string, reportedTask?: BackgroundTask): void {
  const task = reportedTask ?? live.backgroundTasks.get(taskId);
  const callId = live.backgroundRows.get(taskId);
  const path = task?.outputPath;
  const source = task?.toolUseId ? live.toolsById.get(task.toolUseId) : undefined;
  if (!path || !callId || source?.name !== "Bash" || live.outputWatches.has(taskId)) return;
  if (
    !/^[a-zA-Z0-9_-]+$/.test(taskId) ||
    !path.replace(/\\/g, "/").endsWith(`/tasks/${taskId}.output`)
  )
    return;
  let stopped = false;
  const outputWork = captureNativeOutputWork({ additionalInput: true });
  let finished = false;
  let reading = false;
  /** What the row currently shows, including any unavailable note. */
  let last = "";
  /** The latest successfully read output, without notes. */
  let lastOutput = "";
  let failures = 0;
  let finalFailures = 0;
  let pollDelay = OUTPUT_POLL_MIN_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const emitOutput = nativeOutputSink(outputWork, (text: string) => {
    if (stopped || live.cancelled || live.muteUpdates || text === last) return;
    last = text;
    live.onEvent({
      type: "tool.updated",
      callId,
      preview: { ...previewFromTool(source.name, source.input), kind: "shell", output: text },
    });
  });
  const poll = async () => {
    if (stopped || reading) return;
    reading = true;
    const finalRead = finished;
    let failed = false;
    try {
      // A read that never settles is abandoned; its late result is ignored.
      const output = await withTimeout(
        readHarnessTaskOutput(path, taskId),
        OUTPUT_READ_TIMEOUT_MS,
        "Claude task output read",
      );
      failures = 0;
      const next = output.truncated
        ? `[Earlier output omitted]
${output.text}`
        : output.text;
      pollDelay = nextOutputPollDelay(pollDelay, next !== lastOutput);
      lastOutput = next;
      emitOutput(lastOutput);
    } catch (error) {
      failed = true;
      failures += 1;
      pollDelay = OUTPUT_POLL_MIN_MS;
      // A missing file is normal until the provider creates it, so it is only
      // reported once the command has finished or has been missing for a long
      // while. Any other read error is reported after a few retries.
      const missing = (error as { code?: unknown } | null)?.code === "ENOENT";
      const persistent = missing ? failures >= OUTPUT_WAIT_REPORT_AFTER : failures >= 3;
      if (finalRead ? finalFailures >= OUTPUT_FINAL_RETRIES : persistent) {
        const note = missing
          ? finalRead
            ? "[Output unavailable: the task output file was not found]"
            : "[Waiting for the task output file]"
          : "[Output unavailable: the task output file could not be read]";
        emitOutput(
          lastOutput
            ? `${lastOutput}
${note}`
            : note,
        );
      }
    } finally {
      reading = false;
      if (!stopped) {
        if (finalRead && failed && finalFailures < OUTPUT_FINAL_RETRIES) {
          // A failed last read is retried briefly before the watcher gives up.
          finalFailures += 1;
          timer = setTimeout(() => void poll(), 250);
        } else if (finished && finalRead) {
          stopped = true;
          live.outputWatches.delete(taskId);
          if (failed) outputWork?.fail("claude-file-output-failed");
          else outputWork?.finish();
        } else timer = setTimeout(() => void poll(), finished ? 0 : pollDelay);
      } else outputWork?.fail("claude-file-output-retired");
    }
  };
  live.outputWatches.set(taskId, {
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      if (!reading) outputWork?.fail("claude-file-output-retired");
    },
    finish: () => {
      finished = true;
      clearTimeout(timer);
      void poll();
    },
  });
  void poll();
}

function settleBackgroundRow(live: Live, taskId: string, status: string, detail?: string): void {
  const callId = live.backgroundRows.get(taskId);
  if (!callId || live.muteUpdates) return;
  live.outputWatches.get(taskId)?.finish();
  const outcome = taskOutcome(live, taskId, status);
  const note = outcome === "stopped" ? STOPPED_DETAIL : detail;
  live.onEvent({
    type: "tool.updated",
    callId,
    status: outcome,
    ...(note ? { detail: note } : {}),
  });
}

/**
 * What Claude was told when a task finished. A command's row takes the
 * summary; a subagent's is kept for the trail until Claude picks back up.
 */
function noteTaskNotification(live: Live, notice: ClaudeAgentTaskNotification): void {
  if (!live.activeTurn) return;
  if (live.backgroundRows.has(notice.taskId)) {
    if (notice.outputPath)
      watchCommandOutput(live, notice.taskId, {
        description: notice.summary,
        toolUseId: notice.toolUseId,
        outputPath: notice.outputPath,
      });
    settleBackgroundRow(live, notice.taskId, notice.status, notice.summary || undefined);
    return;
  }
  const tool = notice.toolUseId ? live.toolsById.get(notice.toolUseId) : null;
  const agent = (tool && isAgentToolName(tool.name)) || live.agentTasks.has(notice.taskId);
  if (!agent || !live.turnResultSeen) return;
  live.taskNotes.push(notice.summary || t("Subagent finished."));
}

function clearAwaitingResume(live: Live): void {
  if (!live.awaitingResume) return;
  cancelNativeOutputCallback(live.awaitingResume ?? undefined);
  live.awaitingResume = null;
}

/**
 * Tells the UI what the turn is waiting on once Claude has yielded with work
 * still running, and clears it when Claude picks the thread back up.
 */
function syncBackgroundWait(live: Live): void {
  const tasks =
    live.activeTurn && live.turnResultSeen && !live.cancelled ? [...live.backgroundTasks] : [];
  const waiting = tasks.map(([, task]) => task.description);
  const agents = tasks.filter(([taskId, task]) => isBackgroundAgent(live, taskId, task)).length;
  const key = waiting.length ? `${agents}\n${waiting.join("\n")}` : "";
  if (key === live.backgroundKey) return;
  live.backgroundKey = key;
  if (live.muteUpdates) return;
  live.onEvent({ type: "background.updated", tasks: waiting, agents });
}

/** A subagent, as opposed to a command left running in the background. */
function isBackgroundAgent(live: Live, taskId: string, task: BackgroundTask): boolean {
  if (live.agentTasks.has(taskId)) return true;
  const source = task.toolUseId ? live.toolsById.get(task.toolUseId) : undefined;
  return Boolean(source && isAgentToolName(source.name));
}

function maybeFinishTurn(live: Live): void {
  if (!live.turnResultSeen || live.commands.hasUnstarted()) return;
  if (live.agentTasks.size > 0 || live.backgroundTasks.size > 0) return;
  if (live.awaitingResume) return;
  if (!live.activeTurn && !live.turnDone) return;
  live.queryFence.settle();
  finishActiveTurn(live, [{ type: "message.completed" }, { type: "reasoning.completed" }]);
}

function finishActiveTurn(live: Live, extraEvents: HarnessEvent[] = []): void {
  clearAwaitingResume(live);
  live.turnEndPending = false;
  live.activeTurn = false;
  TurnLatch.finish(live, extraEvents);
}

function settlePendingTurn(live: Live): void {
  TurnLatch.settle(live, () => finishActiveTurn(live));
}

function markInitialized(live: Live): void {
  if (live.initialized) return;
  live.initialized = true;
  live.initDone?.();
  live.initDone = null;
}

function waitForInit(live: Live, timeoutMs: number): Promise<void> {
  if (live.exitError) return Promise.reject(live.exitError);
  if (live.initialized) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      live.initDone = null;
      reject(
        new ClaudeInitializeTimeoutError(
          `Claude initialize response timed out after ${timeoutMs} ms`,
        ),
      );
    }, timeoutMs);
    live.initDone = () => {
      clearTimeout(timer);
      if (live.exitError) reject(live.exitError);
      else resolve();
    };
  });
}

function nextControlId(live: Live): string {
  live.nextControlId += 1;
  return `bycoda_${live.nextControlId}`;
}

function writeJson(
  live: Live,
  payload: Record<string, unknown>,
  writer?: ByteTurnWriter,
): Promise<void> {
  if (!live.handle) return Promise.reject(new Error("An original Claude process is required"));
  return writer
    ? writer(JSON.stringify(payload))
    : writeChild(live.handle, JSON.stringify(payload));
}

let readChromeAccess: (() => Promise<boolean>) | undefined;

/** The Host supplies its owner-controlled browser setting for regular Claude sessions. */
export function configureClaudeChromeAccess(read: () => Promise<boolean>) {
  readChromeAccess = read;
}

type BykitHookReader = (accountId?: string, cwd?: string) => Promise<string | undefined>;
let readBykitHookCommand: BykitHookReader | undefined;

/** The Host supplies a verified `bykit hook claude` command when bykit is enabled and installed. */
export function configureClaudeBykitHook(read: BykitHookReader | undefined) {
  readBykitHookCommand = read;
}

async function chromeAccess(input: HarnessSessionInput) {
  if (
    input.privateDelegateHistory ||
    bycodaMcpOnly(input.modelSettings) ||
    claudeNativeLaunch(input).nativeReadOnly
  )
    return false;
  return readChromeAccess?.();
}

let readBykitActive: (() => Promise<boolean>) | undefined;

/** The Host tells whether bykit is switched on and installed, whoever provides its hook. */
export function configureClaudeBykitActive(read: (() => Promise<boolean>) | undefined) {
  readBykitActive = read;
}

async function bykitHookCommand(input: HarnessSessionInput): Promise<string | undefined> {
  if (!loadClaudeHooks()) return undefined;
  // A delegated child's `mcpScope` limits MCP servers. This hook is a local command, so it stays.
  if (claudeNativeLaunch(input).nativeReadOnly) return undefined;
  return readBykitHookCommand?.(input.providerAccountId, input.cwd).catch(() => undefined);
}

async function bycodaPreToolHookCommand(
  input: HarnessSessionInput,
  bridge: ConversationToolsBridge | null,
): Promise<string | undefined> {
  if (!bridge || !loadClaudeHooks()) return undefined;
  if (claudeNativeLaunch(input).nativeReadOnly) return undefined;
  const bykit = await readBykitActive?.().catch(() => false);
  return formatPreToolHookCommand(bridge, "claude", undefined, bykit);
}

function settingsKeyFor(
  input: HarnessSessionInput,
  chrome: boolean | undefined,
  mcpGeneration?: number,
  bykitHook?: string,
  bycodaHook?: string,
  skillsKey?: string,
): string {
  const account = input.providerAccountId ?? "default";
  const historyScope = input.privateDelegateHistory ? ":private" : "";
  return `${account}${historyScope}:${chrome}:${claudeSettingsKey({
    model: nativeModelId(input.model),
    effort: input.modelSettings?.effort,
    fast: input.modelSettings?.fast,
    thinking: input.modelSettings?.thinking,
    context: input.modelSettings?.context,
    autoCompact: input.modelSettings?.autoCompact,
    autoCompactWindow: input.modelSettings?.autoCompactWindow,
    advisor: input.modelSettings?.advisor,
    subagentModel: input.modelSettings?.subagentModel,
    subagentPolicy: input.modelSettings?.subagentPolicy,
    runtimeMode: input.runtimeMode,
    hooks: loadClaudeHooks(),
    // Folders are fixed at launch, so a change needs a fresh process.
  })}:${additionalDirsFor(input.sessionId).join("|")}:${JSON.stringify(input.skillPolicy)}${claudeNativeLaunch(input).nativeReadOnly ? ":ro" : ""}${leanContext(input.modelSettings) ? ":lean" : ""}${bycodaMcpOnly(input.modelSettings) ? ":mcp" : ""}${mcpGeneration !== undefined ? `:mcpGen=${mcpGeneration}` : ""}${bykitHook ? `:bykitHook=${bykitHook}` : ""}${bycodaHook ? `:bycodaHook=${bycodaHook}` : ""}${skillsKey ? `:skills=${skillsKey}` : ""}`;
}

function launchOptions(
  input: HarnessSessionInput,
  resume: string | undefined,
  sessionId: string,
): {
  model?: string;
  advisor?: string;
  subagentModel?: string;
  subagentPolicy?: string;
  effort?: string;
  resume?: string;
  sessionId?: string;
  settings?: ClaudeCliSettings;
  additionalDirs: string[];
  leanContext?: boolean;
  privateDelegateHistory?: boolean;
} & ReturnType<typeof claudeNativeLaunch> {
  const native = nativeModelId(input.model);
  const effortRaw = input.modelSettings?.effort;
  const context = input.modelSettings?.context;
  const settings: ClaudeCliSettings = {};
  const thinking = input.modelSettings?.thinking;
  if (thinking === "true" || thinking === "false") {
    settings.alwaysThinkingEnabled = thinking === "true";
  }
  if (input.modelSettings?.fast === "true") {
    settings.fastMode = true;
  }
  if (isClaudeUltracodeEffort(effortRaw)) {
    settings.ultracode = true;
  }
  if (!loadClaudeHooks()) {
    settings.disableAllHooks = true;
  }
  Object.assign(settings, claudeAutoCompactSettings(input.modelSettings));
  return {
    ...claudeNativeLaunch(input),
    model: resolveClaudeApiModelId(native, context),
    advisor: input.modelSettings?.advisor,
    subagentModel: input.modelSettings?.subagentModel,
    subagentPolicy: input.modelSettings?.subagentPolicy,
    effort: normalizeClaudeCliEffort(effortRaw, native),
    resume,
    sessionId: resume ? undefined : sessionId,
    settings: Object.keys(settings).length > 0 ? settings : undefined,
    additionalDirs: additionalDirsFor(input.sessionId),
    ...(leanContext(input.modelSettings) ? { leanContext: true } : {}),
    ...(input.privateDelegateHistory ? { privateDelegateHistory: true } : {}),
  };
}

/** Exported for tests. */
export function __claudeTestReset(): void {
  for (const live of liveByThread.values()) stopOutputWatches(live);
  liveByThread.clear();
  resumeByThread.clear();
  tasksByThread.clear();
  cancelledThreads.clear();
  resetClaudeSkillsForTest();
}
