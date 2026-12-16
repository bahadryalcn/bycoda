import { bykitLaunchChanged } from "../../core/bykitLaunch";
import { errorText } from "../../../../shared/lib/errors";
import { withTimeout } from "../../../../shared/lib/withTimeout";
import {
  assertProviderOperation,
  observeProviderProcess,
  finishProviderOperation,
  cancelQueuedOperation,
  ownsOperation,
  processTarget,
  operationContext,
  type HarnessOperationContext,
  captureAcpTurnWriter,
  queueProviderOperation,
  acpTurnWriter,
  type AcpWriterView,
} from "../turnWriter";

import { killChild } from "../../core/child";
import { retireProviderEpoch } from "../turnWriter";
import { providerExitError, pushExitStderrTail } from "../../core/exitDiagnostics";
import {
  announceSlowProviderStartup,
  PROVIDER_STARTUP_TIMEOUT_MS,
} from "../../core/providerStartupStatus";
import {
  createProviderRetirementLedger,
  preserveProviderFailure,
  settleProviderRetirements,
} from "../../core/providerRetirement";
import {
  createPendingApproval,
  cancelPendingApprovals,
  observePendingApprovalWrite,
  type ApprovalActualWriteObserver,
  ownsPendingApproval,
  rejectOverlappingApproval,
  releasePendingApproval,
  type PendingApproval,
} from "../pendingApproval";
import { isApprovalOccurrenceId } from "../../../../shared/model/approvalOccurrence";
import {
  captureNativeOutputWorkEvent,
  runNativeOutputWork,
  nativeOutputSink,
  retainNativeOutputEventOrigin,
  captureNativeOutputWork,
  trackNativeOutputWork,
  scheduleNativeOutputCallback,
  cancelNativeOutputCallback,
  type NativeOutputWork,
} from "../../core/nativeOutputDelivery";
import { trimAndCapText } from "../../../../shared/lib/cappedText";
import {
  deliverQuestionReply,
  showNextQueuedQuestion,
  type QuestionDelivery,
} from "../questionDelivery";
import {
  asRecord,
  looksLikeCallId,
  numberField,
  pickOption,
  stringField,
} from "../../../../shared/lib/records";
import {
  humanField,
  textFromContent as sharedTextFromContent,
} from "../../../../shared/lib/contentText";
import { knownToolKindTitle } from "../../../../shared/lib/toolKindTitles";
import { nativeModelId } from "../../../../features/sessions/model/models";
import { JsonRpcResponseError } from "../../core/jsonRpc";
import { reportAcpStopReason } from "../../core/acpStopReason";
import { AcpSubagents } from "../../core/acpSubagents";
import type { RuntimeMode } from "../../../../features/sessions/model/session";
import { promptBlocks } from "../../../../features/sessions/model/attachmentPrompt";
import {
  isTaskListToolName,
  taskListFromToolInput,
} from "../../../../features/sessions/model/taskList";
import { AcpClient, type AcpHandlers } from "../../core/acp";
import { ACP_PROMPT_TIMEOUT_MS } from "../../core/acpPromptDeadline";
import { resolveCursorBinary, spawnChild, watchChild } from "../../core/child";
import {
  readStoredCursorToolCalls,
  readStoredCursorSubagentRuns,
  type StoredCursorToolCall,
  type StoredCursorSubagentRun,
} from "./cursorStore";
import { cursorAgentLabel, cursorSubagentEvents, kindFromCursorToolName } from "./cursorSubagents";
import { stopCursorTitleGeneration } from "./cursorTitle";
import { cursorAskQuestionResponse, cursorQuestions } from "./cursorQuestionReply";
import type {
  ApprovalDecision,
  HarnessEvent,
  SendTurnInput,
  SteerTurnInput,
} from "../../core/types";
import {
  questionPromptTitle,
  questionsFromUnknown,
  type UserQuestionReply,
} from "../../../../features/sessions/model/userQuestion";
import {
  agentToolTitle,
  composeToolTitle,
  extractSearchQuery,
  extractShellCommand,
  extractSkillName,
  extractToolPreview,
  isAgentTool,
  isAgentToolName,
  isWeakToolTitle,
  mergeToolPreview,
} from "../../core/preview";

const INIT_TIMEOUT_MS = PROVIDER_STARTUP_TIMEOUT_MS;
const AUTH_TIMEOUT_MS = 60_000;
const SESSION_TIMEOUT_MS = 30_000;

type SessionConfigOption = {
  id: string;
  category?: string;
  currentValue?: string | boolean;
};

type SessionSetupResult = {
  sessionId?: string;
  configOptions?: unknown;
};

type PendingToolEnrichment = {
  kind?: string;
  attempts: number;
};

import { createChildProcessHandle, type ChildProcessHandle } from "../../core/child";

const retirements = createProviderRetirementLedger("cursor.main", killChild);

type Live = {
  operation?: object;
  handle: ChildProcessHandle;
  subagents: AcpSubagents;
  acp: AcpClient;
  acpSessionId: string;
  cwd: string;
  modelConfigId: string;
  configOptions: SessionConfigOption[];
  muteUpdates: boolean;
  cancelled: boolean;
  runtimeMode: RuntimeMode;
  planning: boolean;
  onEvent: (event: HarnessEvent) => void;
  approvals: Map<number, PendingApproval>;
  questions: Map<number, ((reply: UserQuestionReply) => void) & QuestionDelivery>;
  visibleQuestionId?: number;
  enrichedTools: Set<string>;
  pendingToolEnrichments: Map<string, PendingToolEnrichment>;
  toolEnrichmentTimer?: ReturnType<typeof setTimeout>;
  toolEnrichmentRunning: boolean;
  toolStatuses: Map<string, string>;
  taskListTools: Set<string>;
  agentTools: Map<string, string>;
  backgroundAgentTools: Set<string>;
  subagentRuns: Map<string, StoredCursorSubagentRun>;
  subagentRevisions: Record<string, string>;
  subagentGeneration: number;
  subagentFinalPolls: number;
  subagentTimer?: ReturnType<typeof setTimeout>;
  subagentRefresh?: Promise<void>;
  promptActive: boolean;
};

type Resume = {
  acpSessionId: string;
  cwd: string;
};

const liveByThread = new Map<string, Live>();
const startingByThread = new Map<
  string,
  { handle: ChildProcessHandle; operation?: object; acp?: AcpClient }
>();
const resumeByThread = new Map<string, Resume>();
const turnsByThread = new Map<string, Promise<unknown>>();
const sourceEpochByThread = new Map<string, object>();

const CLIENT_CAPABILITIES = {
  fs: { readTextFile: false, writeTextFile: false },
  terminal: false,
  _meta: { parameterizedModelPicker: true },
};

