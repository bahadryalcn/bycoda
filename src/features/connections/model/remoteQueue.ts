import {
  canDispatchQueuedHead,
  canSteerQueuedHeadIntoBackground,
  queuedHeadWaitsForSubagents,
  queuedSteerRoute,
  reorderQueuedMessages,
  restoreQueuedMessage,
} from "../../sessions/public/messageQueue";
import { applyQueuedEdit } from "../../sessions/public/queuedMessageEdit";
import { nextQueueStatus } from "./queueState";
import type { InboxComposerCard } from "../../inbox/public/inboxCard";
import type {
  DeliveryReviewOutcome,
  Attachment,
  MessageQueueStatus,
  QueuedMessage,
  Session,
  TurnIntent,
} from "../../sessions";

/**
 * Follow-ups queued behind a turn running on another machine.
 *
 * These pure transitions serve both legacy device queues and durable shared
 * host queues. One client drains a shared queue; other computers can edit it.
 * The owning desktop or an open remote pane dispatches its messages.
 */

export type RemoteQueue = {
  messages: QueuedMessage[];
  status?: MessageQueueStatus;
  /** The row whose edit dialog is open; the queue does not send it meanwhile. */
  editingId?: string;
};

export const EMPTY_REMOTE_QUEUE: RemoteQueue = { messages: [] };

/** First wait before the queue offers its head again after the host answered `LEASE_HELD`. */
export const LEASE_RETRY_BASE_MS = 2_000;
/** The wait doubles up to this; the queue keeps trying at that pace and never gives up. */
export const LEASE_RETRY_MAX_MS = 60_000;
export const leaseRetryDelay = (attempt: number): number =>
  Math.min(LEASE_RETRY_BASE_MS * 2 ** Math.max(0, attempt), LEASE_RETRY_MAX_MS);
export const REMOTE_QUEUE_MAX_MESSAGES = 100;
export const REMOTE_QUEUE_MAX_BYTES = 32 * 1024 * 1024;

/** Upper bound without serializing/copying attachment bodies. Existing saved
 * queues are never truncated; a full queue leaves the next draft in the composer. */
export function canEnqueueRemoteMessage(queue: RemoteQueue, message: RemoteQueueDraft): boolean {
  if (queue.messages.length >= REMOTE_QUEUE_MAX_MESSAGES) return false;
  return queueWithinByteLimit([...queue.messages, message]);
}

function queueWithinByteLimit(messages: readonly RemoteQueueDraft[]): boolean {
  let bytes = 0;
  for (const entry of messages) {
    bytes +=
      (entry.text.length +
        (entry.noteCard?.body.length ?? 0) +
        (entry.handoffCard?.brief.length ?? 0) +
        (entry.inboxCard?.prompt.length ?? 0)) *
      3;
    for (const attachment of entry.attachments) {
      bytes += (attachment.data?.length ?? 0) * 2;
    }
    if (bytes > REMOTE_QUEUE_MAX_BYTES) return false;
  }
  return true;
}

export type RemoteQueueDraft = {
  authorityGeneration?: QueuedMessage["authorityGeneration"];
  modelTarget?: QueuedMessage["modelTarget"];
  id: string;
  text: string;
  attachments: Attachment[];
  intent?: TurnIntent;
  noteCard?: QueuedMessage["noteCard"];
  handoffCard?: QueuedMessage["handoffCard"];
  inboxCard?: InboxComposerCard;
};

/** The queued rows the Host steers into the running turn once it can take them (read-only). */
export function steeringQueuedIds(
  queue: Pick<RemoteQueue, "messages"> & { steerWhenReady?: Record<string, string> },
): string[] | undefined {
  const ids = queue.messages.filter((row) => queue.steerWhenReady?.[row.id]).map((row) => row.id);
  return ids.length > 0 ? ids : undefined;
}

/** The fields a session carries for its queue, for the pane and the shared model. */
export function queueSessionFields(
  queue: RemoteQueue & { steerWhenReady?: Record<string, string> },
): Pick<Session, "queuedMessages" | "queueStatus" | "editingQueuedMessageId" | "queuedSteerIds"> {
  return {
    queuedMessages: queue.messages.length > 0 ? queue.messages : undefined,
    queueStatus: queue.messages.length > 0 ? queue.status : undefined,
    editingQueuedMessageId: queue.editingId,
    queuedSteerIds: steeringQueuedIds(queue),
  };
}

export function enqueueRemoteMessage(queue: RemoteQueue, message: RemoteQueueDraft): RemoteQueue {
  if (!canEnqueueRemoteMessage(queue, message)) throw new Error("Remote queue is full");
  return {
    ...queue,
    messages: [...queue.messages, message],
    // Adding work never releases a queue held for owner review.
    status: queue.status === "paused" || queue.status === "restored" ? queue.status : "active",
  };
}

/** Restore an explicitly removed row without releasing an existing queue hold. */
export function restoreRemoteMessage(
  queue: RemoteQueue,
  message: QueuedMessage,
  originalIds: readonly string[],
  originalId: string,
  originalStatus: MessageQueueStatus | undefined,
): RemoteQueue {
  if (queue.messages.some((entry) => entry.id === message.id || entry.id === originalId))
    return queue;
  if (!canEnqueueRemoteMessage(queue, message)) throw new Error("Remote queue is full");
  return {
    ...queue,
    messages: restoreQueuedMessage(queue.messages, message, originalIds, originalId),
    status: queue.status ?? originalStatus ?? "restored",
  };
}

export function removeRemoteMessage(queue: RemoteQueue, messageId: string): RemoteQueue {
  const messages = queue.messages.filter((entry) => entry.id !== messageId);
  return {
    messages,
    status: messages.length > 0 ? queue.status : undefined,
    editingId: queue.editingId === messageId ? undefined : queue.editingId,
  };
}

