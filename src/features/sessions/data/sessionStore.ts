import { errorText } from "../../../shared/lib/errors";
import { invoke } from "@tauri-apps/api/core";
import { inlineVisualValue } from "../model/inlineVisual";
import { readToolWindow } from "../../../app/model/toolWindows";
import { serverTerminalRestoreState } from "../../connections/public/serverTerminalRestoreState";
import { bindStoredAdoptedImageReaders } from "../../connections/public/connections";
import { buildSessionBlockDelta, type PersistedBlock } from "./sessionDelta";
import { parseHead, type ConversationHead } from "../../sync/public/conversationHead";
import { PersistenceBaselines } from "./persistenceBaselines";
import {
  hostSessionBinding,
  hasHostSessionOwnerFence,
  restoreHostSessionShell,
  hostSessionShellSummaries,
  patchHostSessionShellMetadata,
  forgetHostSessionShell,
  saveHostSessionBinding,
  flushHostSessionBindings,
} from "../../connections/public/sessionExecutionBinding";
import {
  captureSessionOutputWrite,
  acknowledgeSessionOutputWrite,
  failSessionOutputWrite,
  releaseSessionOutputWrite,
  pendingSessionOutputSnapshots,
  sessionOutputNeedsReplacement,
  installSessionOutputMutationAccounting,
  prepareSessionOutputWritePayload,
  type SessionOutputWrite,
} from "./sessionOutputProjection";
import {
  rendererPersistenceDrain,
  type PersistenceScope,
  type PersistenceWork,
} from "./persistenceDrain";
import {
  getSessionRecovery,
  hasInitializedSessionRecovery,
} from "../../workspace/model/sessionRecovery";
import { startPerformanceSpan } from "../../../shared/lib/performanceTrace";
import { isWeakToolTitle, titleFromToolInput } from "../../../integrations/harness/core/preview";
import { codexCommandPresentation } from "../../../integrations/harness/providers/codex/codexProtocol";
import { recoverCursorSubagents } from "../../../integrations/harness/providers/cursor/cursorSubagents";
import { pathKey } from "../../../shared/lib/paths";
import { persistableAttachment } from "../model/attachments";
import { boundedToolPreview } from "../model/toolInspection";
import { clearComposerDraft } from "../model/draftCache";
import { retireToolsDraftsForSession } from "../../host-tools/toolsDraftTransfer";
import { buildConversationReplay } from "../model/conversationRewind";
import { repairSessionModelIdentity } from "../model/sessionModelIdentity";
import { recoverClaudeWorkflows } from "./claudeWorkflowRecovery";
import {
  markMissingAttachments,
  persistableQueue,
  restoreQueuedMessages,
} from "../model/queuePersistence";
import {
  budgetStepOutputs,
  capHeadTail,
  capStepOutput,
  PERSISTED_AGENT_OUTPUT_RUN_CHARS,
  PERSISTED_AGENT_OUTPUT_STEP_CHARS,
  PERSISTED_AGENT_PROMPT_CHARS,
} from "../model/agentOutput";
import type { ContextUsage } from "../model/contextUsage";
import { isRemoteProjectPath, normalizeProjectPath } from "../../projects/public/recents";
import { removeSessionAdditionalDirs } from "../../projects/public/additionalDirs";
import {
  claudeShellCommands,
  ompActiveAssistantTexts,
  ompSessionInterjections,
} from "../../../platform/tauri/fs";
import { backfillOmpInterjections, ompStatusSplitTexts } from "../model/ompInterjections";
import type {
  AdoptedDivergence,
  AgentRunMeta,
  AgentStep,
  Block,
  ConversationRewindEntry,
  BtwMessage,
  BtwThread,
  GeneratedImageMeta,
  HarnessId,
  HandoffMeta,
  HandoffStatus,
  InterjectionMeta,
  LinkedWorkItem,
  RuntimeMode,
  SecondOpinionMeta,
  Session,
  TaskListMeta,
  PlanBlockMeta,
  QueuedMessage,
  TurnModel,
  TurnMetrics,
} from "../model/session";
import { sanitizeModelSwitch } from "../model/modelSwitchHistory";
import { HARNESSES } from "../model/session";
import { isBtwErrorCode } from "../model/btwError";
import { asRuntimeMode, withSessionDelegation } from "./storedSessionFields";
import { assistantSessionManagement, sessionMessageAuthor } from "../model/sessionProvenance";
import {
  recoverTaggedOrchestrationProposals,
  restoreOrchestrationProposal,
} from "../../orchestration/model/orchestrationPlan";
import type { DelegationCollectionMetadata } from "../../../shared/model/host-contracts/delegation";
import type { OrchestrationSummary } from "../../orchestration/model/orchestrationSummary";

export type SessionSummary = DelegationCollectionMetadata & {
  /** Exact authority captured for Last Sessions pin actions. Null means unidentified. */
  recentPinTarget?: import("./sessionPinReceipts").PinTarget | null;
  interrupted?: boolean;
  lastActivityAt?: number;
  providerHistory?: import("../model/sessionProviderHistory").SessionProviderHistory;
  managedBy?: Session["managedBy"];
  /** Optional actual Native write locator, never a FULL/application receipt. */
  nativeWriteId?: string;
  issue?: "retrying" | "failed";
  transcriptRevision?: number;
  orchestrationLeadId?: string;
  orchestration?: OrchestrationSummary;
  id: string;
  cwd: string;
  harness: HarnessId;
  model: string;
  runtimeMode: RuntimeMode;
  title: string;
  providerSessionId?: string;
  branch?: string;
  worktreeCwd?: string;
  workspaceMode?: "current" | "worktree";
  workspaceId?: string;
  workspaceRevision?: number;
  worktreeRemoved?: boolean;
  repo?: string;
  additions?: number;
  deletions?: number;
  createdAt: number;
  updatedAt: number;
  archived?: boolean;
  pinned?: boolean;
  draft?: boolean;
  /** Another machine's composer holds unsent text for this session (remote rows only). */
  unsentDraft?: boolean;
  linkedWorkItem?: LinkedWorkItem;
  automationId?: string;
};

type SessionRecord = {
  managedBy?: Session["managedBy"];
  transcriptRevision?: number;
  orchestrationLeadId?: string;
  id: string;
  cwd: string;
  harness: string;
  model: string;
  modelSettings: Record<string, string>;
  runtimeMode: string;
  title: string;
  providerSessionId?: string | null;
  providerAccountId?: string | null;
  blocks: Block[];
  contextUsed?: number | null;
  contextWindow?: number | null;
  branch?: string | null;
  worktreeCwd?: string | null;
  workspaceMode?: "current" | "worktree" | "scratch" | null;
  workspaceId?: string | null;
  workspaceRevision?: number | null;
  worktreeRemoved?: boolean;
  linkedWorkItem?: LinkedWorkItem | null;
  automationId?: string | null;
  rewindHistory?: ConversationRewindEntry[] | null;
  pendingContextReplay?: string | null;
  adoptedDivergence?: string | null;
  adoptedBase?: string | null;
  createdAt: number;
  updatedAt: number;
};

type SessionUpsertPayload = {
  managedBy?: Session["managedBy"];
  id: string;
  cwd: string;
  harness: string;
  model: string;
  modelSettings: Record<string, string>;
  runtimeMode: string;
  title: string;
  providerSessionId?: string;
  providerAccountId?: string;
  blocks: Block[];
  contextUsed?: number;
  contextWindow?: number;
  branch?: string;
  worktreeCwd?: string;
  workspaceMode?: "current" | "worktree" | "scratch";
  workspaceId?: string;
  workspaceRevision?: number;
  worktreeRemoved?: boolean;
  linkedWorkItem?: LinkedWorkItem;
  automationId?: string;
  rewindHistory?: ConversationRewindEntry[];
  pendingContextReplay?: string;
  adoptedDivergence?: string;
  adoptedBase?: string;
};

/** Only real chats belong in project history — blank tabs stay ephemeral. */
export function shouldPersistSession(session: Session): boolean {
  return (
    !hostSessionBinding(session) &&
    !session.remoteExecutionEnvironmentId &&
    !session.historyPartial &&
    !session.historyLoading &&
    !session.inboxAsk &&
    !isRemoteProjectPath(session.cwd) &&
    (session.cwd !== "~" || session.scratchWorkspace === true) &&
    (session.blocks.some((block) => block.role === "user") ||
      (session.rewindHistory?.length ?? 0) > 0 ||
      // A first message held in the queue (a refused or interrupted send) is the
      // conversation's content: list it and keep the record its queue belongs to.
      (session.queuedMessages?.length ?? 0) > 0)
  );
}

/** Matches Rust `validate_id` — a path here fails the whole upsert. */
export function isPersistableId(value: string): boolean {
  return /^[A-Za-z0-9_-]+$/.test(value);
}

function persistableMeta(session: Session): Omit<SessionUpsertPayload, "blocks"> {
  // The picker arms a handoff in memory; a restart before Send loses that
  // transient plan. Store recovery context without adding it to the live turn,
  // whose normal handoff already supplies the history.
  const pendingContextReplay =
    session.pendingContextReplay ||
    (session.pendingSwitch ? buildConversationReplay(session.blocks) : "");
  const linkedWorkItem = sanitizeLinkedWorkItem(session.linkedWorkItem);
  const rewindHistory = sanitizeRewindHistory(session.rewindHistory);
  // Host provenance (`managedBy`, block `author`) is never sent: native storage
  // keeps an accepted stamp and rejects any stamp it did not already store. The one
  // exception is a delegation notice's stamp on a new block (see `sanitizeBlock`).
  return {
    id: session.id,
    cwd: normalizeProjectPath(session.cwd),
    harness: session.harness,
    model: session.model,
    modelSettings: session.modelSettings,
    runtimeMode: session.runtimeMode,
    title: session.title,
    ...(session.providerSessionId && isPersistableId(session.providerSessionId)
      ? { providerSessionId: session.providerSessionId }
      : {}),
    ...(session.providerAccountId && isPersistableId(session.providerAccountId)
      ? { providerAccountId: session.providerAccountId }
      : {}),
    ...(session.context ? { contextUsed: session.context.used } : {}),
    ...(session.context?.window ? { contextWindow: session.context.window } : {}),
    ...(session.branch ? { branch: session.branch } : {}),
    ...(session.worktreeCwd ? { worktreeCwd: session.worktreeCwd } : {}),
    ...(session.cwd === "~" && session.scratchWorkspace
      ? { workspaceMode: "scratch" }
      : session.workspaceMode
        ? { workspaceMode: session.workspaceMode }
        : {}),
    ...(session.workspaceId ? { workspaceId: session.workspaceId } : {}),
    ...(Number.isSafeInteger(session.workspaceRevision) && session.workspaceRevision! >= 0
      ? { workspaceRevision: session.workspaceRevision }
      : {}),
    ...(session.worktreeRemoved ? { worktreeRemoved: true } : {}),
    ...(linkedWorkItem ? { linkedWorkItem } : {}),
    ...(session.automationId && isPersistableId(session.automationId)
      ? { automationId: session.automationId }
      : {}),
    ...(rewindHistory ? { rewindHistory } : {}),
    ...(pendingContextReplay
      ? { pendingContextReplay: pendingContextReplay.slice(0, 24_000) }
      : {}),
    ...(session.adoptedDivergence
      ? { adoptedDivergence: JSON.stringify(session.adoptedDivergence) }
      : {}),
    ...(session.adoptedBase ? { adoptedBase: JSON.stringify(session.adoptedBase) } : {}),
  };
}

/** A flagged host divergence saved with its session: bounded and validated. */
function parseAdoptedDivergence(value: unknown): AdoptedDivergence | undefined {
  if (typeof value !== "string" || !value || value.length > 2_048) return undefined;
  try {
    const record: unknown = JSON.parse(value);
    if (!record || typeof record !== "object" || Array.isArray(record)) return undefined;
    const { key, keep, hostHead } = record as { key?: unknown; keep?: unknown; hostHead?: unknown };
    if (typeof key !== "string" || !key || key.length > 1_024) return undefined;
    const head = parseHead(hostHead);
    return {
      key,
      ...(keep === true ? { keep: true as const } : {}),
      ...(head ? { hostHead: head } : {}),
    };
  } catch {
    return undefined;
  }
}

/** The transcript head this computer and its host last agreed on. */
function parseAdoptedBase(value: unknown): ConversationHead | undefined {
  if (typeof value !== "string" || !value || value.length > 256) return undefined;
  try {
    return parseHead(JSON.parse(value));
  } catch {
    return undefined;
  }
}

function sanitizeRewindHistory(value: unknown): ConversationRewindEntry[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries = value.flatMap((item): ConversationRewindEntry[] => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const record = item as Record<string, unknown>;
    const id = sanitizeNestedId(record.id);
    const fromBlockId = sanitizeNestedId(record.fromBlockId);
    const createdAt = sanitizeTimestamp(record.createdAt);
    if (!id || !fromBlockId || createdAt == null || !Array.isArray(record.blocks)) return [];
    const blocks = record.blocks.flatMap((block) => {
      if (!block || typeof block !== "object" || Array.isArray(block)) return [];
      const clean = sanitizeBlock(block as Block);
      return clean ? [clean] : [];
    });
    return [{ id, fromBlockId, createdAt, blocks }];
  });
  return entries.length ? entries : undefined;
}

