import { readableHarnessError } from "./readableError";
import { applyBackgroundUpdate, withoutBackgroundWait } from "./backgroundWait";
import { keepHeadAndTail, trimAndCapText } from "../../../shared/lib/cappedText";
import {
  approvalOccurrenceForEvent,
  isApprovalOccurrenceId,
} from "../../../shared/model/approvalOccurrence";
import {
  toolInlineVisual,
  mcpAppRefFromResult,
} from "../../../features/sessions/model/inlineVisual";
import { hasReadableText } from "../../../features/sessions/model/transcriptActivity";
import { executionUserIndex } from "../../../features/sessions/model/executionTurn";
import { boundedToolPreview } from "../../../features/sessions/model/toolInspection";
import { sameSearchSources } from "../../../shared/model/searchSources";
import { knownToolKindTitle } from "../../../shared/lib/toolKindTitles";
import { looksLikeCallId as isCallId } from "../../../shared/lib/records";
import type {
  AgentRunMeta,
  AgentStep,
  Attachment,
  Block,
  Session,
  TaskListItem,
  ToolFileChange,
  ToolPreview,
  WorkflowAgentParent,
} from "../../../features/sessions/model/session";
import {
  dropContextWindow,
  applyContextReading,
} from "../../../features/sessions/model/contextUsage";
import {
  mergeSessionUsage,
  resetProcessCounters,
} from "../../../features/sessions/model/sessionUsage";
import { displayPath } from "../../../shared/lib/paths";
import {
  composeToolTitle,
  isAgentTool,
  isFileTool,
  isWeakToolTitle,
  mergeToolPreview,
  stubFilePreview,
  summarizeFileChanges,
} from "./preview";
import {
  AGENT_PROMPT_CHARS,
  budgetStepOutputs,
  capHeadTail,
  capStepOutput,
} from "../../../features/sessions/model/agentOutput";
import { MAX_TOOL_DETAIL_CHARS } from "./toolDetailLimits";
import {
  onlyRunningToolOutputChanged,
  registerStreamingBlockUpdate,
  registerStreamingTextUpdate,
} from "../../../features/sessions/model/stableBlocks";
import { registerBlockChanges } from "../../../features/sessions/model/blockChanges";
import { taskListText } from "../../../features/sessions/model/taskList";
import { isReviewablePlan } from "../../../features/sessions/model/plan";
import { modelBelongsToHarness, resolveModel } from "../../../features/sessions/model/models";
import { humanizeModelId } from "../../../shared/model/modelNameFromId";
import {
  queuedModelTarget,
  sameQueuedModelTarget,
} from "../../../features/sessions/model/messageQueue";
import { loadAgentDefault } from "../../../features/settings/model/agentDefaultsStore";
import { selectedAnswerLabels } from "../../../features/sessions/model/userQuestion";
import type { HarnessEvent } from "./types";
import {
  compactingText,
  COMPACTION_STATUS_KEY,
  isRunningCompaction,
} from "../../../features/sessions/model/compactionStatus";

/** Start timing only once the provider accepts or produces this turn. */
function startProviderDuration(session: Session): Session {
  if (!session.busy) return session;
  const index = executionUserIndex(session.blocks);
  if (index < 0 || session.blocks[index].startedAt != null) return session;
  const blocks = session.blocks.slice();
  blocks[index] = { ...blocks[index], startedAt: Date.now() };
  return { ...session, blocks };
}

/** Apply one delivery batch without copying the transcript for every token. */
export function applyHarnessEvents(session: Session, events: readonly HarnessEvent[]): Session {
  let next = session;
  for (let index = 0; index < events.length; index++) {
    const event = events[index];
    if (event.type === "tool.updated") {
      // Command output arrives as one update per chunk, each carrying the whole
      // tail so far; only the last chunk of a run in this batch changes the result.
      while (index + 1 < events.length && isSupersededToolUpdate(event, events[index + 1])) {
        index++;
      }
      next = applyHarnessEvent(next, events[index]);
      continue;
    }
    if (event.type !== "message.delta" && event.type !== "reasoning.delta") {
      next = applyHarnessEvent(next, event);
      continue;
    }
    next = startProviderDuration(next);
    const texts = [event.text];
    while (index + 1 < events.length) {
      const following = events[index + 1];
      if (following.type !== event.type) break;
      texts.push(following.text);
      index++;
    }
    if (next.retryMessage) next = { ...next, retryMessage: undefined };
    next = patchStreaming(
      next,
      event.type === "message.delta" ? "assistant" : "reasoning",
      texts,
      true,
    );
  }
  return next;
}

type ToolUpdatedEvent = Extract<HarnessEvent, { type: "tool.updated" }>;

/**
 * True when `following` repeats `event` for the same call and only replaces its
 * output, so applying `event` first changes nothing the second update would not.
 * Output travels in `detail` or in the preview's `output` (a polled command); every
 * other preview field must be equal by value, since providers rebuild the preview
 * object on each update. An output `event` carries survives only when `following`
 * replaces it: the reducer keeps an earlier output for an empty one.
 */
export function isSupersededToolUpdate(event: ToolUpdatedEvent, following: HarnessEvent): boolean {
  return (
    following.type === "tool.updated" &&
    !!event.callId &&
    following.callId === event.callId &&
    (following.detail !== undefined || !!following.preview?.output) &&
    (!event.detail || !!following.detail) &&
    (!event.preview?.output || !!following.preview?.output) &&
    following.title === event.title &&
    following.kind === event.kind &&
    following.status === event.status &&
    Boolean(following.background) === Boolean(event.background) &&
    samePreviewExceptOutput(following.preview, event.preview) &&
    following.agentModel === event.agentModel &&
    following.agentPrompt === event.agentPrompt &&
    following.workflow?.callId === event.workflow?.callId &&
    following.workflow?.phase === event.workflow?.phase &&
    !event.fileChanges &&
    !following.fileChanges &&
    !event.paths &&
    !following.paths &&
    (following.status === undefined ||
      (following.status !== "completed" &&
        following.status !== "failed" &&
        following.status !== "stopped"))
  );
}

/** Equal by value in every field the reducer keeps, apart from the live `output`. */
function samePreviewExceptOutput(a?: ToolPreview, b?: ToolPreview): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.actionTitle === b.actionTitle &&
    samePreviewLines(a.lines, b.lines) &&
    samePreview(
      { ...a, output: undefined, lines: undefined },
      { ...b, output: undefined, lines: undefined },
    )
  );
}

function samePreviewLines(a?: ToolPreview["lines"], b?: ToolPreview["lines"]): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every(
    (line, index) =>
      line.number === b[index].number && line.kind === b[index].kind && line.text === b[index].text,
  );
}

/** `preview` after the reducer merged it into the call's earlier one, without its output. */
function previewBaseline(
  preview: ToolPreview | undefined,
  earlier: ToolPreview | undefined,
): ToolPreview | undefined {
  const merged = preview ? mergeToolPreview(preview, earlier) : earlier;
  if (merged?.output === undefined) return merged;
  const { output: _output, ...rest } = merged;
  return rest;
}

/**
 * True when `event` only replaces the output of the running call whose current tool fields
 * `baseline` holds: `isSupersededToolUpdate` against that state, where a field the update
 * leaves out keeps its earlier value and a preview merges into the earlier one, as the
 * reducer applies them. Live output of this kind is not persisted by the Host.
 */
export function isToolOutputOnlyUpdate(
  baseline: ToolUpdatedEvent | undefined,
  event: HarnessEvent,
): event is ToolUpdatedEvent {
  return (
    !!baseline &&
    event.type === "tool.updated" &&
    isSupersededToolUpdate(baseline, {
      ...event,
      title: event.title ?? baseline.title,
      kind: event.kind ?? baseline.kind,
      status: event.status ?? baseline.status,
      background: event.background ?? baseline.background,
      // The baseline holds no output, so the merge keeps exactly the update's own.
      preview: event.preview ? mergeToolPreview(event.preview, baseline.preview) : baseline.preview,
      agentModel: event.agentModel ?? baseline.agentModel,
      agentPrompt: event.agentPrompt ?? baseline.agentPrompt,
      workflow: event.workflow ?? baseline.workflow,
    })
  );
}

/**
 * The tool fields of `event`'s call after it applied, for `isToolOutputOnlyUpdate`; undefined
 * once the call ended or when `event` does not describe a call. Never holds output.
 */
