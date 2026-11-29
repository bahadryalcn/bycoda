import { isPreparingHandoff } from "./handoff";
import type { FollowUpBehavior } from "../../settings";
import { t } from "../../../shared/i18n/core";
import { moveItem, orderByIds } from "../../../shared/lib/reorder";
import { mergeModelSettings, modelEffortLabel, resolveModel } from "./models";
import { hasMissingAttachment } from "./queuePersistence";
import { isBackgroundOnly } from "./activityDock";
import {
  HARNESS_LABEL,
  canReplaceSessionTitle,
  titleFromPrompt,
  type ModelTarget,
  type QueuedMessage,
  type Session,
  type TurnIntent,
} from "./session";

export function queuedModelTarget(
  session: Pick<Session, "harness" | "model" | "modelSettings"> &
    Partial<Pick<Session, "providerAccountId" | "nextProviderAccountId">>,
): ModelTarget {
  const providerAccountId = session.nextProviderAccountId ?? session.providerAccountId;
  return {
    harness: session.harness,
    model: session.model,
    modelSettings: { ...session.modelSettings },
    ...(providerAccountId ? { providerAccountId } : {}),
  };
}

function sameSettings(a: Record<string, string>, b: Record<string, string>): boolean {
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(([key, value]) => b[key] === value)
  );
}

/**
 * The model and settings a target actually runs with. The composer stores
 * either the sparse selection or every default once a setting is touched, so
 * `{ effort: "high" }` and the same choice with its defaults filled in are one
 * target. Models outside the settings catalog keep their raw values.
 */
function effectiveModelSettings(target: ModelTarget): Record<string, string> {
  const model = resolveModel(target.harness, target.model);
  return model.id === target.model && model.settings?.length
    ? mergeModelSettings(model, target.modelSettings)
    : target.modelSettings;
}

export function sameQueuedModelTarget(a: ModelTarget, b: ModelTarget): boolean {
  if (a.harness !== b.harness || a.model !== b.model) return false;
  return (
    sameSettings(a.modelSettings, b.modelSettings) ||
    sameSettings(effectiveModelSettings(a), effectiveModelSettings(b))
  );
}

type RunningSelection = Pick<
  Session,
  "busy" | "harness" | "model" | "modelSettings" | "runningModelTarget"
>;

/**
 * The provider that owns live-turn actions (approval, answer, steer). While a
 * turn runs, `session.harness` may already be the next provider picked for the
 * following message; the running turn still belongs to its own provider.
 */
export function liveTurnHarness(
  session: Omit<RunningSelection, "busy"> & { busy?: boolean },
): Session["harness"] {
  return session.busy ? runningTargetOf(session).harness : session.harness;
}

/** The model and settings of the turn in progress. */
export function runningTargetOf(session: Omit<RunningSelection, "busy">): ModelTarget {
  return (
    session.runningModelTarget ?? {
      harness: session.harness,
      model: session.model,
      modelSettings: { ...session.modelSettings },
    }
  );
}

/**
 * How an explicit Steer sends a row with the model it was queued for while a
 * turn runs. "join" delivers it into the running turn (same target, or only
 * settings the provider applies per message). "restart" stops the turn and
 * starts the row as a new turn with its saved model. "switch" stops the turn
 * and continues on the saved provider, as the composer's provider switch does.
 */
export type QueuedSteerRoute = "join" | "restart" | "switch";

export function queuedSteerRoute(
  session: RunningSelection,
  message: QueuedMessage,
  steerAppliesSettings: boolean,
): QueuedSteerRoute {
  if (!session.busy || !message.modelTarget) return "join";
  const running = runningTargetOf(session);
  if (message.modelTarget.harness !== running.harness) return "switch";
  if (message.modelTarget.model !== running.model) return "restart";
  return steerAppliesSettings || sameQueuedModelTarget(message.modelTarget, running)
    ? "join"
    : "restart";
}