export async function sendCursorTurn(input: SendTurnInput): Promise<void> {
  assertProviderOperation(input.operationContext);

  input = { ...input };

  try {
    const epoch = sourceEpochByThread.get(input.sessionId);
    const cancelled = () => sourceEpochByThread.get(input.sessionId) !== epoch;
    let live: Live;
    const observed = liveByThread.get(input.sessionId) ?? startingByThread.get(input.sessionId);
    if (observed) observeProviderProcess(input, observed.handle);
    const run = queueProviderOperation(
      turnsByThread,
      input.sessionId,
      input.operationContext,
      async () => {
        if (cancelled()) return;
        assertProviderOperation(input.operationContext);
        live = await ensureLive(input);
        if (cancelled()) return;
        assertProviderOperation(input.operationContext);
        const acp = await captureAcpTurnWriter(
          live.handle,
          live.acp,
          input.nativeControlTurn,
          input.operationContext,
        )();
        if (cancelled()) return;
        assertProviderOperation(input.operationContext);
        if (liveByThread.get(input.sessionId) !== live)
          throw new Error("Provider operation replaced before turn entry");
        live.onEvent = input.onEvent;
        live.runtimeMode = input.runtimeMode;
        live.planning = input.intent === "plan";
        live.cancelled = false;
        live.muteUpdates = false;
        scheduleCursorToolEnrichment(live, 0);
        try {
          await applyModelSelection(live, input, acp);
          if (live.cancelled) return;
          await prompt(live, input, acp);
        } catch (error) {
          if (live.cancelled) return;
          throw error;
        }
      },
    );
    await run;
  } finally {
    finishProviderOperation(input.operationContext);
  }
}

export async function steerCursorTurn(input: SteerTurnInput): Promise<void> {
  assertProviderOperation(input.operationContext);

  input = { ...input };

  const live = liveByThread.get(input.sessionId);
  if (!live) throw new Error("No active Cursor session");
  if (!ownsOperation(input.operationContext, live.handle, live.operation))
    throw new Error("Provider operation replaced before steer");

  const acp = await acpTurnWriter(
    live.handle,
    live.acp,
    input.nativeControlTurn,
    input.operationContext,
  );

  const blocks = promptBlocks(input.text, input.attachments);
  if (blocks.length === 0) return;

  const params = {
    sessionId: live.acpSessionId,
    prompt: blocks,
  };
  // Notifications have no error response; a second spelling would duplicate input.
  await acp.notify("session/steer", params);
}

export function respondCursorApproval(
  sessionId: string,
  requestId: number,
  decision: ApprovalDecision,
  approvalOccurrenceId?: string,
) {
  const live = liveByThread.get(sessionId);
  const pending = live?.approvals.get(requestId);
  if (
    !live ||
    live.cancelled ||
    live.muteUpdates ||
    !pending ||
    pending.invalidated ||
    !isApprovalOccurrenceId(approvalOccurrenceId) ||
    pending.occurrenceId !== approvalOccurrenceId
  )
    return;
  pending(decision);
}

export function respondCursorQuestion(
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
    () => pending(reply),
  );
  return true;
}

/** Abort the in-flight prompt without tearing down the ACP session. */
export async function cancelCursorTurn(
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
  sourceEpochByThread.set(sessionId, {});
  if (!live) {
    if (preparing) await stopCursorSession(sessionId, context ?? preparing.handle);
    return;
  }
  const acp = context
    ? await acpTurnWriter(live.handle, live.acp, context.nativeControlTurn, context, "control")
    : live.acp;
  if (!ownsOperation(context, live.handle, live.operation)) return;
  live.cancelled = true;
  live.muteUpdates = true;
  live.promptActive = false;
  retireCursorSubagentPolling(live);
  live.taskListTools.clear();
  live.agentTools.clear();
  live.backgroundAgentTools.clear();
  if (live.toolEnrichmentTimer) cancelNativeOutputCallback(live.toolEnrichmentTimer);
  live.toolEnrichmentTimer = undefined;
  cancelPendingApprovals(live.approvals);
  for (const [, resolve] of live.questions) resolve({ kind: "skipped" });
  live.questions.clear();
  await acp.notify("session/cancel", { sessionId: live.acpSessionId }).catch(() => undefined);
  if (!ownsOperation(context, live.handle, live.operation)) return;
  live.acp.rejectPending(new Error("cancelled"), { keepNativeOutput: true });
}

/** Kill the Cursor process but keep the ACP session id so we can session/load. */
export async function stopCursorSession(
  sessionId: string,
  target?: ChildProcessHandle | HarnessOperationContext,
): Promise<void> {
  const context = operationContext(target);
  if (cancelQueuedOperation(context)) return;
  const expectedHandle = processTarget(target);

  const candidate = liveByThread.get(sessionId);
  const live =
    (!expectedHandle || candidate?.handle === expectedHandle) &&
    ownsOperation(context, candidate?.handle, candidate?.operation)
      ? candidate
      : undefined;
  const preparing = startingByThread.get(sessionId);
  const startup =
    (!expectedHandle || preparing?.handle === expectedHandle) &&
    ownsOperation(context, preparing?.handle, preparing?.operation)
      ? preparing
      : undefined;
  if (context ? live || startup : !expectedHandle) sourceEpochByThread.set(sessionId, {});
  if (live) liveByThread.delete(sessionId);
  if (startup) startingByThread.delete(sessionId);
  if (live) {
    live.muteUpdates = true;
    live.promptActive = false;
    retireCursorSubagentPolling(live);
    if (live.toolEnrichmentTimer) cancelNativeOutputCallback(live.toolEnrichmentTimer);
    live.pendingToolEnrichments.clear();
    live.agentTools.clear();
    live.backgroundAgentTools.clear();
    cancelPendingApprovals(live.approvals);
    for (const [, resolve] of live.questions) resolve({ kind: "skipped" });
    live.questions.clear();
  }
  live?.acp.close();
  startup?.acp?.close();
  const handles = new Set([live?.handle, startup?.handle, ...(!context ? [expectedHandle] : [])]);
  await (context || expectedHandle
    ? retirements.retire(handles)
    : retirements.retireOwner(sessionId, handles));
}

/** Delete or idle detach — drop the Cursor conversation too. */
export async function forgetCursorSession(
  sessionId: string,
  context?: HarnessOperationContext,
): Promise<void> {
  // Delete/switch must end the process; stop runs by session (no stale context).
  resumeByThread.delete(sessionId);
  cancelQueuedOperation(context);
  await settleProviderRetirements([
    stopCursorSession(sessionId),
    stopCursorTitleGeneration(sessionId),
  ]);
  retireProviderEpoch(sourceEpochByThread, turnsByThread, sessionId);
}

/** Seed ACP resume state for a restored Bycoda session. */
export function bindCursorSession(threadId: string, acpSessionId: string, cwd: string): void {
  const sessionId = acpSessionId.trim();
  if (!threadId || !sessionId || !cwd.trim()) return;
  resumeByThread.set(threadId, { acpSessionId: sessionId, cwd });
}

async function ensureLive(input: SendTurnInput): Promise<Live> {
  const startupDone = announceSlowProviderStartup(input.onEvent, "Cursor");
  try {
    return await ensureStartedLive(input);
  } finally {
    startupDone();
  }
}