export function nextToolBaseline(
  baseline: ToolUpdatedEvent | undefined,
  event: Extract<HarnessEvent, { type: "tool.started" | "tool.updated" }>,
): ToolUpdatedEvent | undefined {
  if (!event.callId) return undefined;
  if (
    event.type === "tool.updated" &&
    (event.status === "completed" ||
      event.status === "failed" ||
      event.status === "stopped" ||
      event.status === "interrupted")
  )
    return undefined;
  return {
    type: "tool.updated",
    callId: event.callId,
    title: event.title ?? baseline?.title,
    kind: event.kind ?? baseline?.kind,
    status: event.status ?? baseline?.status,
    ...(event.background || baseline?.background ? { background: true } : {}),
    preview: previewBaseline(event.preview, baseline?.preview),
    agentModel: event.agentModel ?? baseline?.agentModel,
    agentPrompt: event.agentPrompt ?? baseline?.agentPrompt,
    workflow: event.workflow ?? baseline?.workflow,
    ...(event.fileChanges || baseline?.fileChanges
      ? { fileChanges: event.fileChanges ?? baseline?.fileChanges }
      : {}),
    ...(event.paths || baseline?.paths ? { paths: event.paths ?? baseline?.paths } : {}),
  };
}

export type ApplyHarnessEventOptions = {
  /** The desktop's "Resume at reset" setting, for callers that cannot read it. */
  resumeAtReset?: boolean;
};

export function applyHarnessEvent(
  session: Session,
  event: HarnessEvent,
  options: ApplyHarnessEventOptions = {},
): Session {
  if (
    session.retryMessage &&
    [
      "message.delta",
      "reasoning.delta",
      "tool.started",
      "tool.updated",
      "session.started",
      "session.error",
      "turn.started",
      "question.asked",
      "approval.requested",
      "image.generationStarted",
      "image.generated",
    ].includes(event.type)
  ) {
    session = { ...session, retryMessage: undefined };
  }
  if (
    [
      "turn.started",
      "message.delta",
      "reasoning.delta",
      "tool.started",
      "approval.requested",
      "question.asked",
      "image.generationStarted",
      "image.generated",
    ].includes(event.type)
  )
    session = startProviderDuration(session);
  switch (event.type) {
    case "message.delta":
      return patchStreaming(session, "assistant", event.text, true);
    case "message.completed":
      return finishRole(session, "assistant");
    case "image.generationStarted":
    case "image.generationEnded":
      return applyImageEvent(session, event);
    case "image.generated":
      if (!("path" in event)) return session;
      return applyImageEvent(session, event);
    case "reasoning.delta":
      return patchStreaming(session, "reasoning", event.text, true);
    case "reasoning.completed":
      return finishRole(session, "reasoning");
    case "tool.started":
      return upsertTool(session, {
        callId: event.callId,
        title: event.title,
        kind: event.kind,
        status: event.status,
        preview: event.preview,
        streaming: true,
        agentModel: event.agentModel,
        agentPrompt: event.agentPrompt,
        workflow: event.workflow,
        ...(event.background ? { background: true } : {}),
      });
    case "tool.updated":
      return upsertTool(session, {
        callId: event.callId,
        title: event.title,
        kind: event.kind,
        status: event.status,
        detail: event.detail,
        ...(event.detailTruncated ? { detailTruncated: true } : {}),
        ...((event.status === "completed" || event.status === "success") &&
        (event.fileChanges || event.paths)
          ? { fileChanges: summarizeFileChanges(event.fileChanges ?? [], event.paths) }
          : {}),
        preview: event.preview,
        streaming:
          event.status !== "completed" &&
          event.status !== "success" &&
          event.status !== "failed" &&
          event.status !== "stopped" &&
          event.status !== "interrupted",
        agentModel: event.agentModel,
        agentPrompt: event.agentPrompt,
        workflow: event.workflow,
        ...(event.background ? { background: true } : {}),
      });
    case "agent.step":
      return recordAgentStep(session, event);
    case "agent.context":
      return recordAgentContext(session, event);
    case "agent.address":
      return recordAgentAddress(session, event);
    case "approval.requested":
      return attachApproval(session, event);
    case "approval.resolved": {
      // An unidentified legacy event can resolve only one current pending request;
      // never rewrite older decided blocks when a provider reuses its numeric ID.
      if (event.occurrenceId !== undefined && !isApprovalOccurrenceId(event.occurrenceId))
        throw new Error("Invalid approval occurrence identity");
      const pending = session.blocks.filter(
        (block) =>
          block.approval?.requestId === event.requestId &&
          (event.occurrenceId !== undefined
            ? block.approval.occurrenceId === event.occurrenceId
            : !block.approval.decided),
      );
      if (pending.length !== 1) return session;
      const changed: Block[] = [];
      const blocks = session.blocks.map((block) => {
        if (
          block.approval?.requestId !== event.requestId ||
          (event.occurrenceId !== undefined
            ? block.approval.occurrenceId !== event.occurrenceId
            : block !== pending[0]) ||
          block.approval.decided === event.decision
        )
          return block;
        const next = { ...block, approval: { ...block.approval, decided: event.decision } };
        changed.push(next);
        return next;
      });
      if (changed.length === 0) return session;
      registerBlockChanges(session.blocks, blocks, changed);
      return { ...session, blocks };
    }
    case "question.asked":
      return {
        ...session,
        pendingQuestion: {
          requestId: event.requestId,
          ...(event.occurrenceId ? { occurrenceId: event.occurrenceId } : {}),
          questions: event.questions,
          ...(event.behavior ? { behavior: event.behavior } : {}),
          ...(event.dismissAction ? { dismissAction: event.dismissAction } : {}),
          ...(event.providerTurnId ? { providerTurnId: event.providerTurnId } : {}),
          ...(event.callId ? { callId: event.callId } : {}),
          ...(event.title ? { title: event.title } : {}),
          ...(event.autoResolveAt != null ? { autoResolveAt: event.autoResolveAt } : {}),
        },
      };
    case "question.updated": {
      const pending =
        session.pendingQuestion?.requestId === event.requestId
          ? session.pendingQuestion
          : session.submittedQuestions?.find((question) => question.requestId === event.requestId);
      if (!pending) return session;
      const updated = {
        ...pending,
        // A delivery-only update must not remove the provider's deadline.
        ...("autoResolveAt" in event ? { autoResolveAt: event.autoResolveAt } : {}),
        ...(event.delivery ? { delivery: event.delivery, error: event.error } : {}),
        ...("error" in event ? { error: event.error } : {}),
      };
      const submitted = session.submittedQuestions ?? [];
      const retain =
        event.delivery === "queued" ||
        submitted.some((question) => question.requestId === event.requestId);
      return {
        ...session,
        ...(session.pendingQuestion?.requestId === event.requestId
          ? { pendingQuestion: updated }
          : {}),
        ...(retain
          ? {
              submittedQuestions: [
                ...submitted.filter((question) => question.requestId !== event.requestId),
                updated,
              ],
            }
          : {}),
      };
    }
    case "question.resolved": {
      const pending =
        session.pendingQuestion?.requestId === event.requestId
          ? session.pendingQuestion
          : session.submittedQuestions?.find((question) => question.requestId === event.requestId);
      if (!pending) return session;
      // Automatic transport retirement cannot establish whether an earlier write arrived.
      // Explicit owner Stop and new turns clear these held records separately.
      if (event.decision === "cancelled" && pending.delivery === "unknown") return session;
      const reply = event.decision === "answered" ? event.reply : undefined;
      const questionAnswers = reply
        ? pending.questions.flatMap((question) => {
            const labels = selectedAnswerLabels(question, reply);
            return labels.length ? [{ prompt: question.prompt, answers: labels }] : [];
          })
        : [];
      const text = questionAnswers
        .map(({ prompt, answers }) => `${prompt}\n${answers.join("\n")}`)
        .join("\n\n");
      const remaining = session.submittedQuestions?.filter(
        (question) => question.requestId !== event.requestId,
      );
      const next = {
        ...session,
        ...(session.pendingQuestion?.requestId === event.requestId
          ? { pendingQuestion: undefined }
          : {}),
        ...(session.submittedQuestions
          ? { submittedQuestions: remaining?.length ? remaining : undefined }
          : {}),
      };
      // Keep the running turn and its streaming blocks intact. This answer is
      // a mid-turn user message, not a newly submitted turn.
      if (!text) return next;
      const answered = appendSteerUser(next, text);
      answered.blocks[answered.blocks.length - 1] = {
        ...answered.blocks[answered.blocks.length - 1],
        questionAnswers,
        ...(pending.answeredByAgent ? { agentText: true as const } : {}),
        ...(reply?.attachments ? { attachments: Object.values(reply.attachments).flat() } : {}),
      };
      return { ...answered, busy: session.busy };
    }
    case "context.compacted":
    case "context":
      return applyContextReading(session, event);
    case "usage": {
      const usage = mergeSessionUsage(session.usage, event);
      const previous = session.usage;
      if (
        previous &&
        previous.costUsd === usage.costUsd &&
        previous.apiMs === usage.apiMs &&
        previous.lastProcessCostUsd === usage.lastProcessCostUsd &&
        previous.lastProcessApiMs === usage.lastProcessApiMs
      )
        return session;
      return { ...session, usage };
    }
    case "session.started":
      return session.usage ? { ...session, usage: resetProcessCounters(session.usage) } : session;
    case "turn.metrics":
      return mergeTurnMetrics(session, event);
    case "turn.model":
      return nameTurnModel(session, event.model);
    case "tasks.updated":
      return upsertTaskList(session, event);
    case "background.updated":
      return applyBackgroundUpdate(session, event);
    case "plan":
      return upsertPlan(session, event);
    case "session.error":
      return appendBlock(failStreaming(session), {
        id: crypto.randomUUID(),
        role: "system",
        text: readableHarnessError(event.message),
        notice: "error",
      });
    case "session.ended": {
      // The provider process is gone: a card whose delivery is unconfirmed can
      // never be confirmed, so drop it instead of holding it forever.
      const held = session.pendingQuestion?.delivery === "unknown";
      const submitted = session.submittedQuestions?.filter((q) => q.delivery !== "unknown");
      if (!held && submitted?.length === session.submittedQuestions?.length) return session;
      return {
        ...session,
        ...(held ? { pendingQuestion: undefined } : {}),
        ...(session.submittedQuestions
          ? { submittedQuestions: submitted?.length ? submitted : undefined }
          : {}),
      };
    }
    case "session.goalChanged": {
      if (session.harness !== "codex" || session.providerSessionId !== event.providerSessionId)
        return session;
      if (event.goal && event.goal.providerSessionId !== event.providerSessionId) return session;
      return { ...session, providerGoal: event.goal ?? undefined };
    }
    case "session.providerBound": {
      const running = session.busy ? session.runningModelTarget : undefined;
      if (running && running.harness !== session.harness) {
        const source = session.pendingSwitch;
        if (
          source?.from !== running.harness ||
          source.fromProviderSessionId === event.providerSessionId
        )
          return session;
        return {
          ...session,
          pendingSwitch: { ...source, fromProviderSessionId: event.providerSessionId },
        };
      }
      return session.providerSessionId === event.providerSessionId
        ? session
        : { ...session, providerSessionId: event.providerSessionId };
    }
    case "turn.started": {
      const index = lastMatchingBlock(session.blocks, (block) => block.role === "user");
      if (index < 0) return session;
      const block = session.blocks[index];
      if (!event.providerTurnId || block.providerTurnId === event.providerTurnId) return session;
      const blocks = session.blocks.slice();
      blocks[index] = { ...block, providerTurnId: event.providerTurnId };
      return { ...session, blocks };
    }
    case "session.configChanged": {
      const running = session.busy ? session.runningModelTarget : undefined;
      const receiver = running ?? queuedModelTarget(session);
      // Settings still apply when only the model is foreign; ignore just that.
      let eventModel = event.model;
      if (eventModel && !modelBelongsToHarness(receiver.harness, eventModel)) {
        console.warn(`[harness] ignoring foreign model "${eventModel}" for "${receiver.harness}"`);
        eventModel = undefined;
        if (!event.modelSettings) return session;
      }
      const updated = {
        ...receiver,
        model: eventModel ?? receiver.model,
        modelSettings: { ...receiver.modelSettings, ...event.modelSettings },
      };
      // The picker can select the next target while this turn is still active.
      // Runtime updates belong to that active target, not to the unsent choice.
      if (running && !sameQueuedModelTarget(running, queuedModelTarget(session)))
        return sameQueuedModelTarget(running, updated)
          ? session
          : { ...session, runningModelTarget: updated };
      if (
        (!eventModel || eventModel === session.model) &&
        (!event.modelSettings ||
          (session.modelSettings &&
            Object.entries(event.modelSettings).every(
              ([key, value]) => session.modelSettings?.[key] === value,
            )))
      )
        return session;
      return {
        ...session,
        ...(running ? { runningModelTarget: updated } : {}),
        ...(eventModel ? { model: eventModel } : {}),
        ...(eventModel && eventModel !== session.model
          ? { context: dropContextWindow(session.context) }
          : {}),
        ...(event.modelSettings
          ? {
              modelSettings: {
                ...session.modelSettings,
                ...event.modelSettings,
              },
            }
          : {}),
      };
    }
    case "status":
      if (event.key === COMPACTION_STATUS_KEY) return applyCompactionStatus(session, event);
      if (event.key === "provider-retry")
        return session.retryMessage === event.text && session.retryAt === event.retryAt
          ? session
          : { ...session, retryMessage: event.text, retryAt: event.retryAt };
      if (/^(?:Retrying\b|Reconnecting\b)/i.test(event.text.trim())) {
        session = { ...session, retryMessage: event.text, retryAt: event.retryAt };
      }
      return event.key
        ? upsertKeyedStatus(session, event.key, event.text)
        : appendStatus(session, event.text, event.notice);
    case "usage.limited":
      return {
        ...session,
        usageLimit: {
          ...(event.resetsAt != null ? { resetsAt: event.resetsAt } : {}),
          ...(event.reason ? { reason: event.reason } : {}),
          // Armed even before the reset time is known; a later lookup fills it in.
          // A repeated limit event keeps the choice already made for this one.
          resumeAtReset:
            event.reason === "model-credits"
              ? false
              : (session.usageLimit?.resumeAtReset ??
                options.resumeAtReset ??
                loadAgentDefault("resumeAtReset")),
        },
      };
    case "interjection":
      // A visible boundary the user must not miss, so unlike status it never
      // deduplicates and never reads as turn lifecycle.
      return appendBlock(session, {
        id: crypto.randomUUID(),
        role: "system",
        text: event.text,
        interjection: {
          customType: event.customType,
          ...(event.severity ? { severity: event.severity } : {}),
        },
      });
    default:
      return session;
  }
}

