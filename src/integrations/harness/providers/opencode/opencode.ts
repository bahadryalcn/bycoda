import { bykitLaunchChanged } from "../../core/bykitLaunch";
import { errorText } from "../../../../shared/lib/errors";
import {
  queueProviderOperation,
  assertProviderOperation,
  captureHttpOperation,
  ownsHttpOperation,
  beginProviderOperation,
  finishProviderOperation,
  observeProviderProcess,
  cancelQueuedOperation,
  type HarnessOperationContext,
} from "../turnWriter";

import { killChild } from "../../core/child";
import { retryAtField, retryAtFromTimestamp } from "../../core/retryAt";
import { withSlowStartupNotice } from "../../core/providerStartupStatus";
import { compactionFailedText } from "../../core/providerNotices";
import {
  createProviderRetirementLedger,
  ProviderRetirementError,
  preserveProviderFailure,
  settleProviderRetirements,
} from "../../core/providerRetirement";
import {
  createApprovalOccurrenceId,
  isApprovalOccurrenceId,
} from "../../../../shared/model/approvalOccurrence";
import {
  runNativeOutputWork,
  nativeOutputSink,
  captureNativeOutputCurrentEvent,
} from "../../core/nativeOutputDelivery";
import { continueAfterFailure } from "../../../../shared/lib/promiseQueue";
import { TurnLatch } from "../../../../shared/lib/turnLatch";
import { TurnNotReadyError } from "../../core/types";
import { leanContext } from "../../core/nativeToolLimits";
import { isLeadingSlashCommand, wrapPromptWithInstructions } from "../../core/runtimeContext";
import { nativeSessionCapability } from "../../core/controlTurn";
import {
  compactedText,
  compactingText,
  COMPACTION_STATUS_KEY,
} from "../../../../features/sessions/model/compactionStatus";
import { modelContextWindow, nativeModelId } from "../../../../features/sessions/model/models";
import type { RuntimeMode, TurnMetrics } from "../../../../features/sessions/model/session";
import { taskListFromToolInput } from "../../../../features/sessions/model/taskList";
import {
  deliverQuestionReply,
  QuestionReplyValidationError,
  type QuestionDelivery,
} from "../questionDelivery";
import {
  closeHarnessSse,
  execChild,
  resolveOpenCodeBinary,
  spawnChild,
  watchChild,
} from "../../core/child";
import { OpenCodeClient, OpenCodeHttpError, type OpenCodeMessage } from "./opencodeClient";
import {
  appendOpenCodeAssistantTextDelta,
  asRecord,
  assertSupportedOpenCodeVersion,
  openCodeTurnRules,
  type OpenCodePermissionRule,
  contextUsedFromMessageInfo,
  turnMetricsFromMessageInfo,
  detailFromToolPart,
  eventSessionId,
  isOpenCodeNotFound,
  openCodeChildSessionId,
  mergeOpenCodeAssistantText,
  KNOWN_HIDDEN_AGENTS,
  parseOpenCodeModelSlug,
  parseOpenCodeVersion,
  parseServerUrlFromOutput,
  permissionTitle,
  previewFromToolPart,
  sameDirectory,
  sessionErrorMessage,
  stringField,
  textDeltaEvent,
  toOpenCodePromptParts,
  toOpenCodePermissionReply,
  toolKindFromName,
  type OpenCodeApiGeneration,
  type OpenCodePart,
} from "./opencodeProtocol";
import { resolveOpenCodeV2Service } from "./opencodeService";
import { socialBridge } from "../../core/socialBridge";
import { runtimeLogsBridge } from "../../core/runtimeLogsBridge";
import { conversationToolsBridge } from "../../core/conversationToolsBridge";
import {
  bindGenericAcpSession,
  cancelGenericAcpTurn,
  forgetGenericAcpSession,
  respondGenericAcpApproval,
  sendGenericAcpTurn,
  stopGenericAcpSession,
} from "../generic-acp/genericAcpAdapter";
const socialAcpSessions = new Map<string, { path: string; requiredResume?: Resume }>();
async function socialAcpProgram(input: { sessionId: string; cwd: string; model: string }) {
  let route = socialAcpSessions.get(input.sessionId);
  const existing = liveByThread.get(input.sessionId);
  const needsTools =
    !route && (!existing || existing.client.generation === "v2")
      ? (
          await Promise.all([
            socialBridge(input.sessionId),
            runtimeLogsBridge(input.sessionId),
            conversationToolsBridge(input.sessionId),
          ])
        ).some(Boolean)
      : false;
  if (needsTools) {
    const binary = await resolveOpenCodeBinaryImpl();
    if ((await assertOpenCodeVersion(binary.path, input.cwd)) === "v2") {
      route = { path: binary.path };
      if (existing?.cwd === input.cwd)
        route.requiredResume = { sessionId: existing.openCodeSessionId, cwd: input.cwd };
      socialAcpSessions.set(input.sessionId, route);
    }
  }
  return route
    ? {
        id: "bycoda-opencode-social",
        path: route.path,
        args: ["acp"],
        model: nativeModelId(input.model),
      }
    : undefined;
}
import { OpenCodeV2InboxTracker, type OpenCodeV2InboxOutcome } from "./opencodeV2Events";
import { composeToolTitle, extractShellCommand, extractSkillName } from "../../core/preview";
import {
  hubPermissionScope,
  hubToolIdentity,
  type HubPermissionScope,
} from "../../core/conversationToolsBridge";
import { streamTextDelta } from "../../core/streamText";
import type {
  ApprovalDecision,
  CompactContextInput,
  HarnessEvent,
  HarnessSessionInput,
  RewindLastTurnInput,
  RewindLastTurnResult,
  SendTurnInput,
  SteerTurnInput,
} from "../../core/types";
import {
  questionPromptTitle,
  questionsFromUnknown,
  selectedAnswerLabels,
  type UserQuestion,
  type UserQuestionReply,
} from "../../../../features/sessions/model/userQuestion";

type PendingApproval = {
  occurrenceId: string;
  id: string;
  sessionId: string;
  sessionDeleted?: boolean;
  resolve: (decision: ApprovalDecision) => void;
};

type PendingQuestion = QuestionDelivery & {
  id: string;
  sessionId: string;
  sessionDeleted?: boolean;
  questions: UserQuestion[];
  resolve: (reply: UserQuestionReply) => void;
};

import {
  createChildProcessHandle,
  associateChildHostRun,
  invokeProviderCommand,
  type ChildProcessHandle,
} from "../../core/child";
import type { HostRunHandle } from "../../core/hostRun";

/** OpenCode's own permissions that contain `_`: never an MCP tool, whatever servers are wired. */
const OPENCODE_UNDERSCORE_PERMISSIONS = new Set(["external_directory", "doom_loop"]);

/**
 * OpenCode names an MCP tool `<server>_<tool>` and reports no server, so the Host matches the
 * name against the server keys it recorded for this launch (`naming: "opencode"`); only its
 * `host` answer lets the Host's own approval stand in for OpenCode's. A failed lookup keeps the
 * OpenCode prompt.
 */
function openCodePermissionScope(
  sessionId: string,
  permission: string,
  input: unknown,
): HubPermissionScope | Promise<HubPermissionScope> {
  if (
    hubToolIdentity(permission) ||
    !permission.includes("_") ||
    permission.length > 512 ||
    OPENCODE_UNDERSCORE_PERMISSIONS.has(permission)
  )
    return hubPermissionScope(sessionId, permission, input);
  return Promise.resolve()
    .then(() =>
      invokeProviderCommand<unknown>("harness_hub_tool_scope", {
        sessionId,
        toolName: permission,
        naming: "opencode",
      }),
    )
    .then(
      (scope) => (scope === "host" ? ("host" as const) : undefined),
      () => undefined,
    );
}

const operationTailsBySession = new Map<string, Promise<unknown>>();

const retirements = createProviderRetirementLedger("opencode.main", killChild);
// v2 has no Child handle. Retain its exact client cleanup separately; this is
// HTTP/SSE operation completion, never a Native process-retirement receipt.
const wireRetirements = new Map<
  Live | OpenCodeStartup,
  { sessionId: string; work: Promise<void> }
>();
function retainWireRetirement(
  sessionId: string,
  live: Live | OpenCodeStartup,
  cleanup: () => Promise<void>,
): Promise<void> {
  const existing = wireRetirements.get(live);
  if (existing) return existing.work;
  // Best-effort: warn on failure and always drop the record.
  const record = {
    sessionId,
    work: Promise.resolve()
      .then(cleanup)
      .catch((error: unknown) => console.warn("[opencode] wire cleanup failed", error))
      .finally(() => {
        if (wireRetirements.get(live) === record) wireRetirements.delete(live);
      }),
  };
  wireRetirements.set(live, record);
  return record.work;
}

type Live = {
  archiveDelegateHistory: boolean;
  operation?: object;
  /** v2 uses an external service and owns no child process. */
  handle?: ChildProcessHandle;
  client: OpenCodeClient;
  hostScoped: boolean;
  /** Immutable original wire cleanup source, never the latest warm run. */
  birthControlClient?: OpenCodeClient;
  openCodeSessionId: string;
  autoCompact?: string;
  cwd: string;
  chatOnly: boolean;
  runtimeMode: RuntimeMode;
  planning: boolean;
  onEvent: (event: HarnessEvent) => void;
  approvals: Map<number, PendingApproval>;
  questions: Map<number, PendingQuestion>;
  visibleQuestionId: number | null;
  nextApprovalUiId: number;
  sessionParentById: Map<string, string | undefined>;
  /** Child session id -> the agent tool row that spawned it. */
  subagentSessions: Map<string, string>;
  subagentModels: Map<string, string>;
  /** Child parts that arrived before their row was known. */
  pendingSubagent: Map<string, OpenCodePart[]>;
  partById: Map<string, OpenCodePart>;
  emittedTextByPartId: Map<string, string>;
  messageRoleById: Map<string, "user" | "assistant" | "hidden">;
  completedMessages: Set<string>;
  messageSessionById: Map<string, string>;
  idleSessions: Set<string>;
  turnMetricsByMessageId: Map<string, TurnMetrics>;
  cancelled: boolean;
  muteUpdates: boolean;
  turns: Promise<void>;
  turnDone: (() => void) | null;
  turnFailed: ((error: Error) => void) | null;
  turnEndPending: boolean;
  activeTurn: boolean;
  inbox: OpenCodeV2InboxTracker;
  /**
   * The v2 prompt or compaction whose completion the current latch waits
   * for. `id` is unset until the server admits it; `uncorrelated` marks an
   * admission that returned no id, so the next completion has to count.
   */
  awaitedInbox: {
    kind: "turn" | "compaction";
    id?: string;
    uncorrelated?: boolean;
    early?: OpenCodeV2InboxOutcome;
  } | null;
};