async function ensureStartedLive(input: SendTurnInput): Promise<Live> {
  assertProviderOperation(input.operationContext);

  const existing = liveByThread.get(input.sessionId);
  if (existing && existing.cwd === input.cwd && !bykitLaunchChanged(existing.handle)) {
    observeProviderProcess(input, existing.handle);

    return existing;
  }
  const handle = retirements.admit(
    createChildProcessHandle(input.sessionId, input.nativeControlTurn),
  );
  const startup: { handle: ChildProcessHandle; operation?: object; acp?: AcpClient } = {
    handle,
    operation: input.operationContext?.operation,
  };
  startingByThread.set(input.sessionId, startup);
  try {
    observeProviderProcess(input, handle, "starting");
    if (existing) {
      resumeByThread.delete(input.sessionId);
      await stopCursorSession(input.sessionId, existing.handle);
      if (startingByThread.get(input.sessionId) !== startup)
        throw new Error("Provider startup cancelled");
    }

    const resume = resumeByThread.get(input.sessionId);
    const canLoad = resume != null && resume.cwd === input.cwd;
    if (resume && resume.cwd !== input.cwd) {
      resumeByThread.delete(input.sessionId);
    }

    const { path } = await resolveCursorBinary();
    if (startingByThread.get(input.sessionId) !== startup)
      throw new Error("Provider startup cancelled");
    const handlers: AcpHandlers = {};
    const acp = new AcpClient(handle, handlers, {
      provider: "cursor",
      hostGated: () => liveRef.current?.planning === false,
    });
    startup.acp = acp;
    const liveRef: { current: Live | null } = { current: null };
    const muteGate = { current: false };

    handlers.onNotification = (method, params) => {
      if (muteGate.current) return;
      const live = liveRef.current;
      if (!live || live.muteUpdates) return;
      handleNotification(live, method, params);
    };
    handlers.onRequest = (id, method, params) => {
      const live = liveRef.current;
      if (!live) return;
      return handleRequest(live, id, method, params).catch(() => {
        console.warn("[bycoda] cursor server request failed");
      });
    };

    const stderrTail: string[] = [];
    watchChild(
      handle,
      (line) => acp.pushLine(line),
      (code) => {
        acp.close(providerExitError("Cursor CLI", code, stderrTail));
        if (liveByThread.get(input.sessionId)?.handle === handle)
          liveByThread.delete(input.sessionId);
        const live = liveRef.current;
        if (live) {
          live.promptActive = false;
          cancelPendingApprovals(live.approvals);
          for (const resolve of live.questions.values()) resolve({ kind: "skipped" });
          live.questions.clear();
          retireCursorSubagentPolling(live);
        }
        if (!live?.muteUpdates) {
          (live?.onEvent ?? input.onEvent)({ type: "session.ended", code });
        }
      },
      (line) => pushExitStderrTail(stderrTail, line),
    );

    await spawnChild(handle, path, ["acp"], input.cwd, undefined, "cursor");
    const startupAcp = await acpTurnWriter(
      handle,
      acp,
      input.nativeControlTurn,
      input.operationContext,
    );

    await startupAcp.request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: CLIENT_CAPABILITIES,
        clientInfo: { name: "bycoda", version: "0.1.0" },
      },
      INIT_TIMEOUT_MS,
    );
    await startupAcp
      .request("authenticate", { methodId: "cursor_login" }, AUTH_TIMEOUT_MS)
      .catch((error: unknown) => {
        // Older agents omit authenticate; transport/authentication failures are fatal.
        if (error instanceof JsonRpcResponseError && error.code === -32601) return;
        throw error;
      });

    let setup: SessionSetupResult | undefined;
    let acpSessionId: string | undefined;
    let didLoad = false;

    if (canLoad && resume) {
      muteGate.current = true;
      try {
        setup = await startupAcp.request<SessionSetupResult>(
          "session/load",
          {
            sessionId: resume.acpSessionId,
            cwd: input.cwd,
            mcpServers: [],
          },
          SESSION_TIMEOUT_MS,
        );
        acpSessionId = resume.acpSessionId;
        didLoad = true;
      } catch (error) {
        // An unanswered load may still complete later; do not create another session.
        if (!(error instanceof JsonRpcResponseError)) throw error;
        setup = undefined;
        acpSessionId = undefined;
        didLoad = false;
      } finally {
        muteGate.current = false;
      }
    }

    if (!acpSessionId) {
      setup = await startupAcp.request<SessionSetupResult>(
        "session/new",
        {
          cwd: input.cwd,
          mcpServers: [],
        },
        SESSION_TIMEOUT_MS,
      );
      acpSessionId = setup.sessionId?.trim();
    }
    if (!acpSessionId) throw new Error("Cursor did not return a session id");

    if (startingByThread.get(input.sessionId) !== startup)
      throw new Error("Provider startup cancelled");
    const live: Live = {
      operation: input.operationContext?.operation,
      handle,
      subagents: new AcpSubagents(),
      acp,
      acpSessionId,
      cwd: input.cwd,
      modelConfigId: extractModelConfigId(setup),
      configOptions: readConfigOptions(setup?.configOptions),
      muteUpdates: didLoad,
      cancelled: false,
      runtimeMode: input.runtimeMode,
      planning: input.intent === "plan",
      onEvent: input.onEvent,
      approvals: new Map(),
      questions: new Map(),
      enrichedTools: new Set(),
      pendingToolEnrichments: new Map(),
      toolEnrichmentRunning: false,
      toolStatuses: new Map(),
      taskListTools: new Set(),
      agentTools: new Map(),
      backgroundAgentTools: new Set(),
      subagentRuns: new Map(),
      subagentRevisions: {},
      subagentGeneration: 0,
      subagentFinalPolls: 0,
      promptActive: false,
    };
    liveRef.current = live;
    liveByThread.set(input.sessionId, live);
    resumeByThread.set(input.sessionId, {
      acpSessionId,
      cwd: input.cwd,
    });
    live.onEvent({
      type: "session.providerBound",
      providerSessionId: acpSessionId,
    });
    live.onEvent({ type: "session.started" });
    return live;
  } catch (error) {
    startup.acp?.close(error instanceof Error ? error : new Error(String(error)));
    return preserveProviderFailure(error, stopCursorSession(input.sessionId, handle));
  } finally {
    if (startingByThread.get(input.sessionId) === startup) startingByThread.delete(input.sessionId);
  }
}

async function applyModelSelection(
  live: Live,
  input: SendTurnInput,
  acp: AcpWriterView,
): Promise<void> {
  const base = nativeModelId(input.model);
  const settings = input.modelSettings ?? {};

  try {
    await setConfigOption(live, live.modelConfigId, base, acp);
  } catch (error) {
    // Transport failures (timeout, exited process) must fail the turn; only a
    // JSON-RPC rejection may fall back to the legacy model call.
    if (!(error instanceof JsonRpcResponseError)) throw error;
    try {
      await acp.request(
        "session/set_model",
        {
          sessionId: live.acpSessionId,
          modelId: base,
        },
        20_000,
      );
    } catch (fallbackError) {
      if (!(fallbackError instanceof JsonRpcResponseError)) throw fallbackError;
      live.onEvent({
        type: "status",
        text: `Cursor could not apply the selected model (${base}); continuing with its current model.`,
      });
    }
  }

  for (const [settingId, value] of Object.entries(settings)) {
    const configId = resolveSettingConfigId(live.configOptions, settingId);
    if (!configId) continue;
    try {
      await setConfigOption(live, configId, value, acp);
    } catch (error) {
      if (!(error instanceof JsonRpcResponseError)) throw error;
      live.onEvent({
        type: "status",
        text: `Cursor could not apply the selected ${settingId} setting; continuing with its current setting.`,
      });
    }
  }
}

async function setConfigOption(
  live: Live,
  configId: string,
  value: string | boolean,
  acp: AcpWriterView,
): Promise<void> {
  const current = live.configOptions.find((option) => option.id === configId);
  if (current && String(current.currentValue ?? "") === String(value)) return;

  const result = await acp.request<SessionSetupResult>(
    "session/set_config_option",
    {
      sessionId: live.acpSessionId,
      configId,
      value,
    },
    20_000,
  );
  if (result?.configOptions) {
    live.configOptions = readConfigOptions(result.configOptions);
    live.modelConfigId = extractModelConfigId(result) || live.modelConfigId;
  }
}