function mergeTurnMetrics(
  session: Session,
  event: Extract<HarnessEvent, { type: "turn.metrics" }>,
): Session {
  let userIndex = -1;
  for (let index = session.blocks.length - 1; index >= 0; index -= 1) {
    if (session.blocks[index].role === "user") {
      userIndex = index;
      break;
    }
  }
  if (userIndex < 0) return session;
  // Clarification replies and steers continue the same provider turn. Its
  // cumulative metrics belong to the root, independently of reply authorship.
  const continuation = session.blocks[userIndex].continuationOf;
  if (continuation) {
    const owner = session.blocks.findIndex(
      (block) => block.id === continuation && block.role === "user" && !block.continuationOf,
    );
    if (owner < 0) return session;
    userIndex = owner;
  }

  const current = session.blocks[userIndex];
  const metrics = {
    ...(current.turnMetrics ?? {}),
    ...(event.inputTokens != null ? { inputTokens: event.inputTokens } : {}),
    ...(event.outputTokens != null ? { outputTokens: event.outputTokens } : {}),
    ...(event.cacheReadTokens != null ? { cacheReadTokens: event.cacheReadTokens } : {}),
    ...(event.cacheWriteTokens != null ? { cacheWriteTokens: event.cacheWriteTokens } : {}),
    ...(event.cacheHitPercent != null ? { cacheHitPercent: event.cacheHitPercent } : {}),
  };
  const blocks = session.blocks.slice();
  blocks[userIndex] = { ...current, turnMetrics: metrics };
  return { ...session, blocks };
}

/**
 * Names the turn after the Claude model that answers it. The name saved at the start has no
 * version when the model list was not loaded yet, and is wrong when another model stands in.
 * Only the name changes: usage and retry read the id, which stays the chosen one.
 */
function nameTurnModel(session: Session, model: string): Session {
  // `<synthetic>` replies and other vendors' ids keep the name from the catalog.
  if (!/^claude-.*\d/i.test(model)) return session;
  const withoutVendor = (name: string) => name.replace(/^Claude /, "");
  const served = withoutVendor(humanizeModelId(model));
  const root = session.blocks[executionUserIndex(session.blocks)];
  if (!root) return session;
  let changed = false;
  const blocks = session.blocks.map((block) => {
    const current = block.turnModel;
    if (!current || (block.id !== root.id && block.continuationOf !== root.id)) return block;
    const name = withoutVendor(current.name);
    // A longer name of the same model says more: `Opus 5.6 (1M context)`.
    if (name === served || name.startsWith(`${served} `)) return block;
    changed = true;
    return { ...block, turnModel: { ...current, name: served } };
  });
  return changed ? { ...session, blocks } : session;
}