export function sanitizeLinkedWorkItem(value: unknown): LinkedWorkItem | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const item = value as Partial<LinkedWorkItem>;
  const kind = item.kind;
  const repo = typeof item.repo === "string" ? item.repo.trim() : "";
  const number = item.number;
  if (
    (kind !== "issue" && kind !== "pr") ||
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) ||
    typeof number !== "number" ||
    !Number.isSafeInteger(number) ||
    number <= 0
  ) {
    return undefined;
  }
  return {
    kind,
    repo,
    number,
    url: `https://github.com/${repo}/${kind === "pr" ? "pull" : "issues"}/${number}`,
  };
}

export function sanitizeSessionForPersist(session: Session): SessionUpsertPayload {
  const firstUser = session.blocks.findIndex((block) => block.role === "user");
  return {
    ...persistableMeta(session),
    blocks: session.blocks
      .map((block, index) =>
        sanitizeBlock(
          index === firstUser && session.orchestrationLeadId
            ? { ...block, orchestrationLeadId: session.orchestrationLeadId }
            : block,
        ),
      )
      .filter((block): block is Block => block != null),
  };
}

/**
 * `session_upsert` runs off the main thread, so two writes for the same
 * session could otherwise land in either order and let an older transcript
 * overwrite a newer one. Chain them per session; different sessions still
 * write concurrently.
 */
const persistenceBaselines = new PersistenceBaselines();
const sanitizedBlocks = new WeakMap<Block, Block | null>();
/** The block as storage keeps it, or `null` when storage drops it. */
export function storedBlockForm(block: Block): Block | null {
  let value = sanitizedBlocks.get(block);
  if (value === undefined) {
    value = sanitizeBlock(block);
    sanitizedBlocks.set(block, value);
  }
  return value;
}
function incrementalBlocks(session: Session): PersistedBlock[] {
  const firstUser = session.blocks.findIndex((block) => block.role === "user");
  const result: PersistedBlock[] = [];
  session.blocks.forEach((source, index) => {
    let value = storedBlockForm(source);
    if (!value) return;
    if (
      index === firstUser &&
      session.orchestrationLeadId &&
      value.orchestrationLeadId !== session.orchestrationLeadId
    ) {
      value = { ...value, orchestrationLeadId: session.orchestrationLeadId };
    }
    if (value.orchestrationLeadId && deletedSessionIds.has(value.orchestrationLeadId)) {
      value = { ...value, orchestrationLeadId: undefined };
    }
    result.push({ source, value });
  });
  return result;
}

const sessionWriteQueues = new Map<string, Promise<unknown>>();
const sessionWriteLeadById = new Map<string, string>();
const deletedSessionListeners = new Set<() => void>();
let deletedSessionsRevision = 0;
function deletedSessionsChanged(): void {
  deletedSessionsRevision++;
  for (const listener of deletedSessionListeners) listener();
}
/** Observable so summaries this window cannot clear itself (another window's
 * Activity rows) disappear once a delete or a failed open confirms the loss. */
const deletedSessionIds = new (class extends Set<string> {
  override add(sessionId: string): this {
    if (this.has(sessionId)) return this;
    super.add(sessionId);
    deletedSessionsChanged();
    return this;
  }
  override delete(sessionId: string): boolean {
    const removed = super.delete(sessionId);
    if (removed) deletedSessionsChanged();
    return removed;
  }
})();

export function subscribeDeletedSessions(listener: () => void): () => void {
  deletedSessionListeners.add(listener);
  return () => {
    deletedSessionListeners.delete(listener);
  };
}

export function getDeletedSessionsRevision(): number {
  return deletedSessionsRevision;
}

/**
 * Newest not-yet-started live snapshot per session. A live write waits in the
 * chain behind the one in flight; further snapshots replace its content instead
 * of queueing another full payload behind a slow disk.
 */
type LiveWriteOptions = {
  /** Checked when the write is about to start; false drops it. */
  shouldWrite?: () => boolean;
  /** Called as the write starts, never for a snapshot that was replaced. */
  onStart?: () => void;
  onFailed?: () => void;
  /** Called once with whether this snapshot (or a newer write) was persisted. */
  onSettled?: (saved: boolean) => void;
};
type LiveSlot = {
  session: Session;
  options: LiveWriteOptions;
  outputWrite: SessionOutputWrite | null;
  settlers: ((saved: boolean) => void)[];
};
function settleLiveSlot(slot: LiveSlot, saved: boolean): void {
  for (const settle of slot.settlers.splice(0)) {
    try {
      settle(saved);
    } catch {
      /* A waiter cannot change the write's outcome. */
    }
  }
}
const pendingLiveWrites = new Map<string, LiveSlot>();

const sessionPersistence = rendererPersistenceDrain.reuseModuleProducer("session-store", {
  flush: (scope, work) => flushSessionWritesStrict(scope, work),
});
installSessionOutputMutationAccounting((sessionId) => sessionPersistence.noteMutation([sessionId]));

function enqueueSessionWrite<T>(
  sessionId: string,
  operation: (work: PersistenceWork) => Promise<T>,
  live = false,
  parent?: PersistenceWork,
  key = "transcript",
): Promise<T> {
  // Any other write carries newer data than a snapshot that has not started.
  if (!live) {
    const pending = pendingLiveWrites.get(sessionId);
    if (pending) releaseSessionOutputWrite(pending.outputWrite);
    pendingLiveWrites.delete(sessionId);
  }
  return sessionPersistence.run(
    [sessionId],
    key,
    (work) => {
      const previous = sessionWriteQueues.get(sessionId) ?? Promise.resolve();
      const run = previous.catch(() => undefined).then(() => operation(work));
      const tail = run.then(
        () => undefined,
        () => undefined,
      );
      sessionWriteQueues.set(sessionId, tail);
      void tail.then(() => {
        if (sessionWriteQueues.get(sessionId) === tail) {
          sessionWriteQueues.delete(sessionId);
          sessionWriteLeadById.delete(sessionId);
        }
      });
      return run;
    },
    { parent },
  );
}

/**
 * Pre-send save. Uses the incremental path the streaming saves use (a delta
 * against the stored baseline) instead of rewriting the whole transcript, and
 * falls back to the full replace when there is no usable baseline. Resolves
 * to whether the snapshot, or a newer write that replaced it, was persisted.
 */
export async function saveSessionBeforeSend(session: Session): Promise<boolean> {
  if (hostSessionBinding(session)) return false;
  if (!shouldPersistSession(session) || deletedSessionIds.has(session.id)) return false;
  return new Promise<boolean>((resolve, reject) => {
    upsertSessionLive(session, { onSettled: resolve }).catch(reject);
  });
}

/** Initial timestamps are used only when the native store creates a missing row. */
export function upsertSession(
  session: Session,
  initialTimes?: { createdAt: number; updatedAt: number },
): Promise<SessionSummary | null> {
  return persistSession(session, undefined, false, initialTimes);
}

/** Persist recovery bookkeeping without changing the conversation's activity time. */
export function upsertSessionPreservingActivity(session: Session): Promise<SessionSummary | null> {
  return persistSession(session, undefined, false, undefined, undefined, true);
}

/** Explicit /clear must overwrite an existing transcript even though it is empty. */
export function upsertClearedSession(session: Session): Promise<SessionSummary | null> {
  if (
    session.blocks.length ||
    session.providerSessionId ||
    session.pendingContextReplay ||
    session.historyPartial ||
    session.historyLoading ||
    session.inboxAsk ||
    isRemoteProjectPath(session.cwd) ||
    (session.cwd === "~" && !session.scratchWorkspace)
  )
    throw new Error("Invalid cleared conversation");
  return persistSession(session, undefined, true);
}

/** Explicit Room creation persists its empty conversation before reporting its ID. */
export async function createRoomSession(session: Session): Promise<SessionSummary> {
  if (
    session.blocks.length > 1 ||
    session.blocks.some((block) => block.role !== "user" || !block.draft || !block.appRequestId) ||
    session.providerSessionId ||
    session.pendingContextReplay ||
    session.historyPartial ||
    session.historyLoading ||
    session.inboxAsk ||
    hostSessionBinding(session) ||
    isRemoteProjectPath(session.cwd) ||
    session.cwd === "~"
  )
    throw new Error("Invalid Room conversation");
  const summary = await persistSession(session, { expectMissing: true }, true);
  if (!summary || summary.id !== session.id)
    throw new Error("Room conversation creation outcome is unknown");
  return summary;
}

/**
 * Mid-turn snapshot for watchers: at most one write in flight and one pending
 * per session, the pending one always the newest. Shares the per-session chain
 * with every other write, so a settle/delete/archive write issued later
 * discards the pending snapshot and runs after the one in flight.
 */
export function upsertSessionLive(session: Session, options: LiveWriteOptions = {}): Promise<void> {
  if (!shouldPersistSession(session) || deletedSessionIds.has(session.id)) {
    options.onSettled?.(false);
    return Promise.resolve();
  }
  const id = session.id;
  const outputWrite = captureSessionOutputWrite(session);
  const pending = pendingLiveWrites.get(id);
  if (pending) {
    sessionPersistence.noteMutation([id]);
    releaseSessionOutputWrite(pending.outputWrite);
    pending.session = session;
    // A waiter that only wants to know the outcome keeps the joined write's options.
    if (!options.onSettled || options.shouldWrite || options.onStart || options.onFailed)
      pending.options = options;
    if (options.onSettled) pending.settlers.push(options.onSettled);
    pending.outputWrite = outputWrite;
    return Promise.resolve();
  }
  const slot: LiveSlot = {
    session,
    options,
    outputWrite,
    settlers: options.onSettled ? [options.onSettled] : [],
  };
  pendingLiveWrites.set(id, slot);
  return enqueueSessionWrite(
    id,
    async (work) => {
      // Discarded by a later write, or superseded by a newer slot.
      if (pendingLiveWrites.get(id) !== slot) {
        releaseSessionOutputWrite(slot.outputWrite);
        work.fail(new Error("Live snapshot retired before persistence"));
        // A later full write replaced this snapshot with newer data.
        settleLiveSlot(slot, true);
        return;
      }
      pendingLiveWrites.delete(id);
      const { session: latest, options: latestOptions } = slot;
      if (deletedSessionIds.has(id) || latestOptions.shouldWrite?.() === false) {
        failSessionOutputWrite(slot.outputWrite);
        // A deleted session has nothing left to persist; do not leave a failure behind.
        if (deletedSessionIds.has(id)) work.confirmRecovery();
        else work.fail(new Error("Live snapshot was not persisted"));
        settleLiveSlot(slot, false);
        return;
      }
      try {
        latestOptions.onStart?.();
        const finish = startPerformanceSpan("session-save");
        try {
          const blocks = incrementalBlocks(latest);
          const baseline = persistenceBaselines.get(id);
          // Every acknowledged delta is durable. Full checkpoints only compact
          // the baseline; keep live recovery at 1.5s without rewriting history
          // every 48s. Eviction and unnormalized baselines still checkpoint now.
          // The periodic compaction waits for the turn to end (the settle write
          // or the next idle live write); a busy session keeps appending deltas.
          if (
            baseline?.normalized &&
            (baseline.writes < 256 || latest.busy) &&
            !sessionOutputNeedsReplacement(latest)
          ) {
            const delta = buildSessionBlockDelta(baseline.blocks, blocks);
            const ack = await invoke<{
              updatedAt: number;
              revision: number;
              nativeWriteId?: string;
            } | null>(
              "session_apply_delta",
              prepareSessionOutputWritePayload(
                slot.outputWrite,
                {
                  delta: {
                    session: { ...persistableMeta(latest), blocks: [] },
                    expectedUpdatedAt: baseline.updatedAt,
                    expectedRevision: baseline.revision,
                    ...delta,
                  },
                },
                "delta",
              ),
            );
            if (!ack) {
              await refreshStaleBaseline(id);
              throw new Error("Session changed in another window; reload before saving");
            }
            persistenceBaselines.set(id, {
              blocks,
              updatedAt: ack.updatedAt,
              revision: ack.revision,
              writes: baseline.writes + 1,
              normalized: true,
            });
            acknowledgeSessionOutputWrite(slot.outputWrite, {
              kind: "delta",
              revision: ack.revision,
              updatedAt: ack.updatedAt,
              ...(ack.nativeWriteId === undefined ? {} : { nativeWriteId: ack.nativeWriteId }),
            });
            finish({ blocks: delta.changes.length, revision: ack.revision });
            settleLiveSlot(slot, true);
          } else {
            const summary = await invoke<SessionSummary | null>(
              "session_upsert",
              prepareSessionOutputWritePayload(
                slot.outputWrite,
                {
                  session: { ...persistableMeta(latest), blocks: blocks.map((item) => item.value) },
                  ...(baseline
                    ? { expectedUpdatedAt: baseline.updatedAt, expectedRevision: baseline.revision }
                    : {}),
                },
                "replace",
              ),
            );
            if (!summary) {
              await refreshStaleBaseline(id);
              throw new Error("Session changed in another window; reload before saving");
            }
            persistenceBaselines.set(id, {
              blocks,
              updatedAt: summary.updatedAt,
              revision: summary.transcriptRevision,
              writes: 0,
              normalized: true,
            });
            if (summary.id === id)
              acknowledgeSessionOutputWrite(slot.outputWrite, {
                kind: "replace",
                revision: summary.transcriptRevision!,
                updatedAt: summary.updatedAt,
                ...(summary.nativeWriteId === undefined
                  ? {}
                  : { nativeWriteId: summary.nativeWriteId }),
              });
            else failSessionOutputWrite(slot.outputWrite);
            work.confirmRecovery();
            finish({ blocks: blocks.length });
            settleLiveSlot(slot, true);
          }
        } catch (error) {
          finish();
          throw error;
        }
      } catch (error) {
        failSessionOutputWrite(slot.outputWrite);
        work.fail(error);
        latestOptions.onFailed?.();
        settleLiveSlot(slot, false);
      }
    },
    true,
  ).catch((error) => {
    failSessionOutputWrite(slot.outputWrite);
    throw error;
  });
}