/** Model name and effort a queued row was saved for, for its queue label. */
export function queuedTargetSummary(target: ModelTarget): { model: string; effort?: string } {
  const model = resolveModel(target.harness, target.model);
  return { model: model.name, effort: modelEffortLabel(model, target.modelSettings) };
}

export function queuedHead(session: Session): QueuedMessage | undefined {
  return session.queuedMessages?.[0];
}

/** Adding work never resumes a queue held for owner review. */
export function appendQueuedMessage(session: Session, message: QueuedMessage): Session {
  if (session.queuedMessages?.some((entry) => entry.id === message.id)) return session;
  return {
    ...session,
    queuedMessages: [...(session.queuedMessages ?? []), message],
    queueStatus:
      session.queueStatus === "paused" || session.queueStatus === "restored"
        ? session.queueStatus
        : "active",
  };
}

/** Keep an undelivered follow-up reviewable after Stop, without auto-restarting. */
export function holdUndeliveredFollowUp(
  session: Session,
  message: QueuedMessage,
  userBlockId?: string,
): Session {
  // A blank conversation is named by the message it holds, as a sent one would be.
  const untitled =
    !session.blocks.some((block) => block.role === "user") &&
    !session.queuedMessages?.length &&
    canReplaceSessionTitle(session.title, session.harness, HARNESS_LABEL[session.harness]);
  return {
    ...session,
    ...(untitled
      ? { title: titleFromPrompt(message.text, session.harness, message.attachments) }
      : {}),
    blocks: userBlockId
      ? session.blocks.filter((block) => block.id !== userBlockId)
      : session.blocks,
    queuedMessages: session.queuedMessages?.some((entry) => entry.id === message.id)
      ? session.queuedMessages.map((entry) =>
          entry.id === message.id && message.deliveryUnknown
            ? { ...entry, deliveryUnknown: true }
            : entry,
        )
      : [...(session.queuedMessages ?? []), message],
    queueStatus: "paused",
  };
}

/**
 * A turn ended in a provider failure (an error, an exit, a usage limit) while
 * follow-ups wait. The queue holds for the owner instead of sending the next
 * row into the same failure, as the Host drainer does after a failed host turn.
 * A queue the owner already paused, one restored from disk and a Resume in
 * flight keep their status; a queue with no rows has nothing to hold.
 */
export function holdQueueAfterFailedTurn(session: Session): Session {
  if (!session.queuedMessages?.length) return session;
  if (session.queueStatus && session.queueStatus !== "active") return session;
  return { ...session, queueStatus: "paused" };
}

/** The status row explaining a hold after a failed turn, with the failure when known. */
export function failedTurnQueueNotice(reason?: string): string {
  const detail = reason?.trim();
  return detail
    ? t(
        "The queue is paused because this turn failed: {p0}. Resume it to send the next queued message.",
        {
          p0: detail,
        },
      )
    : t("The queue is paused because this turn failed. Resume it to send the next queued message.");
}

/** Hold auto-dispatch only while the item about to send is being edited. */
export function isEditingQueuedHead(session: Session): boolean {
  const head = queuedHead(session);
  return Boolean(head && session.editingQueuedMessageId === head.id);
}

export function dequeueQueuedMessage(session: Session, messageId: string): Session {
  const queuedMessages = (session.queuedMessages ?? []).filter(
    (message) => message.id !== messageId,
  );
  return {
    ...session,
    queuedMessages: queuedMessages.length > 0 ? queuedMessages : undefined,
    queueStatus: queuedMessages.length > 0 ? session.queueStatus : undefined,
    editingQueuedMessageId:
      session.editingQueuedMessageId === messageId ? undefined : session.editingQueuedMessageId,
  };
}