function upsertPlan(session: Session, event: Extract<HarnessEvent, { type: "plan" }>): Session {
  const key = event.key?.trim() || undefined;
  const lastUser = executionUserIndex(session.blocks);
  const existing = lastMatchingBlock(session.blocks, (block, index) => {
    if (block.role !== "plan") return false;
    if (key) {
      return block.plan?.key === key || (!block.plan?.key && index > lastUser);
    }
    return index > lastUser;
  });
  const streaming = event.streaming ?? false;

  if (existing >= 0) {
    const current = session.blocks[existing];
    const text = event.append ? current.text + event.text : event.text || current.text;
    const blocks = session.blocks.slice();
    blocks[existing] = {
      ...current,
      text,
      streaming,
      plan: {
        ...(current.plan ?? { status: streaming ? "streaming" : "ready" }),
        ...(key ? { key } : {}),
        status: streaming ? "streaming" : "ready",
        ...(!streaming && text ? { originalText: text, edited: false } : {}),
      },
    };
    return { ...session, blocks };
  }

  if (!event.text) return session;
  return appendBlock(session, {
    id: crypto.randomUUID(),
    role: "plan",
    text: event.text,
    streaming,
    plan: {
      ...(key ? { key } : {}),
      status: streaming ? "streaming" : "ready",
      ...(!streaming ? { originalText: event.text } : {}),
    },
  });
}

function upsertTaskList(
  session: Session,
  event: Extract<HarnessEvent, { type: "tasks.updated" }>,
): Session {
  const key = event.key?.trim() || undefined;
  const lastUser = executionUserIndex(session.blocks);
  const existing = lastMatchingBlock(session.blocks, (block, index) => {
    if (block.role !== "tasks") return false;
    if (key) {
      if (block.taskList?.key !== key) return false;
      // A list from another provider conversation stays as history.
      return (
        !event.providerSessionId || block.taskList?.providerSessionId === event.providerSessionId
      );
    }
    return index > lastUser;
  });
  const previousItems = existing >= 0 ? session.blocks[existing].taskList?.items : undefined;
  const items = previousItems
    ? event.merge
      ? mergeTaskListItems(previousItems, event.items)
      : event.authoritative
        ? event.items
        : preserveTaskListLabels(previousItems, event.items)
    : event.items;

  if (items.length === 0) {
    if (existing < 0) return session;
    return {
      ...session,
      blocks: session.blocks.filter((_, index) => index !== existing),
    };
  }

  const taskList = {
    ...(key ? { key } : {}),
    ...(event.providerSessionId ? { providerSessionId: event.providerSessionId } : {}),
    ...(event.explanation?.trim() ? { explanation: event.explanation.trim() } : {}),
    items,
  };
  const text = taskListText(items);
  if (existing >= 0) {
    const blocks = session.blocks.slice();
    blocks[existing] = {
      ...blocks[existing],
      text,
      taskList,
    };
    return { ...session, blocks };
  }

  return appendBlock(session, {
    id: crypto.randomUUID(),
    role: "tasks",
    text,
    taskList,
  });
}

function mergeTaskListItems(existing: TaskListItem[], updates: TaskListItem[]): TaskListItem[] {
  if (updates.length === 0) return existing;
  const items = existing.slice();
  const indexById = new Map<string, number>();
  for (let index = 0; index < items.length; index += 1) {
    const id = items[index].id;
    if (id) indexById.set(id, index);
  }

  for (const update of updates) {
    const index = update.id
      ? (indexById.get(update.id) ?? items.findIndex((item) => item.text === update.text))
      : items.findIndex((item) => item.text === update.text);
    if (index < 0) {
      items.push(update);
      if (update.id) indexById.set(update.id, items.length - 1);
      continue;
    }
    const current = items[index];
    items[index] = {
      ...(current.id || update.id ? { id: current.id ?? update.id } : {}),
      // A merge update changes state. Full snapshots remain responsible for
      // intentional task renames or reordered lists.
      text: current.text,
      status: update.status,
    };
  }
  return items;
}

function preserveTaskListLabels(
  existing: TaskListItem[],
  snapshot: TaskListItem[],
): TaskListItem[] {
  const existingById = new Map(
    existing.flatMap((item) => (item.id ? [[item.id, item] as const] : [])),
  );
  return snapshot.map((item) => {
    const previous = item.id ? existingById.get(item.id) : undefined;
    return previous && previous.text !== item.text ? { ...item, text: previous.text } : item;
  });
}

function lastMatchingBlock(
  blocks: Block[],
  predicate: (block: Block, index: number) => boolean,
): number {
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    if (predicate(blocks[index], index)) return index;
  }
  return -1;
}

type UserTurnExtra = {
  secondOpinion?: Block["secondOpinion"];
  noteCard?: Block["noteCard"];
  ciContext?: string;
  internal?: boolean;
  bycoda?: boolean;
  intent?: Block["intent"];
  /** Set only for a queue row the Host authored (a delegation notice), never for owner input. */
  author?: Block["author"];
};

function userTurnFields(extra?: UserTurnExtra) {
  return {
    ...(extra?.secondOpinion ? { secondOpinion: extra.secondOpinion } : {}),
    ...(extra?.noteCard ? { noteCard: extra.noteCard } : {}),
    ...(extra?.ciContext ? { ciContext: extra.ciContext } : {}),
    ...(extra?.internal ? { internal: true } : {}),
    ...(extra?.bycoda ? { bycoda: true } : {}),
    ...(extra?.intent ? { intent: extra.intent } : {}),
    ...(extra?.author ? { author: extra.author } : {}),
  };
}

function turnModelFields(session: Session) {
  const model = resolveModel(session.harness, session.model);
  return {
    turnModel: {
      harness: session.harness,
      id: session.model,
      name: model.name,
    },
  };
}

export function appendUser(
  session: Session,
  text: string,
  attachments: Attachment[] = [],
  extra?: UserTurnExtra,
): Session {
  session = settlePendingApprovals(session);
  return appendBlock(
    {
      ...session,
      busy: true,
      retryMessage: undefined,
      pendingQuestion: undefined,
      submittedQuestions: undefined,
    },
    {
      id: crypto.randomUUID(),
      role: "user",
      text,
      ...turnModelFields(session),
      ...(attachments.length > 0 ? { attachments } : {}),
      ...userTurnFields(extra),
    },
  );
}

/** Append a follow-up user message during an active turn without sealing streams. */
/**
 * Saves on the question itself who answers it. An answer can be confirmed after a newer question
 * was asked. Call it with each accepted answer: a new answer replaces one that certainly failed.
 */
export function setQuestionAnswerSource(
  session: Session,
  requestId: number,
  byAgent: boolean,
): Session {
  const mark = <T extends { requestId: number }>(question: T) =>
    question.requestId === requestId
      ? { ...question, answeredByAgent: byAgent ? (true as const) : undefined }
      : question;
  return {
    ...session,
    ...(session.pendingQuestion ? { pendingQuestion: mark(session.pendingQuestion) } : {}),
    ...(session.submittedQuestions
      ? { submittedQuestions: session.submittedQuestions.map(mark) }
      : {}),
  };
}

export function appendSteerUser(
  session: Session,
  text: string,
  attachments: Attachment[] = [],
  extra?: UserTurnExtra,
): Session {
  const owner = session.blocks[executionUserIndex(session.blocks)];
  return {
    ...session,
    busy: true,
    blocks: [
      ...session.blocks,
      {
        id: crypto.randomUUID(),
        role: "user",
        text,
        ...(owner ? { continuationOf: owner.id } : {}),
        ...turnModelFields(session),
        ...(attachments.length > 0 ? { attachments } : {}),
        ...userTurnFields(extra),
      },
    ],
  };
}

export function stopStreaming(
  session: Session,
  endedAt = Date.now(),
  retainQuestionDelivery = false,
  imageStatus: "failed" | "stopped" = "stopped",
): Session {
  const settled = withoutBackgroundWait(settlePendingApprovals(session));
  const submitted = retainQuestionDelivery
    ? session.submittedQuestions?.map((question) => ({ ...question, delivery: "unknown" as const }))
    : undefined;
  const held =
    retainQuestionDelivery &&
    session.pendingQuestion &&
    ["sending", "queued", "unknown"].includes(session.pendingQuestion.delivery ?? "")
      ? { ...session.pendingQuestion, delivery: "unknown" as const }
      : undefined;
  return {
    ...settled,
    busy: false,
    retryMessage: undefined,
    pendingQuestion: held ?? submitted?.[submitted.length - 1],
    submittedQuestions: submitted,
    blocks: stampTurnDuration(
      settled.blocks
        // A compaction row still running when the turn stops was cut short.
        .filter((block) => !isBareProseStream(block) && !isRunningCompaction(block))
        .map((block) =>
          stopBlockProgress(block.streaming ? endOpenAgentRun(block, endedAt) : block, imageStatus),
        ),
      endedAt,
    ),
  };
}

