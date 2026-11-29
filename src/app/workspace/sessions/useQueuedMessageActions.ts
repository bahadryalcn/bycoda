import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import {
  type Attachment,
  type MessageQueueStatus,
  type Session,
} from "../../../features/sessions/model/session";
import {
  canDispatchQueuedHead,
  canSteerQueuedHeadIntoBackground,
  dequeueQueuedMessage,
  queuedHeadWaitsForSubagents,
  queuedMessageForSubmit,
  queuedSteerRoute,
  reorderSessionQueue,
  restoreQueuedMessage,
  runningTargetOf,
} from "../../../features/sessions/model/messageQueue";
import { delegatedChildrenRunning } from "../../../features/sessions/model/delegatedAgents";
import { createQueuedUndoOrder } from "../../../features/sessions/model/queuedUndoOrder";
import { repairStaleHandoff } from "../../../features/sessions/model/activeSubmits";
import { isPreparingHandoff } from "../../../features/sessions/model/handoff";
import { wasTurnInterrupted } from "../../../features/sessions/model/inFlight";
import { applyQueuedEdit } from "../../../features/sessions/model/queuedMessageEdit";
import {
  settleSharedSend,
  sharedLocalDeliveryUnconfirmed,
  sharedLocalQueueLeaseHeld,
  sharedLocalQueueReady,
  resumeSharedLocalQueue,
} from "../../../features/connections/model/useSharedLocalQueues";
import {
  QueueDeferredError,
  QueueNotReadyError,
  QueueRunLeaseBlockedError,
  QueueRunLeasePendingError,
} from "../../../features/connections/model/sharedQueue";
import {
  nextQueueStatus,
  planResume,
  queueState,
} from "../../../features/connections/model/queueState";
import {
  lateSettlementPossible,
  requestDeliveryReview,
} from "../../../features/sessions/model/deliveryReview";
import { DeliveryUnknownError } from "../../../shared/lib/deliveryUnknown";
import type { QueueActionResult } from "../../../features/sessions/model/queueAction";
import {
  beginDeliveryProgress,
  clearDeliveryProgress,
  readDeliveryProgress,
  updateDeliveryProgress,
} from "../../../features/sessions/model/deliveryProgress";
import { steerAppliesModelSettings, type HarnessEvent } from "../../../integrations/harness";
import { type Submit } from "../helpers/types";
import { isSendStarting } from "./submit/submitStarting";
import { takeRequeuedHeadSignal } from "./submit/submitBusySteer";
import { t } from "../../../shared/i18n";

export interface QueuedMessageActionDeps {
  ensureSessionHistoryForExecution?: (sessionId: string) => Promise<boolean>;
  sessions: Session[];
  movingWindows: Set<string>;
  windowTransferPending: boolean;
  windowTransferPendingRef: MutableRefObject<boolean>;
  movingSessionIds: MutableRefObject<Set<string>>;
  retiringTurns: MutableRefObject<Map<string, number>>;
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  onSubmit: Submit;
  enqueueHarnessEvent: (sessionId: string, event: HarnessEvent) => void;
  flushHarnessEvents: () => void;
  /** Stop-turn action; filled in after this hook is created. */
  onStopRef: MutableRefObject<(sessionId: string) => void>;
}

/** How long Steer waits for Stop before giving up on a restart. */
const STOP_WAIT_MS = 20_000;
/** How long a queue that could not be coordinated (host busy or unreachable,
 * another computer changed it) waits before its head is offered again. Each
 * further failure doubles the wait up to the cap, so an unreachable host is
 * not polled every two seconds for hours. */
const QUEUE_RETRY_MS = 2_000;
const QUEUE_RETRY_MAX_MS = 60_000;
/** How often an idle queue checks whether a failed turn has finished its cleanup. */
const RETIRE_POLL_MS = 400;
/** Refused sends in a row before the queue pauses with a visible reason. */
const MAX_REFUSED_DRAINS = 4;
/** How long a shared queue may wait for the Host before the wait is explained. */
const HOST_WAIT_NOTICE_MS = 8_000;