async function prompt(live: Live, input: SendTurnInput, acp: AcpWriterView): Promise<void> {
  const responseScope: { work: NativeOutputWork | null } = { work: null };
  const emitNative = (event: HarnessEvent) =>
    nativeOutputSink(responseScope.work, () => live.onEvent(event))();
  try {
    try {
      const blocks = promptBlocks(input.text, input.attachments);
      if (blocks.length === 0) return;
      // Settled tools from earlier turns no longer need lookup state. Keep
      // background agents and pending enrichment until their work has ended.
      for (const [id, status] of live.toolStatuses) {
        if (
          (status === "completed" || status === "failed" || status === "cancelled") &&
          !live.backgroundAgentTools.has(id) &&
          !live.pendingToolEnrichments.has(id)
        ) {
          live.toolStatuses.delete(id);
          live.enrichedTools.delete(id);
        }
      }
      live.agentTools.clear();
      nativeOutputSink(responseScope.work, retireCursorSubagentPolling)(live);
      live.subagentRuns.clear();
      live.subagentRevisions = {};
      live.backgroundAgentTools.clear();
      live.taskListTools.clear();
      live.promptActive = true;
      const response = acp.request(
        "session/prompt",
        {
          sessionId: live.acpSessionId,
          prompt: blocks,
        },
        ACP_PROMPT_TIMEOUT_MS,
        (value, work) => {
          responseScope.work?.finish();
          responseScope.work = work ? retainNativeOutputEventOrigin(work.origin) : null;
          return value;
        },
      );
      input.onAccepted?.();
      const result = await response;
      live.promptActive = false;
      if (live.cancelled) {
        live.backgroundAgentTools.clear();
        return;
      }
      nativeOutputSink(responseScope.work, settleCursorBackgroundAgents)(live, "completed");
      // Final enrichment is optional and must not hold turn completion.
      void nativeOutputSink(
        responseScope.work,
        refreshCursorSubagents,
      )(live).catch((error: unknown) => {
        console.warn("[cursor] Final subagent refresh failed", error);
      });
      if (live.cancelled || live.muteUpdates) return;
      live.subagentFinalPolls = 3;
      nativeOutputSink(responseScope.work, scheduleCursorSubagents)(live, 500);
      emitNative({ type: "message.completed" });
      emitNative({ type: "reasoning.completed" });
      reportAcpStopReason(result, emitNative);
      nativeOutputSink(responseScope.work, wakeCursorToolEnrichment)(live);
    } catch (error) {
      live.promptActive = false;
      if (live.cancelled) return;
      nativeOutputSink(responseScope.work, settleCursorBackgroundAgents)(live, "failed");
      emitNative({
        type: "session.error",
        message: errorText(error),
      });
      throw error;
    }
  } finally {
    responseScope.work?.finish();
  }
}

function handleNotification(live: Live, method: string, params: unknown) {
  if (method === "session/update") {
    handleSessionUpdate(live, params);
    return;
  }
  if (isCursorTodoUpdate(method)) {
    emitCursorTodoUpdate(live, params);
  }
  if (method === "cursor/task") handleCursorTask(live, params);
}

async function handleRequest(live: Live, id: number, method: string, params: unknown) {
  return runNativeOutputWork(async (outputWork) => {
    const emitNative = nativeOutputSink(outputWork, (event: Parameters<Live["onEvent"]>[0]) =>
      live.onEvent(event),
    );
    if (method === "session/request_permission") {
      await nativeOutputSink(outputWork, handlePermission)(live, id, params);
      return;
    }
    if (method === "cursor/ask_question") {
      await nativeOutputSink(outputWork, handleAskQuestion)(live, id, params);
      return;
    }
    if (method === "cursor/create_plan") {
      const rec = asRecord(params);
      const plan = typeof rec?.plan === "string" ? rec.plan : "";
      if (plan) emitNative({ type: "plan", text: plan });
      await nativeOutputSink(outputWork, () =>
        live.acp.respond(id, { outcome: { outcome: "accepted" } }),
      )();
      return;
    }
    if (isCursorTodoUpdate(method)) {
      nativeOutputSink(outputWork, emitCursorTodoUpdate)(live, params);
      await nativeOutputSink(outputWork, () => live.acp.respond(id, {}))().catch(() => undefined);
      return;
    }
    if (method === "cursor/task") {
      nativeOutputSink(outputWork, handleCursorTask)(live, params);
      await nativeOutputSink(outputWork, () => live.acp.respond(id, {}))().catch(() => undefined);
      return;
    }
    await nativeOutputSink(outputWork, () => live.acp.respond(id, {}))().catch(() => undefined);
  });
}

function isCursorTodoUpdate(method: string): boolean {
  return method === "cursor/update_todos" || method === "_cursor/update_todos";
}

function emitCursorTodoUpdate(live: Live, params: unknown): void {
  const rec = asRecord(params);
  const callId = rec
    ? (stringField(rec, "toolCallId") ?? stringField(rec, "tool_call_id"))
    : undefined;
  if (callId) {
    live.taskListTools.add(callId);
    live.onEvent({ type: "tool.updated", callId, kind: "tasks" });
  }
  const items = taskListFromToolInput("updateTodos", params);
  if (!items) return;
  live.onEvent({
    type: "tasks.updated",
    items,
    ...(rec?.merge === true ? { merge: true } : {}),
  });
}

function handleCursorTask(live: Live, params: unknown): void {
  const task = asRecord(params);
  if (!task) return;
  const callId = stringField(task, "toolCallId") ?? stringField(task, "tool_call_id");
  if (!callId || (!live.promptActive && !live.agentTools.has(callId))) return;

  const agentId = stringField(task, "agentId") ?? stringField(task, "agent_id");
  const durationMs = numberField(task, "durationMs") ?? numberField(task, "duration_ms");
  const background =
    live.backgroundAgentTools.has(callId) || (!!agentId && durationMs === undefined);
  const title = cursorAgentTitle(task, undefined, live.agentTools.get(callId));
  live.agentTools.set(callId, title);
  if (background) live.backgroundAgentTools.add(callId);
  const status = background
    ? "in_progress"
    : (live.toolStatuses.get(callId) ?? (durationMs === undefined ? "in_progress" : "completed"));
  live.toolStatuses.set(callId, status);
  live.onEvent({
    type: "tool.updated",
    callId,
    title,
    kind: "agent",
    status,
    ...(background ? { detail: cursorSubagentDetail(task) } : {}),
    ...(stringField(task, "model") ? { agentModel: stringField(task, "model") } : {}),
  });
  // A completion notification often carries the first useful description.
  const cached = live.subagentRuns.get(callId);
  if (cached) for (const event of cursorSubagentEvents(cached, title)) live.onEvent(event);
  scheduleCursorSubagents(live, 0);
  if (!cursorAgentLabel(title)) queueCursorToolEnrichment(live, callId, "agent");
}