/** Restore beside surviving original neighbours without reordering concurrent additions. */
export function restoreQueuedMessage(
  current: QueuedMessage[],
  restored: QueuedMessage,
  originalIds: readonly string[],
  originalId: string,
): QueuedMessage[] {
  if (current.some((message) => message.id === restored.id)) return current;
  const originalIndex = originalIds.indexOf(originalId);
  const nextId = originalIds
    .slice(originalIndex + 1)
    .find((id) => current.some((row) => row.id === id));
  const previousId = originalIds
    .slice(0, Math.max(0, originalIndex))
    .reverse()
    .find((id) => current.some((row) => row.id === id));
  const index = nextId
    ? current.findIndex((row) => row.id === nextId)
    : previousId
      ? current.findIndex((row) => row.id === previousId) + 1
      : Math.min(Math.max(0, originalIndex), current.length);
  return [...current.slice(0, index), restored, ...current.slice(index)];
}

/**
 * Move one queued row to `toIndex` (clamped to the queue). Returns the same
 * array when the row is unknown or already there, so callers can skip a write.
 */
export function moveQueuedMessage(
  queue: QueuedMessage[],
  fromId: string,
  toIndex: number,
): QueuedMessage[] {
  const from = queue.findIndex((message) => message.id === fromId);
  if (from < 0) return queue;
  const to = Math.max(0, Math.min(Math.trunc(toIndex), queue.length - 1));
  return moveItem(queue, from, to);
}

/**
 * Put the queue in the order of `ids`, resolved against the queue as it is now:
 * ids that are gone are ignored and rows added since keep their place at the
 * end, so a drop that raced a send, a removal or a new message cannot lose or
 * duplicate a row. Returns the same array when nothing moves.
 */
export function reorderQueuedMessages(queue: QueuedMessage[], ids: string[]): QueuedMessage[] {
  const next = orderByIds(queue, ids);
  return next.every((message, index) => message === queue[index]) ? queue : next;
}

/**
 * The rows the queue panel lists. A subagent result waiting for the parent is not the owner's
 * message and the activity dock already shows it, so it is left out, and it still delivers.
 * While the queue needs the owner (paused, restored, held, or a row whose delivery failed or
 * is unconfirmed) every row shows, so a held result can never be stuck out of sight.
 */
export function ownerQueueRows<T extends Pick<QueuedMessage, "id" | "author">>(
  messages: T[],
  state: { status?: Session["queueStatus"]; deliveryProblem?: string; held?: boolean },
): T[] {
  const needsOwner =
    state.held ||
    state.status === "paused" ||
    state.status === "resuming" ||
    state.status === "restored" ||
    (state.deliveryProblem !== undefined &&
      messages.some((message) => message.id === state.deliveryProblem));
  if (needsOwner) return messages;
  const shown = messages.filter((message) => message.author?.kind !== "delegation");
  return shown.length === messages.length ? messages : shown;
}

/** Reorder a session's queue. Status and the edited row are left alone: order is all that changes. */
export function reorderSessionQueue(session: Session, ids: string[]): Session {
  const queue = session.queuedMessages;
  if (!queue) return session;
  const next = reorderQueuedMessages(queue, ids);
  return next === queue ? session : { ...session, queuedMessages: next };
}

/**
 * A queued row was sent: take it out, and let a queue restored after a restart
 * go back to draining, since the user has just chosen to send from it.
 */
export function sentQueuedMessage(session: Session, messageId: string): Session {
  const next = dequeueQueuedMessage(session, messageId);
  return next.queueStatus === "restored" ? { ...next, queueStatus: "active" } : next;
}

/**
 * True when the idle session can send its queued head as a new turn.
 * Busy / paused / resuming / restored / usage-limited / preparing-handoff /
 * editing-the-head / a head whose attachment is gone all wait.
 */
export function canDispatchQueuedHead(session: Session): boolean {
  if (session.busy) return false;
  return queuedHeadSendable(session);
}