/**
 * Approval request ids are live only for the turn that produced them. Once
 * that turn has stopped (or a later turn is about to start), leaving one
 * undecided makes its old Allow/Deny controls and notification actionable
 * even though the harness can no longer receive the response.
 */
function settlePendingApprovals(session: Session): Session {
  let changed = false;
  const blocks = session.blocks.flatMap((block) => {
    if (!block.approval || block.approval.decided) return [block];
    changed = true;
    if (block.role === "approval") return [];
    const status = block.tool?.status?.toLowerCase() ?? "";
    const toolFinished =
      status === "completed" ||
      status === "success" ||
      status === "failed" ||
      status === "error" ||
      status === "stopped" ||
      status === "cancelled" ||
      status === "canceled";
    return [
      {
        ...block,
        streaming: false,
        ...(block.tool && !toolFinished ? { tool: { ...block.tool, status: "cancelled" } } : {}),
        approval: { ...block.approval, decided: "cancelled" as const },
      },
    ];
  });
  return changed ? { ...session, blocks } : session;
}

/**
 * A terminal provider failure also settles work whose final tool event was
 * lost with the transport. Leaving those calls `in_progress` hides the real
 * failure behind a neutral completed-turn summary.
 */
function failStreaming(session: Session): Session {
  const openTools = new Set(
    session.blocks.flatMap((block) => {
      if (block.role !== "tool" && block.role !== "approval") return [];
      const status = block.tool?.status?.toLowerCase() ?? "";
      return block.streaming ||
        status === "in_progress" ||
        status === "pending" ||
        status === "running"
        ? [block.id]
        : [];
    }),
  );
  // The provider failed, so an unconfirmed question card can never resolve.
  const stopped = stopStreaming(session, Date.now(), false, "failed");
  return {
    ...stopped,
    blocks: stopped.blocks.map((block) => {
      const open = openTools.has(block.id);
      const pendingApproval = !!block.approval && !block.approval.decided;
      if (!open && !pendingApproval) return block;
      return {
        ...(open ? endOpenAgentRun(block, Date.now()) : block),
        streaming: false,
        ...(block.tool && open ? { tool: { ...block.tool, status: "failed" } } : {}),
        ...(block.approval && !block.approval.decided
          ? { approval: { ...block.approval, decided: "cancelled" as const } }
          : {}),
      };
    }),
  };
}

/**
 * Harnesses without a structured plan event return their plan as the final
 * assistant message. Convert only that final message after the turn has
 * actually ended; progress commentary earlier in the turn must stay normal
 * assistant text.
 */
export function promoteLastAssistantToPlan(session: Session, key?: string): Session {
  const lastUser = executionUserIndex(session.blocks);

  if (session.blocks.some((block, index) => index > lastUser && block.role === "plan")) {
    return session;
  }

  let assistant = -1;
  for (let index = session.blocks.length - 1; index > lastUser; index -= 1) {
    const block = session.blocks[index];
    if (block.role === "assistant" && block.text.trim()) {
      assistant = index;
      break;
    }
  }
  if (assistant < 0) return session;

  const blocks = session.blocks.slice();
  const block = blocks[assistant];
  if (!isReviewablePlan(block.text)) return session;
  blocks[assistant] = {
    ...block,
    role: "plan",
    streaming: false,
    plan: {
      ...(key ? { key } : {}),
      status: "ready",
      originalText: block.text,
      edited: false,
    },
  };
  return { ...session, blocks };
}

function stopBlockProgress(block: Block, imageStatus: "failed" | "stopped"): Block {
  let stopped = block.streaming ? { ...block, streaming: false } : block;
  if (stopped.imageGeneration?.status === "running") {
    stopped = { ...stopped, imageGeneration: { ...stopped.imageGeneration, status: imageStatus } };
  }
  if (stopped.orchestration?.status === "planning") {
    stopped = {
      ...stopped,
      orchestration: {
        ...stopped.orchestration,
        status: "invalid",
        error: "Planning was interrupted. Generate the assignments again.",
      },
    };
  }
  if (stopped.role === "plan" && stopped.plan?.status === "streaming") {
    stopped = {
      ...stopped,
      plan: {
        ...stopped.plan,
        status: "ready",
        originalText: stopped.text,
        edited: false,
      },
    };
  }
  const current = stopped.taskList;
  if (!current?.items.some((item) => item.status === "in_progress")) {
    return stopped;
  }
  const items = current.items.map((item) =>
    item.status === "in_progress" ? { ...item, status: "pending" as const } : item,
  );
  return {
    ...stopped,
    text: taskListText(items),
    taskList: { ...current, items },
  };
}

function stampTurnDuration(blocks: Block[], endedAt: number): Block[] {
  const lastUser = executionUserIndex(blocks);
  if (lastUser < 0) return blocks;
  const user = blocks[lastUser];
  if (user.durationMs != null || user.startedAt == null) return blocks;
  const next = blocks.slice();
  next[lastUser] = {
    ...user,
    durationMs: Math.max(0, endedAt - user.startedAt),
  };
  return next;
}

/** Status pings repeat; keep one row per run instead of stacking identical lines. */
function appendStatus(session: Session, text: string, notice?: "info"): Session {
  const trimmed = text.trim();
  if (!trimmed) return session;
  const last = [...session.blocks].reverse().find((block) => block.role !== "reasoning");
  if (last?.role === "system" && last.text === trimmed) return session;
  return appendBlock(session, {
    id: crypto.randomUUID(),
    role: "system",
    text: trimmed,
    ...(notice ? { notice } : {}),
  });
}

/**
 * Compaction is one row from start to finish: "Compacting context…" while it
 * runs, then the same row reads "Compacted context". An empty settle closes the
 * row (failed or cancelled); with no running row, a settle is an ordinary
 * deduplicated status so a repeated "Compacted context" never stacks.
 */
function applyCompactionStatus(
  session: Session,
  event: Extract<HarnessEvent, { type: "status" }>,
): Session {
  const text = event.text.trim();
  const index = lastMatchingBlock(session.blocks, isRunningCompaction);
  if (event.running) {
    if (index >= 0) return session;
    return appendBlock(session, {
      id: crypto.randomUUID(),
      role: "system",
      text: text || compactingText(),
      statusKey: COMPACTION_STATUS_KEY,
      statusRunningSince: Date.now(),
    });
  }
  if (index < 0) return text ? appendStatus(session, text) : session;
  const blocks = session.blocks.slice();
  if (text) {
    const { statusRunningSince: _since, ...settled } = blocks[index];
    blocks[index] = { ...settled, text };
  } else {
    blocks.splice(index, 1);
  }
  return { ...session, blocks };
}

function upsertKeyedStatus(session: Session, key: string, text: string): Session {
  const trimmed = text.trim();
  const turnStart = executionUserIndex(session.blocks);
  const index = lastMatchingBlock(
    session.blocks,
    (block, at) => at > turnStart && block.statusKey === key,
  );
  if (index < 0) {
    if (!trimmed) return session;
    return appendBlock(session, {
      id: crypto.randomUUID(),
      role: "system",
      text: trimmed,
      statusKey: key,
    });
  }
  if (session.blocks[index].text === trimmed) return session;
  const blocks = session.blocks.slice();
  if (trimmed) blocks[index] = { ...blocks[index], text: trimmed };
  else blocks.splice(index, 1);
  return { ...session, blocks };
}

function applyImageEvent(
  session: Session,
  event: Extract<
    HarnessEvent,
    | { type: "image.generationStarted" | "image.generationEnded" }
    | { path: string; type: "image.generated" }
  >,
): Session {
  const turnStart = executionUserIndex(session.blocks);
  const index = lastMatchingBlock(
    session.blocks,
    (block, at) => at > turnStart && block.imageGeneration?.itemId === event.itemId,
  );
  const previous = session.blocks[index];
  if (event.type === "image.generationStarted") {
    if (previous) return session;
    return appendBlock(session, {
      id: crypto.randomUUID(),
      role: "image",
      text: "",
      imageGeneration: {
        itemId: event.itemId,
        status: "running",
        ...(event.aspectRatio === undefined ? {} : { aspectRatio: event.aspectRatio }),
      },
    });
  }
  const generation = previous?.imageGeneration;
  if (generation && generation.status !== "running") return session;
  const image =
    event.type === "image.generated"
      ? {
          path: event.path,
          name: event.name,
          mimeType: event.mimeType,
          size: event.size,
          ...(event.alt ? { alt: event.alt } : {}),
        }
      : undefined;
  if (!generation) {
    return image
      ? appendBlock(session, { id: crypto.randomUUID(), role: "image", text: "", image })
      : session;
  }
  const block: Block = {
    ...previous,
    image,
    imageGeneration: {
      ...generation,
      status: event.type === "image.generated" ? "completed" : event.status,
    },
  };
  const blocks = session.blocks.slice();
  blocks[index] = block;
  registerBlockChanges(session.blocks, blocks, [block]);
  return { ...session, blocks };
}