async function handleAskQuestion(live: Live, id: number, params: unknown) {
  return runNativeOutputWork(
    async (outputWork) => {
      const emitNative = nativeOutputSink(outputWork, (event: Parameters<Live["onEvent"]>[0]) =>
        live.onEvent(event),
      );
      const rec = asRecord(params);
      const questions = cursorQuestions(questionsFromUnknown(params));
      const title =
        (typeof rec?.title === "string" && rec.title.trim()) || questionPromptTitle(questions);
      const callId =
        typeof rec?.toolCallId === "string"
          ? rec.toolCallId
          : typeof rec?.tool_call_id === "string"
            ? rec.tool_call_id
            : undefined;
      const event: Extract<HarnessEvent, { type: "question.asked" }> = {
        type: "question.asked",
        requestId: id,
        title,
        questions,
        dismissAction: "skip",
        ...(callId ? { callId } : {}),
      };
      captureNativeOutputWorkEvent(outputWork, event);

      const replyPromise = new Promise<UserQuestionReply>((resolve) => {
        live.questions.set(
          id,
          Object.assign(resolve, {
            event,
            deliver: (reply: UserQuestionReply) =>
              nativeOutputSink(outputWork, () =>
                live.acp.respond(id, cursorAskQuestionResponse(reply, questions)),
              )(),
          }),
        );
      });
      showNextQueuedQuestion(live);
      const reply = await replyPromise;
      live.questions.delete(id);
      emitNative({
        type: "question.resolved",
        requestId: id,
        decision: live.cancelled || live.muteUpdates ? "cancelled" : reply.kind,
        ...(reply.kind === "answered" ? { reply } : {}),
      });
      showNextQueuedQuestion(live);
    },
    { additionalInput: true },
  );
}

async function handlePermission(live: Live, id: number, params: unknown) {
  return runNativeOutputWork(
    async (outputWork) => {
      const emitNative = nativeOutputSink(outputWork, (event: Parameters<Live["onEvent"]>[0]) =>
        live.onEvent(event),
      );
      const overlap = rejectOverlappingApproval(
        live.approvals,
        id,
        nativeOutputSink(outputWork, (onActualWrite: ApprovalActualWriteObserver) =>
          live.acp.respond(id, { outcome: { outcome: "cancelled" } }, onActualWrite),
        ),
      );
      if (overlap) {
        await overlap;
        return;
      }
      const rec = asRecord(params);
      const subject = asRecord(rec?.subject);
      const tool =
        asRecord(rec?.toolCall) ?? asRecord(subject?.toolCall) ?? asRecord(subject) ?? rec ?? {};
      const command = stringField(subject ?? {}, "command");
      const kind = stringField(tool, "kind") ?? stringField(subject ?? {}, "kind");
      const preview = mergeToolPreview(
        extractToolPreview(tool, tool),
        subject ? extractToolPreview(subject, subject) : undefined,
      );
      const title =
        composeToolTitle({
          kind,
          title: toolLabel(tool, subject ?? tool) ?? command ?? stringField(rec ?? {}, "title"),
          command:
            command ?? extractShellCommand(tool.rawInput, tool.raw_input, tool.input, subject),
          skill: extractSkillName(tool.rawInput, tool.raw_input, tool.input, subject),
          path: preview?.path,
          query: preview?.query ?? extractSearchQuery(tool) ?? extractSearchQuery(subject),
          previewKind: preview?.kind,
        }) || "Permission";
      const callId =
        stringField(tool, "toolCallId") ??
        stringField(tool, "tool_call_id") ??
        stringField(rec ?? {}, "toolCallId") ??
        stringField(subject ?? {}, "toolCallId");
      if (callId) {
        emitNative({
          type: "tool.updated",
          callId,
          title,
          kind,
          status: live.toolStatuses.get(callId),
          preview,
        });
        if (preview?.path || preview?.query) {
          live.enrichedTools.add(callId);
          live.pendingToolEnrichments.delete(callId);
        } else if (needsCursorToolEnrichment(kind, title, preview)) {
          nativeOutputSink(outputWork, queueCursorToolEnrichment)(live, callId, kind);
        }
      }

      const options = Array.isArray(rec?.options) ? rec.options : [];
      const optionIds = options
        .map((item) => asRecord(item)?.optionId)
        .filter((value): value is string => typeof value === "string");

      if (live.planning) {
        const normalized = (preview?.kind ?? kind ?? "").toLowerCase();
        const readOnly = normalized === "read" || normalized === "search";
        const optionId = readOnly
          ? pickOption(optionIds, ["allow-once", "allow_once", "allow"])
          : pickOption(optionIds, ["reject-once", "reject_once", "reject-always"]);
        await nativeOutputSink(outputWork, () =>
          live.acp.respond(id, {
            outcome: {
              outcome: "selected",
              optionId: optionId ?? (readOnly ? "allow-once" : "reject-once"),
            },
          }),
        )();
        return;
      }

      const auto = pickAutoOption(live.runtimeMode, kind, optionIds);
      if (auto) {
        await nativeOutputSink(outputWork, () =>
          live.acp.respond(id, {
            outcome: { outcome: "selected", optionId: auto },
          }),
        )();
        return;
      }

      const pending = createPendingApproval((occurrenceId, decision) =>
        emitNative({ type: "approval.resolved", requestId: id, occurrenceId, decision }),
      );
      const { occurrenceId } = pending;
      live.approvals.set(id, pending);
      try {
        emitNative({
          type: "approval.requested",
          requestId: id,
          occurrenceId,
          title,
          kind,
          callId,
          preview,
        });

        const decision = await pending.decision;
        pending.report(decision);
        if (!Array.from(liveByThread.values()).includes(live)) return;

        const optionId =
          decision === "allow"
            ? pickOption(optionIds, ["allow-once", "allow_once", "allow-always", "allow_always"])
            : pickOption(optionIds, ["reject-once", "reject_once", "reject-always"]);

        await nativeOutputSink(outputWork, () => {
          if (!Array.from(liveByThread.values()).includes(live)) return Promise.resolve();
          if (!ownsPendingApproval(live.approvals, id, pending)) {
            pending.report("cancelled");
            return live.acp.respond(
              id,
              { outcome: { outcome: "cancelled" } },
              observePendingApprovalWrite(live.approvals, id, pending),
            );
          }
          return live.acp.respond(
            id,
            {
              outcome: {
                outcome: "selected",
                optionId: optionId ?? (decision === "allow" ? "allow-once" : "reject-once"),
              },
            },
            observePendingApprovalWrite(live.approvals, id, pending),
          );
        })();
      } finally {
        releasePendingApproval(live.approvals, id, pending);
      }
    },
    { additionalInput: true },
  );
}