/**
 * Whether a queued head waits, after the turn, for the session's delegated subagents. An
 * owner's message does: a new turn meanwhile would race their work. A subagent's own notice
 * (its result or its question) does not: it is that work reporting back, and holding it for
 * the slowest sibling would leave the parent idle beside finished results.
 */
export function queuedHeadWaitsForSubagents(head: QueuedMessage | undefined): boolean {
  return head?.author?.kind !== "delegation";
}

/**
 * True when the open turn is held only by background commands and the queued
 * head can join it as a steer, as a Send would. Commands such as a dev server
 * may never end, so a queued message (from any device) does not wait for them.
 * Plan, orchestrate, notes, handoffs and slash commands start their own turn.
 */
export function canSteerQueuedHeadIntoBackground(session: Session): boolean {
  if (!isBackgroundOnly(!!session.busy, session.backgroundTasks, session.backgroundAgents))
    return false;
  if (!queuedHeadSendable(session)) return false;
  const head = queuedHead(session)!;
  return (
    head.intent !== "plan" &&
    head.intent !== "orchestrate" &&
    !head.noteCard &&
    !head.handoffCard &&
    !head.text.trimStart().startsWith("/")
  );
}

/** Everything but the turn being open that lets the queued head be sent now. */
function queuedHeadSendable(session: Session): boolean {
  // The host is running this conversation, or its finished turn has not been
  // applied here yet: a local turn now would fork the transcript.
  if (session.continuingElsewhere || session.adoptedSyncConflict) return false;
  if (session.usageLimit) return false;
  if (
    session.queueStatus === "paused" ||
    session.queueStatus === "resuming" ||
    session.queueStatus === "restored"
  ) {
    return false;
  }
  const head = queuedHead(session);
  if (!head) return false;
  if (head.deliveryUnknown) return false;
  if (hasMissingAttachment(head)) return false;
  if (isEditingQueuedHead(session)) return false;
  if (isPreparingHandoff(session)) return false;
  return true;
}

/** Resolve a queued row for auto-dispatch (head, idle) or an explicit Steer. */
export function queuedMessageForSubmit(
  session: Session,
  messageId: string,
  mode: "dispatch" | "steer",
): QueuedMessage | undefined {
  const message = session.queuedMessages?.find((entry) => entry.id === messageId);
  if (!message || message.deliveryUnknown || hasMissingAttachment(message)) return undefined;
  if (mode === "steer") {
    if (session.busy && (message.intent === "plan" || message.intent === "orchestrate"))
      return undefined;
    return message;
  }
  if (queuedHead(session)?.id !== messageId) return undefined;
  if (!canDispatchQueuedHead(session)) return undefined;
  return message;
}

export type FollowUpRoute = "dispatch" | "queue" | "steer";

/**
 * Where a message sent from the composer goes. Idle sessions dispatch. While a
 * turn is open the message is queued when the app must (a worktree is still
 * preparing; plan, orchestrate and /operator start their own turn), steered
 * when only background tasks keep the turn open (they may never end, so a
 * queued message would be parked behind them), and otherwise follows
 * `requested` (an explicit per-send choice), defaulting to steer.
 *
 * An explicit "queue" waits in the queue rather than steering at once. Once
 * only background commands keep the turn open, the queue itself steers its
 * head into the turn (`canSteerQueuedHeadIntoBackground`).
 */
export function resolveFollowUpRoute(input: {
  busy: boolean;
  worktreePreparing?: boolean;
  intent: TurnIntent;
  operatorCommand: boolean;
  backgroundTaskCount: number;
  backgroundOnly: boolean;
  requested?: FollowUpBehavior;
}): FollowUpRoute {
  if (!input.busy) return "dispatch";
  if (
    input.worktreePreparing ||
    input.intent === "plan" ||
    input.intent === "orchestrate" ||
    input.operatorCommand
  ) {
    return "queue";
  }
  if (input.requested === "queue") return "queue";
  if (input.backgroundTaskCount > 0) return "steer";
  return input.requested ?? "steer";
}