function appendBlock(session: Session, block: Block): Session {
  const changed: Block[] = [];
  const removed: string[] = [];
  const blocks =
    block.role === "system" && !block.interjection
      ? session.blocks.slice()
      : sealLastStream(session.blocks, changed, removed);
  blocks.push(block);
  changed.push(block);
  registerBlockChanges(session.blocks, blocks, changed, removed);
  return { ...session, blocks };
}

/** Only ordinary status rows leave an open prose stream intact. */
function patchStreaming(
  session: Session,
  role: "assistant" | "reasoning",
  input: string | readonly string[],
  streaming: boolean,
): Session {
  if (role === "reasoning" && (typeof input === "string" ? !input : input.every((text) => !text)))
    return session;
  let index = session.blocks.length - 1;
  // A steer is part of the same turn and can land between deltas of one provider message.
  for (; index >= 0; index--) {
    const block = session.blocks[index];
    if (block.role === "system" && !block.interjection) continue;
    if (block.role === "user" && block.continuationOf) continue;
    break;
  }
  const last = session.blocks[index];
  // A completion closes one provider message. The next delta is a new message
  // even when no tool or status row landed between them; joining the two can
  // turn separate Markdown blocks into text such as `commitConnect`.
  if (last?.role === role && last.streaming) {
    // Harness delta events are exact increments. Providers normalize full
    // snapshots at their protocol boundary before emitting these events.
    const nextText = last.text + (typeof input === "string" ? input : input.join(""));
    if (nextText === last.text && last.streaming === streaming) return session;
    const blocks = session.blocks.slice();
    blocks[index] = {
      ...last,
      text: nextText,
      streaming,
    };
    if (last.streaming === streaming) registerStreamingTextUpdate(session.blocks, blocks, index);
    else registerBlockChanges(session.blocks, blocks, [blocks[index]]);
    return { ...session, blocks };
  }
  return appendBlock(session, {
    id: crypto.randomUUID(),
    role,
    text: typeof input === "string" ? input : input.join(""),
    streaming,
  });
}

function attachApproval(
  session: Session,
  event: Extract<HarnessEvent, { type: "approval.requested" }>,
): Session {
  const occurrenceId = approvalOccurrenceForEvent(event);
  const approval = {
    requestId: event.requestId,
    occurrenceId,
    ...(event.sessionApprovalScope ? { sessionApprovalScope: event.sessionApprovalScope } : {}),
  };
  // An actual source event/replay never creates two owners or resurrects a
  // decided occurrence. Equal content on another event is not this identity.
  if (session.blocks.some((block) => block.approval?.occurrenceId === occurrenceId)) return session;
  const index = findToolForApproval(session, event);
  if (index >= 0) {
    const blocks = session.blocks.slice();
    const prev = blocks[index];
    const preview = mergeToolPreview(event.preview, prev.tool?.preview);
    const label =
      finalToolLabel(
        session,
        event.kind ?? prev.tool?.kind,
        preferLabel(event.title, prev.tool?.title, prev.text),
        preview,
      ) || prev.text;
    blocks[index] = {
      ...prev,
      text: label || prev.text,
      tool: prev.tool
        ? {
            ...prev.tool,
            kind: event.kind ?? prev.tool.kind,
            title: label || prev.tool.title,
            ...(preview ? { preview } : {}),
          }
        : event.callId
          ? {
              callId: event.callId,
              title: label,
              kind: event.kind,
              ...(preview ? { preview } : {}),
            }
          : prev.tool,
      approval,
    };
    registerBlockChanges(session.blocks, blocks, [blocks[index]]);
    return { ...session, blocks };
  }
  const preview = event.preview;
  const label =
    finalToolLabel(session, event.kind, preferLabel(event.title), preview) || kindTitle(event.kind);
  return appendBlock(session, {
    id: crypto.randomUUID(),
    role: "tool",
    text: label,
    tool: {
      ...(event.callId ? { callId: event.callId } : {}),
      title: label,
      kind: event.kind,
      ...(preview ? { preview } : {}),
    },
    approval,
  });
}

function findToolForApproval(
  session: Session,
  event: Extract<HarnessEvent, { type: "approval.requested" }>,
): number {
  if (event.callId) {
    const byId = session.blocks.findIndex(
      (block) => block.tool?.callId === event.callId && !block.approval,
    );
    // An explicit call id is authoritative; title similarity is not identity.
    return byId;
  }
  const needle = normalizeLabel(event.title);

  for (let i = session.blocks.length - 1; i >= 0; i--) {
    const block = session.blocks[i];
    if (block.role !== "tool" || block.approval) continue;
    const label = normalizeLabel(block.text || block.tool?.title || "");
    if (needle && label === needle) return i;
  }
  return -1;
}