/** The stored row's `updatedAt`, read without the load-time backfills (which
 * write), so it is safe to call from inside the write queue. */
export async function storedSessionUpdatedAt(sessionId: string): Promise<number | null> {
  // A one-block page carries the same row stamps without reading and parsing
  // the whole transcript (up to several MB in a long session).
  const page = await invoke<{ session?: { updatedAt?: unknown } } | null>("session_get_page", {
    sessionId,
    limit: 1,
  });
  return page ? (sanitizeTimestamp(page.session?.updatedAt) ?? null) : null;
}

/** A save lost its compare-and-swap, so the remembered stamp is stale and every
 * later save would lose it too. Adopt the stored row's stamp (or forget it when
 * the row is gone) so the next save goes through as a full replace. */
async function refreshStaleBaseline(sessionId: string): Promise<void> {
  try {
    const page = await invoke<{
      session?: { updatedAt?: unknown; transcriptRevision?: unknown };
    } | null>("session_get_page", { sessionId, limit: 1 });
    const record = page?.session;
    const updatedAt = record ? sanitizeTimestamp(record.updatedAt) : undefined;
    if (updatedAt === undefined) {
      persistenceBaselines.delete(sessionId);
      return;
    }
    persistenceBaselines.set(sessionId, {
      blocks: [],
      updatedAt,
      revision:
        typeof record!.transcriptRevision === "number" ? record!.transcriptRevision : undefined,
      writes: 0,
      normalized: false,
    });
  } catch {
    // The next conflict tries again; this save already reports its own failure.
  }
}

/** Saves only if the row still has the `updatedAt` the caller read before it
 * built `session` (`null`: the row must not exist). The Rust command checks
 * the stamp and writes under one store lock, so no other window can write in
 * between. Resolves to `false` when the stamp was stale and nothing was saved. */
export async function upsertSessionIfUnchanged(
  session: Session,
  expectedUpdatedAt: number | null,
  expectedRevision?: number,
  parent?: PersistenceWork,
): Promise<boolean> {
  const summary = await persistSession(
    session,
    expectedUpdatedAt === null ? { expectMissing: true } : { expectedUpdatedAt, expectedRevision },
    false,
    undefined,
    parent,
  );
  return !!summary;
}

function noteSessionWriteLead(session: Session): void {
  if (session.orchestrationLeadId) {
    sessionWriteLeadById.set(session.id, session.orchestrationLeadId);
  } else {
    sessionWriteLeadById.delete(session.id);
  }
}

/** Runs inside the session's write chain: the complete transcript under a CAS. */
async function replaceStoredSession(
  session: Session,
  payload: SessionUpsertPayload,
  outputWrite: SessionOutputWrite | null,
  work: PersistenceWork,
  guard?: { expectedUpdatedAt: number; expectedRevision?: number } | { expectMissing: true },
  initialTimes?: { createdAt: number; updatedAt: number },
  preserveActivityAt = false,
): Promise<SessionSummary | null> {
  if (deletedSessionIds.has(session.id)) {
    failSessionOutputWrite(outputWrite);
    // Nothing is left to persist for a deleted session; do not leave a failure behind.
    work.confirmRecovery();
    return null;
  }
  const baseline = persistenceBaselines.get(session.id);
  const summary = await invoke<SessionSummary | null>(
    "session_upsert",
    prepareSessionOutputWritePayload(
      outputWrite,
      {
        ...(preserveActivityAt ? { preserveActivityAt: true } : {}),
        session: {
          ...payload,
          ...initialTimes,
          blocks: payload.blocks.map((block) =>
            block.orchestrationLeadId && deletedSessionIds.has(block.orchestrationLeadId)
              ? { ...block, orchestrationLeadId: undefined }
              : block,
          ),
        },
        ...(guard ??
          (baseline
            ? { expectedUpdatedAt: baseline.updatedAt, expectedRevision: baseline.revision }
            : {})),
      },
      "replace",
    ),
  );
  if (summary) {
    if (summary.id === session.id)
      acknowledgeSessionOutputWrite(outputWrite, {
        kind: "replace",
        revision: summary.transcriptRevision!,
        updatedAt: summary.updatedAt,
        ...(summary.nativeWriteId === undefined ? {} : { nativeWriteId: summary.nativeWriteId }),
      });
    else failSessionOutputWrite(outputWrite);
    persistenceBaselines.set(session.id, {
      blocks: incrementalBlocks(session),
      updatedAt: summary.updatedAt,
      revision: summary.transcriptRevision,
      writes: 0,
      normalized: true,
    });
    // This command atomically replaces the complete transcript under its CAS.
    // A later delta alone cannot recover an earlier unconfirmed write.
    work.confirmRecovery();
  } else {
    failSessionOutputWrite(outputWrite);
    // An explicit guard belongs to its caller; only our own remembered stamp is repaired.
    if (!guard) await refreshStaleBaseline(session.id);
    work.fail(new Error("Session changed in another window; reload before saving"));
  }
  return summary;
}

async function persistSession(
  session: Session,
  guard?: { expectedUpdatedAt: number; expectedRevision?: number } | { expectMissing: true },
  allowEmpty = false,
  initialTimes?: { createdAt: number; updatedAt: number },
  parent?: PersistenceWork,
  preserveActivityAt = false,
): Promise<SessionSummary | null> {
  if (
    hostSessionBinding(session) ||
    (!allowEmpty && !shouldPersistSession(session)) ||
    deletedSessionIds.has(session.id)
  ) {
    return null;
  }
  const payload = sanitizeSessionForPersist(session);
  const outputWrite = captureSessionOutputWrite(session);
  noteSessionWriteLead(session);
  const summary = await enqueueSessionWrite(
    session.id,
    (work) =>
      replaceStoredSession(
        session,
        payload,
        outputWrite,
        work,
        guard,
        initialTimes,
        preserveActivityAt,
      ),
    false,
    parent,
  ).catch((error) => {
    failSessionOutputWrite(outputWrite);
    throw error;
  });
  return summary ? withSessionDelegation(normalizeSummary(summary), session) : null;
}

/** Whether an earlier write of this session failed and still awaits a full replace. */
function hasUnrecoveredWrite(sessionId: string): boolean {
  try {
    sessionPersistence.assertSuccessful([sessionId]);
    return false;
  } catch {
    return true;
  }
}

/**
 * Idle save (turn end, rename, model or context change, the 650 ms flush).
 * With a normalized baseline it sends only the changed blocks and the
 * metadata, like the pre-send save, instead of re-sending and re-diffing the
 * whole transcript under the store write lock. The native side still derives
 * the branch from Git and returns the sidebar summary. The full replace stays
 * for a missing or unnormalized baseline, a required replacement, periodic
 * compaction, and an earlier failed write (only a full replace confirms its
 * recovery). Resolves to `null` when nothing was saved; `summary` is `null`
 * when the write landed but no summary came back.
 */
export async function saveSessionIdle(
  session: Session,
): Promise<{ summary: SessionSummary | null } | null> {
  if (
    hostSessionBinding(session) ||
    !shouldPersistSession(session) ||
    deletedSessionIds.has(session.id)
  ) {
    return null;
  }
  const id = session.id;
  const outputWrite = captureSessionOutputWrite(session);
  noteSessionWriteLead(session);
  return enqueueSessionWrite(id, async (work) => {
    const baseline = persistenceBaselines.get(id);
    if (
      deletedSessionIds.has(id) ||
      !baseline?.normalized ||
      baseline.writes >= 256 ||
      sessionOutputNeedsReplacement(session) ||
      hasUnrecoveredWrite(id)
    ) {
      const summary = await replaceStoredSession(
        session,
        sanitizeSessionForPersist(session),
        outputWrite,
        work,
      );
      return summary
        ? { summary: withSessionDelegation(normalizeSummary(summary), session) }
        : null;
    }
    const finish = startPerformanceSpan("session-save");
    const blocks = incrementalBlocks(session);
    const delta = buildSessionBlockDelta(baseline.blocks, blocks);
    let ack: {
      updatedAt: number;
      revision: number;
      nativeWriteId?: string;
      summary?: SessionSummary;
    } | null;
    try {
      ack = await invoke<typeof ack>(
        "session_apply_delta",
        prepareSessionOutputWritePayload(
          outputWrite,
          {
            delta: {
              session: { ...persistableMeta(session), blocks: [] },
              expectedUpdatedAt: baseline.updatedAt,
              expectedRevision: baseline.revision,
              ...delta,
            },
            summary: true,
          },
          "delta",
        ),
      );
    } catch (error) {
      finish();
      throw error;
    }
    if (!ack) {
      finish();
      failSessionOutputWrite(outputWrite);
      await refreshStaleBaseline(id);
      work.fail(new Error("Session changed in another window; reload before saving"));
      return null;
    }
    persistenceBaselines.set(id, {
      blocks,
      updatedAt: ack.updatedAt,
      revision: ack.revision,
      writes: baseline.writes + 1,
      normalized: true,
    });
    acknowledgeSessionOutputWrite(outputWrite, {
      kind: "delta",
      revision: ack.revision,
      updatedAt: ack.updatedAt,
      ...(ack.nativeWriteId === undefined ? {} : { nativeWriteId: ack.nativeWriteId }),
    });
    finish({ blocks: delta.changes.length, revision: ack.revision });
    return {
      summary: ack.summary ? withSessionDelegation(normalizeSummary(ack.summary), session) : null,
    };
  }).catch((error) => {
    failSessionOutputWrite(outputWrite);
    throw error;
  });
}

/**
 * Store a conversation brought in from a provider's own history, keeping its
 * original timestamps so it sorts where it happened. Resolves to `null` when
 * the conversation is already stored: an import never replaces a session.
 */
export async function importSessionRecord(
  session: Session,
  times: { createdAt: number; updatedAt: number },
): Promise<SessionSummary | null> {
  if (!shouldPersistSession(session)) {
    throw new Error("The conversation has no messages to import");
  }
  if (!isPersistableId(session.id)) throw new Error("Invalid session id");
  const summary = await sessionPersistence.run([session.id], "transcript", async (work) => {
    const result = await invoke<SessionSummary | null>("session_import", {
      session: { ...sanitizeSessionForPersist(session), ...times },
    });
    if (result) work.confirmRecovery();
    else work.fail(new Error("Import did not confirm a new stored conversation"));
    return result;
  });
  return summary ? normalizeSummary(summary) : null;
}

/** `harness:providerSessionId` of every stored session bound to a provider conversation, plus the ids earlier imports created. */
export function importedSessionKeys(): Promise<string[]> {
  return invoke<string[]>("session_import_keys");
}

/**
 * Blocks are replaced, never mutated in place, so identity stands in for
 * content. Serializing the session here instead meant a full deep copy and a
 * `JSON.stringify` of the whole transcript — megabytes on a long chat — on the
 * main thread every time a save was considered. Header fields go through
 * `persistableMeta` so a new persisted column cannot be forgotten here.
 */
const blockTokens = new WeakMap<Block, number>();
let lastBlockToken = 0;

function blockToken(block: Block): number {
  const seen = blockTokens.get(block);
  if (seen !== undefined) return seen;
  const token = ++lastBlockToken;
  blockTokens.set(block, token);
  return token;
}

export function persistFingerprint(session: Session): string {
  const blockIdentity = session.blocks.map(blockToken).join(",");
  const turnOutcomes = session.blocks
    .map((block) => `${block.turnOutcome ?? ""}:${block.turnStoppedAt ?? ""}`)
    .join(",");
  return `${JSON.stringify(persistableMeta(session))}|${session.orchestrationLeadId ?? ""}|${blockIdentity}|${turnOutcomes}`;
}

function summaryActivityAt(row: { updatedAt: number; lastActivityAt?: number }): number {
  return row.lastActivityAt ?? row.updatedAt;
}

export async function listSessionsByProject(cwd: string): Promise<SessionSummary[]> {
  if (!cwd) return [];
  const rows = await invoke<SessionSummary[]>("session_list_by_project", {
    cwd: normalizeProjectPath(cwd),
  });
  const owned = hostSessionShellSummaries().filter(
    (entry) => normalizeProjectPath(entry.cwd) === normalizeProjectPath(cwd),
  );
  if (!owned.length)
    return rows.filter((row) => !hasHostSessionOwnerFence(row.id)).map(normalizeSummary);
  return [...rows.filter((row) => !hasHostSessionOwnerFence(row.id)), ...owned]
    .sort(
      (a, b) =>
        Number(!!b.pinned) - Number(!!a.pinned) || summaryActivityAt(b) - summaryActivityAt(a),
    )
    .map(normalizeSummary);
}