function handleSessionUpdate(live: Live, params: unknown) {
  const rec = asRecord(params);
  const update = asRecord(rec?.update) ?? rec;
  if (!update) return;
  const emit = (event: HarnessEvent) => {
    for (const routed of live.subagents.route(params, [event])) live.onEvent(routed);
  };
  const kind = String(update.sessionUpdate ?? update.session_update ?? update.type ?? "");

  if (kind === "agent_message_chunk" || kind === "agent_message") {
    // Whole-message arrays contain distinct content blocks; chunks are exact deltas.
    const text = textFromContent(
      update.content ?? update.text,
      kind === "agent_message" ? "\n" : "",
    );
    if (text) emit({ type: "message.delta", text });
    return;
  }
  if (kind === "agent_thought_chunk" || kind === "agent_thought") {
    const text = textFromContent(
      update.content ?? update.text,
      kind === "agent_thought" ? "\n" : "",
    );
    if (text) emit({ type: "reasoning.delta", text });
    return;
  }
  if (kind === "tool_call" || kind === "tool_call_update" || kind === "tool_call_content_chunk") {
    const tool = asRecord(update.toolCall) ?? asRecord(update.tool_call) ?? update;
    const callId = String(
      tool.toolCallId ?? tool.tool_call_id ?? update.toolCallId ?? update.tool_call_id ?? "",
    );
    if (!callId) return;
    const reportedKind = coerceMaybeString(update, "kind") ?? coerceMaybeString(tool, "kind");
    const status = coerceMaybeString(update, "status") ?? coerceMaybeString(tool, "status");
    const rawTitle = toolLabel(update, tool);
    const rawInput =
      update.rawInput ??
      tool.rawInput ??
      update.raw_input ??
      tool.raw_input ??
      update.input ??
      tool.input;
    const agent =
      live.agentTools.has(callId) ||
      isAgentTool(reportedKind, rawTitle) ||
      isCursorAgentInput(rawInput);
    const taskList = live.taskListTools.has(callId) || isCursorTaskListInput(rawInput, rawTitle);
    if (taskList) live.taskListTools.add(callId);
    const toolKind = agent ? "agent" : taskList ? "tasks" : reportedKind;
    const detail = toolDetail(update, tool);
    const preview = extractToolPreview(update, tool);
    const title = agent
      ? cursorAgentTitle(rawInput, rawTitle, live.agentTools.get(callId))
      : composeToolTitle({
          kind: toolKind,
          title: rawTitle,
          command: extractShellCommand(
            update.rawInput,
            tool.rawInput,
            update.raw_input,
            tool.raw_input,
            update.input,
            tool.input,
          ),
          skill: extractSkillName(
            update.rawInput,
            tool.rawInput,
            update.raw_input,
            tool.raw_input,
            update.input,
            tool.input,
          ),
          path: preview?.path,
          query: preview?.query ?? extractSearchQuery(rawInput),
          previewKind: preview?.kind,
        }) || rawTitle;
    if (live.subagents.isChild(params)) {
      // The shared child route decides what is worth keeping on a step.
      emit({
        type: "tool.updated",
        callId,
        title,
        kind: toolKind,
        status,
        detail: toolOutput(update, tool),
        preview,
      });
      return;
    }
    if (agent && title) live.agentTools.set(callId, title);
    const background =
      agent && status === "completed" && cursorToolOutputIsBackground(update, tool);
    if (background) live.backgroundAgentTools.add(callId);
    const displayedStatus = background ? "in_progress" : status;
    if (displayedStatus) live.toolStatuses.set(callId, displayedStatus);
    emit({
      type: "tool.updated",
      callId,
      title,
      kind: toolKind,
      status: displayedStatus,
      ...(agent && stringField(asRecord(rawInput) ?? {}, "model")
        ? { agentModel: stringField(asRecord(rawInput) ?? {}, "model") }
        : {}),
      detail,
      preview,
    });
    if (agent) {
      const cached = live.subagentRuns.get(callId);
      if (cached) for (const event of cursorSubagentEvents(cached, title)) live.onEvent(event);
      scheduleCursorSubagents(live, 0);
    }
    if (needsCursorToolEnrichment(toolKind, title, preview)) {
      queueCursorToolEnrichment(live, callId, toolKind);
    } else if (live.pendingToolEnrichments.has(callId)) {
      live.pendingToolEnrichments.delete(callId);
      live.enrichedTools.add(callId);
    }
  }
}

function isCursorAgentInput(value: unknown): boolean {
  const input = asRecord(value);
  if (!input) return false;
  const name =
    stringField(input, "_toolName") ??
    stringField(input, "toolName") ??
    stringField(input, "tool_name") ??
    stringField(input, "name");
  return !!name && isAgentToolName(name);
}

function isCursorTaskListInput(value: unknown, title: string | undefined): boolean {
  const input = asRecord(value);
  const name = input
    ? (stringField(input, "_toolName") ??
      stringField(input, "toolName") ??
      stringField(input, "tool_name") ??
      stringField(input, "name"))
    : undefined;
  const normalized = name?.replace(/[\s_-]+/g, "").toLowerCase();
  return (!!normalized && isTaskListToolName(normalized)) || /^update todos\b/i.test(title ?? "");
}

function cursorAgentTitle(
  rawInput: unknown,
  rawTitle: string | undefined,
  existing: string | undefined,
): string {
  const input = asRecord(rawInput);
  const description = input ? cursorAgentLabel(stringField(input, "description")) : undefined;
  if (description) return description;
  const name = cursorAgentLabel(existing) ?? cursorAgentLabel(rawTitle);
  if (name) return name;
  const inferred = input ? agentToolTitle(input) : undefined;
  return cursorAgentLabel(inferred) ?? "Subagent";
}

function retireCursorSubagentPolling(live: Live): void {
  if (live.subagentTimer) cancelNativeOutputCallback(live.subagentTimer);
  live.subagentTimer = undefined;
  live.subagentFinalPolls = 0;
  live.subagentGeneration += 1;
}

function scheduleCursorSubagents(live: Live, delay: number): void {
  if (live.muteUpdates || live.subagentTimer || live.subagentRefresh || !live.agentTools.size)
    return;
  live.subagentTimer = scheduleNativeOutputCallback(
    () => {
      live.subagentTimer = undefined;
      return refreshCursorSubagents(live);
    },
    delay,
    { additionalInput: true },
  );
}

function refreshCursorSubagents(live: Live): Promise<void> {
  if (live.subagentRefresh) return live.subagentRefresh;
  if (live.muteUpdates || !live.agentTools.size) return Promise.resolve();
  const generation = live.subagentGeneration;
  const outputWork = captureNativeOutputWork({ additionalInput: true });
  const emitNative = nativeOutputSink(outputWork, (event: HarnessEvent) => live.onEvent(event));
  const job = trackNativeOutputWork(
    (async () => {
      const runs = await withTimeout(
        readStoredCursorSubagentRuns(
          live.acpSessionId,
          [...live.agentTools.keys()].slice(-256),
          live.subagentRevisions,
        ),
        20_000,
        "Cursor subagent refresh timed out",
      ).catch(() => []);
      if (live.muteUpdates || live.subagentGeneration !== generation) return;
      for (const run of runs) {
        if (!live.agentTools.has(run.toolCallId)) continue;
        live.subagentRevisions[run.agentId] = run.revision;
        live.subagentRuns.set(run.toolCallId, run);
        for (const event of cursorSubagentEvents(run, live.agentTools.get(run.toolCallId)))
          emitNative(event);
      }
    })().finally(
      nativeOutputSink(outputWork, () => {
        live.subagentRefresh = undefined;
        if (live.subagentGeneration !== generation) {
          if (live.promptActive) scheduleCursorSubagents(live, 0);
          return;
        }
        if (live.promptActive) scheduleCursorSubagents(live, 1_000);
        else if (live.subagentFinalPolls > 0) {
          live.subagentFinalPolls -= 1;
          scheduleCursorSubagents(live, 500);
        }
      }),
    ),
    outputWork,
  );
  live.subagentRefresh = job;
  return job;
}

function cursorToolOutputIsBackground(
  update: Record<string, unknown>,
  tool: Record<string, unknown>,
): boolean {
  for (const value of [update.rawOutput, tool.rawOutput, update.raw_output, tool.raw_output]) {
    const output = asRecord(value);
    if (output?.isBackground === true || output?.is_background === true) {
      return true;
    }
  }
  return false;
}

function cursorSubagentDetail(task: Record<string, unknown>): string | undefined {
  const type = task.subagentType ?? task.subagent_type;
  if (typeof type === "string" && type && type !== "unspecified") {
    return `${type.replace(/[_-]+/g, " ")} subagent`;
  }
  const custom = asRecord(type)?.custom;
  if (typeof custom === "string" && custom.trim()) {
    return `${custom.trim().replace(/[_-]+/g, " ")} subagent`;
  }
  return undefined;
}

