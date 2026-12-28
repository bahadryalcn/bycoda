import { isPreparingHandoff } from "./handoff";
import type { FollowUpBehavior } from "../../settings";
import { t } from "../../../shared/i18n/core";
import { moveItem, orderByIds } from "../../../shared/lib/reorder";
import { mergeModelSettings, modelEffortLabel, resolveModel } from "./models";
import { hasMissingAttachment } from "./queuePersistence";
import { isBackgroundOnly } from "./activityDock";
import { inboxCardOf } from "./sentInboxCard";
import { isSubagentReport } from "./subagentReports";
import { executionUserIndex } from "./executionTurn";
import type { Block, ModelTarget, QueuedMessage, Session, TurnIntent } from "./session";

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
 * settings the provider applies per message). "wait" leaves the row queued
 * until the turn ends and then runs it on its own model: a Steer never stops
 * the turn, so a row for another provider, model or effort cannot join it.
 */
export type QueuedSteerRoute = "join" | "wait";

export function queuedSteerRoute(
  session: RunningSelection,
  message: QueuedMessage,
  steerAppliesSettings: boolean,
): QueuedSteerRoute {
  if (!session.busy || !message.modelTarget) return "join";
  const running = runningTargetOf(session);
  if (message.modelTarget.harness !== running.harness) return "wait";
  if (message.modelTarget.model !== running.model) return "wait";
  return steerAppliesSettings || sameQueuedModelTarget(message.modelTarget, running)
    ? "join"
    : "wait";
}

/** What a pressed Steer answers for a row that waits (`"wait"`): it stays queued, nothing stops. */
export function queuedRowWaitsForTurn(): string {
  return t("This message waits for the turn to end and then runs on its own model.");
}

/** The same for a row with a note, which only a new turn can take. */
export function queuedNoteWaitsForTurn(): string {
  return t("This message has a note attached, so it waits for the turn to end.");
}

/** The same for a row with a handoff summary. */
export function queuedHandoffWaitsForTurn(): string {
  return t("This message has a handoff attached, so it waits for the turn to end.");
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
  return !isSubagentReport(head);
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
    !inboxCardOf(head) &&
    !head.text.trimStart().startsWith("/")
  );
}

/**
 * Queued rows the Host will steer into the running turn. They show in the transcript as sent
 * messages, not in the queue card; a row whose delivery is in doubt stays in the card for review.
 */
export function waitingSteerRows(session: {
  queuedMessages?: readonly QueuedMessage[];
  queuedSteerIds?: readonly string[];
}): QueuedMessage[] {
  const ids = session.queuedSteerIds;
  if (!ids?.length) return [];
  return (session.queuedMessages ?? []).filter(
    (row) => ids.includes(row.id) && !row.deliveryUnknown,
  );
}

/**
 * The transcript with the rows waiting to steer after its last block, each a mid-turn message of
 * the running prompt. A row the Host has already written into the transcript shows only once.
 */
export function withWaitingSteers(blocks: Block[], waiting: readonly QueuedMessage[]): Block[] {
  if (!waiting.length) return blocks;
  const owner = blocks[executionUserIndex(blocks)];
  const shown = new Set(blocks.map((block) => block.id));
  const added: Block[] = waiting
    .filter((row) => !shown.has(row.id))
    .map((row) => ({
      id: row.id,
      role: "user",
      text: row.text,
      ...(row.attachments.length ? { attachments: row.attachments } : {}),
      ...(row.author ? { author: row.author } : {}),
      ...(owner ? { continuationOf: owner.id } : {}),
      steerWaiting: true,
    }));
  return added.length ? [...blocks, ...added] : blocks;
}

/**
 * The whole queue's order after the listed rows moved to `listedIds`: rows the card does not list
 * keep their places instead of falling to the end.
 */
export function keepUnlistedRowPlaces(
  queue: readonly QueuedMessage[],
  listedIds: readonly string[],
): string[] {
  const listed = new Set(listedIds);
  const moved = listedIds.values();
  const order = queue.map((row) => (listed.has(row.id) ? moved.next().value : row.id));
  return [...order.filter((id): id is string => id !== undefined), ...moved];
}

/** Everything but the turn being open that lets the queued head be sent now. */
function queuedHeadSendable(session: Session): boolean {
  // The host is running this conversation, or its finished turn has not been
  // applied here yet: a local turn now would fork the transcript.
  if (session.continuingElsewhere) return false;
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
  // The Host steers this row itself, or releases it to the queue when its turn ends.
  if (session.queuedSteerIds?.includes(head.id)) return false;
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
  // A row the Host already steers cannot be sent or claimed by anyone else.
  if (session.queuedSteerIds?.includes(messageId)) return undefined;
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