export function rebaseProjectSessions(fromCwd: string, toCwd: string): Promise<void> {
  const payload = { fromCwd: normalizeProjectPath(fromCwd), toCwd: normalizeProjectPath(toCwd) };
  // The affected session IDs are owned by native SQL, so this is conservatively shared.
  return sessionPersistence.run("profile", `rebase:${JSON.stringify(payload)}`, async (work) => {
    await invoke<void>("session_rebase_project", payload);
    work.confirmRecovery();
  });
}

export async function listLinkedSessions(): Promise<SessionSummary[]> {
  const rows = await invoke<SessionSummary[]>("session_list_linked");
  const owned = hostSessionShellSummaries().filter((entry) => entry.linkedWorkItem);
  return [...rows.filter((row) => !hasHostSessionOwnerFence(row.id)), ...owned].map(
    normalizeSummary,
  );
}

/** Newest sessions across every project, plus all pinned ones. No transcripts. */
export async function listRecentSessions(limit: number): Promise<SessionSummary[]> {
  const rows = await invoke<SessionSummary[]>("session_list_recent", { limit });
  const owned = hostSessionShellSummaries();
  const native = rows.filter((row) => !hasHostSessionOwnerFence(row.id));
  const nativeRows = native.map((row): SessionSummary => ({
    ...normalizeSummary(row),
    recentPinTarget:
      !row.cwd || row.cwd === "~" || isRemoteProjectPath(row.cwd)
        ? null
        : { kind: "native", sessionId: row.id, cwd: row.cwd },
  }));
  const ownedRows = owned.map((row): SessionSummary => {
    const owner = hostSessionBinding({ id: row.id });
    return {
      ...normalizeSummary(row),
      recentPinTarget: owner?.created
        ? {
            kind: "host",
            sessionId: owner.sessionId,
            machineId: owner.machineId,
            environmentId: owner.environmentId,
            projectId: owner.projectId,
            ...(owner.authorityGeneration === null
              ? {}
              : { authorityGeneration: owner.authorityGeneration }),
          }
        : null,
    };
  });
  if (!ownedRows.length) return nativeRows;
  const combined = [...nativeRows, ...ownedRows].sort(
    (a, b) => summaryActivityAt(b) - summaryActivityAt(a),
  );
  return [
    ...combined.filter((entry) => entry.pinned),
    ...combined.filter((entry) => !entry.pinned).slice(0, limit),
  ];
}

/** All local summaries at or after the cutoff. No pin or row-count limit. */
export async function listRecentSessionsSince(since: number): Promise<SessionSummary[]> {
  const rows = await invoke<SessionSummary[]>("session_list_recent_since", { since });
  return [
    ...rows.filter((row) => !hasHostSessionOwnerFence(row.id)),
    ...hostSessionShellSummaries().filter((row) => summaryActivityAt(row) >= since),
  ].map(normalizeSummary);
}

export type SessionSearchHit = {
  kind: "conversation" | "message";
  sessionId: string;
  cwd: string;
  harness: string;
  title: string;
  updatedAt: number;
  blockId?: string;
  role?: string;
  preview: string;
};

export type SessionSearchResult = {
  hits: SessionSearchHit[];
  truncated: boolean;
};

export async function searchSessions(options: {
  query: string;
  searchOwner: string;
  cwd?: string;
  includeArchived?: boolean;
}): Promise<SessionSearchResult> {
  const query = options.query.trim();
  if (!query) return { hits: [], truncated: false };
  const result = await invoke<SessionSearchResult>("session_search", {
    options: {
      query,
      searchOwner: options.searchOwner,
      ...(options.cwd && options.cwd !== "~" ? { cwd: normalizeProjectPath(options.cwd) } : {}),
      ...(options.includeArchived ? { includeArchived: true } : {}),
    },
  });
  return {
    hits: Array.isArray(result?.hits) ? result.hits : [],
    truncated: !!result?.truncated,
  };
}

export function cancelSessionSearch(searchOwner: string): Promise<void> {
  return invoke<void>("cancel_session_search", { searchOwner });
}

export type SessionContentHit = {
  blockId: string;
  role: string;
  /** Message excerpt around the match. */
  snippet: string;
  /** UTF-16 `[start, end)` offsets of the matched words inside `snippet`. */
  ranges: [number, number][];
};

export type SessionContentSession = {
  sessionId: string;
  cwd: string;
  harness: string;
  title: string;
  titleRanges: [number, number][];
  createdAt: number;
  updatedAt: number;
  archived: boolean;
  /** Messages that matched; `hits` carries the first few. */
  hitCount: number;
  hits: SessionContentHit[];
};

export type SessionContentResult = {
  sessions: SessionContentSession[];
  /** More sessions matched than are listed. */
  truncated: boolean;
  /** Sessions whose text is not indexed yet; searching again later finds more. */
  pending: number;
  /** Retained index failure; committed results remain usable, automatic polls stop. */
  indexError?: string;
};

/** Full-text search over the messages of every stored session. */
export async function searchSessionContent(options: {
  query: string;
  searchOwner: string;
  cwds?: string[];
  harness?: string;
  includeArchived?: boolean;
  since?: number;
  until?: number;
  retryIndex?: boolean;
}): Promise<SessionContentResult> {
  const query = options.query.trim();
  if (!query) return { sessions: [], truncated: false, pending: 0 };
  const result = await invoke<SessionContentResult>("session_search_content", {
    options: {
      query,
      searchOwner: options.searchOwner,
      ...(options.retryIndex ? { retryIndex: true } : {}),
      ...(options.cwds?.length ? { cwds: options.cwds.map(normalizeProjectPath) } : {}),
      ...(options.harness ? { harness: options.harness } : {}),
      ...(options.includeArchived ? { includeArchived: true } : {}),
      ...(options.since != null ? { since: options.since } : {}),
      ...(options.until != null ? { until: options.until } : {}),
    },
  });
  return {
    sessions: Array.isArray(result?.sessions) ? result.sessions : [],
    truncated: !!result?.truncated,
    pending: typeof result?.pending === "number" ? result.pending : 0,
    ...(typeof result?.indexError === "string" ? { indexError: result.indexError } : {}),
  };
}

export type SessionHydrationOptions = {
  /** Read the recent window and wait for explicit requests for older pages. */
  deferHistory?: boolean;
  /** A detached native preview. Its blocks can be reused after a fresh native stamp check. */
  cachedPreview?: Session;
  /** Applied only if the consumer still owns the original, idle snapshot. */
  onHydrated?: (original: Session, hydrated: Session) => void;
  onHydrationFailed?: (original: Session) => void;
};
type StoredTranscriptPage = {
  session: SessionRecord;
  before?: number;
  totalBlocks: number;
  revision: number;
};

const STORED_HISTORY_INITIAL_BLOCKS = 48;
const STORED_HISTORY_INITIAL_TURNS = 10;
const STORED_HISTORY_PAGE_BLOCKS = 80;

// A new block array (edits, live output, older pages) cannot inherit the original page's stamp.
const previewStamps = new WeakMap<
  Block[],
  {
    id: string;
    createdAt: number;
    totalBlocks: number;
    before: number;
    revision: number;
    blockLeadId?: string;
  }
>();

export function canRetainStoredPreview(session: Session): boolean {
  return (
    !!session.historyLoading &&
    !!session.storedHistory &&
    previewStamps.has(session.blocks) &&
    !session.historyPartial &&
    !session.inboxAsk &&
    !session.remoteExecutionEnvironmentId &&
    !isRemoteProjectPath(session.cwd) &&
    !hostSessionBinding(session)
  );
}

async function readOpeningPage(sessionId: string, limit: number, preview?: Session) {
  const stamp = preview && previewStamps.get(preview.blocks);
  if (preview && stamp?.id === sessionId) {
    // before:0 returns current metadata and revision under the usual deletion/rewind guards.
    const head = await invoke<StoredTranscriptPage | null>("session_get_page", {
      sessionId,
      before: 0,
      limit: 1,
    });
    if (!head) return { page: null };
    if (
      head.revision === stamp.revision &&
      head.session.transcriptRevision === stamp.revision &&
      head.totalBlocks === stamp.totalBlocks &&
      head.session.createdAt === stamp.createdAt &&
      !head.session.adoptedBase
    ) {
      return {
        page: {
          ...head,
          before: stamp.before,
          session: {
            ...head.session,
            orchestrationLeadId: head.session.orchestrationLeadId ?? stamp.blockLeadId,
          },
        },
        blocks: preview.blocks,
      };
    }
  }
  return {
    page: await invoke<StoredTranscriptPage | null>("session_get_page", { sessionId, limit }),
  };
}

export async function getEarlierStoredHistory(session: Session, forFind = false) {
  const cursor = session.storedHistory;
  if (cursor?.before == null || deletedSessionIds.has(session.id)) return null;
  const page = await invoke<StoredTranscriptPage | null>("session_get_page", {
    sessionId: session.id,
    before: cursor.before,
    revision: cursor.revision,
    limit: forFind ? 200 : STORED_HISTORY_PAGE_BLOCKS,
  });
  if (deletedSessionIds.has(session.id)) return null;
  if (
    !page ||
    page.revision !== cursor.revision ||
    (page.before != null && page.before >= cursor.before)
  )
    throw new Error("Invalid transcript cursor");
  return {
    blocks: recordToSession(page.session).blocks,
    cursor: { revision: page.revision, before: page.before ?? undefined },
  };
}

export function getSession(
  sessionId: string,
  options: SessionHydrationOptions = {},
): Promise<Session | null> {
  if (deletedSessionIds.has(sessionId)) return Promise.resolve(null);
  const hostShell = restoreHostSessionShell(sessionId);
  if (hostShell) return Promise.resolve(hostShell);
  return sessionPersistence.run([sessionId], "hydration", async (work) => {
    let result: Session | null;
    try {
      result = await loadStoredSession(sessionId, options, work);
    } catch (error) {
      if (errorText(error) !== "Session was deleted") throw error;
      deletedSessionIds.add(sessionId);
      work.confirmRecovery();
      return null;
    }
    work.confirmRecovery();
    return deletedSessionIds.has(sessionId) ? null : result;
  });
}

export function isSessionDeleted(sessionId: string): boolean {
  return deletedSessionIds.has(sessionId);
}

/**
 * Whether the stored transcript already holds every block this copy would
 * persist. A save that lost its revision check to another writer then has
 * nothing of this copy left to keep.
 */
export async function storeCoversSession(session: Session): Promise<boolean> {
  const stored = await getSession(session.id);
  if (!stored) return false;
  const storedIds = new Set(stored.blocks.map((block) => block.id));
  return session.blocks.every((block) => !storedBlockForm(block) || storedIds.has(block.id));
}

/** Check layout references without hydrating every inactive transcript. */
export async function listDeletedSessionIds(sessionIds: string[]): Promise<string[]> {
  const deleted: string[] = [];
  for (let offset = 0; offset < sessionIds.length; offset += 500) {
    const batch = sessionIds.slice(offset, offset + 500);
    const result = await invoke<unknown>("session_deleted_ids", { sessionIds: batch });
    if (
      !Array.isArray(result) ||
      result.some((id) => typeof id !== "string" || !batch.includes(id))
    )
      throw new Error("Deleted conversation status could not be verified.");
    for (const id of result as string[]) {
      deletedSessionIds.add(id);
      deleted.push(id);
    }
  }
  return deleted;
}