/**
 * How the queue may send its head now: as a new turn, as a steer into a turn
 * only background commands keep open, or not yet. A head queued for another
 * model waits for the turn to end, since joining it cannot change the model.
 * After the turn, an owner's head also waits for the session's delegated
 * subagents (`queuedHeadWaitsForSubagents`); a subagent's notice is sent at once.
 * The row's own Send stays available to send it earlier.
 */
export function autoSendMode(
  session: Session,
  sessions: readonly Session[],
): "dispatch" | "steer" | undefined {
  if (session.historyLoading || wasTurnInterrupted(session)) return undefined;
  const head = session.queuedMessages?.[0];
  if (canDispatchQueuedHead(session))
    return queuedHeadWaitsForSubagents(head) && delegatedChildrenRunning(sessions, session.id)
      ? undefined
      : "dispatch";
  if (
    head &&
    canSteerQueuedHeadIntoBackground(session) &&
    queuedSteerRoute(session, head, steerAppliesModelSettings(runningTargetOf(session).harness)) !==
      "restart"
  )
    return "steer";
  return undefined;
}

/** Resume cannot decide an unconfirmed delivery: the inline choice takes focus instead. */
function reviewDelivery(sessionId: string): QueueActionResult {
  requestDeliveryReview(sessionId);
  return {
    kind: "waiting",
    message: t("Choose what happened to the unconfirmed message first, then resume."),
  };
}
/** A given-up send may still be answered by its provider: Resume would risk sending it twice. */
const lateAnswerPending = (): QueueActionResult => ({
  kind: "waiting",
  message: t(
    "The provider has not answered yet and may still deliver this message. Resuming now could send it twice. Wait for the answer, or stop the turn.",
  ),
});
/**
 * A manual send of a queued row while the conversation is not free yet (a failed
 * turn is still cleaning up, a send is still starting). The row stays queued and
 * the drain sends it once, so this is a wait, never an error and never "sent".
 */
const waitsForFreeConversation = (session: Session, cleaning: boolean): QueueActionResult => ({
  kind: "waiting",
  message:
    session.queueStatus === "paused"
      ? t("The conversation is still busy. The message stays queued. Try again in a moment.")
      : cleaning
        ? t(
            "The previous turn is still being cleaned up. This message will be sent when it finishes.",
          )
        : t("The conversation is still getting ready. This message will be sent when it is free."),
});
const stillWaiting = (): QueueActionResult => ({
  kind: "waiting",
  message: t("A send is still waiting for confirmation. Try Resume again in a moment."),
});

function recordRunLeaseQueueResult(
  sessionId: string,
  messageId: string,
  failure: QueueRunLeasePendingError | QueueRunLeaseBlockedError,
): void {
  const stage = failure instanceof QueueRunLeasePendingError ? "waiting" : "rejected";
  const current = readDeliveryProgress(sessionId, messageId);
  // Shared queues publish their result as part of settling the claim. A queue
  // that lives only on this desktop uses the same inline feedback.
  if (current?.stage === stage && current.queueOnly) return;
  const progress = beginDeliveryProgress(sessionId, messageId, "preparing");
  updateDeliveryProgress(sessionId, progress, stage, failure.message, false, true);
}

function clearRunLeaseQueueResult(sessionId: string, messageId: string): void {
  const progress = readDeliveryProgress(sessionId, messageId);
  if (progress?.queueOnly && (progress.stage === "waiting" || progress.stage === "rejected"))
    clearDeliveryProgress(sessionId, progress);
}