function settleCursorBackgroundAgents(live: Live, status: "completed" | "failed"): void {
  for (const callId of live.backgroundAgentTools) {
    live.toolStatuses.set(callId, status);
    live.onEvent({
      type: "tool.updated",
      callId,
      title: live.agentTools.get(callId),
      kind: "agent",
      status,
      ...(status === "failed" ? { detail: "Subagent failed." } : {}),
    });
  }
  live.backgroundAgentTools.clear();
}

const TOOL_ENRICH_MAX_ATTEMPTS = 20;

function needsCursorToolEnrichment(
  kind: string | undefined,
  title: string | undefined,
  preview: ReturnType<typeof extractToolPreview>,
): boolean {
  const key = (kind ?? "").toLowerCase();
  if (key === "agent") return !cursorAgentLabel(title);
  if (key === "execute" || key === "think" || key === "fetch" || key === "skill") return false;
  if (preview?.path || preview?.query) return false;
  if (key === "read" || key === "search" || key === "edit" || key === "write") {
    return true;
  }
  return !title || isWeakToolTitle(title);
}

function queueCursorToolEnrichment(live: Live, callId: string, kind?: string): void {
  if (live.enrichedTools.has(callId)) return;
  const pending = live.pendingToolEnrichments.get(callId);
  live.pendingToolEnrichments.set(callId, {
    kind: kind ?? pending?.kind,
    attempts: pending?.attempts ?? 0,
  });
  scheduleCursorToolEnrichment(live, 0);
}

function scheduleCursorToolEnrichment(live: Live, delay: number): void {
  if (
    live.muteUpdates ||
    live.toolEnrichmentRunning ||
    live.toolEnrichmentTimer ||
    live.pendingToolEnrichments.size === 0
  ) {
    return;
  }
  live.toolEnrichmentTimer = scheduleNativeOutputCallback(
    () => {
      live.toolEnrichmentTimer = undefined;
      return refreshCursorToolEnrichments(live);
    },
    delay,
    { additionalInput: true },
  );
}

function wakeCursorToolEnrichment(live: Live): void {
  if (live.toolEnrichmentTimer) cancelNativeOutputCallback(live.toolEnrichmentTimer);
  live.toolEnrichmentTimer = undefined;
  scheduleCursorToolEnrichment(live, 0);
}

async function refreshCursorToolEnrichments(live: Live): Promise<void> {
  return runNativeOutputWork(
    async (outputWork) => {
      if (
        live.muteUpdates ||
        live.toolEnrichmentRunning ||
        live.pendingToolEnrichments.size === 0
      ) {
        return;
      }
      live.toolEnrichmentRunning = true;
      const callIds = [...live.pendingToolEnrichments.keys()].slice(0, 256);
      try {
        const storedCalls = await readStoredCursorToolCalls(live.acpSessionId, callIds).catch(
          () => [],
        );
        if (live.muteUpdates) return;

        for (const stored of storedCalls) {
          const pending = live.pendingToolEnrichments.get(stored.toolCallId);
          if (!pending) continue;
          if (nativeOutputSink(outputWork, applyStoredCursorToolCall)(live, stored, pending.kind)) {
            live.pendingToolEnrichments.delete(stored.toolCallId);
          }
        }

        for (const callId of callIds) {
          const pending = live.pendingToolEnrichments.get(callId);
          if (!pending) continue;
          const attempts = pending.attempts + 1;
          if (attempts >= TOOL_ENRICH_MAX_ATTEMPTS) {
            live.pendingToolEnrichments.delete(callId);
          } else {
            live.pendingToolEnrichments.set(callId, { ...pending, attempts });
          }
        }
      } finally {
        live.toolEnrichmentRunning = false;
        nativeOutputSink(outputWork, scheduleCursorToolEnrichment)(
          live,
          nativeOutputSink(outputWork, toolEnrichmentDelay)(live),
        );
      }
    },
    { additionalInput: true },
  );
}

function applyStoredCursorToolCall(
  live: Live,
  stored: StoredCursorToolCall,
  kind?: string,
): boolean {
  const mappedKind = kindFromCursorToolName(stored.toolName, kind);
  const recovered = {
    kind: mappedKind,
    name: stored.toolName,
    rawInput: stored.args,
  };
  const preview = extractToolPreview(recovered, recovered);
  const title =
    mappedKind === "agent"
      ? cursorAgentTitle(stored.args, undefined, live.agentTools.get(stored.toolCallId))
      : composeToolTitle({
          kind: mappedKind,
          title: toolLabel(recovered, recovered) ?? stored.toolName,
          command: extractShellCommand(stored.args),
          skill: extractSkillName(stored.args),
          path: preview?.path,
          query: preview?.query ?? extractSearchQuery(stored.args),
          previewKind: preview?.kind,
        }) || stored.toolName;

  if (
    mappedKind === "agent"
      ? !cursorAgentLabel(title)
      : !preview?.path && !preview?.query && isWeakToolTitle(title)
  ) {
    return false;
  }

  live.enrichedTools.add(stored.toolCallId);
  if (mappedKind === "agent") live.agentTools.set(stored.toolCallId, title);
  live.onEvent({
    type: "tool.updated",
    callId: stored.toolCallId,
    title,
    kind: mappedKind,
    status: live.toolStatuses.get(stored.toolCallId),
    preview,
  });
  const cached = live.subagentRuns.get(stored.toolCallId);
  if (mappedKind === "agent" && cached)
    for (const event of cursorSubagentEvents(cached, title)) live.onEvent(event);
  return true;
}

function toolEnrichmentDelay(live: Live): number {
  let attempts = Number.POSITIVE_INFINITY;
  for (const pending of live.pendingToolEnrichments.values()) {
    attempts = Math.min(attempts, pending.attempts);
  }
  if (attempts < 4) return 100;
  if (attempts < 12) return 300;
  return 1_000;
}

function pickAutoOption(
  runtimeMode: RuntimeMode,
  kind: string | undefined,
  optionIds: string[],
): string | null {
  if (optionIds.length === 0) return null;
  const tool = (kind ?? "").toLowerCase();
  if (runtimeMode === "supervised") return null;
  if (runtimeMode === "auto-accept-edits" && (tool === "execute" || tool === "other")) {
    return null;
  }
  if (runtimeMode === "full-access") {
    return pickOption(optionIds, ["allow-always", "allow_always", "allow-once", "allow_once"]);
  }
  return pickOption(optionIds, ["allow-once", "allow_once", "allow-always", "allow_always"]);
}

function readConfigOptions(raw: unknown): SessionConfigOption[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const rec = asRecord(item);
    const id = String(rec?.id ?? rec?.configId ?? "").trim();
    if (!id) return [];
    return [
      {
        id,
        category: typeof rec?.category === "string" ? rec.category : undefined,
        currentValue:
          typeof rec?.currentValue === "string" || typeof rec?.currentValue === "boolean"
            ? rec.currentValue
            : undefined,
      },
    ];
  });
}

function extractModelConfigId(setup: SessionSetupResult | undefined): string {
  const model = readConfigOptions(setup?.configOptions).find(
    (option) => option.category === "model" || option.id === "model",
  );
  return model?.id ?? "model";
}