async function loadStoredSession(
  sessionId: string,
  options: SessionHydrationOptions,
  work: PersistenceWork,
): Promise<Session | null> {
  const finish = startPerformanceSpan("session-load");
  // Consumers without progressive callbacks require complete history and queues.
  // The native full read uses the authoritative transcript compatibility view.
  if (!options.onHydrated && !options.deferHistory) {
    try {
      const record = await invoke<SessionRecord | null>("session_get", { sessionId });
      if (!record || deletedSessionIds.has(sessionId)) return null;
      const session = recoverTaggedOrchestrationProposals(recordToSession(record));
      persistenceBaselines.set(sessionId, {
        blocks: incrementalBlocks(session),
        updatedAt: record.updatedAt,
        revision: record.transcriptRevision,
        writes: 0,
        normalized: false,
      });
      return await hydrateStoredSession(session, record.updatedAt, record.transcriptRevision, work);
    } finally {
      finish();
    }
  }
  let page: StoredTranscriptPage | null;
  let cachedBlocks: Block[] | undefined;
  let queueRead: Promise<unknown> | undefined;
  try {
    const pageRead = readOpeningPage(
      sessionId,
      options.deferHistory ? STORED_HISTORY_INITIAL_BLOCKS : 80,
      options.deferHistory ? options.cachedPreview : undefined,
    );
    // Opening a recent tail also restores its queue. Check attachment paths only after the page exists.
    if (options.deferHistory) queueRead = readStoredQueue(sessionId).catch(() => []);
    ({ page, blocks: cachedBlocks } = await pageRead);
  } catch (error) {
    finish();
    throw error;
  }
  if (!page || deletedSessionIds.has(sessionId)) {
    finish();
    return null;
  }
  const record = page.session;
  const session = recordToSession(record, cachedBlocks);
  if (options.deferHistory) {
    const loadedBlocks = session.blocks;
    let turns = 0;
    for (let index = session.blocks.length - 1; index > 0; index--) {
      if (session.blocks[index].role !== "user" || ++turns !== STORED_HISTORY_INITIAL_TURNS)
        continue;
      session.blocks = session.blocks.slice(index);
      page.before = (page.before ?? 0) + index;
      break;
    }
    if (page.before != null) {
      session.storedHistory = { before: page.before, revision: page.revision };
      if (!cachedBlocks && record.transcriptRevision === page.revision && !record.adoptedBase)
        previewStamps.set(session.blocks, {
          id: sessionId,
          createdAt: record.createdAt,
          totalBlocks: page.totalBlocks,
          before: page.before,
          revision: page.revision,
          blockLeadId: loadedBlocks.find(
            (block) => block.orchestrationLeadId && block.orchestrationLeadId !== sessionId,
          )?.orchestrationLeadId,
        });
    }
  }
  session.historyLoading = page.before != null;
  finish({ blocks: session.blocks.length, revision: page.revision });
  if (session.storedHistory) return withStoredQueue(session, queueRead);
  if (!session.historyLoading)
    persistenceBaselines.set(sessionId, {
      blocks: incrementalBlocks(session),
      updatedAt: record.updatedAt,
      revision: record.transcriptRevision,
      writes: 0,
      normalized: false,
    });
  // Publish the tail first. Provider log repair, queue attachment checks and
  // earlier pages cannot delay it. Every page is pinned to the first revision.
  // Admit before scheduling: the caller receives the tail while this producer
  // still owns earlier pages, provider-log repair and their possible writes.
  void sessionPersistence.run(
    [sessionId],
    "hydration",
    (background) =>
      new Promise<void>((resolve) => {
        window.setTimeout(() => {
          void (async () => {
            const pages: Block[][] = [session.blocks];
            let before = page.before;
            while (before != null) {
              if (deletedSessionIds.has(sessionId)) return;
              const previous = await invoke<StoredTranscriptPage | null>("session_get_page", {
                sessionId,
                before,
                revision: page.revision,
                limit: 200,
              });
              if (!previous || (previous.before != null && previous.before >= before))
                throw new Error("Invalid transcript cursor");
              pages.push(recordToSession(previous.session).blocks);
              before = previous.before;
            }
            const complete = recoverTaggedOrchestrationProposals(
              session.historyLoading
                ? {
                    ...session,
                    blocks: pages.reverse().flat(),
                    historyLoading: false,
                  }
                : session,
            );
            if (deletedSessionIds.has(sessionId)) return;
            // A tail snapshot never becomes a persistence baseline. Only the complete
            // logical transcript may be checkpointed or used for provider resume.
            persistenceBaselines.set(sessionId, {
              blocks: incrementalBlocks(complete),
              updatedAt: record.updatedAt,
              revision: record.transcriptRevision,
              writes: 0,
              normalized: false,
            });
            if (session.historyLoading) options.onHydrated?.(session, complete);
            const hydrated = await hydrateStoredSession(
              complete,
              record.updatedAt,
              record.transcriptRevision,
              background,
              queueRead,
            );
            if (!deletedSessionIds.has(sessionId)) options.onHydrated?.(complete, hydrated);
            background.confirmRecovery();
          })()
            .catch((error: unknown) => {
              background.fail(error);
              options.onHydrationFailed?.(session);
            })
            .finally(resolve);
        }, 0);
      }),
    { parent: work },
  );
  return session;
}

async function hydrateStoredSession(
  original: Session,
  expectedUpdatedAt: number,
  expectedRevision?: number,
  work?: PersistenceWork,
  queueRead?: Promise<unknown>,
): Promise<Session> {
  const session = { ...original };
  const [repaired, queued] = await Promise.all([
    repairStoredSession(session, expectedUpdatedAt, expectedRevision, work),
    withStoredQueue(session, queueRead),
  ]);
  return repairSessionModelIdentity({
    ...repaired,
    ...(queued.queuedMessages
      ? { queuedMessages: queued.queuedMessages, queueStatus: "restored" as const }
      : {}),
  });
}

/** Which of `paths` still exist on disk. */
export async function existingPaths(paths: string[]): Promise<Set<string>> {
  const infos = await invoke<{ path: string }[]>("inspect_paths", { paths });
  // `inspect_paths` expands `~` and normalizes separators, so match on what
  // came back rather than on what was sent.
  const present = new Set(infos.map((info) => pathKey(info.path)));
  return new Set(paths.filter((path) => present.has(pathKey(path))));
}

/**
 * Queued follow-ups saved with the session. They come back as "restored": the
 * session is idle after a restart, so the queue waits for the user instead of
 * sending into a chat nobody has looked at yet.
 */
async function withStoredQueue(session: Session, queueRead?: Promise<unknown>): Promise<Session> {
  try {
    const queue = await loadStoredQueue(session.id, queueRead);
    if (queue.length === 0) return session;
    return { ...session, queuedMessages: queue, queueStatus: "restored" };
  } catch {
    // A queue that cannot be read must not cost the reader the session.
    return session;
  }
}

/** The saved queue for a session id, with attachments whose file is gone flagged. */
export async function loadStoredQueue(
  sessionId: string,
  queueRead = readStoredQueue(sessionId),
): Promise<QueuedMessage[]> {
  const raw = await queueRead;
  return markMissingAttachments(restoreQueuedMessages(raw), existingPaths);
}

function readStoredQueue(sessionId: string) {
  return invoke<unknown>("session_get_queue", { sessionId });
}

/** Write the session's queue through to disk; an empty queue removes it. */
export async function setSessionQueue(
  sessionId: string,
  queue: QueuedMessage[] | undefined,
  parent?: PersistenceWork,
): Promise<void> {
  if (!isPersistableId(sessionId) || deletedSessionIds.has(sessionId)) return;
  const payload = persistableQueue(queue);
  await enqueueSessionWrite(
    sessionId,
    async (work) => {
      if (deletedSessionIds.has(sessionId)) {
        work.fail(new Error("Session was deleted before its queued follow-ups were saved"));
        return;
      }
      await invoke<void>("session_set_queue", { sessionId, queue: payload });
      work.confirmRecovery();
    },
    false,
    parent,
    "queue",
  );
}

async function repairStoredSession(
  session: Session,
  expectedUpdatedAt: number,
  expectedRevision?: number,
  work?: PersistenceWork,
): Promise<Session> {
  if (session.harness === "claude") {
    const recovered = await recoverClaudeWorkflows(session);
    if (recovered !== session) {
      const committed = await upsertSessionIfUnchanged(
        recovered,
        expectedUpdatedAt,
        expectedRevision,
        work,
      ).catch(() => false);
      if (committed) session = recovered;
    }
  }
  if (session.harness === "claude" && session.providerSessionId) {
    const toolIds = shellPlaceholderIds(session.blocks);
    if (toolIds.length) {
      try {
        const commands = await claudeShellCommands(
          session.providerSessionId,
          session.providerAccountId,
          toolIds,
        );
        const blocks = backfillClaudeShellCommands(session.blocks, commands);
        if (blocks !== session.blocks) {
          session.blocks = blocks;
          await upsertSessionIfUnchanged(session, expectedUpdatedAt, expectedRevision, work);
        }
      } catch (error) {
        work?.fail(error);
        // A missing or unreadable Claude transcript must not block the session.
      }
    }
  }
  if (session.harness === "codex") {
    // Relabel from the command already saved on the row. Codex sends it with
    // the item and `shellCommandPreview` stores it as the preview title, so
    // this needs no disk read at all.
    const blocks = backfillCodexShellCommands(session.blocks);
    if (blocks !== session.blocks) {
      session.blocks = blocks;
      // A failed write must not cost the reader the session. The repair stays
      // in memory and the next load retries it.
      await upsertSessionIfUnchanged(session, expectedUpdatedAt, expectedRevision, work).catch(
        () => undefined,
      );
    }
  }
  if (session.harness !== "omp" || !session.providerSessionId) {
    return recoverCursorSubagents(session);
  }
  try {
    const anchors = await ompSessionInterjections(session.providerSessionId);
    // Missing source order must not prevent the existing anchored repair.
    const source = ompStatusSplitTexts(session.blocks).length
      ? await ompActiveAssistantTexts(session.providerSessionId).catch(() => [])
      : [];
    const blocks = backfillOmpInterjections(session.blocks, anchors, source);
    if (blocks !== session.blocks) {
      session.blocks = blocks;
      // Persist only while the original stored revision still owns the row.
      // Re-reading the source on later loads allows partial repairs to retry;
      // deterministic IDs ensure already repaired transcripts are not written.
      await upsertSessionIfUnchanged(session, expectedUpdatedAt, expectedRevision, work);
    }
  } catch (error) {
    work?.fail(error);
    // Source logs may be absent/unreadable. Even a failed write must not stop
    // restore; the recovered in-memory boundaries can still be displayed.
  }
  return session;
}

export function backfillClaudeShellCommands(
  blocks: Block[],
  commands: Record<string, string>,
): Block[] {
  let changed = false;
  const repaired = blocks.map((block) => {
    const callId = block.tool?.callId;
    const value = callId ? commands[callId] : undefined;
    const command = typeof value === "string" ? value.trim() : undefined;
    if (
      block.role !== "tool" ||
      block.tool?.kind !== "execute" ||
      block.text.trim() !== "Shell" ||
      !command
    ) {
      return block;
    }
    changed = true;
    const title = titleFromToolInput("Bash", "execute", { command });
    return {
      ...block,
      text: title,
      tool: { ...block.tool, title },
    };
  });
  return changed ? repaired : blocks;
}

/** Exec rows that were saved without their command, keyed by their tool call. */
function shellPlaceholderIds(blocks: Block[]): string[] {
  return blocks.flatMap((block) =>
    block.role === "tool" &&
    block.tool?.kind === "execute" &&
    block.text.trim() === "Shell" &&
    block.tool.callId
      ? [block.tool.callId]
      : [],
  );
}

/**
 * Relabel exec rows that were saved without their command.
 *
 * The command is already on the row: Codex sends it with the item, and
 * `shellCommandPreview` stores it as the preview title. Reading it back from
 * there keeps whatever Codex chose to show the user — including anything it
 * redacted — and never re-reads a secret off disk into the transcript store. A
 * row saved without a usable preview has no command left to recover, so it keeps
 * its placeholder label.
 */
export function backfillCodexShellCommands(blocks: Block[]): Block[] {
  let changed = false;
  const repaired = blocks.map((block) => {
    if (block.role !== "tool" || block.tool?.kind !== "execute" || block.text.trim() !== "Shell") {
      return block;
    }
    const saved = block.tool.preview?.title?.trim();
    if (!saved || isWeakToolTitle(saved)) return block;
    changed = true;
    const { title, preview } = codexCommandPresentation({}, saved);
    return {
      ...block,
      text: title,
      tool: {
        ...block.tool,
        title,
        ...(preview ? { preview } : {}),
      },
    };
  });
  return changed ? repaired : blocks;
}

export async function deleteSession(sessionId: string, imagePaths: string[] = []): Promise<void> {
  await flushHostSessionBindings(sessionId);
  const owner = hostSessionBinding({ id: sessionId });
  if (owner) {
    if (!owner.created)
      throw new Error("Verify this conversation's pending creation before deleting it.");
    const { sessionAccessForMachine } = await import("../../connections/public/connections");
    await sessionAccessForMachine(owner.machineId, false, true, owner.environmentId).delete(
      owner.sessionId,
      owner.projectId,
      owner.authorityGeneration ?? undefined,
    );
    forgetHostSessionShell(sessionId);
    await flushHostSessionBindings(sessionId);
    clearComposerDraft(sessionId);
    retireToolsDraftsForSession(sessionId);
    return;
  }
  // Native deletion can also strip a lead's ownership from stored worker rows.
  return sessionPersistence.run("profile", `delete:${sessionId}`, async (work) => {
    deletedSessionIds.add(sessionId);
    try {
      // A lead with workers still has writes in flight. Finish those before
      // the deletion transaction strips their ownership metadata.
      const pendingWrites = [...sessionWriteQueues.entries()]
        .filter(
          ([queuedSessionId]) =>
            queuedSessionId === sessionId ||
            sessionWriteLeadById.get(queuedSessionId) === sessionId,
        )
        .map(([, pending]) => pending);
      if (pendingWrites.length > 0) await Promise.all(pendingWrites);
      await enqueueSessionWrite(
        sessionId,
        async (deletion) => {
          await invoke<void>("session_delete", { sessionId, imagePaths });
          deletion.confirmRecovery();
        },
        false,
        work,
        "delete",
      );
      persistenceBaselines.delete(sessionId);
      sessionPersistence.forget?.([sessionId]);
      removeSessionAdditionalDirs(sessionId);
      // The cache's change listener deletes the saved draft row.
      clearComposerDraft(sessionId, work);
      retireToolsDraftsForSession(sessionId);
      // IDs are never reused after explicit deletion. A delayed hydration,
      // recovery or sibling snapshot may still arrive long after one minute.
      // Native deletion also retains this decision across renderer restarts.
      work.confirmRecovery();
    } catch (error) {
      deletedSessionIds.delete(sessionId);
      throw error;
    }
  });
}