/** Queued follow-up dispatch and queue edits. Queue ordering and dedup are copied verbatim. */
export function useQueuedMessageActions(deps: QueuedMessageActionDeps) {
  const {
    sessions,
    movingWindows,
    windowTransferPending,
    windowTransferPendingRef,
    movingSessionIds,
    retiringTurns,
    sessionsRef,
    setSessions,
    onSubmit,
    enqueueHarnessEvent,
    flushHarnessEvents,
    onStopRef,
  } = deps;
  const queueDispatchingRef = useRef(new Set<string>());
  const manualActions = useRef(new Set<string>());
  const retryAfter = useRef(new Map<string, number>());
  const retryAttempts = useRef(new Map<string, number>());
  /** Queue length seen by the last drain; a shorter queue means a row was sent. */
  const queueLengths = useRef(new Map<string, number>());
  /** Consecutive real refusals of a queue's head; deferrals never count toward the pause. */
  const refusedDrains = useRef(new Map<string, number>());
  const retryTimer = useRef<number>(undefined);
  // Since when a dispatchable queue waits for the Host; the value is -1 once explained.
  const hostWaitSince = useRef(new Map<string, number>());
  const [retryTick, setRetryTick] = useState(0);
  useEffect(() => () => window.clearTimeout(retryTimer.current), []);

  const scheduleRetry = useCallback((sessionId: string) => {
    const attempt = (retryAttempts.current.get(sessionId) ?? 0) + 1;
    retryAttempts.current.set(sessionId, attempt);
    const delay = Math.min(QUEUE_RETRY_MS * 2 ** (attempt - 1), QUEUE_RETRY_MAX_MS);
    retryAfter.current.set(sessionId, Date.now() + delay);
    window.clearTimeout(retryTimer.current);
    retryTimer.current = window.setTimeout(() => setRetryTick((value) => value + 1), delay);
    return attempt;
  }, []);

  useEffect(() => {
    const timers: number[] = [];
    const scheduled = new Set<string>();
    // Cleanup of a failed turn ends without touching the sessions, so nothing
    // would wake the drain again: poll until it is done.
    let waitingForCleanup = false;
    for (const session of sessions) {
      const queued = session.queuedMessages ?? [];
      const previousLength = queueLengths.current.get(session.id);
      queueLengths.current.set(session.id, queued.length);
      // A row left the queue because it was sent: the next wait starts its backoff afresh.
      // Acceptance alone must not reset it: a dispatch counts as accepted before a refusal puts the row back.
      if (previousLength !== undefined && queued.length < previousLength)
        retryAttempts.current.delete(session.id);
      if (
        windowTransferPending ||
        movingSessionIds.current.has(session.id) ||
        // A turn held open only by background commands takes the head as a steer.
        (session.busy && !canSteerQueuedHeadIntoBackground(session)) ||
        queued.length === 0
      )
        continue;

      // A hold (the refusal itself paused the queue, e.g. a reached usage budget) waits
      // for an explicit resume, which must not meet the backoff of the refused attempt.
      if (session.queueStatus === "paused") {
        refusedDrains.current.delete(session.id);
        retryAttempts.current.delete(session.id);
        retryAfter.current.delete(session.id);
        // A paused queue waits for an explicit resume, not for a refusal's backoff.
        takeRequeuedHeadSignal(session.id);
      }

      if (session.queueStatus === "resuming") {
        if (manualActions.current.has(session.id)) continue;
        setSessions((prev) =>
          prev.map((entry) =>
            entry.id === session.id ? { ...entry, queueStatus: "paused" } : entry,
          ),
        );
        continue;
      }
      // A handoff no running submit owns would hold the queue forever; the
      // repair changes the sessions, which runs this effect again.
      if (isPreparingHandoff(session) && repairStaleHandoff(session.id)) continue;
      if (autoSendMode(session, sessions) && retiringTurns.current.has(session.id)) {
        waitingForCleanup = true;
        continue;
      }
      if (autoSendMode(session, sessions) && !sharedLocalQueueReady(session.id)) {
        // The Host that coordinates this queue is not answering. Sending stays
        // refused (two windows could send the same row), but say why.
        if (!sharedLocalQueueLeaseHeld(session.id) && !lateSettlementPossible(session.id)) {
          const now = Date.now();
          const since = hostWaitSince.current.get(session.id) ?? now;
          hostWaitSince.current.set(session.id, since);
          if (since >= 0) {
            if (now - since >= HOST_WAIT_NOTICE_MS) {
              hostWaitSince.current.set(session.id, -1);
              enqueueHarnessEvent(session.id, {
                type: "status",
                text: t(
                  "Waiting for the bycoda Host to coordinate the queued messages. They send as soon as it answers.",
                ),
              });
              flushHarnessEvents();
            } else {
              timers.push(
                window.setTimeout(
                  () => setRetryTick((value) => value + 1),
                  HOST_WAIT_NOTICE_MS - (now - since),
                ),
              );
            }
          }
        }
        continue;
      }
      hostWaitSince.current.delete(session.id);
      if (
        !autoSendMode(session, sessions) ||
        !sharedLocalQueueReady(session.id) ||
        retiringTurns.current.has(session.id) ||
        queueDispatchingRef.current.has(session.id) ||
        (retryAfter.current.get(session.id) ?? 0) > Date.now()
      ) {
        continue;
      }

      const next = queued[0];
      if (!next) continue;
      // The provider refused this head after it was accepted and put it back: it waits
      // with the same capped backoff as a deferral before it is offered again.
      if (takeRequeuedHeadSignal(session.id)) {
        scheduleRetry(session.id);
        continue;
      }
      queueDispatchingRef.current.add(session.id);
      scheduled.add(session.id);
      timers.push(
        window.setTimeout(() => {
          queueDispatchingRef.current.delete(session.id);
          if (retiringTurns.current.has(session.id)) {
            // A failed turn started cleaning up since the effect ran.
            window.setTimeout(() => setRetryTick((value) => value + 1), RETIRE_POLL_MS);
            return;
          }
          const latest = sessionsRef.current.find((entry) => entry.id === session.id);
          const head = latest?.queuedMessages?.[0];
          const mode = latest ? autoSendMode(latest, sessionsRef.current) : undefined;
          if (
            !latest ||
            !head ||
            head.id !== next.id ||
            windowTransferPendingRef.current ||
            movingSessionIds.current.has(session.id) ||
            retiringTurns.current.has(session.id) ||
            !mode
          ) {
            return;
          }
          // A submit that throws synchronously becomes a rejection, not an escaped error.
          void new Promise<boolean>((resolve) =>
            resolve(
              onSubmit(session.id, head.text, head.attachments, {
                ...(mode === "steer" ? { followUpBehavior: "steer" as const } : {}),
                queuedMessageId: head.id,
                noteCard: head.noteCard,
                handoffCard: head.handoffCard,
                intent: head.intent,
              }),
            ),
          )
            .then((accepted) => {
              if (accepted === false) {
                // Refused before anything was sent (the reason was shown by
                // the send). Offer the same head again later, and pause with
                // a visible reason when it keeps being refused.
                const stillHead =
                  sessionsRef.current.find((entry) => entry.id === session.id)?.queuedMessages?.[0]
                    ?.id === head.id;
                if (!stillHead) return;
                scheduleRetry(session.id);
                const refused = (refusedDrains.current.get(session.id) ?? 0) + 1;
                refusedDrains.current.set(session.id, refused);
                if (refused < MAX_REFUSED_DRAINS) return;
                refusedDrains.current.delete(session.id);
                retryAttempts.current.delete(session.id);
                retryAfter.current.delete(session.id);
                setSessions((sessions) =>
                  sessions.map((entry) =>
                    entry.id === session.id
                      ? { ...entry, queueStatus: nextQueueStatus(entry.queueStatus, "reject") }
                      : entry,
                  ),
                );
                enqueueHarnessEvent(session.id, {
                  type: "status",
                  text: t(
                    "The next queued message could not be sent, so the queue is paused. Resume it when you are ready.",
                  ),
                });
                flushHarnessEvents();
                return;
              }
              clearRunLeaseQueueResult(session.id, head.id);
              refusedDrains.current.delete(session.id);
              retryAfter.current.delete(session.id);
            })
            .catch((error) => {
              if (error instanceof QueueRunLeasePendingError) {
                const current = sessionsRef.current.find((entry) => entry.id === session.id);
                if (current?.queuedMessages?.[0]?.id !== head.id) return;
                recordRunLeaseQueueResult(session.id, head.id, error);
                scheduleRetry(session.id);
                return;
              }
              if (error instanceof QueueNotReadyError) {
                // Nothing was sent. The queue stays as it is and the head is
                // offered again once the host or the other computer settles.
                const attempt = scheduleRetry(session.id);
                // A safe deferral is a wait, not a failure: the head keeps retrying
                // with the capped backoff. The reason is shown on the first deferral
                // and at every MAX_REFUSED_DRAINS-th one, without pausing the queue.
                if (
                  error instanceof QueueDeferredError &&
                  (attempt === 1 || attempt % MAX_REFUSED_DRAINS === 0)
                ) {
                  enqueueHarnessEvent(session.id, {
                    type: "status",
                    text:
                      t("The queued message is waiting and will be retried automatically.") +
                      ` ${error.message}`,
                  });
                  flushHarnessEvents();
                }
                return;
              }
              // The provider refused the head, or its delivery is unconfirmed:
              // the queue holds for the owner's decision.
              const writerBlocked = error instanceof QueueRunLeaseBlockedError;
              const event = error instanceof DeliveryUnknownError ? "unknown" : "reject";
              setSessions((sessions) =>
                sessions.map((entry) =>
                  entry.id === session.id &&
                  (!writerBlocked || entry.queuedMessages?.[0]?.id === head.id)
                    ? { ...entry, queueStatus: nextQueueStatus(entry.queueStatus, event) }
                    : entry,
                ),
              );
              if (writerBlocked) {
                if (
                  sessionsRef.current
                    .find((entry) => entry.id === session.id)
                    ?.queuedMessages?.some((row) => row.id === head.id)
                )
                  recordRunLeaseQueueResult(session.id, head.id, error);
                return;
              }
              enqueueHarnessEvent(session.id, {
                type: "status",
                text: String(error).replace(/^Error: /, ""),
              });
              flushHarnessEvents();
            });
        }, 0),
      );
    }
    if (waitingForCleanup) {
      timers.push(window.setTimeout(() => setRetryTick((value) => value + 1), RETIRE_POLL_MS));
    }
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
      for (const id of scheduled) queueDispatchingRef.current.delete(id);
    };
  }, [onSubmit, sessions, movingWindows, windowTransferPending, retryTick]);

  const undoOrders = useRef(new Map<string, ReturnType<typeof createQueuedUndoOrder>>());
  useEffect(() => {
    const live = new Set(sessions.map((session) => session.id));
    for (const id of undoOrders.current.keys()) if (!live.has(id)) undoOrders.current.delete(id);
  }, [sessions]);
  const onDeleteQueuedMessage = useCallback(
    (sessionId: string, messageId: string) => {
      const session = sessionsRef.current.find((entry) => entry.id === sessionId);
      const original = session?.queuedMessages?.find((row) => row.id === messageId);
      if (!session || !original) return false;
      const restored = { ...original, id: crypto.randomUUID() };
      const progress = readDeliveryProgress(sessionId, messageId);
      if (progress && !["accepted", "rejected", "unknown"].includes(progress.stage)) return false;
      if (progress) clearDeliveryProgress(sessionId, progress);
      const order = undoOrders.current.get(sessionId) ?? createQueuedUndoOrder();
      undoOrders.current.set(sessionId, order);
      const position = order.capture(
        session.queuedMessages!.map((row) => row.id),
        messageId,
        restored.id,
      );
      let undone = false;
      setSessions((prev) =>
        prev.map((session) =>
          session.id === sessionId ? dequeueQueuedMessage(session, messageId) : session,
        ),
      );
      return {
        dispose: position.dispose,
        undo: () => {
          if (undone) return true;
          if (!sessionsRef.current.some((entry) => entry.id === sessionId)) return false;
          setSessions((current) =>
            current.map((entry) =>
              entry.id === sessionId
                ? {
                    ...entry,
                    queuedMessages: restoreQueuedMessage(
                      entry.queuedMessages ?? [],
                      restored,
                      position.ids(),
                      messageId,
                    ),
                    queueStatus: entry.queueStatus ?? session.queueStatus,
                  }
                : entry,
            ),
          );
          undone = true;
          return true;
        },
      };
    },
    [sessionsRef, setSessions],
  );

  const onQueuedMessageEditingChange = useCallback(
    (sessionId: string, messageId?: string) => {
      setSessions((prev) =>
        prev.map((session) =>
          session.id === sessionId ? { ...session, editingQueuedMessageId: messageId } : session,
        ),
      );
    },
    [setSessions],
  );

  const onReorderQueuedMessages = useCallback(
    (sessionId: string, messageIds: string[]) => {
      setSessions((prev) =>
        prev.map((session) =>
          session.id === sessionId ? reorderSessionQueue(session, messageIds) : session,
        ),
      );
    },
    [setSessions],
  );

  const onEditQueuedMessage = useCallback(
    (sessionId: string, messageId: string, text: string, attachments: Attachment[]) => {
      const progress = readDeliveryProgress(sessionId, messageId);
      if (progress && !["accepted", "rejected", "unknown"].includes(progress.stage)) return;
      if (progress) clearDeliveryProgress(sessionId, progress);
      setSessions((prev) =>
        prev.map((session) =>
          session.id === sessionId
            ? {
                ...session,
                queuedMessages: session.queuedMessages?.map((message) =>
                  message.id === messageId
                    ? applyQueuedEdit(message, { text, attachments })
                    : message,
                ),
                editingQueuedMessageId: undefined,
              }
            : session,
        ),
      );
    },
    [setSessions],
  );

  /** Resolves true once Stop has settled the turn and the row is still queued. */
  const waitUntilIdle = (sessionId: string, messageId: string) =>
    new Promise<boolean>((resolve) => {
      const started = Date.now();
      const check = () => {
        const latest = sessionsRef.current.find((entry) => entry.id === sessionId);
        if (!latest?.queuedMessages?.some((entry) => entry.id === messageId)) return resolve(false);
        if (!latest.busy && !latest.continuingElsewhere && !retiringTurns.current.has(sessionId))
          return resolve(true);
        if (Date.now() - started > STOP_WAIT_MS) return resolve(false);
        window.setTimeout(check, 100);
      };
      check();
    });

  function showManualRunLeaseResult(
    sessionId: string,
    messageId: string,
    failure: QueueRunLeasePendingError | QueueRunLeaseBlockedError,
  ): QueueActionResult {
    const current = sessionsRef.current.find((entry) => entry.id === sessionId);
    if (current?.queuedMessages?.some((row) => row.id === messageId)) {
      recordRunLeaseQueueResult(sessionId, messageId, failure);
      if (failure instanceof QueueRunLeasePendingError) {
        if (current.queueStatus === "active") scheduleRetry(sessionId);
      } else {
        setSessions((all) =>
          all.map((entry) =>
            entry.id === sessionId && entry.queuedMessages?.some((row) => row.id === messageId)
              ? { ...entry, queueStatus: nextQueueStatus(entry.queueStatus, "reject") }
              : entry,
          ),
        );
      }
    }
    return { kind: "waiting" };
  }

  const onSteerQueuedMessage = useCallback(
    async (sessionId: string, messageId: string): Promise<QueueActionResult> => {
      if (manualActions.current.has(sessionId)) return { kind: "waiting" };
      const session = sessionsRef.current.find((entry) => entry.id === sessionId);
      const message = session ? queuedMessageForSubmit(session, messageId, "steer") : undefined;
      if (!session) return false;
      if (!message) {
        throw new Error(
          "This message cannot be sent now. Check its attachments and saved model settings, or resume the queue.",
        );
      }
      const cleaning = retiringTurns.current.has(sessionId);
      if (cleaning || isSendStarting(sessionId) || isPreparingHandoff(session))
        return waitsForFreeConversation(session, cleaning);
      if (message.intent === "orchestrate" && session.busy) {
        enqueueHarnessEvent(sessionId, {
          type: "status",
          text: "Orchestration planning will start after the current turn finishes.",
        });
        flushHarnessEvents();
        return false;
      }
      const restart =
        queuedSteerRoute(
          { ...session, busy: !!session.busy || !!session.continuingElsewhere },
          message,
          steerAppliesModelSettings(runningTargetOf(session).harness),
        ) === "restart";
      const queueStatus = session.queueStatus;
      manualActions.current.add(sessionId);
      try {
        // The running turn cannot change model: stop it, then send the row as
        // a new turn with the model it was queued for.
        if (restart) {
          onStopRef.current(sessionId);
          const stopped = await waitUntilIdle(sessionId, messageId);
          if (!stopped)
            throw new Error("The running turn did not stop. The message remains queued.");
        }
        const accepted = await onSubmit(sessionId, message.text, message.attachments, {
          followUpBehavior: "steer",
          queuedMessageId: message.id,
          noteCard: message.noteCard,
          handoffCard: message.handoffCard,
          intent: message.intent,
        });
        if (accepted) clearRunLeaseQueueResult(sessionId, message.id);
        // Stop paused the queue; the rows behind this one keep their old status.
        if (restart && accepted && queueStatus !== "paused" && queueStatus !== "resuming")
          setSessions((prev) =>
            prev.map((entry) =>
              entry.id === sessionId && entry.queueStatus === "paused"
                ? { ...entry, queueStatus: queueStatus === "restored" ? "restored" : "active" }
                : entry,
            ),
          );
        return accepted;
      } catch (error) {
        if (
          error instanceof QueueRunLeasePendingError ||
          error instanceof QueueRunLeaseBlockedError
        )
          return showManualRunLeaseResult(sessionId, messageId, error);
        if (error instanceof QueueDeferredError) return { kind: "waiting", message: error.message };
        throw error;
      } finally {
        manualActions.current.delete(sessionId);
      }
    },
    [onSubmit, enqueueHarnessEvent, flushHarnessEvents],
  );

  /** Settles a Resume's transient `resuming` status; a Stop in between keeps its own. */
  const settleResuming = (sessionId: string, to: MessageQueueStatus | undefined) =>
    setSessions((prev) =>
      prev.map((entry) =>
        entry.id === sessionId && entry.queueStatus === "resuming"
          ? { ...entry, queueStatus: to }
          : entry,
      ),
    );

  const onResumeQueue = useCallback(
    async (sessionId: string): Promise<QueueActionResult> => {
      if (manualActions.current.has(sessionId)) return { kind: "waiting" };
      manualActions.current.add(sessionId);
      try {
        const original = sessionsRef.current.find((entry) => entry.id === sessionId);
        if (!original?.queuedMessages?.length) return false;
        if (original.storedHistory && !(await deps.ensureSessionHistoryForExecution?.(sessionId)))
          throw new Error(t("Earlier messages could not be loaded."));
        const session = sessionsRef.current.find((entry) => entry.id === sessionId);
        if (!session?.queuedMessages?.length) return false;
        // A send still waiting for the provider is answered before anything else
        // is planned; one that never settles is given up and held for review.
        const inFlight = await settleSharedSend(sessionId);
        if (inFlight === "review") return reviewDelivery(sessionId);
        if (inFlight === "pending") return stillWaiting();
        const head = session.queuedMessages[0];
        const state = queueState({
          status: session.queueStatus,
          messages: session.queuedMessages,
          unknownDelivery: await sharedLocalDeliveryUnconfirmed(sessionId),
          rejected: readDeliveryProgress(sessionId, head.id)?.stage === "rejected",
          usageLimit: !!session.usageLimit,
          leaseHeld: sharedLocalQueueLeaseHeld(sessionId),
        });
        const turnRunning = !!session.busy || !!session.continuingElsewhere;
        const plan = planResume(state, {
          turnRunning,
          preparing:
            windowTransferPendingRef.current ||
            movingSessionIds.current.has(sessionId) ||
            retiringTurns.current.has(sessionId) ||
            !!session.historyLoading,
          editing: !!session.editingQueuedMessageId,
        });
        if (plan.do === "none") return false;
        if (plan.do === "blocked") throw new Error(plan.message);
        if (plan.do === "review-delivery") return reviewDelivery(sessionId);
        // Releasing or sending now could send a message twice that its provider may still deliver.
        if (lateSettlementPossible(sessionId)) return lateAnswerPending();
        const resumeShared = async (): Promise<QueueActionResult | undefined> => {
          const outcome = await resumeSharedLocalQueue(
            sessionId,
            () =>
              sessionsRef.current.find((entry) => entry.id === sessionId)?.queueStatus ===
              "resuming",
          );
          if (outcome === "resumed") return undefined;
          // Nothing was released: the queue stays as it was, with the reason shown.
          settleResuming(sessionId, session.queueStatus ?? "paused");
          return outcome === "review"
            ? reviewDelivery(sessionId)
            : outcome === "late"
              ? lateAnswerPending()
              : stillWaiting();
        };
        const beginResume = () =>
          setSessions((prev) =>
            prev.map((entry) =>
              entry.id === sessionId
                ? { ...entry, queueStatus: nextQueueStatus(entry.queueStatus, "resume-start") }
                : entry,
            ),
          );
        if (plan.do === "release") {
          // A turn on this or the other computer: the queue drains once it ends.
          // No synthetic continue message is invented for a turn someone else runs.
          beginResume();
          const held = await resumeShared();
          if (held) return held;
          settleResuming(sessionId, nextQueueStatus("resuming", "resume-done"));
          return {
            kind: "waiting",
            message: turnRunning
              ? t("Queue resumed. Messages will send when this turn finishes.")
              : t("Queue resumed. The next message is being prepared."),
          };
        }
        if (plan.do === "send-head") {
          try {
            const accepted = await onSubmit(sessionId, head.text, head.attachments, {
              followUpBehavior: "steer",
              queuedMessageId: head.id,
              noteCard: head.noteCard,
              handoffCard: head.handoffCard,
              intent: head.intent,
            });
            if (accepted) clearRunLeaseQueueResult(sessionId, head.id);
            return accepted;
          } catch (error) {
            if (
              error instanceof QueueRunLeasePendingError ||
              error instanceof QueueRunLeaseBlockedError
            )
              return showManualRunLeaseResult(sessionId, head.id, error);
            throw error;
          }
        }
        return false;
      } catch (error) {
        if (error instanceof QueueDeferredError) return { kind: "waiting", message: error.message };
        settleResuming(sessionId, nextQueueStatus("resuming", "resume-failed"));
        throw error;
      } finally {
        manualActions.current.delete(sessionId);
      }
    },
    [onSubmit, enqueueHarnessEvent, flushHarnessEvents],
  );

  return {
    onDeleteQueuedMessage,
    onQueuedMessageEditingChange,
    onReorderQueuedMessages,
    onEditQueuedMessage,
    onSteerQueuedMessage,
    onResumeQueue,
  };
}