export function editRemoteMessage(
  queue: RemoteQueue,
  messageId: string,
  text: string,
  attachments: Attachment[],
): RemoteQueue {
  const messages = queue.messages.map((entry) =>
    entry.id === messageId ? applyQueuedEdit(entry, { text, attachments }) : entry,
  );
  if (!queueWithinByteLimit(messages)) throw new Error("Remote queue is full");
  return {
    ...queue,
    messages,
    editingId: undefined,
  };
}

/** Drag or keyboard reorder: only the order changes, never the status or the edited row. */
export function reorderRemoteMessages(queue: RemoteQueue, ids: string[]): RemoteQueue {
  const messages = reorderQueuedMessages(queue.messages, ids);
  return messages === queue.messages ? queue : { ...queue, messages };
}

export function setRemoteEditing(queue: RemoteQueue, messageId?: string): RemoteQueue {
  return queue.editingId === messageId ? queue : { ...queue, editingId: messageId };
}

/** "Send next" on a restored queue and "Resume" on a paused one: let it drain. */
export function releaseRemoteQueue(queue: RemoteQueue): RemoteQueue {
  return queue.messages.length > 0 && queue.status !== "active"
    ? { ...queue, status: nextQueueStatus(queue.status, "resume") }
    : queue;
}

/**
 * The owner's decision on a row whose delivery nobody confirmed, made from any
 * computer. It never sends anything by itself.
 *  - delivered / discard: the row leaves the queue; what is behind it waits (paused)
 *  - retry: the row is queued to send again and the queue drains
 *  - keep: the row stays queued and the queue pauses
 * The Host refuses any edit of a row with an author, so that row can only leave the queue.
 */
export function resolveUnknownRow(
  queue: RemoteQueue,
  messageId: string,
  outcome: DeliveryReviewOutcome,
): RemoteQueue {
  const unknown = queue.messages.find((row) => row.id === messageId && row.deliveryUnknown);
  if (!unknown) return queue;
  if (outcome === "delivered" || outcome === "discard") {
    const next = removeRemoteMessage(queue, messageId);
    return next.messages.length
      ? { ...next, status: nextQueueStatus(next.status, "unknown") }
      : next;
  }
  if (unknown.author) return queue;
  const messages = queue.messages.map((row) =>
    row.id === messageId ? { ...row, deliveryUnknown: undefined } : row,
  );
  return {
    ...queue,
    messages,
    status: outcome === "retry" ? "active" : nextQueueStatus(queue.status, "unknown"),
    editingId: queue.editingId === messageId ? undefined : queue.editingId,
  };
}

/** The user stopped the turn: what is queued waits for them instead of sending next. */
export function pauseRemoteQueue(queue: RemoteQueue): RemoteQueue {
  return queue.messages.length > 0 && queue.status !== "paused"
    ? { ...queue, status: nextQueueStatus(queue.status, "pause") }
    : queue;
}

/** A row went out as a turn: it leaves the queue, and a restored queue drains on. */
export function sentRemoteMessage(queue: RemoteQueue, messageId: string): RemoteQueue {
  const next = removeRemoteMessage(queue, messageId);
  return next.status === "restored" ? { ...next, status: "active" } : next;
}

/**
 * Whether a message from the composer waits in the queue. A host turn cannot be
 * steered, so anything sent while the chat is busy (or while an earlier send is
 * still being confirmed) queues. Saved drafts never do.
 */
export function shouldQueueRemoteMessage(input: {
  busy: boolean;
  /** An earlier command is still in flight to the host. */
  working: boolean;
  asDraft: boolean;
  /** The owner chose Queue while delegated subagents of the idle chat still run. */
  behindSubagents?: boolean;
}): boolean {
  return !input.asDraft && (input.busy || input.working || !!input.behindSubagents);
}

/**
 * The queued row to send now, if any. `session` is the chat as the pane sees it
 * (busy, usage limit and the queue fields). On top of the local rules the
 * machine must be reachable: a queue is held while it is not, and nothing is
 * sent into the void. When only background commands keep an open turn alive,
 * a compatible head steers into that turn instead of waiting forever.
 */
export function nextRemoteQueuedMessage(input: {
  session: Session;
  loaded: boolean;
  online: boolean;
  /** The connection state allows a request (not unreachable, not waiting for a sign-in). */
  canSend: boolean;
  /** A command (send, configure, approval) is in flight or waiting for the host. */
  working: boolean;
  /** A change of model or mode waits for the chat to be idle. */
  changing: boolean;
  /** Whether the host and active provider can steer a queued head into a background-only turn. */
  canSteer?: boolean;
  /** Whether steering applies per-message model settings without restarting the turn. */
  steerAppliesSettings?: boolean;
  /** Delegated subagents of the chat still run: the owner's head waits for them. */
  subagentsRunning?: boolean;
  /** Rows the owner sent or steered rather than queued: they never wait for subagents. */
  sendNow?: ReadonlySet<string>;
}): QueuedMessage | undefined {
  if (!input.loaded || !input.online || !input.canSend) return undefined;
  if (input.working || input.changing) return undefined;
  const head = input.session.queuedMessages?.[0];
  if (canDispatchQueuedHead(input.session))
    return input.subagentsRunning &&
      queuedHeadWaitsForSubagents(head) &&
      !input.sendNow?.has(head!.id)
      ? undefined
      : head;
  if (!input.canSteer || !canSteerQueuedHeadIntoBackground(input.session)) return undefined;
  if (!head) return undefined;
  return queuedSteerRoute(input.session, head, !!input.steerAppliesSettings) === "join"
    ? head
    : undefined;
}