/** Ids the project lists, split by owner: Native rows, and Host-owned shells (deleted through their Host). */
async function listedProjectSessionIds(
  cwd: string,
): Promise<{ native: string[]; hostOwned: string[] }> {
  const normalized = normalizeProjectPath(cwd);
  // Ids only: the summary list runs git and provenance work for every row.
  const rows = await invoke<string[]>("session_ids_by_project", { cwd: normalized });
  return {
    native: rows.filter((id) => !hasHostSessionOwnerFence(id)),
    hostOwned: hostSessionShellSummaries()
      .filter((entry) => normalizeProjectPath(entry.cwd) === normalized)
      .map((entry) => entry.id),
  };
}

/** How many conversations `listSessionsByProject` would return, without loading them. */
export async function countSessionsByProject(cwd: string): Promise<number> {
  if (!cwd || cwd === "~") return 0;
  const { native, hostOwned } = await listedProjectSessionIds(cwd);
  return native.length + hostOwned.length;
}

type ProjectDeleteOutcome = {
  deleted: string[];
  skipped: string[];
  failed: { sessionId: string; error: string } | null;
  notAttempted: string[];
};

/** At most this many Native conversations per call: bounds one write-lane hold and one failure's reach. */
const PROJECT_DELETE_BATCH = 200;

async function deleteNativeProjectBatch(
  cwd: string,
  sessionIds: string[],
): Promise<ProjectDeleteOutcome> {
  const batch = new Set(sessionIds);
  return sessionPersistence.run(sessionIds, "delete-project", async (work) => {
    for (const id of sessionIds) deletedSessionIds.add(id);
    let outcome: ProjectDeleteOutcome;
    try {
      // A lead with workers still has writes in flight. Finish those before
      // the deletion transaction strips their ownership metadata.
      const pendingWrites = [...sessionWriteQueues.entries()]
        .filter(
          ([queuedId]) =>
            batch.has(queuedId) || batch.has(sessionWriteLeadById.get(queuedId) ?? ""),
        )
        .map(([, pending]) => pending);
      if (pendingWrites.length > 0) await Promise.all(pendingWrites);
      outcome = await invoke<ProjectDeleteOutcome>("session_delete_by_project", {
        cwd,
        sessionIds,
      });
    } catch (error) {
      for (const id of sessionIds) deletedSessionIds.delete(id);
      throw error;
    }
    const gone = new Set(outcome.deleted);
    // A conversation that was kept can be saved again.
    for (const id of sessionIds) if (!gone.has(id)) deletedSessionIds.delete(id);
    for (const id of outcome.deleted) {
      persistenceBaselines.delete(id);
      removeSessionAdditionalDirs(id);
      // The cache's change listener deletes the saved draft row.
      clearComposerDraft(id, work);
      retireToolsDraftsForSession(id);
    }
    sessionPersistence.forget?.(outcome.deleted);
    work.confirmRecovery();
    return outcome;
  });
}

/**
 * Delete every conversation `listSessionsByProject` shows for the project:
 * Native rows in bulk, Host-owned ones through their owning Host. Stops at the
 * first failure and says how far it got; what was deleted stays deleted, the
 * rest is untouched, so the caller keeps the project and can retry.
 */
export async function deleteSessionsByProject(cwd: string): Promise<number> {
  if (!cwd || cwd === "~") return 0;
  const normalized = normalizeProjectPath(cwd);
  const { native, hostOwned } = await listedProjectSessionIds(cwd);
  const total = native.length + hostOwned.length;
  let deleted = 0;
  let settled = 0;
  const stopped = (error: unknown) => {
    const detail = errorText(error);
    return new Error(
      `Deleted ${deleted} of ${total} conversations; ${total - settled} could not be removed and the project was kept. ${detail}`,
      { cause: error },
    );
  };
  for (let start = 0; start < native.length; start += PROJECT_DELETE_BATCH) {
    let outcome: ProjectDeleteOutcome;
    try {
      outcome = await deleteNativeProjectBatch(
        normalized,
        native.slice(start, start + PROJECT_DELETE_BATCH),
      );
    } catch (error) {
      throw stopped(error);
    }
    deleted += outcome.deleted.length;
    // A skipped row is no longer filed under the project, so it is not ours to delete.
    settled += outcome.deleted.length + outcome.skipped.length;
    if (outcome.failed) throw stopped(new Error(outcome.failed.error));
  }
  for (const id of hostOwned) {
    try {
      await deleteSession(id);
    } catch (error) {
      throw stopped(error);
    }
    deleted += 1;
    settled += 1;
  }
  return deleted;
}

/** Delete a draft-only record while allowing its still-open blank session id to be saved later. */
export async function discardDraftSessionRecord(sessionId: string): Promise<void> {
  if (hostSessionBinding({ id: sessionId })) return;
  await enqueueSessionWrite(
    sessionId,
    async (work) => {
      await invoke<void>("session_delete", { sessionId, imagePaths: [], allowRecreate: true });
      work.confirmRecovery();
    },
    false,
    undefined,
    "delete",
  );
  persistenceBaselines.delete(sessionId);
  sessionPersistence.forget?.([sessionId]);
}

export async function setSessionArchived(sessionId: string, archived: boolean): Promise<void> {
  if (await updateOwnedSessionMetadata(sessionId, { archived })) return;
  await enqueueSessionWrite(
    sessionId,
    async (work) => {
      await invoke<void>("session_set_archived", { sessionId, archived });
      work.confirmRecovery();
    },
    false,
    undefined,
    "archived",
  );
}

export async function updateOwnedSessionMetadata(
  sessionId: string,
  patch: {
    title?: string;
    archived?: boolean;
    pinned?: boolean;
    linkedWorkItem?: LinkedWorkItem | null;
  },
): Promise<boolean> {
  await flushHostSessionBindings(sessionId);
  const owner = hostSessionBinding({ id: sessionId });
  if (!owner) return false;
  if (!owner.created)
    throw new Error("Verify this conversation's pending creation before changing it.");
  const { sessionAccessForMachine } = await import("../../connections/public/connections");
  await sessionAccessForMachine(owner.machineId, false, true, owner.environmentId).update(
    owner.sessionId,
    {
      ...patch,
      projectId: owner.projectId,
      ...(owner.authorityGeneration === null
        ? {}
        : { authorityGeneration: owner.authorityGeneration }),
    },
  );
  patchHostSessionShellMetadata(sessionId, {
    ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
    ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
  });
  const cached = restoreHostSessionShell(sessionId);
  if (cached && (patch.title !== undefined || patch.linkedWorkItem !== undefined))
    saveHostSessionBinding(
      {
        ...cached,
        ...(patch.title === undefined ? {} : { title: patch.title }),
        ...(patch.linkedWorkItem === undefined
          ? {}
          : { linkedWorkItem: patch.linkedWorkItem ?? undefined }),
      },
      owner,
    );
  await flushHostSessionBindings(sessionId);
  return true;
}

export async function setSessionPinned(sessionId: string, pinned: boolean): Promise<void> {
  if (await updateOwnedSessionMetadata(sessionId, { pinned })) return;
  await sessionPersistence.run([sessionId], "pinned", async (work) => {
    await invoke<void>("session_set_pinned", { sessionId, pinned });
    work.confirmRecovery();
  });
}

export async function setSessionLinkedWorkItem(
  sessionId: string,
  value: LinkedWorkItem | undefined,
): Promise<void> {
  const linkedWorkItem = sanitizeLinkedWorkItem(value);
  if (await updateOwnedSessionMetadata(sessionId, { linkedWorkItem: linkedWorkItem ?? null }))
    return;
  await enqueueSessionWrite(
    sessionId,
    async (work) => {
      await invoke<void>("session_set_linked_work_item", {
        sessionId,
        linkedWorkItem: linkedWorkItem ?? null,
      });
      work.confirmRecovery();
    },
    false,
    undefined,
    "linked-work-item",
  );
}

/** Drain pending saves before a worktree removal changes stored session context. */
export async function flushSessionWrites(): Promise<void> {
  await Promise.all([...sessionWriteQueues.values()]);
}

/** Strict renderer accounting only; this does not close producers or prove native idle. */
export async function flushSessionWritesStrict(
  scope: PersistenceScope = "profile",
  current?: PersistenceWork,
): Promise<void> {
  // Flush actual accepted model projections even when their debounce/live
  // interval has not admitted a DB job yet. A flush parent admits descendants;
  // it does not turn ordinary storage ACKs into a Native/FULL checkpoint.
  const pending = pendingSessionOutputSnapshots(scope === "profile" ? undefined : scope).filter(
    (session) => shouldPersistSession(session) && !deletedSessionIds.has(session.id),
  );
  for (const session of pending)
    await persistSession(session, undefined, false, undefined, current);
  await sessionPersistence.settle(scope, current);
}

/**
 * `session_set_in_flight` runs off the main thread, so two replaces could
 * otherwise land in either order and restore a stale busy snapshot.
 */
let inFlightWrite: Promise<unknown> = Promise.resolve();

export async function replaceInFlightSessions(
  refs: { sessionId: string; cwd: string }[],
): Promise<void> {
  // Tool windows must not replace the main window's recovery list.
  if (readToolWindow()) return;
  const run = sessionPersistence.run("profile", "in-flight", (work) =>
    inFlightWrite
      .catch(() => undefined)
      .then(async () => {
        await invoke("session_set_in_flight", {
          sessions: refs.map((ref) => ({
            sessionId: ref.sessionId,
            cwd: normalizeProjectPath(ref.cwd),
          })),
        });
        work.confirmRecovery();
      }),
  );
  inFlightWrite = run;
  await run;
}

/** Kept across Vite reloads; boot must not delete the only copy. */
export async function listInFlightSessions(): Promise<{ sessionId: string; cwd: string }[]> {
  const rows = await invoke<{ sessionId: string; cwd: string }[]>("session_list_in_flight");
  return Array.isArray(rows) ? rows : [];
}

/** Destructive: the first window to boot after a quit owns these chats. */
export async function takeInFlightSessions(): Promise<{ sessionId: string; cwd: string }[]> {
  const rows = await sessionPersistence.run("profile", "take-in-flight", () =>
    invoke<{ sessionId: string; cwd: string }[]>("session_take_in_flight"),
  );
  return Array.isArray(rows) ? rows : [];
}

/**
 * `workspace_set_snapshot` runs off the main thread, so two saves could
 * otherwise finish out of order and keep an older layout.
 */
let workspaceWrite: Promise<unknown> = Promise.resolve();

import { isPrimaryWorkspaceWindow, trackPrimaryWorkspaceWindow } from "./primaryWorkspaceWindow";
export { isPrimaryWorkspaceWindow, trackPrimaryWorkspaceWindow };

void trackPrimaryWorkspaceWindow().catch((error: unknown) =>
  console.warn("Primary workspace window tracking failed", error),
);

export async function saveWorkspaceSnapshot(
  snapshot: unknown,
  recoveryReceipt?: string,
): Promise<void> {
  if (readToolWindow() || !isPrimaryWorkspaceWindow()) return;
  const durableSnapshot =
    snapshot && typeof snapshot === "object"
      ? {
          ...snapshot,
          ...(hasInitializedSessionRecovery() ? { sessionRecovery: getSessionRecovery() } : {}),
          ...(serverTerminalRestoreState.getSnapshot().initialized
            ? { serversRestore: serverTerminalRestoreState.getSnapshot().restore ?? null }
            : {}),
        }
      : snapshot;
  const run = sessionPersistence.run("profile", "workspace", (work) =>
    workspaceWrite
      .catch(() => undefined)
      .then(async () => {
        // Detached windows skip boot recovery. Do not let their quit snapshot
        // erase a journal captured by the primary window. A failed read aborts.
        if (
          durableSnapshot &&
          typeof durableSnapshot === "object" &&
          !("sessionRecovery" in durableSnapshot)
        ) {
          const saved = await loadWorkspaceSnapshot();
          if (saved && typeof saved === "object" && "sessionRecovery" in saved) {
            Object.assign(durableSnapshot, { sessionRecovery: saved.sessionRecovery });
          }
        }
        await invoke("workspace_set_snapshot", { snapshot: durableSnapshot, recoveryReceipt });
        work.confirmRecovery();
      }),
  );
  workspaceWrite = run;
  await run;
}

export async function loadWorkspaceSnapshot(): Promise<unknown | null> {
  const raw = await invoke<unknown | null>("workspace_get_snapshot");
  return raw ?? null;
}