function normalizeLabel(value: string): string {
  return value
    .replace(/[→`]/g, "")
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/\s*·.*$/, "")
    .trim()
    .toLowerCase();
}

function upsertTool(
  session: Session,
  patch: {
    callId: string;
    title?: string;
    kind?: string;
    status?: string;
    detail?: string;
    /** The provider already dropped part of `detail` before sending it. */
    detailTruncated?: boolean;
    fileChanges?: ToolFileChange[];
    preview?: ToolPreview;
    streaming: boolean;
    agentModel?: string;
    agentPrompt?: string;
    workflow?: WorkflowAgentParent;
    background?: boolean;
  },
): Session {
  const index = findToolIndex(session, patch);
  const mcpApp =
    !patch.streaming && (patch.status === "completed" || patch.status === "success")
      ? mcpAppRefFromResult(patch.detail)
      : undefined;
  const inlineVisual =
    mcpApp ??
    (!patch.streaming && !patch.detailTruncated
      ? toolInlineVisual(
          patch.kind ?? session.blocks[index]?.tool?.kind,
          patch.title ?? session.blocks[index]?.tool?.title,
          patch.status,
          patch.detail,
        )
      : undefined);
  const prompt = capAgentPrompt(patch.agentPrompt);
  if (index < 0) {
    const capped = capToolDetailMeta(patch.detail, !patch.streaming);
    const detail = capped.detail;
    const truncated = !!detail && (capped.truncated || patch.detailTruncated === true);
    const preview = fillPreview(patch.preview, detail, patch.kind, patch.title);
    const label = finalToolLabel(session, patch.kind, displayLabel(patch), preview);
    const startedAt = Date.now();
    const block: Block = {
      id: crypto.randomUUID(),
      role: "tool",
      ...(inlineVisual ? { inlineVisual } : {}),
      text: label,
      streaming: patch.streaming,
      ...(patch.agentModel || patch.workflow || isAgentTool(patch.kind, label)
        ? {
            agentRun: {
              name: label,
              ...(patch.agentModel ? { model: patch.agentModel } : {}),
              ...(prompt ? { prompt } : {}),
              ...(patch.workflow ? { workflow: patch.workflow } : {}),
              steps: [],
              startedAt,
              ...(patch.workflow && !patch.streaming ? { endedAt: startedAt } : {}),
            },
          }
        : {}),
      tool: {
        callId: patch.callId,
        title: label,
        kind: patch.kind,
        status: patch.status,
        ...(detail ? { detail } : {}),
        ...(truncated ? { outputTruncated: true } : {}),
        ...(patch.fileChanges ? { fileChanges: patch.fileChanges } : {}),
        ...(preview ? { preview } : {}),
        ...(patch.background ? { background: true } : {}),
      },
    };
    if (!patch.workflow) return appendBlock(session, block);
    // Artifact reads can finish after the next prompt or during a prose stream.
    // Keep children next to their owning call without sealing current prose.
    const parent = findToolIndex(session, { callId: patch.workflow.callId });
    if (parent < 0) return session;
    let after = parent + 1;
    while (session.blocks[after]?.agentRun?.workflow?.callId === patch.workflow.callId) after++;
    const blocks = session.blocks.slice();
    blocks.splice(after, 0, block);
    registerBlockChanges(session.blocks, blocks, [block]);
    return { ...session, blocks };
  }
  const prev = session.blocks[index];
  const capped = capToolDetailMeta(patch.detail, !patch.streaming);
  const detail = capped.detail ?? prev.tool?.detail;
  // A new detail replaces the old one, so its truncation state replaces too;
  // an update without detail leaves the earlier text and its flag alone.
  const truncated = capped.detail
    ? capped.truncated || patch.detailTruncated === true
    : prev.tool?.outputTruncated === true;
  const mergedPreview = fillPreview(
    mergeToolPreview(patch.preview, prev.tool?.preview),
    detail,
    patch.kind ?? prev.tool?.kind,
    patch.title,
  );
  const preview = samePreview(prev.tool?.preview, mergedPreview)
    ? prev.tool?.preview
    : mergedPreview;
  const label = finalToolLabel(
    session,
    patch.kind ?? prev.tool?.kind,
    displayLabel(patch, prev),
    preview,
  );
  const kind = patch.kind ?? prev.tool?.kind;
  const status = patch.status ?? prev.tool?.status;
  const background = patch.background === true || prev.tool?.background === true;
  const fileChanges = patch.fileChanges ?? prev.tool?.fileChanges;
  const agentName = prev.agentRun?.steps.length ? prev.agentRun.name : label;
  if (
    prev.text === label &&
    prev.streaming === patch.streaming &&
    prev.tool?.title === label &&
    prev.tool?.kind === kind &&
    prev.tool?.status === status &&
    (prev.tool?.background === true) === background &&
    prev.tool?.detail === detail &&
    prev.tool?.fileChanges === fileChanges &&
    (!inlineVisual || JSON.stringify(prev.inlineVisual) === JSON.stringify(inlineVisual)) &&
    (prev.tool?.outputTruncated === true) === truncated &&
    (!patch.agentModel || prev.agentRun?.model === patch.agentModel) &&
    (!prompt || prev.agentRun?.prompt === prompt) &&
    (!patch.workflow ||
      (prev.agentRun?.workflow?.callId === patch.workflow.callId &&
        prev.agentRun?.workflow?.phase === patch.workflow.phase)) &&
    (!prev.agentRun || prev.agentRun.name === agentName) &&
    !endsAgentRun(prev.agentRun, patch.streaming) &&
    prev.tool?.preview === preview
  ) {
    return session;
  }
  const blocks = session.blocks.slice();
  blocks[index] = {
    ...prev,
    ...(inlineVisual ? { inlineVisual } : {}),
    text: label,
    streaming: patch.streaming,
    ...(patch.agentModel || patch.workflow || prev.agentRun
      ? {
          agentRun: {
            ...(prev.agentRun ?? { steps: [] }),
            name: agentName,
            ...(patch.agentModel ? { model: patch.agentModel } : {}),
            ...(prompt ? { prompt } : {}),
            ...(patch.workflow ? { workflow: patch.workflow } : {}),
            ...(endsAgentRun(prev.agentRun, patch.streaming) ? { endedAt: Date.now() } : {}),
          },
        }
      : {}),
    tool: {
      callId: patch.callId,
      title: label,
      kind,
      status,
      ...(detail ? { detail } : {}),
      ...(detail && truncated ? { outputTruncated: true } : {}),
      ...(fileChanges ? { fileChanges } : {}),
      ...(preview ? { preview } : {}),
      ...(background ? { background: true } : {}),
      ...(prev.tool?.agentContext ? { agentContext: prev.tool.agentContext } : {}),
    },
  };
  if (onlyRunningToolOutputChanged(prev, blocks[index])) {
    registerStreamingBlockUpdate(session.blocks, blocks, index, "tool-output");
  } else {
    registerBlockChanges(session.blocks, blocks, [blocks[index]]);
  }
  return { ...session, blocks };
}

/** Stores or clears the id the main agent uses for a subagent. */
function recordAgentAddress(
  session: Session,
  event: Extract<HarnessEvent, { type: "agent.address" }>,
): Session {
  const index = session.blocks.findIndex((block) => block.tool?.callId === event.callId);
  const prev = session.blocks[index];
  if (!prev?.agentRun) return session;
  const { harness, providerSessionId } = session;
  const known = prev.agentRun.address;
  // Only the provider session that runs now started this subagent and can reach it.
  const address =
    event.agentId && providerSessionId
      ? { harness, providerSessionId, id: event.agentId }
      : undefined;
  if (known?.id === address?.id && known?.providerSessionId === address?.providerSessionId)
    return session;
  const blocks = session.blocks.slice();
  const { address: _previous, ...run } = prev.agentRun;
  // First, so a clipped preview of a long run keeps it.
  blocks[index] = { ...prev, agentRun: address ? { address, ...run } : run };
  registerBlockChanges(session.blocks, blocks, [blocks[index]]);
  return { ...session, blocks };
}

/** Stores a subagent's latest context reading on its parent Agent block. */
function recordAgentContext(
  session: Session,
  event: Extract<HarnessEvent, { type: "agent.context" }>,
): Session {
  const index = session.blocks.findIndex((block) => block.tool?.callId === event.callId);
  if (index < 0) return session;
  const prev = session.blocks[index];
  if (!prev.tool) return session;
  const window = event.window ?? prev.tool.agentContext?.window;
  if (prev.tool.agentContext?.used === event.used && prev.tool.agentContext?.window === window)
    return session;
  const blocks = session.blocks.slice();
  blocks[index] = {
    ...prev,
    tool: { ...prev.tool, agentContext: { used: event.used, ...(window ? { window } : {}) } },
  };
  registerBlockChanges(session.blocks, blocks, [blocks[index]]);
  return { ...session, blocks };
}

/**
 * True when this update is the one that finishes a run that has not been
 * stamped as ended yet. `startedAt` is only ever set when the block is created;
 * `endedAt` is set once and never overwritten by later updates.
 */
function endsAgentRun(run: AgentRunMeta | undefined, streaming: boolean) {
  return !!run && !streaming && run.endedAt === undefined;
}

/** Stamps `endedAt` on runs a turn is closing out, leaving ended ones alone. */
function endOpenAgentRun(block: Block, at: number): Block {
  if (!block.agentRun || block.agentRun.endedAt !== undefined) return block;
  return { ...block, agentRun: { ...block.agentRun, endedAt: at } };
}

export { MAX_TOOL_DETAIL_CHARS };

/**
 * A finished call's output within `MAX_TOOL_DETAIL_CHARS`: its start and a larger end, where a
 * command's result or error usually is, joined by one line that says how much was left out.
 */
export function capFinalToolOutput(text: string): string {
  return keepHeadAndTail(
    text,
    MAX_TOOL_DETAIL_CHARS,
    (omitted) => `\n… ${omitted} characters omitted …\n`,
  );
}

/** Like `capToolDetail`, but says whether the cap dropped any text. A finished call keeps
 * the start and end of its output; a running one keeps its start (providers that stream
 * output already send the latest tail). */
function capToolDetailMeta(
  value: string | undefined,
  final: boolean,
): { detail?: string; truncated: boolean } {
  const text = value?.trim();
  if (!text) return { truncated: false };
  if (text.length <= MAX_TOOL_DETAIL_CHARS) return { detail: text, truncated: false };
  return {
    detail: final ? capFinalToolOutput(text) : trimAndCapText(text, MAX_TOOL_DETAIL_CHARS),
    truncated: true,
  };
}

function capToolDetail(value: string | undefined): string | undefined {
  return value ? trimAndCapText(value, MAX_TOOL_DETAIL_CHARS) || undefined : undefined;
}

function samePreview(a?: ToolPreview, b?: ToolPreview): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.kind === b.kind &&
    a.title === b.title &&
    a.path === b.path &&
    a.query === b.query &&
    sameSearchSources(a.sources, b.sources) &&
    a.fileName === b.fileName &&
    a.additions === b.additions &&
    a.deletions === b.deletions &&
    a.contentOnly === b.contentOnly &&
    a.startLine === b.startLine &&
    a.output === b.output &&
    (a.inspection === b.inspection ||
      (!!a.inspection &&
        !!b.inspection &&
        a.inspection.kind === b.inspection.kind &&
        a.inspection.text === b.inspection.text &&
        a.inspection.truncated === b.inspection.truncated &&
        Object.keys(a.inspection).length === Object.keys(b.inspection).length)) &&
    a.lines === b.lines
  );
}

function fillPreview(
  preview: ToolPreview | undefined,
  _detail: string | undefined,
  kind?: string,
  title?: string,
): ToolPreview | undefined {
  preview = boundedToolPreview(preview);
  if (
    preview?.contentOnly ||
    preview?.lines?.some((line) => line.kind === "add" || line.kind === "del")
  ) {
    return preview;
  }
  if (preview) return { ...preview, lines: undefined };
  if (isFileTool(kind, title, preview)) {
    return stubFilePreview(kind, title);
  }
  return undefined;
}

/**
 * How much of a subagent's trail the parent keeps. A delegated run can be
 * thousands of calls long; the transcript only ever shows a window of it, and
 * an unbounded array would grow the saved session without bound.
 */
const MAX_AGENT_STEPS = 300;

const MAX_AGENT_STEP_CHARS = 2_000;

/**
 * Mirrors one subagent action onto its parent Agent tool block. Steps merge by
 * provider id, so a call that starts pending and later completes stays one row
 * instead of appearing twice.
 */
function recordAgentStep(
  session: Session,
  event: Extract<HarnessEvent, { type: "agent.step" }>,
): Session {
  const index = session.blocks.findIndex((block) => block.tool?.callId === event.callId);
  if (index < 0) return session;
  const prev = session.blocks[index];
  const text = capAgentStepText(event.text);
  // A tool step earns a row on its label alone; prose with nothing in it does
  // not.
  if (!text && event.kind !== "tool") return session;

  const run = prev.agentRun;
  const detail = capToolDetail(event.detail);
  // A preview's own output (Cursor reports results there) is the same thing
  // as the step's output; keeping it in one place stops it being stored twice.
  const previewOutput = event.preview?.output;
  const preview = boundedToolPreview(
    event.preview && previewOutput !== undefined
      ? { ...event.preview, output: undefined }
      : event.preview,
  );
  const output = capStepOutput(event.output ?? previewOutput);
  const step: AgentStep = {
    id: event.stepId,
    kind: event.kind,
    text,
    ...(event.toolKind ? { toolKind: event.toolKind } : {}),
    ...(event.status ? { status: event.status } : {}),
    ...(detail ? { detail } : {}),
    ...(preview ? { preview } : {}),
    ...(output ? { output: output.output } : {}),
    ...(output?.truncated ? { outputTruncated: true } : {}),
  };

  const at = run?.steps.findIndex((entry) => entry.id === event.stepId) ?? -1;
  let steps: AgentStep[];
  if (run && at >= 0) {
    const existing = run.steps[at];
    steps = run.steps.slice();
    steps[at] = {
      ...existing,
      ...step,
      // A completion carries the result, not the request: keep the label the
      // call announced itself with rather than letting the result rename it.
      text: text || existing.text,
      preview: mergeToolPreview(preview, existing.preview),
    };
  } else {
    steps = [...(run?.steps ?? []), step];
    if (steps.length > MAX_AGENT_STEPS) {
      steps = steps.slice(steps.length - MAX_AGENT_STEPS);
    }
  }
  if (output || preview?.inspection) steps = budgetStepOutputs(steps);

  const next: AgentRunMeta = {
    ...(run?.model ? { model: run.model } : {}),
    name: event.agentName || run?.name || prev.tool?.title || prev.text || "Subagent",
    ...((event.agentType ?? run?.agentType)
      ? { agentType: event.agentType ?? run?.agentType }
      : {}),
    ...(run?.prompt ? { prompt: run.prompt } : {}),
    ...(run?.workflow ? { workflow: run.workflow } : {}),
    ...(run?.address ? { address: run.address } : {}),
    steps,
    ...(run?.startedAt !== undefined ? { startedAt: run.startedAt } : {}),
    ...(run?.endedAt !== undefined ? { endedAt: run.endedAt } : {}),
  };
  if (run && sameAgentRun(run, next)) return session;
  const blocks = session.blocks.slice();
  blocks[index] = { ...prev, agentRun: next };
  registerBlockChanges(session.blocks, blocks, [blocks[index]]);
  return { ...session, blocks };
}

function sameAgentRun(a: AgentRunMeta, b: AgentRunMeta): boolean {
  if (a.name !== b.name || a.agentType !== b.agentType || a.model !== b.model) return false;
  if (a.startedAt !== b.startedAt || a.endedAt !== b.endedAt) return false;
  if (a.steps.length !== b.steps.length) return false;
  return a.steps.every((step, index) => sameAgentStep(step, b.steps[index]));
}

function sameAgentStep(a: AgentStep, b: AgentStep): boolean {
  return (
    a.id === b.id &&
    a.kind === b.kind &&
    a.text === b.text &&
    a.toolKind === b.toolKind &&
    a.status === b.status &&
    a.detail === b.detail &&
    a.output === b.output &&
    a.outputTruncated === b.outputTruncated &&
    samePreview(a.preview, b.preview)
  );
}

function capAgentPrompt(value: string | undefined): string | undefined {
  const text = value?.trim();
  return text ? capHeadTail(text, AGENT_PROMPT_CHARS).text : undefined;
}

function capAgentStepText(value: string): string {
  return trimAndCapText(value, MAX_AGENT_STEP_CHARS, "\u2026");
}

function findToolIndex(session: Session, patch: { callId: string; title?: string }): number {
  if (patch.callId) {
    // An explicit call id is authoritative; title similarity is not identity.
    // The running call is almost always near the end of a long transcript.
    for (let index = session.blocks.length - 1; index >= 0; index--) {
      if (session.blocks[index].tool?.callId === patch.callId) return index;
    }
    return -1;
  }
  const needle = normalizeLabel(patch.title || "");
  if (!needle) return -1;
  return session.blocks.findIndex((block) => {
    if (block.role !== "tool" || !block.approval || block.tool?.callId) {
      return false;
    }
    return normalizeLabel(block.text || block.tool?.title || "") === needle;
  });
}

function sealLastStream(blocks: Block[], changed?: Block[], removed?: string[]): Block[] {
  let index = blocks.length - 1;
  while (index >= 0 && blocks[index].role === "system" && !blocks[index].interjection) index--;
  const last = blocks[index];
  if (!last?.streaming || (last.role !== "assistant" && last.role !== "reasoning")) {
    return blocks.slice();
  }
  const next = blocks.slice();
  if (isBareProseStream(last)) {
    next.splice(index, 1);
    removed?.push(last.id);
  } else {
    next[index] = { ...last, streaming: false };
    changed?.push(next[index]);
  }
  return next;
}

function isBareProseStream(block: Block): boolean {
  return block.role === "assistant" && !!block.streaming && !hasReadableText(block.text);
}

function displayLabel(patch: { title?: string; kind?: string }, prev?: Block): string {
  return (
    preferLabel(patch.title, prev?.tool?.title, prev?.text) ||
    kindTitle(patch.kind ?? prev?.tool?.kind)
  );
}

function finalToolLabel(
  session: Session,
  kind: string | undefined,
  title: string | undefined,
  preview?: ToolPreview,
): string {
  if (preview?.actionTitle) return preview.actionTitle;
  const path = preview?.path ? displayPath(preview.path, session.cwd) : preview?.fileName;
  return (
    composeToolTitle({
      kind,
      title,
      path,
      query: preview?.query,
      previewKind: preview?.kind,
      cwd: session.cwd,
    }) ||
    title?.trim() ||
    kindTitle(kind)
  );
}

function preferLabel(...parts: (string | undefined)[]): string {
  const filled = parts
    .filter((part): part is string => !!part?.trim())
    .map((part) => part.trim())
    .filter((part) => !isCallId(part));
  const strong = filled.filter((part) => !isWeakToolTitle(part));
  const compactStrong = strong.filter((part) => compactLabel(part) === part);
  compactStrong.sort((a, b) => b.length - a.length);
  if (compactStrong[0]) return compactStrong[0];
  // A long command is still more useful than an earlier "Shell" placeholder.
  if (strong[0]) return strong[0];
  const compact = filled.filter((part) => compactLabel(part) === part);
  compact.sort((a, b) => b.length - a.length);
  return compact[0] ?? filled[0] ?? "";
}

function compactLabel(value: string | undefined): string | undefined {
  if (!value?.trim()) return undefined;
  const trimmed = value.trim();
  if (trimmed.includes("\n") || trimmed.length > 240) return undefined;
  return trimmed;
}

function kindTitle(kind?: string): string {
  const key = kind?.trim().toLowerCase() ?? "";
  if (!key || key === "other") return "Working";
  return knownToolKindTitle(key, true) ?? key.replace(/^_/, "").replace(/[_-]+/g, " ");
}

function finishRole(session: Session, role: Block["role"]): Session {
  const changed: Block[] = [];
  const removed: string[] = [];
  const blocks = session.blocks
    .filter((block) => {
      if (role !== "assistant" || !isBareProseStream(block)) return true;
      removed.push(block.id);
      return false;
    })
    .map((block) => {
      if (block.role !== role || !block.streaming) return block;
      const next = { ...block, streaming: false };
      changed.push(next);
      return next;
    });
  registerBlockChanges(session.blocks, blocks, changed, removed);
  return { ...session, blocks };
}