type Resume = {
  sessionId: string;
  cwd: string;
};

const SERVER_TIMEOUT_MS = 30_000;
// Matches the v1 summarize request timeout.
const COMPACTION_TIMEOUT_MS = 30 * 60_000;
type OpenCodeStartup = {
  operation?: object;
  handle?: ChildProcessHandle;
  live?: Live;
  cancelled: boolean;
  http?: Pick<Live, "client" | "hostScoped" | "openCodeSessionId" | "birthControlClient">;
};
const liveByThread = new Map<string, Live>();
const startingByThread = new Map<string, OpenCodeStartup>();
const resumeByThread = new Map<string, Resume>();
const cancelledThreads = new Set<string>();

let resolveOpenCodeBinaryImpl: () => Promise<{ path: string }> = resolveOpenCodeBinary;

/** Test seam. */
export function setOpenCodeBinaryResolver(fn: () => Promise<{ path: string }>): void {
  resolveOpenCodeBinaryImpl = fn;
}

export async function sendOpenCodeTurn(input: SendTurnInput): Promise<void> {
  assertProviderOperation(input.operationContext);

  input = { ...input };
  const hostRun = input.operationContext?.hostRun;
  const hostControlRun = input.operationContext?.hostControlRun;

  try {
    if (leanContext(input.modelSettings) && typeof input.chatOnlyHistory !== "string")
      throw new Error("OpenCode chat-only history is unavailable for this session.");
    if (leanContext(input.modelSettings) && socialAcpSessions.has(input.sessionId))
      throw new Error("OpenCode chat-only generation cannot adopt an existing ACP session.");
    const original = liveByThread.get(input.sessionId) ?? startingByThread.get(input.sessionId);
    if (original) {
      captureHttpOperation(original, input.operationContext);
      if (original.handle) observeProviderProcess(input, original.handle);
    }
    return await queueProviderOperation(
      operationTailsBySession,
      input.sessionId,
      input.operationContext,
      async () => {
        // The shared v2 service has no per-session child environment. Its documented
        // private ACP process preserves the session-scoped tool grants instead.
        const program = leanContext(input.modelSettings)
          ? undefined
          : await socialAcpProgram(input);
        if (program) {
          if (
            input.launchInstructionsPending !== false &&
            input.launchInstructions &&
            !isLeadingSlashCommand(input.text)
          )
            input = {
              ...input,
              text: wrapPromptWithInstructions(input.launchInstructions, input.text),
            };
          const previous = liveByThread.get(input.sessionId);
          if (previous) await stopOpenCodeSession(input.sessionId, previous);
          const required = socialAcpSessions.get(input.sessionId)?.requiredResume;
          if (required?.cwd === input.cwd) {
            bindGenericAcpSession(input.sessionId, required.sessionId, input.cwd);
            return sendGenericAcpTurn(
              {
                ...input,
                requiredProviderSessionId: required.sessionId,
              },
              program,
            );
          }
          return sendGenericAcpTurn(input, program);
        }
        let live: Live;
        try {
          live = await withSlowStartupNotice(input.onEvent, "OpenCode", () =>
            ensureLive(input, hostRun, hostControlRun),
          );
        } catch (error) {
          cancelledThreads.delete(input.sessionId);
          throw error;
        }
        if (cancelledThreads.delete(input.sessionId)) return;

        const httpOperation = captureHttpOperation(live, input.operationContext);
        const client = operationClient(live, hostRun);
        live.turns = continueAfterFailure(live.turns, async () => {
          httpOperation.begin();
          if (live.handle) beginProviderOperation(input.operationContext, live.handle);
          live.onEvent = input.onEvent;
          live.planning = input.intent === "plan";
          if (!live.chatOnly) await applySessionPolicy(live, input, client);
          live.cancelled = false;
          live.muteUpdates = false;
          try {
            if (live.chatOnly) await runChatOnlyTurn(live, input, client);
            else await runTurn(live, input, client);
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

export async function compactOpenCodeContext(input: CompactContextInput): Promise<void> {
  assertProviderOperation(input.operationContext);

  input = { ...input };
  const hostRun = input.operationContext?.hostRun;
  const hostControlRun = input.operationContext?.hostControlRun;

  try {
    if (leanContext(input.modelSettings))
      throw new Error("OpenCode chat-only generation does not support provider compaction.");
    const original = liveByThread.get(input.sessionId) ?? startingByThread.get(input.sessionId);
    if (original) {
      captureHttpOperation(original, input.operationContext);
      if (original.handle) observeProviderProcess(input, original.handle);
    }
    return await queueProviderOperation(
      operationTailsBySession,
      input.sessionId,
      input.operationContext,
      async () => {
        const program = await socialAcpProgram(input);
        if (program) return sendGenericAcpTurn({ ...input, text: "/compact" }, program);
        let live: Live;
        try {
          live = await ensureLive(input, hostRun, hostControlRun);
        } catch (error) {
          cancelledThreads.delete(input.sessionId);
          throw error;
        }
        if (cancelledThreads.delete(input.sessionId)) return;

        const model = parseOpenCodeModelSlug(nativeModelId(input.model));
        if (!model) {
          throw new Error(
            "OpenCode models use provider/model ids. Wait for the catalog to load, then pick a model.",
          );
        }
        const httpOperation = captureHttpOperation(live, input.operationContext);
        const client = operationClient(live, hostRun);
        live.turns = continueAfterFailure(live.turns, async () => {
          httpOperation.begin();
          if (live.handle) beginProviderOperation(input.operationContext, live.handle);
          live.onEvent = input.onEvent;
          await applySessionPolicy(live, input, client);
          live.cancelled = false;
          live.muteUpdates = false;
          try {
            await runCompaction(live, model, client);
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

export async function rewindOpenCodeLastTurn(
  input: RewindLastTurnInput,
): Promise<RewindLastTurnResult> {
  assertProviderOperation(input.operationContext);

  input = { ...input };
  const hostRun = input.operationContext?.hostRun;
  const hostControlRun = input.operationContext?.hostControlRun;

  try {
    if (leanContext(input.modelSettings))
      throw new Error("OpenCode chat-only generation does not support provider rewind.");
    const original = liveByThread.get(input.sessionId) ?? startingByThread.get(input.sessionId);
    if (original) {
      captureHttpOperation(original, input.operationContext);
      if (original.handle) observeProviderProcess(input, original.handle);
    }
    return await queueProviderOperation(
      operationTailsBySession,
      input.sessionId,
      input.operationContext,
      async () => {
        if (socialAcpSessions.has(input.sessionId))
          throw new Error(
            "OpenCode ACP does not expose message rewind. Hand off or start a new session.",
          );
        let live: Live;
        try {
          live = await ensureLive(input, hostRun, hostControlRun);
        } catch (error) {
          cancelledThreads.delete(input.sessionId);
          throw error;
        }
        if (cancelledThreads.delete(input.sessionId)) return { submitted: false };

        const httpOperation = captureHttpOperation(live, input.operationContext);
        const client = operationClient(live, hostRun);
        await live.turns;
        if (live.activeTurn) {
          throw new Error("Stop the current turn before editing the last message");
        }

        httpOperation.begin();
        if (live.handle) beginProviderOperation(input.operationContext, live.handle);
        live.onEvent = input.onEvent;
        await applySessionPolicy(live, input, client);
        const messageID = await latestOpenCodeUserMessageId(live, client);
        await client.revertSession(live.openCodeSessionId, messageID);
        return { submitted: false };
      },
    );
  } finally {
    finishProviderOperation(input.operationContext);
  }
}

async function latestOpenCodeUserMessageId(live: Live, client = live.client): Promise<string> {
  const messages = await client.getMessages(live.openCodeSessionId);
  const candidates = messages.flatMap((message) => {
    const info = asRecord(message.info);
    if (stringField(info, "role") !== "user") return [];
    const id = stringField(info, "id");
    if (!id) return [];
    const created = asRecord(info?.time)?.created;
    return [
      {
        id,
        created: typeof created === "number" && Number.isFinite(created) ? created : undefined,
      },
    ];
  });
  const timestamped = candidates.filter(
    (candidate): candidate is { id: string; created: number } => candidate.created !== undefined,
  );
  const latest =
    candidates.length > 0 && timestamped.length === candidates.length
      ? timestamped.reduce((current, candidate) =>
          candidate.created >= current.created ? candidate : current,
        )
      : candidates[candidates.length - 1];
  if (!latest) {
    throw new Error("OpenCode did not expose the last user message");
  }
  return latest.id;
}

export async function steerOpenCodeTurn(input: SteerTurnInput): Promise<void> {
  assertProviderOperation(input.operationContext);

  if (leanContext(input.modelSettings))
    throw new TurnNotReadyError(
      "OpenCode chat-only generation cannot be steered; wait or stop the turn.",
    );

  input = { ...input };
  const hostRun = input.operationContext?.hostRun;

  if (socialAcpSessions.has(input.sessionId))
    throw new TurnNotReadyError(
      "OpenCode ACP accepts one prompt at a time; wait or stop the current turn.",
    );
  const live = liveByThread.get(input.sessionId);
  if (!live?.activeTurn) throw new TurnNotReadyError("No active turn to steer");
  if (!ownsHttpOperation(input.operationContext, live))
    throw new Error("Provider operation replaced before steer");

  const parsed = parseOpenCodeModelSlug(nativeModelId(input.model));
  if (!parsed) {
    throw new Error(
      "OpenCode models use provider/model ids. Wait for the catalog to load, then pick a model.",
    );
  }

  const parts = toOpenCodePromptParts(input.text, input.attachments);
  if (parts.length === 0) return;

  const client = operationClient(live, hostRun);
  await client.promptAsync({
    sessionID: live.openCodeSessionId,
    model: parsed,
    agent: input.modelSettings?.agent,
    variant: input.modelSettings?.variant,
    parts,
    delivery: "steer",
  });
}

export function respondOpenCodeApproval(
  sessionId: string,
  requestId: number,
  decision: ApprovalDecision,
  approvalOccurrenceId?: string,
): void {
  if (socialAcpSessions.has(sessionId)) {
    respondGenericAcpApproval(sessionId, requestId, decision, approvalOccurrenceId);
    return;
  }
  const live = liveByThread.get(sessionId);
  const pending = live?.approvals.get(requestId);
  if (
    !live ||
    live.cancelled ||
    live.muteUpdates ||
    !pending ||
    !isApprovalOccurrenceId(approvalOccurrenceId) ||
    pending.occurrenceId !== approvalOccurrenceId
  )
    return;
  pending.resolve(decision);
}

export function respondOpenCodeQuestion(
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

export async function cancelOpenCodeTurn(
  sessionId: string,
  context?: HarnessOperationContext,
): Promise<void> {
  const hostControlRun = context?.hostControlRun;
  if (cancelQueuedOperation(context)) return;
  if (socialAcpSessions.has(sessionId)) return cancelGenericAcpTurn(sessionId, context);
  if (startingByThread.has(sessionId)) return stopOpenCodeSession(sessionId, context);
  const live = liveByThread.get(sessionId);
  if (context && (!live || !ownsHttpOperation(context, live))) return;
  if (!live) {
    cancelledThreads.add(sessionId);
    return;
  }
  live.cancelled = true;
  live.muteUpdates = true;
  for (const [, pending] of live.approvals) pending.resolve("deny");
  live.approvals.clear();
  for (const [, pending] of live.questions) pending.resolve({ kind: "skipped" });
  live.questions.clear();
  try {
    await cleanupClient(live, hostControlRun, context !== undefined).abortSession(
      live.openCodeSessionId,
    );
  } catch (error) {
    console.warn("[opencode] abortSession failed; stopping server", error);
    if (!live.handle) throw error;
    await retirements.retire(new Set([live.handle]));
    await stopOpenCodeSession(sessionId, live);
    return;
  }
  if (!ownsHttpOperation(context, live)) return;
  finishActiveTurn(live, [{ type: "message.completed" }, { type: "reasoning.completed" }]);
}

export async function stopOpenCodeSession(
  sessionId: string,
  target?: Live | OpenCodeStartup | HarnessOperationContext,
): Promise<void> {
  const context =
    target && !("client" in target) && !("cancelled" in target)
      ? (target as HarnessOperationContext)
      : undefined;
  const expectedOwner = context ? undefined : (target as Live | OpenCodeStartup | undefined);
  const hostControlRun = context?.hostControlRun;
  if (cancelQueuedOperation(context)) return;
  if (!expectedOwner && socialAcpSessions.has(sessionId)) {
    await stopGenericAcpSession(sessionId, context);
    return;
  }
  if (!expectedOwner && !context) cancelledThreads.delete(sessionId);
  const preparing = startingByThread.get(sessionId);
  const startup =
    (!expectedOwner || preparing === expectedOwner) &&
    (!context || (preparing !== undefined && ownsHttpOperation(context, preparing)))
      ? preparing
      : undefined;
  const candidate = liveByThread.get(sessionId);
  const originalLive =
    expectedOwner && ("client" in expectedOwner ? expectedOwner : expectedOwner.live);
  const live =
    ((!expectedOwner || candidate === expectedOwner) &&
    (!context || (candidate !== undefined && ownsHttpOperation(context, candidate)))
      ? candidate
      : undefined) ??
    startup?.live ??
    originalLive;
  if (expectedOwner && !("client" in expectedOwner)) expectedOwner.cancelled = true;
  if (context && !startup && !live) return;
  const ownsEvents = () => !liveByThread.has(sessionId) && !startingByThread.has(sessionId);
  const wireSource =
    live ??
    startup?.http ??
    (expectedOwner && !("client" in expectedOwner) ? expectedOwner.http : undefined);
  const wireOwner = live ?? startup ?? expectedOwner;
  // Capture before Stop changes activeTurn. This is an observed idle Host
  // wire, not proof that an unknown SDK job or descendant has retired.
  const knownIdleHost =
    !!live?.hostScoped &&
    !!live.birthControlClient &&
    !live.activeTurn &&
    live.idleSessions.has(live.openCodeSessionId) &&
    !hasActiveDescendant(live, live.openCodeSessionId);
  const wire =
    wireSource && wireOwner
      ? retainWireRetirement(sessionId, wireOwner, () =>
          settleProviderRetirements([
            ...(!knownIdleHost
              ? [
                  (async () =>
                    cleanupClient(wireSource, hostControlRun, context !== undefined).abortSession(
                      wireSource.openCodeSessionId,
                    ))(),
                ]
              : []),
            ...(ownsEvents() ? [wireSource.client.closeEvents(sessionId)] : []),
          ]),
        )
      : undefined;
  const originalWire = expectedOwner
    ? wire
      ? [wire]
      : []
    : [...wireRetirements.values()]
        .filter((entry) => entry.sessionId === sessionId)
        .map((entry) => entry.work);
  if (candidate === live) liveByThread.delete(sessionId);
  if (startup) {
    startup.cancelled = true;
    startingByThread.delete(sessionId);
  }
  const handles = new Set([live?.handle, startup?.handle, expectedOwner?.handle]);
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
  } else if (!originalWire.length) {
    // A stream or server that ended on its own already dropped `live`, but
    // its SSE handlers still hold it until the stream is closed.
    if (ownsEvents()) originalWire.push(closeHarnessSse(sessionId));
  }
  await settleProviderRetirements([
    ...originalWire.map((work) =>
      work.catch((error: unknown) => {
        console.warn("[opencode] wire cleanup failed", error);
      }),
    ),
    context || expectedOwner
      ? retirements.retire(handles)
      : retirements.retireOwner(sessionId, handles),
  ]);
}

export async function forgetOpenCodeSession(
  sessionId: string,
  context?: HarnessOperationContext,
): Promise<void> {
  // Delete/switch must end the process: clear resume state first and stop by
  // session when the context no longer owns it.
  resumeByThread.delete(sessionId);
  const queuedOnly = cancelQueuedOperation(context);
  const original = liveByThread.get(sessionId) ?? startingByThread.get(sessionId);
  const owned = !queuedOnly && (!original || ownsHttpOperation(context, original));
  await forgetGenericAcpSession(sessionId, owned ? context : undefined);
  if (socialAcpSessions.has(sessionId)) {
    socialAcpSessions.delete(sessionId);
    return;
  }
  await stopOpenCodeSession(sessionId, owned ? context : undefined);
}

export function bindOpenCodeSession(
  threadId: string,
  providerSessionId: string,
  cwd: string,
): void {
  const sessionId = providerSessionId.trim();
  if (!threadId || !sessionId || !cwd.trim()) return;
  resumeByThread.set(threadId, { sessionId, cwd });
  bindGenericAcpSession(threadId, sessionId, cwd);
}

function operationClient(live: Live, hostRun: HostRunHandle | undefined): OpenCodeClient {
  if (live.hostScoped !== (hostRun !== undefined))
    throw new Error(
      "The original OpenCode Host run scope is required; an unqualified client cannot be adopted",
    );
  return hostRun ? live.client.withHostRun(hostRun, live.openCodeSessionId) : live.client;
}

function cleanupClient(
  source: Pick<Live, "client" | "hostScoped" | "openCodeSessionId" | "birthControlClient">,
  hostControlRun: HostRunHandle | undefined,
  explicitContext: boolean,
): OpenCodeClient {
  if (!source.hostScoped) {
    if (hostControlRun)
      throw new Error("An unqualified OpenCode wire cannot be adopted for Host cleanup");
    return source.client;
  }
  if (explicitContext) {
    if (!hostControlRun)
      throw new Error("An original OpenCode Host cleanup control view is required");
    return source.client.withHostRun(hostControlRun, source.openCodeSessionId);
  }
  if (!source.birthControlClient) throw new Error("Original OpenCode wire cleanup is unavailable");
  return source.birthControlClient;
}

async function applySessionPolicy(
  live: Live,
  input: HarnessSessionInput,
  client = live.client,
): Promise<void> {
  const assertOriginal = () => {
    assertProviderOperation(input.operationContext);
    if (!ownsHttpOperation(input.operationContext, live))
      throw new Error("Provider operation replaced before policy update");
  };
  assertOriginal();
  if (live.runtimeMode !== input.runtimeMode || input.skillPolicy) {
    await client.updateSession(live.openCodeSessionId, {
      permission: openCodeTurnRules(input),
    });
    assertOriginal();
  }
  live.runtimeMode = input.runtimeMode;
}

async function ensureLive(
  input: HarnessSessionInput,
  hostRun?: HostRunHandle,
  hostControlRun?: HostRunHandle,
): Promise<Live> {
  assertProviderOperation(input.operationContext);
  if (hostRun && !hostControlRun)
    throw new Error("An original OpenCode Host cleanup control view is required");

  const existing = liveByThread.get(input.sessionId);
  if (
    existing &&
    existing.cwd === input.cwd &&
    !bykitLaunchChanged(existing.handle) &&
    existing.archiveDelegateHistory === (input.archiveDelegateHistory === true) &&
    existing.chatOnly === leanContext(input.modelSettings) &&
    existing.autoCompact === input.modelSettings?.autoCompact
  ) {
    if (existing.handle) observeProviderProcess(input, existing.handle);
    return existing;
  }
  const originalCohort = retirements.cohort(input.sessionId);
  const startup: OpenCodeStartup = {
    cancelled: false,
    operation: input.operationContext?.operation,
  };
  captureHttpOperation(startup, input.operationContext, "starting");
  if (wireRetirements.size + liveByThread.size + startingByThread.size >= 512)
    throw new Error("OpenCode original cleanup capacity exhausted");
  startingByThread.set(input.sessionId, startup);
  const checkStartup = () => {
    if (startup.cancelled || startingByThread.get(input.sessionId) !== startup)
      throw new Error("OpenCode startup cancelled");
  };
  try {
    const { path } = await resolveOpenCodeBinaryImpl();
    checkStartup();
    const generation = await assertOpenCodeVersion(path, input.cwd);
    if (leanContext(input.modelSettings) && generation !== "v2")
      throw new Error("OpenCode chat-only generation requires OpenCode 2.");
    const autoCompact = input.modelSettings?.autoCompact;
    if (generation === "v2" && (autoCompact === "on" || autoCompact === "off")) {
      throw new Error(
        "This OpenCode service does not support session auto-compaction settings. Use Default.",
      );
    }
    checkStartup();

    if (generation === "v1") {
      startup.handle = retirements.admitPending(
        createChildProcessHandle(input.sessionId, input.nativeControlTurn),
      );
      if (hostRun) associateChildHostRun(startup.handle, hostRun);
      observeProviderProcess(input, startup.handle, "starting");
    }
    const pendingWire = [...wireRetirements.values()]
      .filter((entry) => entry.sessionId === input.sessionId)
      .map((entry) => entry.work);
    if (pendingWire.length) {
      await settleProviderRetirements(pendingWire);
      checkStartup();
    }
    if (existing) {
      if (existing.cwd !== input.cwd) resumeByThread.delete(input.sessionId);
      await settleProviderRetirements([
        stopOpenCodeSession(input.sessionId, existing),
        originalCohort.retire(),
      ]);
      checkStartup();
    } else {
      await originalCohort.retire();
      checkStartup();
    }

    const resume = resumeByThread.get(input.sessionId);
    const canResume =
      resume != null && resume.cwd === input.cwd && !leanContext(input.modelSettings);
    if (resume && resume.cwd !== input.cwd) {
      resumeByThread.delete(input.sessionId);
    }

    const liveRef: { current: Live | null } = { current: null };
    const capability = input.nativeControlTurn
      ? nativeSessionCapability(input.nativeControlTurn)
      : undefined;
    const service =
      generation === "v2" ? await resolveOpenCodeV2Service(path, input.cwd, capability) : undefined;
    let serverUrl = service?.url ?? "";
    let serverExited: number | null | undefined;

    if (generation === "v1") {
      checkStartup();
      const handle = startup.handle!;
      watchChild(
        handle,
        (line) => {
          const parsed = parseServerUrlFromOutput(line);
          if (parsed) serverUrl = parsed;
        },
        (code) => {
          serverExited = code;
          if (liveByThread.get(input.sessionId)?.handle === handle)
            liveByThread.delete(input.sessionId);
          const live = liveRef.current;
          if (!live?.muteUpdates) {
            (live?.onEvent ?? input.onEvent)({ type: "session.ended", code });
          }
          if (live) live.muteUpdates = true;
          live?.turnFailed?.(new Error("OpenCode server exited"));
          if (live) {
            for (const pending of live.approvals.values()) pending.resolve("deny");
            live.approvals.clear();
            for (const pending of live.questions.values()) pending.resolve({ kind: "skipped" });
            live.questions.clear();
            live.turnDone = null;
            live.turnFailed = null;
          }
        },
        (line) => {
          const parsed = parseServerUrlFromOutput(line);
          if (parsed) serverUrl = parsed;
        },
      );

      // Port 0: opencode binds the ephemeral port itself and prints it, which
      // observeUrl reads. A probed port could be taken before serve binds it.
      await spawnChild(
        handle,
        path,
        ["serve", `--hostname=127.0.0.1`, `--port=0`],
        input.cwd,
        undefined,
        "opencode",
        undefined,
        undefined,
        undefined,
        undefined,
        autoCompact === "on" || autoCompact === "off" ? autoCompact : undefined,
      );
    }

    checkStartup();
    const url =
      generation === "v2"
        ? serverUrl
        : await waitForServerUrl(
            () => serverUrl,
            () => serverExited,
            SERVER_TIMEOUT_MS,
          );
    checkStartup();
    const client = new OpenCodeClient(
      url,
      input.cwd,
      generation,
      service?.password,
      input.sessionId,
      undefined,
      capability,
      service?.nativeOwnedService,
    );
    const bootstrapClient = hostRun ? client.withHostRun(hostRun) : client;
    const openCodeSession = await resolveSession(
      bootstrapClient,
      {
        resume: canResume ? resume : undefined,
        archiveDelegateHistory: input.archiveDelegateHistory,
        permission: leanContext(input.modelSettings)
          ? [{ permission: "*", pattern: "*", action: "deny" }]
          : openCodeTurnRules(input),
        cwd: input.cwd,
      },
      hostControlRun
        ? (forkId) => client.withHostRun(hostControlRun, forkId).deleteSession(forkId)
        : undefined,
    );
    const birthControlClient = hostControlRun
      ? client.withHostRun(hostControlRun, openCodeSession.id)
      : undefined;
    startup.http = Object.freeze({
      client,
      hostScoped: hostRun !== undefined,
      openCodeSessionId: openCodeSession.id,
      birthControlClient,
    });
    checkStartup();
    if (input.archiveDelegateHistory || canResume) {
      const sessionClient = hostRun ? client.withHostRun(hostRun, openCodeSession.id) : client;
      if (input.archiveDelegateHistory) {
        // Retain the exact session after a failed acknowledgement so retry does not create another.
        resumeByThread.set(input.sessionId, { sessionId: openCodeSession.id, cwd: input.cwd });
        await sessionClient.archiveDelegatedSession(openCodeSession);
        checkStartup();
      }
      if (canResume) {
        await repairUnsupportedFileTurn(sessionClient, openCodeSession.id).catch((error: unknown) =>
          console.debug("[bycoda] opencode attachment recovery", error),
        );
      }
    }

    checkStartup();
    const live: Live = {
      archiveDelegateHistory: input.archiveDelegateHistory === true,
      operation: input.operationContext?.operation,
      handle: startup.handle,
      client,
      hostScoped: hostRun !== undefined,
      birthControlClient,
      openCodeSessionId: openCodeSession.id,
      autoCompact,
      cwd: input.cwd,
      chatOnly: leanContext(input.modelSettings),
      runtimeMode: input.runtimeMode,
      planning: input.intent === "plan",
      onEvent: input.onEvent,
      approvals: new Map(),
      questions: new Map(),
      visibleQuestionId: null,
      nextApprovalUiId: 1,
      sessionParentById: new Map(),
      subagentSessions: new Map(),
      subagentModels: new Map(),
      pendingSubagent: new Map(),
      partById: new Map(),
      emittedTextByPartId: new Map(),
      messageRoleById: new Map(),
      completedMessages: new Set(),
      messageSessionById: new Map(),
      idleSessions: new Set(),
      turnMetricsByMessageId: new Map(),
      cancelled: false,
      muteUpdates: false,
      turns: Promise.resolve(),
      turnDone: null,
      turnFailed: null,
      turnEndPending: false,
      activeTurn: false,
      inbox: new OpenCodeV2InboxTracker(),
      awaitedInbox: null,
    };
    liveRef.current = live;
    startup.live = live;
    liveByThread.set(input.sessionId, live);
    resumeByThread.set(input.sessionId, {
      sessionId: openCodeSession.id,
      cwd: input.cwd,
    });

    await client.subscribeEvents(
      input.sessionId,
      (event) => {
        if (live.muteUpdates) return;
        const turn = live.turnDone;
        void runNativeOutputWork(async (work) => {
          try {
            await handleEvent(live, event);
          } catch (error: unknown) {
            if (live.muteUpdates || live.turnDone !== turn) return;
            // Failed ancestry lookups or replies must end the turn visibly;
            // otherwise a child can remain blocked on an unanswered request.
            nativeOutputSink(work, () =>
              live.onEvent({
                type: "session.error",
                message: `Could not route OpenCode event: ${errorText(error)}`,
              }),
            )();
            nativeOutputSink(work, finishActiveTurn)(live);
          }
        });
      },
      (error) => {
        if (live.muteUpdates || live.cancelled) return;
        const message = error?.trim() || "OpenCode event stream ended unexpectedly.";
        // prompt_async has no response body to await; the SSE stream is its
        // only completion channel. Reusing a Live after this point accepts the
        // next prompt but can never observe it, which looks like a dead thread.
        if (liveByThread.get(input.sessionId) === live) liveByThread.delete(input.sessionId);
        const failed = live.turnFailed;
        live.turnDone = null;
        live.turnFailed = null;
        live.muteUpdates = true;
        for (const pending of live.approvals.values()) pending.resolve("deny");
        live.approvals.clear();
        for (const pending of live.questions.values()) pending.resolve({ kind: "skipped" });
        live.questions.clear();
        const report = (failure: Error) => {
          if (failed) failed(failure);
          else live.onEvent({ type: "session.error", message: failure.message });
        };
        void stopOpenCodeSession(input.sessionId, live).then(
          () => report(new Error(message)),
          (retirement) =>
            report(
              new ProviderRetirementError(
                "opencode.wire",
                [new Error(message), retirement],
                "OpenCode stream ended and original cleanup failed",
              ),
            ),
        );
      },
    );

    checkStartup();
    live.onEvent({
      type: "session.providerBound",
      providerSessionId: openCodeSession.id,
    });
    live.onEvent({ type: "session.started" });
    return live;
  } catch (error) {
    return preserveProviderFailure(error, stopOpenCodeSession(input.sessionId, startup));
  } finally {
    if (startingByThread.get(input.sessionId) === startup) startingByThread.delete(input.sessionId);
  }
}

async function resolveSession(
  client: OpenCodeClient,
  input: {
    resume?: Resume;
    archiveDelegateHistory?: boolean;
    permission: OpenCodePermissionRule[];
    cwd: string;
  },
  cleanupFork?: (actualForkId: string) => Promise<void>,
) {
  const { permission } = input;
  if (input.resume) {
    try {
      const adopted = await client.getSession(input.resume.sessionId);
      if (input.archiveDelegateHistory && adopted?.id !== input.resume.sessionId) {
        throw new Error("OpenCode returned a different session for the delegated history.");
      }
      if (!adopted.directory || sameDirectory(adopted.directory, input.cwd)) {
        await client.updateSession(adopted.id, { permission });
        return adopted;
      }
      const forked = await client.forkSession(adopted.id, input.cwd, cleanupFork);
      await client.updateSession(forked.id, { permission });
      return forked;
    } catch (error) {
      if (
        input.archiveDelegateHistory ||
        (!isOpenCodeNotFound(error) && !isHttpNotFound(error) && !isEmptySessionFork(error))
      )
        throw error;
    }
  }
  return client.createSession({ permission });
}

/** v2 refuses to fork a session without history; nothing is lost by starting fresh. */
function isEmptySessionFork(error: unknown): boolean {
  return (
    error instanceof OpenCodeHttpError &&
    error.status === 400 &&
    stringField(asRecord(error.body), "kind") === "empty_session"
  );
}

async function runTurn(live: Live, input: SendTurnInput, client = live.client): Promise<void> {
  const parsed = parseOpenCodeModelSlug(nativeModelId(input.model));
  if (!parsed) {
    throw new Error(
      "OpenCode models use provider/model ids. Wait for the catalog to load, then pick a model.",
    );
  }
  const v2 = client.generation === "v2";
  const text =
    v2 &&
    input.launchInstructionsPending !== false &&
    input.launchInstructions &&
    !isLeadingSlashCommand(input.text)
      ? wrapPromptWithInstructions(input.launchInstructions, input.text)
      : input.text;
  const parts = toOpenCodePromptParts(text, input.attachments);
  if (parts.length === 0) return;

  const turnPromise = new Promise<void>((resolve, reject) => {
    live.turnDone = resolve;
    live.turnFailed = reject;
  });
  live.activeTurn = true;
  live.turnMetricsByMessageId.clear();
  live.awaitedInbox = v2 ? { kind: "turn" } : null;
  settlePendingTurn(live);

  try {
    const inboxID = await client.promptAsync({
      sessionID: live.openCodeSessionId,
      model: parsed,
      agent: openCodeAgentForTurn(input),
      variant: input.modelSettings?.variant,
      ...(v2 ? {} : { system: input.launchInstructions }),
      parts,
    });
    input.onAccepted?.();
    if (v2) {
      admitAwaitedInbox(live, inboxID);
    }
    settlePendingTurn(live);
    await turnPromise;
  } catch (error) {
    if (live.cancelled) return;
    live.onEvent({
      type: "session.error",
      message: errorText(error),
    });
    throw error;
  } finally {
    live.awaitedInbox = null;
    live.turnDone = null;
    live.turnFailed = null;
  }
}

async function runChatOnlyTurn(
  live: Live,
  input: SendTurnInput,
  client: OpenCodeClient,
): Promise<void> {
  const model = parseOpenCodeModelSlug(nativeModelId(input.model));
  if (!model) throw new Error("OpenCode models use provider/model ids.");
  if (input.attachments?.length)
    throw new Error("OpenCode chat-only generation does not support attachments.");
  const history = input.chatOnlyHistory;
  if (typeof history !== "string")
    throw new Error("OpenCode chat-only history is unavailable for this session.");
  const prompt = history ? `${history}\n\nCurrent user message:\n${input.text}` : input.text;
  if (new TextEncoder().encode(prompt).length > 1024 * 1024)
    throw new Error("OpenCode chat-only conversation exceeds the generation limit.");
  live.activeTurn = true;
  try {
    const result = await client.prompt({
      sessionID: live.openCodeSessionId,
      model,
      variant: input.modelSettings?.variant,
      parts: [{ type: "text", text: prompt }],
      timeoutMs: COMPACTION_TIMEOUT_MS,
    });
    if (live.cancelled || live.muteUpdates) return;
    const text = (result.parts ?? [])
      .map((part) => {
        const record = asRecord(part);
        return record?.type === "text" ? (stringField(record, "text") ?? "") : "";
      })
      .join("");
    if (!text) throw new Error("OpenCode returned empty output.");
    input.onAccepted?.();
    live.onEvent({ type: "message.delta", text });
    live.onEvent({ type: "message.completed" });
  } finally {
    live.activeTurn = false;
  }
}

async function runCompaction(
  live: Live,
  model: { providerID: string; modelID: string },
  client = live.client,
): Promise<void> {
  if (client.generation !== "v2") {
    // Unlike prompt_async, summarize responds only after the compaction pass.
    // Keep this outside the normal turn latch: its eventual session.status=idle
    // must not become a pending completion for the next user turn.
    await client.summarizeSession(live.openCodeSessionId, model);
    return;
  }
  // v2 only queues the compaction. Hold the turn chain until it actually
  // ends so the next prompt is not sent into a context being rewritten.
  const finished = new Promise<void>((resolve, reject) => {
    live.turnDone = resolve;
    live.turnFailed = reject;
  });
  // Rejections can land before the admission request returns.
  finished.catch(() => undefined);
  live.awaitedInbox = { kind: "compaction" };
  const timer = setTimeout(
    () => live.turnFailed?.(new Error("OpenCode compaction timed out")),
    COMPACTION_TIMEOUT_MS,
  );
  try {
    const inboxID = await client.summarizeSession(live.openCodeSessionId, model);
    admitAwaitedInbox(live, inboxID);
    await finished;
  } finally {
    clearTimeout(timer);
    live.awaitedInbox = null;
    live.turnDone = null;
    live.turnFailed = null;
  }
}

function admitAwaitedInbox(live: Live, inboxID: string | undefined): void {
  const awaited = live.awaitedInbox;
  if (!awaited) return;
  awaited.id = inboxID;
  awaited.uncorrelated = !inboxID;
  // Fast runs can finish before the admission response. Prefer the tracked
  // result; an early uncorrelated event might belong to a previously stopped
  // run, so only use it when inbox correlation is unavailable.
  finishAwaitedInbox(live, !inboxID || !live.inbox.reportsDelivery ? awaited.early : undefined);
}

/**
 * Routes v2 completion events through the awaited inbox item. Returns true
 * when the event belongs to that gate, settling the waiter only when the
 * event finished the item it waits for; earlier runs' late events are dropped.
 */
function gateAwaitedInbox(live: Live, type: string, properties: Record<string, unknown>): boolean {
  const awaited = live.awaitedInbox;
  if (!awaited) return false;
  const terminal =
    type === "session.idle" ||
    stringField(properties, "execution") !== undefined ||
    (type === "session.status" && stringField(asRecord(properties.status), "type") === "idle");
  const compactionEnd = type === "session.compaction.ended" || type === "session.compaction.failed";
  if (!terminal && !compactionEnd) return false;
  if (!awaited.id) {
    if (awaited.uncorrelated) {
      finishAwaitedInbox(live, inboxFallbackOutcome(type, properties, awaited));
    } else {
      awaited.early ??= inboxFallbackOutcome(type, properties, awaited);
    }
    return true;
  }
  if (live.inbox.outcome(awaited.id)) {
    finishAwaitedInbox(live);
  } else if (!live.inbox.reportsDelivery) {
    // Servers that never report inbox delivery cannot be correlated; keep the
    // uncorrelated completion so a turn cannot wait forever.
    finishAwaitedInbox(live, inboxFallbackOutcome(type, properties, awaited));
  }
  return true;
}

function inboxFallbackOutcome(
  type: string,
  properties: Record<string, unknown>,
  awaited: NonNullable<Live["awaitedInbox"]>,
): OpenCodeV2InboxOutcome | undefined {
  if (type === "session.compaction.ended") {
    return awaited.kind === "compaction" ? { kind: "succeeded" } : undefined;
  }
  if (type === "session.compaction.failed") {
    return awaited.kind === "compaction" ? { kind: "failed", error: properties.error } : undefined;
  }
  const execution = stringField(properties, "execution");
  if (execution === "failed") return { kind: "failed", error: properties.error };
  return { kind: execution === "interrupted" ? "interrupted" : "succeeded" };
}

function finishAwaitedInbox(live: Live, fallback?: OpenCodeV2InboxOutcome): void {
  const awaited = live.awaitedInbox;
  const outcome = (awaited?.id && live.inbox.outcome(awaited.id)) || fallback;
  if (!awaited || !outcome) return;
  live.awaitedInbox = null;
  if (awaited.kind === "compaction") {
    const done = live.turnDone;
    const failed = live.turnFailed;
    live.turnDone = null;
    live.turnFailed = null;
    if (outcome.kind === "succeeded") done?.();
    else
      failed?.(
        new Error(
          outcome.kind === "failed"
            ? sessionErrorMessage(outcome.error)
            : "OpenCode compaction was interrupted",
        ),
      );
    return;
  }
  if (outcome.kind === "failed") {
    live.onEvent({
      type: "session.error",
      message: sessionErrorMessage(outcome.error),
    });
    finishActiveTurn(live);
    return;
  }
  finishActiveTurn(live, [{ type: "message.completed" }, { type: "reasoning.completed" }]);
}

const STREAM_CACHE_LIMIT = 4096;
function forgetStreamMessage(live: Live, messageID: string): void {
  live.messageRoleById.delete(messageID);
  live.messageSessionById.delete(messageID);
  for (const [id, part] of live.partById) {
    if (part.messageID !== messageID) continue;
    live.partById.delete(id);
    live.emittedTextByPartId.delete(id);
  }
}
function retireSessionMessages(live: Live, sessionId: string): void {
  for (const [id, owner] of live.messageSessionById) {
    if (owner === sessionId) live.completedMessages.add(id);
  }
  if (sessionId === live.openCodeSessionId || live.sessionParentById.has(sessionId))
    live.idleSessions.add(sessionId);
  pruneStreamCaches(live);
}
function hasActiveDescendant(live: Live, ancestor: string): boolean {
  const active = new Set(
    [...live.sessionParentById.keys()].filter((id) => !live.idleSessions.has(id)),
  );
  for (const pending of live.approvals.values()) active.add(pending.sessionId);
  for (const pending of live.questions.values()) active.add(pending.sessionId);
  for (const id of active) {
    let current: string | undefined = id;
    const visited = new Set<string>();
    while (current && !visited.has(current)) {
      if (current === ancestor) return true;
      visited.add(current);
      current = live.sessionParentById.get(current);
    }
  }
  return false;
}
function forgetSessionCache(live: Live, id: string): void {
  live.sessionParentById.delete(id);
  live.idleSessions.delete(id);
  live.subagentSessions.delete(id);
  live.subagentModels.delete(id);
  live.pendingSubagent.delete(id);
  for (const [messageID, owner] of live.messageSessionById) {
    if (owner !== id) continue;
    live.completedMessages.delete(messageID);
    forgetStreamMessage(live, messageID);
  }
}
function pruneStreamCaches(live: Live): void {
  // Never evict an active chain or a pending interaction. Idle history may be
  // retired; resumed child events rehydrate ancestry before they are routed.
  for (const id of live.sessionParentById.keys()) {
    if (live.sessionParentById.size <= STREAM_CACHE_LIMIT) break;
    let parent: string | undefined = id;
    const visited = new Set<string>();
    while (parent && !visited.has(parent) && parent !== live.openCodeSessionId) {
      visited.add(parent);
      parent = live.sessionParentById.get(parent);
    }
    if (
      parent !== live.openCodeSessionId ||
      (id !== live.openCodeSessionId && live.idleSessions.has(id) && !hasActiveDescendant(live, id))
    )
      forgetSessionCache(live, id);
  }
  // Part, role and emitted-text entries are retired together, only after the
  // provider marks their message complete. Active streams have no size eviction.
  while (live.completedMessages.size > STREAM_CACHE_LIMIT) {
    const oldest = live.completedMessages.values().next().value;
    if (oldest === undefined) break;
    live.completedMessages.delete(oldest);
    forgetStreamMessage(live, oldest);
  }
}

async function handleEvent(live: Live, event: Record<string, unknown>): Promise<void> {
  return runNativeOutputWork(async (outputWork) => {
    const emitNative = nativeOutputSink(outputWork, (event: Parameters<Live["onEvent"]>[0]) =>
      live.onEvent(event),
    );
    nativeOutputSink(outputWork, pruneStreamCaches)(live);
    const type = typeof event.type === "string" ? event.type : "";
    const properties = asRecord(event.properties) ?? {};
    // Session lifecycle events establish ancestry, including nested subagents.
    // Record them before applying the parent transcript's session filter.
    if (type === "session.created" || type === "session.updated") {
      const info = asRecord(properties.info);
      const id = stringField(info, "id");
      if (id) {
        const parentId = stringField(info, "parentID");
        live.sessionParentById.set(id, parentId);
        nativeOutputSink(outputWork, pruneStreamCaches)(live);
      }
      return;
    }

    const payloadSessionId = eventSessionId(event);
    if (type === "message.removed") {
      const messageID = stringField(properties, "messageID");
      if (
        messageID &&
        (!payloadSessionId || live.messageSessionById.get(messageID) === payloadSessionId)
      ) {
        live.completedMessages.delete(messageID);
        nativeOutputSink(outputWork, forgetStreamMessage)(live, messageID);
      }
      return;
    }
    if (type === "session.deleted") {
      const id = stringField(asRecord(properties.info), "id") ?? payloadSessionId;
      if (id && id !== live.openCodeSessionId) {
        const doomed = new Set([id]);
        for (let changed = true; changed;) {
          changed = false;
          for (const [child, parent] of live.sessionParentById) {
            if (parent && doomed.has(parent) && !doomed.has(child)) {
              doomed.add(child);
              changed = true;
            }
          }
        }
        for (const pending of live.approvals.values()) {
          if (doomed.has(pending.sessionId)) {
            pending.sessionDeleted = true;
            pending.resolve("deny");
          }
        }
        for (const pending of live.questions.values()) {
          if (doomed.has(pending.sessionId)) {
            pending.sessionDeleted = true;
            pending.resolve({ kind: "skipped" });
          }
        }
        for (const child of doomed) nativeOutputSink(outputWork, forgetSessionCache)(live, child);
      }
      return;
    }
    if (type === "message.part.removed") {
      const id = stringField(properties, "partID");
      const part = id ? live.partById.get(id) : undefined;
      if (
        id &&
        (!payloadSessionId ||
          (part?.messageID && live.messageSessionById.get(part.messageID) === payloadSessionId))
      ) {
        live.partById.delete(id);
        live.emittedTextByPartId.delete(id);
      }
      return;
    }
    if (
      payloadSessionId &&
      ((type === "session.status" && stringField(asRecord(properties.status), "type") === "idle") ||
        type === "session.idle")
    ) {
      nativeOutputSink(outputWork, retireSessionMessages)(live, payloadSessionId);
    } else if (
      payloadSessionId &&
      (type.startsWith("message.") || type === "permission.asked" || type === "question.asked")
    ) {
      live.idleSessions.delete(payloadSessionId);
    }
    if (payloadSessionId && payloadSessionId !== live.openCodeSessionId) {
      if (
        type === "message.updated" ||
        type === "message.part.updated" ||
        type === "message.part.delta"
      ) {
        let knownParent: string | undefined = payloadSessionId;
        const visited = new Set<string>();
        while (
          knownParent &&
          knownParent !== live.openCodeSessionId &&
          !visited.has(knownParent) &&
          live.sessionParentById.has(knownParent)
        ) {
          visited.add(knownParent);
          knownParent = live.sessionParentById.get(knownParent);
        }
        if (
          knownParent !== live.openCodeSessionId &&
          !(await nativeOutputSink(outputWork, isDescendantSession)(live, payloadSessionId))
        )
          return;
        if (live.muteUpdates || live.cancelled) return;
        nativeOutputSink(outputWork, handleSubagentEvent)(live, payloadSessionId, type, properties);
        return;
      }
      // Only blocking interactions are forwarded otherwise. In particular, a
      // child's idle/error event must never finish the parent's active turn.
      if (type !== "permission.asked" && type !== "question.asked") return;
      const turn = live.turnDone;
      if (!(await nativeOutputSink(outputWork, isDescendantSession)(live, payloadSessionId)))
        return;
      if (live.muteUpdates || live.turnDone !== turn) return;
    } else if (live.client.generation === "v2") {
      live.inbox.observe(type, properties);
      // One transcript row follows a compaction: running, then settled or closed.
      if (!live.muteUpdates && !live.cancelled) {
        if (type === "session.compaction.started") {
          emitNative({
            type: "status",
            key: COMPACTION_STATUS_KEY,
            running: true,
            text: compactingText(),
          });
        } else if (type === "session.compaction.ended") {
          emitNative({
            type: "status",
            key: COMPACTION_STATUS_KEY,
            running: false,
            text: compactedText(),
          });
        } else if (type === "session.compaction.failed") {
          emitNative({ type: "status", key: COMPACTION_STATUS_KEY, running: false, text: "" });
          // A manual compaction reports its failure as the turn error instead.
          if (live.awaitedInbox?.kind !== "compaction") {
            emitNative({ type: "status", text: compactionFailedText() });
          }
        }
      }
      if (nativeOutputSink(outputWork, gateAwaitedInbox)(live, type, properties)) return;
    }

    switch (type) {
      case "message.updated": {
        const info = asRecord(properties.info);
        const id = stringField(info, "id");
        const role = stringField(info, "role");
        const agent = stringField(info, "agent");
        const hidden = agent != null && KNOWN_HIDDEN_AGENTS.has(agent);
        if (id && (role === "user" || role === "assistant")) {
          live.messageRoleById.set(id, hidden ? "hidden" : role);
          live.messageSessionById.set(id, live.openCodeSessionId);
        }
        // A compaction assistant's usage describes the summarization call, not
        // the rebuilt context. Keep the previous meter value until a real turn
        // reports the post-compaction window level.
        if (role === "assistant" && !hidden) nativeOutputSink(outputWork, emitContext)(live, info);
        if (id && asRecord(info?.time)?.completed != null) {
          live.completedMessages.add(id);
          nativeOutputSink(outputWork, pruneStreamCaches)(live);
        }
        break;
      }
      case "message.part.delta": {
        const partID = stringField(properties, "partID");
        const delta = streamTextDelta(properties.delta);
        if (!partID || !delta) break;
        const existing = live.partById.get(partID);
        if (!existing || nativeOutputSink(outputWork, roleForPart)(live, existing) !== "assistant")
          break;
        const previous = live.emittedTextByPartId.get(partID) ?? existing.text ?? "";
        const { nextText, deltaToEmit } = appendOpenCodeAssistantTextDelta(previous, delta);
        live.emittedTextByPartId.set(partID, nextText);
        if (existing.type === "text" || existing.type === "reasoning") {
          live.partById.set(partID, { ...existing, text: nextText });
        }
        const mapped = textDeltaEvent(existing, deltaToEmit);
        if (mapped) emitNative(mapped);
        break;
      }
      case "message.part.updated": {
        const part = parsePart(properties.part);
        if (!part) break;
        live.partById.set(part.id, part);
        if (part.messageID)
          live.messageSessionById.set(part.messageID, payloadSessionId ?? live.openCodeSessionId);
        if (nativeOutputSink(outputWork, roleForPart)(live, part) === "assistant") {
          nativeOutputSink(outputWork, emitAssistantText)(live, part);
        }
        if (part.type === "tool") nativeOutputSink(outputWork, emitTool)(live, part);
        break;
      }
      case "permission.asked": {
        const id = stringField(properties, "id") ?? stringField(properties, "requestID");
        if (!id) break;
        if ([...live.approvals.values()].some((pending) => pending.id === id)) break;
        const permission = stringField(properties, "permission") ?? "tool";
        const patterns = Array.isArray(properties.patterns)
          ? properties.patterns.filter((item): item is string => typeof item === "string")
          : [];
        const metadata = asRecord(properties.metadata) ?? {};
        const callId =
          stringField(asRecord(properties.tool), "callID") ??
          stringField(properties, "callID") ??
          stringField(properties, "toolCallId") ??
          stringField(metadata, "callID") ??
          stringField(metadata, "toolCallId");
        const kind = toolKindFromName(permission);
        const preview =
          previewFromToolPart({
            id,
            type: "tool",
            tool: permission,
            state: {
              ...metadata,
              input: metadata.input ?? (patterns[0] ? { path: patterns[0] } : undefined),
            },
          }) ??
          (patterns[0]
            ? previewFromToolPart({
                id,
                type: "tool",
                tool: permission,
                state: { input: { path: patterns[0], pattern: patterns[0] } },
              })
            : undefined);
        const title =
          composeToolTitle({
            kind,
            title: permissionTitle(permission, patterns),
            command:
              extractShellCommand(metadata.input) ??
              (permission === "bash" ? patterns[0] : undefined),
            skill: extractSkillName(metadata.input),
            path: preview?.path,
            query: preview?.query,
            previewKind: preview?.kind,
          }) || permissionTitle(permission, patterns);
        const scope =
          live.handle && openCodePermissionScope(live.handle.sessionId, permission, metadata.input);
        const hubScope = scope instanceof Promise ? await scope : scope;
        if (hubScope === "read") {
          await nativeOutputSink(outputWork, () => live.client.replyPermission(id, "once"))();
          break;
        }
        if (live.planning) {
          const decision = kind === "read" || kind === "search" ? "allow" : "deny";
          await nativeOutputSink(outputWork, () =>
            live.client.replyPermission(id, toOpenCodePermissionReply(decision)),
          )();
          break;
        }
        // Full access, or an MCP call the Host's own approval policy gates.
        if (live.runtimeMode === "full-access" || hubScope === "host") {
          await nativeOutputSink(outputWork, () => live.client.replyPermission(id, "once"))();
          break;
        }
        const uiId = live.nextApprovalUiId++;
        const occurrenceId = createApprovalOccurrenceId();
        const pending = nativeOutputSink(outputWork, waitApproval)(
          live,
          uiId,
          id,
          payloadSessionId ?? live.openCodeSessionId,
          occurrenceId,
        );
        if (callId) {
          emitNative({
            type: "tool.updated",
            callId,
            title,
            kind,
            preview,
          });
        }
        emitNative({
          type: "approval.requested",
          requestId: uiId,
          occurrenceId,
          title,
          kind,
          callId,
          preview,
        });
        await pending;
        break;
      }
      case "question.asked": {
        const id = stringField(properties, "id") ?? stringField(properties, "requestID");
        if (!id) break;
        if ([...live.questions.values()].some((pending) => pending.id === id)) break;
        const questions = questionsFromUnknown(properties);
        const uiId = live.nextApprovalUiId++;
        const pending = nativeOutputSink(outputWork, waitQuestion)(
          live,
          uiId,
          id,
          questions,
          payloadSessionId ?? live.openCodeSessionId,
        );
        nativeOutputSink(outputWork, showNextQuestion)(live);
        await pending;
        break;
      }
      case "session.status": {
        const status = asRecord(properties.status);
        const statusType = stringField(status, "type");
        if (statusType === "retry") {
          const message = stringField(status, "message");
          if (message)
            emitNative({
              type: "status",
              text: message,
              ...retryAtField(retryAtFromTimestamp(status?.next, Date.now())),
            });
          break;
        }
        if (statusType === "idle" && live.activeTurn) {
          nativeOutputSink(outputWork, finishActiveTurn)(live, [
            { type: "message.completed" },
            { type: "reasoning.completed" },
          ]);
        }
        break;
      }
      case "session.idle": {
        // v1 also emits this deprecated event; its turns end on session.status.
        if (live.client.generation === "v2" && live.activeTurn) {
          nativeOutputSink(outputWork, finishActiveTurn)(live, [
            { type: "message.completed" },
            { type: "reasoning.completed" },
          ]);
        }
        break;
      }
      case "session.error": {
        const message = sessionErrorMessage(properties.error);
        emitNative({ type: "session.error", message });
        // A stale v2 failure with nothing waiting must not be saved as the next
        // turn's completion. v1 relies on that saved completion.
        if (live.client.generation !== "v2" || live.turnDone) {
          nativeOutputSink(outputWork, finishActiveTurn)(live);
        }
        break;
      }
      default:
        break;
    }
  });
}

async function isDescendantSession(live: Live, sessionId: string): Promise<boolean> {
  return runNativeOutputWork(
    async () => {
      const visited = new Set<string>();
      let current: string | undefined = sessionId;
      while (current && !visited.has(current)) {
        if (current === live.openCodeSessionId) return true;
        visited.add(current);
        if (!live.sessionParentById.has(current)) {
          // Resumed children may predate the SSE subscription. Resolve their
          // ancestry from the server instead of relying on session.created alone.
          const session = await live.client.getSession(current);
          live.sessionParentById.set(current, session.parentID);
        }
        current = live.sessionParentById.get(current);
      }
      return false;
    },
    { additionalInput: true },
  );
}

export function openCodeAgentForTurn(input: {
  intent?: SendTurnInput["intent"];
  modelSettings?: Record<string, string>;
}): string | undefined {
  if (input.intent === "plan") return "plan";
  if (input.intent === "build") return "build";
  const configured = input.modelSettings?.agent?.trim();
  return configured && configured !== "plan" ? configured : "build";
}

/**
 * OpenCode reports tokens per assistant message but not the window, so the
 * window comes from the catalog entry for the model that produced it.
 */
function emitContext(live: Live, info: Record<string, unknown> | null): void {
  const used = contextUsedFromMessageInfo(info);
  const metrics = turnMetricsFromMessageInfo(info);
  const messageId = stringField(info, "id");
  if (metrics && messageId) live.turnMetricsByMessageId.set(messageId, metrics);
  if (metrics && !messageId) {
    live.onEvent({ type: "turn.metrics", ...metrics });
  }
  const aggregate = [...live.turnMetricsByMessageId.values()].reduce<TurnMetrics>(
    (total, current) => ({
      inputTokens: (total.inputTokens ?? 0) + (current.inputTokens ?? 0),
      outputTokens: (total.outputTokens ?? 0) + (current.outputTokens ?? 0),
      cacheReadTokens: (total.cacheReadTokens ?? 0) + (current.cacheReadTokens ?? 0),
      cacheWriteTokens: (total.cacheWriteTokens ?? 0) + (current.cacheWriteTokens ?? 0),
    }),
    {},
  );
  const aggregateInput =
    (aggregate.inputTokens ?? 0) +
    (aggregate.cacheReadTokens ?? 0) +
    (aggregate.cacheWriteTokens ?? 0);
  const hasAggregate = Object.values(aggregate).some(
    (value) => typeof value === "number" && value > 0,
  );
  if (hasAggregate) {
    aggregate.cacheHitPercent =
      aggregateInput > 0 ? ((aggregate.cacheReadTokens ?? 0) / aggregateInput) * 100 : undefined;
    live.onEvent({ type: "turn.metrics", ...aggregate });
  }
  if (used === undefined) return;
  const providerID = stringField(info, "providerID");
  const modelID = stringField(info, "modelID");
  const window =
    providerID && modelID ? modelContextWindow(`opencode:${providerID}/${modelID}`) : undefined;
  live.onEvent({ type: "context", used, ...(window ? { window } : {}) });
}

function emitAssistantText(live: Live, part: OpenCodePart): void {
  const text = part.text;
  if (text === undefined) return;
  const previous = live.emittedTextByPartId.get(part.id);
  const { latestText, deltaToEmit } = mergeOpenCodeAssistantText(previous, text);
  live.emittedTextByPartId.set(part.id, latestText);
  const mapped = textDeltaEvent(part, deltaToEmit);
  if (mapped) live.onEvent(mapped);
}

function emitTool(live: Live, part: OpenCodePart): void {
  const callId = part.callID ?? part.id;
  const tool = part.tool ?? "tool";
  const state = part.state ?? {};
  const status = typeof state.status === "string" ? state.status : "pending";
  const kind = toolKindFromName(tool);
  const preview = previewFromToolPart(part);
  const title =
    composeToolTitle({
      kind,
      title: (typeof state.title === "string" && state.title) || tool,
      command: extractShellCommand(state.input),
      skill: extractSkillName(state.input),
      path: preview?.path,
      query: preview?.query,
      previewKind: preview?.kind,
    }) ||
    (typeof state.title === "string" && state.title) ||
    tool;
  const detail = detailFromToolPart(part);
  const tasks = taskListFromToolInput(tool, state.input);
  if (tasks) live.onEvent({ type: "tasks.updated", items: tasks });
  if (status === "pending") {
    live.onEvent({
      type: "tool.started",
      callId,
      title,
      kind,
      status: "pending",
      preview,
    });
    if (kind === "agent") trackSubagentRow(live, callId, part);
    return;
  }
  live.onEvent({
    type: status === "pending" ? "tool.started" : "tool.updated",
    callId,
    title,
    kind,
    status: status === "error" ? "failed" : status === "completed" ? "completed" : status,
    detail:
      detail ??
      (status === "error" ? (kind === "agent" ? "Subagent failed." : "Tool failed.") : undefined),
    preview,
  });
  // Bind after creating the parent block: replayed steps need an owner.
  if (kind === "agent") trackSubagentRow(live, callId, part);
}

/** How many parts an unidentified child may bank before its row is known. */
const MAX_PENDING_SUBAGENT = 64;

/**
 * Task metadata names the child session. Arrival order is not an identity:
 * concurrent tasks can create their sessions in any order.
 */
function trackSubagentRow(live: Live, callId: string, part: OpenCodePart): void {
  const named = openCodeChildSessionId(part);
  if (named && named !== live.openCodeSessionId) {
    bindSubagentSession(live, named, callId);
  }
}

function bindSubagentSession(live: Live, sessionId: string, callId: string): void {
  if (live.subagentSessions.get(sessionId) === callId) return;
  live.subagentSessions.set(sessionId, callId);
  const model = live.subagentModels.get(sessionId);
  if (model)
    live.onEvent({
      type: "tool.updated",
      callId,
      kind: "agent",
      agentModel: model,
    });
  const backlog = live.pendingSubagent.get(sessionId);
  live.pendingSubagent.delete(sessionId);
  for (const part of backlog ?? []) emitSubagentStep(live, callId, sessionId, part);
}

function handleSubagentEvent(
  live: Live,
  sessionId: string,
  type: string,
  properties: Record<string, unknown>,
): void {
  // The server broadcasts other sessions too. Only retain known descendants.
  let ancestor: string | undefined = sessionId;
  const visited = new Set<string>();
  while (ancestor && !visited.has(ancestor)) {
    if (ancestor === live.openCodeSessionId || live.subagentSessions.has(ancestor)) break;
    visited.add(ancestor);
    ancestor = live.sessionParentById.get(ancestor);
  }
  if (!ancestor || visited.has(ancestor)) return;
  if (type === "message.updated") {
    const info = asRecord(properties.info);
    const id = stringField(info, "id");
    const role = stringField(info, "role");
    const agent = stringField(info, "agent");
    const model = stringField(info, "modelID");
    // Nested agents share the outer trail, but have their own model.
    if (
      role === "assistant" &&
      model &&
      !(agent && KNOWN_HIDDEN_AGENTS.has(agent)) &&
      live.sessionParentById.get(sessionId) === live.openCodeSessionId
    ) {
      live.subagentModels.set(sessionId, model);
      const callId = live.subagentSessions.get(sessionId);
      if (callId)
        live.onEvent({
          type: "tool.updated",
          callId,
          kind: "agent",
          agentModel: model,
        });
    }
    if (id && (role === "user" || role === "assistant")) {
      live.messageSessionById.set(id, sessionId);
      live.messageRoleById.set(id, agent && KNOWN_HIDDEN_AGENTS.has(agent) ? "hidden" : role);
      if (asRecord(info?.time)?.completed != null) {
        live.completedMessages.add(id);
        pruneStreamCaches(live);
      }
      // Message metadata may follow the first part on a resumed stream.
      for (const part of live.partById.values()) {
        if (part.messageID === id) mirrorSubagentPart(live, sessionId, part);
      }
    }
    return;
  }
  let part = type === "message.part.updated" ? parsePart(properties.part) : null;
  if (type === "message.part.delta") {
    const id = stringField(properties, "partID");
    const existing = id ? live.partById.get(id) : undefined;
    const delta = streamTextDelta(properties.delta);
    if (existing && delta && (existing.type === "text" || existing.type === "reasoning")) {
      part = { ...existing, text: (existing.text ?? "") + delta };
    }
  }
  if (!part) return;
  live.partById.set(part.id, part);
  if (part.messageID) live.messageSessionById.set(part.messageID, sessionId);
  mirrorSubagentPart(live, sessionId, part);
}

/**
 * One thing a subagent did, mirrored onto its row. Until the child's session
 * is tied to a row the part is kept, because a task's opening moves arrive
 * before OpenCode reports the session it created for them.
 */
function mirrorSubagentPart(live: Live, sessionId: string, part: OpenCodePart): void {
  const callId = live.subagentSessions.get(sessionId);
  if (callId) {
    emitSubagentStep(live, callId, sessionId, part);
    return;
  }
  if (part.type !== "tool" && part.type !== "text" && part.type !== "reasoning") return;
  const backlog = live.pendingSubagent.get(sessionId) ?? [];
  const index = backlog.findIndex((entry) => entry.id === part.id);
  if (index >= 0) backlog[index] = part;
  else backlog.push(part);
  if (backlog.length > MAX_PENDING_SUBAGENT) backlog.shift();
  if (!live.pendingSubagent.has(sessionId) && live.pendingSubagent.size >= 32) {
    live.pendingSubagent.delete(live.pendingSubagent.keys().next().value!);
  }
  live.pendingSubagent.set(sessionId, backlog);
}

function emitSubagentStep(live: Live, callId: string, sessionId: string, part: OpenCodePart): void {
  if (part.messageID && !live.messageRoleById.has(part.messageID)) return;
  if (roleForPart(live, part) !== "assistant") return;
  if (part.type === "text" || part.type === "reasoning") {
    const text = part.text?.trim();
    if (!text) return;
    live.onEvent({
      type: "agent.step",
      callId,
      stepId: `${sessionId}:${part.id}`,
      kind: part.type === "reasoning" ? "reasoning" : "message",
      text,
    });
    return;
  }
  if (part.type !== "tool") return;
  const tool = part.tool ?? "tool";
  const state = part.state ?? {};
  const status = typeof state.status === "string" ? state.status : "pending";
  const kind = toolKindFromName(tool);
  const preview = previewFromToolPart(part);
  const title =
    composeToolTitle({
      kind,
      title: (typeof state.title === "string" && state.title) || tool,
      command: extractShellCommand(state.input),
      skill: extractSkillName(state.input),
      path: preview?.path,
      query: preview?.query,
      previewKind: preview?.kind,
    }) ||
    (typeof state.title === "string" && state.title) ||
    tool;
  const failed = status === "error";
  const result = detailFromToolPart(part);
  live.onEvent({
    type: "agent.step",
    callId,
    stepId: `${sessionId}:${part.callID ?? part.id}`,
    kind: "tool",
    text: title,
    toolKind: kind,
    status: failed ? "failed" : status === "completed" ? "completed" : "in_progress",
    // A failure opens in red from `detail`; a completed result rides as `output`,
    // which `recordAgentStep` caps and budgets per run.
    ...(failed && result ? { detail: result } : {}),
    ...(!failed && result ? { output: result } : {}),
    ...(preview ? { preview } : {}),
  });
  if (kind === "agent") trackSubagentRow(live, callId, part);
}

async function waitApproval(
  live: Live,
  uiId: number,
  id: string,
  sessionId: string,
  occurrenceId: string,
): Promise<void> {
  return runNativeOutputWork(
    async (outputWork) => {
      const emitNative = nativeOutputSink(outputWork, (event: Parameters<Live["onEvent"]>[0]) =>
        live.onEvent(event),
      );
      let original!: PendingApproval;
      const decision = await new Promise<ApprovalDecision>((resolve) => {
        original = { id, sessionId, occurrenceId, resolve };
        live.approvals.set(uiId, original);
      });
      const sessionDeleted = original.sessionDeleted;
      if (live.approvals.get(uiId) === original) live.approvals.delete(uiId);
      emitNative({ type: "approval.resolved", requestId: uiId, occurrenceId, decision });
      if (sessionDeleted) return;
      if (!Array.from(liveByThread.values()).includes(live)) return;
      await nativeOutputSink(outputWork, () =>
        live.client.replyPermission(id, toOpenCodePermissionReply(decision)),
      )();
    },
    { additionalInput: true },
  );
}

async function waitQuestion(
  live: Live,
  uiId: number,
  id: string,
  questions: UserQuestion[],
  sessionId: string,
): Promise<void> {
  return runNativeOutputWork(
    async (outputWork) => {
      const emitNative = nativeOutputSink(outputWork, (event: Parameters<Live["onEvent"]>[0]) =>
        live.onEvent(event),
      );
      const event: Extract<HarnessEvent, { type: "question.asked" }> = {
        type: "question.asked",
        requestId: uiId,
        title: questionPromptTitle(questions) || "OpenCode question",
        questions,
        behavior: "blocking",
        dismissAction: "decline",
      };
      captureNativeOutputCurrentEvent(event);
      const reply = await new Promise<UserQuestionReply>((resolve) => {
        live.questions.set(uiId, {
          id,
          sessionId,
          questions,
          event,
          resolve,
          deliver: async (reply) => {
            try {
              if (reply.kind === "answered")
                await nativeOutputSink(outputWork, () =>
                  live.client.replyQuestion(
                    id,
                    questions.map((question) => selectedAnswerLabels(question, reply)),
                  ),
                )();
              else await nativeOutputSink(outputWork, () => live.client.rejectQuestion(id))();
            } catch (error) {
              if (error instanceof OpenCodeHttpError && [400, 422].includes(error.status)) {
                throw new QuestionReplyValidationError(
                  "The provider rejected this answer. You can edit it and try again.",
                );
              }
              throw error;
            }
          },
        });
      });
      const sessionDeleted = live.questions.get(uiId)?.sessionDeleted;
      live.questions.delete(uiId);
      emitNative({
        type: "question.resolved",
        requestId: uiId,
        decision: sessionDeleted || live.cancelled || live.muteUpdates ? "cancelled" : reply.kind,
        ...(reply.kind === "answered" ? { reply } : {}),
      });
      nativeOutputSink(outputWork, showNextQuestion)(live);
    },
    { additionalInput: true },
  );
}

function showNextQuestion(live: Live): void {
  if (live.muteUpdates || live.cancelled) return;
  if (live.visibleQuestionId !== null && live.questions.has(live.visibleQuestionId)) return;
  const next = live.questions.entries().next().value;
  live.visibleQuestionId = next?.[0] ?? null;
  if (!next) return;
  if (next[1].event) live.onEvent(next[1].event);
}

function finishActiveTurn(live: Live, extraEvents: HarnessEvent[] = []): void {
  live.turnEndPending = false;
  live.activeTurn = false;
  retireSessionMessages(live, live.openCodeSessionId);
  TurnLatch.finish(live, extraEvents);
}

function settlePendingTurn(live: Live): void {
  TurnLatch.settle(live, () => finishActiveTurn(live));
}

function parsePart(value: unknown): OpenCodePart | null {
  const rec = asRecord(value);
  const id = stringField(rec, "id");
  const type = stringField(rec, "type");
  if (!rec || !id || !type) return null;
  return {
    id,
    type,
    messageID: stringField(rec, "messageID"),
    callID: stringField(rec, "callID"),
    tool: stringField(rec, "tool"),
    text: typeof rec.text === "string" ? rec.text : undefined,
    time: asRecord(rec.time) as OpenCodePart["time"],
    state: asRecord(rec.state) ?? undefined,
  };
}

function roleForPart(
  live: Live,
  part: Pick<OpenCodePart, "messageID" | "type">,
): "assistant" | "user" | "hidden" | undefined {
  if (part.messageID) {
    const known = live.messageRoleById.get(part.messageID);
    if (known) return known;
  }
  return part.type === "tool" || part.type === "text" || part.type === "reasoning"
    ? "assistant"
    : undefined;
}

function isHttpNotFound(error: unknown): boolean {
  return error instanceof OpenCodeHttpError && error.status === 404;
}

/**
 * A rejected native file remains in OpenCode's durable history and can make
 * every later prompt fail while converting that history for the provider.
 * Revert the original attachment turn before resuming; OpenCode removes the
 * reverted tail when the next prompt starts.
 */
async function repairUnsupportedFileTurn(client: OpenCodeClient, sessionID: string): Promise<void> {
  const messages = await client.getMessages(sessionID);
  if (!Array.isArray(messages)) return;
  const byId = new Map<string, OpenCodeMessage>();
  for (const message of messages) {
    const id = stringField(asRecord(message.info), "id");
    if (id) byId.set(id, message);
  }
  const failures = messages
    .map((message) => {
      const info = asRecord(message.info);
      if (stringField(info, "role") !== "assistant") return null;
      const mime = unsupportedFileMediaType(info?.error);
      const parentID = stringField(info, "parentID");
      if (!mime || !parentID) return null;
      const parent = byId.get(parentID);
      const hasRejectedFile = (parent?.parts ?? []).some((part) => {
        const record = asRecord(part);
        return (
          stringField(record, "type") === "file" &&
          stringField(record, "mime")?.toLowerCase() === mime
        );
      });
      if (!hasRejectedFile) return null;
      const time = asRecord(info?.time)?.created;
      if (typeof time !== "number") return null;
      return { messageID: parentID, created: time };
    })
    .filter((failure): failure is { messageID: string; created: number } => failure !== null)
    .filter(({ created }) =>
      messages.every((message) => {
        const info = asRecord(message.info);
        if (stringField(info, "role") !== "assistant" || info?.error) {
          return true;
        }
        const time = asRecord(info?.time)?.created;
        return typeof time !== "number" || time <= created;
      }),
    )
    .sort((left, right) => left.created - right.created);
  const first = failures[0];
  if (first) await client.revertSession(sessionID, first.messageID);
}

function unsupportedFileMediaType(error: unknown): string | undefined {
  const message = sessionErrorMessage(error);
  if (!/functionality not supported/i.test(message)) return undefined;
  return message.match(/file part media type\s+([^\s'"`]+)/i)?.[1]?.toLowerCase();
}

async function assertOpenCodeVersion(path: string, cwd: string): Promise<OpenCodeApiGeneration> {
  const output = await execChild(
    path,
    ["--version"],
    cwd,
    "opencode",
    undefined,
    "management",
  ).catch(() => "");
  const version = parseOpenCodeVersion(output);
  return assertSupportedOpenCodeVersion(version);
}

function waitForServerUrl(
  read: () => string,
  exited: () => number | null | undefined,
  timeoutMs: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const url = read();
      if (url) {
        resolve(url);
        return;
      }
      if (exited() !== undefined) {
        reject(
          new Error(`OpenCode server exited before startup completed (code: ${String(exited())}).`),
        );
        return;
      }
      if (Date.now() - started >= timeoutMs) {
        reject(new Error("Timed out waiting for OpenCode server"));
        return;
      }
      setTimeout(tick, 50);
    };
    tick();
  });
}

/** Exported for tests. */
export function __openCodeTestReset(): void {
  liveByThread.clear();
  resumeByThread.clear();
  cancelledThreads.clear();
  socialAcpSessions.clear();
}

/** Test seam for retained stream state, without exposing message contents. */
export function __openCodeTestCacheSizes(sessionId: string):
  | {
      ancestry: number;
      parts: number;
      roles: number;
      text: number;
      owners: number;
    }
  | undefined {
  const live = liveByThread.get(sessionId);
  return live
    ? {
        ancestry: live.sessionParentById.size,
        parts: live.partById.size,
        roles: live.messageRoleById.size,
        text: live.emittedTextByPartId.size,
        owners: live.messageSessionById.size,
      }
    : undefined;
}