function sanitizeBlock(block: Block, options?: { hydrate?: boolean }): Block | null {
  const next: Block = {
    id: block.id,
    role: block.role,
    text: block.text,
  };
  // A delegation stamp marks a notice as not owner input; native storage accepts it on a new
  // block. Every other stamp is Host-written and only read back.
  const author = block.role === "user" && sessionMessageAuthor(block.author);
  if (author && (options?.hydrate || author.kind === "delegation")) next.author = author;
  if (block.attachments?.length) {
    next.attachments = block.attachments.map(persistableAttachment);
  }
  const image = sanitizeGeneratedImage(block.image);
  const inlineVisual = block.role === "tool" ? inlineVisualValue(block.inlineVisual) : undefined;
  if (inlineVisual) next.inlineVisual = inlineVisual;
  if (block.role === "image") {
    const generation = block.imageGeneration;
    const itemId = sanitizeNestedId(generation?.itemId);
    const status = generation?.status;
    const aspectRatio = generation?.aspectRatio;
    if (
      itemId &&
      status !== undefined &&
      (image
        ? status === "completed"
        : status === "running" || status === "failed" || status === "stopped")
    ) {
      next.imageGeneration = {
        itemId,
        status: options?.hydrate && status === "running" ? "stopped" : status,
        ...(typeof aspectRatio === "number" && Number.isFinite(aspectRatio) && aspectRatio > 0
          ? { aspectRatio }
          : {}),
      };
    }
    if (!image && !next.imageGeneration) return null;
  }
  if (image) next.image = image;
  if (block.startedAt != null) next.startedAt = block.startedAt;
  if (block.durationMs != null) next.durationMs = block.durationMs;
  if (block.role === "user" && block.turnOutcome === "stopped") {
    next.turnOutcome = "stopped";
    const turnStoppedAt = sanitizeTimestamp(block.turnStoppedAt);
    if (turnStoppedAt != null) next.turnStoppedAt = turnStoppedAt;
  }
  const turnModel = sanitizeTurnModel(block.turnModel);
  if (block.role === "user" && turnModel) next.turnModel = turnModel;
  if (block.role === "user" && block.draft) next.draft = true;
  if (block.role === "user" && block.workspacePreparationPending === true)
    next.workspacePreparationPending = true;
  if (
    block.role === "user" &&
    block.draft &&
    (block.followUpDelivery === "pending" ||
      block.followUpDelivery === "undelivered" ||
      block.followUpDelivery === "uncertain")
  )
    next.followUpDelivery = block.followUpDelivery;
  if (block.role === "user" && block.bycoda) next.bycoda = true;
  if (block.role === "user" && (block.intent === "plan" || block.intent === "orchestrate"))
    next.intent = block.intent;
  if (
    block.role === "user" &&
    typeof block.appRequestId === "string" &&
    /^[A-Za-z0-9_-]{1,512}$/.test(block.appRequestId)
  )
    next.appRequestId = block.appRequestId;
  if (
    block.role === "user" &&
    typeof block.providerTurnId === "string" &&
    isPersistableId(block.providerTurnId)
  )
    next.providerTurnId = block.providerTurnId;
  if (
    block.role === "user" &&
    typeof block.orchestrationLeadId === "string" &&
    isPersistableId(block.orchestrationLeadId)
  )
    next.orchestrationLeadId = block.orchestrationLeadId;
  // Without this the transcript would show the app's orchestration turns as
  // the user's own after a reload.
  if (block.role === "user" && block.internal) next.internal = true;
  if (block.role === "user" && Array.isArray(block.questionAnswers)) {
    const questionAnswers = block.questionAnswers.filter(
      (entry) =>
        entry &&
        typeof entry.prompt === "string" &&
        Array.isArray(entry.answers) &&
        entry.answers.length > 0 &&
        entry.answers.every((answer) => typeof answer === "string"),
    );
    if (questionAnswers.length) next.questionAnswers = questionAnswers;
  }
  const turnMetrics = sanitizeTurnMetrics(block.turnMetrics);
  if (block.role === "user" && turnMetrics) next.turnMetrics = turnMetrics;
  if (block.tool)
    next.tool = block.tool.preview
      ? { ...block.tool, preview: boundedToolPreview(block.tool.preview) }
      : block.tool;
  if (block.approval?.decided) {
    next.approval = {
      requestId: block.approval.requestId,
      decided: block.approval.decided,
    };
  } else if (block.approval && !block.approval.decided) {
    // Drop stale live approval prompts; request ids don't survive restarts.
    if (block.role === "approval") return null;
  }
  const agentRun = sanitizeAgentRun(block.agentRun);
  if (agentRun) next.agentRun = agentRun;
  const taskList = sanitizeTaskList(block.taskList);
  if (taskList) next.taskList = taskList;
  else if (block.role === "tasks") return null;
  const plan = sanitizePlan(block.plan, block.text);
  if (block.orchestration) next.orchestration = restoreOrchestrationProposal(block.orchestration);
  if (plan) next.plan = plan;
  else if (block.role === "plan") {
    next.plan = { status: "ready", originalText: block.text };
  }
  const handoff = sanitizeHandoff(block.handoff);
  if (handoff) next.handoff = handoff;
  else if (block.role === "handoff") return null;
  const secondOpinion = sanitizeSecondOpinion(block.secondOpinion);
  if (secondOpinion) next.secondOpinion = secondOpinion;
  if (block.role === "user") {
    const btwThreads = sanitizeBtwThreads(block.btwThreads, options?.hydrate === true);
    if (btwThreads) next.btwThreads = btwThreads;
  }
  const noteCard = sanitizeNoteCard(block.noteCard);
  if (noteCard) next.noteCard = noteCard;
  if (block.role === "user" && typeof block.ciContext === "string" && block.ciContext) {
    next.ciContext = block.ciContext;
  }
  // Interjection chrome survives restarts only on system blocks; a malformed
  // payload keeps the ordinary system row rather than losing its body.
  if (block.role === "system") {
    // A compaction still running when saved did not survive the restart.
    if (block.statusRunningSince != null) return null;
    const interjection = sanitizeInterjection(block.interjection);
    if (interjection) next.interjection = interjection;
    if (block.notice === "error" || block.notice === "interrupt" || block.notice === "info") {
      next.notice = block.notice;
    }
    if (block.notice === "interrupt" && block.autoContinueArmed === true) {
      next.autoContinueArmed = true;
    }
    if (block.shell) next.shell = sanitizeShellRun(block.shell);
    if (block.modelSwitch) next.modelSwitch = sanitizeModelSwitch(block.modelSwitch);
    const origin = block.branchOrigin;
    const originSession = sanitizeNestedId(origin?.sessionId);
    const originBlock = sanitizeNestedId(origin?.blockId);
    if (origin && originSession && originBlock && typeof origin.title === "string")
      next.branchOrigin = {
        sessionId: originSession,
        blockId: originBlock,
        title: origin.title.slice(0, 200),
      };
  }
  return next;
}

/** A run still in flight when it was saved did not survive the restart. */
function sanitizeShellRun(value: Block["shell"]): Block["shell"] {
  if (!value || typeof value !== "object") return undefined;
  if (typeof value.command !== "string" || !value.command) return undefined;
  return {
    command: value.command,
    output: typeof value.output === "string" ? value.output : "",
    exitCode:
      typeof value.exitCode === "number" && !value.running && !value.terminationFailed
        ? value.exitCode
        : null,
    ...(value.timedOut ? { timedOut: true } : {}),
    ...(value.truncated ? { truncated: true } : {}),
    ...(typeof value.terminationFailed === "string" && value.terminationFailed
      ? { terminationFailed: value.terminationFailed }
      : {}),
  };
}

function sanitizeNestedId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const id = value.trim();
  if (!id || id.length > 256 || /[\u0000-\u001f]/.test(id)) return undefined;
  return id;
}
function sanitizeStringRecord(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const next: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value)) {
    const safeKey = sanitizeNestedId(key);
    const safeValue = sanitizeNestedId(raw);
    if (safeKey && safeValue) next[safeKey] = safeValue;
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

function sanitizeTimestamp(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function sanitizeBtwMessage(value: unknown): BtwMessage | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const id = sanitizeNestedId(record.id);
  const text = typeof record.text === "string" ? record.text : undefined;
  const createdAt = sanitizeTimestamp(record.createdAt);
  const role = record.role === "user" || record.role === "assistant" ? record.role : undefined;
  if (!id || text == null || createdAt == null || !role) return undefined;
  const blocks = Array.isArray(record.blocks)
    ? record.blocks.flatMap((block) => {
        const next = sanitizeBlock(block as Block);
        return next ? [next] : [];
      })
    : [];
  return {
    id,
    role,
    text,
    createdAt,
    ...(blocks.length > 0 ? { blocks } : {}),
  };
}

function sanitizeBtwThreads(value: unknown, hydrate: boolean): BtwThread[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const threads = value.flatMap((entry): BtwThread[] => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return [];
    }
    const record = entry as Record<string, unknown>;
    const id = sanitizeNestedId(record.id);
    const sourceEndBlockId = sanitizeNestedId(record.sourceEndBlockId);
    const createdAt = sanitizeTimestamp(record.createdAt);
    const updatedAt = sanitizeTimestamp(record.updatedAt);
    const status =
      record.status === "running" || record.status === "ready" || record.status === "error"
        ? record.status
        : undefined;
    const messages = Array.isArray(record.messages)
      ? record.messages.flatMap((message) => {
          const next = sanitizeBtwMessage(message);
          return next ? [next] : [];
        })
      : [];
    if (
      !id ||
      !sourceEndBlockId ||
      createdAt == null ||
      updatedAt == null ||
      !status ||
      messages.length === 0
    ) {
      return [];
    }
    const error = typeof record.error === "string" ? record.error.trim() : "";
    const errorCode = isBtwErrorCode(record.errorCode) ? record.errorCode : undefined;
    const model = typeof record.model === "string" ? record.model.trim() : "";
    const harness =
      typeof record.harness === "string" &&
      record.harness.trim() &&
      HARNESSES.includes(record.harness as HarnessId)
        ? (record.harness as HarnessId)
        : undefined;
    const modelSettings = sanitizeStringRecord(record.modelSettings);
    const providerThreadId = sanitizeNestedId(record.providerThreadId);
    const providerAccountId = sanitizeNestedId(record.providerAccountId);
    const interrupted = hydrate && status === "running";
    return [
      {
        id,
        sourceEndBlockId,
        createdAt,
        updatedAt,
        status: interrupted ? "error" : status,
        messages,
        ...(harness ? { harness } : {}),
        ...(model ? { model } : {}),
        ...(modelSettings ? { modelSettings } : {}),
        ...(providerThreadId ? { providerThreadId } : {}),
        ...(providerAccountId ? { providerAccountId } : {}),
        ...(interrupted
          ? {
              error: error || "This by-the-way request was interrupted before reload.",
              ...(errorCode ? { errorCode } : error ? {} : { errorCode: "interrupted" as const }),
            }
          : {
              ...(error ? { error } : {}),
              ...(errorCode ? { errorCode } : {}),
            }),
      },
    ];
  });
  return threads.length > 0 ? threads : undefined;
}

function sanitizeGeneratedImage(value: unknown): GeneratedImageMeta | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const path = typeof record.path === "string" ? record.path.trim() : "";
  const name = typeof record.name === "string" ? record.name.trim() : "";
  const mimeType = typeof record.mimeType === "string" ? record.mimeType.trim() : "";
  const size = record.size;
  if (
    !path ||
    !name ||
    !mimeType.startsWith("image/") ||
    typeof size !== "number" ||
    !Number.isSafeInteger(size) ||
    size <= 0
  ) {
    return undefined;
  }
  const alt = typeof record.alt === "string" ? record.alt.trim() : "";
  return {
    path,
    name,
    mimeType,
    size,
    ...(alt ? { alt } : {}),
  };
}

function sanitizeTurnMetrics(value: unknown): TurnMetrics | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const rec = value as Record<string, unknown>;
  const number = (key: keyof TurnMetrics): number | undefined => {
    const candidate = rec[key];
    return typeof candidate === "number" && Number.isFinite(candidate) && candidate >= 0
      ? candidate
      : undefined;
  };
  const metrics: TurnMetrics = {
    ...(number("inputTokens") != null ? { inputTokens: number("inputTokens") } : {}),
    ...(number("outputTokens") != null ? { outputTokens: number("outputTokens") } : {}),
    ...(number("cacheReadTokens") != null ? { cacheReadTokens: number("cacheReadTokens") } : {}),
    ...(number("cacheWriteTokens") != null ? { cacheWriteTokens: number("cacheWriteTokens") } : {}),
    ...(number("cacheHitPercent") != null ? { cacheHitPercent: number("cacheHitPercent") } : {}),
  };
  return Object.keys(metrics).length > 0 ? metrics : undefined;
}

function sanitizeTurnModel(value: unknown): TurnModel | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const harness = record.harness;
  const id = typeof record.id === "string" ? record.id.trim() : "";
  const name = typeof record.name === "string" ? record.name.trim() : "";
  if (typeof harness !== "string" || !HARNESSES.includes(harness as HarnessId) || !id || !name) {
    return undefined;
  }
  return { harness: harness as HarnessId, id, name };
}

function sanitizeInterjection(value: Block["interjection"]): InterjectionMeta | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const customType = typeof record.customType === "string" ? record.customType.trim() : "";
  if (!customType) return undefined;
  const severity = record.severity;
  return {
    customType,
    ...(severity === "nit" || severity === "concern" || severity === "blocker" ? { severity } : {}),
  };
}