function resolveSettingConfigId(
  options: SessionConfigOption[],
  settingId: string,
): string | undefined {
  const needle = settingId.trim().toLowerCase();
  const exact = options.find((option) => option.id.toLowerCase() === needle);
  if (exact) return exact.id;
  if (needle === "effort" || needle === "reasoning") {
    return options.find(
      (option) =>
        option.id === "effort" ||
        option.id === "reasoning" ||
        (option.category === "thought_level" && option.id !== "thinking"),
    )?.id;
  }
  if (needle === "fast" || needle === "fastmode") {
    return options.find(
      (option) => option.id === "fast" || option.id.toLowerCase().includes("fast"),
    )?.id;
  }
  if (needle === "thinking") {
    return options.find((option) => option.id === "thinking")?.id;
  }
  if (needle === "context" || needle === "contextwindow") {
    return options.find((option) => option.id === "context" || option.id === "context_size")?.id;
  }
  return undefined;
}

function toolLabel(
  update: Record<string, unknown>,
  tool: Record<string, unknown>,
): string | undefined {
  const kind = stringField(update, "kind") ?? stringField(tool, "kind");
  const named =
    humanField(update, "title") ??
    humanField(tool, "title") ??
    humanField(update, "name") ??
    humanField(tool, "name") ??
    humanField(update, "toolName") ??
    humanField(tool, "toolName") ??
    humanField(update, "tool_name") ??
    humanField(tool, "tool_name") ??
    metaLabel(update._meta ?? tool._meta);
  const fromInput = inputLabel(
    update.rawInput ??
      tool.rawInput ??
      update.raw_input ??
      tool.raw_input ??
      update.input ??
      tool.input,
  );
  const fromLocation =
    locationLabel(update.locations ?? tool.locations) ??
    contentPath(update.content ?? tool.content);

  if (named && !isWeakName(named)) return named;
  if (fromInput) return fromInput;
  if (fromLocation) return fromLocation;
  if (named) return named;
  return kindTitle(kind);
}

/**
 * What the call produced. A step that opens an error control wants the reason
 * it failed, and the request it was making is already its title, so the input
 * fallback below belongs to a top-level row and not to this.
 */
function toolOutput(
  update: Record<string, unknown>,
  tool: Record<string, unknown>,
): string | undefined {
  const content = textFromContent(update.content, "\n") || textFromContent(tool.content, "\n");
  if (content.trim()) return capToolDetail(content);
  const output = update.rawOutput ?? tool.rawOutput;
  if (typeof output === "string" && output.trim()) return capToolDetail(output);
  const outputText = textFromContent(output);
  if (outputText.trim()) return capToolDetail(outputText);
  return undefined;
}

function toolDetail(
  update: Record<string, unknown>,
  tool: Record<string, unknown>,
): string | undefined {
  return (
    toolOutput(update, tool) ??
    inputLabel(update.rawInput ?? tool.rawInput ?? update.input ?? tool.input)
  );
}

const MAX_TOOL_DETAIL_CHARS = 8_000;

function capToolDetail(value: string): string {
  return trimAndCapText(value, MAX_TOOL_DETAIL_CHARS);
}

function inputLabel(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) {
    const text = value.trim();
    if (looksLikeCallId(text)) return undefined;
    if (text.startsWith("{") || text.startsWith("[")) {
      try {
        return inputLabel(JSON.parse(text));
      } catch {
        return text;
      }
    }
    return text;
  }
  const raw = asRecord(value);
  if (!raw) return undefined;

  const command = stringField(raw, "command");
  if (command) return command;

  const from = stringField(raw, "old_path") ?? stringField(raw, "from");
  const to =
    stringField(raw, "new_path") ?? stringField(raw, "to") ?? stringField(raw, "destination");
  if (from && to) return `${shortPath(from)} → ${shortPath(to)}`;

  const path =
    stringField(raw, "path") ??
    stringField(raw, "filePath") ??
    stringField(raw, "file_path") ??
    stringField(raw, "targetFile") ??
    stringField(raw, "target_file") ??
    stringField(raw, "relative_workspace_path") ??
    stringField(raw, "uri") ??
    stringField(raw, "url");
  if (path) return shortPath(path);

  const query =
    stringField(raw, "query") ??
    stringField(raw, "pattern") ??
    stringField(raw, "glob") ??
    stringField(raw, "glob_pattern") ??
    stringField(raw, "globPattern") ??
    stringField(raw, "search_term") ??
    stringField(raw, "searchTerm");
  const name = humanField(raw, "name") ?? humanField(raw, "toolName");
  if (name && query) return `${name} ${query}`;
  if (query) return query;

  const nested = inputLabel(raw.arguments ?? raw.args ?? raw.input ?? raw.params);
  if (name && nested) return `${name} ${nested}`;
  if (nested) return nested;
  if (name) return name;
  return firstStringArg(raw);
}

function firstStringArg(raw: Record<string, unknown>): string | undefined {
  for (const [key, value] of Object.entries(raw)) {
    if (key === "name" || key === "toolName" || key === "kind" || key === "type") {
      continue;
    }
    if (typeof value === "string" && value.trim() && !looksLikeCallId(value)) {
      const text = value.trim();
      if (text.length <= 200) return text;
    }
  }
  return undefined;
}

function contentPath(content: unknown): string | undefined {
  if (!Array.isArray(content)) {
    const rec = asRecord(content);
    const path = rec && stringField(rec, "path");
    return path ? shortPath(path) : undefined;
  }
  for (const item of content) {
    const rec = asRecord(item);
    const path = rec && (stringField(rec, "path") ?? contentPath(rec.content ?? rec.diff));
    if (path) return path;
  }
  return undefined;
}

function locationLabel(locations: unknown): string | undefined {
  if (!Array.isArray(locations)) return undefined;
  for (const item of locations) {
    const rec = asRecord(item);
    const path =
      rec && (stringField(rec, "path") ?? stringField(rec, "uri") ?? stringField(rec, "file"));
    if (path) return shortPath(path);
  }
  return undefined;
}

function metaLabel(meta: unknown): string | undefined {
  const rec = asRecord(meta);
  if (!rec) return undefined;
  return humanField(rec, "toolName") ?? humanField(rec, "name") ?? humanField(rec, "displayName");
}

function kindTitle(kind: string | undefined): string | undefined {
  const key = kind?.trim().toLowerCase() ?? "";
  if (!key || key === "other") return undefined;
  return knownToolKindTitle(key) ?? key.replace(/^_/, "").replace(/[_-]+/g, " ");
}

function isWeakName(value: string): boolean {
  return isWeakToolTitle(value);
}

function shortPath(path: string): string {
  if (/\s/.test(path)) return path;
  const parts = path.split(/[/\\]/).filter(Boolean);
  if (parts.length <= 2) return parts.join("/") || path;
  return parts.slice(-2).join("/");
}

function coerceMaybeString(rec: Record<string, unknown>, key: string): string | undefined {
  return stringField(rec, key);
}

export function __cursorTestReset(): void {
  for (const live of liveByThread.values()) {
    retireCursorSubagentPolling(live);
    if (live.toolEnrichmentTimer) cancelNativeOutputCallback(live.toolEnrichmentTimer);
    live.muteUpdates = true;
  }
  liveByThread.clear();
  resumeByThread.clear();
  turnsByThread.clear();
  sourceEpochByThread.clear();
}

function textFromContent(content: unknown, separator = ""): string {
  return sharedTextFromContent(content, separator, true);
}