function sanitizePlan(value: unknown, text: string): PlanBlockMeta | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const status = record.status;
  if (status !== "streaming" && status !== "ready" && status !== "building" && status !== "built") {
    return null;
  }
  const key = typeof record.key === "string" ? record.key.trim() : "";
  const originalText = typeof record.originalText === "string" ? record.originalText : text;
  const approvedText = typeof record.approvedText === "string" ? record.approvedText : "";
  return {
    ...(key ? { key } : {}),
    // A restarted app cannot still be executing this approval.
    status: status === "streaming" || status === "building" ? "ready" : status,
    ...(originalText ? { originalText } : {}),
    ...(approvedText ? { approvedText } : {}),
    ...(record.edited === true ? { edited: true } : {}),
  };
}

/**
 * How much of a delegated run's trail a saved session keeps. Reopening a
 * session is for reading what the subagent concluded, not for replaying every
 * call it made, and a long run would otherwise dominate the snapshot.
 */
const PERSISTED_AGENT_STEPS = 100;

function sanitizeAgentRun(value: unknown): AgentRunMeta | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.steps)) return null;
  const steps = record.steps.flatMap((entry): AgentStep[] => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const row = entry as Record<string, unknown>;
    const id = typeof row.id === "string" ? row.id : "";
    const kind = row.kind;
    if (!id || (kind !== "tool" && kind !== "message" && kind !== "reasoning")) {
      return [];
    }
    const text = typeof row.text === "string" ? row.text : "";
    return [
      {
        id,
        kind,
        text,
        ...(typeof row.toolKind === "string" ? { toolKind: row.toolKind } : {}),
        ...(typeof row.status === "string" ? { status: row.status } : {}),
        ...(typeof row.detail === "string" ? { detail: row.detail } : {}),
        ...(row.preview && typeof row.preview === "object"
          ? {
              preview: boundedToolPreview(
                row.preview as AgentStep["preview"],
                PERSISTED_AGENT_OUTPUT_STEP_CHARS,
              ),
            }
          : {}),
        ...persistedOutput(row),
      },
    ];
  });
  const name = typeof record.name === "string" ? record.name.trim() : "";
  const prompt =
    typeof record.prompt === "string" && record.prompt.trim()
      ? capHeadTail(record.prompt.trim(), PERSISTED_AGENT_PROMPT_CHARS).text
      : "";
  if (!name && steps.length === 0) return null;
  return {
    name: name || "Subagent",
    ...(typeof record.model === "string" && record.model.trim()
      ? { model: record.model.trim() }
      : {}),
    ...(typeof record.agentType === "string" && record.agentType.trim()
      ? { agentType: record.agentType.trim() }
      : {}),
    ...(prompt ? { prompt } : {}),
    steps: budgetStepOutputs(steps.slice(-PERSISTED_AGENT_STEPS), PERSISTED_AGENT_OUTPUT_RUN_CHARS),
    ...(isEpochMs(record.startedAt) ? { startedAt: record.startedAt } : {}),
    ...(isEpochMs(record.endedAt) ? { endedAt: record.endedAt } : {}),
  };
}

/**
 * A saved session keeps a short form of each tool result: enough to see what a
 * call returned, not a replay of it. Live runs hold far more (agentOutput.ts).
 */
function persistedOutput(
  row: Record<string, unknown>,
): Pick<AgentStep, "output" | "outputTruncated"> {
  const capped =
    typeof row.output === "string"
      ? capStepOutput(row.output, PERSISTED_AGENT_OUTPUT_STEP_CHARS)
      : undefined;
  const truncated = capped?.truncated || row.outputTruncated === true;
  return {
    ...(capped ? { output: capped.output } : {}),
    ...(truncated ? { outputTruncated: true } : {}),
  };
}

function isEpochMs(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function sanitizeTaskList(value: unknown): TaskListMeta | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.items)) return null;
  const items = record.items.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const row = item as Record<string, unknown>;
    const text = typeof row.text === "string" ? row.text.trim() : "";
    const status = row.status;
    if (
      !text ||
      (status !== "pending" &&
        status !== "in_progress" &&
        status !== "completed" &&
        status !== "cancelled")
    ) {
      return [];
    }
    const id =
      typeof row.id === "string"
        ? row.id.trim()
        : typeof row.id === "number" && Number.isFinite(row.id)
          ? String(row.id)
          : "";
    return [{ ...(id ? { id } : {}), text, status }] satisfies TaskListMeta["items"];
  });
  if (items.length === 0) return null;
  const key = typeof record.key === "string" ? record.key.trim() : "";
  const providerSessionId =
    typeof record.providerSessionId === "string" ? record.providerSessionId.trim() : "";
  const explanation = typeof record.explanation === "string" ? record.explanation.trim() : "";
  return {
    ...(key ? { key } : {}),
    ...(providerSessionId ? { providerSessionId } : {}),
    ...(explanation ? { explanation } : {}),
    items,
  };
}

export function normalizeSummary(summary: SessionSummary): SessionSummary {
  const linkedWorkItem = sanitizeLinkedWorkItem(summary.linkedWorkItem);
  const { managedBy: rawManagement, ...rest } = summary;
  const managedBy = assistantSessionManagement(rawManagement);
  return {
    ...rest,
    ...(managedBy ? { managedBy } : {}),
    harness: asHarness(summary.harness),
    runtimeMode: asRuntimeMode(summary.runtimeMode),
    ...(summary.providerSessionId ? { providerSessionId: summary.providerSessionId } : {}),
    ...(summary.branch ? { branch: summary.branch } : {}),
    ...(summary.repo ? { repo: summary.repo } : {}),
    additions: summary.additions ?? 0,
    deletions: summary.deletions ?? 0,
    archived: summary.archived || undefined,
    pinned: summary.pinned || undefined,
    draft: summary.draft || undefined,
    linkedWorkItem,
    ...(typeof summary.automationId === "string" && isPersistableId(summary.automationId)
      ? { automationId: summary.automationId }
      : {}),
  };
}

function recordToSession(record: SessionRecord, validatedBlocks?: Block[]): Session {
  const blocks =
    validatedBlocks ??
    (Array.isArray(record.blocks)
      ? record.blocks
          .map((block) => sanitizeBlock(block, { hydrate: true }))
          .filter((block): block is Block => block != null)
      : []);
  const linkedWorkItem = sanitizeLinkedWorkItem(record.linkedWorkItem);
  const rewindHistory = sanitizeRewindHistory(record.rewindHistory);
  const adoptedDivergence = parseAdoptedDivergence(record.adoptedDivergence);
  const adoptedBase = parseAdoptedBase(record.adoptedBase);
  // Removed Gemini CLI sessions continue in a fresh Antigravity conversation.
  const legacyGemini = record.harness === LEGACY_GEMINI;
  return {
    ...(assistantSessionManagement(record.managedBy)
      ? { managedBy: assistantSessionManagement(record.managedBy) }
      : {}),
    id: record.id,
    cwd: record.cwd,
    harness: asHarness(record.harness),
    model: record.model,
    modelSettings:
      record.modelSettings && typeof record.modelSettings === "object" ? record.modelSettings : {},
    runtimeMode: asRuntimeMode(record.runtimeMode),
    title: record.title,
    blocks: adoptedBase ? bindStoredAdoptedImageReaders(record.id, blocks) : blocks,
    busy: false,
    orchestrationLeadId:
      record.orchestrationLeadId ??
      blocks.find((block) => block.orchestrationLeadId && block.orchestrationLeadId !== record.id)
        ?.orchestrationLeadId,
    ...(record.providerSessionId && !legacyGemini
      ? { providerSessionId: record.providerSessionId }
      : {}),
    ...(record.providerAccountId && !legacyGemini
      ? { providerAccountId: record.providerAccountId }
      : {}),
    ...(record.branch ? { branch: record.branch } : {}),
    ...(record.worktreeCwd ? { worktreeCwd: record.worktreeCwd } : {}),
    ...(record.workspaceMode === "current" || record.workspaceMode === "worktree"
      ? { workspaceMode: record.workspaceMode }
      : {}),
    ...(record.cwd === "~"
      ? { scratchWorkspace: record.workspaceMode === "scratch" ? true : undefined }
      : {}),
    ...(record.workspaceId ? { workspaceId: record.workspaceId } : {}),
    ...(Number.isSafeInteger(record.workspaceRevision) && record.workspaceRevision! >= 0
      ? { workspaceRevision: record.workspaceRevision! }
      : {}),
    ...(record.worktreeRemoved ? { worktreeRemoved: true } : {}),
    ...(linkedWorkItem ? { linkedWorkItem } : {}),
    ...(record.automationId && isPersistableId(record.automationId)
      ? { automationId: record.automationId }
      : {}),
    ...(rewindHistory ? { rewindHistory } : {}),
    ...(typeof record.pendingContextReplay === "string" && record.pendingContextReplay
      ? { pendingContextReplay: record.pendingContextReplay.slice(0, 24_000) }
      : {}),
    // A restored divergence is only a record of what was flagged. It locks
    // nothing (`adoptedSyncConflict`) until a pass proves it against a
    // reachable host, so an unreachable or downgraded host cannot hold sending.
    ...(adoptedDivergence ? { adoptedDivergence } : {}),
    ...(adoptedBase ? { adoptedBase } : {}),
    ...(contextFromRecord(record) ?? {}),
  };
}

/**
 * Last known reading from a stored session. The harness re-reports on the next
 * turn, so this only has to survive until then.
 */
function contextFromRecord(record: SessionRecord): { context: ContextUsage } | undefined {
  const used = record.contextUsed;
  if (typeof used !== "number" || !Number.isFinite(used) || used <= 0) {
    return undefined;
  }
  const window = record.contextWindow;
  return {
    context:
      typeof window === "number" && Number.isFinite(window) && window > 0
        ? { used, window }
        : { used },
  };
}

const LEGACY_GEMINI = "gemini";

function asHarness(value: string): HarnessId {
  if (value === LEGACY_GEMINI) return "antigravity";
  return (HARNESSES as string[]).includes(value) ? (value as HarnessId) : "cursor";
}

const HANDOFF_STATUSES: HandoffStatus[] = ["preparing", "ready", "failed", "cancelled"];

function sanitizeHandoff(value: Block["handoff"]): HandoffMeta | undefined {
  if (!value) return undefined;
  if (!(HARNESSES as string[]).includes(value.from)) return undefined;
  if (!(HARNESSES as string[]).includes(value.to)) return undefined;
  if (!HANDOFF_STATUSES.includes(value.status)) return undefined;
  const interrupted = value.status === "preparing";
  const source = value.source;
  const settings =
    source?.fromSettings &&
    typeof source.fromSettings === "object" &&
    !Array.isArray(source.fromSettings) &&
    Object.values(source.fromSettings).every((setting) => typeof setting === "string")
      ? { ...source.fromSettings }
      : undefined;
  const capturedSource =
    (interrupted || value.status === "failed" || value.status === "cancelled") &&
    source &&
    source.from === value.from &&
    settings &&
    typeof source.fromModel === "string" &&
    source.fromModel.trim()
      ? {
          from: source.from,
          fromModel: source.fromModel,
          fromSettings: settings,
          ...(typeof source.fromProviderSessionId === "string" &&
          isPersistableId(source.fromProviderSessionId)
            ? { fromProviderSessionId: source.fromProviderSessionId }
            : {}),
          ...(typeof source.fromProviderAccountId === "string" &&
          isPersistableId(source.fromProviderAccountId)
            ? { fromProviderAccountId: source.fromProviderAccountId }
            : {}),
          ...(source.fromUsageLimited === true ? { fromUsageLimited: true } : {}),
        }
      : undefined;
  const recoverable =
    value.status === "failed" || value.status === "cancelled" || (interrupted && !!capturedSource);
  return {
    from: value.from,
    to: value.to,
    status: recoverable ? (interrupted ? "cancelled" : value.status) : "ready",
    pending: recoverable ? !capturedSource && !!value.pending : interrupted || !!value.pending,
    ...(capturedSource ? { source: capturedSource } : {}),
    ...(recoverable && typeof value.error === "string" ? { error: value.error } : {}),
  };
}

function sanitizeSecondOpinion(value: Block["secondOpinion"]): SecondOpinionMeta | undefined {
  if (!value) return undefined;
  if (!(HARNESSES as string[]).includes(value.from)) return undefined;
  if (!(HARNESSES as string[]).includes(value.to)) return undefined;
  const request = typeof value.request === "string" ? value.request.trim().slice(0, 240) : "";
  const files =
    typeof value.files === "number" && Number.isFinite(value.files)
      ? Math.max(0, Math.round(value.files))
      : 0;
  return {
    from: value.from,
    to: value.to,
    ...(request ? { request } : {}),
    ...(files > 0 ? { files } : {}),
    ...(value.kind === "handoff" ? { kind: "handoff" as const } : {}),
  };
}

function sanitizeNoteCard(value: Block["noteCard"]): Block["noteCard"] {
  if (!value || typeof value !== "object") return undefined;
  const id = typeof value.id === "string" ? value.id.trim() : "";
  if (!id) return undefined;
  const slug = typeof value.slug === "string" ? value.slug.trim() : "";
  const title = typeof value.title === "string" ? value.title.trim() : "";
  const sourceCwd = typeof value.sourceCwd === "string" ? value.sourceCwd.trim() : "";
  return {
    id,
    slug,
    title,
    ...(sourceCwd ? { sourceCwd } : {}),
  };
}
